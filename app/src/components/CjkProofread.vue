<script setup lang="ts">
/**
 * v2.5 F6 — CJK Proofread panel (Wave 4 Aurora Glass + Severity Summary Upgrade).
 */

import { computed, nextTick, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { cjkProofread } from '../lib/commands';
import type { CjkProofreadIssue } from '../lib/chinese';
import { useTabsStore } from '../stores/tabs';
import { useToastsStore } from '../stores/toasts';
import { useTilesStore } from '../stores/tiles';
import { useI18n } from '../i18n';

type Issue = CjkProofreadIssue;

interface ProofreadItem {
  issue: Issue;
  idx: number;
  key: string;
  charFrom: number;
  charTo: number;
  before: string;
  hit: string;
  after: string;
}

const INITIAL_RENDER_LIMIT = 60;
const LOAD_MORE_STEP = 80;
const RESCAN_DEBOUNCE_MS = 450;

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const tabs = useTabsStore();
const toasts = useToastsStore();
const tiles = useTilesStore();
const { t, lang } = useI18n();

const items = shallowRef<ProofreadItem[]>([]);
const loading = ref(false);
const selectedIdx = ref(-1);
const activeFilter = ref<'all' | 'high' | 'medium' | 'low'>('all');
const activeCategory = ref<string | null>(null);
const ignoredKeys = ref<Set<string>>(new Set());
const renderLimit = ref(INITIAL_RENDER_LIMIT);
const dialogRef = ref<HTMLElement | null>(null);
const bodyRef = ref<HTMLElement | null>(null);

let scanSeq = 0;
let rescanTimer: ReturnType<typeof setTimeout> | null = null;

// User-experience enhancements: Viewport-clamped Drag, Peek, Minimize
const isMinimized = ref(false);
const isPeeking = ref(false);
const isDraggingState = ref(false);
const offsetX = ref(0);
const offsetY = ref(0);
let isDragging = false;
let startPointerX = 0;
let startPointerY = 0;
let initialOffsetX = 0;
let initialOffsetY = 0;

function isNarrowScreen(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.innerWidth <= 640 ||
    document.documentElement.classList.contains('narrow-viewport')
  );
}

function clampOffsets(nextX: number, nextY: number): { x: number; y: number } {
  if (typeof window === 'undefined' || isNarrowScreen()) {
    return { x: 0, y: 0 };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const el = dialogRef.value;
  const width = el?.offsetWidth || Math.min(780, vw * 0.94);
  const baseTop = vh * 0.07;

  // Keep at least 140px horizontally accessible and keep header strictly inside viewport
  const maxX = Math.max(0, (vw - width) / 2 + width - 140);
  const clampedX = Math.max(-maxX, Math.min(maxX, nextX));
  const minY = -(baseTop - 8);
  const maxY = Math.max(0, vh - baseTop - 72);
  const clampedY = Math.max(minY, Math.min(maxY, nextY));
  return { x: clampedX, y: clampedY };
}

function clampCurrentOffset() {
  const clamped = clampOffsets(offsetX.value, offsetY.value);
  offsetX.value = clamped.x;
  offsetY.value = clamped.y;
}

function onHeaderPointerDown(e: PointerEvent) {
  if (isNarrowScreen()) return;
  if ((e.target as HTMLElement).closest('button, input, a, .proof__tab')) return;
  isDragging = true;
  isDraggingState.value = true;
  startPointerX = e.clientX;
  startPointerY = e.clientY;
  initialOffsetX = offsetX.value;
  initialOffsetY = offsetY.value;
  (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
  window.addEventListener('pointermove', onHeaderPointerMove);
  window.addEventListener('pointerup', onHeaderPointerUp);
}

function onHeaderPointerMove(e: PointerEvent) {
  if (!isDragging) return;
  const nextX = initialOffsetX + (e.clientX - startPointerX);
  const nextY = initialOffsetY + (e.clientY - startPointerY);
  const clamped = clampOffsets(nextX, nextY);
  offsetX.value = clamped.x;
  offsetY.value = clamped.y;
}

function onHeaderPointerUp(e: PointerEvent) {
  if (!isDragging) return;
  isDragging = false;
  isDraggingState.value = false;
  try {
    (e.currentTarget as HTMLElement)?.releasePointerCapture?.(e.pointerId);
  } catch {}
  window.removeEventListener('pointermove', onHeaderPointerMove);
  window.removeEventListener('pointerup', onHeaderPointerUp);
}

function resetPosition() {
  offsetX.value = 0;
  offsetY.value = 0;
}

const issueKey = (i: Issue) => `${i.line}:${i.col_start}:${i.col_end}:${i.original}`;

/**
 * Single-pass O(N + M) precomputation of UTF-16 char ranges and context slices
 * for all issues, avoiding any per-card TextEncoder calls in the template.
 */
function buildProofreadItems(text: string, list: Issue[]): ProofreadItem[] {
  if (list.length === 0) return [];
  const len = text.length;
  const out = new Array<ProofreadItem>(list.length);

  // Advance a (charIdx, byteOff) cursor monotonically to reach targetByte.
  let charPos = 0;
  let bytePos = 0;

  const advanceToByte = (targetByte: number): number => {
    while (charPos < len && bytePos < targetByte) {
      const c = text.charCodeAt(charPos);
      if (c < 0x80) {
        bytePos += 1;
        charPos += 1;
      } else if (c < 0x800) {
        bytePos += 2;
        charPos += 1;
      } else if (c >= 0xd800 && c <= 0xdbff && charPos + 1 < len) {
        const low = text.charCodeAt(charPos + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          bytePos += 4;
          charPos += 2;
          continue;
        }
        bytePos += 3;
        charPos += 1;
      } else {
        bytePos += 3;
        charPos += 1;
      }
    }
    return charPos;
  };

  const scanForwardBytes = (fromChar: number, fromByte: number, targetByte: number): number => {
    let ci = fromChar;
    let bi = fromByte;
    while (ci < len && bi < targetByte) {
      const c = text.charCodeAt(ci);
      if (c < 0x80) {
        bi += 1;
        ci += 1;
      } else if (c < 0x800) {
        bi += 2;
        ci += 1;
      } else if (c >= 0xd800 && c <= 0xdbff && ci + 1 < len) {
        const low = text.charCodeAt(ci + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          bi += 4;
          ci += 2;
          continue;
        }
        bi += 3;
        ci += 1;
      } else {
        bi += 3;
        ci += 1;
      }
    }
    return ci;
  };

  for (let idx = 0; idx < list.length; idx++) {
    const issue = list[idx];
    const startByte = Math.max(0, issue.col_start);
    const endByte = Math.max(startByte, issue.col_end);

    if (startByte < bytePos) {
      // Defensive reset if backend ever returns unsorted issues.
      charPos = 0;
      bytePos = 0;
    }

    const charFrom = advanceToByte(startByte);
    const charTo = scanForwardBytes(charFrom, bytePos, endByte);

    const rawBefore = text.slice(Math.max(0, charFrom - 18), charFrom);
    const hit = text.slice(charFrom, charTo);
    const rawAfter = text.slice(charTo, Math.min(len, charTo + 18));

    out[idx] = {
      issue,
      idx,
      key: issueKey(issue),
      charFrom,
      charTo,
      before: rawBefore.replace(/[\r\n]+/g, ' ').slice(-16),
      hit,
      after: rawAfter.replace(/[\r\n]+/g, ' ').slice(0, 16),
    };
  }

  return out;
}

function clearRescanTimer() {
  if (rescanTimer !== null) {
    clearTimeout(rescanTimer);
    rescanTimer = null;
  }
}

function scheduleRescan() {
  clearRescanTimer();
  rescanTimer = setTimeout(() => {
    rescanTimer = null;
    if (props.open) void rescan();
  }, RESCAN_DEBOUNCE_MS);
}

watch(
  () => props.open,
  async (v) => {
    clearRescanTimer();
    if (v) {
      await nextTick();
      activeFilter.value = 'all';
      activeCategory.value = null;
      ignoredKeys.value = new Set();
      renderLimit.value = INITIAL_RENDER_LIMIT;
      isMinimized.value = false;
      isPeeking.value = false;
      fixedCount.value = 0;
      customSuggestions.value = {};
      editingKey.value = null;
      resetPosition();
      await rescan();
    } else {
      // Invalidate any in-flight scan when panel closes.
      scanSeq++;
      loading.value = false;
    }
  },
);

watch(
  () => tabs.activeTab?.content,
  () => {
    if (props.open) scheduleRescan();
  },
);

watch(
  () => tabs.activeTab?.id,
  () => {
    if (props.open) {
      clearRescanTimer();
      ignoredKeys.value = new Set();
      void rescan();
    }
  },
);

watch([activeFilter, activeCategory], () => {
  renderLimit.value = INITIAL_RENDER_LIMIT;
  bodyRef.value?.scrollTo({ top: 0 });
});

async function rescan() {
  clearRescanTimer();
  const seq = ++scanSeq;
  const tab = tabs.activeTab;
  if (!tab) {
    items.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const text = (tab.content ?? '').replace(/\r\n/g, '\n');
    const result = await cjkProofread<Issue[]>(text);
    if (seq !== scanSeq) return;
    items.value = buildProofreadItems(text, result);
    renderLimit.value = INITIAL_RENDER_LIMIT;
    selectedIdx.value = -1;
  } catch (e) {
    if (seq !== scanSeq) return;
    console.error('cjk_proofread invoke failed', e);
    toasts.warning(t('proofread.failed', { error: String(e) }));
    items.value = [];
  } finally {
    if (seq === scanSeq) {
      loading.value = false;
    }
  }
}

const visibleItems = computed(() => {
  const ignored = ignoredKeys.value;
  const cat = activeCategory.value;
  const all = items.value;
  if (ignored.size === 0 && !cat) return all;
  return all.filter((item) => {
    if (ignored.has(item.key)) return false;
    if (cat && item.issue.category !== cat) return false;
    return true;
  });
});

const counts = computed(() => {
  let high = 0;
  let medium = 0;
  let low = 0;
  for (const item of visibleItems.value) {
    const sev = item.issue.severity;
    if (sev === 'high') high++;
    else if (sev === 'medium') medium++;
    else low++;
  }
  return { high, medium, low };
});

const severityPercents = computed(() => {
  const total = visibleItems.value.length;
  if (total === 0) return { high: 0, medium: 0, low: 0 };
  return {
    high: (counts.value.high / total) * 100,
    medium: (counts.value.medium / total) * 100,
    low: (counts.value.low / total) * 100,
  };
});

function toggleSeverityFilter(level: 'high' | 'medium' | 'low') {
  if (counts.value[level] === 0) return;
  activeFilter.value = activeFilter.value === level ? 'all' : level;
}

const grouped = computed(() => {
  const high: ProofreadItem[] = [];
  const medium: ProofreadItem[] = [];
  const low: ProofreadItem[] = [];
  for (const item of visibleItems.value) {
    const sev = item.issue.severity;
    if (sev === 'high') high.push(item);
    else if (sev === 'medium') medium.push(item);
    else low.push(item);
  }
  return { high, medium, low };
});

const activeBuckets = computed(() => {
  const order = ['high', 'medium', 'low'] as const;
  if (activeFilter.value === 'all') {
    return order.filter((b) => grouped.value[b].length > 0);
  }
  return [activeFilter.value].filter((b) => grouped.value[b].length > 0);
});

const renderedBuckets = computed(() => {
  let budget = renderLimit.value;
  const result: Array<{
    bucket: 'high' | 'medium' | 'low';
    totalCount: number;
    items: ProofreadItem[];
  }> = [];
  let totalFiltered = 0;
  let renderedCount = 0;

  for (const bucket of activeBuckets.value) {
    const bucketList = grouped.value[bucket];
    totalFiltered += bucketList.length;
    if (budget <= 0) continue;
    const slice = bucketList.length <= budget ? bucketList : bucketList.slice(0, budget);
    budget -= slice.length;
    renderedCount += slice.length;
    result.push({
      bucket,
      totalCount: bucketList.length,
      items: slice,
    });
  }

  return {
    sections: result,
    remainingHidden: Math.max(0, totalFiltered - renderedCount),
  };
});

function loadMore() {
  renderLimit.value += LOAD_MORE_STEP;
}

function onBodyScroll(e: Event) {
  if (renderedBuckets.value.remainingHidden <= 0) return;
  const el = e.target as HTMLElement | null;
  if (!el) return;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 160) {
    loadMore();
  }
}

function ignoreOne(item: ProofreadItem) {
  const next = new Set(ignoredKeys.value);
  next.add(item.key);
  ignoredKeys.value = next;
  toasts.info(t('proofread.ignoredOne'));
}

function restoreIgnored() {
  ignoredKeys.value = new Set();
  toasts.info(t('proofread.restoredAll'));
}

function categoryLabel(cat: Issue['category']): string {
  switch (cat) {
    case 'punct_halfwidth':
      return t('proofread.categoryPunct');
    case 'de_misuse':
      return t('proofread.categoryDe');
    case 'latin_quotes':
      return t('proofread.categoryQuotes');
    case 'repeat':
      return t('proofread.categoryRepeat');
    case 'cjk_latin_space':
      return t('proofread.categorySpace');
    case 'digit_unit_space':
      return t('proofread.categoryUnit');
  }
}

function bucketTitle(bucket: 'high' | 'medium' | 'low'): string {
  switch (bucket) {
    case 'high':
      return t('proofread.severityHigh');
    case 'medium':
      return t('proofread.severityMedium');
    case 'low':
      return t('proofread.severityLow');
  }
}

function resolveItemCharRange(item: ProofreadItem, content: string): { from: number; to: number } {
  if (!content) return { from: 0, to: 0 };
  const { issue, charFrom, charTo } = item;

  // Fast O(1) path: precomputed UTF-16 offsets still match current content.
  if (
    charFrom >= 0 &&
    charTo <= content.length &&
    content.slice(charFrom, charTo) === issue.original
  ) {
    return { from: charFrom, to: charTo };
  }

  // Fallback: locate on the expected line if user edited above this point.
  const lines = content.split('\n');
  const lineIdx = Math.max(0, Math.min(issue.line - 1, lines.length - 1));
  let lineStart = 0;
  for (let i = 0; i < lineIdx; i++) {
    lineStart += lines[i].length + 1;
  }
  const currentLine = lines[lineIdx] || '';
  if (issue.original) {
    const occs: number[] = [];
    let pos = 0;
    while ((pos = currentLine.indexOf(issue.original, pos)) >= 0) {
      occs.push(pos);
      pos += issue.original.length;
    }
    if (occs.length === 1) {
      const from = lineStart + occs[0];
      return { from, to: from + issue.original.length };
    } else if (occs.length > 1) {
      const approxInLine = Math.max(0, charFrom - lineStart);
      let best = occs[0];
      let minDiff = Math.abs(best - approxInLine);
      for (const occ of occs) {
        const diff = Math.abs(occ - approxInLine);
        if (diff < minDiff) {
          minDiff = diff;
          best = occ;
        }
      }
      const from = lineStart + best;
      return { from, to: from + issue.original.length };
    }

    const winStart = Math.max(0, lineStart - 300);
    const winEnd = Math.min(content.length, lineStart + currentLine.length + 300);
    const inWin = content.slice(winStart, winEnd).indexOf(issue.original);
    if (inWin >= 0) {
      const from = winStart + inWin;
      return { from, to: from + issue.original.length };
    }

    const globalIdx = content.indexOf(issue.original);
    if (globalIdx >= 0) {
      return { from: globalIdx, to: globalIdx + issue.original.length };
    }
  }

  return { from: lineStart, to: lineStart };
}

function jumpTo(item: ProofreadItem) {
  selectedIdx.value = item.idx;
  const rawContent = tabs.activeTab?.content ?? '';
  const content = rawContent.replace(/\r\n/g, '\n');
  const { from, to } = resolveItemCharRange(item, content);

  window.dispatchEvent(
    new CustomEvent('solomd:outline-goto', {
      detail: {
        line: item.issue.line,
        from,
        to,
        original: item.issue.original,
        paneId: tiles.focusedPaneId || undefined,
        isProofread: true,
      },
    }),
  );
}

const customSuggestions = ref<Record<string, string>>({});
const editingKey = ref<string | null>(null);
const customInput = ref('');
const fixedCount = ref(0);

function startEditSuggestion(item: ProofreadItem) {
  editingKey.value = item.key;
  customInput.value = customSuggestions.value[item.key] ?? item.issue.suggestion;
}

function saveCustomSuggestion(item: ProofreadItem) {
  if (customInput.value.trim()) {
    customSuggestions.value[item.key] = customInput.value.trim();
  }
  editingKey.value = null;
}

function cancelCustom() {
  editingKey.value = null;
}

function jumpAndMinimize(item: ProofreadItem) {
  isMinimized.value = true;
  nextTick(() => {
    jumpTo(item);
  });
  toasts.info(t('proofread.scrolledToBody'));
}

function nextIssue() {
  const list = visibleItems.value;
  if (list.length === 0) return;
  const curIdx = list.findIndex((item) => item.idx === selectedIdx.value);
  const nextIdx = curIdx < list.length - 1 ? curIdx + 1 : 0;
  jumpTo(list[nextIdx]);
}

function prevIssue() {
  const list = visibleItems.value;
  if (list.length === 0) return;
  const curIdx = list.findIndex((item) => item.idx === selectedIdx.value);
  const prevIdx = curIdx > 0 ? curIdx - 1 : list.length - 1;
  jumpTo(list[prevIdx]);
}

function applyCurrent() {
  const list = visibleItems.value;
  if (list.length === 0) return;
  const target = list.find((item) => item.idx === selectedIdx.value) || list[0];
  if (target) {
    applyOne(target);
  }
}

function ignoreCategory(cat: Issue['category']) {
  const next = new Set(ignoredKeys.value);
  let count = 0;
  for (const item of items.value) {
    if (item.issue.category === cat) {
      next.add(item.key);
      count++;
    }
  }
  ignoredKeys.value = next;
  toasts.info(t('proofread.ignoredCategory', { count, category: categoryLabel(cat) }));
}

function applyOne(item: ProofreadItem) {
  const tab = tabs.activeTab;
  if (!tab) return;
  const rawText = tab.content ?? '';
  const text = rawText.replace(/\r\n/g, '\n');
  const replacement = customSuggestions.value[item.key] ?? item.issue.suggestion;

  const { from, to } = resolveItemCharRange(item, text);
  if (from >= 0 && to >= from && text.slice(from, to) === item.issue.original) {
    const next = text.slice(0, from) + replacement + text.slice(to);
    tabs.setContent(tab.id, next);
    fixedCount.value++;
    toasts.success(t('proofread.appliedToast', { n: 1 }));
    return;
  }

  toasts.warning(t('proofread.textChanged'));
}

function applyAll(severity: 'high' | 'medium' | 'low' | 'all') {
  const tab = tabs.activeTab;
  if (!tab) return;
  const target =
    severity === 'all'
      ? visibleItems.value
      : visibleItems.value.filter((item) => item.issue.severity === severity);
  if (target.length === 0) {
    toasts.info(t('proofread.nothingToApply'));
    return;
  }

  const text = (tab.content ?? '').replace(/\r\n/g, '\n');
  // Single-pass O(N + M) string assembly using precomputed non-overlapping UTF-16 ranges.
  const sorted = target.slice().sort((a, b) => a.charFrom - b.charFrom);
  const chunks: string[] = [];
  let cursor = 0;
  let applied = 0;

  for (const item of sorted) {
    const { charFrom, charTo, issue } = item;
    if (charFrom < cursor || charTo > text.length) continue;
    if (text.slice(charFrom, charTo) !== issue.original) continue;
    const replacement = customSuggestions.value[item.key] ?? issue.suggestion;
    if (charFrom > cursor) {
      chunks.push(text.slice(cursor, charFrom));
    }
    chunks.push(replacement);
    cursor = charTo;
    applied++;
  }

  if (applied === 0) {
    toasts.warning(t('proofread.textChanged'));
    return;
  }
  if (cursor < text.length) {
    chunks.push(text.slice(cursor));
  }
  const next = chunks.join('');
  if (next === tab.content) return;
  tabs.setContent(tab.id, next);
  fixedCount.value += applied;
  toasts.success(t('proofread.appliedToast', { n: applied }));
}

function onKey(e: KeyboardEvent) {
  if (!props.open) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
    return;
  }

  const targetEl = e.target as HTMLElement | null;
  const isEditable =
    !!targetEl &&
    (targetEl.isContentEditable ||
      targetEl.tagName === 'INPUT' ||
      targetEl.tagName === 'TEXTAREA' ||
      !!targetEl.closest?.('.cm-content') ||
      !!targetEl.closest?.('.cm-editor'));
  if (isEditable) {
    if (e.altKey && (e.key === 'ArrowDown' || e.key === 'j')) {
      e.preventDefault();
      nextIssue();
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'k')) {
      e.preventDefault();
      prevIssue();
    } else if (e.altKey && e.key === 'Enter') {
      e.preventDefault();
      applyCurrent();
    }
    return;
  }

  const currentList: ProofreadItem[] = [];
  for (const bucket of activeBuckets.value) {
    currentList.push(...grouped.value[bucket]);
  }
  if (currentList.length === 0) return;

  if (e.key === 'ArrowDown' || e.key === 'j') {
    e.preventDefault();
    const curIdx = currentList.findIndex((item) => item.idx === selectedIdx.value);
    const nextIdx = curIdx < currentList.length - 1 ? curIdx + 1 : 0;
    jumpTo(currentList[nextIdx]);
  } else if (e.key === 'ArrowUp' || e.key === 'k') {
    e.preventDefault();
    const curIdx = currentList.findIndex((item) => item.idx === selectedIdx.value);
    const prevIdx = curIdx > 0 ? curIdx - 1 : currentList.length - 1;
    jumpTo(currentList[prevIdx]);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const target = currentList.find((item) => item.idx === selectedIdx.value) || currentList[0];
    if (target) {
      applyOne(target);
    }
  } else if (e.key === 'Delete' || e.key === 'x') {
    const target = currentList.find((item) => item.idx === selectedIdx.value);
    if (target) {
      e.preventDefault();
      ignoreOne(target);
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', clampCurrentOffset);
});

onBeforeUnmount(() => {
  clearRescanTimer();
  scanSeq++;
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', clampCurrentOffset);
  window.removeEventListener('pointermove', onHeaderPointerMove);
  window.removeEventListener('pointerup', onHeaderPointerUp);
});

void lang;
</script>

<template>
  <Teleport to="body">
    <!-- Floating Minimized Aurora Pill Mode -->
    <div
      v-if="open && isMinimized"
      class="proof__pill"
      :class="{ 'has-issues': visibleItems.length > 0 }"
      :title="t('proofread.heading')"
    >
      <div
        class="proof__pill-main"
        :title="t('proofread.expandHint')"
        @click="isMinimized = false"
      >
        <div class="proof__pill-icon">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
        </div>
        <span class="proof__pill-label">{{ t('proofread.heading') }}</span>
        <span v-if="loading" class="proof__pill-clean">{{ t('proofread.scanningShort') }}</span>
        <span v-else-if="visibleItems.length" class="proof__pill-badge">{{ visibleItems.length }}</span>
        <span v-else class="proof__pill-clean">{{ t('proofread.cleanPill') }}</span>
      </div>

      <div v-if="!loading && visibleItems.length > 0" class="proof__pill-nav">
        <button
          class="proof__pill-btn"
          :title="t('proofread.prevIssueHint')"
          @click.stop="prevIssue"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <button
          class="proof__pill-btn proof__pill-btn--apply"
          :title="t('proofread.applyCurrentHint')"
          @click.stop="applyCurrent"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          <span>{{ t('proofread.apply') }}</span>
        </button>
        <button
          class="proof__pill-btn"
          :title="t('proofread.nextIssueHint')"
          @click.stop="nextIssue"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      </div>

      <div class="proof__pill-controls">
        <button
          class="proof__pill-icon-btn"
          :title="t('proofread.expandHint')"
          @click.stop="isMinimized = false"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 3 21 3 21 9" />
            <polyline points="9 21 3 21 3 15" />
            <line x1="21" y1="3" x2="14" y2="10" />
            <line x1="3" y1="21" x2="10" y2="14" />
          </svg>
        </button>
        <button
          class="proof__pill-close"
          :aria-label="t('common.close')"
          :title="t('common.close')"
          @click.stop="emit('close')"
        >
          ×
        </button>
      </div>
    </div>

    <!-- Full Centered Aurora Glass Modal Dialog -->
    <div
      v-else-if="open"
      class="proof__backdrop"
      :class="{ 'is-peeking': isPeeking }"
      @click.self="emit('close')"
    >
      <div
        ref="dialogRef"
        class="proof"
        :class="{ 'is-peeking': isPeeking, 'is-dragging': isDraggingState }"
        :style="{ transform: `translate3d(${offsetX}px, ${offsetY}px, 0)` }"
        role="dialog"
        aria-modal="true"
        :aria-label="t('proofread.heading')"
      >
        <!-- Draggable Aurora Header -->
        <header
          class="proof__head"
          :title="t('proofread.dragHint')"
          @pointerdown="onHeaderPointerDown"
          @dblclick="resetPosition"
        >
          <div class="proof__head-main">
            <div class="proof__icon-badge">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </div>
            <div class="proof__head-text">
              <div class="proof__title-row">
                <h2 class="proof__title">{{ t('proofread.heading') }}</h2>
                <span v-if="!loading && visibleItems.length" class="proof__count-badge">
                  {{ t('proofread.totalBadge', { n: visibleItems.length }) }}
                </span>
              </div>
              <p class="proof__subtitle">
                {{ t('proofread.paletteHint') }}
              </p>
            </div>
          </div>

          <div class="proof__head-actions">
            <button
              class="proof__icon-btn"
              :class="{ 'is-active': isPeeking }"
              :title="t('proofread.peekHint')"
              @mousedown="isPeeking = true"
              @mouseup="isPeeking = false"
              @mouseleave="isPeeking = false"
              @touchstart.prevent="isPeeking = true"
              @touchend.prevent="isPeeking = false"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>

            <button
              class="proof__icon-btn"
              :title="t('proofread.minimizeHint')"
              @click="isMinimized = true"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>

            <button
              class="btn btn--ghost"
              :disabled="loading"
              :title="t('proofread.rescan')"
              @click="rescan"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" :class="{ spin: loading }">
                <polyline points="23 4 23 10 17 10" />
                <polyline points="1 20 1 14 7 14" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
              <span>{{ t('proofread.rescan') }}</span>
            </button>

            <button
              class="btn btn--primary"
              :disabled="loading || visibleItems.length === 0"
              :title="t('proofread.applyAll')"
              @click="applyAll('all')"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
              <span>{{ t('proofread.applyAll') }}</span>
            </button>

            <button
              class="proof__close-btn"
              :aria-label="t('common.close')"
              @click="emit('close')"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </header>

        <!-- Severity Summary Capsules & One-Click Filter Strip -->
        <div v-if="!loading && items.length" class="proof__summary-wrap">
          <div class="proof__substrip">
            <div class="proof__filters">
              <button
                class="proof__tab proof__tab--all"
                :class="{ 'proof__tab--active': activeFilter === 'all' && !activeCategory }"
                @click="activeFilter = 'all'; activeCategory = null"
              >
                <span>{{ t('palette.catAll') }}</span>
                <span class="proof__pill-num">{{ visibleItems.length }}</span>
              </button>

              <button
                class="proof__tab proof__tab--high"
                :class="{ 'proof__tab--active': activeFilter === 'high', 'is-zero': counts.high === 0 }"
                :disabled="counts.high === 0"
                @click="toggleSeverityFilter('high')"
              >
                <span class="proof__dot proof__dot--high" />
                <span>{{ t('proofread.severityHigh') }}</span>
                <span class="proof__pill-num">{{ counts.high }}</span>
              </button>

              <button
                class="proof__tab proof__tab--medium"
                :class="{ 'proof__tab--active': activeFilter === 'medium', 'is-zero': counts.medium === 0 }"
                :disabled="counts.medium === 0"
                @click="toggleSeverityFilter('medium')"
              >
                <span class="proof__dot proof__dot--medium" />
                <span>{{ t('proofread.severityMedium') }}</span>
                <span class="proof__pill-num">{{ counts.medium }}</span>
              </button>

              <button
                class="proof__tab proof__tab--low"
                :class="{ 'proof__tab--active': activeFilter === 'low', 'is-zero': counts.low === 0 }"
                :disabled="counts.low === 0"
                @click="toggleSeverityFilter('low')"
              >
                <span class="proof__dot proof__dot--low" />
                <span>{{ t('proofread.severityLow') }}</span>
                <span class="proof__pill-num">{{ counts.low }}</span>
              </button>

              <span v-if="activeCategory" class="proof__active-cat">
                {{ t('proofread.categoryPrefix', { name: categoryLabel(activeCategory as Issue['category']) }) }}
                <button
                  class="proof__cat-clear"
                  :title="t('proofread.clearCategory')"
                  @click="activeCategory = null"
                >
                  ×
                </button>
              </span>
            </div>

            <div class="proof__substrip-right">
              <button
                v-if="ignoredKeys.size > 0"
                class="proof__restore-btn"
                :title="t('proofread.restoredAll')"
                @click="restoreIgnored"
              >
                {{ t('proofread.ignoredRestoreBtn', { n: ignoredKeys.size }) }}
              </button>
              <div class="proof__tip">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" />
                </svg>
                <span>{{ t('proofread.tipNav') }}</span>
              </div>
            </div>
          </div>

          <!-- Proportional Severity Distribution Mini-Bar -->
          <div v-if="visibleItems.length > 0" class="proof__severity-bar" aria-hidden="true">
            <span
              v-if="severityPercents.high > 0"
              class="proof__severity-seg proof__severity-seg--high"
              :style="{ width: `${severityPercents.high}%` }"
            />
            <span
              v-if="severityPercents.medium > 0"
              class="proof__severity-seg proof__severity-seg--medium"
              :style="{ width: `${severityPercents.medium}%` }"
            />
            <span
              v-if="severityPercents.low > 0"
              class="proof__severity-seg proof__severity-seg--low"
              :style="{ width: `${severityPercents.low}%` }"
            />
          </div>
        </div>

        <!-- Body / Content -->
        <div v-if="!tabs.activeTab" class="proof__empty-state">
          <p>{{ t('proofread.noActive') }}</p>
        </div>
        <div v-else-if="loading" class="proof__empty-state">
          <div class="proof__spinner" />
          <p>{{ t('proofread.scanning') }}</p>
        </div>
        <div v-else-if="visibleItems.length === 0" class="proof__empty-state">
          <div class="proof__empty-icon">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>
          <h3 class="proof__empty-title">{{ t('proofread.noIssues') }}</h3>
          <p class="proof__empty-desc">{{ t('proofread.cleanDesc') }}</p>
          <button
            v-if="ignoredKeys.size > 0"
            class="proof__restore-link"
            @click="restoreIgnored"
          >
            {{ t('proofread.ignoredRestoreLink', { n: ignoredKeys.size }) }}
          </button>
        </div>

        <div v-else ref="bodyRef" class="proof__body" @scroll.passive="onBodyScroll">
          <section
            v-for="section in renderedBuckets.sections"
            :key="section.bucket"
            class="proof__bucket"
            :class="`proof__bucket--${section.bucket}`"
          >
            <div class="proof__bucket-head">
              <div class="proof__bucket-label">
                <span class="proof__dot" :class="`proof__dot--${section.bucket}`" />
                <span>{{ bucketTitle(section.bucket) }}</span>
                <span class="proof__bucket-tag">{{ t('proofread.bucketCount', { n: section.totalCount }) }}</span>
              </div>
              <button
                v-if="section.totalCount > 1"
                class="btn btn--subtle"
                @click="applyAll(section.bucket)"
              >
                {{ t('proofread.applyGroup', { n: section.totalCount }) }}
              </button>
            </div>

            <div class="proof__list">
              <div
                v-for="item in section.items"
                :key="item.key"
                class="proof__card"
                :class="{ 'proof__card--selected': selectedIdx === item.idx }"
                :title="t('proofread.cardHint')"
                @click="jumpTo(item)"
                @dblclick="jumpAndMinimize(item)"
              >
                <div class="proof__card-top">
                  <div class="proof__card-meta">
                    <span class="proof__lineno">
                      {{ t('proofread.line', { n: item.issue.line }) }}
                    </span>
                    <span
                      class="proof__category"
                      :class="`proof__category--${item.issue.severity}`"
                      :title="t('proofread.filterByCategory', { category: categoryLabel(item.issue.category) })"
                      @click.stop="activeCategory = (activeCategory === item.issue.category ? null : item.issue.category)"
                    >
                      {{ categoryLabel(item.issue.category) }}
                    </span>
                  </div>

                  <div class="proof__card-actions">
                    <button
                      class="btn btn--goto"
                      :title="t('proofread.gotoEditHint')"
                      @click.stop="jumpAndMinimize(item)"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
                      </svg>
                      <span>{{ t('proofread.gotoEdit') }}</span>
                    </button>
                    <button
                      class="btn btn--ignore-cat"
                      :title="t('proofread.ignoreCategoryHint', { category: categoryLabel(item.issue.category) })"
                      @click.stop="ignoreCategory(item.issue.category)"
                    >
                      {{ t('proofread.ignoreCategoryBtn') }}
                    </button>
                    <button
                      class="btn btn--ignore"
                      :title="t('proofread.ignoreHint')"
                      @click.stop="ignoreOne(item)"
                    >
                      {{ t('proofread.ignoreBtn') }}
                    </button>
                    <button
                      class="btn btn--apply"
                      :title="item.issue.explanation || t('proofread.apply')"
                      @click.stop="applyOne(item)"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <span>{{ t('proofread.apply') }}</span>
                    </button>
                  </div>
                </div>

                <!-- Clean Diff Box -->
                <div class="proof__diff">
                  <div class="proof__diff-pane proof__diff-pane--from">
                    <span class="proof__diff-badge">{{ t('proofread.diffFrom') }}</span>
                    <span class="proof__diff-text">{{ item.issue.original }}</span>
                  </div>

                  <div class="proof__diff-arrow">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                      <line x1="5" y1="12" x2="19" y2="12" />
                      <polyline points="12 5 19 12 12 19" />
                    </svg>
                  </div>

                  <div class="proof__diff-pane proof__diff-pane--to">
                    <div class="proof__diff-to-head">
                      <span class="proof__diff-badge">{{ t('proofread.diffTo') }}</span>
                      <button
                        class="proof__diff-edit-btn"
                        :title="editingKey === item.key ? t('common.cancel') : t('proofread.customBtn')"
                        @click.stop="editingKey === item.key ? cancelCustom() : startEditSuggestion(item)"
                      >
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M12 20h9" />
                          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                        </svg>
                        <span>{{ editingKey === item.key ? t('common.cancel') : t('proofread.customBtn') }}</span>
                      </button>
                    </div>

                    <div v-if="editingKey === item.key" class="proof__diff-edit-box" @click.stop>
                      <input
                        v-model="customInput"
                        class="proof__diff-input"
                        autofocus
                        :placeholder="t('proofread.customPlaceholder')"
                        @keydown.enter.stop="saveCustomSuggestion(item)"
                        @keydown.esc.stop="cancelCustom"
                      />
                      <button class="btn btn--primary btn--micro" @click.stop="saveCustomSuggestion(item)">
                        {{ t('common.save') }}
                      </button>
                    </div>
                    <span v-else class="proof__diff-text">
                      {{ customSuggestions[item.key] ?? item.issue.suggestion }}
                      <span v-if="customSuggestions[item.key]" class="proof__custom-tag">{{ t('proofread.customTag') }}</span>
                    </span>
                  </div>
                </div>

                <!-- Context Sentence Preview (precomputed O(1)) -->
                <div v-if="item.hit" class="proof__context">
                  <span class="proof__context-tag">{{ t('proofread.contextTag') }}</span>
                  <div class="proof__context-line">
                    <span class="proof__context-dim">… {{ item.before }}</span>
                    <span class="proof__context-hit">{{ item.hit }}</span>
                    <span class="proof__context-dim">{{ item.after }} …</span>
                  </div>
                </div>

                <!-- Explanation Note -->
                <div v-if="item.issue.explanation" class="proof__explain">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="16" x2="12" y2="12" />
                    <line x1="12" y1="8" x2="12.01" y2="8" />
                  </svg>
                  <span>{{ item.issue.explanation }}</span>
                </div>
              </div>
            </div>
          </section>

          <div v-if="renderedBuckets.remainingHidden > 0" class="proof__load-more-wrap">
            <button class="proof__load-more" @click="loadMore">
              {{ t('proofread.loadMore', { n: renderedBuckets.remainingHidden }) }}
            </button>
          </div>
        </div>

        <!-- Sleek Shortcuts Footer -->
        <footer class="proof__foot">
          <div class="proof__foot-shortcuts">
            <span class="proof__kbd">↑</span>
            <span class="proof__kbd">↓</span>
            <span class="proof__kbd-label">{{ t('proofread.kbdSelect') }}</span>
            <span class="proof__kbd">Enter</span>
            <span class="proof__kbd-label">{{ t('proofread.kbdApply') }}</span>
            <span class="proof__kbd">Del</span>
            <span class="proof__kbd-label">{{ t('proofread.ignoreBtn') }}</span>
            <span class="proof__kbd">Esc</span>
            <span class="proof__kbd-label">{{ t('menubar.exit') }}</span>
            <span class="proof__foot-hint">· {{ t('proofread.footHint') }}</span>
          </div>
          <div class="proof__foot-stats">
            <span v-if="fixedCount > 0" class="proof__fixed-badge">
              {{ t('proofread.fixedCount', { n: fixedCount }) }}
            </span>
            <span v-if="loading" class="proof__scanning-badge">
              {{ t('proofread.scanningShort') }}
            </span>
            <span v-else-if="visibleItems.length">
              {{ t('proofread.remainingCount', { n: visibleItems.length }) }}
            </span>
            <span v-else-if="tabs.activeTab" class="proof__clean-badge">{{ t('proofread.allDone') }}</span>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* Backdrop (kept blur-free so document text behind stays crisp) */
.proof__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.14);
  backdrop-filter: none;
  z-index: var(--z-modal);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 7vh;
  animation: proofFadeIn 0.18s ease-out;
  transition: background 0.15s ease, opacity 0.15s ease;
}

.proof__backdrop.is-peeking {
  background: transparent !important;
  pointer-events: none !important;
}

@keyframes proofFadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

/* Aurora Glass Modal Dialog */
.proof {
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  color: var(--text);
  width: min(790px, 94vw);
  max-height: 84vh;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 22%, var(--border));
  border-radius: 16px;
  box-shadow:
    var(--glass-shadow-pop, 0 20px 50px rgba(0, 0, 0, 0.22)),
    var(--glass-highlight, inset 0 1px 0 rgba(255, 255, 255, 0.45));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: proofScaleIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  transition: opacity 0.15s ease, box-shadow 0.15s ease;
}

.proof.is-dragging {
  box-shadow: 0 28px 64px rgba(0, 0, 0, 0.28);
  user-select: none;
}

.proof.is-peeking {
  opacity: 0.08 !important;
  pointer-events: none !important;
}

@keyframes proofScaleIn {
  from { opacity: 0; transform: scale(0.97) translateY(-6px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}

/* Floating Minimized Aurora Pill */
.proof__pill {
  position: fixed;
  bottom: 34px;
  right: 28px;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(20px) saturate(170%);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  color: var(--text);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 26%, var(--border));
  border-radius: 999px;
  box-shadow: var(--glass-shadow-dock, 0 10px 28px rgba(0, 0, 0, 0.18));
  cursor: pointer;
  user-select: none;
  animation: proofPillPop 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
}

.proof__pill:hover {
  transform: translateY(-2px);
  border-color: var(--accent);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.22);
}

@keyframes proofPillPop {
  from { opacity: 0; transform: scale(0.9) translateY(8px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}

.proof__pill-icon {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--accent, #6366f1) 15%, transparent);
  color: var(--accent, #6366f1);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.proof__pill-label {
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.proof__pill-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent, #6366f1);
  color: #fff;
  line-height: 1.2;
}

.proof__pill-close {
  background: transparent;
  border: none;
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1;
  padding: 0 2px;
  margin-left: 2px;
  cursor: pointer;
  border-radius: 50%;
}
.proof__pill-close:hover {
  color: var(--text);
}

/* Icon button for peek and minimize */
.proof__icon-btn {
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}

.proof__icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
  border-color: var(--border);
}

.proof__icon-btn.is-active {
  background: color-mix(in srgb, var(--accent, #6366f1) 15%, transparent);
  color: var(--accent, #6366f1);
  border-color: var(--accent);
}

/* Aurora Header */
.proof__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 82%, transparent);
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 8%, var(--bg-soft, var(--bg))) 0%,
    var(--bg-soft, var(--bg)) 60%
  );
  gap: 14px;
  cursor: grab;
}
.proof.is-dragging .proof__head {
  cursor: grabbing;
}

.proof__head-main {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.proof__icon-badge {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #6366f1) 20%, transparent),
    color-mix(in srgb, var(--accent, #6366f1) 8%, transparent)
  );
  border: 1px solid color-mix(in srgb, var(--accent, #6366f1) 26%, transparent);
  color: var(--accent, #6366f1);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.proof__head-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.proof__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.proof__title {
  font-size: 15px;
  font-weight: 700;
  margin: 0;
  letter-spacing: -0.01em;
  color: var(--text);
}

.proof__count-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #6366f1) 14%, transparent);
  color: var(--accent, #6366f1);
  border: 1px solid color-mix(in srgb, var(--accent, #6366f1) 24%, transparent);
}

.proof__subtitle {
  font-size: 12px;
  color: var(--text-muted);
  margin: 0;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proof__head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.proof__close-btn {
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: 8px;
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.15s ease;
  margin-left: 2px;
}

.proof__close-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}

/* Severity Summary Capsules & Distribution Bar */
.proof__summary-wrap {
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-elev) 70%, var(--bg));
}

.proof__substrip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 18px;
  gap: 10px;
  flex-wrap: wrap;
}

.proof__filters {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.proof__tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 10px;
  border-radius: 9999px;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  background: var(--bg);
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}

.proof__tab:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 40%, var(--border));
}

.proof__tab.is-zero {
  opacity: 0.45;
  cursor: default;
}

.proof__tab--active {
  background: color-mix(in srgb, var(--accent, #6366f1) 12%, var(--bg));
  color: var(--text);
  font-weight: 600;
  border-color: color-mix(in srgb, var(--accent, #6366f1) 48%, transparent);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--accent, #6366f1) 14%, transparent);
}

.proof__tab--high.proof__tab--active {
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.42);
  color: #dc2626;
}
.proof__tab--medium.proof__tab--active {
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.42);
  color: #d97706;
}
.proof__tab--low.proof__tab--active {
  background: rgba(99, 102, 241, 0.12);
  border-color: rgba(99, 102, 241, 0.42);
  color: #4f46e5;
}

.proof__pill-num {
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  padding: 0 5px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--text) 8%, transparent);
  line-height: 1.5;
}

.proof__severity-bar {
  display: flex;
  width: 100%;
  height: 3px;
  background: color-mix(in srgb, var(--border) 50%, transparent);
  overflow: hidden;
}
.proof__severity-seg {
  height: 100%;
  transition: width 0.25s cubic-bezier(0.22, 1, 0.36, 1);
}
.proof__severity-seg--high {
  background: linear-gradient(90deg, #ef4444, #f87171);
}
.proof__severity-seg--medium {
  background: linear-gradient(90deg, #f59e0b, #fbbf24);
}
.proof__severity-seg--low {
  background: linear-gradient(90deg, #6366f1, #818cf8);
}

.proof__active-cat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--accent, #6366f1) 12%, transparent);
  color: var(--accent, #6366f1);
  border: 1px solid color-mix(in srgb, var(--accent, #6366f1) 25%, transparent);
}

.proof__cat-clear {
  background: transparent;
  border: none;
  color: var(--accent, #6366f1);
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  padding: 0 2px;
  border-radius: 3px;
}
.proof__cat-clear:hover {
  background: rgba(0, 0, 0, 0.1);
}

.proof__substrip-right {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
}

.proof__restore-btn {
  background: transparent;
  border: 1px dashed var(--border);
  color: var(--accent, #6366f1);
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 9999px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.proof__restore-btn:hover {
  background: var(--bg-hover);
  border-color: var(--accent);
}

.proof__restore-link {
  margin-top: 10px;
  background: transparent;
  border: none;
  color: var(--accent, #6366f1);
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.proof__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.proof__dot--high {
  background: #ef4444;
  box-shadow: 0 0 6px rgba(239, 68, 68, 0.55);
}

.proof__dot--medium {
  background: #f59e0b;
  box-shadow: 0 0 6px rgba(245, 158, 11, 0.55);
}

.proof__dot--low {
  background: #6366f1;
  box-shadow: 0 0 6px rgba(99, 102, 241, 0.45);
}

.proof__tip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-faint);
}

/* Body */
.proof__body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* Empty & Loading states */
.proof__empty-state {
  padding: 56px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--text-muted);
}

.proof__empty-icon {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--accent, #6366f1) 10%, transparent);
  color: var(--accent, #6366f1);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 14px;
}

.proof__empty-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
  margin: 0 0 6px;
}

.proof__empty-desc {
  font-size: 12.5px;
  color: var(--text-faint);
  margin: 0;
  max-width: 360px;
  line-height: 1.5;
}

.proof__spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
  margin-bottom: 12px;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* Bucket Section */
.proof__bucket {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.proof__bucket-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px;
}

.proof__bucket-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.proof__bucket-tag {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
  background: var(--bg-soft);
  padding: 1px 6px;
  border-radius: 4px;
}

/* Card List */
.proof__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.proof__card {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition: border-color 0.12s ease, background 0.12s ease;
}

.proof__card:hover {
  background: var(--bg-soft);
  border-color: color-mix(in srgb, var(--accent, #6366f1) 40%, var(--border));
}

.proof__load-more-wrap {
  display: flex;
  justify-content: center;
  padding: 4px 0 6px;
}

.proof__load-more {
  padding: 6px 16px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-soft);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
}

.proof__load-more:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--bg-hover);
}

.proof__card--selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent, #6366f1) 4%, var(--bg));
  box-shadow: 0 0 0 1px var(--accent);
}

/* Card Meta (Top Row) */
.proof__card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.proof__card-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.proof__card-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.proof__lineno {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  background: var(--bg-elev);
  border: 1px solid var(--border);
  padding: 2px 7px;
  border-radius: 5px;
  line-height: 1.2;
}

.proof__category {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 5px;
  line-height: 1.2;
  background: var(--bg-soft);
  color: var(--text-muted);
  border: 1px solid var(--border);
  cursor: pointer;
  transition: all 0.15s ease;
}
.proof__category:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.proof__category--high {
  background: rgba(239, 68, 68, 0.08);
  color: #dc2626;
  border-color: rgba(239, 68, 68, 0.22);
}

.proof__category--medium {
  background: rgba(245, 158, 11, 0.08);
  color: #d97706;
  border-color: rgba(245, 158, 11, 0.22);
}

/* Diff Box */
.proof__diff {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  background: var(--bg-soft);
  border-radius: 8px;
  padding: 7px 10px;
}

.proof__diff-pane {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 3px 8px;
  border-radius: 6px;
  font-family: var(--font-mono, monospace);
  font-size: 12.5px;
  word-break: break-all;
}

.proof__diff-badge {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 1px 4px;
  border-radius: 3px;
}

.proof__diff-pane--from {
  background: #fee2e2;
  border: 1px solid #fca5a5;
  color: #b91c1c;
}
.proof__diff-pane--from .proof__diff-badge {
  background: rgba(185, 28, 28, 0.15);
  color: #991b1b;
}

.proof__diff-arrow {
  color: var(--text-faint);
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.proof__diff-pane--to {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #047857;
  font-weight: 600;
}
.proof__diff-pane--to .proof__diff-badge {
  background: rgba(4, 120, 87, 0.15);
  color: #065f46;
}

.proof__diff-text {
  letter-spacing: 0.02em;
}

/* Context Preview */
.proof__context {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.proof__context-tag {
  font-size: 10px;
  color: var(--text-faint);
  background: var(--bg-elev);
  border: 1px solid var(--border);
  padding: 1px 5px;
  border-radius: 4px;
  flex-shrink: 0;
}

.proof__context-line {
  font-family: var(--font-mono, monospace);
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proof__context-hit {
  color: var(--text);
  font-weight: 600;
  text-decoration: underline;
  text-decoration-color: #ef4444;
  text-underline-offset: 3px;
  padding: 0 2px;
}

/* Explanation */
.proof__explain {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.4;
  background: var(--bg-soft);
  border-radius: 6px;
  padding: 4px 8px;
}

.proof__explain svg {
  flex-shrink: 0;
  color: var(--accent);
}

/* Footer Shortcuts */
.proof__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 18px;
  border-top: 1px solid var(--border);
  background: var(--bg-soft, var(--bg));
  font-size: 11.5px;
  color: var(--text-muted);
}

.proof__foot-shortcuts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.proof__kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  font-size: 10px;
  font-family: var(--font-mono, monospace);
  color: var(--text);
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: 0 1px 1px rgba(0, 0, 0, 0.08);
}

.proof__kbd-label {
  color: var(--text-faint);
  margin-right: 6px;
  font-size: 11px;
}

.proof__foot-stats {
  font-size: 11px;
  color: var(--text-faint);
  white-space: nowrap;
}

/* Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
  padding: 5px 12px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
  transition: all 0.15s ease;
  line-height: 1.2;
}

.btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--accent);
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn--ghost {
  background: transparent;
  border-color: var(--border);
}

.btn--primary {
  background: var(--accent, #6366f1);
  border-color: var(--accent, #6366f1);
  color: #ffffff;
}

.btn--primary:hover:not(:disabled) {
  filter: brightness(1.08);
  background: var(--accent, #6366f1);
  color: #ffffff;
}

.btn--apply {
  background: var(--bg-elev);
  border-color: var(--border);
  color: var(--accent, #6366f1);
  font-size: 11.5px;
  padding: 4px 10px;
  border-radius: 6px;
  font-weight: 600;
}

.btn--apply:hover {
  background: var(--accent, #6366f1);
  border-color: var(--accent, #6366f1);
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.25);
}

.btn--ignore {
  background: transparent;
  border-color: transparent;
  color: var(--text-faint);
  font-size: 11px;
  padding: 4px 8px;
  border-radius: 5px;
}
.btn--ignore:hover {
  background: var(--bg-hover);
  color: var(--text-muted);
}

.btn--subtle {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 5px;
}

.btn--subtle:hover {
  background: var(--bg-hover);
  color: var(--text);
  border-color: var(--accent);
}

/* Enhanced Pill Navigation & Controls */
.proof__pill-main {
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}

.proof__pill-clean {
  font-size: 11.5px;
  color: #10b981;
  font-weight: 500;
}

.proof__pill-nav {
  display: flex;
  align-items: center;
  gap: 3px;
  padding-left: 8px;
  border-left: 1px solid var(--border);
}

.proof__pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  background: transparent;
  border: 1px solid transparent;
  color: var(--text-muted);
  padding: 3px 6px;
  border-radius: 6px;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.proof__pill-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
  border-color: var(--border);
}

.proof__pill-btn--apply {
  background: color-mix(in srgb, var(--accent, #6366f1) 12%, transparent);
  color: var(--accent, #6366f1);
  font-weight: 600;
}

.proof__pill-btn--apply:hover {
  background: var(--accent, #6366f1);
  color: #ffffff;
}

.proof__pill-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  padding-left: 6px;
  border-left: 1px solid var(--border);
}

.proof__pill-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  background: transparent;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  border-radius: 4px;
  transition: all 0.15s ease;
}

.proof__pill-icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}

/* Card Goto & Ignore-Cat Buttons */
.btn--goto {
  background: color-mix(in srgb, #3b82f6 10%, transparent);
  border-color: rgba(59, 130, 246, 0.25);
  color: #3b82f6;
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 5px;
  font-weight: 500;
}

.btn--goto:hover {
  background: color-mix(in srgb, #3b82f6 20%, transparent);
  border-color: #3b82f6;
}

.btn--ignore-cat {
  background: transparent;
  border-color: transparent;
  color: var(--text-faint);
  font-size: 11px;
  padding: 3px 6px;
  border-radius: 5px;
}

.btn--ignore-cat:hover {
  background: var(--bg-hover);
  color: var(--text-muted);
}

/* Inline Custom Suggestion Editing */
.proof__diff-to-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.proof__diff-edit-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  background: transparent;
  border: none;
  color: var(--text-faint);
  font-size: 10.5px;
  cursor: pointer;
  padding: 1px 4px;
  border-radius: 4px;
  transition: all 0.15s ease;
}

.proof__diff-edit-btn:hover {
  background: var(--bg-hover);
  color: var(--accent);
}

.proof__diff-edit-box {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
}

.proof__diff-input {
  flex: 1;
  padding: 3px 8px;
  font-size: 12.5px;
  font-family: inherit;
  border: 1px solid var(--accent);
  border-radius: 5px;
  background: var(--bg);
  color: var(--text);
  outline: none;
}

.btn--micro {
  padding: 2px 7px;
  font-size: 11px;
  border-radius: 4px;
}

.proof__custom-tag {
  font-size: 10.5px;
  color: var(--accent);
  font-weight: 500;
  margin-left: 4px;
}

/* Footer stats & hints */
.proof__fixed-badge {
  font-size: 11px;
  color: #10b981;
  font-weight: 600;
  margin-right: 8px;
}

.proof__clean-badge {
  font-size: 11.5px;
  color: var(--accent);
  font-weight: 600;
}

.proof__scanning-badge {
  font-size: 11.5px;
  color: var(--text-muted);
  font-weight: 500;
}

.proof__foot-hint {
  font-size: 11px;
  color: var(--text-faint);
  margin-left: 4px;
}

.spin {
  animation: spin 0.8s linear infinite;
}

@media (max-width: 640px) {
  .proof__backdrop {
    padding-top: 12px;
    align-items: center;
  }
  .proof {
    width: calc(100vw - 16px);
    max-height: 88vh;
    border-radius: 14px;
  }
  .proof__head {
    flex-direction: column;
    align-items: stretch;
    padding: 12px 14px;
    gap: 10px;
    cursor: default;
  }
  .proof__head-actions {
    justify-content: flex-end;
    flex-wrap: wrap;
  }
  .proof__subtitle {
    white-space: normal;
  }
  .proof__substrip {
    padding: 8px 12px;
  }
  .proof__tip {
    display: none;
  }
  .proof__body {
    padding: 10px 12px 16px;
  }
  .proof__diff {
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
  }
  .proof__diff-arrow {
    transform: rotate(90deg);
    align-self: center;
  }
  .proof__foot-shortcuts {
    display: none;
  }
  .proof__foot {
    justify-content: flex-end;
    padding: 8px 14px;
  }
  .proof__pill {
    bottom: 72px;
    right: 12px;
    max-width: calc(100vw - 24px);
    padding: 7px 11px;
  }
}
</style>

<style>
/* Dark-theme & narrow-viewport overrides (unscoped to avoid :global inside scoped) */
:root[data-theme='dark'] .proof__backdrop {
  background: rgba(0, 0, 0, 0.32);
}
:root[data-theme='dark'] .proof__category--high {
  background: rgba(239, 68, 68, 0.15);
  color: #f87171;
  border-color: rgba(239, 68, 68, 0.3);
}
:root[data-theme='dark'] .proof__category--medium {
  background: rgba(245, 158, 11, 0.15);
  color: #fbbf24;
  border-color: rgba(245, 158, 11, 0.3);
}
:root[data-theme='dark'] .proof__tab--high.proof__tab--active {
  color: #f87171;
}
:root[data-theme='dark'] .proof__tab--medium.proof__tab--active {
  color: #fbbf24;
}
:root[data-theme='dark'] .proof__tab--low.proof__tab--active {
  color: #a5b4fc;
}
:root[data-theme='dark'] .proof__diff-pane--from {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.3);
  color: #f87171;
}
:root[data-theme='dark'] .proof__diff-pane--from .proof__diff-badge {
  background: rgba(239, 68, 68, 0.25);
  color: #fca5a5;
}
:root[data-theme='dark'] .proof__diff-pane--to {
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(16, 185, 129, 0.3);
  color: #34d399;
}
:root[data-theme='dark'] .proof__diff-pane--to .proof__diff-badge {
  background: rgba(16, 185, 129, 0.25);
  color: #6ee7b7;
}

:root.narrow-viewport .proof__backdrop {
  padding-top: 10px;
  align-items: center;
}
:root.narrow-viewport .proof {
  width: calc(100vw - 16px);
  max-height: 88vh;
  transform: none !important;
}
:root.narrow-viewport .proof__head {
  flex-direction: column;
  align-items: stretch;
  padding: 12px 14px;
  gap: 8px;
  cursor: default;
}
:root.narrow-viewport .proof__head-actions {
  justify-content: flex-end;
  flex-wrap: wrap;
}
:root.narrow-viewport .proof__tip,
:root.narrow-viewport .proof__foot-shortcuts {
  display: none;
}
:root.narrow-viewport .proof__diff {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}
:root.narrow-viewport .proof__diff-arrow {
  transform: rotate(90deg);
  align-self: center;
}
:root.narrow-viewport .proof__pill {
  bottom: 72px;
  right: 12px;
  max-width: calc(100vw - 24px);
}
</style>
