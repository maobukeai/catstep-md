<script setup lang="ts">
/**
 * Saved Views sidebar panel (F5).
 *
 * A collapsible "Views" section that lives in the left sidebar (below the file
 * tree). Lists persistent filtered views from `.solomd/views/*.yml` with an
 * icon swatch, name, and live match-count badge. The header '+' opens the
 * editor; rows open the filtered list, and a per-row context menu offers
 * edit / duplicate / delete. Rows drag-reorder, persisting `order` to disk.
 *
 * Rows are design-system DsListRow + DsChip; the header uses DsButton. The
 * context menu is a tokenized popover (no raw hex). Re-evaluates badges on
 * `solomd://index-updated` so counts stay live as notes change on disk.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useI18n } from '../i18n';
import { useWorkspaceStore } from '../stores/workspace';
import { useSavedViewsStore } from '../stores/savedViews';
import { useSavedViews } from '../composables/useSavedViews';
import { uniqueSlug, type ViewFile } from '../lib/viewFile';
import { DsButton, DsChip, DsListRow } from '../ui';

const { t } = useI18n();
const workspace = useWorkspaceStore();
const store = useSavedViewsStore();
const { openView, newView, editView } = useSavedViews();

const collapsed = ref(false);

// Bump on index updates so the match-count badges recompute.
const rev = ref(0);
const views = computed<ViewFile[]>(() => store.ordered);

function badge(view: ViewFile): number {
  void rev.value;
  try {
    return store.matchCount(view);
  } catch {
    return 0;
  }
}

function isActive(view: ViewFile): boolean {
  return store.activeSlug === view.slug;
}

function onRowClick(view: ViewFile) {
  openView(view.slug);
}

// ---- context menu ----------------------------------------------------------

interface Ctx { x: number; y: number; slug: string }
const ctx = ref<Ctx | null>(null);

function openCtx(e: MouseEvent, view: ViewFile) {
  e.preventDefault();
  e.stopPropagation();
  ctx.value = { x: e.clientX, y: e.clientY, slug: view.slug };
}
function closeCtx() { ctx.value = null; }

function onEdit(slug: string) {
  closeCtx();
  editView(slug);
}

async function onDuplicate(slug: string) {
  closeCtx();
  const src = store.views.find((v) => v.slug === slug);
  if (!src) return;
  const taken = new Set(store.views.map((v) => v.slug));
  const copy: ViewFile = {
    ...JSON.parse(JSON.stringify(src)),
    slug: uniqueSlug(src.slug, taken),
    name: `${src.name} copy`,
    order: store.views.length,
  };
  await store.save(copy);
}

async function onDelete(slug: string) {
  closeCtx();
  const view = store.views.find((v) => v.slug === slug);
  if (!view) return;
  const ok = window.confirm(t('views.deleteConfirm', { name: view.name }));
  if (!ok) return;
  await store.remove(view.slug);
}

// ---- drag reorder ----------------------------------------------------------

const dragSlug = ref<string | null>(null);
const overSlug = ref<string | null>(null);

function onDragStart(slug: string, e: DragEvent) {
  dragSlug.value = slug;
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
}
function onDragOver(slug: string, e: DragEvent) {
  e.preventDefault();
  overSlug.value = slug;
}
async function onDrop(targetSlug: string) {
  const from = dragSlug.value;
  dragSlug.value = null;
  overSlug.value = null;
  if (!from || from === targetSlug) return;
  const order = views.value.map((v) => v.slug);
  const fromIdx = order.indexOf(from);
  const toIdx = order.indexOf(targetSlug);
  if (fromIdx < 0 || toIdx < 0) return;
  order.splice(fromIdx, 1);
  order.splice(toIdx, 0, from);
  await store.reorder(order);
}
function onDragEnd() {
  dragSlug.value = null;
  overSlug.value = null;
}

// ---- lifecycle -------------------------------------------------------------

// Keep the store pointed at the active workspace folder (mirrors workspaceIndex).
watch(
  () => workspace.currentFolder,
  (folder) => { void store.setFolder(folder); },
  { immediate: true },
);

let unlistenIndex: UnlistenFn | null = null;
function onWindowClick() { if (ctx.value) closeCtx(); }

// Scheme 1 — Jelly Droplet Sliding Active Bar & Dot for Saved Views
const listRef = ref<HTMLUListElement | null>(null);
const viewSlider = ref({
  top: 0,
  left: 0,
  width: 0,
  height: 0,
  dotX: 0,
  dotY: 0,
  visible: false,
  ready: false,
});
const viewDotStretching = ref(false);
let viewDotTimer: ReturnType<typeof setTimeout> | null = null;
let lastActiveSlug = '';
let listResizeObserver: ResizeObserver | null = null;

const viewSliderStyle = computed(() => ({
  transform: `translate3d(${viewSlider.value.left}px, ${viewSlider.value.top}px, 0)`,
  width: `${viewSlider.value.width}px`,
  height: `${viewSlider.value.height}px`,
}));

const viewDotStyle = computed(() => ({
  transform: `translate3d(${viewSlider.value.dotX}px, ${viewSlider.value.dotY}px, 0)`,
}));

function syncViewSlider(triggerDroplet = false) {
  const list = listRef.value;
  const activeEl = list?.querySelector('.vpanel__li--active') as HTMLElement | null;
  if (!list || !activeEl || collapsed.value) {
    viewSlider.value.visible = false;
    viewSlider.value.ready = false;
    return;
  }
  const listRect = list.getBoundingClientRect();
  const elRect = activeEl.getBoundingClientRect();
  if (elRect.height <= 0 || elRect.width <= 0) {
    viewSlider.value.visible = false;
    viewSlider.value.ready = false;
    return;
  }
  const wasReady = viewSlider.value.ready;
  const top = elRect.top - listRect.top;
  const left = elRect.left - listRect.left;
  const width = elRect.width;
  const height = elRect.height;

  viewSlider.value.top = top;
  viewSlider.value.left = left;
  viewSlider.value.width = width;
  viewSlider.value.height = height;
  viewSlider.value.dotX = left + 3;
  viewSlider.value.dotY = top + (height - 5) / 2;
  viewSlider.value.visible = true;

  if (!wasReady) {
    requestAnimationFrame(() => {
      viewSlider.value.ready = true;
    });
    return;
  }

  if (triggerDroplet) {
    viewDotStretching.value = false;
    if (viewDotTimer) clearTimeout(viewDotTimer);
    requestAnimationFrame(() => {
      viewDotStretching.value = true;
      viewDotTimer = setTimeout(() => {
        viewDotStretching.value = false;
        viewDotTimer = null;
      }, 400);
    });
  }
}

watch(
  () => store.activeSlug,
  (slug) => {
    const next = slug || '';
    const changed = !!next && !!lastActiveSlug && next !== lastActiveSlug;
    lastActiveSlug = next;
    void nextTick(() => syncViewSlider(changed));
  },
);

watch([views, collapsed], () => {
  void nextTick(() => syncViewSlider(false));
});

watch(listRef, (el) => {
  listResizeObserver?.disconnect();
  listResizeObserver = null;
  if (el && typeof ResizeObserver !== 'undefined') {
    listResizeObserver = new ResizeObserver(() => syncViewSlider(false));
    listResizeObserver.observe(el);
  }
  void nextTick(() => syncViewSlider(false));
});

onMounted(async () => {
  window.addEventListener('click', onWindowClick);
  lastActiveSlug = store.activeSlug || '';
  void nextTick(() => syncViewSlider(false));
  try {
    unlistenIndex = await listen('solomd://index-updated', () => { rev.value += 1; });
  } catch {}
});
onBeforeUnmount(() => {
  window.removeEventListener('click', onWindowClick);
  if (unlistenIndex) unlistenIndex();
  if (viewDotTimer) clearTimeout(viewDotTimer);
  listResizeObserver?.disconnect();
});
</script>

<template>
  <aside class="vpanel">
    <div class="vpanel__header">
      <button class="vpanel__title-btn" type="button" @click="collapsed = !collapsed">
        <span class="vpanel__caret" :class="{ 'is-open': !collapsed }" aria-hidden="true">▸</span>
        <span>{{ t('views.heading') }}</span>
      </button>
      <DsButton
        variant="ghost"
        size="sm"
        :disabled="!workspace.currentFolder"
        :title="t('views.newViewTitle')"
        @click="newView"
      >＋</DsButton>
    </div>

    <Transition name="vpanel-fade">
      <div v-if="!collapsed" class="vpanel__body">
      <div v-if="!workspace.currentFolder" class="vpanel__empty">{{ t('views.openFolder') }}</div>
      <div v-else-if="views.length === 0" class="vpanel__empty">
        <div>{{ t('views.empty') }}</div>
        <div class="vpanel__empty-hint">{{ t('views.emptyHint') }}</div>
      </div>
      <ul
        v-else
        ref="listRef"
        class="vpanel__list"
        :class="{ 'vpanel__list--sliding': viewSlider.visible }"
      >
        <li
          v-show="viewSlider.visible"
          class="vpanel__active-slider"
          :class="{ 'is-ready': viewSlider.ready }"
          :style="viewSliderStyle"
          role="presentation"
          aria-hidden="true"
        />
        <li
          v-show="viewSlider.visible"
          class="vpanel__dot-slider"
          :class="{ 'is-ready': viewSlider.ready, 'is-stretching-y': viewDotStretching }"
          :style="viewDotStyle"
          role="presentation"
          aria-hidden="true"
        >
          <span class="vpanel__dot-slider-inner" />
        </li>
        <li
          v-for="view in views"
          :key="view.slug"
          class="vpanel__li"
          :class="{ 'vpanel__li--over': overSlug === view.slug, 'vpanel__li--active': isActive(view) }"
          draggable="true"
          @dragstart="onDragStart(view.slug, $event)"
          @dragover="onDragOver(view.slug, $event)"
          @drop="onDrop(view.slug)"
          @dragend="onDragEnd"
          @contextmenu="openCtx($event, view)"
        >
          <DsListRow
            :active="isActive(view)"
            :title="view.name"
            @click="onRowClick(view)"
          >
            <template #leading>
              <span
                class="vpanel__swatch"
                :style="view.color ? { color: view.color } : undefined"
              >{{ view.icon || '🔖' }}</span>
            </template>
            <span class="vpanel__name">{{ view.name }}</span>
            <template #trailing>
              <DsChip size="sm">{{ badge(view) }}</DsChip>
            </template>
          </DsListRow>
        </li>
      </ul>
      </div>
    </Transition>

    <Transition name="vpanel-ctx">
      <div
        v-if="ctx"
        class="vpanel__ctx"
        :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }"
        @click.stop
      >
        <button class="vpanel__ctx-item" type="button" @click="onEdit(ctx.slug)">
          ✎ {{ t('views.edit') }}
        </button>
        <button class="vpanel__ctx-item" type="button" @click="onDuplicate(ctx.slug)">
          ⧉ {{ t('views.duplicate') }}
        </button>
        <div class="vpanel__ctx-sep"></div>
        <button
          class="vpanel__ctx-item vpanel__ctx-item--danger"
          type="button"
          @click="onDelete(ctx.slug)"
        >🗑 {{ t('views.delete') }}</button>
      </div>
    </Transition>
  </aside>
</template>

<style scoped>
.vpanel {
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  background: transparent;
  user-select: none;
  display: flex;
  flex-direction: column;
  max-height: 40%;
}
.vpanel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--sp-2) var(--sp-4);
  color: var(--text-muted);
}
.vpanel__title-btn {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  background: transparent;
  border: 0;
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}
.vpanel__caret {
  display: inline-block;
  font-size: 9px;
  color: var(--text-faint);
  transition: transform 0.22s var(--ease-spring, ease);
}
.vpanel__caret.is-open {
  transform: rotate(90deg);
}
.vpanel-fade-enter-active,
.vpanel-fade-leave-active {
  transition: opacity 0.18s ease, transform 0.2s var(--ease-liquid, ease);
}
.vpanel-fade-enter-from,
.vpanel-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
.vpanel__body { overflow-y: auto; padding: 0 var(--sp-2) var(--sp-2); }
.vpanel__empty {
  padding: var(--sp-3) var(--sp-3);
  font-size: 12px;
  color: var(--text-faint);
}
.vpanel__empty-hint {
  margin-top: var(--sp-1);
  font-size: 11px;
  color: var(--text-faint);
}
.vpanel__list {
  position: relative;
  list-style: none;
  margin: 0;
  padding: 0;
}
.vpanel__active-slider {
  position: absolute;
  top: 0;
  left: 0;
  list-style: none;
  border-radius: var(--r-sm);
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  pointer-events: none;
  z-index: 0;
}
.vpanel__active-slider.is-ready {
  transition:
    transform 0.36s cubic-bezier(0.34, 1.48, 0.64, 1),
    height 0.36s cubic-bezier(0.34, 1.48, 0.64, 1),
    width 0.36s cubic-bezier(0.34, 1.48, 0.64, 1);
}
.vpanel__dot-slider {
  position: absolute;
  top: 0;
  left: 0;
  list-style: none;
  width: 5px;
  height: 5px;
  pointer-events: none;
  z-index: 2;
}
.vpanel__dot-slider.is-ready {
  transition: transform 0.38s cubic-bezier(0.34, 1.62, 0.64, 1);
}
.vpanel__dot-slider-inner {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
  transform-origin: center center;
}
@keyframes vpanelDropletY {
  0% { transform: scaleY(1) scaleX(1); }
  35% { transform: scaleY(2.1) scaleX(0.68); }
  74% { transform: scaleY(0.82) scaleX(1.14); }
  100% { transform: scaleY(1) scaleX(1); }
}
.vpanel__dot-slider.is-stretching-y .vpanel__dot-slider-inner {
  animation: vpanelDropletY 0.38s ease-out;
}
.vpanel__li {
  position: relative;
  z-index: 1;
  border-radius: var(--r-sm);
}
.vpanel__list--sliding .vpanel__li--active :deep(.ds-list-row) {
  background: transparent;
}
@media (prefers-reduced-motion: reduce) {
  .vpanel__active-slider.is-ready,
  .vpanel__dot-slider.is-ready {
    transition: none;
  }
  .vpanel__dot-slider.is-stretching-y .vpanel__dot-slider-inner {
    animation: none;
  }
}
.vpanel__li--over {
  outline: 1px dashed var(--accent);
  outline-offset: -1px;
}
.vpanel__swatch {
  width: 16px;
  text-align: center;
  flex-shrink: 0;
  font-size: 12px;
}
.vpanel__name {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vpanel__ctx {
  position: fixed;
  z-index: var(--z-pop);
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(20px) saturate(170%);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 10px;
  box-shadow: var(--glass-shadow-pop, var(--sh-pop)), var(--glass-highlight);
  padding: 5px;
  min-width: 160px;
  font-size: 12.5px;
}
.vpanel__ctx-item {
  display: block;
  width: 100%;
  text-align: left;
  padding: 6px 10px;
  border-radius: 6px;
  background: transparent;
  border: none;
  color: var(--text);
  cursor: pointer;
  font: inherit;
  transition: background 0.12s ease, color 0.12s ease;
}
.vpanel__ctx-item:hover {
  background: var(--accent-soft, var(--bg-hover));
  color: var(--accent);
}
.vpanel__ctx-item--danger { color: var(--danger); }
.vpanel__ctx-item--danger:hover {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
}
.vpanel__ctx-sep { height: 1px; background: var(--glass-border, var(--border)); margin: 4px 6px; }
.vpanel-ctx-enter-active,
.vpanel-ctx-leave-active {
  transition: opacity 0.15s ease, transform 0.17s var(--ease-spring, ease);
}
.vpanel-ctx-enter-from,
.vpanel-ctx-leave-to {
  opacity: 0;
  transform: scale(0.95) translateY(-4px);
}
</style>
