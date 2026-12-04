<script setup lang="ts">
/**
 * Table Workbench Pro — grid editor for Markdown tables.
 *
 * Edits tables as an interactive spreadsheet grid with column sorting,
 * row/column transposition, CSV/TSV (Excel/Sheets/Feishu) import, and RFC-4180
 * CSV clipboard export, then writes column-aligned Markdown back on Apply.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import {
  parseTable,
  serializeTable,
  insertRow,
  deleteRow,
  moveRow,
  insertColumn,
  deleteColumn,
  moveColumn,
  setAlign,
  setCell,
  emptyTable,
  sortTableByColumn,
  transposeTable,
  parseDelimitedTable,
  serializeTableCsv,
  type TableAlign,
  type TableModel,
} from '../lib/markdown-table';
import { useI18n } from '../i18n';
import { useToastsStore } from '../stores/toasts';

const props = defineProps<{ source: string }>();
const emit = defineEmits<{
  (e: 'apply', markdown: string): void;
  (e: 'close'): void;
}>();

const { t } = useI18n();
const toasts = useToastsStore();

const model = ref<TableModel>(parseTable(props.source) ?? emptyTable());
/** Active cell coordinates; row === -1 denotes the header row. */
const focused = ref<{ row: number; col: number }>({ row: -1, col: 0 });
const gridEl = ref<HTMLElement | null>(null);

const importOpen = ref(false);
const importText = ref('');
const importError = ref('');
const importBoxEl = ref<HTMLTextAreaElement | null>(null);

const csvCopied = ref(false);
let csvCopyTimer: ReturnType<typeof setTimeout> | null = null;

onBeforeUnmount(() => {
  if (csvCopyTimer) {
    clearTimeout(csvCopyTimer);
    csvCopyTimer = null;
  }
});

watch(
  () => props.source,
  (next) => {
    model.value = parseTable(next) ?? emptyTable();
    focused.value = { row: -1, col: 0 };
    importOpen.value = false;
    importError.value = '';
  },
);

const preview = computed(() => serializeTable(model.value));
const colCount = computed(() => model.value.header.length);
const rowCount = computed(() => model.value.rows.length);
const dimensionsLabel = computed(() =>
  t('tablePro.dimensions', { rows: rowCount.value, cols: colCount.value }),
);

const ALIGNS: Array<{ value: TableAlign; titleKey: string }> = [
  { value: null, titleKey: 'tableEditor.align' },
  { value: 'left', titleKey: 'editorCtx.alignLeft' },
  { value: 'center', titleKey: 'editorCtx.alignCenter' },
  { value: 'right', titleKey: 'editorCtx.alignRight' },
];

function onCellInput(row: number, col: number, e: Event) {
  const value = (e.target as HTMLElement).textContent ?? '';
  model.value = setCell(model.value, row, col, value);
}

const vCellText = {
  mounted(el: HTMLElement, binding: { value: string }) {
    el.textContent = binding.value ?? '';
  },
  updated(el: HTMLElement, binding: { value: string }) {
    if (typeof document !== 'undefined' && document.activeElement === el) return;
    const next = binding.value ?? '';
    if (el.textContent !== next) el.textContent = next;
  },
};

function focusCell(row: number, col: number) {
  focused.value = { row, col };
}

/** Restore focus into the grid after a structural change. */
async function refocus(row: number, col: number) {
  const safeRow = Math.max(-1, Math.min(row, model.value.rows.length - 1));
  const safeCol = Math.max(0, Math.min(col, Math.max(0, model.value.header.length - 1)));
  focused.value = { row: safeRow, col: safeCol };
  await nextTick();
  const sel = `[data-cell="${safeRow}:${safeCol}"]`;
  (gridEl.value?.querySelector(sel) as HTMLElement | null)?.focus();
}

function addRowBelow() {
  const at = focused.value.row + 1;
  model.value = insertRow(model.value, at);
  void refocus(at, focused.value.col);
}
function addRowAbove() {
  const at = Math.max(0, focused.value.row);
  model.value = insertRow(model.value, at);
  void refocus(at, focused.value.col);
}
function removeRow() {
  if (focused.value.row < 0) return;
  const at = focused.value.row;
  model.value = deleteRow(model.value, at);
  void refocus(Math.min(at, model.value.rows.length - 1), focused.value.col);
}
function rowUp() {
  const at = focused.value.row;
  if (at <= 0) return;
  model.value = moveRow(model.value, at, at - 1);
  void refocus(at - 1, focused.value.col);
}
function rowDown() {
  const at = focused.value.row;
  if (at < 0 || at >= model.value.rows.length - 1) return;
  model.value = moveRow(model.value, at, at + 1);
  void refocus(at + 1, focused.value.col);
}

function addColRight() {
  const at = focused.value.col + 1;
  model.value = insertColumn(model.value, at);
  void refocus(focused.value.row, at);
}
function addColLeft() {
  const at = focused.value.col;
  model.value = insertColumn(model.value, at);
  void refocus(focused.value.row, at);
}
function removeCol() {
  const at = focused.value.col;
  model.value = deleteColumn(model.value, at);
  void refocus(focused.value.row, Math.min(at, model.value.header.length - 1));
}
function colLeft() {
  const at = focused.value.col;
  if (at <= 0) return;
  model.value = moveColumn(model.value, at, at - 1);
  void refocus(focused.value.row, at - 1);
}
function colRight() {
  const at = focused.value.col;
  if (at >= model.value.header.length - 1) return;
  model.value = moveColumn(model.value, at, at + 1);
  void refocus(focused.value.row, at + 1);
}
function chooseAlign(a: TableAlign) {
  model.value = setAlign(model.value, focused.value.col, a);
}

function sortCol(dir: 'asc' | 'desc') {
  model.value = sortTableByColumn(model.value, focused.value.col, dir);
  void refocus(focused.value.row, focused.value.col);
}

function doTranspose() {
  model.value = transposeTable(model.value);
  const nextRow = Math.min(focused.value.row, model.value.rows.length - 1);
  const nextCol = Math.min(focused.value.col, Math.max(0, model.value.header.length - 1));
  void refocus(nextRow, nextCol);
}

function toggleImport() {
  importOpen.value = !importOpen.value;
  importError.value = '';
  if (importOpen.value) {
    void nextTick(() => {
      importBoxEl.value?.focus();
    });
  }
}

function cancelImport() {
  importOpen.value = false;
  importError.value = '';
}

function applyImport() {
  const parsed = parseDelimitedTable(importText.value);
  if (!parsed) {
    importError.value = t('tablePro.importInvalid');
    return;
  }
  model.value = model.value.prefix ? { ...parsed, prefix: model.value.prefix } : parsed;
  importOpen.value = false;
  importText.value = '';
  importError.value = '';
  void refocus(-1, 0);
}

async function copyCsv() {
  const csv = serializeTableCsv(model.value);
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(csv);
    } else if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = csv;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    csvCopied.value = true;
    if (csvCopyTimer) clearTimeout(csvCopyTimer);
    csvCopyTimer = setTimeout(() => {
      csvCopied.value = false;
      csvCopyTimer = null;
    }, 1800);
    toasts.success(t('tablePro.csvCopied'));
  } catch (err) {
    console.error('[TableEditor] Failed to copy CSV to clipboard:', err);
  }
}

function apply() {
  emit('apply', serializeTable(model.value));
  emit('close');
}

/**
 * Keyboard navigation across grid cells:
 * - Tab / Shift+Tab moves across cells; Tab on the last cell appends a new row.
 * - Enter moves down a row (appending a row at the bottom); Shift+Enter inserts `<br>`.
 * - Cmd/Ctrl+Enter applies; Escape closes the import drawer or dialog.
 */
function onKeydown(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  const inImport = target?.closest('.tbl__import') != null;

  if (e.key === 'Escape') {
    e.preventDefault();
    if (importOpen.value) {
      cancelImport();
    } else {
      emit('close');
    }
    return;
  }

  if (inImport) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      applyImport();
    }
    return;
  }

  if (e.key === 'Enter' && !e.isComposing) {
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      apply();
      return;
    }
    if (target && target.classList.contains('tbl__cell')) {
      if (e.shiftKey) {
        e.preventDefault();
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const node = document.createTextNode('<br>');
          range.insertNode(node);
          range.setStartAfter(node);
          range.setEndAfter(node);
          sel.removeAllRanges();
          sel.addRange(range);
          target.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }
      e.preventDefault();
      const nextRow = focused.value.row + 1;
      if (nextRow >= model.value.rows.length) {
        model.value = insertRow(model.value, model.value.rows.length);
        void refocus(model.value.rows.length - 1, focused.value.col);
      } else {
        void refocus(nextRow, focused.value.col);
      }
    }
    return;
  }

  if (e.key !== 'Tab') return;
  if (target && !target.classList.contains('tbl__cell') && target.closest('button, summary, textarea')) {
    return;
  }

  e.preventDefault();
  const { row, col } = focused.value;
  const cols = colCount.value;
  if (cols <= 0) return;

  if (!e.shiftKey) {
    const isLastCell =
      (model.value.rows.length === 0 && row === -1 && col === cols - 1) ||
      (row === model.value.rows.length - 1 && col === cols - 1);
    if (isLastCell) {
      model.value = insertRow(model.value, model.value.rows.length);
      void refocus(model.value.rows.length - 1, 0);
      return;
    }
    const flat = (row + 1) * cols + col + 1;
    void refocus(Math.floor(flat / cols) - 1, flat % cols);
    return;
  }

  const total = (model.value.rows.length + 1) * cols;
  let flat = (row + 1) * cols + col - 1;
  flat = ((flat % total) + total) % total;
  void refocus(Math.floor(flat / cols) - 1, flat % cols);
}
</script>

<template>
  <div class="tbl__backdrop" @click.self="emit('close')" @keydown="onKeydown">
    <div class="tbl" role="dialog" aria-modal="true" :aria-label="t('tableEditor.heading')">
      <header class="tbl__head">
        <span class="tbl__title">{{ t('tableEditor.heading') }}</span>
        <span class="tbl__size" :title="dimensionsLabel">{{ rowCount }} × {{ colCount }}</span>
        <button
          class="tbl__x"
          type="button"
          :title="t('tableEditor.cancel')"
          :aria-label="t('tableEditor.cancel')"
          @click="emit('close')"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
            <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
            <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
          </svg>
        </button>
      </header>

      <div class="tbl__toolbar" role="toolbar" :aria-label="t('tableEditor.heading')">
        <div class="tbl__group">
          <span class="tbl__grouplabel">{{ t('tableEditor.row') }}</span>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.rowAbove')"
            :aria-label="t('tableEditor.rowAbove')"
            @click="addRowAbove"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="9" width="12" height="4.5" rx="1" />
              <path d="M8 6.5V2M5.75 4.25L8 2l2.25 2.25" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.rowBelow')"
            :aria-label="t('tableEditor.rowBelow')"
            @click="addRowBelow"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="4.5" rx="1" />
              <path d="M8 9.5V14M5.75 11.75L8 14l2.25-2.25" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.rowUp')"
            :aria-label="t('tableEditor.rowUp')"
            @click="rowUp"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 3h10" />
              <path d="M8 13V6M5.25 8.5L8 5.75 10.75 8.5" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.rowDown')"
            :aria-label="t('tableEditor.rowDown')"
            @click="rowDown"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 13h10" />
              <path d="M8 3v7M5.25 7.5L8 10.25 10.75 7.5" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn tbl__danger"
            :title="t('tableEditor.rowDelete')"
            :aria-label="t('tableEditor.rowDelete')"
            @click="removeRow"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="4" width="12" height="8" rx="1" stroke-dasharray="2 1.6" />
              <path d="M6.2 6.2l3.6 3.6M9.8 6.2l-3.6 3.6" />
            </svg>
          </button>
        </div>

        <span class="tbl__sep" aria-hidden="true" />

        <div class="tbl__group">
          <span class="tbl__grouplabel">{{ t('tableEditor.column') }}</span>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.colLeft')"
            :aria-label="t('tableEditor.colLeft')"
            @click="addColLeft"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="2" width="4.5" height="12" rx="1" />
              <path d="M6.5 8H2M4.25 5.75L2 8l2.25 2.25" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.colRight')"
            :aria-label="t('tableEditor.colRight')"
            @click="addColRight"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2.5" y="2" width="4.5" height="12" rx="1" />
              <path d="M9.5 8H14M11.75 5.75L14 8l-2.25 2.25" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.colMoveLeft')"
            :aria-label="t('tableEditor.colMoveLeft')"
            @click="colLeft"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 3v10" />
              <path d="M13 8H6M8.5 5.25L5.75 8 8.5 10.75" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tableEditor.colMoveRight')"
            :aria-label="t('tableEditor.colMoveRight')"
            @click="colRight"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13 3v10" />
              <path d="M3 8h7M7.5 5.25L10.25 8 7.5 10.75" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn tbl__danger"
            :title="t('tableEditor.colDelete')"
            :aria-label="t('tableEditor.colDelete')"
            @click="removeCol"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="4" y="2" width="8" height="12" rx="1" stroke-dasharray="2 1.6" />
              <path d="M6.2 6.2l3.6 3.6M9.8 6.2l-3.6 3.6" />
            </svg>
          </button>
        </div>

        <span class="tbl__sep" aria-hidden="true" />

        <div class="tbl__group" role="group" :aria-label="t('tableEditor.align')">
          <button
            v-for="a in ALIGNS"
            :key="String(a.value)"
            type="button"
            class="tbl__iconbtn"
            :class="{ 'tbl__on': model.aligns[focused.col] === a.value }"
            :title="t(a.titleKey)"
            :aria-label="t(a.titleKey)"
            :aria-pressed="model.aligns[focused.col] === a.value"
            @click="chooseAlign(a.value)"
          >
            <svg v-if="a.value === null" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
              <line x1="2.5" y1="4" x2="13.5" y2="4" />
              <line x1="2.5" y1="8" x2="13.5" y2="8" />
              <line x1="2.5" y1="12" x2="13.5" y2="12" />
            </svg>
            <svg v-else-if="a.value === 'left'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
              <line x1="2.5" y1="4" x2="13.5" y2="4" />
              <line x1="2.5" y1="8" x2="9.5" y2="8" />
              <line x1="2.5" y1="12" x2="11.5" y2="12" />
            </svg>
            <svg v-else-if="a.value === 'center'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
              <line x1="2.5" y1="4" x2="13.5" y2="4" />
              <line x1="4.5" y1="8" x2="11.5" y2="8" />
              <line x1="3.5" y1="12" x2="12.5" y2="12" />
            </svg>
            <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
              <line x1="2.5" y1="4" x2="13.5" y2="4" />
              <line x1="6.5" y1="8" x2="13.5" y2="8" />
              <line x1="4.5" y1="12" x2="13.5" y2="12" />
            </svg>
          </button>
        </div>

        <span class="tbl__sep" aria-hidden="true" />

        <div class="tbl__group" role="group" :aria-label="t('tablePro.dataTools')">
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tablePro.sortAsc')"
            :aria-label="t('tablePro.sortAsc')"
            @click="sortCol('asc')"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4.5 13V3M2.25 5.25L4.5 3l2.25 2.25" />
              <path d="M9 4.5h4.5M9 8h3.5M9 11.5h2" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tablePro.sortDesc')"
            :aria-label="t('tablePro.sortDesc')"
            @click="sortCol('desc')"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4.5 3v10M2.25 10.75L4.5 13l2.25-2.25" />
              <path d="M9 4.5h2M9 8h3.5M9 11.5h4.5" />
            </svg>
          </button>
          <button
            type="button"
            class="tbl__iconbtn"
            :title="t('tablePro.transpose')"
            :aria-label="t('tablePro.transpose')"
            @click="doTranspose"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 5.5h9.5M10 3l2.5 2.5L10 8" />
              <path d="M13 10.5H3.5M6 8l-2.5 2.5L6 13" />
            </svg>
          </button>
        </div>

        <span class="tbl__sep" aria-hidden="true" />

        <div class="tbl__group">
          <button
            type="button"
            class="tbl__toolbtn"
            :class="{ 'tbl__on': importOpen }"
            :title="t('tablePro.importCsv')"
            @click="toggleImport"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8 2.5v7M5.5 7L8 9.5 10.5 7" />
              <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
            </svg>
            <span>{{ t('tablePro.importCsv') }}</span>
          </button>
          <button
            type="button"
            class="tbl__toolbtn"
            :class="{ 'tbl__copied': csvCopied }"
            :title="t('tablePro.copyCsv')"
            @click="copyCsv"
          >
            <svg v-if="csvCopied" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="3.2 8.5 6.4 11.7 12.8 4.8" />
            </svg>
            <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="5.5" y="5.5" width="8" height="8" rx="1.4" />
              <path d="M3.5 10.5H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5" />
            </svg>
            <span>{{ csvCopied ? t('tablePro.csvCopied') : t('tablePro.copyCsv') }}</span>
          </button>
        </div>
      </div>

      <div v-if="importOpen" class="tbl__import">
        <textarea
          ref="importBoxEl"
          v-model="importText"
          class="tbl__import-box"
          rows="4"
          spellcheck="false"
          :placeholder="t('tablePro.importCsvPlaceholder')"
          @input="importError = ''"
        ></textarea>
        <div class="tbl__import-bar">
          <span v-if="importError" class="tbl__import-error">{{ importError }}</span>
          <span v-else class="tbl__import-spacer"></span>
          <button type="button" class="tbl__btn tbl__btn--sm" @click="cancelImport">
            {{ t('tableEditor.cancel') }}
          </button>
          <button type="button" class="tbl__btn tbl__btn--primary tbl__btn--sm" @click="applyImport">
            {{ t('tablePro.importApply') }}
          </button>
        </div>
      </div>

      <div class="tbl__gridwrap" ref="gridEl">
        <table class="tbl__grid">
          <thead>
            <tr>
              <th
                v-for="(cell, c) in model.header"
                :key="`h${c}`"
                :class="{
                  'tbl__focus': focused.row === -1 && focused.col === c,
                  'tbl__active-col': focused.col === c,
                }"
              >
                <div
                  v-cell-text="cell"
                  class="tbl__cell"
                  contenteditable="plaintext-only"
                  :data-cell="`-1:${c}`"
                  :style="{ textAlign: model.aligns[c] ?? 'left' }"
                  @focus="focusCell(-1, c)"
                  @input="(e) => onCellInput(-1, c, e)"
                ></div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, r) in model.rows" :key="`r${r}`">
              <td
                v-for="(cell, c) in row"
                :key="`c${r}-${c}`"
                :class="{
                  'tbl__focus': focused.row === r && focused.col === c,
                  'tbl__active-col-cell': focused.col === c,
                }"
              >
                <div
                  v-cell-text="cell"
                  class="tbl__cell"
                  contenteditable="plaintext-only"
                  :data-cell="`${r}:${c}`"
                  :style="{ textAlign: model.aligns[c] ?? 'left' }"
                  @focus="focusCell(r, c)"
                  @input="(e) => onCellInput(r, c, e)"
                ></div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <details class="tbl__preview">
        <summary>{{ t('tableEditor.preview') }}</summary>
        <pre>{{ preview }}</pre>
      </details>

      <footer class="tbl__foot">
        <span class="tbl__hint">{{ t('tableEditor.hint') }}</span>
        <button type="button" class="tbl__btn" @click="emit('close')">{{ t('tableEditor.cancel') }}</button>
        <button type="button" class="tbl__btn tbl__btn--primary" @click="apply">{{ t('tableEditor.apply') }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.tbl__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(8, 12, 22, 0.42);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2100;
  animation: tbl-fade-in 150ms var(--ease, ease-out);
}
@keyframes tbl-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@keyframes tbl-pop-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.99);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.tbl {
  display: flex;
  flex-direction: column;
  width: min(900px, 94vw);
  max-height: 86vh;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.2);
  overflow: hidden;
  animation: tbl-pop-in 170ms var(--ease, ease-out);
}
.tbl__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elev);
}
.tbl__title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--text);
}
.tbl__size {
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  margin-right: auto;
}
.tbl__x {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background var(--dur-fast, 120ms), color var(--dur-fast, 120ms);
}
.tbl__x:hover {
  background: var(--bg-hover, color-mix(in srgb, var(--text) 8%, transparent));
  color: var(--text);
}
.tbl__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-height: 32px;
  gap: 4px 2px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elev);
}
.tbl__group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.tbl__sep {
  width: 1px;
  height: 14px;
  background: var(--border);
  margin: 0 5px;
  flex-shrink: 0;
}
.tbl__grouplabel {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-faint, var(--text-muted));
  margin: 0 3px 0 1px;
  white-space: nowrap;
  user-select: none;
}
.tbl__group button {
  height: 24px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  border-radius: 5px;
  font-size: 11.5px;
  font-family: inherit;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
  transition:
    background var(--dur-fast, 120ms),
    border-color var(--dur-fast, 120ms),
    color var(--dur-fast, 120ms);
}
.tbl__iconbtn {
  width: 24px;
  padding: 0;
}
.tbl__toolbtn {
  padding: 0 7px;
  font-weight: 500;
}
.tbl__group button:hover {
  background: var(--bg-hover, color-mix(in srgb, var(--text) 7%, transparent));
  color: var(--text);
}
.tbl__group button.tbl__on {
  background: var(--bg);
  border-color: var(--border);
  color: var(--accent, #0366d6);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
}
.tbl__group button.tbl__copied {
  background: color-mix(in srgb, var(--success, #38a169) 12%, var(--bg));
  border-color: color-mix(in srgb, var(--success, #38a169) 34%, transparent);
  color: var(--success, #38a169);
}
.tbl__danger:hover {
  color: var(--danger, #d64545) !important;
  background: color-mix(in srgb, var(--danger, #d64545) 10%, transparent) !important;
}
.tbl__import {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elev);
}
.tbl__import-box {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
  outline: none;
  transition: border-color var(--dur-fast, 120ms), box-shadow var(--dur-fast, 120ms);
}
.tbl__import-box:focus {
  border-color: var(--accent, #0366d6);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #0366d6) 18%, transparent);
}
.tbl__import-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tbl__import-error {
  flex: 1;
  font-size: 12px;
  font-weight: 500;
  color: var(--danger, #d64545);
}
.tbl__import-spacer {
  flex: 1;
}
.tbl__gridwrap {
  flex: 1;
  overflow: auto;
  -webkit-overflow-scrolling: touch;
  padding: 12px 14px;
}
.tbl__grid {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  font-size: 13px;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
  background: var(--bg);
}
.tbl__grid th,
.tbl__grid td {
  border-right: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
  padding: 0;
  vertical-align: top;
}
.tbl__grid th:last-child,
.tbl__grid td:last-child {
  border-right: 0;
}
.tbl__grid tbody tr:last-child td {
  border-bottom: 0;
}
.tbl__grid th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--bg-elev);
  color: var(--text);
  font-weight: 600;
}
.tbl__grid th.tbl__active-col {
  background: color-mix(in srgb, var(--text) 4%, var(--bg-elev));
}
.tbl__grid tbody tr:nth-child(even) td {
  background: color-mix(in srgb, var(--bg-elev) 36%, var(--bg));
}
.tbl__grid td.tbl__active-col-cell {
  background: color-mix(in srgb, var(--text) 2%, var(--bg));
}
.tbl__grid th:hover,
.tbl__grid td:hover {
  background: color-mix(in srgb, var(--text) 4%, var(--bg));
}
.tbl__grid th:hover {
  background: color-mix(in srgb, var(--text) 5%, var(--bg-elev));
}
.tbl__focus {
  position: relative;
  box-shadow: inset 0 0 0 1.5px var(--accent, #0366d6);
  background: color-mix(in srgb, var(--accent, #0366d6) 4%, var(--bg)) !important;
}
.tbl__cell {
  min-width: 92px;
  min-height: 1.7em;
  padding: 7px 10px;
  outline: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tbl__preview {
  border-top: 1px solid var(--border);
  padding: 6px 14px;
  font-size: 11px;
  color: var(--text-muted);
  background: var(--bg-elev);
}
.tbl__preview summary {
  cursor: pointer;
  user-select: none;
  font-weight: 500;
}
.tbl__preview pre {
  margin: 6px 0 2px;
  padding: 8px 10px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
}
.tbl__foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
  background: var(--bg-elev);
}
.tbl__hint {
  flex: 1;
  font-size: 11px;
  color: var(--text-faint, var(--text-muted));
}
.tbl__btn {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background var(--dur-fast, 120ms),
    border-color var(--dur-fast, 120ms);
}
.tbl__btn:hover {
  background: var(--bg-hover, color-mix(in srgb, var(--text) 6%, var(--bg)));
}
.tbl__btn--sm {
  height: 26px;
  padding: 0 10px;
  font-size: 11.5px;
}
.tbl__btn--primary {
  background: var(--accent, #0366d6);
  border-color: transparent;
  color: var(--accent-fg, #ffffff);
  font-weight: 600;
}
.tbl__btn--primary:hover {
  filter: brightness(1.06);
}

/* Mobile responsive adaptation (<640px) */
@media (max-width: 640px) {
  .tbl {
    width: calc(100vw - 16px);
    max-height: 92vh;
    border-radius: 12px;
  }
  .tbl__head {
    padding: 9px 12px;
  }
  .tbl__toolbar {
    padding: 5px 10px;
    gap: 2px;
    flex-wrap: nowrap;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
  .tbl__group {
    flex-shrink: 0;
    flex-wrap: nowrap;
  }
  .tbl__iconbtn {
    width: 30px;
    height: 30px;
  }
  .tbl__toolbtn {
    height: 30px;
    padding: 0 8px;
  }
  .tbl__gridwrap {
    padding: 8px 10px;
  }
  .tbl__cell {
    min-width: 84px;
    padding: 7px 8px;
  }
  .tbl__foot {
    padding: 9px 12px;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .tbl__hint {
    display: none;
  }
  .tbl__btn {
    height: 34px;
    padding: 0 14px;
  }
}
</style>

<style>
/* Unscoped dark-theme & narrow-viewport overrides (strictly outside <style scoped>) */
:root[data-theme="dark"] .tbl__group button.tbl__on {
  background: color-mix(in srgb, var(--text) 10%, var(--bg-elev));
}
:root.narrow-viewport .tbl {
  width: calc(100vw - 16px);
  max-height: 92vh;
  border-radius: 12px;
}
:root.narrow-viewport .tbl__head {
  padding: 9px 12px;
}
:root.narrow-viewport .tbl__toolbar {
  padding: 5px 10px;
  gap: 2px;
  flex-wrap: nowrap;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
:root.narrow-viewport .tbl__group {
  flex-shrink: 0;
  flex-wrap: nowrap;
}
:root.narrow-viewport .tbl__iconbtn {
  width: 30px;
  height: 30px;
}
:root.narrow-viewport .tbl__toolbtn {
  height: 30px;
  padding: 0 8px;
}
:root.narrow-viewport .tbl__gridwrap {
  padding: 8px 10px;
}
:root.narrow-viewport .tbl__hint {
  display: none;
}
:root.narrow-viewport .tbl__btn {
  height: 34px;
  padding: 0 14px;
}
</style>
