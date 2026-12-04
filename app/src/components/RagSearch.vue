<script setup lang="ts">
/**
 * Wave 5 — RAG Semantic Search 2.0.
 *
 * Opens on Cmd/Ctrl+Shift+F when semantic search is invoked.
 * - Full Rust vector search when workspace + RAG index are ready & enabled.
 * - Instant Local Fallback mode whenever `!workspace.currentFolder || !rag.status?.ready || !settings.ragEnabled`:
 *   splits all currently open `tabs.tabs` into paragraphs and ranks them in real time
 *   using bilingual (CJK unigram/2-gram + Latin token/n-gram) cosine similarity so
 *   browser preview and unindexed sessions work immediately.
 * - Visual aurora similarity meter + inline one-click `[[wikilink]]` insertion.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { ragSetEmbedder, type RagEmbedderConfig } from '../lib/commands';
import { useRagStore, type RagHit } from '../stores/rag';
import { useFiles } from '../composables/useFiles';
import { useDebouncedSearch } from '../composables/useDebouncedSearch';
import { notePathKey } from '../lib/note-document';
import { indexedCharacterLine } from '../lib/indexed-character-line';
import { useTabsStore } from '../stores/tabs';
import { useTilesStore } from '../stores/tiles';
import { useWorkspaceStore } from '../stores/workspace';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { isMacOS } from '../lib/platform';

interface UnifiedRagHit extends RagHit {
  tabId?: string;
  line?: number;
  isLocal?: boolean;
}

const props = defineProps<{ open: boolean; prefill?: string }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-settings'): void;
  (e: 'switch-to-global', query: string): void;
}>();

const { t } = useI18n();
const rag = useRagStore();
const toasts = useToastsStore();
const files = useFiles();
const workspace = useWorkspaceStore();
const tabs = useTabsStore();
const tiles = useTilesStore();
const settings = useSettingsStore();

const shortcutKey = computed(() => (isMacOS() ? '⌘⇧F' : 'Ctrl+Shift+F'));

const query = ref('');
const selectedIdx = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

const isLocalFallback = computed(
  () => !workspace.currentFolder || !rag.status?.ready || !settings.ragEnabled,
);

watch(
  [() => props.open, () => props.prefill],
  async ([open, prefill]) => {
    if (!open) return;
    if (prefill !== undefined) query.value = prefill;
    await nextTick();
    inputRef.value?.focus();
    inputRef.value?.select();
  },
  { immediate: true },
);

watch([() => props.open, () => workspace.currentFolder], ([open, folder]) => {
  if (open) void rag.refreshStatus(folder);
}, { immediate: true });

// --- Bilingual local instant semantic search (fallback) ---------------------

function addWeight(map: Map<string, number>, token: string, weight: number) {
  map.set(token, (map.get(token) ?? 0) + weight);
}

/**
 * Extracts bilingual term weights:
 * - Latin/numeric words (weight 1.0) + character 3-grams for stems >= 4 chars (weight 0.35)
 * - CJK runs: unigrams (weight 0.45) + adjacent 2-grams (weight 1.0)
 */
function tokenizeBilingual(raw: string): Map<string, number> {
  const vec = new Map<string, number>();
  const text = raw.toLowerCase();

  const latinRe = /[a-z0-9_]+/g;
  let m: RegExpExecArray | null;
  while ((m = latinRe.exec(text)) !== null) {
    const word = m[0];
    addWeight(vec, `w:${word}`, 1.0);
    if (word.length >= 4) {
      for (let i = 0; i <= word.length - 3; i++) {
        addWeight(vec, `g:${word.slice(i, i + 3)}`, 0.35);
      }
    } else if (word.length >= 2) {
      for (let i = 0; i <= word.length - 2; i++) {
        addWeight(vec, `g:${word.slice(i, i + 2)}`, 0.35);
      }
    }
  }

  const cjkRe = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
  while ((m = cjkRe.exec(text)) !== null) {
    const run = m[0];
    for (let i = 0; i < run.length; i++) {
      addWeight(vec, `c1:${run[i]}`, 0.45);
      if (i + 1 < run.length) {
        addWeight(vec, `c2:${run.slice(i, i + 2)}`, 1.0);
      }
    }
  }
  return vec;
}

function vectorNorm(vec: Map<string, number>): number {
  let sum = 0;
  for (const v of vec.values()) sum += v * v;
  return Math.sqrt(sum);
}

function cosineSimilarity(
  a: Map<string, number>,
  normA: number,
  b: Map<string, number>,
  normB: number,
): number {
  if (normA === 0 || normB === 0) return 0;
  let dot = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [k, v] of small.entries()) {
    const other = large.get(k);
    if (other !== undefined) dot += v * other;
  }
  return dot / (normA * normB);
}

interface LocalChunk {
  text: string;
  charStart: number;
  charEnd: number;
  line: number;
}

/** Splits a document into paragraphs while preserving exact 1-based line numbers. */
function splitTabParagraphs(content: string): LocalChunk[] {
  const chunks: LocalChunk[] = [];
  const lines = content.split('\n');
  let offset = 0;
  let buf: string[] = [];
  let startLine = 1;
  let startOffset = 0;

  const flush = (endOffset: number) => {
    const joined = buf.join('\n').trim();
    if (joined.length > 0) {
      chunks.push({
        text: joined,
        charStart: startOffset,
        charEnd: endOffset,
        line: startLine,
      });
    }
    buf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const lineLen = rawLine.length + 1;
    const trimmed = rawLine.trim();
    const isHeading = /^#{1,6}\s+/.test(trimmed);

    if (!trimmed) {
      if (buf.length > 0) flush(offset);
    } else {
      if (buf.length > 0 && (isHeading || buf.join('\n').length >= 420)) {
        flush(offset);
      }
      if (buf.length === 0) {
        startLine = i + 1;
        startOffset = offset;
      }
      buf.push(rawLine.replace(/\r$/, ''));
    }
    offset += lineLen;
  }
  if (buf.length > 0) flush(offset);
  return chunks;
}

function formatSnippet(raw: string): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  return compact.length > 220 ? `${compact.slice(0, 217)}…` : compact;
}

function searchLocalTabs(rawQuery: string): UnifiedRagHit[] {
  const q = rawQuery.trim();
  if (!q) return [];
  const qLower = q.toLowerCase();
  const qVec = tokenizeBilingual(q);
  const qNorm = vectorNorm(qVec);
  const scored: UnifiedRagHit[] = [];

  for (const tab of tabs.tabs) {
    const name = tab.fileName || 'Untitled.md';
    const stem = name.replace(/\.[^.]+$/, '');
    const titleVec = tokenizeBilingual(stem);
    const titleNorm = vectorNorm(titleVec);
    const titleSim = cosineSimilarity(qVec, qNorm, titleVec, titleNorm);
    const titleExact = stem.toLowerCase().includes(qLower);

    const chunks = splitTabParagraphs(tab.content || '');
    if (chunks.length === 0) {
      const score = titleExact ? Math.max(0.72, titleSim) : titleSim;
      if (score >= 0.08) {
        scored.push({
          path: tab.filePath || tab.fileName || tab.id,
          name,
          chunk_idx: 0,
          char_start: 0,
          char_end: 0,
          score: Math.min(0.99, score),
          snippet: stem,
          tabId: tab.id,
          line: 1,
          isLocal: true,
        });
      }
      continue;
    }

    chunks.forEach((chunk, idx) => {
      const cVec = tokenizeBilingual(chunk.text);
      const cNorm = vectorNorm(cVec);
      const cos = cosineSimilarity(qVec, qNorm, cVec, cNorm);
      const exactHit = chunk.text.toLowerCase().includes(qLower);

      let score = cos + titleSim * 0.22;
      if (exactHit) {
        const floor = 0.56 + 0.32 * Math.min(1, qLower.length / 10);
        score = Math.max(score + 0.24, floor);
      } else if (titleExact && idx === 0) {
        score = Math.max(score + 0.18, 0.52);
      }

      if (score >= 0.08) {
        scored.push({
          path: tab.filePath || tab.fileName || tab.id,
          name,
          chunk_idx: idx,
          char_start: chunk.charStart,
          char_end: chunk.charEnd,
          score: Math.min(0.99, score),
          snippet: formatSnippet(chunk.text),
          tabId: tab.id,
          line: chunk.line,
          isLocal: true,
        });
      }
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20);
}

// --- Remote (Rust RAG) vs Local Fallback search wiring ----------------------

const { result, loading: remoteLoading, error: remoteError, refresh } = useDebouncedSearch(() => {
  const folder = workspace.currentFolder;
  const q = query.value.trim();
  return props.open && !isLocalFallback.value && rag.statusFolder === folder && folder && q
    ? () => rag.search(folder, q, 20)
    : null;
});

const localHits = computed<UnifiedRagHit[]>(() => {
  if (!props.open || !isLocalFallback.value) return [];
  return searchLocalTabs(query.value);
});

const hits = computed<UnifiedRagHit[]>(() =>
  isLocalFallback.value ? localHits.value : (result.value ?? []),
);

const loading = computed(() => !isLocalFallback.value && remoteLoading.value);
const error = computed(() => (isLocalFallback.value ? null : remoteError.value));

watch([hits, query], () => { selectedIdx.value = 0; });

// Keep the keyboard-selected hit scrolled into view.
watch(selectedIdx, async () => {
  await nextTick();
  const item = document.querySelectorAll<HTMLElement>('.rag__results .rag__hit')[selectedIdx.value];
  item?.scrollIntoView({ block: 'nearest' });
});

function shortPath(p: string) {
  const folder = workspace.currentFolder;
  if (folder && p.startsWith(folder)) {
    return p.slice(folder.length).replace(/^[\\/]/, '');
  }
  return p.split(/[\\/]/).slice(-2).join('/');
}

function extractStem(hit: UnifiedRagHit): string {
  const raw = hit.name || hit.path.split(/[\\/]/).pop() || 'Untitled';
  return raw.replace(/\.[^.]+$/, '') || raw;
}

function scorePercent(score: number): number {
  return Math.round(Math.max(0, Math.min(1, score)) * 100);
}

function insertWikilink(hit: UnifiedRagHit) {
  const stem = extractStem(hit);
  const link = `[[${stem}]]`;
  const paneId = tiles.focusedPaneId || tiles.allLeaves[0]?.id;
  window.dispatchEvent(new CustomEvent('solomd:insert-markdown', {
    detail: { snippet: link, paneId },
  }));
  toasts.success(t('ragPro.insertedWikilink', { link }));
}

async function openHit(hit: UnifiedRagHit) {
  emit('close');
  if (hit.isLocal && hit.tabId) {
    if (tiles.focusedPaneId) {
      tiles.setActiveTab(tiles.focusedPaneId, hit.tabId);
    } else {
      tabs.activate(hit.tabId);
    }
    await nextTick();
    const targetLine = hit.line ?? 1;
    window.dispatchEvent(new CustomEvent('solomd:outline-goto', {
      detail: { line: targetLine, paneId: tiles.focusedPaneId },
    }));
    return;
  }

  await files.openPath(hit.path, { bypassNewWindow: true });
  await nextTick();
  const tab = tabs.activeTab;
  if (!tab?.filePath || notePathKey(tab.filePath) !== notePathKey(hit.path)) return;
  const line = indexedCharacterLine(tab.content, hit.char_start, tab.lineEnding);
  window.dispatchEvent(new CustomEvent('solomd:outline-goto', {
    detail: { line, paneId: tiles.focusedPaneId },
  }));
}

async function onReindex() {
  if (!workspace.currentFolder) return;
  await rag.reindex(workspace.currentFolder);
  if (rag.lastError) {
    toasts.error(t('rag.reindexFailed', { error: String(rag.lastError) }));
    return;
  }
  toasts.success(t('rag.reindexed', { n: rag.status?.indexed_files ?? 0 }));
  refresh();
}

// --- Embedding backend switch -----------------------------------------------
const embedderChoice = ref<'hash' | 'ollama'>('hash');
const embedderModel = ref('');
const switchingEmbedder = ref(false);
const embedderError = ref('');

watch(
  () => rag.status?.backend,
  (backend) => {
    if (!backend) return;
    if (backend.startsWith('ollama:')) {
      embedderChoice.value = 'ollama';
      embedderModel.value = backend.slice('ollama:'.length);
    } else {
      embedderChoice.value = 'hash';
    }
  },
  { immediate: true },
);

async function applyEmbedder() {
  if (!workspace.currentFolder || switchingEmbedder.value) return;
  switchingEmbedder.value = true;
  embedderError.value = '';
  try {
    const config: RagEmbedderConfig =
      embedderChoice.value === 'hash'
        ? { kind: 'hash' }
        : { kind: 'ollama', model: embedderModel.value.trim(), base_url: null };
    await ragSetEmbedder(workspace.currentFolder, config);
    await rag.refreshStatus(workspace.currentFolder);
    refresh();
  } catch (e) {
    embedderError.value = String(e);
  } finally {
    switchingEmbedder.value = false;
  }
}

function switchToGlobal() {
  emit('switch-to-global', query.value);
}

function onKey(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Tab') {
    e.preventDefault();
    switchToGlobal();
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (hits.value.length > 0) {
      selectedIdx.value = Math.min(selectedIdx.value + 1, hits.value.length - 1);
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    selectedIdx.value = Math.max(selectedIdx.value - 1, 0);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const hit = hits.value[selectedIdx.value];
    if (hit) void openHit(hit);
  }
}

function onDocKeydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  }
}

watch(
  () => props.open,
  (v) => {
    if (v) document.addEventListener('keydown', onDocKeydown, true);
    else document.removeEventListener('keydown', onDocKeydown, true);
  },
  { immediate: true },
);
onBeforeUnmount(() => document.removeEventListener('keydown', onDocKeydown, true));

const indexLine = computed(() => {
  const st = rag.status;
  if (!st) return '';
  if (st.indexed_files === 0) return t('rag.notIndexed');
  return t('rag.indexedCounter', {
    indexed: String(st.indexed_files),
    total: String(st.total_files),
    chunks: String(st.total_chunks),
  });
});
</script>

<template>
  <Teleport to="body">
    <Transition name="rag-pop">
      <div v-if="open" class="rag__backdrop" @click.self="emit('close')">
        <div class="rag" role="dialog" aria-modal="true" :aria-label="t('ragPro.modeSemantic')">
          <!-- Header with input + mode segmented capsule -->
          <div class="rag__header">
            <span class="rag__icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="8" cy="8" r="2.2" />
                <circle cx="3" cy="4.5" r="1.3" />
                <circle cx="13" cy="4.5" r="1.3" />
                <circle cx="3.5" cy="12" r="1.3" />
                <circle cx="12.5" cy="12" r="1.3" />
                <line x1="4.1" y1="5.3" x2="6.2" y2="6.8" />
                <line x1="11.9" y1="5.3" x2="9.8" y2="6.8" />
                <line x1="4.5" y1="11.2" x2="6.4" y2="9.4" />
                <line x1="11.5" y1="11.2" x2="9.6" y2="9.4" />
              </svg>
            </span>
            <input
              ref="inputRef"
              v-model="query"
              class="rag__input"
              :placeholder="t('rag.placeholder')"
              spellcheck="false"
              @keydown="onKey"
            />
            <span v-if="loading" class="rag__loading" aria-hidden="true">…</span>

            <div
              v-jelly-glider="'pill'"
              class="rag__mode-segmented"
              role="tablist"
              :aria-label="t('ragPro.modeSemantic')"
            >
              <button
                type="button"
                role="tab"
                tabindex="-1"
                aria-selected="true"
                class="rag__mode-btn is-active"
                :title="t('ragPro.modeSemantic')"
              >
                <span class="rag__mode-icon" aria-hidden="true">
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="8" cy="8" r="2.2" />
                    <circle cx="3" cy="4.5" r="1.2" />
                    <circle cx="13" cy="4.5" r="1.2" />
                    <circle cx="8" cy="13" r="1.2" />
                    <line x1="4.1" y1="5.3" x2="6.2" y2="6.8" />
                    <line x1="11.9" y1="5.3" x2="9.8" y2="6.8" />
                    <line x1="8" y1="10.2" x2="8" y2="11.8" />
                  </svg>
                </span>
                <span class="rag__mode-text">{{ t('ragPro.modeSemantic') }}</span>
              </button>
              <button
                type="button"
                role="tab"
                tabindex="-1"
                aria-selected="false"
                class="rag__mode-btn"
                :title="t('search.switchToExact', { key: shortcutKey })"
                @click="switchToGlobal"
              >
                <span class="rag__mode-icon" aria-hidden="true">
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                    <circle cx="7" cy="7" r="4.5" />
                    <line x1="10.5" y1="10.5" x2="14" y2="14" />
                  </svg>
                </span>
                <span class="rag__mode-text">{{ t('ragPro.modeExact') }}</span>
                <kbd class="rag__mode-kbd">Tab</kbd>
              </button>
            </div>
          </div>

          <!-- Instant Local Fallback status bar (never blocks search input) -->
          <div v-if="isLocalFallback" class="rag__fallback-bar" role="status">
            <div class="rag__fallback-info">
              <span class="rag__fallback-badge">{{ t('ragPro.localFallbackBadge') }}</span>
              <span class="rag__fallback-hint" :title="t('ragPro.localFallbackHint')">{{ t('ragPro.localFallbackHint') }}</span>
            </div>
            <div class="rag__fallback-actions">
              <button
                v-if="!settings.ragEnabled"
                type="button"
                class="rag__btn rag__btn--small"
                @click="emit('open-settings')"
              >
                {{ t('rag.openSettings') }}
              </button>
              <button
                v-else-if="workspace.currentFolder && !rag.status?.ready"
                type="button"
                class="rag__btn rag__btn--small rag__btn--primary"
                :disabled="rag.indexing"
                @click="onReindex"
              >
                {{ rag.indexing ? t('rag.indexing') : t('rag.buildIndex') }}
              </button>
            </div>
          </div>

          <!-- Empty / Error / Results -->
          <div v-if="!query.trim()" class="rag__empty">
            <p class="rag__empty-lead">{{ t('rag.tryQueries') }}</p>
            <p v-if="!isLocalFallback" class="rag__status">{{ indexLine }}</p>
            <p v-else class="rag__status">{{ t('ragPro.localFallbackHint') }}</p>
          </div>
          <div v-else-if="error" class="rag__empty" role="alert">
            {{ t('toast.searchFailed', { error }) }}
          </div>
          <div v-else-if="!hits.length && !loading" class="rag__empty">
            {{ t('rag.noResults') }}
          </div>
          <div
            v-else
            v-jelly-glider="{ variant: 'row', activeSelector: '.rag__hit--active', dot: false }"
            class="rag__results"
          >
            <div
              v-for="(hit, i) in hits"
              :key="(hit.tabId || hit.path) + ':' + hit.chunk_idx"
              class="rag__hit"
              :class="{ 'rag__hit--active': i === selectedIdx }"
              @click="openHit(hit)"
              @mouseenter="selectedIdx = i"
            >
              <div class="rag__hit-row1">
                <div class="rag__hit-title-group">
                  <span class="rag__hit-name" :title="hit.name">{{ hit.name }}</span>
                  <span v-if="hit.line" class="rag__hit-line">L{{ hit.line }}</span>
                  <span v-else class="rag__hit-path" :title="hit.path">{{ shortPath(hit.path) }}</span>
                </div>

                <div class="rag__hit-actions">
                  <div
                    class="rag__meter"
                    :title="t('ragPro.similarity', { pct: scorePercent(hit.score) })"
                  >
                    <span class="rag__meter-track" aria-hidden="true">
                      <span
                        class="rag__meter-fill"
                        :style="{ width: `${scorePercent(hit.score)}%` }"
                      ></span>
                    </span>
                    <span class="rag__meter-label">
                      {{ t('ragPro.similarity', { pct: scorePercent(hit.score) }) }}
                    </span>
                  </div>

                  <button
                    type="button"
                    class="rag__wikilink-btn"
                    :title="t('ragPro.insertWikilink')"
                    @click.stop="insertWikilink(hit)"
                  >
                    <span class="rag__wikilink-glyph" aria-hidden="true">[[</span>
                    <span class="rag__wikilink-text">{{ t('ragPro.insertWikilink') }}</span>
                  </button>
                </div>
              </div>

              <div class="rag__hit-snippet">{{ hit.snippet }}</div>
            </div>
          </div>

          <!-- Embedder selector (desktop workspace with RAG enabled) -->
          <div v-if="workspace.currentFolder && settings.ragEnabled" class="rag__embedder">
            <label class="rag__embedder-label" for="rag-embedder-select">{{ t('rag.embedder') }}</label>
            <select
              id="rag-embedder-select"
              v-model="embedderChoice"
              class="rag__embedder-select"
            >
              <option value="hash">{{ t('rag.embedderHash') }}</option>
              <option value="ollama">{{ t('rag.embedderOllama') }}</option>
            </select>
            <input
              v-if="embedderChoice === 'ollama'"
              v-model="embedderModel"
              class="rag__embedder-model"
              :placeholder="t('rag.embedderModelPlaceholder')"
              spellcheck="false"
            />
            <button
              type="button"
              class="rag__btn rag__btn--small"
              :disabled="switchingEmbedder || (embedderChoice === 'ollama' && !embedderModel.trim())"
              @click="applyEmbedder"
            >
              {{ switchingEmbedder ? '…' : t('rag.embedderApply') }}
            </button>
          </div>
          <div v-if="embedderError" class="rag__embedder-error">{{ embedderError }}</div>

          <!-- Footer -->
          <div class="rag__footer">
            <span v-if="!isLocalFallback && rag.status?.ready" class="rag__footer-status">
              {{ indexLine }}
            </span>
            <span v-else class="rag__footer-status">
              {{ t('ragPro.localFallbackBadge') }}
            </span>

            <span class="rag__hints">
              <span class="rag__hint-nav">{{ t('rag.hintNav') }}</span>
              <button
                v-if="workspace.currentFolder && settings.ragEnabled"
                type="button"
                class="rag__btn rag__btn--small"
                :disabled="rag.indexing"
                @click="onReindex"
              >
                {{ rag.indexing ? t('rag.indexing') : t('rag.reindex') }}
              </button>
            </span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style>
.rag__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(8, 12, 24, 0.42);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 10vh 12px 16px;
  z-index: var(--z-modal);
  box-sizing: border-box;
}

.rag {
  width: min(780px, 100%);
  max-height: 78vh;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(28px) saturate(195%);
  -webkit-backdrop-filter: blur(28px) saturate(195%);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 28%, var(--border));
  border-radius: 18px;
  box-shadow:
    0 28px 76px -16px rgba(0, 0, 0, 0.38),
    0 0 0 1px color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent),
    inset 0 1px 0 color-mix(in srgb, #ffffff 18%, transparent);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
}

.rag__header {
  position: relative;
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--border);
  padding: 4px 14px;
  gap: 10px;
  min-width: 0;
}

.rag__header::after {
  content: '';
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: -1px;
  height: 1.5px;
  background: linear-gradient(
    90deg,
    transparent,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 56%, #7c3aed),
    #38bdf8,
    transparent
  );
  opacity: 0.58;
  pointer-events: none;
}

.rag__icon {
  font-size: 16px;
  line-height: 1;
  flex-shrink: 0;
}

.rag__input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  padding: 12px 0;
  font: 14px var(--font-ui);
  color: var(--text);
}

.rag__input::placeholder {
  color: var(--text-faint);
}

.rag__loading {
  color: var(--accent);
  font-size: 16px;
  flex-shrink: 0;
}

/* Top mode segmented capsule */
.rag__mode-segmented {
  display: inline-flex;
  align-items: center;
  background: color-mix(in srgb, var(--bg-soft, rgba(0, 0, 0, 0.05)) 86%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 20%, var(--border));
  border-radius: 999px;
  padding: 2px;
  gap: 2px;
  flex-shrink: 0;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.04);
  --jelly-bg: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--bg-elev, #ffffff)),
    color-mix(in srgb, #7c3aed 12%, var(--bg-elev, #ffffff))
  );
  --jelly-radius: 999px;
  --jelly-shadow: 0 1px 4px rgba(0, 0, 0, 0.1);
}

.rag__mode-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0 10px;
  height: 26px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
  user-select: none;
  white-space: nowrap;
  min-width: 0;
}

.rag__mode-btn:hover:not(.is-active) {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 6%, transparent);
}

.rag__mode-btn.is-active {
  color: var(--text);
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--bg-elev, #ffffff)),
    color-mix(in srgb, #7c3aed 12%, var(--bg-elev, #ffffff))
  );
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
  font-weight: 600;
}

.rag__mode-segmented[data-jelly-ready="true"] .rag__mode-btn.is-active {
  background: transparent;
  box-shadow: none;
}

.rag__mode-icon {
  font-size: 11.5px;
  line-height: 1;
}

.rag__mode-text {
  line-height: 1;
}

.rag__mode-kbd {
  font-size: 9px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--border) 72%, transparent);
  color: var(--text-faint);
  font-family: var(--font-mono, monospace);
  margin-left: 1px;
}

/* Instant Local Fallback aurora strip */
.rag__fallback-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent),
    color-mix(in srgb, #7c3aed 9%, transparent),
    color-mix(in srgb, #38bdf8 8%, transparent)
  );
  border-bottom: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--border));
}

.rag__fallback-info {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.rag__fallback-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--accent-fg, #ffffff);
  background: linear-gradient(
    135deg,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 45%, #7c3aed)
  );
  box-shadow: 0 2px 10px -3px color-mix(in srgb, var(--accent, #ff9f40) 55%, transparent);
  white-space: nowrap;
  flex-shrink: 0;
}

.rag__fallback-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rag__fallback-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* Empty state */
.rag__empty {
  padding: 34px 20px;
  color: var(--text-faint);
  text-align: center;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: center;
}

.rag__empty p {
  margin: 0;
  line-height: 1.6;
}

.rag__empty-lead {
  color: var(--text-muted);
}

.rag__status {
  font-size: 11.5px;
  color: var(--text-faint);
}

/* Results list */
.rag__results {
  flex: 1;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 8px 10px;
  --jelly-bg: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent),
    color-mix(in srgb, #7c3aed 10%, transparent)
  );
  --jelly-radius: 13px;
  --jelly-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent, #ff9f40) 32%, transparent),
    0 6px 18px -10px color-mix(in srgb, var(--accent, #ff9f40) 45%, transparent);
}

.rag__hit {
  position: relative;
  z-index: 1;
  padding: 7px 10px;
  margin: 2px 0;
  border-radius: 10px;
  border: 1px solid transparent;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.rag__hit:hover,
.rag__hit--active {
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 24%, transparent);
}

.rag__results[data-jelly-ready="true"] .rag__hit--active {
  background: transparent;
  border-color: transparent;
}

.rag__hit-row1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
  min-width: 0;
}

.rag__hit-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.rag__hit-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rag__hit-line {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  color: var(--accent, #ff9f40);
  font-size: 10px;
  font-weight: 600;
  font-family: var(--font-mono, monospace);
}

.rag__hit-path {
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.rag__hit-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* Aurora similarity meter */
.rag__meter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-soft, rgba(128, 128, 128, 0.08)) 85%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 18%, var(--border));
}

.rag__meter-track {
  width: 52px;
  height: 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--border) 85%, transparent);
  overflow: hidden;
  flex-shrink: 0;
}

.rag__meter-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--accent, #ff9f40),
    #a855f7 58%,
    #38bdf8
  );
  box-shadow: 0 0 8px color-mix(in srgb, var(--accent, #ff9f40) 45%, transparent);
  transition: width 0.25s cubic-bezier(0.22, 1, 0.36, 1);
}

.rag__meter-label {
  font-size: 10.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  white-space: nowrap;
}

/* Inline insert [[wikilink]] button */
.rag__wikilink-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 34%, var(--border));
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--bg-elev)),
    color-mix(in srgb, #7c3aed 10%, var(--bg-elev))
  );
  color: var(--accent, #ff9f40);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: transform 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease, background 0.14s ease;
}

.rag__wikilink-btn:hover {
  border-color: var(--accent, #ff9f40);
  background: linear-gradient(
    135deg,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 56%, #7c3aed)
  );
  color: var(--accent-fg, #ffffff);
  box-shadow: 0 4px 12px -4px color-mix(in srgb, var(--accent, #ff9f40) 55%, transparent);
  transform: translateY(-0.5px);
}

.rag__wikilink-glyph {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  opacity: 0.85;
}

.rag__hit-snippet {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.52;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

/* Embedder row */
.rag__embedder {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px 4px;
  font-size: 11px;
  color: var(--text-faint);
  flex-wrap: wrap;
}

.rag__embedder-label {
  flex-shrink: 0;
}

.rag__embedder-select,
.rag__embedder-model {
  font-size: 11px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-elev, var(--bg));
  color: var(--text);
  min-width: 0;
}

.rag__embedder-model {
  flex: 1;
}

.rag__embedder-error {
  padding: 4px 14px 0;
  font-size: 11px;
  color: var(--danger, #d33);
  word-break: break-all;
}

/* Footer */
.rag__footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 14px;
  font-size: 11px;
  color: var(--text-faint);
  border-top: 1px solid var(--border);
  gap: 10px;
}

.rag__footer-status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rag__hints {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.rag__btn {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  padding: 6px 14px;
  font-size: 12px;
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.14s ease;
  white-space: nowrap;
}

.rag__btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.rag__btn:disabled {
  opacity: 0.6;
  cursor: progress;
}

.rag__btn--primary {
  background: linear-gradient(
    135deg,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 64%, #7c3aed)
  );
  color: var(--accent-fg, #ffffff);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 70%, transparent);
  font-weight: 600;
  box-shadow: 0 5px 14px -4px color-mix(in srgb, var(--accent, #ff9f40) 48%, transparent);
}

.rag__btn--primary:hover:not(:disabled) {
  color: var(--accent-fg, #ffffff);
  filter: brightness(1.06);
}

.rag__btn--small {
  padding: 4px 10px;
  font-size: 11px;
}

/* Pop transition */
.rag-pop-enter-active {
  transition: opacity 0.2s ease;
}
.rag-pop-leave-active {
  transition: opacity 0.15s ease;
}
.rag-pop-enter-active .rag {
  transition: transform 0.24s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity 0.2s ease;
}
.rag-pop-leave-active .rag {
  transition: transform 0.15s ease, opacity 0.15s ease;
}
.rag-pop-enter-from,
.rag-pop-leave-to {
  opacity: 0;
}
.rag-pop-enter-from .rag {
  opacity: 0;
  transform: scale(0.97) translateY(-8px);
}
.rag-pop-leave-to .rag {
  opacity: 0;
  transform: scale(0.985) translateY(-4px);
}

/* Mobile / narrow-viewport full-screen + safe-area adaptation */
:root.narrow-viewport .rag__backdrop {
  padding: 0;
  align-items: stretch;
}

:root.narrow-viewport .rag {
  width: 100%;
  max-width: 100%;
  height: 100%;
  max-height: 100%;
  border-radius: 0;
  border-left: none;
  border-right: none;
  border-bottom: none;
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
}

:root.narrow-viewport .rag__header {
  flex-wrap: wrap;
  padding: 10px 12px 8px;
  gap: 8px;
}

:root.narrow-viewport .rag__input {
  font-size: 15px;
  padding: 8px 0;
  min-width: 140px;
}

:root.narrow-viewport .rag__mode-segmented {
  width: 100%;
  justify-content: stretch;
}

:root.narrow-viewport .rag__mode-btn {
  flex: 1;
  height: 34px;
  font-size: 12px;
}

:root.narrow-viewport .rag__mode-kbd {
  display: none;
}

:root.narrow-viewport .rag__fallback-bar {
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 12px;
}

:root.narrow-viewport .rag__fallback-hint {
  white-space: normal;
  line-height: 1.4;
}

:root.narrow-viewport .rag__hit {
  padding: 12px;
}

:root.narrow-viewport .rag__hit-row1 {
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

:root.narrow-viewport .rag__hit-actions {
  width: 100%;
  justify-content: space-between;
}

:root.narrow-viewport .rag__wikilink-btn {
  height: 32px;
  padding: 0 12px;
  font-size: 12px;
}

:root.narrow-viewport .rag__footer {
  padding: 10px 12px;
}

:root.narrow-viewport .rag__hint-nav {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .rag-pop-enter-active,
  .rag-pop-leave-active,
  .rag-pop-enter-active .rag,
  .rag-pop-leave-active .rag,
  .rag__hit,
  .rag__btn,
  .rag__mode-btn,
  .rag__meter-fill,
  .rag__wikilink-btn {
    transition-duration: 0.01ms !important;
  }
}
</style>
