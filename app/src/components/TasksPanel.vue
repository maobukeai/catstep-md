<script setup lang="ts">
/**
 * Tasks sidebar panel — collects `- [ ]` / `- [x]` items across either the
 * active document (works even with no folder open) or the full workspace index.
 *
 * Ticking a box writes back directly to the active tab buffer (or workspace
 * file), and clicking a row jumps straight to that task's line in the editor.
 */
import { computed, ref, watch } from 'vue';
import { useTasks, type WorkspaceTask } from '../composables/useTasks';
import { useFiles } from '../composables/useFiles';
import { useWorkspaceIndexStore } from '../stores/workspaceIndex';
import { useTabsStore } from '../stores/tabs';
import { useToastsStore } from '../stores/toasts';
import { useTilesStore } from '../stores/tiles';
import { useI18n } from '../i18n';
import {
  compareTasks,
  isOverdue,
  localDateKey,
  parseTaskMeta,
  toggleTaskLine,
} from '../lib/tasks';

const { tasks: vaultTasks, toggle: toggleVaultTask } = useTasks();
const files = useFiles();
const idx = useWorkspaceIndexStore();
const tabs = useTabsStore();
const toasts = useToastsStore();
const tiles = useTilesStore();
const { t } = useI18n();

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'toggle-collapse'): void }>();

type Filter = 'open' | 'today' | 'all';
type Scope = 'doc' | 'vault';

const filter = ref<Filter>('open');
const priorityOnly = ref(false);
const searchQuery = ref('');
const collapsedGroups = ref<Record<string, boolean>>({});

const hasFolder = computed(() => idx.folder !== null);
const selectedScope = ref<Scope>(idx.folder !== null ? 'vault' : 'doc');

watch(hasFolder, (open) => {
  selectedScope.value = open ? 'vault' : 'doc';
});

const effectiveScope = computed<Scope>(() =>
  hasFolder.value ? selectedScope.value : 'doc',
);

const DOC_SYNTHETIC_PATH = '__active_doc__';

/** Parse `- [ ]` / `- [x]` lines from the active tab content, skipping YAML
 *  frontmatter and fenced code blocks. Line numbers are 1-based. */
const docTasks = computed<WorkspaceTask[]>(() => {
  const tab = tabs.activeTab;
  if (!tab) return [];
  const content = tab.content ?? '';
  if (!content) return [];

  const lines = content.split('\n');
  const out: WorkspaceTask[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let startIdx = 0;

  // Skip leading YAML frontmatter block if properly closed
  if (lines[0]?.trim() === '---') {
    for (let j = 1; j < lines.length; j++) {
      const trimmed = lines[j].trim();
      if (trimmed === '---' || trimmed === '...') {
        startIdx = j + 1;
        break;
      }
    }
  }

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const m = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s+(.*))?$/.exec(line);
    if (!m) continue;
    const done = m[1] !== ' ';
    const raw = (m[2] ?? '').trim();
    const meta = parseTaskMeta(raw);
    out.push({
      path: tab.filePath || DOC_SYNTHETIC_PATH,
      fileName: tab.fileName || 'Untitled',
      line: i + 1,
      done,
      raw,
      meta,
    });
  }

  return out.sort(compareTasks);
});

const scopedTasks = computed<WorkspaceTask[]>(() =>
  effectiveScope.value === 'doc' ? docTasks.value : vaultTasks.value,
);

/** Recomputed per render rather than cached: the panel can be open across
 *  midnight, and a stale "today" is how a task silently stops being overdue. */
const today = computed(() => localDateKey(new Date()));

const totalCount = computed(() => scopedTasks.value.length);
const doneCount = computed(() => scopedTasks.value.filter((x) => x.done).length);
const openCount = computed(() => totalCount.value - doneCount.value);
const completionPct = computed(() =>
  totalCount.value === 0 ? 0 : Math.round((doneCount.value / totalCount.value) * 100),
);

const visible = computed<WorkspaceTask[]>(() => {
  let list = scopedTasks.value;
  if (filter.value === 'open') list = list.filter((x) => !x.done);
  else if (filter.value === 'today') {
    list = list.filter(
      (x) => !x.done && x.meta.due !== null && x.meta.due <= today.value,
    );
  }
  if (priorityOnly.value) list = list.filter((x) => x.meta.priority !== null);
  const q = searchQuery.value.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (x) =>
        x.meta.title.toLowerCase().includes(q) ||
        x.raw.toLowerCase().includes(q) ||
        x.fileName.toLowerCase().includes(q),
    );
  }
  return list;
});

interface TaskGroup {
  path: string;
  fileName: string;
  items: WorkspaceTask[];
  openCount: number;
}

/** Grouped by file so a row's origin is obvious without repeating the file
 *  name on every line, with per-file open counts and collapse state. */
const groups = computed<TaskGroup[]>(() => {
  const byFile = new Map<string, { fileName: string; items: WorkspaceTask[]; openCount: number }>();
  for (const task of visible.value) {
    const g = byFile.get(task.path) ?? { fileName: task.fileName, items: [], openCount: 0 };
    g.items.push(task);
    if (!task.done) g.openCount++;
    byFile.set(task.path, g);
  }
  return [...byFile.entries()].map(([path, g]) => ({ path, ...g }));
});

const PRIORITY_MARK: Record<string, string> = { high: 'P1', medium: 'P2', low: 'P3' };

function overdue(task: WorkspaceTask): boolean {
  return !task.done && isOverdue(task.meta.due, today.value);
}

function toggleGroup(path: string) {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [path]: !collapsedGroups.value[path],
  };
}

async function onToggleTask(task: WorkspaceTask) {
  if (effectiveScope.value === 'doc' || task.path === DOC_SYNTHETIC_PATH) {
    const tab = tabs.activeTab;
    if (!tab) return;
    const next = toggleTaskLine(tab.content ?? '', task.line);
    if (next === null) {
      toasts.warning(t('tasks.staleReopen'));
      return;
    }
    tabs.setContent(tab.id, next);
    if (tab.filePath && hasFolder.value) {
      files.saveTab(tab, { silent: true }).catch((err) => {
        console.warn('TasksPanel: silent save failed', err);
      });
    }
    return;
  }
  await toggleVaultTask(task);
}

async function openTask(task: WorkspaceTask) {
  if (effectiveScope.value === 'doc' || task.path === DOC_SYNTHETIC_PATH) {
    window.dispatchEvent(
      new CustomEvent('solomd:outline-goto', {
        detail: { line: task.line, paneId: tiles.focusedPaneId },
      }),
    );
    return;
  }
  await files.openPath(task.path, { bypassNewWindow: true });
  setTimeout(() => {
    window.dispatchEvent(
      new CustomEvent('solomd:outline-goto', {
        detail: { line: task.line, paneId: tiles.focusedPaneId },
      }),
    );
  }, 120);
}
</script>

<template>
  <div class="tasks-panel">
    <header class="tasks-panel__head">
      <div
        class="rs-pane-title-group"
        :title="collapsed ? t('knowledge.expandPane') : t('knowledge.collapsePane')"
      >
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="tasks-panel__title">{{ t('tasks.heading') }}</span>
        <span v-if="openCount" class="tasks-panel__badge">{{ openCount }}</span>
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

    <div v-show="!collapsed" class="tasks-panel__body">
      <!-- Aurora progress summary -->
      <div v-if="totalCount > 0" class="tasks-panel__progress">
        <div class="tasks-panel__progress-meta">
          <span class="tasks-panel__progress-text">
            {{ t('knowledge.progressSummary', { done: doneCount, total: totalCount, pct: completionPct }) }}
          </span>
          <span
            class="tasks-panel__progress-pct"
            :class="{ 'tasks-panel__progress-pct--complete': completionPct === 100 }"
          >{{ completionPct }}%</span>
        </div>
        <div class="tasks-panel__progress-track" role="progressbar" :aria-valuenow="completionPct" aria-valuemin="0" aria-valuemax="100">
          <div
            class="tasks-panel__progress-fill"
            :class="{ 'tasks-panel__progress-fill--complete': completionPct === 100 }"
            :style="{ width: `${completionPct}%` }"
          ></div>
        </div>
      </div>

      <!-- Scope switch + Search -->
      <div class="tasks-panel__controls">
        <div v-jelly-glider="'pill'" class="tasks-panel__scope">
          <button
            type="button"
            class="tasks-panel__scope-btn"
            :class="{ 'is-active': effectiveScope === 'doc' }"
            @click="selectedScope = 'doc'"
          >{{ t('knowledge.scopeDoc') }}</button>
          <button
            type="button"
            class="tasks-panel__scope-btn"
            :class="{ 'is-active': effectiveScope === 'vault' }"
            :disabled="!hasFolder"
            :title="!hasFolder ? t('tasks.openFolder') : t('knowledge.scopeVault')"
            @click="selectedScope = 'vault'"
          >{{ t('knowledge.scopeVault') }}</button>
        </div>

        <div class="tasks-panel__search-wrap">
          <svg class="tasks-panel__search-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" />
          </svg>
          <input
            v-model="searchQuery"
            type="text"
            class="tasks-panel__search"
            :placeholder="t('knowledge.searchTasks')"
            spellcheck="false"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="tasks-panel__search-clear"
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

      <!-- Status filter row -->
      <div class="tasks-panel__filters">
        <div v-jelly-glider="'pill'" class="tasks-panel__seg">
          <button
            v-for="f in (['open', 'today', 'all'] as Filter[])"
            :key="f"
            type="button"
            class="tasks-panel__chip"
            :class="{ 'tasks-panel__chip--on': filter === f }"
            @click="filter = f"
          >{{ t(`tasks.filter.${f}`) }}</button>
        </div>
        <button
          type="button"
          class="tasks-panel__chip tasks-panel__chip--flag"
          :class="{ 'tasks-panel__chip--on': priorityOnly }"
          :title="t('tasks.priorityOnly')"
          :aria-label="t('tasks.priorityOnly')"
          @click="priorityOnly = !priorityOnly"
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3.5 14V2.5h8.5l-1.8 3.2L12 9H3.5" />
          </svg>
        </button>
      </div>

      <div v-if="effectiveScope === 'vault' && !hasFolder" class="tasks-panel__empty">
        {{ t('tasks.openFolder') }}
      </div>
      <div v-else-if="groups.length === 0" class="tasks-panel__empty">
        {{ t('tasks.empty') }}
      </div>

      <div v-else class="tasks-panel__list">
        <section v-for="group in groups" :key="group.path" class="tasks-panel__group">
          <button
            type="button"
            class="tasks-panel__file-btn"
            :aria-expanded="!collapsedGroups[group.path]"
            @click="toggleGroup(group.path)"
          >
            <svg
              class="tasks-panel__file-chev"
              :class="{ 'is-collapsed': !!collapsedGroups[group.path] }"
              width="9"
              height="9"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
            >
              <polyline points="4 6 8 10 12 6" />
            </svg>
            <span class="tasks-panel__file-name" :title="group.fileName">{{ group.fileName }}</span>
            <span
              class="tasks-panel__file-count"
              :class="{ 'tasks-panel__file-count--done': group.openCount === 0 }"
            >
              <template v-if="group.openCount > 0">{{ group.openCount }}</template>
              <svg v-else width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="3.5 8.5 6.8 11.8 12.8 4.8" />
              </svg>
            </span>
          </button>

          <ul v-show="!collapsedGroups[group.path]" class="tasks-panel__items">
            <li v-for="task in group.items" :key="`${task.path}:${task.line}`" class="tasks-panel__item">
              <input
                type="checkbox"
                class="tasks-panel__check"
                :checked="task.done"
                :aria-label="task.meta.title"
                @change.stop="onToggleTask(task)"
              />
              <button
                type="button"
                class="tasks-panel__row"
                :class="{ 'tasks-panel__row--done': task.done }"
                :title="task.meta.title || task.raw"
                @click="openTask(task)"
              >
                <span class="tasks-panel__text" :title="task.meta.title || task.raw">{{ task.meta.title || task.raw }}</span>
                <span
                  v-if="task.meta.priority"
                  class="tasks-panel__prio"
                  :class="`tasks-panel__prio--${task.meta.priority}`"
                >
                  {{ PRIORITY_MARK[task.meta.priority] }}
                </span>
                <span
                  v-if="task.meta.due"
                  class="tasks-panel__due"
                  :class="{ 'tasks-panel__due--overdue': overdue(task) }"
                >{{ task.meta.due }}</span>
              </button>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tasks-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  border-left: 1px solid var(--border);
  overflow: hidden;
}
.tasks-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 56%, var(--bg-elev));
}
.tasks-panel__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.tasks-panel__badge {
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 26%, transparent);
  border-radius: 999px;
  padding: 0 7px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
}
.tasks-panel__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.tasks-panel__progress {
  margin: 8px 10px 2px;
  padding: 8px 10px;
  border-radius: 12px;
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg-soft)),
    color-mix(in srgb, #8b5cf6 8%, var(--bg-elev))
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 20%, var(--border));
  box-shadow: inset 0 1px 0 color-mix(in srgb, #ffffff 14%, transparent);
}
.tasks-panel__progress-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.tasks-panel__progress-text {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tasks-panel__progress-pct {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
  color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.tasks-panel__progress-pct--complete {
  color: #10b981;
  background: color-mix(in srgb, #10b981 16%, transparent);
}
.tasks-panel__progress-track {
  height: 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--border) 75%, transparent);
  overflow: hidden;
}
.tasks-panel__progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--accent, #ff9f40) 0%,
    #a855f7 56%,
    #06b6d4 100%
  );
  box-shadow: 0 0 10px color-mix(in srgb, var(--accent, #ff9f40) 45%, transparent);
  transition: width 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
.tasks-panel__progress-fill--complete {
  background: linear-gradient(90deg, #10b981 0%, #06b6d4 100%);
  box-shadow: 0 0 10px color-mix(in srgb, #10b981 45%, transparent);
}
.tasks-panel__controls {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 10px 4px;
}
.tasks-panel__scope {
  display: flex;
  width: 100%;
  padding: 2px;
  gap: 2px;
  border-radius: 10px;
  background: var(--bg-soft);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--border));
  box-sizing: border-box;
  --jelly-bg: var(--bg-elev);
  --jelly-radius: 8px;
  --jelly-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.tasks-panel__scope-btn {
  flex: 1;
  min-width: 0;
  height: 24px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  padding: 0 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.14s ease, background 0.14s ease, opacity 0.14s ease;
}
.tasks-panel__scope-btn:hover:not(:disabled):not(.is-active) {
  color: var(--text);
}
.tasks-panel__scope-btn.is-active {
  background: var(--bg-elev);
  color: var(--accent, #ff9f40);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}
.tasks-panel__scope[data-jelly-ready="true"] .tasks-panel__scope-btn.is-active {
  background: transparent;
  box-shadow: none;
}
.tasks-panel__scope-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.tasks-panel__search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 10px;
  background: var(--bg-soft);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--border));
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}
.tasks-panel__search-wrap:focus-within {
  background: var(--bg);
  border-color: var(--accent, #ff9f40);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
}
.tasks-panel__search-icon {
  flex-shrink: 0;
  color: var(--text-faint);
}
.tasks-panel__search {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: 11.5px var(--font-ui);
  padding: 0;
}
.tasks-panel__search::placeholder {
  color: var(--text-faint);
}
.tasks-panel__search-clear {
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
.tasks-panel__search-clear:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.tasks-panel__filters {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px 7px;
  border-bottom: 1px solid var(--border);
}
.tasks-panel__seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: var(--bg-soft);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--border));
  --jelly-bg: var(--bg-elev);
  --jelly-radius: 999px;
  --jelly-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.tasks-panel__chip {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-muted);
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 11px;
  cursor: pointer;
  transition: color 0.16s ease, background 0.14s ease, border-color 0.14s ease;
}
.tasks-panel__seg .tasks-panel__chip {
  border: none;
  background: transparent;
  padding: 3px 10px;
  font-weight: 500;
}
.tasks-panel__chip--flag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 8px;
  margin-left: auto;
  background: var(--bg);
}
.tasks-panel__chip--on {
  background: var(--accent-soft, rgba(255, 159, 64, 0.12));
  border-color: var(--accent, #ff9f40);
  color: var(--accent, #ff9f40);
}
.tasks-panel__seg .tasks-panel__chip--on {
  background: var(--bg-elev);
  color: var(--accent, #ff9f40);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.tasks-panel__seg[data-jelly-ready="true"] .tasks-panel__chip--on {
  background: transparent;
  box-shadow: none;
}
.tasks-panel__empty {
  padding: 18px 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.6;
}
.tasks-panel__list {
  flex: 1;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 8px;
}
.tasks-panel__group + .tasks-panel__group {
  margin-top: 8px;
}
.tasks-panel__file-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 26px;
  margin: 0 0 3px;
  padding: 3px 8px;
  border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, var(--bg-soft) 72%, var(--bg-elev));
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.tasks-panel__file-btn:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 8%, var(--bg-soft));
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 28%, var(--border));
  color: var(--text);
}
.tasks-panel__file-chev {
  flex-shrink: 0;
  color: var(--text-faint);
  transition: transform 0.16s ease;
}
.tasks-panel__file-chev.is-collapsed {
  transform: rotate(-90deg);
}
.tasks-panel__file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tasks-panel__file-count {
  flex-shrink: 0;
  min-width: 18px;
  height: 16px;
  padding: 0 6px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
}
.tasks-panel__file-count--done {
  color: #10b981;
  background: color-mix(in srgb, #10b981 14%, transparent);
}
.tasks-panel__items {
  list-style: none;
  margin: 0;
  padding: 0 2px;
}
.tasks-panel__item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 2px 6px;
  border-radius: 7px;
  min-width: 0;
  transition: background 0.14s ease;
}
.tasks-panel__item:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 7%, var(--bg-hover));
}
.tasks-panel__check {
  margin: 0;
  flex-shrink: 0;
  cursor: pointer;
  accent-color: var(--accent, #ff9f40);
}
.tasks-panel__row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 0;
  padding: 2px 2px;
  text-align: left;
  cursor: pointer;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  line-height: 1.35;
}
.tasks-panel__row--done .tasks-panel__text {
  text-decoration: line-through;
  color: var(--text-faint);
}
.tasks-panel__text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tasks-panel__prio {
  flex-shrink: 0;
  font-size: 9.5px;
  font-weight: 700;
  font-family: var(--font-mono);
  padding: 0 4px;
  border-radius: 4px;
  line-height: 15px;
  background: var(--bg-soft);
  color: var(--text-muted);
}
.tasks-panel__prio--high {
  color: var(--danger, #dc2626);
  background: color-mix(in srgb, var(--danger, #dc2626) 12%, transparent);
}
.tasks-panel__prio--medium {
  color: var(--accent, #d97706);
  background: color-mix(in srgb, var(--accent, #d97706) 14%, transparent);
}
.tasks-panel__due {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-soft);
  font-size: 10px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}
.tasks-panel__due--overdue {
  background: color-mix(in srgb, var(--danger, #d64545) 12%, transparent);
  color: var(--danger, #d64545);
  font-weight: 700;
}
@media (prefers-reduced-motion: reduce) {
  .tasks-panel__chip,
  .tasks-panel__item,
  .tasks-panel__progress-fill,
  .tasks-panel__file-chev,
  .tasks-panel__file-btn,
  .tasks-panel__scope-btn {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
:root.narrow-viewport .tasks-panel .tasks-panel__scope-btn {
  height: 32px;
  font-size: 12.5px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__search-wrap {
  min-height: 36px;
  padding: 5px 10px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__search {
  font-size: 14px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__seg .tasks-panel__chip {
  padding: 6px 12px;
  font-size: 12px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__chip--flag {
  height: 32px;
  padding: 0 11px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__file-btn {
  min-height: 36px;
  font-size: 12.5px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__item {
  min-height: 40px;
  padding: 6px 8px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__check {
  width: 18px;
  height: 18px;
  margin-top: 4px;
}
:root.narrow-viewport .tasks-panel .tasks-panel__row {
  font-size: 13.5px;
}
</style>
