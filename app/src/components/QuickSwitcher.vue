<script setup lang="ts">
/**
 * v2.5 — VSCode-style ⌘P quick file switcher.
 *
 * Empty input  → MRU (workspace.recentFiles) then MFU (recentEdits).
 * Typing       → fuzzy filter via recentEdits.topN(n, query).
 * ↑/↓ Enter    → navigate + open. Esc / outside-click close.
 *
 * Lists open tabs as `extra` so an unsaved Untitled tab is reachable too.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useWorkspaceStore } from '../stores/workspace';
import { scorePath, useRecentEditsStore } from '../stores/recentEdits';
import { notePathKey } from '../lib/note-document';
import { useTabsStore } from '../stores/tabs';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const workspace = useWorkspaceStore();
const recentEdits = useRecentEditsStore();
const tabs = useTabsStore();
const files = useFiles();
const { t } = useI18n();

const query = ref('');
const selectedIdx = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLUListElement | null>(null);
const TOP_N = 50;

const openTabPaths = computed(() => tabs.tabs.map((tab) => tab.filePath).filter((p): p is string => !!p));

const results = computed(() => {
  if (!props.open) return [];
  const q = query.value.trim();
  const paths = recentEdits.topN(TOP_N, q, workspace.recentFiles, openTabPaths.value);
  const files = paths.map((path) => ({ key: path, name: basename(path), path, tabId: '' }));
  const drafts = tabs.tabs
    .filter((tab) => !tab.filePath && scorePath(q, tab.fileName) !== null)
    .map((tab) => ({ key: tab.id, name: tab.fileName, path: '', tabId: tab.id }));
  // Reserve room for each draft even when the recent-file list is full.
  return [...files.slice(0, Math.max(0, TOP_N - drafts.length)), ...drafts].slice(0, TOP_N);
});

function basename(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function dirname(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return idx > 0 ? path.slice(0, idx) : '';
}

watch(
  () => props.open,
  async (v) => {
    if (v) {
      query.value = '';
      selectedIdx.value = 0;
      await nextTick();
      inputRef.value?.focus();
      inputRef.value?.select();
    }
  },
  { immediate: true },
);

watch(results, () => {
  selectedIdx.value = 0;
});

watch(selectedIdx, async () => {
  await nextTick();
  const list = listRef.value;
  if (!list) return;
  const item = list.querySelectorAll<HTMLElement>('.quick-switcher__item')[selectedIdx.value];
  if (item && item.scrollIntoView) {
    item.scrollIntoView({ block: 'nearest' });
  }
});

function onKey(e: KeyboardEvent) {
  // CJK/IME guard — see CommandPalette.vue for rationale.
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (results.value.length === 0) return;
    selectedIdx.value = Math.min(selectedIdx.value + 1, results.value.length - 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (results.value.length === 0) return;
    selectedIdx.value = Math.max(selectedIdx.value - 1, 0);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    openIdx(selectedIdx.value);
  }
}

// Unified Esc-to-close (DsModal baseline): a document-level capture listener
// mounted while the switcher is open, so Esc works no matter where focus
// sits — not only inside the input. IME guard per CommandPalette.vue:
// Esc must first cancel pinyin candidates, not close the dialog.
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

async function openIdx(i: number) {
  const row = results.value[i];
  if (!row) return;
  emit('close');
  // If the path matches an already-open tab, just activate it instead of
  // re-reading from disk (which would also push it to a new window when
  // the "open in new window" setting is on — wrong behavior for ⌘P).
  const existing = tabs.tabs.find((tab) => row.tabId
    ? tab.id === row.tabId
    : tab.filePath && notePathKey(tab.filePath) === notePathKey(row.path));
  if (existing) {
    tabs.activate(existing.id);
    return;
  }
  if (row.path) await files.openPath(row.path, { bypassNewWindow: true });
}
</script>

<template>
  <Teleport to="body">
    <Transition name="qs-pop">
      <div v-if="open" class="quick-switcher__backdrop" @click.self="emit('close')">
        <div class="quick-switcher" role="dialog" aria-modal="true" aria-label="Quick file switcher">
          <div class="quick-switcher__head">
            <span class="quick-switcher__head-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
                <polyline points="13 2 13 9 20 9" />
              </svg>
            </span>
            <input
              ref="inputRef"
              v-model="query"
              @keydown="onKey"
              class="quick-switcher__input"
              :placeholder="t('quickSwitcher.placeholder')"
              spellcheck="false"
              autocomplete="off"
            />
            <kbd class="quick-switcher__esc">Esc</kbd>
          </div>
          <ul
            v-if="results.length"
            ref="listRef"
            v-jelly-glider="{ variant: 'row', activeSelector: '.quick-switcher__item--active', dot: false }"
            class="quick-switcher__list"
          >
            <li
              v-for="(row, i) in results"
              :key="row.key"
              class="quick-switcher__item"
              :class="{ 'quick-switcher__item--active': i === selectedIdx }"
              @click="openIdx(i)"
              @mouseenter="selectedIdx = i"
            >
              <span class="quick-switcher__file-icon" aria-hidden="true">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6l-4-4z" />
                  <polyline points="9 2 9 6 13 6" />
                </svg>
              </span>
              <span class="quick-switcher__name">{{ row.name }}</span>
              <span v-if="dirname(row.path)" class="quick-switcher__path">{{ dirname(row.path) }}</span>
            </li>
          </ul>
          <div class="quick-switcher__empty" v-else>
            {{ query ? t('quickSwitcher.noMatch') : t('quickSwitcher.empty') }}
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.quick-switcher__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 12vh;
  z-index: var(--z-modal);
}
.quick-switcher {
  width: min(620px, 92vw);
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(26px) saturate(190%);
  -webkit-backdrop-filter: blur(26px) saturate(190%);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 26%, var(--border));
  border-radius: 17px;
  box-shadow:
    0 26px 70px -16px rgba(0, 0, 0, 0.36),
    0 0 0 1px color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  max-height: 62vh;
}
.quick-switcher__head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border);
}
.quick-switcher__head::after {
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
.quick-switcher__head-icon {
  display: inline-flex;
  color: var(--text-muted);
  flex-shrink: 0;
  transition: color 0.18s ease, transform 0.2s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.quick-switcher:focus-within .quick-switcher__head-icon {
  color: var(--accent, #ff9f40);
  transform: scale(1.06);
}
.quick-switcher__input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  padding: 0;
  font: 500 14.5px/1.4 var(--font-ui);
  color: var(--text);
  caret-color: var(--accent, #ff9f40);
}
.quick-switcher__input::placeholder {
  color: var(--text-faint);
  font-weight: 400;
}
.quick-switcher__esc {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--bg-hover);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-faint);
  flex-shrink: 0;
  user-select: none;
}
.quick-switcher__list {
  list-style: none;
  margin: 0;
  padding: 7px 6px;
  overflow-x: hidden;
  overflow-y: auto;
  --jelly-bg: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent),
    color-mix(in srgb, var(--accent, #ff9f40) 7%, rgba(124, 58, 237, 0.1))
  );
  --jelly-radius: 12px;
  --jelly-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent, #ff9f40) 30%, transparent),
    0 4px 14px -8px color-mix(in srgb, var(--accent, #ff9f40) 45%, transparent);
}
.quick-switcher__item {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 2px 2px;
  padding: 8px 14px;
  border-radius: 12px;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  transition: background 0.12s ease;
}
.quick-switcher__item--active {
  background: color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
}
.quick-switcher__list[data-jelly-ready="true"] .quick-switcher__item--active {
  background: transparent;
}
.quick-switcher__item--active::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 99px;
  background: linear-gradient(
    180deg,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 68%, #7c3aed)
  );
  box-shadow: 0 0 8px color-mix(in srgb, var(--accent, #ff9f40) 55%, transparent);
}
.quick-switcher__file-icon {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-soft);
  border: 1px solid var(--border);
  color: var(--text-muted);
  flex-shrink: 0;
  transition: all 0.16s ease;
}
.quick-switcher__item--active .quick-switcher__file-icon {
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 34%, transparent);
  color: var(--accent, #ff9f40);
}
.quick-switcher__name {
  color: var(--text);
  font-weight: 500;
  flex: 0 0 auto;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.quick-switcher__item--active .quick-switcher__name {
  font-weight: 600;
}
.quick-switcher__path {
  color: var(--text-faint);
  font-size: 11px;
  font-family: var(--font-mono);
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  direction: rtl;
  text-align: left;
}
.quick-switcher__empty {
  padding: 24px 18px;
  color: var(--text-muted);
  text-align: center;
  font-size: 13px;
}

.qs-pop-enter-active {
  transition: opacity 0.2s ease;
}
.qs-pop-leave-active {
  transition: opacity 0.15s ease;
}
.qs-pop-enter-active .quick-switcher {
  transition: transform 0.24s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity 0.2s ease;
}
.qs-pop-leave-active .quick-switcher {
  transition: transform 0.15s ease, opacity 0.15s ease;
}
.qs-pop-enter-from,
.qs-pop-leave-to {
  opacity: 0;
}
.qs-pop-enter-from .quick-switcher {
  opacity: 0;
  transform: scale(0.97) translateY(-8px);
}
.qs-pop-leave-to .quick-switcher {
  opacity: 0;
  transform: scale(0.985) translateY(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .qs-pop-enter-active,
  .qs-pop-leave-active,
  .qs-pop-enter-active .quick-switcher,
  .qs-pop-leave-active .quick-switcher,
  .quick-switcher__item,
  .quick-switcher__file-icon {
    transition-duration: 0.01ms !important;
  }
}
</style>
