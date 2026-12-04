<script setup lang="ts">
/**
 * MobileOutlineSheet.vue
 *
 * Modern native iOS / Android style bottom sheet for document outline navigation.
 * Features elegant typographic hierarchy, real-time reading position indicator,
 * clean empty state, smooth Vue Transitions, and responsive touch feedback.
 */
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useToastsStore } from '../stores/toasts';
import { extractOutline, type OutlineItem } from '../lib/markdown';
import { useI18n } from '../i18n';
import Icon from './Icons.vue';

const props = defineProps<{
  open: boolean;
  cursorLine?: number;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'goto', line: number): void;
}>();

const tabs = useTabsStore();
const toasts = useToastsStore();
const { t } = useI18n();
const searchQuery = ref('');
const bodyRef = ref<HTMLElement | null>(null);
const tocCopied = ref(false);
let tocCopiedTimer: ReturnType<typeof setTimeout> | null = null;

const activeTab = computed(() => tabs.activeTab);

const items = computed<OutlineItem[]>(() => {
  if (!activeTab.value || activeTab.value.language !== 'markdown') return [];
  return extractOutline(activeTab.value.content);
});

const filteredItems = computed<OutlineItem[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return items.value;
  return items.value.filter((it) => it.text.toLowerCase().includes(q));
});

const activeHeadingLine = computed<number>(() => {
  if (props.cursorLine == null || !items.value.length) return -1;
  let active = -1;
  for (const item of items.value) {
    if (item.line <= props.cursorLine) active = item.line;
    else break;
  }
  return active;
});

function buildMarkdownToc(list: OutlineItem[]): string {
  if (!list.length) return '';
  const minLevel = list.reduce((min, it) => Math.min(min, it.level), list[0].level);
  return list
    .map((it) => `${'  '.repeat(Math.max(0, it.level - minLevel))}- [${it.text}](#${it.slug})`)
    .join('\n');
}

async function copyTextToClipboard(text: string): Promise<boolean> {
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

async function copyToc() {
  if (!items.value.length) return;
  const toc = buildMarkdownToc(items.value);
  if (!toc) return;
  await copyTextToClipboard(toc);
  toasts.success(t('outline.tocCopied'));
  tocCopied.value = true;
  if (tocCopiedTimer) clearTimeout(tocCopiedTimer);
  tocCopiedTimer = setTimeout(() => {
    tocCopied.value = false;
    tocCopiedTimer = null;
  }, 1500);
}

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    await nextTick();
    requestAnimationFrame(() => {
      const el = bodyRef.value?.querySelector('.mobile-outline-sheet__item.is-active') as HTMLElement | null;
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  },
);

const dragOffsetY = ref(0);
const isDragging = ref(false);
let startPointerY = 0;
let hasDragged = false;
let capturedEl: HTMLElement | null = null;

function onHandlePointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  isDragging.value = true;
  hasDragged = false;
  startPointerY = e.clientY;
  dragOffsetY.value = 0;
  capturedEl = e.currentTarget as HTMLElement;
  try {
    capturedEl?.setPointerCapture?.(e.pointerId);
  } catch {}
  window.addEventListener('pointermove', onHandlePointerMove);
  window.addEventListener('pointerup', onHandlePointerUp);
  window.addEventListener('pointercancel', onHandlePointerUp);
}

function onHandlePointerMove(e: PointerEvent) {
  if (!isDragging.value) return;
  const deltaY = e.clientY - startPointerY;
  if (Math.abs(deltaY) > 6) {
    hasDragged = true;
  }
  dragOffsetY.value = deltaY > 0 ? deltaY : 0;
}

function onHandlePointerUp(e: PointerEvent) {
  if (!isDragging.value) return;
  isDragging.value = false;
  if (capturedEl) {
    try {
      if (capturedEl.hasPointerCapture(e.pointerId)) {
        capturedEl.releasePointerCapture(e.pointerId);
      }
    } catch {}
    capturedEl = null;
  }
  window.removeEventListener('pointermove', onHandlePointerMove);
  window.removeEventListener('pointerup', onHandlePointerUp);
  window.removeEventListener('pointercancel', onHandlePointerUp);

  const shouldClose = dragOffsetY.value > 60;
  if (shouldClose) {
    emit('close');
  }
  dragOffsetY.value = 0;
  setTimeout(() => {
    hasDragged = false;
  }, 50);
}

function onDragZoneClick() {
  if (hasDragged) return;
  emit('close');
}

onBeforeUnmount(() => {
  if (capturedEl) {
    capturedEl = null;
  }
  if (tocCopiedTimer) clearTimeout(tocCopiedTimer);
  window.removeEventListener('pointermove', onHandlePointerMove);
  window.removeEventListener('pointerup', onHandlePointerUp);
  window.removeEventListener('pointercancel', onHandlePointerUp);
});

function onSelect(line: number) {
  emit('goto', line);
  emit('close');
}
</script>

<template>
  <Teleport to="body">
    <Transition name="outline-fade">
      <div
        v-if="open"
        class="mobile-outline-sheet-backdrop"
        @click="emit('close')"
        aria-hidden="true"
      />
    </Transition>
    <Transition name="outline-slide">
      <aside
        v-if="open"
        class="mobile-outline-sheet"
        :class="{ 'is-empty': !items.length }"
        :style="{
          transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
          transition: isDragging ? 'none' : undefined,
        }"
        role="dialog"
        aria-modal="true"
        :aria-label="t('toolbar.outline')"
      >
        <!-- Top drag handle / tap to close -->
        <div
          class="mobile-outline-sheet__drag-zone"
          @click="onDragZoneClick"
          @pointerdown="onHandlePointerDown"
          :title="t('mobileUi.tapToDismiss')"
        >
          <div class="mobile-outline-sheet__pill"></div>
        </div>

        <!-- Header: Icon + Title + Count badge + Close button -->
        <div class="mobile-outline-sheet__header">
          <div class="mobile-outline-sheet__title-wrap">
            <span class="mobile-outline-sheet__title-icon">
              <Icon name="outline" :size="16" />
            </span>
            <span class="mobile-outline-sheet__title-text">
              {{ t('toolbar.outline') }}
            </span>
            <span v-if="items.length" class="mobile-outline-sheet__count-badge">
              {{ t('mobileUi.outlineSections', { n: items.length }) }}
            </span>
          </div>

          <div class="mobile-outline-sheet__header-actions">
            <button
              v-if="items.length"
              class="mobile-outline-sheet__action-btn"
              :class="{ 'is-copied': tocCopied }"
              type="button"
              :title="t('outline.copyToc')"
              :aria-label="t('outline.copyToc')"
              @click="copyToc"
            >
              <svg v-if="tocCopied" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="3 8.5 6.5 12 13 4.5" />
              </svg>
              <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <rect x="5.5" y="5.5" width="8" height="8.5" rx="1.5" />
                <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 12h1.5" />
              </svg>
            </button>

            <button
              class="mobile-outline-sheet__close-btn"
              type="button"
              @click="emit('close')"
              :aria-label="t('common.close')"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        <!-- Search filter box: only shown when >= 6 headings in long documents -->
        <div v-if="items.length >= 6" class="mobile-outline-sheet__search-box">
          <span class="mobile-outline-sheet__search-icon" aria-hidden="true">
            <Icon name="search" :size="13" />
          </span>
          <input
            v-model="searchQuery"
            type="text"
            class="mobile-outline-sheet__search-input"
            :placeholder="t('mobileUi.outlineFilterPlaceholder')"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="mobile-outline-sheet__search-clear"
            @click="searchQuery = ''"
            :aria-label="t('outline.clearFilter')"
          >
            <svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
              <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
            </svg>
          </button>
        </div>

        <!-- Outline content area -->
        <div ref="bodyRef" class="mobile-outline-sheet__body">
          <!-- Empty state: clean, minimal, elegant -->
          <div v-if="!items.length" class="mobile-outline-sheet__empty">
            <div class="mobile-outline-sheet__empty-icon-wrap">
              <Icon name="outline" :size="24" />
            </div>
            <span class="mobile-outline-sheet__empty-title">
              {{ t('mobileUi.outlineEmptyTitle') }}
            </span>
            <span class="mobile-outline-sheet__empty-desc">
              {{ t('mobileUi.outlineEmptyDesc') }}
            </span>
          </div>

          <!-- Filter no matches -->
          <div v-else-if="!filteredItems.length" class="mobile-outline-sheet__empty">
            <span class="mobile-outline-sheet__empty-title">
              {{ t('mobileUi.outlineNoMatch', { q: searchQuery }) }}
            </span>
          </div>

          <!-- Heading list with typographic hierarchy -->
          <ul v-else class="mobile-outline-sheet__list">
            <li
              v-for="item in filteredItems"
              :key="item.line"
              class="mobile-outline-sheet__item"
              :class="[
                `mobile-outline-sheet__item--lvl-${item.level}`,
                { 'is-active': activeHeadingLine === item.line }
              ]"
              :title="item.text"
              @click="onSelect(item.line)"
            >
              <!-- Soft H1-H6 level badge -->
              <span
                class="mobile-outline-sheet__lvl-badge"
                :class="`mobile-outline-sheet__lvl-badge--lvl-${item.level}`"
                aria-hidden="true"
              >H{{ item.level }}</span>

              <!-- Heading title -->
              <span class="mobile-outline-sheet__item-title">{{ item.text }}</span>
            </li>
          </ul>
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>

<style scoped>
.mobile-outline-sheet-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  z-index: 100;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.mobile-outline-sheet {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  max-height: 72vh;
  min-height: 180px;
  background:
    radial-gradient(ellipse 80% 34% at 50% 0%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 72%),
    color-mix(in srgb, var(--bg-elev) 88%, var(--bg));
  border-top: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  border-top-left-radius: 24px;
  border-top-right-radius: 24px;
  box-shadow: 0 -14px 44px rgba(0, 0, 0, 0.24);
  z-index: 101;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  backdrop-filter: blur(26px) saturate(175%);
  -webkit-backdrop-filter: blur(26px) saturate(175%);
  padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--android-safe-bottom, 0px));
}

.mobile-outline-sheet.is-empty {
  min-height: auto;
}

.mobile-outline-sheet__drag-zone {
  width: 100%;
  display: flex;
  justify-content: center;
  padding-top: 10px;
  padding-bottom: 6px;
  cursor: grab;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
}

.mobile-outline-sheet__pill {
  width: 38px;
  height: 4.5px;
  background: color-mix(in srgb, var(--border) 90%, var(--text));
  opacity: 0.45;
  border-radius: 999px;
  transition: opacity 0.15s ease;
}

.mobile-outline-sheet__drag-zone:active .mobile-outline-sheet__pill {
  opacity: 0.8;
}

.mobile-outline-sheet__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 16px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}

.mobile-outline-sheet__title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mobile-outline-sheet__title-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--accent);
}

.mobile-outline-sheet__title-text {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  letter-spacing: -0.01em;
}

.mobile-outline-sheet__count-badge {
  font-size: 10.5px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}

.mobile-outline-sheet__header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mobile-outline-sheet__action-btn {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  background: var(--bg-hover);
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.14s ease;
  -webkit-tap-highlight-color: transparent;
  padding: 0;
}

.mobile-outline-sheet__action-btn:active {
  background: var(--border);
  color: var(--text);
  transform: scale(0.92);
}

.mobile-outline-sheet__action-btn.is-copied {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent) 42%, transparent);
  color: var(--accent);
}

.mobile-outline-sheet__close-btn {
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: none;
  background: var(--bg-hover);
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.12s ease;
  -webkit-tap-highlight-color: transparent;
  padding: 0;
}

.mobile-outline-sheet__close-btn:active {
  background: var(--border);
  color: var(--text);
  transform: scale(0.92);
}

.mobile-outline-sheet__search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 10px 14px 2px;
  padding: 0 10px;
  height: 34px;
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.mobile-outline-sheet__search-box:focus-within {
  border-color: color-mix(in srgb, var(--accent) 65%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);
}

.mobile-outline-sheet__search-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  flex-shrink: 0;
}

.mobile-outline-sheet__search-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  font-size: 12.5px;
  color: var(--text);
}

.mobile-outline-sheet__search-input::placeholder {
  color: var(--text-faint);
}

.mobile-outline-sheet__search-clear {
  background: transparent;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 11px;
  padding: 2px 4px;
}

.mobile-outline-sheet__body {
  flex: 1;
  overflow-y: auto;
  padding: 8px 12px 20px;
  -webkit-overflow-scrolling: touch;
}

/* Empty state */
.mobile-outline-sheet__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 16px 20px;
  color: var(--text-muted);
  text-align: center;
}

.mobile-outline-sheet__empty-icon-wrap {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 10px;
}

.mobile-outline-sheet__empty-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  margin-bottom: 4px;
}

.mobile-outline-sheet__empty-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  max-width: 250px;
  line-height: 1.5;
}

/* Outline list */
.mobile-outline-sheet__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.mobile-outline-sheet__item {
  position: relative;
  display: flex;
  align-items: flex-start;
  min-width: 0;
  min-height: 36px;
  padding: 8px 10px;
  border-radius: 9px;
  cursor: pointer;
  transition: background 0.12s ease, transform 0.08s ease;
  -webkit-tap-highlight-color: transparent;
  user-select: none;
}

.mobile-outline-sheet__item:active {
  background: var(--bg-hover);
  transform: scale(0.99);
}

/* Typographic hierarchy */
.mobile-outline-sheet__item--lvl-1 {
  padding-left: 10px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  margin-top: 2px;
}

.mobile-outline-sheet__item--lvl-2 {
  padding-left: 20px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}

.mobile-outline-sheet__item--lvl-3 {
  padding-left: 30px;
  font-size: 12.5px;
  font-weight: 400;
  color: var(--text-muted);
}

.mobile-outline-sheet__item--lvl-4 {
  padding-left: 40px;
  font-size: 12px;
  font-weight: 400;
  color: var(--text-faint);
}

.mobile-outline-sheet__item--lvl-5 {
  padding-left: 48px;
  font-size: 11.5px;
  font-weight: 400;
  color: var(--text-faint);
}

.mobile-outline-sheet__item--lvl-6 {
  padding-left: 56px;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-faint);
}

/* Soft H1-H6 level badges */
.mobile-outline-sheet__lvl-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  min-width: 22px;
  height: 17px;
  padding: 0 4px;
  margin-top: 2px;
  margin-right: 8px;
  border-radius: 5px;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  line-height: 1;
  background: color-mix(in srgb, var(--bg-hover) 88%, transparent);
  color: var(--text-muted);
  border: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
}

.mobile-outline-sheet__lvl-badge--lvl-1 {
  background: color-mix(in srgb, var(--accent) 13%, transparent);
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 28%, transparent);
}

.mobile-outline-sheet__lvl-badge--lvl-2 {
  background: color-mix(in srgb, var(--accent) 8%, var(--bg-hover));
  color: var(--text);
}

.mobile-outline-sheet__lvl-badge--lvl-3,
.mobile-outline-sheet__lvl-badge--lvl-4,
.mobile-outline-sheet__lvl-badge--lvl-5,
.mobile-outline-sheet__lvl-badge--lvl-6 {
  color: var(--text-faint);
}

/* Active reading state */
.mobile-outline-sheet__item.is-active {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
  font-weight: 600;
}

.mobile-outline-sheet__item.is-active::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 16px;
  border-radius: 2px;
  background: var(--accent);
}

.mobile-outline-sheet__item.is-active .mobile-outline-sheet__lvl-badge {
  background: var(--accent);
  color: var(--accent-fg, #ffffff);
  border-color: transparent;
}

.mobile-outline-sheet__item-title {
  display: block;
  flex: 1;
  min-width: 0;
  white-space: normal;
  word-break: break-word;
  overflow-wrap: break-word;
  line-height: 1.4;
}

/* Smooth Vue enter/leave transitions */
.outline-fade-enter-active,
.outline-fade-leave-active {
  transition: opacity 0.22s ease;
}

.outline-fade-enter-from,
.outline-fade-leave-to {
  opacity: 0;
}

.outline-slide-enter-active {
  transition: transform 0.26s cubic-bezier(0.16, 1, 0.3, 1);
}

.outline-slide-leave-active {
  transition: transform 0.2s cubic-bezier(0.4, 0, 1, 1);
}

.outline-slide-enter-from,
.outline-slide-leave-to {
  transform: translateY(100%);
}
</style>
