<script setup lang="ts">
/**
 * Bases-style YAML properties table view (v2.0 F6 + Wave 5 Aurora upgrade).
 *
 * Renders every `.md` file in the workspace as a row in a table (and falls back
 * to open Markdown tabs when no workspace index is active so single-file and
 * web preview sessions stay immediately usable). Each frontmatter key seen 2+
 * times becomes a column. Supports:
 *   - Inline Aurora new-view composer (no native window.prompt())
 *   - Cross-column real-time global search (`filterEntriesByQuery`)
 *   - One-click Markdown table & RFC-4180 CSV clipboard export with toast
 *   - Virtual scrolling + sticky Aurora glass headers + footer summary bar
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import yaml from 'js-yaml';
import { useWorkspaceIndexStore, type IndexEntry } from '../stores/workspaceIndex';
import { useTabsStore } from '../stores/tabs';
import { useToastsStore } from '../stores/toasts';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';
import {
  applyFilters,
  applySort,
  defaultViews,
  filterEntriesByQuery,
  getCellValue,
  inferColumns,
  loadSavedViews,
  persistSavedViews,
  serializeBasesToCsv,
  serializeBasesToMarkdown,
  type ColumnDef,
  type Filter,
  type SavedView,
  type SortSpec,
} from '../lib/bases';
import { BASES_CLOSE_EVENT } from '../composables/useBasesView';

const idx = useWorkspaceIndexStore();
const tabs = useTabsStore();
const toasts = useToastsStore();
const files = useFiles();
const { t } = useI18n();

// ---- live open-tab fallback when workspace index isn't ready ----
const TAB_PATH_PREFIX = 'tab://';
const FRONTMATTER_RE = /^(\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function extractTabFrontmatter(content: string): Record<string, unknown> | null {
  const m = FRONTMATTER_RE.exec(content);
  if (!m) return null;
  try {
    const parsed = yaml.load(m[2], { schema: yaml.JSON_SCHEMA });
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function extractTabTags(content: string, fm: Record<string, unknown> | null): string[] {
  const set = new Set<string>();
  const fmTags = fm?.tags;
  if (Array.isArray(fmTags)) {
    for (const item of fmTags) {
      const s = String(item ?? '').trim().replace(/^#/, '');
      if (s) set.add(s);
    }
  } else if (typeof fmTags === 'string') {
    for (const part of fmTags.split(',')) {
      const s = part.trim().replace(/^#/, '');
      if (s) set.add(s);
    }
  }
  const body = content.replace(FRONTMATTER_RE, '');
  const tagRe = /(?:^|[\s(])#([a-zA-Z0-9_\-\u4e00-\u9fff/]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(body)) !== null) {
    if (match[1]) set.add(match[1]);
  }
  return Array.from(set);
}

const fallbackTabEntries = computed<IndexEntry[]>(() => {
  if (idx.ready) return [];
  const now = Date.now();
  return tabs.tabs
    .filter((tab) => tab.language === 'markdown')
    .map((tab) => {
      const fm = extractTabFrontmatter(tab.content);
      const name = tab.fileName || 'Untitled.md';
      const stem = name.replace(/\.[^.]+$/, '');
      return {
        path: tab.filePath || `${TAB_PATH_PREFIX}${tab.id}`,
        name,
        stem,
        mtime: now,
        size: tab.content.length,
        frontmatter: fm,
        wikilinks: [],
        tags: extractTabTags(tab.content, fm),
        headings: [],
        summary: '',
        title: typeof fm?.title === 'string' ? fm.title : null,
      };
    });
});

const sourceEntries = computed<IndexEntry[]>(() =>
  idx.ready ? idx.entries : fallbackTabEntries.value,
);

const hasTableData = computed<boolean>(
  () => idx.ready || fallbackTabEntries.value.length > 0,
);

// ---- columns ----
const allColumns = computed<ColumnDef[]>(() => inferColumns(sourceEntries.value));
/** Ids of currently-visible columns. Empty array = "show all". */
const visibleColumnIds = ref<string[]>([]);
const visibleColumns = computed<ColumnDef[]>(() => {
  if (visibleColumnIds.value.length === 0) return allColumns.value;
  const set = new Set(visibleColumnIds.value);
  return allColumns.value.filter((c) => set.has(c.id));
});

// ---- filters / global search / sort / saved views ----
const filters = reactive<Filter[]>([]);
const quickSearch = ref<string>('');
const sort = ref<SortSpec | null>({ column: 'mtime', dir: 'desc' });
const savedViews = ref<SavedView[]>([]);
const activeViewName = ref<string>('All notes');

// ---- inline new view bar (replaces window.prompt) ----
const creatingView = ref(false);
const newViewName = ref('');
const newViewInputRef = ref<HTMLInputElement | null>(null);

function loadViewIntoState(v: SavedView) {
  activeViewName.value = v.name;
  filters.splice(0, filters.length, ...v.filters);
  visibleColumnIds.value = v.columns.slice();
  sort.value = v.sort ? { ...v.sort } : null;
}

function selectView(name: string) {
  const v = savedViews.value.find((x) => x.name === name);
  if (v) loadViewIntoState(v);
}

async function openNewViewBar() {
  creatingView.value = true;
  newViewName.value = '';
  await nextTick();
  newViewInputRef.value?.focus();
}

function cancelNewView() {
  creatingView.value = false;
  newViewName.value = '';
}

function confirmNewView() {
  const trimmed = newViewName.value.trim();
  if (!trimmed) return;
  const existing = savedViews.value.findIndex((v) => v.name === trimmed);
  const snapshot: SavedView = {
    name: trimmed,
    columns: visibleColumnIds.value.slice(),
    filters: filters.map((f) => ({ ...f })),
    sort: sort.value ? { ...sort.value } : null,
  };
  if (existing >= 0) savedViews.value.splice(existing, 1, snapshot);
  else savedViews.value.push(snapshot);
  persistSavedViews(savedViews.value);
  activeViewName.value = trimmed;
  creatingView.value = false;
  newViewName.value = '';
}

function deleteActiveView() {
  const i = savedViews.value.findIndex((v) => v.name === activeViewName.value);
  if (i < 0) return;
  // Don't allow deletion if it's the last one — reseed defaults.
  savedViews.value.splice(i, 1);
  if (savedViews.value.length === 0) savedViews.value = defaultViews();
  persistSavedViews(savedViews.value);
  loadViewIntoState(savedViews.value[0]);
}

// ---- filter row helpers ----
function getFilterFor(columnId: string): Filter | null {
  return filters.find((f) => f.column === columnId) ?? null;
}

function setFilter(columnId: string, op: Filter['op'], value: unknown) {
  const i = filters.findIndex((f) => f.column === columnId);
  if (
    value == null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  ) {
    if (i >= 0) filters.splice(i, 1);
    return;
  }
  const f: Filter = { column: columnId, op, value };
  if (i >= 0) filters.splice(i, 1, f);
  else filters.push(f);
}

const hasActiveFilters = computed(
  () => filters.length > 0 || quickSearch.value.trim().length > 0,
);

function clearFilters() {
  filters.splice(0, filters.length);
  quickSearch.value = '';
}

/** Tag values present across the workspace, for the multi-select dropdown. */
const tagValues = computed<string[]>(() => {
  const set = new Set<string>();
  for (const e of sourceEntries.value) for (const tag of e.tags) set.add(tag);
  return Array.from(set).sort();
});

/** Per-frontmatter-key array values (for array-column dropdowns). */
function arrayValuesFor(col: ColumnDef): string[] {
  const set = new Set<string>();
  for (const e of sourceEntries.value) {
    if (col.source === 'builtin' && col.id === 'tags') {
      for (const v of e.tags) set.add(v);
    } else if (col.source === 'frontmatter' && col.fmKey && e.frontmatter) {
      const raw = (e.frontmatter as Record<string, unknown>)[col.fmKey];
      if (Array.isArray(raw)) {
        for (const v of raw) set.add(String(v));
      } else if (raw != null) {
        set.add(String(raw));
      }
    }
  }
  return Array.from(set).sort();
}

// ---- sort header click ----
function toggleSort(col: ColumnDef) {
  if (!sort.value || sort.value.column !== col.id) {
    sort.value = { column: col.id, dir: 'asc' };
  } else if (sort.value.dir === 'asc') {
    sort.value = { column: col.id, dir: 'desc' };
  } else {
    sort.value = null;
  }
}
function sortIndicator(col: ColumnDef): string {
  if (!sort.value || sort.value.column !== col.id) return '';
  return sort.value.dir === 'asc' ? ' ▲' : ' ▼';
}

// ---- final rows after filter + quick search + sort ----
const processedRows = computed<IndexEntry[]>(() => {
  const filtered = applyFilters(sourceEntries.value, filters, allColumns.value);
  const searched = filterEntriesByQuery(filtered, visibleColumns.value, quickSearch.value);
  return applySort(searched, sort.value, allColumns.value);
});

// ---- clipboard export (Markdown / CSV) ----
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

async function copyMarkdownTable() {
  if (visibleColumns.value.length === 0) return;
  const md = serializeBasesToMarkdown(processedRows.value, visibleColumns.value);
  await copyText(md);
  toasts.success(t('basesPro.exportedMd', { n: processedRows.value.length }));
}

async function copyCsvTable() {
  if (visibleColumns.value.length === 0) return;
  const csv = serializeBasesToCsv(processedRows.value, visibleColumns.value);
  await copyText(csv);
  toasts.success(t('basesPro.exportedCsv', { n: processedRows.value.length }));
}

// ---- virtual scroll ----
const ROW_HEIGHT = 28; // px, matches CSS
const BUFFER_ROWS = 20;

const scrollEl = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(600);

function onScroll(e: Event) {
  scrollTop.value = (e.target as HTMLElement).scrollTop;
}

function recomputeViewport() {
  if (scrollEl.value) {
    viewportHeight.value = scrollEl.value.clientHeight;
  }
}

const visibleSlice = computed(() => {
  const total = processedRows.value.length;
  if (total === 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const visibleStart = Math.floor(scrollTop.value / ROW_HEIGHT);
  const visibleCount = Math.ceil(viewportHeight.value / ROW_HEIGHT);
  const start = Math.max(0, visibleStart - BUFFER_ROWS);
  const end = Math.min(total, visibleStart + visibleCount + BUFFER_ROWS);
  return {
    start,
    end,
    padTop: start * ROW_HEIGHT,
    padBottom: (total - end) * ROW_HEIGHT,
  };
});

const visibleRows = computed(() =>
  processedRows.value.slice(visibleSlice.value.start, visibleSlice.value.end),
);

let io: IntersectionObserver | null = null;
function setupObserver() {
  if (!scrollEl.value || typeof IntersectionObserver === 'undefined') return;
  io = new IntersectionObserver(() => {
    recomputeViewport();
  });
  io.observe(scrollEl.value);
}

// ---- column picker ----
const columnPickerOpen = ref(false);
function toggleColumn(id: string) {
  if (visibleColumnIds.value.length === 0) {
    visibleColumnIds.value = allColumns.value.map((c) => c.id);
  }
  const i = visibleColumnIds.value.indexOf(id);
  if (i >= 0) visibleColumnIds.value.splice(i, 1);
  else visibleColumnIds.value.push(id);
}
function isColumnVisible(id: string): boolean {
  if (visibleColumnIds.value.length === 0) return true;
  return visibleColumnIds.value.includes(id);
}

// ---- file open ----
async function openEntry(entry: IndexEntry) {
  if (entry.path.startsWith(TAB_PATH_PREFIX)) {
    const id = entry.path.slice(TAB_PATH_PREFIX.length);
    tabs.activate(id);
    closeBases();
    return;
  }
  await files.openPath(entry.path, { bypassNewWindow: true });
}

function closeBases() {
  window.dispatchEvent(new CustomEvent(BASES_CLOSE_EVENT));
}

// ---- lifecycle ----
let resizeHandler: (() => void) | null = null;

onMounted(() => {
  savedViews.value = loadSavedViews();
  if (savedViews.value.length === 0) {
    savedViews.value = defaultViews();
    persistSavedViews(savedViews.value);
  }
  if (
    tagValues.value.includes('project') &&
    !savedViews.value.some((v) => v.name === 'Tagged #project')
  ) {
    savedViews.value.push({
      name: 'Tagged #project',
      columns: [],
      filters: [{ column: 'tags', op: 'has-tag', value: 'project' }],
      sort: { column: 'mtime', dir: 'desc' },
    });
    persistSavedViews(savedViews.value);
  }
  loadViewIntoState(savedViews.value[0]);

  recomputeViewport();
  setupObserver();
  resizeHandler = () => recomputeViewport();
  window.addEventListener('resize', resizeHandler);
});

onBeforeUnmount(() => {
  if (resizeHandler) window.removeEventListener('resize', resizeHandler);
  if (io) {
    io.disconnect();
    io = null;
  }
});

watch(
  () => [processedRows.value.length, activeViewName.value],
  () => {
    if (scrollEl.value) scrollEl.value.scrollTop = 0;
    scrollTop.value = 0;
  },
);

// ---- per-cell text for keyed rendering ----
function cellText(entry: IndexEntry, col: ColumnDef): string {
  return String(getCellValue(entry, col) ?? '');
}

// ---- date range filter helpers ----
function getDateRangeStart(columnId: string): string {
  const f = filters.find((x) => x.column === columnId && x.op === '>');
  if (!f || !f.value) return '';
  const d = new Date(typeof f.value === 'number' ? f.value : String(f.value));
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function getDateRangeEnd(columnId: string): string {
  const f = filters.find((x) => x.column === columnId && x.op === '<');
  if (!f || !f.value) return '';
  const d = new Date(typeof f.value === 'number' ? f.value : String(f.value));
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function setDateRangeStart(columnId: string, value: string) {
  const i = filters.findIndex((x) => x.column === columnId && x.op === '>');
  if (!value) {
    if (i >= 0) filters.splice(i, 1);
    return;
  }
  const ms = new Date(value).getTime();
  if (isNaN(ms)) return;
  const f: Filter = { column: columnId, op: '>', value: ms };
  if (i >= 0) filters.splice(i, 1, f);
  else filters.push(f);
}
function setDateRangeEnd(columnId: string, value: string) {
  const i = filters.findIndex((x) => x.column === columnId && x.op === '<');
  if (!value) {
    if (i >= 0) filters.splice(i, 1);
    return;
  }
  const ms = new Date(value).getTime();
  if (isNaN(ms)) return;
  const f: Filter = { column: columnId, op: '<', value: ms };
  if (i >= 0) filters.splice(i, 1, f);
  else filters.push(f);
}

// ---- multi-select tag filter ----
function selectedTagsFor(columnId: string): string[] {
  const f = filters.find((x) => x.column === columnId && x.op === 'has-tag');
  if (!f) return [];
  return Array.isArray(f.value) ? (f.value as string[]) : [String(f.value)];
}
function toggleTagFilter(columnId: string, tag: string) {
  const cur = selectedTagsFor(columnId);
  const next = cur.includes(tag) ? cur.filter((x) => x !== tag) : [...cur, tag];
  setFilter(columnId, 'has-tag', next);
}
</script>

<template>
  <div class="bases">
    <header class="bases__head">
      <div class="bases__head-left">
        <button
          type="button"
          class="bases__back"
          :title="t('bases.back')"
          @click="closeBases"
        >
          {{ t('bases.back') }}
        </button>
        <strong class="bases__title">{{ t('bases.title') }}</strong>
        <select
          class="bases__view-select"
          :value="activeViewName"
          @change="(e) => selectView((e.target as HTMLSelectElement).value)"
        >
          <option v-for="v in savedViews" :key="v.name" :value="v.name">
            {{ v.name }}
          </option>
        </select>
        <button
          type="button"
          class="bases__btn"
          :class="{ 'is-active': creatingView }"
          @click="creatingView ? cancelNewView() : openNewViewBar()"
        >
          + {{ t('bases.newView') }}
        </button>
        <button
          type="button"
          class="bases__btn"
          :disabled="savedViews.length <= 1"
          @click="deleteActiveView"
        >
          {{ t('bases.deleteView') }}
        </button>
      </div>

      <div class="bases__head-right">
        <div class="bases__search-wrap">
          <svg
            class="bases__search-icon"
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.5" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" />
          </svg>
          <input
            v-model="quickSearch"
            type="text"
            class="bases__search-input"
            :placeholder="t('basesPro.quickSearch')"
            spellcheck="false"
            @keydown.esc.prevent="quickSearch = ''"
          />
          <button
            v-if="quickSearch"
            type="button"
            class="bases__search-clear"
            :aria-label="t('basesPro.cancel')"
            @click="quickSearch = ''"
          >
            <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round">
              <line x1="4" y1="4" x2="12" y2="12" />
              <line x1="12" y1="4" x2="4" y2="12" />
            </svg>
          </button>
        </div>

        <button
          type="button"
          class="bases__btn bases__btn--export"
          :disabled="visibleColumns.length === 0"
          :title="t('basesPro.exportMd')"
          @click="copyMarkdownTable"
        >
          {{ t('basesPro.exportMd') }}
        </button>
        <button
          type="button"
          class="bases__btn bases__btn--export"
          :disabled="visibleColumns.length === 0"
          :title="t('basesPro.exportCsv')"
          @click="copyCsvTable"
        >
          {{ t('basesPro.exportCsv') }}
        </button>

        <div class="bases__col-picker">
          <button type="button" class="bases__btn" @click="columnPickerOpen = !columnPickerOpen">
            {{ t('bases.columns') }}
          </button>
          <Transition name="bases-pop">
            <div v-if="columnPickerOpen" class="bases__col-menu" @click.stop>
              <label
                v-for="c in allColumns"
                :key="c.id"
                class="bases__col-menu-item"
                :title="c.label"
              >
                <input
                  type="checkbox"
                  :checked="isColumnVisible(c.id)"
                  @change="toggleColumn(c.id)"
                />
                <span class="bases__col-menu-label">{{ c.label }}</span>
                <span class="bases__kind">{{ c.kind }}</span>
              </label>
            </div>
          </Transition>
        </div>

        <button
          v-if="hasActiveFilters"
          type="button"
          class="bases__btn"
          @click="clearFilters"
        >
          {{ t('bases.clearFilters') }}
        </button>
        <span class="bases__count">
          {{ t('bases.rowCount', { n: processedRows.length }) }}
        </span>
      </div>
    </header>

    <Transition name="bases-pop">
      <div v-if="creatingView" class="bases__inline-create">
        <input
          ref="newViewInputRef"
          v-model="newViewName"
          type="text"
          class="bases__inline-input"
          :placeholder="t('basesPro.newViewPlaceholder')"
          @keydown.enter.prevent="confirmNewView"
          @keydown.esc.prevent="cancelNewView"
        />
        <div class="bases__inline-actions">
          <button
            type="button"
            class="bases__btn bases__btn--primary"
            :disabled="!newViewName.trim()"
            @click="confirmNewView"
          >
            {{ t('basesPro.saveView') }}
          </button>
          <button
            type="button"
            class="bases__btn"
            @click="cancelNewView"
          >
            {{ t('basesPro.cancel') }}
          </button>
        </div>
      </div>
    </Transition>

    <div v-if="!hasTableData" class="bases__empty">
      {{ t('bases.openFolder') }}
    </div>
    <div v-else-if="sourceEntries.length === 0" class="bases__empty">
      {{ t('bases.noEntries') }}
    </div>
    <div v-else class="bases__scroll" ref="scrollEl" @scroll="onScroll">
      <table class="bases__table">
        <thead>
          <tr>
            <th
              v-for="col in visibleColumns"
              :key="col.id"
              class="bases__th"
              :class="`bases__th--${col.kind}`"
              :title="col.label"
              @click="toggleSort(col)"
            >
              {{ col.label }}<span class="bases__sort">{{ sortIndicator(col) }}</span>
            </th>
          </tr>
          <tr class="bases__filter-row">
            <th
              v-for="col in visibleColumns"
              :key="col.id"
              class="bases__filter-cell"
            >
              <!-- Date / mtime: range pickers -->
              <template
                v-if="col.kind === 'date' || (col.source === 'builtin' && col.id === 'mtime')"
              >
                <div class="bases__range">
                  <input
                    type="date"
                    :value="getDateRangeStart(col.id)"
                    :title="t('bases.dateAfter')"
                    @input="(e) => setDateRangeStart(col.id, (e.target as HTMLInputElement).value)"
                  />
                  <input
                    type="date"
                    :value="getDateRangeEnd(col.id)"
                    :title="t('bases.dateBefore')"
                    @input="(e) => setDateRangeEnd(col.id, (e.target as HTMLInputElement).value)"
                  />
                </div>
              </template>

              <!-- Array / tags: multi-select dropdown -->
              <template v-else-if="col.kind === 'array'">
                <details class="bases__multi">
                  <summary>
                    {{ selectedTagsFor(col.id).length === 0
                      ? t('bases.anyValue')
                      : selectedTagsFor(col.id).join(', ') }}
                  </summary>
                  <div class="bases__multi-list">
                    <label
                      v-for="v in arrayValuesFor(col)"
                      :key="v"
                      class="bases__multi-item"
                      :title="v"
                    >
                      <input
                        type="checkbox"
                        :checked="selectedTagsFor(col.id).includes(v)"
                        @change="toggleTagFilter(col.id, v)"
                      />
                      <span class="bases__multi-label">{{ v }}</span>
                    </label>
                    <div v-if="arrayValuesFor(col).length === 0" class="bases__multi-empty">
                      {{ t('bases.noValues') }}
                    </div>
                  </div>
                </details>
              </template>

              <!-- Number: > operator -->
              <template v-else-if="col.kind === 'number'">
                <input
                  type="number"
                  class="bases__filter-input"
                  :placeholder="t('bases.filterNumber')"
                  :value="(getFilterFor(col.id) && getFilterFor(col.id)!.op === '>') ? String(getFilterFor(col.id)!.value ?? '') : ''"
                  @input="(e) => setFilter(col.id, '>', (e.target as HTMLInputElement).value)"
                />
              </template>

              <!-- Boolean: tri-state select -->
              <template v-else-if="col.kind === 'boolean'">
                <select
                  class="bases__filter-input"
                  :value="getFilterFor(col.id) ? String(getFilterFor(col.id)!.value) : ''"
                  @change="(e) => {
                    const v = (e.target as HTMLSelectElement).value;
                    setFilter(col.id, 'equals', v === '' ? null : v === 'true');
                  }"
                >
                  <option value="">{{ t('bases.anyValue') }}</option>
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              </template>

              <!-- Text fallback -->
              <template v-else>
                <input
                  type="text"
                  class="bases__filter-input"
                  :placeholder="t('bases.filterText')"
                  :value="getFilterFor(col.id) ? String(getFilterFor(col.id)!.value ?? '') : ''"
                  @input="(e) => setFilter(col.id, 'contains', (e.target as HTMLInputElement).value)"
                />
              </template>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-if="visibleSlice.padTop > 0"
            class="bases__pad"
            :style="{ height: visibleSlice.padTop + 'px' }"
          ></tr>
          <tr
            v-for="entry in visibleRows"
            :key="entry.path"
            class="bases__row"
          >
            <td
              v-for="col in visibleColumns"
              :key="col.id"
              class="bases__td"
              :class="`bases__td--${col.kind}`"
              :title="cellText(entry, col)"
            >
              <a
                v-if="col.id === 'name'"
                href="#"
                class="bases__link"
                :title="cellText(entry, col)"
                @click.prevent="openEntry(entry)"
              >{{ cellText(entry, col) }}</a>
              <template v-else>{{ cellText(entry, col) }}</template>
            </td>
          </tr>
          <tr
            v-if="visibleSlice.padBottom > 0"
            class="bases__pad"
            :style="{ height: visibleSlice.padBottom + 'px' }"
          ></tr>
          <tr v-if="processedRows.length === 0">
            <td :colspan="visibleColumns.length" class="bases__empty-row">
              {{ t('bases.noMatch') }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="bases__footer">
      <span class="bases__summary">
        {{ t('basesPro.rowSummary', { shown: processedRows.length, total: sourceEntries.length }) }}
      </span>
      <span class="bases__footer-view">{{ activeViewName }}</span>
    </footer>
  </div>
</template>

<style scoped>
.bases {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  max-width: 100%;
  background: var(--bg);
  color: var(--text);
  overflow: hidden;
}
.bases__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--border);
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--bg-soft) 72%, var(--bg-elev)),
    color-mix(in srgb, var(--accent, #ff9f40) 5%, var(--bg-elev))
  );
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  flex-wrap: wrap;
  min-width: 0;
  box-sizing: border-box;
}
.bases__head-left,
.bases__head-right {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}
.bases__back {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--text);
  padding: 4px 11px;
  font-size: 12px;
  border-radius: 999px;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.bases__back:hover {
  background: var(--bg-hover);
  border-color: var(--accent);
  color: var(--accent);
}
.bases__title {
  font-size: 12.5px;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.bases__view-select,
.bases__btn {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--text);
  padding: 4px 11px;
  font-size: 12px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.bases__btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--accent);
  color: var(--accent);
}
.bases__btn.is-active {
  border-color: var(--accent, #ff9f40);
  color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 12%, var(--bg-elev));
}
.bases__btn--primary {
  background: var(--accent, #ff9f40);
  border-color: var(--accent, #ff9f40);
  color: var(--accent-fg, #ffffff);
  font-weight: 600;
}
.bases__btn--primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent, #ff9f40) 88%, #000000);
  border-color: var(--accent, #ff9f40);
  color: var(--accent-fg, #ffffff);
}
.bases__btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.bases__search-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  height: 27px;
  min-width: 150px;
  max-width: 240px;
  flex: 1 1 160px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 20%, var(--border));
  background: color-mix(in srgb, var(--bg-elev) 88%, transparent);
  box-sizing: border-box;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.bases__search-wrap:focus-within {
  border-color: var(--accent, #ff9f40);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #ff9f40) 18%, transparent);
}
.bases__search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}
.bases__search-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  outline: none;
}
.bases__search-input::placeholder {
  color: var(--text-faint, var(--text-muted));
}
.bases__search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
}
.bases__search-clear:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.bases__inline-create {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, var(--border));
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg-elev)),
    color-mix(in srgb, #a855f7 8%, var(--bg-soft))
  );
  backdrop-filter: blur(18px) saturate(165%);
  -webkit-backdrop-filter: blur(18px) saturate(165%);
  flex-wrap: wrap;
}
.bases__inline-input {
  flex: 1 1 200px;
  min-width: 0;
  max-width: 340px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 35%, var(--border));
  background: var(--bg-elev);
  color: var(--text);
  font-size: 12.5px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.bases__inline-input:focus {
  border-color: var(--accent, #ff9f40);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #ff9f40) 20%, transparent);
}
.bases__inline-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.bases__col-picker {
  position: relative;
}
.bases__col-menu {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 6px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(180%);
  -webkit-backdrop-filter: blur(22px) saturate(180%);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 22%, var(--border));
  border-radius: 13px;
  padding: 6px;
  min-width: 204px;
  max-height: 320px;
  overflow-y: auto;
  z-index: 20;
  box-shadow: 0 12px 30px -8px rgba(0, 0, 0, 0.24);
  transform-origin: top right;
}
.bases__col-menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 2px 8px;
  font-size: 12px;
  cursor: pointer;
  border-radius: 4px;
  min-width: 0;
}
.bases__col-menu-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bases__col-menu-item:hover {
  background: var(--bg-hover);
}
.bases__kind {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-faint);
  text-transform: uppercase;
}
.bases__count {
  padding: 2px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
  font-size: 11px;
  font-weight: 600;
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
}
.bases__empty {
  flex: 1;
  padding: 48px 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 13px;
}
.bases__scroll {
  flex: 1;
  overflow: auto;
  min-height: 0;
  min-width: 0;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-x: contain;
}
.bases__table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 12px;
  table-layout: auto;
}
.bases__th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: color-mix(in srgb, var(--bg-soft) 80%, var(--bg-elev));
  backdrop-filter: blur(12px) saturate(150%);
  -webkit-backdrop-filter: blur(12px) saturate(150%);
  text-align: left;
  padding: 6px 10px;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
}
.bases__th:hover {
  color: var(--text);
}
.bases__th--number {
  text-align: right;
}
.bases__sort {
  font-size: 10px;
  color: var(--accent);
  margin-left: 2px;
}
.bases__filter-row {
  position: sticky;
  top: 28px;
  z-index: 1;
}
.bases__filter-cell {
  background: var(--bg);
  padding: 4px 8px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
.bases__filter-input {
  width: 100%;
  font-size: 11px;
  padding: 3px 9px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text);
  box-sizing: border-box;
  outline: none;
  transition: border-color 0.14s ease;
}
.bases__filter-input:focus {
  border-color: var(--accent);
}
.bases__range {
  display: flex;
  gap: 4px;
}
.bases__range input {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  padding: 3px 8px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text);
  box-sizing: border-box;
  outline: none;
  transition: border-color 0.14s ease;
}
.bases__range input:focus {
  border-color: var(--accent);
}
.bases__multi {
  font-size: 11px;
}
.bases__multi summary {
  cursor: pointer;
  padding: 3px 9px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 999px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  list-style: none;
  transition: border-color 0.14s ease;
}
.bases__multi summary::-webkit-details-marker {
  display: none;
}
.bases__multi-list {
  margin-top: 2px;
  padding: 4px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 6px;
  max-height: 180px;
  overflow-y: auto;
}
.bases__multi-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding: 2px 4px;
  cursor: pointer;
  border-radius: 3px;
  min-width: 0;
}
.bases__multi-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bases__multi-item:hover {
  background: var(--bg-hover);
}
.bases__multi-empty {
  padding: 6px;
  text-align: center;
  color: var(--text-faint);
}
.bases__row:hover .bases__td {
  background: color-mix(in srgb, var(--accent, #ff9f40) 6%, transparent);
}
.bases__td {
  padding: 3px 10px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 280px;
  height: 28px;
  box-sizing: border-box;
}
.bases__td--number {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.bases__td--date {
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}
.bases__link {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--accent);
  text-decoration: none;
  cursor: pointer;
  font-weight: 500;
}
.bases__link:hover {
  text-decoration: underline;
}
.bases__pad td {
  padding: 0;
  border: 0;
}
.bases__pad {
  /* Spacer rows for virtual scrolling. Height set inline. */
}
.bases__empty-row {
  padding: 32px 16px;
  text-align: center;
  color: var(--text-faint);
}
.bases__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 68%, var(--bg-elev));
  font-size: 11.5px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.bases__summary {
  font-variant-numeric: tabular-nums;
}
.bases__footer-view {
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 20%, var(--border));
  background: color-mix(in srgb, var(--accent, #ff9f40) 8%, transparent);
  color: var(--accent, #ff9f40);
  font-size: 10.5px;
  font-weight: 500;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bases-pop-enter-active {
  transition: opacity 0.16s ease, transform 0.2s var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.bases-pop-leave-active {
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.bases-pop-enter-from,
.bases-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.97);
}

@media (prefers-reduced-motion: reduce) {
  .bases-pop-enter-active,
  .bases-pop-leave-active,
  .bases__back,
  .bases__view-select,
  .bases__btn,
  .bases__search-wrap,
  .bases__inline-input,
  .bases__filter-input,
  .bases__range input,
  .bases__multi summary {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
/* Narrow-viewport & phone touch/scroll optimizations (non-scoped CSS). */
:root.narrow-viewport .bases .bases__head {
  padding: 8px 10px;
  gap: 8px;
}
:root.narrow-viewport .bases .bases__head-left,
:root.narrow-viewport .bases .bases__head-right {
  width: 100%;
  gap: 6px;
}
:root.narrow-viewport .bases .bases__search-wrap {
  max-width: none;
  flex: 1 1 100%;
  height: 36px;
  padding: 0 12px;
}
:root.narrow-viewport .bases .bases__search-input {
  font-size: 14px;
}
:root.narrow-viewport .bases .bases__back,
:root.narrow-viewport .bases .bases__view-select,
:root.narrow-viewport .bases .bases__btn {
  min-height: 34px;
  padding: 5px 12px;
  font-size: 12.5px;
}
:root.narrow-viewport .bases .bases__inline-create {
  padding: 10px;
}
:root.narrow-viewport .bases .bases__inline-input {
  max-width: none;
  flex: 1 1 100%;
  height: 36px;
  font-size: 14px;
}
:root.narrow-viewport .bases .bases__table {
  min-width: 560px;
}
:root.narrow-viewport .bases .bases__td {
  max-width: 220px;
}
:root.narrow-viewport .bases .bases__footer {
  padding: 8px 10px;
}
</style>
