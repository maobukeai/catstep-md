<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { useTabsStore } from '../stores/tabs';
import { useTilesStore } from '../stores/tiles';
import { useSettingsStore } from '../stores/settings';
import { useWorkspaceStore } from '../stores/workspace';
import { useToastsStore } from '../stores/toasts';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';
import type { SplitDirection } from '../types';

const props = defineProps<{
  paneId: string;
  activeTabId: string;
}>();

const tabs = useTabsStore();
const tiles = useTilesStore();
const settings = useSettingsStore();
const workspace = useWorkspaceStore();
const toasts = useToastsStore();
const files = useFiles();
const { t } = useI18n();
const tr = t;

function formatTabName(name: string): string {
  if (!name) return '';
  // Cleanly strip markdown extension for modern uncluttered tab title
  return name.replace(/\.(md|markdown|mdx)$/i, '');
}

const tabsEl = ref<HTMLElement | null>(null);

// Scroll shadow indicators
const canScrollLeft = ref(false);
const canScrollRight = ref(false);

function updateScrollIndicators() {
  const el = tabsEl.value;
  if (!el) return;
  canScrollLeft.value = el.scrollLeft > 4;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
}

// ---- Proposal 3: Spring Jelly Pill + Click Ripple ----
const pillReady = ref(false);
const pillPos = ref<{ left: number; width: number } | null>(null);
const pillStretching = ref(false);
let stretchTimer: ReturnType<typeof setTimeout> | null = null;

const pillStyle = computed(() => {
  if (!pillPos.value) return { opacity: 0 };
  const x = `translateX(${pillPos.value.left}px)`;
  return {
    '--pill-x': x,
    transform: x,
    width: `${pillPos.value.width}px`,
    opacity: 1,
  } as Record<string, string | number>;
});

function updateJellyPill(animate = true) {
  const container = tabsEl.value;
  if (!container || !props.activeTabId) {
    pillPos.value = null;
    return;
  }
  const target = container.querySelector<HTMLElement>(`[data-tab-id="${props.activeTabId}"]`);
  if (!target) {
    pillPos.value = null;
    return;
  }
  const nextLeft = target.offsetLeft;
  const nextWidth = target.offsetWidth;
  const moved = pillPos.value && (pillPos.value.left !== nextLeft || pillPos.value.width !== nextWidth);
  pillPos.value = { left: nextLeft, width: nextWidth };

  if (animate && pillReady.value && moved) {
    if (stretchTimer) clearTimeout(stretchTimer);
    pillStretching.value = true;
    stretchTimer = setTimeout(() => {
      pillStretching.value = false;
      stretchTimer = null;
    }, 95);
  } else if (!pillReady.value) {
    requestAnimationFrame(() => {
      pillReady.value = true;
    });
  }
}

function spawnTabRipple(e: MouseEvent) {
  const host = e.currentTarget as HTMLElement | null;
  const layer = host?.querySelector<HTMLElement>('.tab__ripple-layer');
  if (!host || !layer) return;
  const rect = host.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height);
  const x = (e.clientX ? e.clientX - rect.left : rect.width / 2) - size / 2;
  const y = (e.clientY ? e.clientY - rect.top : rect.height / 2) - size / 2;
  const ripple = document.createElement('span');
  ripple.className = 'tab__ripple';
  ripple.style.width = `${size}px`;
  ripple.style.height = `${size}px`;
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;
  layer.appendChild(ripple);
  setTimeout(() => ripple.remove(), 460);
}

// When the active tab changes (e.g., opening a new file that creates a tab
// off-screen in a crowded tabbar), scroll it into view so the user sees
// the switch.
watch(
  () => props.activeTabId,
  async (id) => {
    if (!id) return;
    await nextTick();
    const el = tabsEl.value?.querySelector<HTMLElement>(`[data-tab-id="${id}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateScrollIndicators();
    updateJellyPill(true);
  },
);

watch(
  () => tabs.tabs.map((t) => `${t.id}:${t.fileName}:${t.pinned ? 1 : 0}`).join('|'),
  async () => {
    await nextTick();
    updateScrollIndicators();
    updateJellyPill(false);
  },
);

// ---- Context menu ----
const ctxMenu = ref<{ x: number; y: number; tabId: string } | null>(null);

function openContextMenuAt(clientX: number, clientY: number, tabId: string) {
  const menuWidth = 196;
  const menuHeight = 396;
  const x = Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 8));
  const y = Math.max(8, Math.min(clientY, window.innerHeight - menuHeight - 8));
  ctxMenu.value = { x, y, tabId };
}

function onContextMenu(e: MouseEvent, tabId: string) {
  e.preventDefault();
  openContextMenuAt(e.clientX, e.clientY, tabId);
}

function closeCtxMenu() {
  ctxMenu.value = null;
}

function splitPane(direction: SplitDirection) {
  tiles.splitPane(props.paneId, direction);
  closeCtxMenu();
}

function closePane() {
  tiles.closePane(props.paneId);
  closeCtxMenu();
}

// Tab-level operations relative to the tab the menu was opened on.
const ctxFlags = computed(() => {
  if (!ctxMenu.value) return null;
  const list = tabs.tabs;
  const idx = list.findIndex((t) => t.id === ctxMenu.value!.tabId);
  if (idx < 0) return null;
  const target = list[idx];
  return {
    isPinned: !!target?.pinned,
    hasLeft: list.slice(0, idx).some((x) => !x.pinned),
    hasRight: list.slice(idx + 1).some((x) => !x.pinned),
    hasOthers: list.some((x) => x.id !== ctxMenu.value!.tabId && !x.pinned),
    hasSaved: list.some((x) => !x.pinned && x.content === x.savedContent),
    hasAny: list.some((x) => !x.pinned),
    hasRecentlyClosed: (tabs.recentlyClosedTabs?.length ?? 0) > 0,
    // Issue #64 — "Open Enclosing Folder" only meaningful when the tab
    // is backed by a real on-disk path. Untitled / unsaved buffers have
    // no path, so the menu item is rendered disabled.
    hasFilePath: !!target?.filePath,
    isStarred: !!target?.filePath && workspace.isStarred(target.filePath),
  };
});

async function onTabAction(
  action:
    | 'togglePin'
    | 'toggleStar'
    | 'forceClose'
    | 'close'
    | 'closeLeft'
    | 'closeRight'
    | 'closeOthers'
    | 'closeSaved'
    | 'closeAll'
    | 'reopenClosed'
    | 'revealInFolder'
    | 'revealInFileTree',
) {
  const m = ctxMenu.value;
  closeCtxMenu();
  if (!m) return;
  if (action === 'reopenClosed') {
    const reopened = tabs.reopenLastClosedTab();
    if (reopened) {
      tiles.setActiveTab(props.paneId, reopened.id);
    }
    return;
  }
  const list = tabs.tabs;
  const idx = list.findIndex((t) => t.id === m.tabId);
  if (idx < 0) return;
  if (action === 'togglePin') {
    tabs.togglePinTab(m.tabId);
    return;
  }
  if (action === 'toggleStar') {
    const path = list[idx]?.filePath;
    if (!path) {
      toasts.info(t('explorer.starNeedSavedFile'));
      return;
    }
    const added = workspace.toggleStar(path);
    if (added) toasts.success(t('explorer.starredToast'));
    else toasts.info(t('explorer.unstarredToast'));
    return;
  }
  if (action === 'forceClose') {
    const target = list[idx];
    if (!target) return;
    if (tabs.isDirty(target.id)) {
      target.pinned = false;
      const closed = await files.closeTabSafe(target.id);
      if (!closed) {
        const stillThere = tabs.tabs.find((x) => x.id === target.id);
        if (stillThere) {
          stillThere.pinned = true;
          tabs.persist();
        }
      }
    } else {
      tabs.closeTab(target.id, { force: true });
    }
    return;
  }
  if (action === 'revealInFolder') {
    const path = list[idx]?.filePath;
    if (!path) return;
    try { await revealItemInDir(path); } catch (e) { console.warn('reveal failed', e); }
    return;
  }
  if (action === 'revealInFileTree') {
    const path = list[idx]?.filePath;
    if (!path) return;
    // C20 — locate the file inside the CURRENT file tree (expand ancestors,
    // scroll, flash) instead of the old `workspace.setFolder(parent)`, which
    // swapped the whole workspace whenever the file lived in a subfolder —
    // resetting the per-workspace tab session and polluting recentFolders —
    // and never actually highlighted anything. The tree reveals within its
    // open root only; a file outside the workspace simply doesn't relocate
    // it. If the sidebar was hidden, show it first and wait a tick so the
    // (conditionally mounted) FileTree is listening before we dispatch.
    if (!settings.showFileTree) settings.toggleFileTree();
    await nextTick();
    window.dispatchEvent(new CustomEvent('solomd:reveal-in-file-tree', { detail: { path } }));
    return;
  }
  if (action === 'closeSaved') {
    tabs.closeSavedTabs();
    return;
  }
  const targets = (() => {
    switch (action) {
      case 'close':       return list[idx]?.pinned ? [] : [list[idx]];
      case 'closeLeft':   return list.slice(0, idx).filter((x) => !x.pinned);
      case 'closeRight':  return list.slice(idx + 1).filter((x) => !x.pinned);
      case 'closeOthers': return list.filter((x) => x.id !== m.tabId && !x.pinned);
      case 'closeAll':    return list.filter((x) => !x.pinned);
    }
    return [];
  })();
  if (targets.length === 0) return;
  const hasDirty = targets.some((x) => x.content !== x.savedContent);
  if (!hasDirty) {
    if (action === 'closeOthers') {
      tabs.closeOtherTabs(m.tabId);
      return;
    }
    if (action === 'closeRight') {
      tabs.closeTabsToRight(m.tabId);
      return;
    }
  }
  // C06 — batched confirmation (one "N documents unsaved" dialog for every
  // dirty tab) and cancel-stops-the-batch live in closeManySafe; the old
  // local loop prompted once per dirty tab and kept going past a cancel.
  await files.closeManySafe(targets.map((x) => x.id));
}

// ---- Pointer-based drag: reorder within the bar + drag-to-split across panes
// ----
// #86 — we deliberately do NOT use the HTML5 Drag and Drop API. On Windows,
// Tauri's native drag-drop (`dragDropEnabled`, which the app relies on for
// dropping files from Explorer into the editor — see App.vue onDragDropEvent)
// makes WebView2 swallow every in-page `draggable` drag at the OS level: the
// cursor shows 🚫 and tabs won't move. Pointer events bypass that interception
// and behave identically on macOS, Windows, and Linux.
const DRAG_THRESHOLD = 4; // px of movement before a press counts as a drag
const TAB_REORDER_BUFFER_Y = 84; // px below pane top where dragging is treated as tab reorder, never split

let pointerStart: { x: number; y: number; tabId: string } | null = null;
let dragging = false;
// Set briefly after a real drag or touch long-press so the trailing synthetic
// `click` doesn't re-activate the tab or immediately close the context menu.
let suppressClick = false;
let longPressTimer: ReturnType<typeof setTimeout> | null = null;
let ctxOpenedAt = 0;

function clearLongPressTimer() {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
}

const dragDropOverId = ref<string | null>(null);
const dragDropAfter = ref<boolean>(false);

function onTabPointerDown(e: PointerEvent, tabId: string) {
  // Left button only — middle closes the tab, right opens the context menu.
  if (e.button !== 0) return;
  const targetEl = e.target as HTMLElement | null;
  if (targetEl?.closest('.tab__close-btn, .tab__pin-btn')) return;
  pointerStart = { x: e.clientX, y: e.clientY, tabId };
  dragging = false;
  clearLongPressTimer();
  if (e.pointerType === 'touch') {
    const startX = e.clientX;
    const startY = e.clientY;
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!pointerStart || dragging) return;
      suppressClick = true;
      ctxOpenedAt = Date.now();
      teardownPointer();
      pointerStart = null;
      openContextMenuAt(startX, startY, tabId);
    }, 480);
  }
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
}

// Hit-test the element under the pointer for a drag-to-split target.
// To avoid accidental splits when reordering tabs horizontally, we enforce:
// 1. Deadzone: Any pointer within 84px of pane top is considered tab strip territory
//    or slight downward drift during tab reordering. Never trigger split.
// 2. Vertical split: User must deliberately drag deeply into the lower half of the editor.
// 3. Horizontal split: User must deliberately drag into the far right 35% of the editor.
function paneSplitAt(x: number, y: number): { paneId: string; direction: SplitDirection } | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el || el.closest('.pane-tabbar')) return null;
  const pane = el.closest('[data-pane-id]') as HTMLElement | null;
  const paneId = pane?.getAttribute('data-pane-id');
  if (!pane || !paneId) return null;
  const r = pane.getBoundingClientRect();
  const lx = x - r.left;
  const ly = y - r.top;

  // Buffer zone: within TAB_REORDER_BUFFER_Y below pane top, treat as tab reorder buffer, never split
  if (ly < TAB_REORDER_BUFFER_Y) return null;

  // Split Down: user deliberately dragged into bottom 45% of editor
  if (ly > Math.max(150, r.height * 0.55)) {
    return { paneId, direction: 'vertical' };
  }

  // Split Right: user deliberately dragged into right 35% of editor
  if (lx > Math.max(120, r.width * 0.65)) {
    return { paneId, direction: 'horizontal' };
  }

  return null;
}

function tabIdAt(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const directId = (el?.closest('[data-tab-id]') as HTMLElement | null)?.getAttribute('data-tab-id');
  if (directId) return directId;

  // If pointer is within a vertical tolerance of the tab strip (+/- 35px), project into tab strip center
  if (tabsEl.value) {
    const barRect = tabsEl.value.getBoundingClientRect();
    if (y >= barRect.top - 15 && y <= barRect.bottom + 45 && x >= barRect.left && x <= barRect.right) {
      const projEl = document.elementFromPoint(x, barRect.top + barRect.height / 2) as HTMLElement | null;
      return (projEl?.closest('[data-tab-id]') as HTMLElement | null)?.getAttribute('data-tab-id') ?? null;
    }
  }
  return null;
}

function onPointerMove(e: PointerEvent) {
  if (!pointerStart) return;
  if (!dragging) {
    const moved = Math.abs(e.clientX - pointerStart.x) + Math.abs(e.clientY - pointerStart.y);
    if (moved < DRAG_THRESHOLD) return;
    clearLongPressTimer();
    dragging = true;
    tiles.beginTabDrag(pointerStart.tabId);
  }
  const splitTarget = paneSplitAt(e.clientX, e.clientY);
  tiles.setDragSplit(splitTarget);

  // Visual drop insertion line for tab reordering (only when not splitting
  // and target lies in the same pinned/unpinned zone)
  if (dragging) {
    const overId = splitTarget ? null : tabIdAt(e.clientX, e.clientY);
    const dragTab = tabs.tabs.find((t) => t.id === pointerStart?.tabId);
    const overTab = overId ? tabs.tabs.find((t) => t.id === overId) : null;
    const sameZone = !!dragTab && !!overTab && Boolean(dragTab.pinned) === Boolean(overTab.pinned);
    if (overId && overId !== pointerStart.tabId && sameZone) {
      dragDropOverId.value = overId;
      const overEl = tabsEl.value?.querySelector<HTMLElement>(`[data-tab-id="${overId}"]`);
      const rect = overEl?.getBoundingClientRect();
      dragDropAfter.value = rect ? e.clientX > rect.left + rect.width / 2 : false;
    } else {
      dragDropOverId.value = null;
    }
  }
}

function teardownPointer() {
  clearLongPressTimer();
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerCancel);
  dragDropOverId.value = null;
}

function onPointerCancel() {
  teardownPointer();
  pointerStart = null;
  dragging = false;
  tiles.endTabDrag();
}

function onPointerUp(e: PointerEvent) {
  teardownPointer();
  const start = pointerStart;
  pointerStart = null;
  if (!dragging || !start) {
    dragging = false;
    return;
  }
  dragging = false;
  suppressClick = true;

  const split = paneSplitAt(e.clientX, e.clientY);
  if (split) {
    tiles.splitPane(split.paneId, split.direction, start.tabId);
  } else {
    // Reorder: insert relative to the tab under the pointer. Right half of the
    // target inserts AFTER it, left half BEFORE — same rule as before.
    const overId = tabIdAt(e.clientX, e.clientY);
    if (overId && overId !== start.tabId) {
      const targetIdx = tabs.tabs.findIndex((t) => t.id === overId);
      if (targetIdx >= 0) {
        const overEl = tabsEl.value?.querySelector<HTMLElement>(`[data-tab-id="${overId}"]`);
        const rect = overEl?.getBoundingClientRect();
        const after = rect ? e.clientX > rect.left + rect.width / 2 : false;
        tabs.reorder(start.tabId, after ? targetIdx + 1 : targetIdx);
      }
    }
  }
  tiles.endTabDrag();
}

function onTabClick(tabId: string, e: MouseEvent) {
  // Swallow the click that immediately follows a drag-drop.
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  spawnTabRipple(e);
  tiles.setActiveTab(props.paneId, tabId);
}

// ---- Horizontal scroll: mouse wheel over the tab strip (#106) ----
// The bar hides its scrollbar, so without this hidden/overflowing tabs are
// unreachable on a trackpad/mouse. Translate vertical wheel deltas into
// horizontal scroll; honor native horizontal deltas (deltaX) as-is.
function onTabsWheel(e: WheelEvent) {
  const el = tabsEl.value;
  if (!el || el.scrollWidth <= el.clientWidth) return;
  e.preventDefault();
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  el.scrollLeft += delta;
  updateScrollIndicators();
}

// ---- Middle-button: drag-to-pan, or close on a clean click (#106) ----
// #89 added middle-click-to-close. To also restore middle-drag panning we
// distinguish the two: motion past DRAG_THRESHOLD pans the strip and cancels
// the close; a middle press with no real movement closes the tab on release.
let middleStart: { x: number; scrollLeft: number; tabId: string } | null = null;
let middleDragging = false;

function onMiddlePointerDown(e: MouseEvent, tabId: string) {
  // Prevent the OS auto-scroll affordance some platforms attach to middle-press.
  e.preventDefault();
  middleStart = { x: e.clientX, scrollLeft: tabsEl.value?.scrollLeft ?? 0, tabId };
  middleDragging = false;
  window.addEventListener('mousemove', onMiddleMove);
  window.addEventListener('mouseup', onMiddleUp);
}

function onMiddleMove(e: MouseEvent) {
  if (!middleStart) return;
  const dx = e.clientX - middleStart.x;
  if (!middleDragging && Math.abs(dx) < DRAG_THRESHOLD) return;
  middleDragging = true;
  // Drag right reveals tabs to the right: pulling the strip with the cursor.
  if (tabsEl.value) {
    tabsEl.value.scrollLeft = middleStart.scrollLeft - dx;
    updateScrollIndicators();
  }
}

function onMiddleUp() {
  window.removeEventListener('mousemove', onMiddleMove);
  window.removeEventListener('mouseup', onMiddleUp);
  const start = middleStart;
  middleStart = null;
  // No real motion → treat as a click and close the tab (#89 behavior),
  // while respecting pinned tab protection.
  if (!middleDragging && start) {
    const target = tabs.tabs.find((t) => t.id === start.tabId);
    if (target && !target.pinned) files.closeTabSafe(start.tabId);
  }
  middleDragging = false;
}

// Close context menu on click outside
function onDocClick() {
  if (Date.now() - ctxOpenedAt < 250) return;
  if (ctxMenu.value) closeCtxMenu();
}

let resizeObserver: ResizeObserver | null = null;

onMounted(() => {
  document.addEventListener('click', onDocClick);
  updateScrollIndicators();
  void nextTick(() => updateJellyPill(false));
  if (tabsEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      updateScrollIndicators();
      updateJellyPill(false);
    });
    resizeObserver.observe(tabsEl.value);
  }
});

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick);
  resizeObserver?.disconnect();
  if (stretchTimer) clearTimeout(stretchTimer);
  // Drop any drag listeners still attached if the bar unmounts mid-drag.
  teardownPointer();
  window.removeEventListener('mousemove', onMiddleMove);
  window.removeEventListener('mouseup', onMiddleUp);
});
</script>

<template>
  <div
    class="pane-tabbar"
    :class="{
      'pane-tabbar--scroll-left': canScrollLeft,
      'pane-tabbar--scroll-right': canScrollRight,
    }"
    @wheel="onTabsWheel"
    @dblclick.self="files.newFile"
  >
    <div
      class="tabs"
      :class="{ 'is-pill-ready': pillReady }"
      ref="tabsEl"
      @scroll="updateScrollIndicators"
      @dblclick.self="files.newFile"
    >
      <div
        class="tab-jelly-pill"
        :class="{ 'has-transition': pillReady, 'is-stretching': pillStretching }"
        :style="pillStyle"
        aria-hidden="true"
      />
      <div
        v-for="t in tabs.tabs"
        :key="t.id"
        :data-tab-id="t.id"
        class="tab"
        :class="{
          'tab--active': t.id === activeTabId,
          'tab--dirty': tabs.isDirty(t.id),
          'tab--pinned': !!t.pinned,
          'tab--dragging': tiles.dragTabId === t.id,
          'tab--drop-before': dragDropOverId === t.id && !dragDropAfter,
          'tab--drop-after': dragDropOverId === t.id && dragDropAfter,
        }"
        @click="onTabClick(t.id, $event)"
        @pointerdown="onTabPointerDown($event, t.id)"
        @mousedown.middle="onMiddlePointerDown($event, t.id)"
        @contextmenu="onContextMenu($event, t.id)"
        :title="(t.pinned ? `[${tr('tabs.pinnedBadge')}] ` : '') + (t.filePath || t.fileName) + (tabs.isDirty(t.id) ? ` (${tr('tabMenu.unsaved')})` : '')"
      >
        <span class="tab__ripple-layer" aria-hidden="true" />
        <button
          v-if="t.pinned"
          type="button"
          class="tab__pin-btn"
          @click.stop="tabs.togglePinTab(t.id)"
          :title="tr('tabs.unpin')"
          :aria-label="tr('tabs.unpin')"
        >
          <svg class="tab__pin-glyph" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9.8 2.4l3.8 3.8-1.4 1.4-1.3-.3-2.5 2.5.4 2.1-1.1 1.1-2.3-2.3-2.8 2.8-.6-.6 2.8-2.8-2.3-2.3 1.1-1.1 2.1.4 2.5-2.5-.3-1.3z" />
          </svg>
        </button>
        <span class="tab__name">{{ formatTabName(t.fileName) }}</span>

        <div v-if="!t.pinned || tabs.isDirty(t.id)" class="tab__action">
          <span v-if="tabs.isDirty(t.id)" class="tab__dirty-dot" aria-hidden="true" />
          <button
            v-if="!t.pinned"
            type="button"
            class="tab__close-btn"
            @click.stop="files.closeTabSafe(t.id)"
            :title="tr('tabMenu.closeTab') + ' (Ctrl+W)'"
            :aria-label="tr('tabMenu.closeTab')"
          >
            <svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <!-- New Tab button pinned right next to scrollable tabs -->
    <button
      type="button"
      class="tabbar__new"
      @click="files.newFile"
      :title="tr('mobileUi.newNote')"
      :aria-label="tr('mobileUi.newNote')"
    >
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
        <path d="M8 3.5v9M3.5 8h9" />
      </svg>
    </button>

    <!-- Trailing pane actions -->
    <div v-if="tiles.allLeaves.length > 1" class="tabbar__trailing">
      <button
        class="tabbar__close-pane"
        @click="closePane"
        :title="tr('tabMenu.closePane') + ' (Ctrl+Alt+W)'"
        aria-label="Close Pane"
      >
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
        </svg>
      </button>
    </div>

    <!-- Context menu -->
    <Teleport to="body">
      <Transition name="ctx-fade">
        <div
          v-if="ctxMenu"
          class="ctx-menu"
          :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }"
          @click.stop
        >
          <button class="ctx-item" @click="onTabAction('togglePin')">
            <span class="ctx-item__label">
              <svg class="ctx-item__icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9.8 2.4l3.8 3.8-1.4 1.4-1.3-.3-2.5 2.5.4 2.1-1.1 1.1-2.3-2.3-2.8 2.8-.6-.6 2.8-2.8-2.3-2.3 1.1-1.1 2.1.4 2.5-2.5-.3-1.3z" />
              </svg>
              <span>{{ ctxFlags?.isPinned ? tr('tabs.unpin') : tr('tabs.pin') }}</span>
            </span>
          </button>
          <button
            v-if="ctxFlags?.hasFilePath"
            class="ctx-item"
            @click="onTabAction('toggleStar')"
          >
            <span class="ctx-item__label">
              <svg
                class="ctx-item__icon"
                viewBox="0 0 16 16"
                width="13"
                height="13"
                :fill="ctxFlags?.isStarred ? 'currentColor' : 'none'"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M8 2.1l1.75 3.55 3.92.57-2.84 2.76.67 3.9L8 11.04l-3.5 1.84.67-3.9-2.84-2.76 3.92-.57L8 2.1z" />
              </svg>
              <span>{{ ctxFlags?.isStarred ? tr('explorer.unstar') : tr('explorer.star') }}</span>
            </span>
          </button>
          <button
            v-if="!ctxFlags?.isPinned"
            class="ctx-item"
            @click="onTabAction('close')"
          >
            <span>{{ tr('tabMenu.close') }}</span>
            <span class="ctx-shortcut">Ctrl+W</span>
          </button>
          <button
            v-else
            class="ctx-item ctx-item--danger"
            @click="onTabAction('forceClose')"
          >
            <span>{{ tr('tabs.forceClose') }}</span>
          </button>
          <div class="ctx-sep" />
          <button class="ctx-item" :disabled="!ctxFlags?.hasOthers" @click="onTabAction('closeOthers')">
            <span>{{ tr('tabs.closeOthers') }}</span>
          </button>
          <button class="ctx-item" :disabled="!ctxFlags?.hasRight"  @click="onTabAction('closeRight')">
            <span>{{ tr('tabs.closeRight') }}</span>
          </button>
          <button class="ctx-item" :disabled="!ctxFlags?.hasLeft"   @click="onTabAction('closeLeft')">
            <span>{{ tr('tabMenu.closeLeft') }}</span>
          </button>
          <div class="ctx-sep" />
          <button class="ctx-item" :disabled="!ctxFlags?.hasSaved" @click="onTabAction('closeSaved')">
            <span>{{ tr('tabs.closeSaved') }}</span>
          </button>
          <button class="ctx-item" :disabled="!ctxFlags?.hasAny"   @click="onTabAction('closeAll')">
            <span>{{ tr('tabMenu.closeAll') }}</span>
          </button>
          <div class="ctx-sep" />
          <button
            class="ctx-item"
            :class="{ 'ctx-item--accent': ctxFlags?.hasRecentlyClosed }"
            :disabled="!ctxFlags?.hasRecentlyClosed"
            @click="onTabAction('reopenClosed')"
          >
            <span>{{ tr('tabs.reopenClosed') }}</span>
            <span class="ctx-shortcut">Ctrl+Shift+T</span>
          </button>
          <div class="ctx-sep" />
          <button class="ctx-item" :disabled="!ctxFlags?.hasFilePath" @click="onTabAction('revealInFolder')">
            <span>{{ tr('tabMenu.revealInFolder') }}</span>
          </button>
          <button class="ctx-item" :disabled="!ctxFlags?.hasFilePath" @click="onTabAction('revealInFileTree')">
            <span>{{ tr('tabMenu.revealInFileTree') }}</span>
          </button>
          <div class="ctx-sep" />
          <button class="ctx-item" @click="splitPane('horizontal')">
            <span>{{ tr('tabMenu.splitRight') }}</span>
          </button>
          <button class="ctx-item" @click="splitPane('vertical')">
            <span>{{ tr('tabMenu.splitDown') }}</span>
          </button>
          <template v-if="tiles.allLeaves.length > 1">
            <div class="ctx-sep" />
            <button class="ctx-item ctx-item--danger" @click="closePane">
              <span>{{ tr('tabMenu.closePane') }}</span>
              <span class="ctx-shortcut">Ctrl+Alt+W</span>
            </button>
          </template>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.pane-tabbar {
  display: flex;
  align-items: center;
  height: var(--tabbar-h, 36px);
  background: var(--glass-chrome, var(--bg-elev));
  border-bottom: 1px solid var(--glass-border, var(--border));
  user-select: none;
  overflow: hidden;
  flex-shrink: 0;
  padding: 0 8px;
  gap: 6px;
  position: relative;
}

/* Edge gradient shadows on overflow */
.pane-tabbar--scroll-left::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 20px;
  background: linear-gradient(to right, var(--bg-elev), transparent);
  pointer-events: none;
  z-index: 4;
}
.pane-tabbar--scroll-right::after {
  content: '';
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: 24px;
  background: linear-gradient(to left, var(--bg-elev), transparent);
  pointer-events: none;
  z-index: 4;
}

.tabs {
  position: relative;
  display: flex;
  align-items: center;
  flex: 0 1 auto;
  min-width: 0;
  height: 28px;
  gap: 3px;
  padding: 2px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg-hover) 65%, transparent);
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-x;
}
.tabs::-webkit-scrollbar { display: none; }

.tab-jelly-pill {
  position: absolute;
  top: 2px;
  left: 0;
  height: 24px;
  border-radius: 8px;
  background: var(--bg);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08), 0 0 0 1px var(--glass-border, var(--border));
  pointer-events: none;
  z-index: 1;
  opacity: 0;
  will-change: transform, width;
}
:root[data-theme='dark'] .tab-jelly-pill,
:root[data-theme='night'] .tab-jelly-pill,
:root[data-theme='catppuccin-mocha'] .tab-jelly-pill,
:root[data-theme='forest'] .tab-jelly-pill,
:root[data-theme='dracula'] .tab-jelly-pill,
:root[data-theme='nord'] .tab-jelly-pill,
:root[data-theme='solarized-dark'] .tab-jelly-pill,
:root[data-theme='monokai'] .tab-jelly-pill,
:root[data-theme='one-dark'] .tab-jelly-pill,
:root[data-theme='tokyo-night'] .tab-jelly-pill,
:root[data-theme='gruvbox-dark'] .tab-jelly-pill,
:root[data-theme='rose-pine'] .tab-jelly-pill,
:root[data-theme='everforest-dark'] .tab-jelly-pill,
:root[data-theme='kanagawa'] .tab-jelly-pill,
:root[data-theme='frost-blue'] .tab-jelly-pill,
:root[data-theme='pure-black-oled'] .tab-jelly-pill {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.42), var(--glass-highlight, inset 0 1px 0 rgba(255, 255, 255, 0.08)), 0 0 0 1px rgba(255, 255, 255, 0.08);
}
.tab-jelly-pill.has-transition {
  transition:
    transform 0.36s cubic-bezier(0.28, 1.48, 0.56, 1),
    width 0.3s var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1)),
    opacity 0.14s ease;
}
.tab-jelly-pill.is-stretching {
  transform: var(--pill-x) scaleX(1.07) scaleY(0.91) !important;
}

.tab {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 190px;
  min-width: 74px;
  height: 24px;
  padding: 0 7px 0 11px;
  border-radius: 8px;
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  white-space: nowrap;
  position: relative;
  z-index: 2;
  transition: color 0.18s ease, transform 0.12s ease;
  touch-action: pan-x;
  animation: tabSlideUp 0.22s var(--ease-spring, ease) both;
}
.tab:active {
  transform: scale(0.96);
}
@keyframes tabSlideUp {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.tab:hover:not(.tab--active) {
  color: var(--text);
}

.tab--dragging {
  opacity: 0.35;
  transform: scale(0.98);
}

/* Drop indicator insertion lines */
.tab--drop-before::before {
  content: '';
  position: absolute;
  left: -3px;
  top: 4px;
  bottom: 4px;
  width: 2px;
  background: var(--accent);
  border-radius: 1px;
  box-shadow: 0 0 6px var(--accent);
  z-index: 10;
  pointer-events: none;
}
.tab--drop-after::after {
  content: '';
  position: absolute;
  right: -3px;
  top: 4px;
  bottom: 4px;
  width: 2px;
  background: var(--accent);
  border-radius: 1px;
  box-shadow: 0 0 6px var(--accent);
  z-index: 10;
  pointer-events: none;
}

.tabs:not(.is-pill-ready) .tab--active {
  background: var(--bg);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

.tab--active {
  background: transparent;
  color: var(--accent);
  font-weight: 600;
  box-shadow: none;
}

/* Pinned tab: compact capsule pill with subtle accent tint and pin glyph */
.tab--pinned {
  min-width: 56px;
  max-width: 148px;
  padding: 0 8px 0 6px;
  gap: 4px;
}
.tab--pinned:not(.tab--active) {
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  color: var(--text);
}
.tab--pinned:not(.tab--active):hover {
  background: color-mix(in srgb, var(--accent) 13%, transparent);
}
.tab__pin-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  transition: transform 0.15s ease, background 0.15s ease, opacity 0.15s ease;
}
.tab__pin-btn:hover {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  transform: scale(1.1) rotate(-14deg);
}
.tab__pin-glyph {
  font-size: 11px;
  line-height: 1;
  display: inline-block;
}
/* Keep dirty dot visible even on hover for pinned tabs since there is no close button */
.tab--pinned.tab--dirty:hover .tab__dirty-dot {
  opacity: 1;
  transform: scale(1);
}

.tab__ripple-layer {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
  z-index: 0;
}
:deep(.tab__ripple) {
  position: absolute;
  border-radius: 50%;
  background: var(--accent-soft);
  transform: scale(0);
  pointer-events: none;
  animation: tabRippleOut 0.42s var(--ease-liquid, cubic-bezier(0.22, 1, 0.36, 1)) forwards;
}
@keyframes tabRippleOut {
  to {
    transform: scale(2.8);
    opacity: 0;
  }
}

.tab__name {
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  letter-spacing: 0.01em;
  position: relative;
  z-index: 1;
}

/* Action area: dirty dot & close button with smooth hover morphing */
.tab__action {
  position: relative;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-left: 2px;
}

.tab__dirty-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  transition: opacity 0.15s ease, transform 0.15s ease;
  pointer-events: none;
  animation: tabDirtyPulse 2.2s ease-in-out infinite;
}
@keyframes tabDirtyPulse {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 45%, transparent); }
  50% { box-shadow: 0 0 0 3px transparent; }
}

.tab__close-btn {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: 50%;
  color: var(--text-faint);
  cursor: pointer;
  padding: 0;
  opacity: 0;
  transform: scale(0.8);
  transition: opacity 0.15s ease, transform 0.15s ease, background 0.15s ease, color 0.15s ease;
}

/* Active tab or hovered tab reveals close button */
.tab:hover .tab__close-btn,
.tab--active .tab__close-btn {
  opacity: 1;
  transform: scale(1);
}

/* When dirty, hide the dot on hover so close button takes over */
.tab:hover .tab__dirty-dot {
  opacity: 0;
  transform: scale(0.5);
}

/* When dirty and not hovered, keep close button invisible so dot displays */
.tab--dirty:not(:hover) .tab__close-btn {
  opacity: 0;
  transform: scale(0.8);
  pointer-events: none;
}

.tab__close-btn:hover {
  background: rgba(0, 0, 0, 0.08);
  color: var(--text);
}

:root[data-theme='dark'] .tab__close-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: var(--text);
}

/* New tab button attached directly to tabs */
.tabbar__new {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  margin-left: 0;
  flex-shrink: 0;
  transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease, transform 0.12s ease;
}

.tabbar__new svg,
.tabbar__close-pane svg {
  flex-shrink: 0;
}

.tabbar__new:hover {
  background: var(--bg-hover);
  border-color: var(--glass-border, var(--border));
  color: var(--text);
}

.tabbar__new:active {
  transform: scale(0.92);
}

.tabbar__trailing {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  margin-left: 2px;
}

.tabbar__close-pane {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  margin: 0 2px;
  flex-shrink: 0;
  transition: background 0.15s ease, color 0.15s ease;
}

.tabbar__close-pane:hover {
  background: rgba(239, 68, 68, 0.15);
  color: #ef4444;
}

/* Context menu */
.ctx-menu {
  position: fixed;
  z-index: var(--z-pop);
  background: color-mix(in srgb, var(--bg-elev) 96%, transparent);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 4px;
  min-width: 184px;
  width: 196px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14), 0 1px 4px rgba(15, 23, 42, 0.06);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
}
.ctx-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 26px;
  min-height: 26px;
  padding: 3px 8px;
  text-align: left;
  font-size: 12px;
  line-height: 1.25;
  color: var(--text);
  background: none;
  border: none;
  border-radius: 5px;
  box-sizing: border-box;
  cursor: pointer;
  transition: background 0.1s ease, color 0.1s ease;
}
.ctx-item:hover:not(:disabled) {
  background: var(--accent-soft, var(--bg-hover));
  color: var(--accent);
}
.ctx-item:disabled {
  color: var(--text-faint);
  cursor: default;
}
.ctx-shortcut {
  font-size: 11px;
  color: var(--text-faint);
  margin-left: 10px;
  flex-shrink: 0;
}
.ctx-item--danger:hover:not(:disabled) {
  color: #ef4444;
  background: rgba(239, 68, 68, 0.1);
}
.ctx-item__label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ctx-item__icon {
  flex-shrink: 0;
  color: var(--text-muted);
  opacity: 0.85;
}
.ctx-item:hover:not(:disabled) .ctx-item__icon {
  color: currentColor;
  opacity: 1;
}
.ctx-item--accent {
  color: var(--accent);
  font-weight: 500;
}
.ctx-item--accent .ctx-shortcut {
  color: var(--accent);
  opacity: 0.78;
}
.ctx-sep {
  height: 1px;
  margin: 3px 4px;
  background: var(--border);
  opacity: 0.75;
}

/* Context menu animation */
.ctx-fade-enter-active,
.ctx-fade-leave-active {
  transition: opacity 0.16s ease, transform 0.18s var(--ease-spring, cubic-bezier(0.16, 1, 0.3, 1));
}
.ctx-fade-enter-from,
.ctx-fade-leave-to {
  opacity: 0;
  transform: scale(0.95) translateY(-4px);
}

/* Mobile & touch ergonomics (<640px, coarse pointer, or narrow-viewport) */
@media (max-width: 640px) {
  .pane-tabbar {
    height: 40px;
    padding: 0 6px;
  }
  .tabs {
    height: 34px;
    -webkit-overflow-scrolling: touch;
  }
  .tab-jelly-pill {
    height: 30px;
  }
  .tab {
    height: 30px;
    font-size: 13px;
    padding: 0 6px 0 10px;
    gap: 6px;
    max-width: 168px;
  }
  .tab:not(.tab--active) {
    padding: 0 10px;
  }
  .tab--pinned {
    min-width: 54px;
    max-width: 136px;
    padding: 0 8px 0 6px;
    gap: 4px;
  }
  .tab--pinned:not(.tab--active) {
    padding: 0 8px 0 6px;
  }
  .tab--pinned .tab__pin-btn {
    width: 20px;
    height: 20px;
  }
  .tab--pinned.tab--active .tab__action {
    width: 12px;
    height: 16px;
  }
  .tab--pinned.tab--active.tab--dirty .tab__dirty-dot {
    position: static;
    width: 6px;
    height: 6px;
  }
  .tab:not(.tab--active) .tab__close-btn {
    display: none;
    pointer-events: none;
  }
  .tab:not(.tab--active):not(.tab--dirty) .tab__action {
    display: none;
  }
  .tab--dirty:not(.tab--active) .tab__action {
    width: 10px;
    height: 16px;
  }
  .tab--active .tab__action {
    width: 24px;
    height: 24px;
    margin-left: 2px;
  }
  .tab--active .tab__close-btn,
  .tab--active.tab--dirty:not(:hover) .tab__close-btn {
    display: flex;
    width: 24px;
    height: 24px;
    opacity: 0.9;
    transform: scale(1);
    pointer-events: auto;
  }
  .tab--active.tab--dirty .tab__dirty-dot {
    position: absolute;
    top: 1px;
    right: 1px;
    width: 5px;
    height: 5px;
    opacity: 0.95;
  }
  .tab__close-btn svg {
    width: 11px;
    height: 11px;
  }
  .tabbar__new {
    min-width: 30px;
    min-height: 28px;
    width: 32px;
    height: 30px;
    margin-left: auto;
    position: relative;
    z-index: 5;
  }
}

@media (pointer: coarse) {
  .tab--active .tab__close-btn,
  .tab--active.tab--dirty:not(:hover) .tab__close-btn {
    opacity: 0.9;
    transform: scale(1);
    pointer-events: auto;
  }
  .tab--active.tab--dirty .tab__dirty-dot {
    position: absolute;
    top: 1px;
    right: 1px;
    width: 5px;
    height: 5px;
    opacity: 0.95;
  }
}
</style>

<style>
:root.narrow-viewport .pane-tabbar {
  height: 40px;
  padding: 0 6px;
}
:root.narrow-viewport .pane-tabbar .tabs {
  height: 34px;
  -webkit-overflow-scrolling: touch;
}
:root.narrow-viewport .pane-tabbar .tab-jelly-pill {
  height: 30px;
}
:root.narrow-viewport .pane-tabbar .tab {
  height: 30px;
  font-size: 13px;
  padding: 0 6px 0 10px;
  gap: 6px;
  max-width: 168px;
}
:root.narrow-viewport .pane-tabbar .tab:not(.tab--active) {
  padding: 0 10px;
}
:root.narrow-viewport .pane-tabbar .tab--pinned,
:root.narrow-viewport .pane-tabbar .tab--pinned:not(.tab--active) {
  min-width: 54px;
  max-width: 136px;
  padding: 0 8px 0 6px;
  gap: 4px;
}
:root.narrow-viewport .pane-tabbar .tab--pinned .tab__pin-btn {
  width: 20px;
  height: 20px;
}
:root.narrow-viewport .pane-tabbar .tab--pinned.tab--active .tab__action {
  width: 12px;
  height: 16px;
}
:root.narrow-viewport .pane-tabbar .tab--pinned.tab--active.tab--dirty .tab__dirty-dot {
  position: static;
  width: 6px;
  height: 6px;
}
:root.narrow-viewport .pane-tabbar .tab:not(.tab--active) .tab__close-btn {
  display: none;
  pointer-events: none;
}
:root.narrow-viewport .pane-tabbar .tab:not(.tab--active):not(.tab--dirty) .tab__action {
  display: none;
}
:root.narrow-viewport .pane-tabbar .tab--dirty:not(.tab--active) .tab__action {
  width: 10px;
  height: 16px;
}
:root.narrow-viewport .pane-tabbar .tab--active .tab__action {
  width: 24px;
  height: 24px;
  margin-left: 2px;
}
:root.narrow-viewport .pane-tabbar .tab--active .tab__close-btn,
:root.narrow-viewport .pane-tabbar .tab--active.tab--dirty:not(:hover) .tab__close-btn {
  display: flex;
  width: 24px;
  height: 24px;
  opacity: 0.9;
  transform: scale(1);
  pointer-events: auto;
}
:root.narrow-viewport .pane-tabbar .tab--active.tab--dirty .tab__dirty-dot {
  position: absolute;
  top: 1px;
  right: 1px;
  width: 5px;
  height: 5px;
  opacity: 0.95;
}
:root.narrow-viewport .pane-tabbar .tab__close-btn svg {
  width: 11px;
  height: 11px;
}
:root.narrow-viewport .pane-tabbar .tabbar__new {
  min-width: 30px;
  min-height: 28px;
  width: 32px;
  height: 30px;
  margin-left: auto;
  position: relative;
  z-index: 5;
}
</style>
