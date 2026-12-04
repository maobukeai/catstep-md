<script setup lang="ts">
/**
 * v2.4 — Public reading mode (Zen Reader Mode).
 *
 * Maximally clean single-doc preview with an aurora glassmorphic quick-action
 * toolbar (outline, search, font sizing, reading progress, return to edit),
 * unified reading↔edit position sync, and platform-aware bottom hint.
 *
 * Reuses `Preview.vue`'s renderer via the `skin: 'reading'` prop.
 */
import { computed, onMounted, onBeforeUnmount, nextTick, ref, watch } from 'vue';
import Preview from './Preview.vue';
import Icon from './Icons.vue';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useTilesStore } from '../stores/tiles';
import { useViewport } from '../composables/useViewport';
import { extractOutline, type OutlineItem } from '../lib/markdown';
import { useI18n } from '../i18n';

const props = defineProps<{
  cursorLine?: number;
}>();

const emit = defineEmits<{
  (e: 'cursor', line: number, col: number): void;
  (e: 'goto', line: number): void;
}>();

const tabs = useTabsStore();
const settings = useSettingsStore();
const tiles = useTilesStore();
const { isNarrow } = useViewport();
const { t } = useI18n();

const tab = computed(() => tabs.activeTab);
const previewRef = ref<InstanceType<typeof Preview> | null>(null);
const readingProgress = ref(0);
const canScroll = ref(false);
const isScrolledDown = ref(false);
const tocPopoverOpen = ref(false);

const isCoarsePointer = ref(false);
let coarseMql: MediaQueryList | null = null;
function syncCoarsePointer() {
  isCoarsePointer.value = Boolean(coarseMql?.matches);
}

const isNarrowOrTouch = computed(() => {
  const hasNarrowClass =
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('narrow-viewport');
  return isNarrow.value || hasNarrowClass || isCoarsePointer.value;
});

const currentFontSize = computed(() => settings.fontSize || 14);
const canDecreaseFont = computed(() => currentFontSize.value > 10);
const canIncreaseFont = computed(() => currentFontSize.value < 28);

const isDesktopOutlineActive = computed(
  () =>
    !isNarrowOrTouch.value &&
    settings.showFileTree &&
    settings.leftSidebarTab === 'outline',
);

const outlineItems = computed<OutlineItem[]>(() => {
  if (!tab.value || tab.value.language !== 'markdown') return [];
  return extractOutline(tab.value.content || '');
});

function getPreviewHost(): HTMLElement | null {
  return document.querySelector('.reading-view .preview-host') as HTMLElement | null;
}

function updateReadingProgress(host?: HTMLElement | null) {
  const el = host ?? getPreviewHost();
  if (!el) {
    readingProgress.value = 0;
    canScroll.value = false;
    isScrolledDown.value = false;
    return;
  }
  const maxScroll = el.scrollHeight - el.clientHeight;
  canScroll.value = maxScroll > 2;
  readingProgress.value =
    maxScroll > 2 ? Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100)) : 0;
  isScrolledDown.value = el.scrollTop > 120;
}

function onOutlineGoto(e: Event) {
  const detail = (e as CustomEvent).detail;
  if (!detail) return;
  const line = detail.line;
  if (line && previewRef.value) {
    previewRef.value.scrollToLine(line, detail.smooth ?? true, detail.pulse ?? true);
  }
}

function getCurrentVisibleLine(): number {
  const nodes = document.querySelectorAll<HTMLElement>('.reading-view [data-source-line]');
  for (const node of Array.from(nodes)) {
    if (node.closest('section.footnotes')) continue;
    if (
      (node.tagName === 'UL' || node.tagName === 'OL' || node.tagName === 'BLOCKQUOTE') &&
      node.querySelector('[data-source-line]')
    ) {
      continue;
    }
    const rect = node.getBoundingClientRect();
    if (rect.bottom >= 70) {
      const n = parseInt(node.getAttribute('data-source-line') || '1', 10);
      if (!isNaN(n) && n >= 1) {
        return n;
      }
    }
  }
  return 1;
}

function dispatchTargetLine(targetLine: number, pulse = true) {
  emit('cursor', targetLine, 1);
  const dispatchGoto = () => {
    window.dispatchEvent(
      new CustomEvent('solomd:outline-goto', {
        detail: { line: targetLine, paneId: tiles.focusedPaneId, smooth: false, pulse },
      }),
    );
  };
  nextTick(dispatchGoto);
  setTimeout(dispatchGoto, 60);
}

let explicitExitLine: number | null = null;

function exitToLine(targetLine: number, pulse = true) {
  const safeLine = Number.isFinite(targetLine) && targetLine >= 1 ? Math.floor(targetLine) : 1;
  explicitExitLine = safeLine;
  tocPopoverOpen.value = false;
  if (tab.value) {
    const previewHost = getPreviewHost();
    tabs.setTabScroll(tab.value.id, safeLine, previewHost?.scrollTop ?? 0);
  }
  settings.exitReadingMode();
  dispatchTargetLine(safeLine, pulse);
}

function exit() {
  exitToLine(getCurrentVisibleLine(), true);
}

function openOutline() {
  const isNarrowViewport =
    isNarrow.value ||
    (typeof document !== 'undefined' &&
      document.documentElement.classList.contains('narrow-viewport'));
  if (isNarrowViewport) {
    tocPopoverOpen.value = false;
    window.dispatchEvent(new CustomEvent('solomd:open-mobile-outline'));
    return;
  }
  const isOverlayTablet =
    typeof document !== 'undefined' && Boolean(document.querySelector('.app--overlay'));
  if (isOverlayTablet) {
    tocPopoverOpen.value = !tocPopoverOpen.value;
    return;
  }
  if (settings.showFileTree && settings.leftSidebarTab === 'outline') {
    settings.toggleFileTree();
  } else {
    settings.setLeftSidebarTab('outline');
  }
}

function onTocPopoverSelect(line: number) {
  tocPopoverOpen.value = false;
  previewRef.value?.scrollToLine(line, true, true);
  emit('cursor', line, 1);
  emit('goto', line);
}

function decreaseFontSize() {
  if (!canDecreaseFont.value) return;
  settings.setFontSize(currentFontSize.value - 1);
}

function increaseFontSize() {
  if (!canIncreaseFont.value) return;
  settings.setFontSize(currentFontSize.value + 1);
}

function onDocDblClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (
    target.closest(
      'button, [role="button"], a, input, select, textarea, summary, img, .mermaid-block, .plantuml-block, .whiteboard-block, .reading-view__controls, .reading-view__toc-popover, .reading-view__footer-hint, .ps-bar',
    )
  ) {
    return;
  }
  const blockEl = target.closest('[data-source-line]') as HTMLElement | null;
  const lineAttr = blockEl?.getAttribute('data-source-line');
  const parsed = lineAttr ? parseInt(lineAttr, 10) : NaN;
  const targetLine = !isNaN(parsed) && parsed >= 1 ? parsed : getCurrentVisibleLine();
  exitToLine(targetLine, true);
}

function onDocKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape' && tocPopoverOpen.value) {
    e.preventDefault();
    tocPopoverOpen.value = false;
    return;
  }
  if (e.key === 'Escape' || e.key === 'Enter') {
    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      (activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT' ||
        activeEl.isContentEditable ||
        (e.key === 'Enter' &&
          (activeEl.tagName === 'A' || activeEl.tagName === 'BUTTON' || activeEl.tagName === 'SUMMARY')))
    ) {
      return;
    }
    if (
      document.querySelector(
        '.command-palette, .quick-switcher, .settings-modal, .dialog-backdrop, .modal, .dropdown__menu, [role="dialog"]',
      )
    ) {
      return;
    }
    e.preventDefault();
    exitToLine(getCurrentVisibleLine(), true);
  }
}

function openSearch() {
  tocPopoverOpen.value = false;
  previewRef.value?.openSearch();
}

let readingScrollRaf: number | null = null;
function onScrollCapture(e: Event) {
  const target = e.target as HTMLElement | null;
  if (!target || !target.classList?.contains('preview-host')) return;
  if (readingScrollRaf != null) return;
  readingScrollRaf = requestAnimationFrame(() => {
    readingScrollRaf = null;
    updateReadingProgress(target);
    const targetLine = getCurrentVisibleLine();
    if (tab.value) {
      tabs.setTabScroll(tab.value.id, targetLine, target.scrollTop);
    }
    emit('cursor', targetLine, 1);
  });
}

function onWindowResize() {
  updateReadingProgress();
}

watch(
  () => tab.value?.id,
  (newId) => {
    tocPopoverOpen.value = false;
    explicitExitLine = null;
    if (!newId) {
      readingProgress.value = 0;
      canScroll.value = false;
      isScrolledDown.value = false;
      return;
    }
    const saved = tabs.getTabScroll(newId);
    void nextTick(() => {
      if (saved?.line && saved.line > 1) {
        previewRef.value?.scrollToLine(saved.line, false, false);
      } else {
        const el = getPreviewHost();
        if (el) el.scrollTop = saved?.scrollTop ?? 0;
      }
      updateReadingProgress();
    });
  },
);

watch(
  () => [settings.fontSize, settings.previewFontSize, tab.value?.content],
  () => {
    void nextTick(() => updateReadingProgress());
  },
);

const mountTimers: ReturnType<typeof setTimeout>[] = [];

onMounted(() => {
  if (typeof window !== 'undefined' && window.matchMedia) {
    coarseMql = window.matchMedia('(hover: none), (pointer: coarse)');
    syncCoarsePointer();
    coarseMql.addEventListener?.('change', syncCoarsePointer);
  }
  window.addEventListener('solomd:preview-search', openSearch);
  window.addEventListener('keydown', onDocKeyDown);
  window.addEventListener('solomd:outline-goto', onOutlineGoto);
  window.addEventListener('scroll', onScrollCapture, { capture: true, passive: true });
  window.addEventListener('resize', onWindowResize, { passive: true });
  const targetLine =
    props.cursorLine || (tab.value ? tabs.getTabScroll(tab.value.id)?.line : undefined);
  if (targetLine && targetLine > 1) {
    const scrollTarget = (pulse: boolean) => {
      previewRef.value?.scrollToLine(targetLine, false, pulse);
      updateReadingProgress();
    };
    nextTick(() => scrollTarget(false));
    mountTimers.push(setTimeout(() => scrollTarget(false), 40));
    mountTimers.push(setTimeout(() => scrollTarget(true), 120));
  } else {
    void nextTick(() => updateReadingProgress());
    mountTimers.push(setTimeout(() => updateReadingProgress(), 120));
  }
});

onBeforeUnmount(() => {
  for (const timer of mountTimers) clearTimeout(timer);
  mountTimers.length = 0;
  if (readingScrollRaf != null) cancelAnimationFrame(readingScrollRaf);
  coarseMql?.removeEventListener?.('change', syncCoarsePointer);
  window.removeEventListener('solomd:preview-search', openSearch);
  window.removeEventListener('keydown', onDocKeyDown);
  window.removeEventListener('solomd:outline-goto', onOutlineGoto);
  window.removeEventListener('scroll', onScrollCapture, { capture: true });
  window.removeEventListener('resize', onWindowResize);
  const targetLine = explicitExitLine ?? getCurrentVisibleLine();
  if (tab.value) {
    const previewHost = getPreviewHost();
    tabs.setTabScroll(tab.value.id, targetLine, previewHost?.scrollTop ?? 0);
  }
  emit('cursor', targetLine, 1);
});
</script>

<template>
  <div class="reading-view" data-reading-view @dblclick="onDocDblClick">
    <div class="reading-view__progress" aria-hidden="true">
      <div class="reading-view__progress-fill" :style="{ width: `${readingProgress}%` }" />
    </div>

    <div
      class="reading-view__controls"
      role="toolbar"
      :aria-label="t('reading.settingHeading')"
    >
      <button
        type="button"
        class="rv-btn"
        :class="{ 'is-active': isDesktopOutlineActive || tocPopoverOpen }"
        :title="t('reading.outlineTooltip')"
        :aria-label="t('reading.outlineTooltip')"
        :aria-pressed="isDesktopOutlineActive || tocPopoverOpen"
        @click="openOutline"
      >
        <Icon name="outline" :size="14" />
        <span class="rv-btn__label">{{ t('reading.outline') }}</span>
      </button>

      <button
        type="button"
        class="rv-btn"
        :title="t('reading.searchTooltip')"
        :aria-label="t('reading.searchTooltip')"
        @click="openSearch"
      >
        <Icon name="search" :size="14" />
        <span class="rv-btn__label">{{ t('reading.search') }}</span>
      </button>

      <span class="rv-sep" aria-hidden="true" />

      <div class="rv-font-group" role="group">
        <button
          type="button"
          class="rv-font-btn"
          :disabled="!canDecreaseFont"
          :title="t('reading.fontSmaller')"
          :aria-label="t('reading.fontSmaller')"
          @click="decreaseFontSize"
        >
          A-
        </button>
        <button
          type="button"
          class="rv-font-btn"
          :disabled="!canIncreaseFont"
          :title="t('reading.fontLarger')"
          :aria-label="t('reading.fontLarger')"
          @click="increaseFontSize"
        >
          A+
        </button>
      </div>

      <span v-if="canScroll" class="rv-progress-badge" aria-live="off">
        {{ Math.round(readingProgress) }}%
      </span>

      <span class="rv-sep" aria-hidden="true" />

      <button
        type="button"
        class="reading-view__hint-pill"
        :title="t('reading.exitTooltip')"
        :aria-label="t('reading.exit')"
        @click="exit"
      >
        <svg class="hint-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
        </svg>
        <span class="hint-text">{{ t('reading.exit') }}</span>
        <kbd v-if="!isNarrowOrTouch" class="hint-kbd">Esc</kbd>
      </button>
    </div>

    <!-- Lightweight fallback TOC popover for overlay-tablet devices -->
    <Transition name="rv-popover">
      <aside
        v-if="tocPopoverOpen"
        class="reading-view__toc-popover"
        role="dialog"
        :aria-label="t('reading.outline')"
      >
        <div class="rv-toc__header">
          <span class="rv-toc__title">{{ t('reading.outline') }}</span>
          <button
            type="button"
            class="rv-toc__close"
            :aria-label="t('common.close')"
            @click="tocPopoverOpen = false"
          >
            <Icon name="close" :size="13" />
          </button>
        </div>
        <div v-if="outlineItems.length" class="rv-toc__list">
          <button
            v-for="item in outlineItems"
            :key="`${item.line}-${item.text}`"
            type="button"
            class="rv-toc__item"
            :style="{ paddingLeft: `${10 + Math.max(0, item.level - 1) * 12}px` }"
            @click="onTocPopoverSelect(item.line)"
          >
            {{ item.text }}
          </button>
        </div>
        <div v-else class="rv-toc__empty">
          {{ t('mobileUi.outlineEmptyTitle') }}
        </div>
      </aside>
    </Transition>

    <div v-if="tab" class="reading-view__doc">
      <Preview
        ref="previewRef"
        :source="tab.content"
        :file-path="tab.filePath"
        :tab-id="tab.id"
        :editable-tables="false"
        skin="reading"
      />
    </div>
    <div v-else class="reading-view__empty">
      {{ t('reading.empty') }}
    </div>

    <!-- Platform-aware subtle bottom hint -->
    <div
      class="reading-view__footer-hint"
      :class="{ 'is-scrolled': isScrolledDown }"
    >
      {{ isNarrowOrTouch ? t('reading.mobileFooterHint') : t('reading.desktopFooterHint') }}
    </div>
  </div>
</template>

<style scoped>
.reading-view {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--bg);
  caret-color: transparent !important;
  user-select: text;
  scroll-behavior: smooth;
}

.reading-view__progress {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2.5px;
  z-index: 55;
  pointer-events: none;
  background: transparent;
}

.reading-view__progress-fill {
  height: 100%;
  border-radius: 0 99px 99px 0;
  background: var(--accent-gradient, var(--accent));
  box-shadow: 0 0 8px var(--accent-ring);
  transition: width 0.14s ease-out;
}

.reading-view__doc {
  flex: 1;
  display: flex;
  min-height: 0;
  caret-color: transparent !important;
  user-select: text;
  animation: readingDocEnter 0.24s var(--ease-liquid, ease) both;
}

@keyframes readingDocEnter {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.reading-view__doc > :deep(.preview-host) {
  flex: 1;
  min-height: 0;
  border-left: none !important;
  background: var(--bg);
  caret-color: transparent !important;
  user-select: text;
}

.reading-view__doc :deep(.preview-content),
.reading-view__doc :deep(.preview-content--reading) {
  max-width: var(--preview-max-width, 780px);
  margin: 0 auto;
  padding: calc(36px + var(--tabbar-h, 34px)) 32px 120px;
  line-height: 1.75;
  font-size: calc(var(--content-font-size, 15px) * 1.2);
  letter-spacing: 0.015em;
  user-select: text;
  box-sizing: border-box;
}

.reading-view__doc :deep(*:not(input):not(textarea):not([contenteditable="true"])) {
  caret-color: transparent !important;
}

/* Compact floating reading quick toolbar */
.reading-view__controls {
  position: absolute;
  z-index: 50;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px 4px;
  max-width: calc(100vw - 24px);
  top: max(10px, env(safe-area-inset-top, 0px));
  right: max(14px, env(safe-area-inset-right, 0px));
  bottom: auto;
  height: auto;
  border-radius: 9999px;
  background: var(--glass-popover, color-mix(in srgb, var(--bg-elev) 92%, transparent));
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  border: 1px solid var(--glass-border, var(--border));
  box-shadow: var(--glass-shadow-pop, 0 4px 14px rgba(0, 0, 0, 0.08));
  user-select: none;
  box-sizing: border-box;
}

.rv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 25px;
  padding: 0 8px;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, color 0.14s ease, transform 0.12s var(--ease-spring, ease);
}

.rv-btn:hover,
.rv-btn:focus-visible {
  background: var(--bg-hover);
  color: var(--text);
  outline: none;
}

.rv-btn.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}

.rv-btn:active {
  transform: scale(0.94);
}

.rv-sep {
  width: 1px;
  height: 15px;
  background: var(--border);
  opacity: 0.75;
  flex-shrink: 0;
  margin: 0 1px;
}

.rv-font-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.rv-font-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 5px;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: -0.02em;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, transform 0.12s var(--ease-spring, ease);
}

.rv-font-btn:hover:not(:disabled),
.rv-font-btn:focus-visible:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
  outline: none;
}

.rv-font-btn:active:not(:disabled) {
  transform: scale(0.92);
}

.rv-font-btn:disabled {
  opacity: 0.34;
  cursor: default;
}

.rv-progress-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 20px;
  padding: 0 5px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
  font-family: var(--font-ui);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.reading-view__hint-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 25px;
  padding: 0 9px;
  border-radius: 9999px;
  color: var(--accent);
  background: var(--accent-soft, color-mix(in srgb, var(--accent) 12%, transparent));
  border: 1px solid color-mix(in srgb, var(--accent) 24%, transparent);
  cursor: pointer;
  font-family: var(--font-ui);
  font-size: 11px;
  white-space: nowrap;
  transition: all 0.16s var(--ease-spring, ease);
  user-select: none;
}

.reading-view__hint-pill:hover,
.reading-view__hint-pill:focus-visible {
  color: var(--accent-fg, #fff);
  background: var(--accent);
  border-color: var(--accent);
  transform: translateY(-0.5px);
  outline: none;
}

.reading-view__hint-pill:hover .hint-kbd,
.reading-view__hint-pill:focus-visible .hint-kbd {
  color: var(--accent-fg, #fff);
  background: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.32);
}

.reading-view__hint-pill:active {
  transform: scale(0.95);
}

.hint-icon {
  display: block;
  flex-shrink: 0;
}

.hint-text {
  font-weight: 600;
}

.hint-kbd {
  font-size: 9.5px;
  padding: 1px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--bg-elev) 75%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 24%, var(--border));
  color: var(--accent);
  line-height: 1.1;
}

/* Lightweight overlay TOC popover (overlay-tablet fallback) */
.reading-view__toc-popover {
  position: absolute;
  z-index: 52;
  top: calc(max(14px, env(safe-area-inset-top, 0px)) + 44px);
  right: max(18px, env(safe-area-inset-right, 0px));
  width: min(290px, calc(100vw - 32px));
  max-height: min(60vh, 420px);
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(180%);
  -webkit-backdrop-filter: blur(22px) saturate(180%);
  border: 1px solid var(--glass-border, var(--border));
  box-shadow: var(--glass-shadow-pop, 0 12px 32px rgba(0, 0, 0, 0.16));
  overflow: hidden;
}

.rv-toc__header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
}

.rv-toc__title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.rv-toc__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.rv-toc__close:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.rv-toc__list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rv-toc__item {
  flex: 0 0 auto;
  flex-shrink: 0;
  width: 100%;
  min-height: 30px;
  box-sizing: border-box;
  text-align: left;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.4;
  padding: 6px 10px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rv-toc__item:hover {
  background: var(--bg-hover);
  color: var(--accent);
}

.rv-toc__empty {
  padding: 20px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--text-faint);
}

.rv-popover-enter-active,
.rv-popover-leave-active {
  transition: opacity 0.16s ease, transform 0.18s var(--ease-spring, ease);
}

.rv-popover-enter-from,
.rv-popover-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.97);
}

.reading-view__footer-hint {
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 11px;
  color: var(--text-faint);
  background: var(--glass-popover, color-mix(in srgb, var(--bg-elev) 82%, transparent));
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 9999px;
  padding: 4px 13px;
  pointer-events: auto;
  opacity: 0.68;
  transition: opacity 0.24s ease, transform 0.24s ease;
  backdrop-filter: blur(18px) saturate(165%);
  -webkit-backdrop-filter: blur(18px) saturate(165%);
  box-shadow: var(--glass-highlight);
  white-space: nowrap;
  max-width: calc(100vw - 32px);
  overflow: hidden;
  text-overflow: ellipsis;
  z-index: 40;
}

.reading-view__footer-hint.is-scrolled {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
}

@media (hover: hover) and (pointer: fine) {
  .reading-view:hover .reading-view__footer-hint:not(.is-scrolled) {
    opacity: 0.9;
  }
  .reading-view__footer-hint.is-scrolled:hover {
    opacity: 0.82;
    transform: translateX(-50%) translateY(0);
  }
}

@media (hover: none), (pointer: coarse) {
  .reading-view__footer-hint {
    pointer-events: none;
  }
}

.reading-view__empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-faint);
  font-size: 14px;
}

@media (max-width: 640px) {
  .reading-view__controls {
    top: max(10px, env(safe-area-inset-top, 0px));
    right: max(12px, env(safe-area-inset-right, 0px));
    bottom: auto;
    height: auto;
    gap: 2px;
    padding: 3px 4px;
  }
  .rv-btn {
    padding: 0 7px;
    min-width: 30px;
    height: 30px;
  }
  .rv-btn__label {
    display: none;
  }
  .rv-font-btn {
    min-width: 26px;
    height: 28px;
    padding: 0 4px;
    font-size: 11px;
  }
  .rv-progress-badge {
    min-width: 30px;
    padding: 0 5px;
    font-size: 10px;
  }
  .reading-view__hint-pill {
    height: 30px;
    padding: 0 9px;
    font-size: 11px;
  }
  .hint-kbd {
    display: none;
  }
  .reading-view__footer-hint {
    bottom: calc(82px + env(safe-area-inset-bottom, 0px));
    pointer-events: none;
  }
  .reading-view__doc :deep(.preview-content),
  .reading-view__doc :deep(.preview-content--reading) {
    padding: calc(54px + env(safe-area-inset-top, 0px)) 18px calc(112px + env(safe-area-inset-bottom, 0px)) !important;
  }
}
</style>

<style>
:root.narrow-viewport .reading-view .reading-view__controls {
  top: max(10px, env(safe-area-inset-top, 0px)) !important;
  right: max(12px, env(safe-area-inset-right, 0px)) !important;
  bottom: auto !important;
  height: auto !important;
  gap: 2px;
  padding: 3px 4px;
}
:root.narrow-viewport .reading-view .rv-btn {
  padding: 0 7px;
  min-width: 30px;
  height: 30px;
}
:root.narrow-viewport .reading-view .rv-btn__label {
  display: none;
}
:root.narrow-viewport .reading-view .rv-font-btn {
  min-width: 26px;
  height: 28px;
  padding: 0 4px;
  font-size: 11px;
}
:root.narrow-viewport .reading-view .rv-progress-badge {
  min-width: 30px;
  padding: 0 5px;
  font-size: 10px;
}
:root.narrow-viewport .reading-view .reading-view__hint-pill {
  height: 30px;
  padding: 0 9px;
  font-size: 11px;
}
:root.narrow-viewport .reading-view .hint-kbd {
  display: none;
}
:root.narrow-viewport .reading-view .reading-view__footer-hint {
  bottom: calc(82px + env(safe-area-inset-bottom, 0px));
  pointer-events: none;
}
:root.narrow-viewport .reading-view .reading-view__doc .preview-content,
:root.narrow-viewport .reading-view .reading-view__doc .preview-content--reading {
  padding: calc(54px + env(safe-area-inset-top, 0px)) 18px calc(112px + env(safe-area-inset-bottom, 0px)) !important;
}
</style>
