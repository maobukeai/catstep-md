<script setup lang="ts">
/**
 * v2.2 — AutoGit per-note History sidebar panel.
 *
 * Lists every commit that touched the active document, newest first.
 * Click a row to expand its unified-diff inline; the "Restore" button
 * at the top of the diff overwrites the working copy with that version
 * (the next save will commit the rollback).
 *
 * Empty states:
 *   - No folder open → "Open a folder to enable history"
 *   - Folder not under git → "Initialize git history" button
 *   - Folder under git but file never committed → "No commits yet"
 *
 * i18n keys (must exist in en.ts + zh.ts; see SUMMARY.md):
 *   history.heading, history.empty, history.notInitialized,
 *   history.initBtn, history.restore, history.confirmRestore,
 *   history.justNow, history.savedSnapshot, history.commitFailed
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useWorkspaceStore } from '../stores/workspace';
import { useGitHistoryStore, type CommitMeta, type DiffResult } from '../stores/gitHistory';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import GithubConflictPanel from './GithubConflictPanel.vue';
import { hasGitBackend } from '../lib/platform';
import { useFiles } from '../composables/useFiles';

/** #230 — no libgit2 in the Android binary; the init button would only ever
 *  answer `Command git_init_workspace not found`. */
const gitBackend = hasGitBackend();

const tabs = useTabsStore();
const workspace = useWorkspaceStore();
const gh = useGitHistoryStore();
const toasts = useToastsStore();
const { t } = useI18n();
const files = useFiles();

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ close: []; 'toggle-collapse': [] }>();

const activeFile = computed(() => tabs.activeTab?.filePath ?? null);
const folder = computed(() => workspace.currentFolder);

const commits = ref<CommitMeta[]>([]);
const loading = ref(false);
const expandedSha = ref<string | null>(null);
const diffCache = ref<Record<string, DiffResult | null>>({});

async function reload() {
  if (!folder.value || !activeFile.value) {
    commits.value = [];
    return;
  }
  if (!gh.status) {
    await gh.refreshStatus(folder.value);
  }
  if (!gh.isInitialized) {
    commits.value = [];
    return;
  }
  loading.value = true;
  try {
    commits.value = await gh.historyFor(folder.value, activeFile.value);
  } finally {
    loading.value = false;
  }
}

watch([folder, activeFile], () => {
  expandedSha.value = null;
  diffCache.value = {};
  reload();
});

watch(
  () => gh.status?.head_sha,
  () => {
    // HEAD moved — invalidate cached diffs.
    diffCache.value = {};
    reload();
  },
);

onMounted(async () => {
  if (folder.value) await gh.refreshStatus(folder.value);
  reload();
});

async function onInit() {
  if (!folder.value) return;
  try {
    await gh.init(folder.value, 'init: Catstep MD workspace');
    toasts.success(t('history.initialized'));
    reload();
  } catch (e) {
    toasts.error(`${t('history.initFailed')}: ${e}`);
  }
}

async function toggleRow(sha: string) {
  if (expandedSha.value === sha) {
    expandedSha.value = null;
    return;
  }
  expandedSha.value = sha;
  if (diffCache.value[sha] === undefined && folder.value && activeFile.value) {
    diffCache.value[sha] = await gh.diff(folder.value, activeFile.value, sha);
  }
}

async function onRestore(sha: string, shortSha: string) {
  if (!folder.value || !activeFile.value) return;
  if (!window.confirm(t('history.confirmRestore', { sha: shortSha }))) return;
  const tabId = tabs.activeTab?.id;
  try {
    // Backend rolls back the on-disk file...
    await gh.rollback(folder.value, activeFile.value, sha);
    // ...but the active tab's in-memory buffer still has the OLD content.
    // If we don't sync it now, (1) the editor visually shows no change so
    // the user thinks rollback failed, and (2) the next ⌘S writes the
    // stale buffer back to disk, silently undoing the rollback. Pull the
    // fresh content from the target sha and overwrite the tab buffer +
    // mark it saved (no unsaved-changes indicator).
    const restored = await gh.fileAt(folder.value, activeFile.value, sha);
    if (restored !== null && tabId) {
      tabs.setContent(tabId, restored);
      tabs.markSaved(tabId, activeFile.value);
    }
    toasts.success(t('history.restored', { sha: shortSha }));
  } catch (e) {
    toasts.error(`${t('history.commitFailed')}: ${e}`);
  }
}

/**
 * Render a "5 minutes ago" string. Falls back to a wall-clock UTC stamp
 * for anything older than ~30 days. Cheap, no Intl.RelativeTimeFormat —
 * the panel updates on each open so we don't need a ticker.
 */
function timeAgo(unix: number): string {
  const now = Math.floor(Date.now() / 1000);
  const delta = Math.max(0, now - unix);
  if (delta < 60) return t('history.justNow');
  if (delta < 3600) return `${Math.floor(delta / 60)}m`;
  if (delta < 86_400) return `${Math.floor(delta / 3600)}h`;
  if (delta < 86_400 * 30) return `${Math.floor(delta / 86_400)}d`;
  const d = new Date(unix * 1000);
  return d.toISOString().slice(0, 10);
}
</script>

<template>
  <div class="history">
    <header class="history__head">
      <div
        class="rs-pane-title-group"
        :title="collapsed ? t('knowledge.expandPane') : t('knowledge.collapsePane')"
      >
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="history__title">{{ t('history.heading') }}</span>
        <span v-if="!loading && commits.length > 0" class="history__count">{{ commits.length }}</span>
      </div>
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
    </header>

    <div v-show="!collapsed" class="history__body">
      <!-- v2.6 — GitHub sync conflict resolver. Sits above the commit list
           when a pull surfaced merge conflicts; auto-hides when empty. -->
      <GithubConflictPanel />

      <!-- 1. No folder open -->
      <div v-if="!folder" class="history__empty">
        <p class="history__msg">{{ t('history.openFolder') }}</p>
        <button class="history__init-btn" type="button" @click="files.openFolder">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5z" />
          </svg>
          <span>{{ t('menubar.openFolder') }}</span>
        </button>
      </div>

      <!-- 2a. #230 — platform has no git backend at all (Android) -->
      <div v-else-if="!gitBackend" class="history__empty">
        <p class="history__msg">{{ t('settings.syncUnsupportedAndroid') }}</p>
      </div>

      <!-- 2. Folder is not under git -->
      <div v-else-if="!gh.isInitialized" class="history__empty">
        <p class="history__msg">{{ t('history.notInitialized') }}</p>
        <button class="history__init-btn" :disabled="gh.loading" @click="onInit">
          {{ gh.loading ? '…' : t('history.initBtn') }}
        </button>
      </div>

      <!-- 3. No active file or no commits -->
      <div v-else-if="!activeFile" class="history__empty">
        {{ t('history.noActive') }}
      </div>
      <div v-else-if="loading" class="history__empty">
        {{ t('history.loading') }}
      </div>
      <div v-else-if="commits.length === 0" class="history__empty">
        {{ t('history.empty') }}
      </div>

      <!-- 4. Commit list -->
      <ul v-else class="history__list">
        <li
          v-for="(c, ci) in commits"
          :key="c.sha"
          class="history__item"
          :class="{
            'history__item--latest': ci === 0,
            'history__item--open': expandedSha === c.sha,
          }"
        >
          <span class="history__node" aria-hidden="true"></span>
          <div class="history__card-col">
            <button
              type="button"
              class="history__row"
              :class="{ 'history__row--open': expandedSha === c.sha }"
              :aria-expanded="expandedSha === c.sha"
              @click="toggleRow(c.sha)"
            >
              <div class="history__meta-row">
                <span class="history__sha">{{ c.short_sha }}</span>
                <span class="history__time">{{ timeAgo(c.time) }}</span>
                <svg
                  class="history__row-chev"
                  :class="{ 'is-open': expandedSha === c.sha }"
                  width="9"
                  height="9"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  aria-hidden="true"
                >
                  <polyline points="6 4 10 8 6 12" />
                </svg>
              </div>
              <span class="history__msg-line" :title="c.message">{{ c.message }}</span>
            </button>

            <Transition name="hist-diff">
              <div v-if="expandedSha === c.sha" class="history__diff-wrap">
                <div class="history__diff-toolbar">
                  <button type="button" class="history__restore" @click="onRestore(c.sha, c.short_sha)">
                    {{ t('history.restore') }}
                  </button>
                  <span class="history__author" :title="c.author">{{ c.author }}</span>
                </div>
                <div v-if="diffCache[c.sha] === undefined" class="history__diff-loading">
                  {{ t('history.loading') }}
                </div>
                <div v-else-if="!diffCache[c.sha]" class="history__diff-empty">
                  {{ t('history.diffUnavailable') }}
                </div>
                <pre v-else class="history__diff">
<template v-for="(hunk, hi) in diffCache[c.sha]!.hunks" :key="hi"><span class="history__hunk-hdr">@@ -{{ hunk.old_start }},{{ hunk.old_lines }} +{{ hunk.new_start }},{{ hunk.new_lines }} @@</span>
<template v-for="(line, li) in hunk.lines" :key="`${hi}-${li}`"><span :class="['history__line', `history__line--${line.kind}`]">{{ line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' ' }}{{ line.text }}</span>
</template></template></pre>
              </div>
            </Transition>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.history {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  border-left: 1px solid var(--border);
  overflow: hidden;
}
.history__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 56%, var(--bg-elev));
}
.history__title-group {
  display: flex;
  align-items: center;
  gap: 6px;
}
.history__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.history__count {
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
.history__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}
.history__empty {
  padding: 14px 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.6;
}
.history__msg {
  margin: 0 0 12px;
}
.history__init-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: linear-gradient(
    135deg,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 68%, #7c3aed)
  );
  color: var(--accent-fg, #ffffff);
  border: none;
  border-radius: 999px;
  padding: 6px 16px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 12px -4px color-mix(in srgb, var(--accent, #ff9f40) 45%, transparent);
  transition: filter 0.14s ease, transform 0.14s ease, opacity 0.14s ease;
}
.history__init-btn:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-0.5px);
}
.history__init-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.history__list {
  list-style: none;
  margin: 0;
  padding: 10px 10px 12px 10px;
  overflow-x: hidden;
  overflow-y: auto;
  flex: 1;
}
.history__item {
  position: relative;
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding-left: 2px;
}
.history__item + .history__item {
  margin-top: 7px;
}
.history__item::before {
  content: '';
  position: absolute;
  left: 6px;
  top: 16px;
  bottom: -12px;
  width: 2px;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--accent, #ff9f40) 34%, var(--border)),
    color-mix(in srgb, #8b5cf6 20%, var(--border))
  );
  border-radius: 999px;
}
.history__item:last-child::before {
  display: none;
}
.history__node {
  position: relative;
  z-index: 1;
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  margin-top: 12px;
  border-radius: 50%;
  background: var(--bg-elev);
  border: 2px solid color-mix(in srgb, var(--accent, #ff9f40) 58%, var(--border));
  box-sizing: border-box;
  transition: transform 0.16s ease, border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
}
.history__item--latest .history__node,
.history__item--open .history__node {
  background: var(--accent, #ff9f40);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 75%, #ffffff);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent, #ff9f40) 20%, transparent);
}
.history__card-col {
  flex: 1;
  min-width: 0;
}
.history__row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  min-width: 0;
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--bg-soft) 74%, var(--bg-elev)),
    color-mix(in srgb, var(--accent, #ff9f40) 3%, var(--bg-elev))
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--border));
  padding: 6px 9px;
  border-radius: 9px;
  cursor: pointer;
  text-align: left;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.history__row:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 9%, var(--bg-soft));
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 34%, var(--border));
  transform: translateY(-1px);
  box-shadow: 0 6px 14px -8px color-mix(in srgb, var(--accent, #ff9f40) 32%, transparent);
}
.history__row--open {
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg-soft));
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 38%, var(--border));
}
.history__meta-row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
}
.history__sha {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  color: var(--accent, #ff9f40);
}
.history__time {
  font-size: 11px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}
.history__row-chev {
  margin-left: auto;
  color: var(--text-faint);
  transition: transform 0.16s ease, color 0.16s ease;
}
.history__row-chev.is-open {
  transform: rotate(90deg);
  color: var(--accent, #ff9f40);
}
.history__msg-line {
  display: block;
  min-width: 0;
  font-size: 12px;
  color: var(--text);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.history__diff-wrap {
  margin: 5px 0 4px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, var(--border));
  border-radius: 12px;
  background: var(--bg-soft);
  overflow: hidden;
  box-shadow: 0 6px 16px -10px color-mix(in srgb, var(--accent, #ff9f40) 28%, transparent);
}
.history__diff-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 9px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elev);
  min-width: 0;
}
.history__restore {
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 34%, var(--border));
  color: var(--accent, #ff9f40);
  border-radius: 999px;
  padding: 3px 11px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.history__restore:hover {
  background: linear-gradient(
    135deg,
    var(--accent, #ff9f40),
    color-mix(in srgb, var(--accent, #ff9f40) 68%, #7c3aed)
  );
  border-color: transparent;
  color: var(--accent-fg, #ffffff);
}
.history__author {
  font-size: 10px;
  color: var(--text-faint);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.history__diff-loading,
.history__diff-empty {
  padding: 12px;
  font-size: 11px;
  color: var(--text-faint);
  text-align: center;
}
.history__diff {
  margin: 0;
  padding: 8px 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  white-space: pre;
  overflow-x: auto;
  max-height: 360px;
  overflow-y: auto;
  color: var(--text);
}
.history__hunk-hdr {
  display: block;
  color: var(--text-faint);
  background: var(--bg-elev);
  padding: 0 4px;
  border-radius: 3px;
  margin: 2px 0;
}
.history__line {
  display: block;
}
.history__line--add {
  background: rgba(46, 160, 67, 0.18);
  color: #2ea043;
}
.history__line--remove {
  background: rgba(248, 81, 73, 0.18);
  color: #f85149;
}
.history__line--context {
  color: var(--text-muted);
}

.hist-diff-enter-active {
  transition: opacity 0.2s ease, transform 0.22s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.hist-diff-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}
.hist-diff-enter-from,
.hist-diff-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .hist-diff-enter-active,
  .hist-diff-leave-active,
  .history__init-btn,
  .history__row,
  .history__row-chev,
  .history__node,
  .history__restore {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
:root.narrow-viewport .history .history__init-btn {
  min-height: 38px;
  padding: 8px 18px;
  font-size: 13px;
}
:root.narrow-viewport .history .history__row {
  padding: 10px 12px;
}
:root.narrow-viewport .history .history__msg-line {
  font-size: 13px;
}
:root.narrow-viewport .history .history__restore {
  min-height: 30px;
  padding: 4px 14px;
  font-size: 12px;
}
:root.narrow-viewport .history .history__diff {
  max-height: 280px;
  font-size: 11.5px;
}
</style>
