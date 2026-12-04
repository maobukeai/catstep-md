<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { useI18n } from '../i18n';
import { literalFindPattern } from '../lib/plain-find';

const props = defineProps<{ container: HTMLElement }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const { t } = useI18n();

const inputRef = ref<HTMLInputElement | null>(null);
const query = ref('');
const matchCount = ref(0);
const currentIdx = ref(0);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let mutationDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let observer: MutationObserver | null = null;

function pauseObserver() {
  observer?.disconnect();
}

function resumeObserver() {
  if (!observer || !props.container) return;
  observer.observe(props.container, { childList: true, subtree: true });
}

function clearMarksIn(container: HTMLElement | null | undefined, resetIndex = true) {
  if (!container) return;
  pauseObserver();
  const marks = container.querySelectorAll<HTMLElement>('mark.ps-mark');
  for (const mark of Array.from(marks)) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
  }
  container.normalize();
  matchCount.value = 0;
  if (resetIndex) currentIdx.value = 0;
  resumeObserver();
}

function clearMarks() {
  clearMarksIn(props.container, true);
}

function doSearch(options: { preserveIndex?: boolean; scroll?: boolean } = {}) {
  const { preserveIndex = false, scroll = true } = options;
  const prevIdx = currentIdx.value;
  clearMarksIn(props.container, !preserveIndex);
  const q = query.value.trim();
  if (!q || !props.container) return;

  pauseObserver();

  const pattern = literalFindPattern(q, false);
  const walker = document.createTreeWalker(
    props.container,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('svg, style, script, noscript, .code-copy-button, .diagram-zoom-btn, .katex-mathml, .ps-bar')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  // Collect match positions grouped by text node.
  const byNode = new Map<Text, Array<{ start: number; end: number }>>();
  let total = 0;
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    const text = node.textContent || '';
    const hits = Array.from(text.matchAll(pattern), (match) => ({
      start: match.index!,
      end: match.index! + match[0].length,
    }));
    if (hits.length > 0) {
      byNode.set(node, hits);
      total += hits.length;
    }
  }

  if (total > 0) {
    // Apply highlights per node, descending by offset to avoid shifts.
    for (const [textNode, hits] of byNode) {
      for (const { start, end } of hits.reverse()) {
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, end);
        const mark = document.createElement('mark');
        mark.className = 'ps-mark';
        range.surroundContents(mark);
      }
    }
    matchCount.value = total;
    currentIdx.value = preserveIndex ? Math.min(prevIdx, total - 1) : 0;
  } else {
    currentIdx.value = 0;
  }

  resumeObserver();

  if (total > 0) highlightCurrent(scroll);
}

function highlightCurrent(scroll = true) {
  if (!props.container) return;
  const marks = props.container.querySelectorAll<HTMLElement>('mark.ps-mark');
  marks.forEach((m, i) => {
    m.classList.toggle('ps-mark--current', i === currentIdx.value);
  });
  const current = marks[currentIdx.value];
  if (current && scroll) {
    current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function goNext() {
  if (matchCount.value === 0) return;
  currentIdx.value = (currentIdx.value + 1) % matchCount.value;
  highlightCurrent();
}

function goPrev() {
  if (matchCount.value === 0) return;
  currentIdx.value = (currentIdx.value - 1 + matchCount.value) % matchCount.value;
  highlightCurrent();
}

function onInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => doSearch({ preserveIndex: false, scroll: true }), 150);
}

function onKeydown(e: KeyboardEvent) {
  // CJK/IME guard — Enter during composition belongs to the IME.
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    if (e.shiftKey) goPrev(); else goNext();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    close();
  }
}

function close() {
  clearMarks();
  query.value = '';
  emit('close');
}

function setupObserver() {
  if (observer) observer.disconnect();
  observer = new MutationObserver(() => {
    if (!query.value.trim()) return;
    if (mutationDebounceTimer) clearTimeout(mutationDebounceTimer);
    mutationDebounceTimer = setTimeout(() => {
      mutationDebounceTimer = null;
      if (query.value.trim()) {
        doSearch({ preserveIndex: true, scroll: false });
      }
    }, 50);
  });
  observer.observe(props.container, { childList: true, subtree: true });
}

watch(() => props.container, (el, oldEl) => {
  clearMarksIn(oldEl, true);
  if (el) {
    setupObserver();
    if (query.value.trim()) doSearch({ preserveIndex: false, scroll: true });
  }
});

onMounted(() => {
  nextTick(() => {
    inputRef.value?.focus();
    if (props.container) setupObserver();
  });
});

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (mutationDebounceTimer) clearTimeout(mutationDebounceTimer);
  observer?.disconnect();
  observer = null;
  clearMarks();
});

function focusInput() {
  inputRef.value?.focus();
}

defineExpose({ focusInput });
</script>

<template>
  <div class="ps-bar" role="search" @click.stop @mousedown.stop>
    <input
      ref="inputRef"
      class="ps-input"
      type="text"
      :placeholder="t('toolbar.previewSearchPlaceholder')"
      :aria-label="t('toolbar.previewSearchPlaceholder')"
      v-model="query"
      @input="onInput"
      @keydown="onKeydown"
    />
    <span class="ps-count" v-if="query.trim()">
      {{ matchCount > 0 ? `${currentIdx + 1}/${matchCount}` : t('toolbar.noResults') }}
    </span>
    <button
      type="button"
      class="ps-btn"
      :disabled="matchCount === 0"
      @click="goPrev"
      :title="t('find.previous')"
      :aria-label="t('find.previous')"
    >&#9650;</button>
    <button
      type="button"
      class="ps-btn"
      :disabled="matchCount === 0"
      @click="goNext"
      :title="t('find.next')"
      :aria-label="t('find.next')"
    >&#9660;</button>
    <button
      type="button"
      class="ps-btn ps-btn--close"
      @click="close"
      :title="t('find.close')"
      :aria-label="t('find.close')"
    >&#10005;</button>
  </div>
</template>

<style scoped>
.ps-bar {
  position: sticky;
  top: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: max(6px, env(safe-area-inset-top, 0px)) 10px 6px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(18px) saturate(170%);
  -webkit-backdrop-filter: blur(18px) saturate(170%);
  border-bottom: 1px solid var(--border);
  font-family: var(--font-ui);
}
.ps-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  font: 14px var(--font-ui);
  color: var(--text);
  min-width: 0;
}
.ps-input::placeholder {
  color: var(--text-faint);
}
.ps-count {
  font-size: 12px;
  color: var(--text-faint);
  white-space: nowrap;
  min-width: 40px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.ps-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  min-height: 26px;
  padding: 2px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
  transition: background 0.14s ease, color 0.14s ease, transform 0.12s ease;
}
.ps-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
}
.ps-btn:active:not(:disabled) {
  transform: scale(0.92);
}
.ps-btn:disabled {
  opacity: 0.3;
  cursor: default;
}
.ps-btn--close {
  font-size: 14px;
  padding: 2px 4px;
}

@media (hover: none), (pointer: coarse) {
  .ps-bar {
    gap: 6px;
    min-height: 44px;
    padding: max(8px, env(safe-area-inset-top, 0px)) 10px 8px;
  }
  .ps-input {
    font-size: 16px;
    min-height: 32px;
  }
  .ps-btn {
    min-width: 34px;
    min-height: 34px;
    border-radius: 8px;
    font-size: 14px;
  }
}
</style>

<style>
:root.narrow-viewport .ps-bar {
  gap: 6px;
  min-height: 44px;
  padding: max(8px, env(safe-area-inset-top, 0px)) 10px 8px;
}
:root.narrow-viewport .ps-bar .ps-input {
  font-size: 16px;
  min-height: 32px;
}
:root.narrow-viewport .ps-bar .ps-btn {
  min-width: 34px;
  min-height: 34px;
  border-radius: 8px;
  font-size: 14px;
}
</style>
