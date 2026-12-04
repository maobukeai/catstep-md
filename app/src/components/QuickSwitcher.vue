<script setup lang="ts">
/**
 * v2.5 / Wave 3 — VSCode-style quick file switcher.
 *
 * Empty input  -> Starred notes first, then MRU (workspace.recentFiles) + MFU (recentEdits) + open drafts.
 * Typing       -> Fuzzy filter across starred, recent, open tabs, and tracked edits;
 *                 offers "Create new note <name>.md" when no exact match exists.
 * Up/Down/Enter -> Navigate + open/create. Esc / outside-click close.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useWorkspaceStore } from '../stores/workspace';
import { scorePath, useRecentEditsStore } from '../stores/recentEdits';
import { notePathKey } from '../lib/note-document';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';
import { isTauri } from '../lib/platform';
import { writeNote } from '../lib/commands';
import { joinInFolder } from '../lib/import-plan';
import type { Tab } from '../types';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const workspace = useWorkspaceStore();
const recentEdits = useRecentEditsStore();
const tabs = useTabsStore();
const settings = useSettingsStore();
const toasts = useToastsStore();
const files = useFiles();
const { t } = useI18n();

const query = ref('');
const selectedIdx = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLUListElement | null>(null);
const TOP_N = 50;

interface SwitcherRow {
  key: string;
  kind: 'file' | 'draft' | 'create';
  name: string;
  path: string;
  tabId: string;
  starred: boolean;
  starredSection: boolean;
  isOpen: boolean;
  isPinned: boolean;
}

const openTabsByPath = computed(() => {
  const map = new Map<string, Tab>();
  for (const tab of tabs.tabs) {
    if (tab.filePath) {
      map.set(notePathKey(tab.filePath), tab);
    }
  }
  return map;
});

const openTabPaths = computed(() => tabs.tabs.map((tab) => tab.filePath).filter((p): p is string => !!p));

function basename(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function dirname(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return idx > 0 ? path.slice(0, idx) : '';
}

function sanitizeCreateName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return '';
  return /\.(md|markdown|mdown|mkd|txt)$/i.test(cleaned) ? cleaned : `${cleaned}.md`;
}

const results = computed<SwitcherRow[]>(() => {
  if (!props.open) return [];
  const q = query.value.trim();
  const tabMap = openTabsByPath.value;
  const starredPaths = Array.isArray(workspace.starredFiles) ? workspace.starredFiles : [];

  const toFileRow = (path: string, starredSection: boolean): SwitcherRow => {
    const key = notePathKey(path);
    const openTab = tabMap.get(key);
    return {
      key: `file:${key}`,
      kind: 'file',
      name: basename(path),
      path,
      tabId: openTab?.id ?? '',
      starred: workspace.isStarred(path),
      starredSection,
      isOpen: !!openTab,
      isPinned: Boolean(openTab?.pinned),
    };
  };

  const draftRows: SwitcherRow[] = tabs.tabs
    .filter((tab) => !tab.filePath && scorePath(q, tab.fileName) !== null)
    .map((tab) => ({
      key: `draft:${tab.id}`,
      kind: 'draft',
      name: tab.fileName,
      path: '',
      tabId: tab.id,
      starred: false,
      starredSection: false,
      isOpen: true,
      isPinned: Boolean(tab.pinned),
    }));

  if (!q) {
    const seen = new Set<string>();
    const starredRows: SwitcherRow[] = [];
    for (const path of starredPaths) {
      const k = notePathKey(path);
      if (seen.has(k)) continue;
      seen.add(k);
      starredRows.push(toFileRow(path, true));
    }

    const regularPaths = recentEdits.topN(TOP_N, '', workspace.recentFiles, openTabPaths.value);
    const regularRows: SwitcherRow[] = [];
    for (const path of regularPaths) {
      const k = notePathKey(path);
      if (seen.has(k)) continue;
      seen.add(k);
      regularRows.push(toFileRow(path, false));
    }

    const fileBudget = Math.max(0, TOP_N - draftRows.length);
    return [...starredRows, ...regularRows].slice(0, fileBudget).concat(draftRows).slice(0, TOP_N);
  }

  // Non-empty query: include starred files in the searchable candidate pool.
  const combinedRecent = [...starredPaths, ...workspace.recentFiles];
  const matchedPaths = recentEdits.topN(TOP_N, q, combinedRecent, openTabPaths.value);
  const seen = new Set<string>();
  const fileRows: SwitcherRow[] = [];
  for (const path of matchedPaths) {
    const k = notePathKey(path);
    if (seen.has(k)) continue;
    seen.add(k);
    fileRows.push(toFileRow(path, false));
  }

  const fileBudget = Math.max(0, TOP_N - draftRows.length - 1);
  const combined: SwitcherRow[] = [...fileRows.slice(0, fileBudget), ...draftRows];

  // Create-from-query fallback row when no existing note shares an exact name.
  const targetName = sanitizeCreateName(q);
  if (targetName) {
    const lowerQ = q.toLowerCase();
    const lowerTarget = targetName.toLowerCase();
    const hasExactMatch = combined.some((r) => {
      const lowerName = r.name.toLowerCase();
      return lowerName === lowerQ || lowerName === lowerTarget;
    });
    if (!hasExactMatch) {
      combined.push({
        key: `create:${lowerTarget}`,
        kind: 'create',
        name: targetName,
        path: '',
        tabId: '',
        starred: false,
        starredSection: false,
        isOpen: false,
        isPinned: false,
      });
    }
  }

  return combined.slice(0, TOP_N);
});

const starredGroupCount = computed(() => {
  if (query.value.trim()) return 0;
  let count = 0;
  for (const row of results.value) {
    if (row.starredSection) count++;
    else break;
  }
  return count;
});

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

watch(results, (rows) => {
  if (selectedIdx.value >= rows.length) {
    selectedIdx.value = 0;
  }
});

watch(query, () => {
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
    void openIdx(selectedIdx.value);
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

function toggleStarRow(row: SwitcherRow) {
  if (!row.path) return;
  const starred = workspace.toggleStar(row.path);
  if (starred) toasts.success(t('explorer.starredToast'));
  else toasts.info(t('explorer.unstarredToast'));
}

async function createAndOpenNote(targetName: string) {
  const stem = targetName.replace(/\.[^.]+$/, '');
  const initialContent = `# ${stem}\n\n`;

  if (isTauri() && workspace.currentFolder && !workspace.currentFolder.startsWith('saf:')) {
    const fullPath = joinInFolder(workspace.currentFolder, targetName);
    try {
      await writeNote(fullPath, initialContent, { ensureDir: true, expectMissing: true });
      window.dispatchEvent(new CustomEvent('solomd:saved', { detail: { path: fullPath } }));
    } catch {
      // File may already exist on disk; still open it cleanly below.
    }
    await files.openPath(fullPath, { bypassNewWindow: true });
  } else {
    tabs.newTab({ fileName: targetName, content: initialContent });
  }

  if (settings.viewMode === 'reading' || settings.viewMode === 'preview') {
    settings.setTripleMode('edit');
  }
}

async function openIdx(i: number) {
  const row = results.value[i];
  if (!row) return;
  emit('close');

  if (row.kind === 'create') {
    await createAndOpenNote(row.name);
    return;
  }

  // If the path matches an already-open tab, just activate it instead of
  // re-reading from disk (which would also push it to a new window when
  // the "open in new window" setting is on — wrong behavior for Quick Switcher).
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
            <template v-for="(row, i) in results" :key="row.key">
              <li
                v-if="starredGroupCount > 0 && i === 0"
                class="quick-switcher__section-header"
                aria-hidden="true"
              >
                <span class="quick-switcher__section-star">★</span>
                <span>{{ t('quickSwitcher.starredGroup') }}</span>
              </li>
              <li
                v-if="starredGroupCount > 0 && i === starredGroupCount"
                class="quick-switcher__section-sep"
                aria-hidden="true"
              />
              <li
                class="quick-switcher__item"
                :class="{
                  'quick-switcher__item--active': i === selectedIdx,
                  'quick-switcher__item--create': row.kind === 'create',
                }"
                @click="openIdx(i)"
                @mouseenter="selectedIdx = i"
              >
                <span
                  class="quick-switcher__file-icon"
                  :class="{
                    'quick-switcher__file-icon--star': row.starred && row.kind === 'file',
                    'quick-switcher__file-icon--create': row.kind === 'create',
                  }"
                  aria-hidden="true"
                >
                  <span v-if="row.kind === 'create'" class="quick-switcher__create-plus">➕</span>
                  <span v-else-if="row.starred" class="quick-switcher__star-glyph">★</span>
                  <svg v-else width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M9 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6l-4-4z" />
                    <polyline points="9 2 9 6 13 6" />
                  </svg>
                </span>
                <span class="quick-switcher__name">
                  {{ row.kind === 'create' ? t('quickSwitcher.createNew', { name: row.name }) : row.name }}
                </span>
                <span v-if="row.kind === 'file' && dirname(row.path)" class="quick-switcher__path">
                  {{ dirname(row.path) }}
                </span>
                <span v-else class="quick-switcher__spacer" />
                <span class="quick-switcher__meta">
                  <span
                    v-if="row.isPinned"
                    class="quick-switcher__pin-badge"
                    :title="t('tabs.pinnedBadge')"
                    aria-hidden="true"
                  >📌</span>
                  <span v-if="row.isOpen" class="quick-switcher__open-badge">
                    {{ t('quickSwitcher.openBadge') }}
                  </span>
                  <button
                    v-if="row.kind === 'file' && row.path"
                    type="button"
                    class="quick-switcher__star-btn"
                    :class="{ 'quick-switcher__star-btn--active': row.starred }"
                    :title="row.starred ? t('explorer.unstar') : t('explorer.star')"
                    :aria-label="row.starred ? t('explorer.unstar') : t('explorer.star')"
                    @click.stop="toggleStarRow(row)"
                  >
                    {{ row.starred ? '★' : '☆' }}
                  </button>
                </span>
              </li>
            </template>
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
.quick-switcher__section-header {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 12px 3px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: var(--text-muted);
  user-select: none;
}
.quick-switcher__section-star {
  color: #eab308;
  font-size: 11px;
}
.quick-switcher__section-sep {
  height: 1px;
  margin: 5px 12px;
  background: var(--border);
  opacity: 0.7;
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
.quick-switcher__item--create {
  border: 1px dashed color-mix(in srgb, var(--accent, #ff9f40) 38%, var(--border));
  background: color-mix(in srgb, var(--accent, #ff9f40) 6%, transparent);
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
.quick-switcher__file-icon--star {
  background: rgba(234, 179, 8, 0.14);
  border-color: rgba(234, 179, 8, 0.34);
  color: #eab308;
}
.quick-switcher__file-icon--create {
  background: color-mix(in srgb, var(--accent, #ff9f40) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 40%, transparent);
  color: var(--accent, #ff9f40);
}
.quick-switcher__star-glyph,
.quick-switcher__create-plus {
  font-size: 11px;
  line-height: 1;
}
.quick-switcher__item--active .quick-switcher__file-icon {
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 34%, transparent);
  color: var(--accent, #ff9f40);
}
.quick-switcher__item--active .quick-switcher__file-icon--star {
  color: #eab308;
}
.quick-switcher__name {
  color: var(--text);
  font-weight: 500;
  flex: 0 1 auto;
  max-width: 58%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.quick-switcher__item--create .quick-switcher__name {
  color: var(--accent, #ff9f40);
  max-width: 85%;
  font-weight: 600;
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
.quick-switcher__spacer {
  flex: 1 1 auto;
  min-width: 0;
}
.quick-switcher__meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.quick-switcher__pin-badge {
  font-size: 11px;
  line-height: 1;
}
.quick-switcher__open-badge {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  color: var(--accent, #ff9f40);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 28%, transparent);
  user-select: none;
}
.quick-switcher__star-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-faint);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.55;
  transition: color 0.14s ease, background 0.14s ease, opacity 0.14s ease, transform 0.14s ease;
}
.quick-switcher__item:hover .quick-switcher__star-btn,
.quick-switcher__item--active .quick-switcher__star-btn,
.quick-switcher__star-btn--active {
  opacity: 1;
}
.quick-switcher__star-btn--active {
  color: #eab308;
}
.quick-switcher__star-btn:hover {
  background: var(--bg-hover);
  color: #eab308;
  transform: scale(1.1);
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

@media (max-width: 640px) {
  .quick-switcher__backdrop {
    padding-top: max(12px, env(safe-area-inset-top, 12px), var(--android-safe-top, 12px));
    padding-left: 8px;
    padding-right: 8px;
    padding-bottom: 12px;
  }
  .quick-switcher {
    width: calc(100vw - 16px);
    max-height: min(76dvh, calc(100dvh - 24px));
    border-radius: 15px;
  }
  .quick-switcher__head {
    padding: 11px 14px;
  }
  .quick-switcher__esc {
    display: none;
  }
  .quick-switcher__item {
    min-height: 44px;
    padding: 10px 12px;
    font-size: 14px;
  }
  .quick-switcher__name {
    max-width: 58%;
  }
  .quick-switcher__star-btn {
    width: 30px;
    height: 30px;
    opacity: 0.9;
  }
}

@media (prefers-reduced-motion: reduce) {
  .qs-pop-enter-active,
  .qs-pop-leave-active,
  .qs-pop-enter-active .quick-switcher,
  .qs-pop-leave-active .quick-switcher,
  .quick-switcher__item,
  .quick-switcher__file-icon,
  .quick-switcher__star-btn {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
:root.narrow-viewport .quick-switcher__backdrop {
  padding-top: max(12px, env(safe-area-inset-top, 12px), var(--android-safe-top, 12px));
  padding-left: 8px;
  padding-right: 8px;
  padding-bottom: 12px;
}
:root.narrow-viewport .quick-switcher {
  width: calc(100vw - 16px);
  max-height: min(76dvh, calc(100dvh - 24px));
  border-radius: 15px;
}
:root.narrow-viewport .quick-switcher .quick-switcher__head {
  padding: 11px 14px;
}
:root.narrow-viewport .quick-switcher .quick-switcher__esc {
  display: none;
}
:root.narrow-viewport .quick-switcher .quick-switcher__item {
  min-height: 44px;
  padding: 10px 12px;
  font-size: 14px;
}
:root.narrow-viewport .quick-switcher .quick-switcher__name {
  max-width: 58%;
}
:root.narrow-viewport .quick-switcher .quick-switcher__star-btn {
  width: 30px;
  height: 30px;
  opacity: 0.9;
}
</style>
