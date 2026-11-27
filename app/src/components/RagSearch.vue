<script setup lang="ts">
/**
 * v2.3 Local RAG / semantic-search panel.
 *
 * Opens on ⌘⇧F when `settings.ragEnabled` is on. Talks to the Rust
 * `rag` module via `useRagStore`. Same modal shape as GlobalSearch so
 * the muscle-memory carries over — but ranks by cosine similarity, not
 * substring match.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { ragSetEmbedder, type RagEmbedderConfig } from '../lib/commands';
import { useRagStore, type RagHit } from '../stores/rag';
import { useFiles } from '../composables/useFiles';
import { useWorkspaceStore } from '../stores/workspace';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { isMacOS } from '../lib/platform';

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
const settings = useSettingsStore();

const shortcutKey = computed(() => (isMacOS() ? '⌘⇧F' : 'Ctrl+Shift+F'));

const query = ref('');
const hits = ref<RagHit[]>([]);
const selectedIdx = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);
let debounceTimer: number | null = null;

watch(
  () => props.open,
  async (v) => {
    if (v) {
      if (props.prefill !== undefined) {
        query.value = props.prefill;
      }
      await nextTick();
      inputRef.value?.focus();
      inputRef.value?.select();
      // Refresh status when opened so the "X of Y indexed" line is fresh.
      await rag.refreshStatus(workspace.currentFolder);
      if (query.value) doSearch();
    }
  }
);

watch(
  () => props.prefill,
  async (newPrefill) => {
    if (newPrefill !== undefined) {
      if (newPrefill !== query.value) {
        query.value = newPrefill;
      }
      if (props.open) {
        await nextTick();
        inputRef.value?.focus();
        inputRef.value?.select();
        if (query.value) doSearch();
      }
    }
  }
);

watch(query, () => {
  if (debounceTimer != null) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(doSearch, 220);
});

// #92 — keep the keyboard-selected hit scrolled into view, matching the
// CommandPalette / QuickSwitcher behaviour (arrow-down past the fold was
// hiding the highlighted result here).
watch(selectedIdx, async () => {
  await nextTick();
  const item = document.querySelectorAll<HTMLElement>('.rag__results .rag__hit')[selectedIdx.value];
  item?.scrollIntoView({ block: 'nearest' });
});

async function doSearch() {
  const q = query.value.trim();
  if (!q) {
    hits.value = [];
    return;
  }
  hits.value = await rag.search(workspace.currentFolder, q, 20);
  selectedIdx.value = 0;
}

function shortPath(p: string) {
  const folder = workspace.currentFolder;
  if (folder && p.startsWith(folder)) {
    return p.slice(folder.length).replace(/^[\\/]/, '');
  }
  return p.split(/[\\/]/).slice(-2).join('/');
}

async function openHit(hit: RagHit) {
  emit('close');
  await files.openPath(hit.path);
  // Best-effort: scroll to the chunk's char offset. PaneContent listens
  // for this event and seeks the editor cursor.
  window.dispatchEvent(
    new CustomEvent('solomd:rag-goto', {
      detail: { path: hit.path, charStart: hit.char_start, charEnd: hit.char_end },
    })
  );
}

async function onReindex() {
  await rag.reindex(workspace.currentFolder);
  if (rag.lastError) {
    toasts.error(t('rag.reindexFailed', { error: String(rag.lastError) }));
    return;
  }
  toasts.success(t('rag.reindexed', { n: rag.status?.indexed_files ?? 0 }));
  if (query.value) doSearch();
}

// --- Embedding backend switch ------------------------------------------------
// The index DB persists its backend; switching rebuilds everything on the
// Rust side (probe first, so a dead Ollama or unpulled model fails before
// any vector is wiped). Choice initializes from the reported backend id:
// "hash-trigram-256" or "ollama:<model>".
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
    if (query.value) doSearch();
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
  // CJK/IME guard — see CommandPalette.vue for rationale.
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Tab') {
    e.preventDefault();
    switchToGlobal();
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    selectedIdx.value = Math.min(selectedIdx.value + 1, hits.value.length - 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    selectedIdx.value = Math.max(selectedIdx.value - 1, 0);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const hit = hits.value[selectedIdx.value];
    if (hit) openHit(hit);
  }
}

// Unified Esc-to-close (DsModal baseline): a document-level capture listener
// mounted while the panel is open, so Esc works no matter where focus sits —
// not only inside the input. IME guard per CommandPalette.vue: Esc must
// first cancel pinyin candidates, not close the dialog.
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

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c)
  );
}

const indexLine = computed(() => {
  const st = rag.status;
  if (!st) return '';
  if (st.indexed_files === 0) return t('rag.notIndexed');
  return t('rag.indexedCounter', {
    indexed: String(st.indexed_files),
    total: String(st.total_files),    chunks: String(st.total_chunks),
  });
});

const scoreColor = (score: number) => {
  // Map cosine [-1,1] → opacity; we mostly see [0, 0.6] in practice.
  const clamped = Math.max(0, Math.min(1, score * 1.3));
  return `rgba(var(--accent-rgb, 255, 159, 64), ${0.35 + clamped * 0.65})`;
};
</script>

<template>
  <Teleport to="body">
    <Transition name="rag-pop">
      <div v-if="open" class="rag__backdrop" @click.self="emit('close')">
        <div class="rag" role="dialog" aria-modal="true" aria-label="Semantic search">
      <div class="rag__header">
        <span class="rag__icon" aria-hidden="true">⌕</span>
        <input
          ref="inputRef"
          v-model="query"
          @keydown="onKey"
          class="rag__input"
          :placeholder="t('rag.placeholder')"
          spellcheck="false"
        />
        <span v-if="rag.searching" class="rag__loading">…</span>
        <div
          v-jelly-glider="'pill'"
          class="search-mode-segmented"
          role="tablist"
          aria-label="Search mode"
        >
          <button
            type="button"
            role="tab"
            tabindex="-1"
            aria-selected="true"
            class="search-mode-btn is-active"
            :title="t('search.modeSemantic')"
          >
            <span class="search-mode-btn__icon" aria-hidden="true">⌕</span>
            <span class="search-mode-btn__text">{{ t('search.modeSemantic') }}</span>
          </button>
          <button
            type="button"
            role="tab"
            tabindex="-1"
            aria-selected="false"
            class="search-mode-btn"
            :title="t('search.switchToExact', { key: shortcutKey })"
            @click="switchToGlobal"
          >
            <span class="search-mode-btn__icon" aria-hidden="true">🔍</span>
            <span class="search-mode-btn__text">{{ t('search.modeExact') }}</span>
            <kbd class="search-mode-btn__kbd">Tab</kbd>
          </button>
        </div>
      </div>

      <div v-if="!settings.ragEnabled" class="rag__empty">
        <p>{{ t('rag.disabledHeading') }}</p>
        <button class="rag__btn rag__btn--primary" @click="emit('open-settings')">
          {{ t('rag.openSettings') }}
        </button>
      </div>
      <div v-else-if="!workspace.currentFolder" class="rag__empty">
        {{ t('rag.openFolder') }}
      </div>
      <div v-else-if="!rag.status?.ready" class="rag__empty">
        <p>{{ t('rag.notIndexed') }}</p>
        <button
          class="rag__btn rag__btn--primary"
          :disabled="rag.indexing"
          @click="onReindex"
        >
          {{ rag.indexing ? t('rag.indexing') : t('rag.buildIndex') }}
        </button>
      </div>
      <div v-else-if="!query.trim()" class="rag__empty">
        <p>{{ t('rag.tryQueries') }}</p>
        <p class="rag__status">{{ indexLine }}</p>
      </div>
      <div v-else-if="!hits.length && !rag.searching" class="rag__empty">
        {{ t('rag.noResults') }}
      </div>
      <div
        v-else
        v-jelly-glider="{ variant: 'row', activeSelector: '.rag__hit--active', dot: false }"
        class="rag__results"
      >
        <div
          v-for="(hit, i) in hits"
          :key="hit.path + ':' + hit.chunk_idx"
          class="rag__hit"
          :class="{ 'rag__hit--active': i === selectedIdx }"
          @click="openHit(hit)"
          @mouseenter="selectedIdx = i"
        >
          <div class="rag__hit-row1">
            <span
              class="rag__score"
              :style="{ background: scoreColor(hit.score) }"
              :title="`cosine ${hit.score.toFixed(3)}`"
            >
              {{ hit.score.toFixed(2) }}
            </span>
            <span class="rag__score-bar" aria-hidden="true">
              <span
                class="rag__score-fill"
                :style="{ width: `${Math.round(Math.max(0, Math.min(1, hit.score)) * 100)}%` }"
              ></span>
            </span>
            <span class="rag__hit-name">{{ hit.name }}</span>
            <span class="rag__hit-path">{{ shortPath(hit.path) }}</span>
          </div>
          <div class="rag__hit-snippet" v-html="escapeHtml(hit.snippet)"></div>
        </div>
      </div>

      <div v-if="workspace.currentFolder" class="rag__embedder">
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
          class="rag__btn rag__btn--small"
          :disabled="switchingEmbedder || (embedderChoice === 'ollama' && !embedderModel.trim())"
          @click="applyEmbedder"
        >
          {{ switchingEmbedder ? '…' : t('rag.embedderApply') }}
        </button>
      </div>
      <div v-if="embedderError" class="rag__embedder-error">{{ embedderError }}</div>

      <div class="rag__footer">
        <span v-if="rag.status?.ready">{{ indexLine }}</span>
        <span v-else></span>
        <span class="rag__hints">
          <span>{{ t('rag.hintNav') }}</span>
          <button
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

<style scoped>
.rag__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 10vh;
  z-index: var(--z-modal);
}
.rag {
  width: min(760px, 94vw);
  max-height: 76vh;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(26px) saturate(190%);
  -webkit-backdrop-filter: blur(26px) saturate(190%);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 26%, var(--border));
  border-radius: 17px;
  box-shadow:
    0 26px 70px -16px rgba(0, 0, 0, 0.36),
    0 0 0 1px color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.rag__header {
  position: relative;
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--border);
  padding: 0 14px;
  gap: 10px;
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
    color-mix(in srgb, var(--accent, #ff9f40) 68%, #7c3aed),
    transparent
  );
  opacity: 0.48;
  pointer-events: none;
}
.rag__icon {
  font-size: 16px;
  color: var(--accent);
}
.rag__input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  padding: 14px 0;
  font: 14px var(--font-ui);
  color: var(--text);
}
.rag__loading {
  color: var(--accent);
  font-size: 16px;
}
.rag__empty {
  padding: 32px;
  color: var(--text-faint);
  text-align: center;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  align-items: center;
}
.rag__empty p {
  margin: 0;
  line-height: 1.6;
}
.rag__status {
  font-size: 11px;
  color: var(--text-faint);
}
.rag__results {
  flex: 1;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 7px 8px;
  --jelly-bg: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent),
    color-mix(in srgb, var(--accent, #ff9f40) 7%, rgba(124, 58, 237, 0.1))
  );
  --jelly-radius: 12px;
  --jelly-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent, #ff9f40) 30%, transparent),
    0 4px 14px -8px color-mix(in srgb, var(--accent, #ff9f40) 45%, transparent);
}
.rag__hit {
  position: relative;
  z-index: 1;
  padding: 10px 12px;
  margin: 2px 0;
  border-radius: 12px;
  cursor: pointer;
  transition: background 0.12s ease;
}
.rag__hit:hover,
.rag__hit--active {
  background: color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
}
.rag__results[data-jelly-ready="true"] .rag__hit--active {
  background: transparent;
}
.rag__hit-row1 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.rag__score {
  font-size: 10.5px;
  font-weight: 700;
  font-family: var(--font-mono);
  color: var(--accent-fg, white);
  background: var(--accent);
  padding: 2px 8px;
  border-radius: 999px;
  min-width: 38px;
  text-align: center;
  flex-shrink: 0;
}
.rag__score-bar {
  width: 44px;
  height: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--border) 80%, transparent);
  overflow: hidden;
  flex-shrink: 0;
}
.rag__score-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 68%, #7c3aed)
  );
}
.rag__hit-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.rag__hit-path {
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  text-align: right;
}
.rag__hit-snippet {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.rag__embedder {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px 0;
  font-size: 11px;
  color: var(--text-faint);
}
.rag__embedder-label {
  flex-shrink: 0;
}
.rag__embedder-select,
.rag__embedder-model {
  font-size: 11px;
  padding: 3px 10px;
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
.rag__hints {
  display: flex;
  align-items: center;
  gap: 12px;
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
    color-mix(in srgb, var(--accent, #ff9f40) 68%, #7c3aed)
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
.search-mode-segmented {
  display: inline-flex;
  align-items: center;
  background: var(--bg-soft, rgba(0, 0, 0, 0.04));
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--border));
  border-radius: 9px;
  padding: 2px;
  gap: 2px;
  flex-shrink: 0;
  box-shadow: inset 0 1px 1.5px rgba(0, 0, 0, 0.03);
  --jelly-bg: var(--bg-elev, #ffffff);
  --jelly-radius: 7px;
  --jelly-shadow: 0 1px 3px rgba(0, 0, 0, 0.09);
}
.search-mode-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0 9px;
  height: 24px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: all 0.15s cubic-bezier(0.16, 1, 0.3, 1);
  user-select: none;
  white-space: nowrap;
  min-width: 0;
}
.search-mode-btn:hover:not(.is-active) {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 6%, transparent);
}
.search-mode-btn.is-active {
  color: var(--text, #0f172a);
  background: var(--bg-elev, #ffffff);
  box-shadow: 0 1px 2.5px rgba(0, 0, 0, 0.08), 0 0.5px 1px rgba(0, 0, 0, 0.04);
  font-weight: 600;
}
.search-mode-segmented[data-jelly-ready="true"] .search-mode-btn.is-active {
  background: transparent;
  box-shadow: none;
}
.search-mode-btn__icon {
  font-size: 11px;
  line-height: 1;
}
.search-mode-btn__text {
  line-height: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.search-mode-btn__kbd {
  font-size: 9px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--border) 70%, transparent);
  color: var(--text-faint);
  font-family: var(--font-mono, monospace);
  margin-left: 2px;
}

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

@media (prefers-reduced-motion: reduce) {
  .rag-pop-enter-active,
  .rag-pop-leave-active,
  .rag-pop-enter-active .rag,
  .rag-pop-leave-active .rag,
  .rag__hit,
  .rag__btn,
  .search-mode-btn {
    transition-duration: 0.01ms !important;
  }
}
</style>
