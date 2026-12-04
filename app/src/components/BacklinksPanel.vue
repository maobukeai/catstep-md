<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useWorkspaceIndexStore, type BacklinkRef } from '../stores/workspaceIndex';
import { useToastsStore } from '../stores/toasts';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';

const tabs = useTabsStore();
const idx = useWorkspaceIndexStore();
const toasts = useToastsStore();
const files = useFiles();
const { t } = useI18n();

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ close: []; 'toggle-collapse': [] }>();

const refs = ref<BacklinkRef[]>([]);
const loading = ref(false);
const searchQuery = ref('');
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

/** Stem (filename without extension) of the active tab's file. Used as the
 * canonical wikilink target to look up backlinks and copy `[[stem]]`. */
const activeStem = computed(() => {
  const tab = tabs.activeTab;
  if (!tab || !tab.fileName) return null;
  const stem = tab.fileName.replace(/\.[^.]+$/, '').trim();
  return stem || null;
});

const wikilinkSnippet = computed(() =>
  activeStem.value ? `[[${activeStem.value}]]` : '',
);

const filteredRefs = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return refs.value;
  return refs.value.filter(
    (r) =>
      r.from_name.toLowerCase().includes(q) ||
      r.from_path.toLowerCase().includes(q) ||
      r.context.some((line) => line.toLowerCase().includes(q)),
  );
});

async function reload() {
  if (!activeStem.value) {
    refs.value = [];
    return;
  }
  loading.value = true;
  try {
    refs.value = await idx.backlinksFor(activeStem.value);
  } finally {
    loading.value = false;
  }
}

watch(activeStem, () => {
  searchQuery.value = '';
  reload();
});

watch(
  () => idx.entries.length,
  () => {
    reload();
  },
);

onMounted(() => {
  reload();
});

onBeforeUnmount(() => {
  if (copiedTimer) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
});

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function copyWikilink() {
  const link = wikilinkSnippet.value;
  if (!link) return;
  await copyText(link);
  toasts.success(t('knowledge.wikilinkCopied', { link }));
  copied.value = true;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
    copiedTimer = null;
  }, 1600);
}

interface HighlightPart {
  text: string;
  kind: 'text' | 'wikilink' | 'query';
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Tokenize a context block into plain text, `[[wikilink]]` highlights, and
 *  active search-query matches without using v-html. */
function tokenizeContext(lines: string[]): HighlightPart[] {
  const full = lines.join('\n');
  if (!full) return [];
  const q = searchQuery.value.trim();
  const wikiParts: HighlightPart[] = [];
  const wikiRe = /(\[\[[^\]]+\]\])/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = wikiRe.exec(full)) !== null) {
    if (m.index > lastIdx) {
      wikiParts.push({ text: full.slice(lastIdx, m.index), kind: 'text' });
    }
    wikiParts.push({ text: m[1], kind: 'wikilink' });
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < full.length) {
    wikiParts.push({ text: full.slice(lastIdx), kind: 'text' });
  }

  if (!q) return wikiParts;

  const qRe = new RegExp(`(${escapeRe(q)})`, 'gi');
  const out: HighlightPart[] = [];
  for (const part of wikiParts) {
    if (part.kind !== 'text') {
      out.push(part);
      continue;
    }
    let pos = 0;
    let qm: RegExpExecArray | null;
    qRe.lastIndex = 0;
    while ((qm = qRe.exec(part.text)) !== null) {
      if (qm.index > pos) {
        out.push({ text: part.text.slice(pos, qm.index), kind: 'text' });
      }
      out.push({ text: qm[1], kind: 'query' });
      pos = qm.index + qm[0].length;
    }
    if (pos < part.text.length) {
      out.push({ text: part.text.slice(pos), kind: 'text' });
    }
  }
  return out;
}

async function openBacklink(refItem: BacklinkRef) {
  await files.openPath(refItem.from_path, { bypassNewWindow: true });
  setTimeout(() => {
    window.dispatchEvent(
      new CustomEvent('solomd:outline-goto', {
        detail: { line: refItem.line, paneId: undefined },
      }),
    );
  }, 200);
}
</script>

<template>
  <div class="backlinks">
    <header class="backlinks__head">
      <div
        class="backlinks__title-group rs-pane-title-group"
        :title="collapsed ? t('knowledge.expandPane') : t('knowledge.collapsePane')"
      >
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="backlinks__title">{{ t('backlinks.heading') }}</span>
        <span v-if="!loading" class="backlinks__count">{{ refs.length }}</span>
      </div>

      <div class="backlinks__head-right">
        <button
          v-if="!collapsed && activeStem"
          type="button"
          class="backlinks__copy-btn"
          :class="{ 'is-copied': copied }"
          :title="t('knowledge.copyWikilink')"
          :aria-label="t('knowledge.copyWikilink')"
          @pointerdown.stop
          @click.stop="copyWikilink"
        >
          <svg
            v-if="!copied"
            width="11"
            height="11"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M6.5 9.5a3 3 0 0 0 4.24 0l2-2a3 3 0 0 0-4.24-4.24l-1.1 1.1" />
            <path d="M9.5 6.5a3 3 0 0 0-4.24 0l-2 2a3 3 0 0 0 4.24 4.24l1.1-1.1" />
          </svg>
          <svg
            v-else
            width="11"
            height="11"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polyline points="3.5 8.5 6.8 11.8 12.8 4.8" />
          </svg>
          <span class="backlinks__copy-label">{{ t('knowledge.copyWikilink') }}</span>
        </button>

        <button
          class="rs-pane-close"
          type="button"
          :title="t('rightSidebar.hidePane')"
          @click.stop="emit('close')"
        >
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <line x1="3" y1="3" x2="13" y2="13"/>
            <line x1="13" y1="3" x2="3" y2="13"/>
          </svg>
        </button>
      </div>
    </header>

    <div v-show="!collapsed" class="backlinks__body">
      <div
        v-if="activeStem && (idx.ready || refs.length > 0 || searchQuery.length > 0)"
        class="backlinks__toolbar"
      >
        <div class="backlinks__search-wrap">
          <svg class="backlinks__search-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" />
          </svg>
          <input
            v-model="searchQuery"
            type="text"
            class="backlinks__search"
            :placeholder="t('knowledge.searchBacklinks')"
            spellcheck="false"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="backlinks__search-clear"
            aria-label="Clear"
            @click="searchQuery = ''"
          >
            <svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <line x1="4" y1="4" x2="12" y2="12" />
              <line x1="12" y1="4" x2="4" y2="12" />
            </svg>
          </button>
        </div>
      </div>

      <div v-if="loading" class="backlinks__empty">{{ t('backlinks.loading') }}</div>
      <div v-else-if="!idx.ready" class="backlinks__empty">{{ t('backlinks.openFolder') }}</div>
      <div v-else-if="!activeStem" class="backlinks__empty">{{ t('backlinks.noActive') }}</div>
      <div v-else-if="filteredRefs.length === 0" class="backlinks__empty">{{ t('backlinks.noResults') }}</div>

      <ul v-else class="backlinks__list">
        <li
          v-for="(r, i) in filteredRefs"
          :key="`${r.from_path}-${r.line}-${i}`"
          class="backlinks__item"
        >
          <button type="button" class="backlinks__row" @click="openBacklink(r)">
            <div class="backlinks__card-head">
              <svg class="backlinks__file-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6l-4-4z" />
                <polyline points="9 2 9 6 13 6" />
              </svg>
              <span class="backlinks__file" :title="r.from_path || r.from_name">{{ r.from_name }}</span>
              <span class="backlinks__loc">L{{ r.line }}</span>
            </div>
            <pre v-if="r.context.length > 0" class="backlinks__ctx"><template v-for="(part, pi) in tokenizeContext(r.context)" :key="pi"><mark v-if="part.kind === 'wikilink'" class="backlinks__wikilink-mark">{{ part.text }}</mark><mark v-else-if="part.kind === 'query'" class="backlinks__query-mark">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></pre>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.backlinks {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  border-left: 1px solid var(--border);
  overflow: hidden;
}
.backlinks__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 56%, var(--bg-elev));
}
.backlinks__title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.backlinks__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.backlinks__count {
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, transparent);
  border-radius: 999px;
  padding: 0 7px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
}
.backlinks__head-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.backlinks__copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 26%, var(--border));
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg));
  color: var(--accent, #ff9f40);
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.14s ease;
}
.backlinks__copy-btn:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 18%, var(--bg));
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 48%, transparent);
  transform: translateY(-0.5px);
}
.backlinks__copy-btn.is-copied {
  color: #10b981;
  border-color: color-mix(in srgb, #10b981 45%, transparent);
  background: color-mix(in srgb, #10b981 14%, var(--bg));
}
.backlinks__copy-label {
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.backlinks__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.backlinks__toolbar {
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--border);
}
.backlinks__search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 10px;
  background: var(--bg-soft);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--border));
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}
.backlinks__search-wrap:focus-within {
  background: var(--bg);
  border-color: var(--accent, #ff9f40);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
}
.backlinks__search-icon {
  flex-shrink: 0;
  color: var(--text-faint);
}
.backlinks__search {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: 11.5px var(--font-ui);
  padding: 0;
}
.backlinks__search::placeholder {
  color: var(--text-faint);
}
.backlinks__search-clear {
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-faint);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  cursor: pointer;
  flex-shrink: 0;
}
.backlinks__search-clear:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.backlinks__empty {
  padding: 24px 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.6;
}
.backlinks__list {
  list-style: none;
  margin: 0;
  padding: 8px;
  overflow-x: hidden;
  overflow-y: auto;
  flex: 1;
}
.backlinks__item + .backlinks__item {
  margin-top: 5px;
}
.backlinks__row {
  display: block;
  width: 100%;
  text-align: left;
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--bg-soft) 78%, var(--bg-elev)),
    color-mix(in srgb, var(--accent, #ff9f40) 4%, var(--bg-elev))
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 15%, var(--border));
  padding: 6px 9px;
  border-radius: 9px;
  cursor: pointer;
  min-width: 0;
  transition: border-color 0.16s ease, background 0.16s ease;
}
.backlinks__row:hover {
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 44%, var(--border));
}
.backlinks__card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
  min-width: 0;
}
.backlinks__file-icon {
  flex-shrink: 0;
  color: var(--accent, #ff9f40);
  opacity: 0.85;
}
.backlinks__file {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.backlinks__loc {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 13%, transparent);
  font-size: 10px;
  font-weight: 600;
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
}
.backlinks__ctx {
  margin: 4px 0 0;
  padding: 5px 8px;
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  border-radius: 7px;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-muted);
  white-space: pre-wrap;
  word-break: break-word;
  border-left: 2.5px solid var(--accent, #ff9f40);
}
.backlinks__wikilink-mark {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 20%, transparent),
    color-mix(in srgb, #a855f7 18%, transparent)
  );
  color: var(--accent, #ff9f40);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 34%, transparent);
  border-radius: 5px;
  padding: 0 4px;
  font-weight: 600;
}
.backlinks__query-mark {
  background: var(--accent, #ff9f40);
  color: var(--accent-fg, #ffffff);
  border-radius: 4px;
  padding: 0 3px;
  font-weight: 600;
}
@media (prefers-reduced-motion: reduce) {
  .backlinks__row,
  .backlinks__copy-btn {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
:root.narrow-viewport .backlinks .backlinks__copy-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 11.5px;
}
:root.narrow-viewport .backlinks .backlinks__search-wrap {
  min-height: 36px;
  padding: 5px 10px;
}
:root.narrow-viewport .backlinks .backlinks__search {
  font-size: 14px;
}
:root.narrow-viewport .backlinks .backlinks__row {
  padding: 11px 12px;
}
</style>
