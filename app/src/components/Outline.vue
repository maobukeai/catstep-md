<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { extractOutline, type OutlineItem } from '../lib/markdown';
import OutlineTreeItem, { type OutlineNode } from './OutlineTreeItem.vue';
import { useI18n } from '../i18n';

interface VisibleOutlineItem extends OutlineItem {
  hasChildren: boolean;
  collapsed: boolean;
  depth: number;
}

const props = defineProps<{ cursorLine?: number; collapsed?: boolean }>();
const emit = defineEmits<{ (e: 'goto', line: number): void; (e: 'toggle-collapse'): void }>();
const tabs = useTabsStore();
const settings = useSettingsStore();
const { t } = useI18n();
const listRef = ref<HTMLUListElement | null>(null);
const filterInputRef = ref<HTMLInputElement | null>(null);
const collapsedByTab = ref<Record<string, number[]>>({});

// Search filter state
const searchQuery = ref('');
const isSearchActive = ref(false);

function openSearch() {
  isSearchActive.value = true;
  nextTick(() => filterInputRef.value?.focus());
}

function closeSearch() {
  searchQuery.value = '';
  isSearchActive.value = false;
  filterInputRef.value?.blur();
}

// ---------------------------------------------------------------------------
// v3.1.x keyboard jump (vimium-style)
// ---------------------------------------------------------------------------
//
// When the outline is visible AND the editor isn't actively typing, single
// letters jump to the labeled section, and `g<digits><Enter>` jumps to a
// specific line. Letter labels skip `g` to keep that key reserved for the
// line-jump mode trigger.
//
// The jump emits `goto(line)` — same path the click handler uses — so the
// existing solomd:outline-goto event keeps everything else (scroll sync,
// preview-mode goto, focus restore) wired identically.

const LABEL_ALPHABET = 'abcdefhijklmnopqrstuvwxyz123456789'.split(''); // skip 'g'

function labelAt(index: number): string {
  // v4.6.2 — marker style is user-configurable (Settings → Writing):
  //   'none'   → no marker
  //   'number' → clean sequential 1/2/3… (single-digit ones still keyboard-jump)
  //   'jump'   → a/b/c… keyboard-jump labels (default; mixes letters + digits)
  const marker = settings.outlineMarker;
  if (marker === 'none') return '';
  if (marker === 'number') return String(index + 1);
  if (index < LABEL_ALPHABET.length) return LABEL_ALPHABET[index];
  // Two-char fallback for very long docs: aa, ab, ..., zz. The alphabet skips
  // 'g' (reserved for the g+digits line-jump), so it is 25 chars — divide and
  // wrap by its real length, not 26, or every 25th label reads "aundefined"
  // (#206: the [25] lookup was out of bounds).
  const TWO_CHAR = 'abcdefhijklmnopqrstuvwxyz';
  const n = TWO_CHAR.length;
  const a = Math.floor((index - LABEL_ALPHABET.length) / n);
  const b = (index - LABEL_ALPHABET.length) % n;
  if (a >= n) return ''; // out of room — happens past ~650 entries
  return TWO_CHAR[a] + TWO_CHAR[b];
}

type JumpMode = 'idle' | 'line-jump';
const jumpMode = ref<JumpMode>('idle');
const lineBuffer = ref('');

const activeMarkdownTab = computed(() => {
  const t = tabs.activeTab;
  if (!t || t.language !== 'markdown') return null;
  return t;
});

const items = computed(() => {
  if (!activeMarkdownTab.value) return [];
  return extractOutline(activeMarkdownTab.value.content);
});

function collapsedLinesFor(tabId: string | null | undefined): number[] {
  if (!tabId) return [];
  return collapsedByTab.value[tabId] ?? [];
}

function setCollapsedLines(tabId: string, lines: number[]) {
  collapsedByTab.value = {
    ...collapsedByTab.value,
    [tabId]: lines,
  };
}

function buildTree(list: OutlineItem[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const item of list) {
    const node: OutlineNode = { item, children: [] };
    while (stack.length && stack[stack.length - 1].item.level >= item.level) {
      stack.pop();
    }
    if (stack.length) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  }
  return roots;
}

function filterTree(nodes: OutlineNode[], q: string): OutlineNode[] {
  const result: OutlineNode[] = [];
  for (const node of nodes) {
    const isSelfMatch = node.item.text.toLowerCase().includes(q);
    const matchingChildren = filterTree(node.children, q);
    if (isSelfMatch || matchingChildren.length > 0) {
      result.push({
        item: node.item,
        children: matchingChildren,
      });
    }
  }
  return result;
}

function flattenVisible(
  nodes: OutlineNode[],
  collapsed: Set<number>,
  isSearching: boolean,
  depth = 0,
): VisibleOutlineItem[] {
  const out: VisibleOutlineItem[] = [];
  for (const node of nodes) {
    const hasChildren = node.children.length > 0;
    const isCollapsed = !isSearching && hasChildren && collapsed.has(node.item.line);
    out.push({
      ...node.item,
      hasChildren,
      collapsed: isCollapsed,
      depth,
    });
    if (hasChildren && !isCollapsed) {
      out.push(...flattenVisible(node.children, collapsed, isSearching, depth + 1));
    }
  }
  return out;
}

const rootTree = computed(() => buildTree(items.value));

const visibleItems = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const collapsed = new Set(collapsedLinesFor(activeMarkdownTab.value?.id));
  if (q) {
    const filtered = filterTree(rootTree.value, q);
    return flattenVisible(filtered, collapsed, true);
  }
  return flattenVisible(rootTree.value, collapsed, false);
});

const matchCount = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return 0;
  return items.value.filter((it) => it.text.toLowerCase().includes(q)).length;
});

function collectParentLines(nodes: OutlineNode[]): number[] {
  const lines: number[] = [];
  function walk(n: OutlineNode) {
    if (n.children.length > 0) {
      lines.push(n.item.line);
      n.children.forEach(walk);
    }
  }
  nodes.forEach(walk);
  return lines;
}

const allParentLines = computed(() => collectParentLines(rootTree.value));

const isAllCollapsed = computed(() => {
  const tabId = activeMarkdownTab.value?.id;
  if (!tabId || allParentLines.value.length === 0) return false;
  const current = new Set(collapsedLinesFor(tabId));
  return allParentLines.value.every((line) => current.has(line));
});

function toggleCollapseAll() {
  const tabId = activeMarkdownTab.value?.id;
  if (!tabId || allParentLines.value.length === 0) return;
  if (isAllCollapsed.value) {
    setCollapsedLines(tabId, []);
  } else {
    setCollapsedLines(tabId, [...allParentLines.value]);
  }
}

const countBadgeText = computed(() => {
  const total = items.value.length;
  if (searchQuery.value.trim()) {
    return `${matchCount.value}/${total}`;
  }
  return String(total);
});

const countTooltip = computed(() => {
  const total = items.value.length;
  if (searchQuery.value.trim()) {
    return t('outline.filteredCount', { matched: matchCount.value, total });
  }
  return t('outline.headingCount', { count: total });
});


function onFilterKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (visibleItems.value.length > 0) {
      const q = searchQuery.value.trim().toLowerCase();
      const match = visibleItems.value.find((it) => it.text.toLowerCase().includes(q)) || visibleItems.value[0];
      if (match) {
        emit('goto', match.line);
      }
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeSearch();
  }
}

function clearSearch() {
  closeSearch();
}

const displayedTree = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return rootTree.value;
  return filterTree(rootTree.value, q);
});

const labelMap = computed(() => {
  const map = new Map<number, string>();
  const list = visibleItems.value;
  for (let i = 0; i < list.length; i++) {
    const lbl = labelAt(i);
    if (lbl) map.set(list[i].line, lbl);
  }
  return map;
});

const currentCollapsedSet = computed(() => new Set(collapsedLinesFor(activeMarkdownTab.value?.id)));

const activeLine = computed(() => {
  const idx = activeIndex.value;
  if (idx >= 0 && idx < visibleItems.value.length) {
    return visibleItems.value[idx].line;
  }
  return -1;
});

function labelForLine(line: number): string {
  return labelMap.value.get(line) ?? '';
}

function onOutlineSearchEvent() {
  openSearch();
}

function toggleCollapsed(line: number) {
  const tabId = activeMarkdownTab.value?.id;
  if (!tabId) return;
  const current = collapsedLinesFor(tabId);
  if (current.includes(line)) {
    setCollapsedLines(
      tabId,
      current.filter((n) => n !== line),
    );
  } else {
    setCollapsedLines(tabId, [...current, line].sort((a, b) => a - b));
  }
}

watch(
  [activeMarkdownTab, items],
  () => {
    const tabId = activeMarkdownTab.value?.id;
    if (!tabId) return;
    const valid = new Set(items.value.map((item) => item.line));
    const pruned = collapsedLinesFor(tabId).filter((line) => valid.has(line));
    if (pruned.length !== collapsedLinesFor(tabId).length) {
      setCollapsedLines(tabId, pruned);
    }
  },
  { immediate: true },
);

// Active index = the last visible heading whose line is <= cursor line.
const activeIndex = computed(() => {
  const line = props.cursorLine ?? 1;
  const list = visibleItems.value;
  let idx = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].line <= line) idx = i;
    else break;
  }
  return idx;
});

// Auto-scroll active item into view
watch(activeIndex, async () => {
  await nextTick();
  const list = listRef.value;
  if (!list) return;
  const el = list.querySelector('.outline__item--active') as HTMLElement | null;
  if (!el) return;
  const parentRect = list.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  if (elRect.top < parentRect.top || elRect.bottom > parentRect.bottom) {
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
});

// Scheme 1 — Jelly Droplet Sliding Active Bar & Timeline Node Dot
const outlineSlider = ref({
  top: 0,
  left: 0,
  width: 0,
  height: 0,
  dotX: 0,
  dotY: 0,
  visible: false,
  ready: false,
});
const outlineDotStretching = ref(false);
let outlineDotTimer: ReturnType<typeof setTimeout> | null = null;
let lastActiveOutlineLine = -1;
let outlineResizeObserver: ResizeObserver | null = null;

const outlineSliderStyle = computed(() => ({
  transform: `translate3d(${outlineSlider.value.left}px, ${outlineSlider.value.top}px, 0)`,
  width: `${outlineSlider.value.width}px`,
  height: `${outlineSlider.value.height}px`,
}));

const outlineDotStyle = computed(() => ({
  transform: `translate3d(${outlineSlider.value.dotX}px, ${outlineSlider.value.dotY}px, 0)`,
}));

function syncOutlineSlider(triggerDroplet = false) {
  const list = listRef.value;
  const activeEl = list?.querySelector('.outline__item--active') as HTMLElement | null;
  if (!list || !activeEl) {
    outlineSlider.value.visible = false;
    outlineSlider.value.ready = false;
    return;
  }
  const listRect = list.getBoundingClientRect();
  const elRect = activeEl.getBoundingClientRect();
  if (elRect.height <= 0 || elRect.width <= 0) {
    outlineSlider.value.visible = false;
    outlineSlider.value.ready = false;
    return;
  }

  const wasReady = outlineSlider.value.ready;
  const top = elRect.top - listRect.top + list.scrollTop;
  const left = elRect.left - listRect.left + list.scrollLeft;
  const width = elRect.width;
  const height = elRect.height;

  const nodeEl = activeEl.querySelector('.outline__tl-node') as HTMLElement | null;
  let dotX = left + 5;
  let dotY = top + 9;
  if (nodeEl) {
    const nodeRect = nodeEl.getBoundingClientRect();
    dotX = nodeRect.left - listRect.left + list.scrollLeft + (nodeRect.width - 9) / 2;
    dotY = nodeRect.top - listRect.top + list.scrollTop + (nodeRect.height - 9) / 2;
  }

  outlineSlider.value.top = top;
  outlineSlider.value.left = left;
  outlineSlider.value.width = width;
  outlineSlider.value.height = height;
  outlineSlider.value.dotX = dotX;
  outlineSlider.value.dotY = dotY;
  outlineSlider.value.visible = true;

  if (!wasReady) {
    requestAnimationFrame(() => {
      outlineSlider.value.ready = true;
    });
    return;
  }

  if (triggerDroplet) {
    outlineDotStretching.value = false;
    if (outlineDotTimer) clearTimeout(outlineDotTimer);
    requestAnimationFrame(() => {
      outlineDotStretching.value = true;
      outlineDotTimer = setTimeout(() => {
        outlineDotStretching.value = false;
        outlineDotTimer = null;
      }, 400);
    });
  }
}

watch(activeLine, () => {
  void nextTick(() => {
    const line = activeLine.value;
    const changed = line >= 0 && lastActiveOutlineLine >= 0 && line !== lastActiveOutlineLine;
    lastActiveOutlineLine = line;
    syncOutlineSlider(changed);
  });
});

watch([visibleItems, searchQuery, () => props.collapsed], () => {
  void nextTick(() => syncOutlineSlider(false));
});

watch(listRef, (el) => {
  outlineResizeObserver?.disconnect();
  outlineResizeObserver = null;
  if (el && typeof ResizeObserver !== 'undefined') {
    outlineResizeObserver = new ResizeObserver(() => syncOutlineSlider(false));
    outlineResizeObserver.observe(el);
  }
  void nextTick(() => syncOutlineSlider(false));
});

// Skip the keyboard handler when the user is actively typing. Editor
// (CodeMirror) lives in a contenteditable div; settings panels use
// <input>/<textarea>. We don't want `t` or `g` to fire while someone
// is writing the letter `g`.
function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
}

const labelChord = ref('');
let labelChordTimer: ReturnType<typeof setTimeout> | null = null;

function clearLabelChord() {
  labelChord.value = '';
  if (labelChordTimer) {
    clearTimeout(labelChordTimer);
    labelChordTimer = null;
  }
}

function jumpToLabel(label: string) {
  const items = visibleItems.value;
  for (let i = 0; i < items.length; i++) {
    if (labelAt(i) === label) {
      emit('goto', items[i].line);
      return true;
    }
  }
  return false;
}

function hasLabelPrefix(prefix: string): boolean {
  const items = visibleItems.value;
  for (let i = 0; i < items.length; i++) {
    const lbl = labelAt(i);
    if (lbl.length > prefix.length && lbl.startsWith(prefix)) return true;
  }
  return false;
}

function commitLineJump() {
  const n = parseInt(lineBuffer.value, 10);
  jumpMode.value = 'idle';
  lineBuffer.value = '';
  if (Number.isFinite(n) && n >= 1) emit('goto', n);
}

function onWindowKey(e: KeyboardEvent) {
  if (props.collapsed || settings.outlineMarker === 'none') return;
  if (isTypingTarget(e.target)) return;
  if (document.querySelector('.palette, .quick-switcher, .settings-modal, .modal, .ds-modal, .dialog-backdrop, [role="dialog"], [aria-modal="true"]')) {
    return;
  }
  // Don't intercept while the user holds a modifier — those are reserved
  // for the global ⌘/Ctrl shortcut palette.
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (jumpMode.value === 'line-jump') {
    if (e.key >= '0' && e.key <= '9') {
      lineBuffer.value += e.key;
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      commitLineJump();
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (lineBuffer.value.length > 0) {
        lineBuffer.value = lineBuffer.value.slice(0, -1);
      } else {
        jumpMode.value = 'idle';
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      jumpMode.value = 'idle';
      lineBuffer.value = '';
      return;
    }
    e.preventDefault();
    return;
  }

  // Idle mode
  if (e.key === 'g') {
    clearLabelChord();
    e.preventDefault();
    jumpMode.value = 'line-jump';
    lineBuffer.value = '';
    return;
  }
  if (e.key === 'Escape') {
    clearLabelChord();
    return; // let other components close their UIs
  }
  // Single or multi-char label jump (supports `aa..zz` and multi-digit `10+`)
  if (e.key.length === 1 && /[a-z0-9]/.test(e.key)) {
    const candidate = labelChord.value + e.key;
    if (hasLabelPrefix(candidate)) {
      labelChord.value = candidate;
      if (labelChordTimer) clearTimeout(labelChordTimer);
      labelChordTimer = setTimeout(() => {
        const pending = labelChord.value;
        clearLabelChord();
        if (pending) jumpToLabel(pending);
      }, 600);
      e.preventDefault();
      return;
    }
    clearLabelChord();
    if (jumpToLabel(candidate) || (candidate !== e.key && jumpToLabel(e.key))) {
      e.preventDefault();
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKey);
  window.addEventListener('solomd:outline-toggle-search', onOutlineSearchEvent);
  void nextTick(() => {
    lastActiveOutlineLine = activeLine.value;
    syncOutlineSlider(false);
  });
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKey);
  window.removeEventListener('solomd:outline-toggle-search', onOutlineSearchEvent);
  if (outlineDotTimer) clearTimeout(outlineDotTimer);
  clearLabelChord();
  outlineResizeObserver?.disconnect();
});
</script>

<template>
  <aside class="outline">
    <div class="outline__header">
      <div
        class="rs-pane-title-group"
        role="button"
        tabindex="0"
        :title="collapsed ? t('outline.expandPanel') : t('outline.collapsePanel')"
        @click="emit('toggle-collapse')"
        @keydown.enter.prevent="emit('toggle-collapse')"
        @keydown.space.prevent="emit('toggle-collapse')"
      >
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="outline__title">{{ t('outline.heading') }}</span>
      </div>
      <div class="outline__header-actions">
        <button
          v-if="items.length > 0"
          class="outline__hbtn"
          :class="{ 'is-active': isSearchActive || !!searchQuery.trim() }"
          :title="t('outline.filterPlaceholder')"
          @click.stop="isSearchActive ? closeSearch() : openSearch()"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <circle cx="6.5" cy="6.5" r="4.5" />
            <line x1="10" y1="10" x2="14.5" y2="14.5" />
          </svg>
        </button>
        <button
          v-if="allParentLines.length > 0"
          class="outline__hbtn"
          :title="isAllCollapsed ? t('outline.expandAll') : t('outline.collapseAll')"
          @click.stop="toggleCollapseAll"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="2 5 5 2 8 5" />
            <line x1="5" y1="2" x2="5" y2="14" />
            <polyline points="8 11 11 14 14 11" />
            <line x1="11" y1="2" x2="11" y2="14" />
          </svg>
        </button>
        <button class="rs-pane-close outline__close" :title="t('outline.close')" @click.stop="tabs.activeId && tabs.toggleOutline(tabs.activeId)">
          <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
            <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
          </svg>
        </button>
      </div>
    </div>
    <div v-show="!collapsed" class="outline__body">
      <!-- Instant Search Filter & Actions Bar (Shown on demand or while searching) -->
      <Transition name="outline-search-slide">
        <div v-if="items.length > 0 && (isSearchActive || searchQuery.trim())" class="outline__filter-box ty-show-outline-filter">
        <div class="outline__filter-input-wrap">
          <svg class="outline__filter-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="6.5" cy="6.5" r="4.5" />
            <line x1="10" y1="10" x2="14.5" y2="14.5" />
          </svg>
          <input
            ref="filterInputRef"
            v-model="searchQuery"
            type="text"
            class="outline__filter-input"
            :placeholder="t('outline.filterPlaceholder')"
            @keydown="onFilterKeydown"
          />
          <span class="outline__filter-badge" :title="countTooltip">
            {{ countBadgeText }}
          </span>
          <button
            class="outline__filter-clear"
            :title="t('outline.clearFilter')"
            @click="clearSearch"
          >
            <svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
              <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
            </svg>
          </button>
        </div>

        <div class="outline__filter-actions">
          <!-- Collapse / Expand All -->
          <button
            class="outline__tool-btn"
            :title="isAllCollapsed ? t('outline.expandAll') : t('outline.collapseAll')"
            :disabled="!allParentLines.length"
            @click="toggleCollapseAll"
          >
            <!-- Parallel up/down arrows -->
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="2 5 5 2 8 5" />
              <line x1="5" y1="2" x2="5" y2="14" />
              <polyline points="8 11 11 14 14 11" />
              <line x1="11" y1="2" x2="11" y2="14" />
            </svg>
          </button>
        </div>
        </div>
      </Transition>

      <!-- Empty state when 0 headings in document -->
      <div v-if="!items.length" class="outline__empty">{{ t('outline.empty') }}</div>

      <!-- Empty search state -->
      <div v-else-if="!visibleItems.length && searchQuery.trim()" class="outline__empty-search">
        <p class="outline__empty-msg">{{ t('outline.noMatchingHeadings') }}</p>
        <button class="outline__empty-action" @click="clearSearch">{{ t('outline.clearFilter') }}</button>
      </div>

      <!-- Headings list -->
      <ul
        ref="listRef"
        id="outline-content"
        class="outline__list outline-content"
        :class="{
          'no-collapse-outline': allParentLines.length === 0,
          'ty-on-outline-filter': isSearchActive || searchQuery.trim(),
          'outline__list--sliding': outlineSlider.visible,
        }"
        v-else
      >
        <li
          v-show="outlineSlider.visible"
          class="outline__active-slider"
          :class="{ 'is-ready': outlineSlider.ready }"
          :style="outlineSliderStyle"
          role="presentation"
          aria-hidden="true"
        />
        <li
          v-show="outlineSlider.visible"
          class="outline__dot-slider"
          :class="{ 'is-ready': outlineSlider.ready, 'is-stretching-y': outlineDotStretching }"
          :style="outlineDotStyle"
          role="presentation"
          aria-hidden="true"
        >
          <span class="outline__dot-slider-inner" />
        </li>
        <OutlineTreeItem
          v-for="node in displayedTree"
          :key="node.item.line"
          :node="node"
          :active-line="activeLine"
          :collapsed-lines="currentCollapsedSet"
          :search-query="searchQuery"
          :depth="0"
          :get-label="labelForLine"
          @goto="emit('goto', $event)"
          @toggle="toggleCollapsed"
        />
      </ul>

      <!-- Jump hints status bar -->
      <div v-if="jumpMode === 'line-jump'" class="outline__statusbar">
        <span class="outline__statusbar-prefix">: g</span><span class="outline__statusbar-buf">{{ lineBuffer || '_' }}</span>
        <span class="outline__statusbar-hint">{{ t('outline.lineJumpHint') }}</span>
      </div>
      <div v-else-if="visibleItems.length && settings.outlineMarker !== 'none'" class="outline__statusbar outline__statusbar--idle">
        <span class="outline__statusbar-hint">{{ settings.outlineMarker === 'number' ? t('outline.numberJumpHint') : t('outline.letterJumpHint') }}</span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.outline {
  width: 100%;
  min-width: 220px;
  height: 100%;
  background: transparent;
  border-right: none;
  display: flex;
  flex-direction: column;
  user-select: none;
}

.outline__header {
  height: 34px;
  min-height: 34px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: none;
  background: transparent;
}
.outline__header-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0.45;
  transition: opacity 0.2s ease;
}
.outline:hover .outline__header-actions,
.outline:focus-within .outline__header-actions {
  opacity: 1;
}
.outline__hbtn {
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, transform 0.12s ease;
}
.outline__hbtn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.outline__hbtn.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}
.outline__hbtn:active {
  transform: scale(0.92);
}

.outline__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.outline__filter-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.outline__tool-btn {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0;
  font-size: 10.5px;
  font-weight: 600;
  font-family: var(--font-mono, monospace);
  transition: all 0.14s ease;
}

.outline__tool-btn:hover:not(:disabled) {
  color: var(--text);
  background: var(--bg-hover);
}

.outline__tool-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}


/* Filter Box */
.outline__filter-box {
  padding: 4px 10px 6px;
  background: transparent;
  border-bottom: none;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.outline-search-slide-enter-active,
.outline-search-slide-leave-active {
  transition: opacity 0.18s ease, transform 0.22s var(--ease-liquid, ease);
}
.outline-search-slide-enter-from,
.outline-search-slide-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

.outline__filter-input-wrap {
  flex: 1;
  position: relative;
  display: flex;
  align-items: center;
  background: var(--bg);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 9px;
  height: 28px;
  padding: 0 8px;
  transition: all 0.16s ease;
  min-width: 0;
}

.outline__filter-input-wrap:focus-within {
  border-color: var(--accent, #0366d6);
  box-shadow: 0 0 0 2.5px var(--accent-soft, rgba(3, 102, 214, 0.15));
}

.outline__filter-icon {
  color: var(--text-muted);
  flex-shrink: 0;
  margin-right: 5px;
}

.outline__filter-input {
  flex: 1;
  width: 100%;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 11.5px;
  outline: none;
  padding: 0;
  line-height: 1;
}

.outline__filter-input::placeholder {
  color: var(--text-faint, #888);
}

.outline__filter-badge {
  font-size: 10px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent, #0366d6) 15%, transparent);
  color: var(--accent, #0366d6);
  font-weight: 600;
  margin-right: 3px;
  flex-shrink: 0;
}

.outline__filter-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0;
  width: 14px;
  height: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  flex-shrink: 0;
  transition: all 0.1s ease;
}

.outline__filter-clear:hover {
  background: var(--bg-hover);
  color: var(--text);
}

/* Matching Highlight */
:deep(.outline__mark) {
  background: color-mix(in srgb, var(--accent, #0366d6) 28%, transparent);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
  font-weight: 600;
}

/* Empty Search State */
.outline__empty-search {
  padding: 20px 14px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.outline__empty-msg {
  font-size: 12px;
  color: var(--text-muted);
  margin: 0;
}

.outline__empty-action {
  font-size: 11.5px;
  color: var(--accent, #0366d6);
  background: color-mix(in srgb, var(--accent, #0366d6) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #0366d6) 25%, transparent);
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.outline__empty-action:hover {
  background: color-mix(in srgb, var(--accent, #0366d6) 20%, transparent);
}

.outline__empty {
  padding: 14px 16px;
  text-align: center;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.6;
}

.outline__title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  line-height: 1;
}

.outline__close {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  color: var(--text-faint);
  cursor: pointer;
  padding: 0;
  transition: all 0.12s ease;
}

.outline__close:hover {
  color: var(--text);
  background: var(--bg-hover);
  border-color: var(--border);
}

.outline__list,
.outline-content {
  position: relative;
  list-style: none;
  margin: 0;
  padding: 6px 10px 12px 12px;
  overflow-y: auto;
  overflow-x: hidden;
  flex: 1;
}

.outline__active-slider {
  position: absolute;
  top: 0;
  left: 0;
  list-style: none;
  border-radius: 9px;
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  pointer-events: none;
  z-index: 0;
}
.outline__active-slider.is-ready {
  transition:
    transform 0.36s cubic-bezier(0.34, 1.48, 0.64, 1),
    height 0.36s cubic-bezier(0.34, 1.48, 0.64, 1),
    width 0.36s cubic-bezier(0.34, 1.48, 0.64, 1);
}
.outline__dot-slider {
  position: absolute;
  top: 0;
  left: 0;
  list-style: none;
  width: 9px;
  height: 9px;
  pointer-events: none;
  z-index: 3;
}
.outline__dot-slider.is-ready {
  transition: transform 0.38s cubic-bezier(0.34, 1.62, 0.64, 1);
}
.outline__dot-slider-inner {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft), 0 0 8px color-mix(in srgb, var(--accent) 45%, transparent);
  transform-origin: center center;
}
@keyframes outlineDropletY {
  0% { transform: scaleY(1) scaleX(1); }
  35% { transform: scaleY(2.05) scaleX(0.7); }
  74% { transform: scaleY(0.84) scaleX(1.12); }
  100% { transform: scaleY(1) scaleX(1); }
}
.outline__dot-slider.is-stretching-y .outline__dot-slider-inner {
  animation: outlineDropletY 0.38s ease-out;
}

:deep(.outline-children),
:deep(.outline__children) {
  list-style: none;
  margin: 0 0 0 12px;
  padding: 0;
  animation: outlineChildIn 0.2s var(--ease-liquid, ease) both;
}
@keyframes outlineChildIn {
  from {
    opacity: 0;
    transform: translateY(-3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

:deep(.no-collapse-outline .outline-expander),
:deep(.no-collapse-outline .outline__twisty) {
  display: none !important;
}

:deep(.outline-item-wrapper),
:deep(.outline__item-wrapper) {
  list-style: none;
  margin: 0;
  padding: 0;
  position: relative;
}
:deep(.outline__item-wrapper)::before {
  content: "";
  position: absolute;
  left: 9px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: color-mix(in srgb, var(--border) 68%, transparent);
  pointer-events: none;
}

:deep(.outline-item),
:deep(.outline__item) {
  position: relative;
  z-index: 1;
  font-size: 12.5px;
  line-height: 1.45;
  padding: 5px 8px 5px 22px;
  margin: 1px 0;
  display: flex;
  align-items: flex-start;
  gap: 5px;
  color: var(--text-muted);
  border-radius: 9px;
  cursor: pointer;
  transition: all 0.18s var(--ease-liquid, cubic-bezier(0.22, 1, 0.36, 1));
}

:deep(.outline__tl-node) {
  position: absolute;
  left: 6px;
  top: 10px;
  width: 7px;
  height: 7px;
  border-radius: 99px;
  background: var(--bg);
  border: 1.5px solid var(--text-faint);
  transition: all 0.24s var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1));
  pointer-events: none;
  z-index: 1;
}

:deep(.outline-item:hover),
:deep(.outline__item:hover) {
  background: color-mix(in srgb, var(--bg-hover) 68%, transparent);
  color: var(--text);
}
:deep(.outline__item:hover .outline__tl-node) {
  border-color: var(--text-muted);
}

:deep(.outline-item-active),
:deep(.outline__item--active) {
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  color: var(--accent);
}
:deep(.outline__item--active .outline__tl-node) {
  border-color: var(--accent);
  background: var(--accent);
  transform: scale(1.32);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.outline__list--sliding :deep(.outline-item-active),
.outline__list--sliding :deep(.outline__item--active),
.outline__list--sliding :deep(.outline__item--active:hover) {
  background: transparent;
}
.outline__list--sliding :deep(.outline__item--active .outline__tl-node) {
  opacity: 0;
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .outline__active-slider.is-ready,
  .outline__dot-slider.is-ready {
    transition: none;
  }
  .outline__dot-slider.is-stretching-y .outline__dot-slider-inner {
    animation: none;
  }
}

:deep(.outline-item-active .outline-label),
:deep(.outline-item-active .outline__label),
:deep(.outline__item--active .outline-label),
:deep(.outline__item--active .outline__label) {
  font-weight: 600;
  color: var(--accent);
}

:deep(.outline-item-active .outline-expander),
:deep(.outline-item-active .outline__twisty),
:deep(.outline__item--active .outline-expander),
:deep(.outline__item--active .outline__twisty) {
  color: var(--accent);
}

@keyframes outline-pulse {
  0% {
    box-shadow: inset 0 0 0 2px var(--accent, #0366d6);
  }
  100% {
    box-shadow: inset 0 0 0 0 transparent;
  }
}

:deep(.outline__item--highlight-pulse) {
  animation: outline-pulse 1.2s ease-out;
}

:deep(.outline-expander),
:deep(.outline__twisty) {
  width: 12px;
  height: 18px;
  flex: 0 0 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-faint);
  border-radius: 2px;
  padding: 0;
  margin-top: 0;
  background: transparent;
  border: none;
  cursor: pointer;
}

:deep(.outline-expander:hover),
:deep(.outline__twisty:hover) {
  color: var(--accent);
}

:deep(.outline__twisty-icon) {
  width: 6.5px;
  height: 6.5px;
  transition: transform 0.15s ease;
  transform-origin: center;
}

:deep(.outline__twisty-icon.is-expanded) {
  transform: rotate(90deg);
}

:deep(.outline__twisty--spacer) {
  width: 12px;
  height: 18px;
  flex: 0 0 12px;
  pointer-events: none;
}

:deep(.outline-label),
:deep(.outline__label) {
  min-width: 0;
  flex: 1;
  font: inherit;
  color: inherit;
  text-align: left;
  white-space: normal;
  word-break: break-word;
  overflow-wrap: break-word;
  line-height: 1.4;
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
}

.outline__keylabel {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  flex: 0 0 auto;
  padding: 2px 4px;
  border-radius: 3px;
  background: var(--bg-active);
  color: var(--text-muted);
  letter-spacing: 0.04em;
  user-select: none;
  margin-top: 1.5px;
}

.outline__item:hover .outline__keylabel,
.outline__item--active .outline__keylabel {
  background: var(--accent);
  color: var(--accent-fg, #1a1a1a);
}

.outline__statusbar {
  border-top: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  padding: 6px 12px;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  color: var(--text);
  background: var(--bg-active);
  display: flex;
  align-items: center;
  gap: 8px;
}

.outline__statusbar--idle {
  color: var(--text-faint);
  background: transparent;
}

.outline__statusbar-prefix {
  color: var(--accent);
  font-weight: 600;
}

.outline__statusbar-buf {
  flex: 1;
  font-weight: 600;
}

.outline__statusbar-hint {
  margin-left: auto;
  color: var(--text-faint);
  font-size: 10px;
}
</style>
