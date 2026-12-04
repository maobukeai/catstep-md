<script setup lang="ts">
/**
 * Tags sidebar panel.
 *
 * Lists every tag found in the workspace index when a folder is open, and
 * gracefully falls back to scanning `#tags` (plus YAML frontmatter tags) from
 * the active document when no folder is open.
 *
 * Supports live search filtering, count / alphabetical sorting, and toggling
 * between the frequency-bar list view and an Aurora Tag Cloud view.
 */
import { computed, ref, watch } from 'vue';
import { useWorkspaceIndexStore } from '../stores/workspaceIndex';
import { useTabsStore } from '../stores/tabs';
import { useTilesStore } from '../stores/tiles';
import { useDailyNotes } from '../composables/useDailyNotes';
import { useI18n } from '../i18n';

const idx = useWorkspaceIndexStore();
const tabs = useTabsStore();
const tiles = useTilesStore();
const daily = useDailyNotes();
const { t } = useI18n();

defineProps<{ collapsed?: boolean }>();

const emit = defineEmits<{
  (e: 'filter-tag', tag: string): void;
  (e: 'close'): void;
  (e: 'toggle-collapse'): void;
}>();

type SortMode = 'count' | 'alpha';
type ViewMode = 'list' | 'cloud';

interface DisplayTag {
  tag: string;
  count: number;
  lines?: number[];
}

const searchQuery = ref('');
const sortMode = ref<SortMode>('count');
const viewMode = ref<ViewMode>('list');
const activeDocTag = ref<string | null>(null);
const docJumpCursor = ref<Record<string, number>>({});

const hasFolder = computed(() => idx.folder !== null);

/** Extract `#tag` and frontmatter `tags` from a single Markdown document. */
function extractDocumentTags(content: string): DisplayTag[] {
  if (!content) return [];
  const lines = content.split('\n');
  const map = new Map<string, { tag: string; count: number; lines: number[] }>();

  const record = (raw: string, line1: number) => {
    const cleaned = raw.trim().replace(/^#/, '').replace(/[,.;:!?]+$/, '');
    if (!cleaned) return;
    // Skip pure 6/8-digit hex color literals like #ff9f40
    if (/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(cleaned)) return;
    const key = cleaned.toLowerCase();
    const existing = map.get(key);
    if (existing) {
      existing.count++;
      if (!existing.lines.includes(line1)) existing.lines.push(line1);
    } else {
      map.set(key, { tag: cleaned, count: 1, lines: [line1] });
    }
  };

  let startIdx = 0;

  // Parse leading YAML frontmatter tags if present
  if (lines[0]?.trim() === '---') {
    let endFm = -1;
    for (let j = 1; j < lines.length; j++) {
      const trimmed = lines[j].trim();
      if (trimmed === '---' || trimmed === '...') {
        endFm = j;
        break;
      }
    }
    if (endFm > 0) {
      let inTagsList = false;
      for (let j = 1; j < endFm; j++) {
        const line = lines[j];
        const keyMatch = /^tags\s*:\s*(.*)$/i.exec(line.trim());
        if (keyMatch) {
          const rest = keyMatch[1].trim();
          if (!rest) {
            inTagsList = true;
          } else {
            inTagsList = false;
            const inner = rest.replace(/^\[/, '').replace(/\]$/, '');
            for (const item of inner.split(/[\s,]+/)) {
              const stripped = item.replace(/^['"]|['"]$/g, '');
              if (stripped) record(stripped, j + 1);
            }
          }
          continue;
        }
        if (inTagsList) {
          const listItem = /^\s*-\s+(.+)$/.exec(line);
          if (listItem) {
            const stripped = listItem[1].trim().replace(/^['"]|['"]$/g, '');
            if (stripped) record(stripped, j + 1);
          } else if (/^\S/.test(line)) {
            inTagsList = false;
          }
        }
      }
      startIdx = endFm + 1;
    }
  }

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  const tagRe = /(?:^|[\s(\[{,;])#([A-Za-z0-9_\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af][A-Za-z0-9_\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af/-]*)/gu;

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

    // Strip inline code spans before matching hashtags
    const withoutCode = line.replace(/`[^`]*`/g, ' ');
    tagRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(withoutCode)) !== null) {
      record(m[1], i + 1);
    }
  }

  return [...map.values()];
}

const docTags = computed<DisplayTag[]>(() => {
  if (hasFolder.value) return [];
  return extractDocumentTags(tabs.activeTab?.content ?? '');
});

watch(
  () => tabs.activeTab?.id,
  () => {
    activeDocTag.value = null;
    docJumpCursor.value = {};
  },
);

const rawTags = computed<DisplayTag[]>(() =>
  hasFolder.value ? idx.tags : docTags.value,
);

const filteredTags = computed<DisplayTag[]>(() => {
  const q = searchQuery.value.trim().toLowerCase().replace(/^#/, '');
  const base = q
    ? rawTags.value.filter((row) => row.tag.toLowerCase().includes(q))
    : rawTags.value;

  return [...base].sort((a, b) => {
    if (sortMode.value === 'alpha') {
      return a.tag.localeCompare(b.tag) || b.count - a.count;
    }
    return b.count - a.count || a.tag.localeCompare(b.tag);
  });
});

const maxTagCount = computed(() =>
  Math.max(1, ...filteredTags.value.map((r) => r.count)),
);
const minTagCount = computed(() =>
  filteredTags.value.length
    ? Math.min(...filteredTags.value.map((r) => r.count))
    : 1,
);

function cloudRatio(count: number): number {
  const span = maxTagCount.value - minTagCount.value;
  if (span <= 0) return count > 1 ? 0.65 : 0.35;
  return (count - minTagCount.value) / span;
}

function cloudTier(count: number): number {
  const r = cloudRatio(count);
  if (r >= 0.78) return 3;
  if (r >= 0.48) return 2;
  if (r >= 0.22) return 1;
  return 0;
}

function cloudFontSize(count: number): string {
  const r = cloudRatio(count);
  return `${(11.5 + r * 4.5).toFixed(1)}px`;
}

function onClickTag(row: DisplayTag) {
  if (hasFolder.value) {
    emit('filter-tag', row.tag);
    return;
  }
  activeDocTag.value = row.tag;
  const lines = row.lines ?? [];
  if (lines.length > 0) {
    const idxCursor = docJumpCursor.value[row.tag] ?? 0;
    const targetLine = lines[idxCursor % lines.length];
    docJumpCursor.value = {
      ...docJumpCursor.value,
      [row.tag]: (idxCursor + 1) % lines.length,
    };
    window.dispatchEvent(
      new CustomEvent('solomd:outline-goto', {
        detail: { line: targetLine, paneId: tiles.focusedPaneId },
      }),
    );
  }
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
      <div
        class="rs-pane-title-group"
        :title="collapsed ? t('knowledge.expandPane') : t('knowledge.collapsePane')"
      >
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="tags-panel__title">{{ t('tags.heading') }}</span>
        <span v-if="rawTags.length > 0" class="tags-panel__badge">{{ rawTags.length }}</span>
      </div>
      <div class="tags-panel__head-right">
        <div v-show="!collapsed && hasFolder" class="tags-panel__actions">
          <button
            class="tags-panel__btn tags-panel__btn--nav"
            type="button"
            :title="t('tags.yesterdayBtn')"
            @click.stop="onYesterday"
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <polyline points="10 3 5 8 10 13"/>
            </svg>
          </button>
          <button
            class="tags-panel__btn tags-panel__btn--primary"
            type="button"
            @click.stop="onToday"
          >{{ t('tags.todayBtn') }}</button>
          <button
            class="tags-panel__btn tags-panel__btn--nav"
            type="button"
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
      <!-- Search + Sort + View controls -->
      <div class="tags-panel__toolbar">
        <div class="tags-panel__search-wrap">
          <svg class="tags-panel__search-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" />
          </svg>
          <input
            v-model="searchQuery"
            type="text"
            class="tags-panel__search"
            :placeholder="t('knowledge.searchTags')"
            spellcheck="false"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="tags-panel__search-clear"
            aria-label="Clear"
            @click="searchQuery = ''"
          >
            <svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <line x1="4" y1="4" x2="12" y2="12" />
              <line x1="12" y1="4" x2="4" y2="12" />
            </svg>
          </button>
        </div>

        <div class="tags-panel__switches">
          <div v-jelly-glider="'pill'" class="tags-panel__seg">
            <button
              type="button"
              class="tags-panel__seg-btn"
              :class="{ 'is-active': sortMode === 'count' }"
              @click="sortMode = 'count'"
            >{{ t('knowledge.sortCount') }}</button>
            <button
              type="button"
              class="tags-panel__seg-btn"
              :class="{ 'is-active': sortMode === 'alpha' }"
              @click="sortMode = 'alpha'"
            >{{ t('knowledge.sortAlpha') }}</button>
          </div>

          <div v-jelly-glider="'pill'" class="tags-panel__seg">
            <button
              type="button"
              class="tags-panel__seg-btn"
              :class="{ 'is-active': viewMode === 'list' }"
              :title="t('knowledge.viewList')"
              @click="viewMode = 'list'"
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <line x1="2.5" y1="4" x2="13.5" y2="4" />
                <line x1="2.5" y1="8" x2="10.5" y2="8" />
                <line x1="2.5" y1="12" x2="7.5" y2="12" />
              </svg>
              <span>{{ t('knowledge.viewList') }}</span>
            </button>
            <button
              type="button"
              class="tags-panel__seg-btn"
              :class="{ 'is-active': viewMode === 'cloud' }"
              :title="t('knowledge.viewCloud')"
              @click="viewMode = 'cloud'"
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4.5 12h7a3 3 0 0 0 .4-5.97A4 4 0 0 0 4.2 5.2 2.8 2.8 0 0 0 4.5 12z" />
              </svg>
              <span>{{ t('knowledge.viewCloud') }}</span>
            </button>
          </div>
        </div>
      </div>

      <div v-if="filteredTags.length === 0" class="tags-panel__empty">
        {{ t('tags.empty') }}
      </div>

      <!-- Bar list view -->
      <ul v-else-if="viewMode === 'list'" class="tags-panel__list">
        <li v-for="row in filteredTags" :key="row.tag" class="tags-panel__item">
          <button
            type="button"
            class="tags-panel__row"
            :class="{ 'tags-panel__row--active': !hasFolder && activeDocTag === row.tag }"
            :title="`#${row.tag} (${row.count})`"
            @click="onClickTag(row)"
          >
            <span
              class="tags-panel__bar"
              aria-hidden="true"
              :style="{ width: `${Math.max(12, Math.round((row.count / maxTagCount) * 100))}%` }"
            ></span>
            <span class="tags-panel__pill" :title="`#${row.tag}`">#{{ row.tag }}</span>
            <span class="tags-panel__count">{{ row.count }}</span>
          </button>
        </li>
      </ul>

      <!-- Aurora Tag Cloud view -->
      <div v-else class="tags-panel__cloud">
        <button
          v-for="row in filteredTags"
          :key="row.tag"
          type="button"
          class="tags-panel__cloud-pill"
          :class="[
            `tags-panel__cloud-pill--t${cloudTier(row.count)}`,
            { 'is-selected': !hasFolder && activeDocTag === row.tag },
          ]"
          :style="{ fontSize: cloudFontSize(row.count) }"
          :title="`#${row.tag} (${row.count})`"
          @click="onClickTag(row)"
        >
          <span class="tags-panel__cloud-hash">#</span>
          <span class="tags-panel__cloud-name">{{ row.tag }}</span>
          <span class="tags-panel__cloud-count">{{ row.count }}</span>
        </button>
      </div>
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
.tags-panel__badge {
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
.tags-panel__toolbar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px 7px;
  border-bottom: 1px solid var(--border);
}
.tags-panel__search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 10px;
  background: var(--bg-soft);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--border));
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}
.tags-panel__search-wrap:focus-within {
  background: var(--bg);
  border-color: var(--accent, #ff9f40);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
}
.tags-panel__search-icon {
  flex-shrink: 0;
  color: var(--text-faint);
}
.tags-panel__search {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font: 11.5px var(--font-ui);
  padding: 0;
}
.tags-panel__search::placeholder {
  color: var(--text-faint);
}
.tags-panel__search-clear {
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
.tags-panel__search-clear:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.tags-panel__switches {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.tags-panel__seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: var(--bg-soft);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--border));
  --jelly-bg: var(--bg-elev);
  --jelly-radius: 999px;
  --jelly-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.tags-panel__seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  border-radius: 999px;
  padding: 3px 8px;
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.14s ease, background 0.14s ease;
}
.tags-panel__seg-btn:hover:not(.is-active) {
  color: var(--text);
}
.tags-panel__seg-btn.is-active {
  background: var(--bg-elev);
  color: var(--accent, #ff9f40);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}
.tags-panel__seg[data-jelly-ready="true"] .tags-panel__seg-btn.is-active {
  background: transparent;
  box-shadow: none;
}
.tags-panel__empty {
  padding: 18px 16px;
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
  margin-top: 2px;
}
.tags-panel__row {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  height: 26px;
  background: transparent;
  border: 1px solid transparent;
  padding: 2px 8px;
  border-radius: 7px;
  cursor: pointer;
  min-width: 0;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.tags-panel__row:hover,
.tags-panel__row--active {
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 30%, transparent);
}
.tags-panel__bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent),
    color-mix(in srgb, #8b5cf6 9%, transparent)
  );
  pointer-events: none;
  border-radius: inherit;
}
.tags-panel__pill {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent, #ff9f40);
  font-family: var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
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

/* Aurora Tag Cloud */
.tags-panel__cloud {
  flex: 1;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 12px 10px;
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  align-items: center;
  gap: 8px 7px;
}
.tags-panel__cloud-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 100%;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  cursor: pointer;
  line-height: 1.25;
  font-family: var(--font-ui);
  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.16s ease, border-color 0.16s ease;
}
.tags-panel__cloud-pill:hover {
  transform: translateY(-1.5px);
}
.tags-panel__cloud-pill.is-selected {
  box-shadow: 0 0 0 2px var(--accent, #ff9f40);
}
.tags-panel__cloud-pill--t0 {
  font-weight: 500;
  color: color-mix(in srgb, #06b6d4 72%, var(--text));
  background: color-mix(in srgb, #06b6d4 10%, var(--bg-soft));
  border-color: color-mix(in srgb, #06b6d4 24%, var(--border));
}
.tags-panel__cloud-pill--t1 {
  font-weight: 600;
  color: color-mix(in srgb, #8b5cf6 74%, var(--text));
  background: color-mix(in srgb, #8b5cf6 12%, var(--bg-soft));
  border-color: color-mix(in srgb, #8b5cf6 28%, var(--border));
}
.tags-panel__cloud-pill--t2 {
  font-weight: 650;
  color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--bg-soft));
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 34%, var(--border));
}
.tags-panel__cloud-pill--t3 {
  font-weight: 700;
  color: var(--accent, #ff9f40);
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 20%, var(--bg-elev)),
    color-mix(in srgb, #a855f7 16%, var(--bg-elev))
  );
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 44%, transparent);
  box-shadow: 0 4px 12px -6px color-mix(in srgb, var(--accent, #ff9f40) 45%, transparent);
}
.tags-panel__cloud-hash {
  opacity: 0.65;
  font-family: var(--font-mono);
}
.tags-panel__cloud-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tags-panel__cloud-count {
  margin-left: 4px;
  font-size: 10px;
  font-weight: 600;
  opacity: 0.78;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .tags-panel__btn,
  .tags-panel__seg-btn,
  .tags-panel__row,
  .tags-panel__cloud-pill {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
:root.narrow-viewport .tags-panel .tags-panel__search-wrap {
  min-height: 36px;
  padding: 5px 10px;
}
:root.narrow-viewport .tags-panel .tags-panel__search {
  font-size: 14px;
}
:root.narrow-viewport .tags-panel .tags-panel__seg-btn {
  padding: 6px 10px;
  font-size: 12px;
}
:root.narrow-viewport .tags-panel .tags-panel__row {
  min-height: 40px;
  padding: 8px 12px;
}
:root.narrow-viewport .tags-panel .tags-panel__cloud-pill {
  padding: 6px 12px;
}
</style>
