<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { isMacOS } from '../lib/platform';
import { shortcutLabel } from '../lib/keybindings';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useWritingSessionStore } from '../stores/writingSession';
import { cjkWordCount } from '../lib/chinese';
import { useInbox } from '../composables/useInbox';
import { useI18n } from '../i18n';
import WritingGoals from './WritingGoals.vue';
import PomodoroPill from './PomodoroPill.vue';
import SyncStatusPill from './SyncStatusPill.vue';

const props = withDefaults(
  defineProps<{ line: number; col: number; selectionText?: string }>(),
  { selectionText: '' },
);
const tabs = useTabsStore();
const settings = useSettingsStore();
const writingSession = useWritingSessionStore();
const inbox = useInbox();
const { t } = useI18n();

const macChord = isMacOS();

function withChord(key: string, actionId: string): string {
  return t(key, { key: shortcutLabel(actionId, settings.keybindings, macChord) || '—' });
}

const stats = computed(() => {
  const c = tabs.activeTab?.content ?? '';
  return cjkWordCount(c);
});

const wordCount = computed(() => stats.value.total);
const cjkCount = computed(() => stats.value.cjk);
const charCount = computed(() => stats.value.chars);
const charWithSpaces = computed(() => stats.value.withSpaces);
const lineCount = computed(() => {
  const c = tabs.activeTab?.content ?? '';
  return c ? c.split('\n').length : 0;
});
const readingTime = computed(() => Math.max(1, Math.ceil(stats.value.total / 300)));

const selStats = computed(() => {
  const s = props.selectionText ?? '';
  if (!s) return null;
  return cjkWordCount(s);
});

const cursorText = computed(() => {
  return t('statusbar.cursorLine', { line: props.line, col: props.col });
});

// Interactive metric cycle: auto (words/cjk) -> chars -> lines -> readingTime
type MetricMode = 'auto' | 'chars' | 'lines' | 'readingTime';
const metricMode = ref<MetricMode>('auto');

function cycleMetric() {
  const order: MetricMode[] = ['auto', 'chars', 'lines', 'readingTime'];
  const idx = order.indexOf(metricMode.value);
  metricMode.value = order[(idx + 1) % order.length];
}

const mainStatText = computed(() => {
  if (selStats.value) {
    if (selStats.value.cjk > 0) {
      return t('statusbar.cjkSelected', { count: selStats.value.cjk });
    }
    return t('statusbar.wordsSelected', { count: selStats.value.total });
  }

  switch (metricMode.value) {
    case 'chars':
      return t('statusbar.charsUnit', { count: charCount.value.toLocaleString() });
    case 'lines':
      return t('statusbar.linesUnit', { count: lineCount.value.toLocaleString() });
    case 'readingTime':
      return t('statusbar.readingTimeUnit', { min: readingTime.value });
    case 'auto':
    default:
      if (cjkCount.value > 0) {
        return t('statusbar.cjkUnit', { count: cjkCount.value.toLocaleString() });
      }
      return t('statusbar.wordsUnit', { count: wordCount.value.toLocaleString() });
  }
});

// Typora-style statistics card popover (supports hover preview & click-to-pin for touch/trackpad)
const showStatsPopover = ref(false);
const statsPinned = ref(false);
let hideTimer: ReturnType<typeof setTimeout> | null = null;

function onStatsMouseEnter() {
  if (hideTimer) clearTimeout(hideTimer);
  showStatsPopover.value = true;
}

function onStatsMouseLeave() {
  if (statsPinned.value) return;
  hideTimer = setTimeout(() => {
    if (!statsPinned.value) showStatsPopover.value = false;
  }, 220);
}

function keepPopover() {
  if (hideTimer) clearTimeout(hideTimer);
}

function onStatsBtnClick() {
  if (hideTimer) clearTimeout(hideTimer);
  if (!showStatsPopover.value) {
    showStatsPopover.value = true;
    statsPinned.value = true;
    return;
  }
  if (!statsPinned.value) {
    statsPinned.value = true;
  }
  cycleMetric();
}

function closeStatsPopover() {
  if (hideTimer) clearTimeout(hideTimer);
  statsPinned.value = false;
  showStatsPopover.value = false;
}

function onDocClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (!target?.closest('.stats-interactive-area')) {
    statsPinned.value = false;
    showStatsPopover.value = false;
  }
}

onMounted(() => {
  document.addEventListener('click', onDocClick);
});

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick);
  if (hideTimer) clearTimeout(hideTimer);
  cleanupZoomDrag();
});

const lang = computed(() => (tabs.activeTab?.language === 'markdown' ? 'Markdown' : 'Plain Text'));
const enc = computed(() => tabs.activeTab?.encoding ?? 'UTF-8');

const showTodayTotal = computed(
  () =>
    settings.showWritingStats &&
    settings.showWorkspaceDailyTotal &&
    writingSession.todayDocCount > 0,
);

function onPillClick() {
  if (settings.inboxWorkflowEnabled) {
    void inbox.organizeAndAdvance();
  } else {
    inbox.toggleActive();
  }
}

const MIN_ZOOM = 0.75;
const MAX_ZOOM = 2.5;

const currentZoom = computed<number>(() => {
  const raw = Number(settings.globalZoom);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
});

const zoomPercent = computed<number>(() => Math.round(currentZoom.value * 100));
const isZoomModified = computed<boolean>(() => Math.abs(currentZoom.value - 1) > 0.001);

function stepZoom(delta: number) {
  settings.setGlobalZoom(currentZoom.value + delta);
}

function resetZoom() {
  settings.resetZoom();
}

function onZoomWheel(e: WheelEvent) {
  let dir = 0;
  if (e.deltaY !== 0) {
    dir = e.deltaY < 0 ? 1 : -1;
  } else if (e.deltaX !== 0) {
    dir = e.deltaX > 0 ? 1 : -1;
  }
  if (dir === 0) return;
  settings.setGlobalZoom(currentZoom.value + dir * 0.05);
}

const isScrubbingZoom = ref(false);
let activeZoomMove: ((ev: PointerEvent) => void) | null = null;
let activeZoomUp: ((ev: PointerEvent) => void) | null = null;
let activeZoomCancel: (() => void) | null = null;

function cleanupZoomDrag() {
  if (activeZoomMove) {
    window.removeEventListener('pointermove', activeZoomMove);
    activeZoomMove = null;
  }
  if (activeZoomUp) {
    window.removeEventListener('pointerup', activeZoomUp);
    activeZoomUp = null;
  }
  if (activeZoomCancel) {
    window.removeEventListener('pointercancel', activeZoomCancel);
    activeZoomCancel = null;
  }
  isScrubbingZoom.value = false;
}

function onZoomPointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  e.preventDefault();
  cleanupZoomDrag();

  const target = e.currentTarget as HTMLElement | null;
  const pointerId = e.pointerId;
  const startX = e.clientX;
  const startZoom = currentZoom.value;
  let maxDelta = 0;
  let lastSteps = 0;

  try {
    target?.setPointerCapture?.(pointerId);
  } catch {
    /* ignore unsupported pointer capture */
  }

  activeZoomMove = (ev: PointerEvent) => {
    const dx = ev.clientX - startX;
    maxDelta = Math.max(maxDelta, Math.abs(dx));
    if (maxDelta >= 3) {
      isScrubbingZoom.value = true;
      const steps = Math.trunc(dx / 6);
      if (steps !== lastSteps) {
        lastSteps = steps;
        settings.setGlobalZoom(startZoom + steps * 0.05);
      }
    }
  };

  activeZoomUp = (ev: PointerEvent) => {
    const finalDelta = Math.max(maxDelta, Math.abs(ev.clientX - startX));
    try {
      if (target?.hasPointerCapture?.(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      /* ignore */
    }
    cleanupZoomDrag();
    if (finalDelta < 3) {
      resetZoom();
    }
  };

  activeZoomCancel = () => {
    try {
      if (target?.hasPointerCapture?.(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      /* ignore */
    }
    cleanupZoomDrag();
  };

  window.addEventListener('pointermove', activeZoomMove);
  window.addEventListener('pointerup', activeZoomUp);
  window.addEventListener('pointercancel', activeZoomCancel);
}

function openTodayDaily() {
  window.dispatchEvent(new CustomEvent('solomd:menu-action', { detail: 'daily.openToday' }));
}
</script>

<template>
  <div class="statusbar-dock-host">
    <div class="statusbar">
    <!-- Typora-style Source Mode toggle affordance -->
    <button
      v-if="tabs.activeTab?.language === 'markdown'"
      class="seg seg--source-toggle"
      :class="{ 'is-source-active': !settings.livePreview }"
      :title="settings.livePreview ? t('statusbar.switchToSource') : t('statusbar.returnToLive')"
      @click="settings.toggleLivePreview()"
    >
      <span class="source-icon">&lt;/&gt;</span>
      <span class="source-label">{{ !settings.livePreview ? t('statusbar.sourceLabel') : t('statusbar.liveLabel') }}</span>
    </button>

    <span class="sep sep--mode">|</span>

    <!-- Cursor Position -->
    <span class="seg seg--cursor" :title="t('statusbar.cursorTooltip')">
      {{ cursorText }}
    </span>

    <span class="sep">·</span>

    <!-- Typora-grade Word Count & Stats Interactive Area -->
    <div
      class="stats-interactive-area"
      @mouseenter="onStatsMouseEnter"
      @mouseleave="onStatsMouseLeave"
    >
      <button
        class="seg seg--stats-btn"
        :class="{ 'seg--selection-active': !!selStats, 'is-pinned': statsPinned }"
        :aria-expanded="showStatsPopover"
        :title="t('statusbar.statsTooltip')"
        @click="onStatsBtnClick"
      >
        <span>{{ mainStatText }}</span>
        <span v-if="!selStats" class="metric-indicator">▾</span>
      </button>

      <!-- Typora-style Floating Statistics Popover Card -->
      <Transition name="stats-pop-fade">
        <div
          v-if="showStatsPopover"
          class="stats-popover"
          @mouseenter="keepPopover"
          @mouseleave="onStatsMouseLeave"
        >
          <div class="stats-popover__header">
            <div class="stats-popover__title-wrap">
              <svg class="stats-popover__icon" viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                <path d="M2 3.75C2 2.784 2.784 2 3.75 2h8.5c.966 0 1.75.784 1.75 1.75v8.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25Zm1.75-.25a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-8.5a.25.25 0 0 0-.25-.25ZM4.5 5.5h7v1.25h-7Zm0 2.5h7v1.25h-7Zm0 2.5h4.5v1.25H4.5Z"/>
              </svg>
              <span class="stats-popover__title">{{ t('statusbar.docStats') }}</span>
            </div>
            <button class="stats-popover__close" :title="t('statusbar.close')" @click="closeStatsPopover">×</button>
          </div>

          <div class="stats-popover__grid">
            <div class="stats-popover__row">
              <span class="stats-popover__label">{{ t('statusbar.totalWords') }}</span>
              <span class="stats-popover__val">{{ wordCount.toLocaleString() }}</span>
            </div>
            <div v-if="cjkCount > 0" class="stats-popover__row">
              <span class="stats-popover__label">{{ t('statusbar.cjkChars') }}</span>
              <span class="stats-popover__val stats-popover__val--accent">{{ cjkCount.toLocaleString() }}</span>
            </div>
            <div class="stats-popover__row">
              <span class="stats-popover__label">{{ t('statusbar.charsNoSpaces') }}</span>
              <span class="stats-popover__val">{{ charCount.toLocaleString() }}</span>
            </div>
            <div class="stats-popover__row">
              <span class="stats-popover__label">{{ t('statusbar.charsWithSpaces') }}</span>
              <span class="stats-popover__val">{{ charWithSpaces.toLocaleString() }}</span>
            </div>
            <div class="stats-popover__row">
              <span class="stats-popover__label">{{ t('statusbar.totalLines') }}</span>
              <span class="stats-popover__val">{{ lineCount.toLocaleString() }}</span>
            </div>
            <div class="stats-popover__row stats-popover__row--footer">
              <span class="stats-popover__label">{{ t('statusbar.readingTime') }}</span>
              <span class="stats-popover__val">~{{ readingTime }} {{ t('statusbar.minuteUnit') }}</span>
            </div>

            <!-- Selection stats if active -->
            <div v-if="selStats" class="stats-popover__selection-box">
              <div class="stats-popover__selection-title">{{ t('statusbar.selectedText') }}</div>
              <div class="stats-popover__row">
                <span class="stats-popover__label">{{ t('statusbar.selectedWords') }}</span>
                <span class="stats-popover__val stats-popover__val--accent">
                  {{ selStats.cjk > 0 ? t('statusbar.cjkWordUnit', { count: selStats.cjk }) : t('statusbar.wordUnit', { count: selStats.total }) }}
                </span>
              </div>
              <div class="stats-popover__row">
                <span class="stats-popover__label">{{ t('statusbar.selectedChars') }}</span>
                <span class="stats-popover__val">{{ selStats.chars.toLocaleString() }}</span>
              </div>
            </div>
          </div>

          <div class="stats-popover__hint">
            {{ t('statusbar.statsHint') }}
          </div>
        </div>
      </Transition>
    </div>

    <!-- Selection details if selection exists -->
    <span
      v-if="selStats"
      class="seg seg--selection-detail"
      :title="t('statusBar.selectionTooltip')"
    >
      ({{ t('statusBar.selection', { words: String(selStats.total), chars: String(selStats.chars) }) }})
    </span>

    <WritingGoals v-if="settings.showWritingStats" />

    <!-- Persistent Focus & Typewriter Mode Pills -->
    <button
      type="button"
      class="seg seg--badge seg--mode-pill"
      :class="{ 'is-active': settings.focusMode }"
      :aria-pressed="!!settings.focusMode"
      :title="t('statusbar.focusModeLabel')"
      @click="settings.toggleFocusMode()"
    >
      <svg class="mode-pill__icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <span class="mode-pill__label">{{ t('statusbar.focusShort') }}</span>
    </button>
    <button
      type="button"
      class="seg seg--badge seg--mode-pill seg--typewriter"
      :class="{ 'is-active': settings.typewriterMode }"
      :aria-pressed="!!settings.typewriterMode"
      :title="t('statusbar.typewriterModeLabel')"
      @click="settings.toggleTypewriterMode()"
    >
      <svg class="mode-pill__icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <line x1="6" y1="9" x2="6.01" y2="9" />
        <line x1="10" y1="9" x2="10.01" y2="9" />
        <line x1="14" y1="9" x2="14.01" y2="9" />
        <line x1="18" y1="9" x2="18.01" y2="9" />
        <line x1="7" y1="15" x2="17" y2="15" />
      </svg>
      <span class="mode-pill__label">{{ t('statusbar.typewriterShort') }}</span>
    </button>

    <span class="spacer"></span>

    <!-- Today Total (Writing session stats) -->
    <span
      v-if="showTodayTotal"
      class="seg seg--today"
      :title="t('writingStats.todayTooltip')"
    >
      {{
        t('writingStats.todayWorkspaceValue', {
          n: writingSession.todayTotal.toLocaleString(),
          docs: String(writingSession.todayDocCount),
        })
      }}
    </span>

    <PomodoroPill />
    <SyncStatusPill />

    <!-- Inbox Pill -->
    <button
      v-if="inbox.activeIsInbox.value"
      class="seg seg--inbox"
      :title="settings.inboxWorkflowEnabled ? withChord('inbox.pillTooltipOrganize', 'inbox.toggle') : withChord('inbox.pillTooltip', 'inbox.toggle')"
      @click="onPillClick"
    >
      {{ t('inbox.pill') }}
    </button>

    <!-- Quick Today's Daily Note -->
    <button
      type="button"
      class="seg seg--daily-btn"
      :title="t('statusbar.dailyQuick')"
      :aria-label="t('statusbar.dailyQuick')"
      @click="openTodayDaily"
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </svg>
    </button>

    <!-- Interactive Global Zoom Stepper (- 100% +) with Drag Scrub & Wheel -->
    <div
      class="seg-zoom"
      :class="{ 'is-scrubbing': isScrubbingZoom }"
      role="group"
      :aria-label="t('statusbar.zoomReset')"
      @wheel.prevent="onZoomWheel"
    >
      <button
        type="button"
        class="seg-zoom__btn"
        :disabled="currentZoom <= MIN_ZOOM"
        :title="t('statusbar.zoomOut')"
        :aria-label="t('statusbar.zoomOut')"
        @click="stepZoom(-0.1)"
      >−</button>
      <button
        type="button"
        class="seg-zoom__val"
        :class="{ 'is-modified': isZoomModified, 'is-scrubbing': isScrubbingZoom }"
        :title="t('statusbar.zoomReset')"
        :aria-label="t('statusbar.zoomReset')"
        @pointerdown="onZoomPointerDown"
        @keydown.enter.prevent="resetZoom"
        @keydown.space.prevent="resetZoom"
      >{{ zoomPercent }}%</button>
      <button
        type="button"
        class="seg-zoom__btn"
        :disabled="currentZoom >= MAX_ZOOM"
        :title="t('statusbar.zoomIn')"
        :aria-label="t('statusbar.zoomIn')"
        @click="stepZoom(0.1)"
      >+</button>
    </div>

    <span class="seg seg--meta">{{ enc }}</span>
    <span class="sep sep--meta">·</span>
    <span class="seg seg--lang">{{ lang }}</span>
    </div>
  </div>
</template>

<style scoped>
.statusbar-dock-host {
  position: relative;
  z-index: 25;
  flex-shrink: 0;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px 14px 6px;
  background: var(--bg);
  container-type: inline-size;
  container-name: statusbar-dock;
}
.statusbar {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  white-space: nowrap;
  gap: 6px;
  max-width: 100%;
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  border: 1px solid var(--glass-border, var(--border));
  box-shadow: var(--glass-shadow-dock, var(--sh-1)), var(--glass-highlight);
  font-size: 11px;
  color: var(--text-muted);
  user-select: none;
  transition: transform 0.22s var(--ease-spring, ease), box-shadow 0.22s ease;
}
.statusbar > *,
.statusbar :deep(.pomo-pill),
.statusbar :deep(.wg-pill),
.statusbar :deep(.sync-pill) {
  flex-shrink: 0;
  white-space: nowrap;
}
.statusbar:hover {
  transform: translateY(-1px);
}
.spacer {
  flex: 0 1 8px;
  min-width: 2px;
}
.sep {
  color: var(--border);
  opacity: 0.85;
}
.sep--mode {
  color: var(--border);
  margin: 0 1px;
  opacity: 0.6;
}

.seg--source-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  border: 1px solid transparent;
  cursor: pointer;
  font-size: 10.5px;
  font-weight: 500;
  transition: all 0.16s ease;
}
.seg--source-toggle:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--text);
}
.seg--source-toggle.is-source-active {
  background: var(--accent-soft, rgba(56, 139, 253, 0.12));
  color: var(--accent, #0366d6);
  border-color: var(--accent-ring, color-mix(in srgb, var(--accent) 30%, transparent));
  font-weight: 600;
}
.source-icon {
  font-family: var(--font-mono);
  font-weight: 700;
  font-size: 10px;
  letter-spacing: -0.5px;
}
.source-label {
  font-size: 10px;
}

.seg--cursor {
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.stats-interactive-area {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.seg--stats-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: transparent;
  border: none;
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
  transition: all 0.16s ease;
}
.seg--stats-btn:hover,
.seg--stats-btn.is-pinned {
  background: var(--bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--text);
}
.seg--stats-btn.is-pinned {
  color: var(--accent);
  background: var(--accent-soft, rgba(56, 139, 253, 0.08));
}
.seg--selection-active {
  color: var(--accent);
  font-weight: 600;
  background: var(--accent-soft, rgba(56, 139, 253, 0.08));
}
.metric-indicator {
  font-size: 8px;
  opacity: 0.55;
  margin-top: 1px;
}

.seg--selection-detail {
  color: var(--accent);
  font-size: 10.5px;
  opacity: 0.88;
}

/* Typora-style Popover */
.stats-popover {
  position: absolute;
  bottom: calc(100% + 10px);
  left: 0;
  min-width: 236px;
  background: var(--glass-popover, var(--bg-elev));
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 12px;
  box-shadow: var(--glass-shadow-pop, 0 10px 28px -6px rgba(0, 0, 0, 0.18)), var(--glass-highlight);
  backdrop-filter: blur(24px) saturate(180%);
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  padding: 11px 13px;
  z-index: 2500;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text);
  user-select: none;
}

/* Downward anchor beak pointing to trigger button */
.stats-popover::after {
  content: '';
  position: absolute;
  bottom: -5px;
  left: 20px;
  width: 8px;
  height: 8px;
  background: var(--glass-popover, var(--bg-elev));
  border-right: 1px solid var(--glass-border, var(--border));
  border-bottom: 1px solid var(--glass-border, var(--border));
  transform: rotate(45deg);
}

.stats-popover__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border);
}
.stats-popover__title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.stats-popover__icon {
  color: var(--accent, #3b82f6);
  opacity: 0.9;
  flex-shrink: 0;
}
.stats-popover__title {
  font-weight: 600;
  font-size: 11.5px;
  color: var(--text);
  letter-spacing: 0.02em;
}
.stats-popover__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  padding: 0;
  transition: all 0.12s ease;
}
.stats-popover__close:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--text);
}

.stats-popover__grid {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.stats-popover__row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 3px 6px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.4;
  transition: background 0.12s ease;
}
.stats-popover__row:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.08));
}
.stats-popover__label {
  color: var(--text-muted);
  font-size: 11px;
}
.stats-popover__val {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--text);
  letter-spacing: 0.02em;
}
.stats-popover__val--accent {
  color: var(--accent, #3b82f6);
}
.stats-popover__row--footer {
  margin-top: 3px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}

.stats-popover__selection-box {
  margin-top: 4px;
  padding: 6px 8px;
  background: var(--accent-soft, rgba(56, 139, 253, 0.06));
  border: 1px solid var(--border-soft, rgba(56, 139, 253, 0.15));
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.stats-popover__selection-title {
  font-size: 10px;
  font-weight: 600;
  color: var(--accent, #3b82f6);
  margin-bottom: 2px;
  letter-spacing: 0.02em;
}

.stats-popover__hint {
  font-size: 9.5px;
  color: var(--text-faint);
  line-height: 1.35;
  text-align: center;
  padding: 4px 6px 0;
  border-top: 1px solid var(--border-soft, rgba(128, 128, 128, 0.1));
}

.stats-pop-fade-enter-active,
.stats-pop-fade-leave-active {
  transition: opacity 0.18s ease, transform 0.22s var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1));
}
.stats-pop-fade-enter-from,
.stats-pop-fade-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.95);
}

.seg--lang { color: var(--accent); }
.seg--meta { color: var(--text-faint); font-variant-numeric: tabular-nums; }

.seg--inbox {
  background: var(--accent);
  color: var(--bg-elev);
  padding: 1px 8px;
  border-radius: var(--r-full, 9999px);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  border: none;
  cursor: pointer;
}
.seg--inbox:hover {
  filter: brightness(1.1);
}

.seg--today {
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.seg--badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 19px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  font-family: inherit;
  line-height: 1;
  background: transparent;
  color: var(--text-muted);
  border: 1px solid transparent;
  opacity: 0.66;
  cursor: pointer;
  transition: all 0.16s ease;
  user-select: none;
}
.seg--badge:hover {
  opacity: 1;
  color: var(--text);
  background: var(--bg-hover, rgba(128, 128, 128, 0.1));
  border-color: var(--border-soft, rgba(128, 128, 128, 0.22));
}
.seg--mode-pill.is-active {
  opacity: 1;
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent, #3b82f6);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  box-shadow: 0 0 10px color-mix(in srgb, var(--accent) 20%, transparent);
  font-weight: 600;
}
.seg--mode-pill.is-active:hover {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  border-color: var(--accent);
}
.mode-pill__icon {
  flex-shrink: 0;
  display: block;
}
.mode-pill__label {
  line-height: 1;
}

.seg--daily-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 19px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.78;
  transition: all 0.15s ease;
}
.seg--daily-btn:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-hover));
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
  transform: scale(1.04);
}
.seg--daily-btn:active {
  transform: scale(0.94);
}

.seg-zoom {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-hover, rgba(128, 128, 128, 0.1)) 70%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 68%, transparent);
  gap: 1px;
}
.seg-zoom__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 15px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.seg-zoom__btn:hover:not(:disabled) {
  background: var(--bg-elev, rgba(255, 255, 255, 0.12));
  color: var(--text);
}
.seg-zoom__btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.seg-zoom__val {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 15px;
  padding: 0 3px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  cursor: ew-resize;
  user-select: none;
  touch-action: none;
  transition: background 0.12s ease, color 0.12s ease;
}
.seg-zoom__val:hover,
.seg-zoom__val.is-scrubbing {
  background: var(--bg-elev, rgba(255, 255, 255, 0.12));
  color: var(--text);
}
.seg-zoom__val.is-modified {
  color: var(--accent);
  font-weight: 600;
}
.seg-zoom.is-scrubbing {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
}

@media (max-width: 1100px) {
  .statusbar {
    gap: 4px;
    padding: 0 10px;
  }
  .seg--meta,
  .sep--meta {
    display: none;
  }
}
@container statusbar-dock (max-width: 780px) {
  .statusbar {
    gap: 4px;
    padding: 0 10px;
  }
  .mode-pill__label,
  .seg--meta,
  .sep--meta {
    display: none;
  }
  .seg--mode-pill {
    padding: 0 5px;
  }
}
@container statusbar-dock (max-width: 680px) {
  .seg--lang {
    display: none;
  }
}
@container statusbar-dock (max-width: 580px) {
  .statusbar {
    gap: 4px;
    padding: 0 9px;
  }
  .seg--today,
  .seg--selection-detail,
  .seg--mode-pill:not(.is-active) {
    display: none;
  }
}
@container statusbar-dock (max-width: 480px) {
  .seg-zoom {
    display: none;
  }
}
@container statusbar-dock (max-width: 420px) {
  .stats-popover {
    left: -36px;
  }
  .seg--daily-btn,
  .source-label,
  .sep--mode {
    display: none;
  }
  .statusbar {
    gap: 3px;
    padding: 0 8px;
  }
}
</style>

