<script setup lang="ts">
/**
 * F3 — Tags sidebar panel.
 *
 * Lists every tag found in the workspace index (`{ tag, count }`), sorted by
 * descending frequency then alphabetically. Clicking a row emits
 * `filter-tag` so the parent can filter the file list / open a tag view.
 *
 * Header buttons:
 *   - "Today" → open / create today's daily note (uses useDailyNotes).
 *   - "Yesterday" / "Tomorrow" — same composable, smaller affordance.
 *
 * i18n keys (must exist in en.ts + zh.ts; see SUMMARY.md):
 *   tags.heading        — panel header label
 *   tags.empty          — shown when the index has no tags
 *   tags.openFolder     — shown when no folder is open
 *   tags.todayBtn       — Today button label
 *   tags.yesterdayBtn   — Yesterday button label
 *   tags.tomorrowBtn    — Tomorrow button label
 */
import { computed } from 'vue';
import { useWorkspaceIndexStore } from '../stores/workspaceIndex';
import { useDailyNotes } from '../composables/useDailyNotes';
import { useI18n } from '../i18n';

const idx = useWorkspaceIndexStore();
const daily = useDailyNotes();
const { t } = useI18n();

defineProps<{ collapsed?: boolean }>();

const emit = defineEmits<{
  (e: 'filter-tag', tag: string): void;
  (e: 'close'): void;
  (e: 'toggle-collapse'): void;
}>();

/** Sorted tags: descending count, then alphabetical for stable display. */
const sortedTags = computed(() => {
  return [...idx.tags].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
});

const maxTagCount = computed(() => Math.max(1, ...sortedTags.value.map((r) => r.count)));

const hasFolder = computed(() => idx.folder !== null);

function onClickTag(tag: string) {
  emit('filter-tag', tag);
}

function onToday() {
  daily.openTodayNote();
}
function onYesterday() {
  daily.openYesterday();
}
function onTomorrow() {
  daily.openTomorrow();
}
</script>

<template>
  <div class="tags-panel">
    <header class="tags-panel__head">
      <div class="rs-pane-title-group" :title="collapsed ? '展开面板' : '折叠面板'">
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="tags-panel__title">{{ t('tags.heading') }}</span>
      </div>
      <div class="tags-panel__head-right">
        <div v-show="!collapsed" class="tags-panel__actions">
          <button
            class="tags-panel__btn tags-panel__btn--nav"
            :title="t('tags.yesterdayBtn')"
            @click.stop="onYesterday"
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <polyline points="10 3 5 8 10 13"/>
            </svg>
          </button>
          <button
            class="tags-panel__btn tags-panel__btn--primary"
            @click.stop="onToday"
          >{{ t('tags.todayBtn') }}</button>
          <button
            class="tags-panel__btn tags-panel__btn--nav"
            :title="t('tags.tomorrowBtn')"
            @click.stop="onTomorrow"
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <polyline points="6 3 11 8 6 13"/>
            </svg>
          </button>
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
      </div>
    </header>

    <div v-show="!collapsed" class="tags-panel__body">
      <div v-if="!hasFolder" class="tags-panel__empty">{{ t('tags.openFolder') }}</div>
      <div v-else-if="sortedTags.length === 0" class="tags-panel__empty">{{ t('tags.empty') }}</div>

      <ul v-else class="tags-panel__list">
        <li v-for="row in sortedTags" :key="row.tag" class="tags-panel__item">
          <button class="tags-panel__row" @click="onClickTag(row.tag)">
            <span
              class="tags-panel__bar"
              aria-hidden="true"
              :style="{ width: `${Math.max(12, Math.round((row.count / maxTagCount) * 100))}%` }"
            ></span>
            <span class="tags-panel__pill">#{{ row.tag }}</span>
            <span class="tags-panel__count">{{ row.count }}</span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.tags-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  border-left: 1px solid var(--border);
  overflow: hidden;
}
.tags-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 56%, var(--bg-elev));
}
.tags-panel__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.tags-panel__head-right {
  display: flex;
  align-items: center;
  gap: 5px;
}
.tags-panel__actions {
  display: inline-flex;
  align-items: center;
  background: var(--bg);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--border));
  border-radius: 999px;
  padding: 1px 2px;
}
.tags-panel__btn {
  background: transparent;
  border: none;
  color: var(--text-muted);
  border-radius: 999px;
  padding: 2px 7px;
  font-size: 11px;
  line-height: 14px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: all 0.14s ease;
}
.tags-panel__btn--nav {
  padding: 2px 5px;
}
.tags-panel__btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.tags-panel__btn--primary {
  color: var(--accent);
  font-weight: 600;
}
.tags-panel__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.tags-panel__empty {
  padding: 14px 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.6;
}
.tags-panel__list {
  list-style: none;
  margin: 0;
  padding: 8px;
  overflow-x: hidden;
  overflow-y: auto;
  flex: 1;
}
.tags-panel__item + .tags-panel__item {
  margin-top: 4px;
}
.tags-panel__row {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  background: transparent;
  border: 1px solid transparent;
  padding: 7px 10px;
  border-radius: 11px;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.tags-panel__row:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 26%, transparent);
}
.tags-panel__bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--accent, #ff9f40) 7%, transparent);
  pointer-events: none;
  border-radius: inherit;
}
.tags-panel__pill {
  position: relative;
  z-index: 1;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent, #ff9f40);
  font-family: var(--font-mono);
  word-break: break-all;
}
.tags-panel__count {
  position: relative;
  z-index: 1;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  margin-left: 8px;
  flex-shrink: 0;
}
</style>
