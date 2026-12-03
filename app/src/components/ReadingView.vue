<script setup lang="ts">
/**
 * v2.4 — Public reading mode (Zen Reader Mode).
 *
 * Maximally clean single-doc preview: no editor pane, no file tree,
 * no statusbar — pure centered prose with elegant reading typography.
 * Supports double-clicking any paragraph or pressing Enter / Escape to
 * instantly enter Edit mode at that paragraph.
 *
 * Reuses `Preview.vue`'s renderer via the `skin: 'reading'` prop.
 */
import { computed, onMounted, onBeforeUnmount, nextTick, ref, watch } from 'vue';
import Preview from './Preview.vue';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useTilesStore } from '../stores/tiles';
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
const { t } = useI18n();

const tab = computed(() => tabs.activeTab);
const previewRef = ref<InstanceType<typeof Preview> | null>(null);
const readingProgress = ref(0);

function updateReadingProgress(host?: HTMLElement | null) {
  const el = host ?? (document.querySelector('.reading-view .preview-host') as HTMLElement | null);
  if (!el) {
    readingProgress.value = 0;
    return;
  }
  const maxScroll = el.scrollHeight - el.clientHeight;
  readingProgress.value = maxScroll > 2 ? Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100)) : 0;
}

function onOutlineGoto(e: Event) {
  const detail = (e as CustomEvent).detail;
  if (!detail) return;
  const line = detail.line;
  if (line && previewRef.value) {
    previewRef.value.scrollToLine(line, detail.smooth ?? true);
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

function dispatchTargetLine(targetLine: number, pulse = false) {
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

function exit() {
  const targetLine = getCurrentVisibleLine();
  settings.exitReadingMode();
  dispatchTargetLine(targetLine, false);
}

function onDocDblClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (
    target.closest(
      'button, [role="button"], a, input, select, textarea, summary, img, .mermaid-block, .plantuml-block, .whiteboard-block, .reading-view__controls, .reading-view__footer-hint',
    )
  ) {
    return;
  }
  const blockEl = target.closest('[data-source-line]') as HTMLElement | null;
  const lineAttr = blockEl?.getAttribute('data-source-line');
  const line = lineAttr ? parseInt(lineAttr, 10) : 1;
  const targetLine = isNaN(line) || line < 1 ? 1 : line;
  settings.setTripleMode('edit');
  dispatchTargetLine(targetLine, false);
}

function onDocKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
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
    if (document.querySelector('.command-palette, .quick-switcher, .settings-modal, .dialog-backdrop, .modal, .dropdown__menu, [role="dialog"]')) {
      return;
    }
    e.preventDefault();
    const targetLine = getCurrentVisibleLine();
    settings.setTripleMode('edit');
    dispatchTargetLine(targetLine, false);
  }
}

function openSearch() {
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

watch(
  () => tab.value?.id,
  (newId) => {
    if (!newId) {
      readingProgress.value = 0;
      return;
    }
    const saved = tabs.getTabScroll(newId);
    void nextTick(() => {
      if (saved?.line && saved.line > 1) {
        previewRef.value?.scrollToLine(saved.line, false);
      } else {
        const el = document.querySelector('.reading-view .preview-host') as HTMLElement | null;
        if (el) el.scrollTop = saved?.scrollTop ?? 0;
      }
      updateReadingProgress();
    });
  },
);

onMounted(() => {
  window.addEventListener('solomd:preview-search', openSearch);
  window.addEventListener('keydown', onDocKeyDown);
  window.addEventListener('solomd:outline-goto', onOutlineGoto);
  window.addEventListener('scroll', onScrollCapture, { capture: true, passive: true });
  const targetLine = props.cursorLine || (tab.value ? tabs.getTabScroll(tab.value.id)?.line : undefined);
  if (targetLine && targetLine > 1) {
    const scrollTarget = () => {
      previewRef.value?.scrollToLine(targetLine, false);
      updateReadingProgress();
    };
    nextTick(scrollTarget);
    setTimeout(scrollTarget, 40);
    setTimeout(scrollTarget, 120);
  } else {
    void nextTick(() => updateReadingProgress());
  }
});

onBeforeUnmount(() => {
  if (readingScrollRaf != null) cancelAnimationFrame(readingScrollRaf);
  window.removeEventListener('solomd:preview-search', openSearch);
  window.removeEventListener('keydown', onDocKeyDown);
  window.removeEventListener('solomd:outline-goto', onOutlineGoto);
  window.removeEventListener('scroll', onScrollCapture, { capture: true });
  const targetLine = getCurrentVisibleLine();
  if (tab.value) {
    const previewHost = document.querySelector('.reading-view .preview-host') as HTMLElement | null;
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
    <div class="reading-view__controls">
      <button
        class="reading-view__hint-pill"
        :title="t('reading.exitTooltip') + ' (Esc / Enter)'"
        :aria-label="t('reading.exit')"
        @click="exit"
      >
        <span class="hint-icon">✍️</span>
        <span class="hint-text">{{ t('reading.exit') || '返回编辑' }}</span>
        <kbd class="hint-kbd">Esc</kbd>
      </button>
    </div>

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

    <!-- Bottom subtle hint -->
    <div class="reading-view__footer-hint">
      {{ t('reading.footerHint') }}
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
  padding: calc(32px + var(--tabbar-h, 34px)) 32px 120px;
  line-height: 1.75;
  font-size: calc(var(--content-font-size, 15px) * 1.2);
  letter-spacing: 0.015em;
  user-select: text;
  box-sizing: border-box;
}

.reading-view__doc :deep(*:not(input):not(textarea):not([contenteditable="true"])) {
  caret-color: transparent !important;
}

.reading-view__controls {
  position: absolute;
  z-index: 50;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  top: max(14px, env(safe-area-inset-top, 0px));
  right: max(18px, env(safe-area-inset-right, 0px));
}

.reading-view__hint-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 9999px;
  color: var(--text-muted);
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(20px) saturate(175%);
  -webkit-backdrop-filter: blur(20px) saturate(175%);
  border: 1px solid var(--glass-border, var(--border));
  box-shadow: var(--glass-shadow-pop, 0 4px 12px rgba(0, 0, 0, 0.08)), var(--glass-highlight);
  cursor: pointer;
  font-size: 11.5px;
  transition: all 0.2s var(--ease-spring, ease);
  user-select: none;
}

.reading-view__hint-pill:hover {
  color: var(--accent);
  border-color: var(--accent-ring);
  background: var(--glass-popover, var(--bg-hover));
  transform: translateY(-1px);
}

.reading-view__hint-pill:active {
  transform: scale(0.95);
}

.hint-icon {
  font-size: 11px;
}

.hint-text {
  font-weight: 500;
}

.hint-kbd {
  font-size: 9.5px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--bg-active);
  border: 1px solid var(--border);
  color: var(--text-muted);
}

.reading-view__footer-hint {
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 11px;
  color: var(--text-faint);
  background: var(--glass-popover, color-mix(in srgb, var(--bg-elev) 80%, transparent));
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 9999px;
  padding: 4px 12px;
  pointer-events: none;
  opacity: 0.65;
  transition: opacity 0.2s ease;
  backdrop-filter: blur(18px) saturate(165%);
  -webkit-backdrop-filter: blur(18px) saturate(165%);
  box-shadow: var(--glass-highlight);
}

.reading-view:hover .reading-view__footer-hint {
  opacity: 0.9;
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
    display: none !important;
  }
  .reading-view__footer-hint {
    display: none !important;
  }
  .reading-view__doc :deep(.preview-content),
  .reading-view__doc :deep(.preview-content--reading) {
    padding: 20px 16px calc(76px + env(safe-area-inset-bottom, 20px)) !important;
  }
}
</style>
