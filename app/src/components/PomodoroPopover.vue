<script setup lang="ts">
/**
 * v4.14 — Aurora Glass Pomodoro Popover with SVG Progress Ring,
 * Quick Duration Presets (15m / 25m / 45m / 60m), Daily Sessions Badge,
 * and Persistent Focus Mini-Goal.
 */
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useSettingsStore } from '../stores/settings';
import { usePomodoroStore } from '../stores/pomodoro';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { isDarkTheme } from '../lib/themes';
import { isNativePipAvailable, openPipFocusTimer } from '../lib/pip-window';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const pomodoro = usePomodoroStore();
const toasts = useToastsStore();
const { t } = useI18n();
const settings = useSettingsStore();

const isDark = computed(() => isDarkTheme(settings.theme));
const nativePip = isNativePipAvailable();

function activateInlineMiniCapsule() {
  isPinned.value = true;
  isMinimized.value = true;
  initPosition();
  toasts.info(t('pomo.minimizePanel'));
}

async function switchToPiP() {
  if (!isNativePipAvailable()) {
    activateInlineMiniCapsule();
    return;
  }
  try {
    const mode = await openPipFocusTimer();
    if (mode === 'native') {
      emit('close');
    } else {
      activateInlineMiniCapsule();
    }
  } catch (e) {
    console.error('Failed to open desktop PiP window:', e);
    activateInlineMiniCapsule();
  }
}

// ── Position & Dragging State ───────────────────────────────────────────────
const LS_POS_KEY = 'solomd.pomodoro.pos.v1';
const posX = ref<number>(200);
const posY = ref<number>(64);
const isDragging = ref(false);
const dragStartX = ref(0);
const dragStartY = ref(0);
const initialX = ref(0);
const initialY = ref(0);

// ── Pin & Minimize State ────────────────────────────────────────────────────
const isPinned = ref<boolean>(true);
const isMinimized = ref<boolean>(false);

// ── Setup Options ───────────────────────────────────────────────────────────
const quickPresets = [15, 25, 45, 60] as const;
const customMin = ref<number>(pomodoro.presetMinutes || 25);
const autoBreak = ref<boolean>(true);
const notify = ref<boolean>(true);

watch(
  () => pomodoro.presetMinutes,
  (val) => {
    if (Number.isFinite(val) && val > 0) {
      customMin.value = Math.round(val);
    }
  },
);

const focusGoalModel = computed({
  get: () => pomodoro.focusGoal,
  set: (v: string) => pomodoro.setFocusGoal(v),
});

// ── SVG Ring Geometry ───────────────────────────────────────────────────────
const CARD_WIDTH = 252;
const MINI_CARD_WIDTH = 224;
const RING_SIZE = 88;
const RING_STROKE = 6;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const progressPercent = computed(() => Math.round(pomodoro.progressRatio * 100));

const ringDashOffset = computed(() => {
  if (!pomodoro.active) return RING_CIRCUMFERENCE;
  return RING_CIRCUMFERENCE * (1 - pomodoro.progressRatio);
});

const centerClockDisplay = computed(() => {
  if (pomodoro.active) {
    return pomodoro.flashing ? t('pomodoro.done') : pomodoro.countdown;
  }
  const mins = Math.max(1, Math.min(300, Math.round(Number(customMin.value) || 25)));
  return `${String(mins).padStart(2, '0')}:00`;
});

const phaseSubText = computed(() => {
  if (!pomodoro.active) return t('pomo.idleReady');
  if (pomodoro.isBreak) return t('pomo.subBreak');
  if (pomodoro.isPaused) return t('pomo.subPaused');
  return t('pomo.subFocusing');
});

const statusTagText = computed(() => {
  if (pomodoro.isPaused) return t('pomo.statusPaused');
  if (pomodoro.isBreak) return t('pomo.statusBreak');
  return t('pomo.statusFocusing');
});

function initPosition() {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const targetW = isMinimized.value ? MINI_CARD_WIDTH : CARD_WIDTH;
  const cardW = Math.min(targetW, vw - 16);
  try {
    const raw = localStorage.getItem(LS_POS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        posX.value = Math.max(8, Math.min(vw - cardW - 8, parsed.x));
        posY.value = Math.max(8, Math.min(vh - 120, parsed.y));
        return;
      }
    }
  } catch {}
  posX.value = Math.max(8, vw - cardW - 16);
  posY.value = 56;
}

function savePosition() {
  try {
    localStorage.setItem(LS_POS_KEY, JSON.stringify({ x: posX.value, y: posY.value }));
  } catch {}
}

// ── Drag Handlers ───────────────────────────────────────────────────────────
function onDragStart(e: MouseEvent) {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('button') || target?.closest('input') || target?.closest('label')) return;

  isDragging.value = true;
  dragStartX.value = e.clientX;
  dragStartY.value = e.clientY;
  initialX.value = posX.value;
  initialY.value = posY.value;

  window.addEventListener('mousemove', onDragMove, { passive: true });
  window.addEventListener('mouseup', onDragEnd);
}

function onDragMove(e: MouseEvent) {
  if (!isDragging.value) return;
  const dx = e.clientX - dragStartX.value;
  const dy = e.clientY - dragStartY.value;
  const targetX = initialX.value + dx;
  const targetY = initialY.value + dy;

  const cardWidth = isMinimized.value ? MINI_CARD_WIDTH : Math.min(CARD_WIDTH, window.innerWidth - 16);
  const cardHeight = isMinimized.value ? 78 : 310;
  posX.value = Math.max(8, Math.min(window.innerWidth - cardWidth - 8, targetX));
  posY.value = Math.max(8, Math.min(window.innerHeight - cardHeight - 8, targetY));
}

function onDragEnd() {
  if (!isDragging.value) return;
  isDragging.value = false;
  window.removeEventListener('mousemove', onDragMove);
  window.removeEventListener('mouseup', onDragEnd);
  savePosition();
}

// ── Session Controls ────────────────────────────────────────────────────────
function startWith(min: number) {
  if (!Number.isFinite(min) || min <= 0) return;
  pomodoro.start(min, { autoBreak: autoBreak.value, notify: notify.value, engageFocusMode: false });
}

function startCustom() {
  startWith(Number(customMin.value) || 25);
}

function adjustCustom(delta: number) {
  const next = Math.max(1, Math.min(300, (Number(customMin.value) || 25) + delta));
  customMin.value = next;
  pomodoro.applyPreset(next);
}

function selectPresetChip(min: number) {
  customMin.value = min;
  pomodoro.applyPreset(min);
}

function togglePin() {
  isPinned.value = !isPinned.value;
}

function toggleMinimize() {
  isMinimized.value = !isMinimized.value;
}

function addFiveMinutes() {
  pomodoro.addMinutes(5);
}

// ── Outside Click & Key Handlers ────────────────────────────────────────────
function onDocClick(e: MouseEvent) {
  if (!props.open || isPinned.value) return;
  const target = e.target as HTMLElement | null;
  if (!target?.closest('.pomo-card') && !target?.closest('.killer-capsule--pomo') && !target?.closest('.pomo-pill')) {
    emit('close');
  }
}

function onKeydown(e: KeyboardEvent) {
  if (!props.open) return;
  if (e.key === 'Escape') {
    const activeEl = document.activeElement;
    if (isPinned.value) {
      const card = document.querySelector('.pomo-card');
      if (!card || !activeEl || !card.contains(activeEl)) return;
    }
    emit('close');
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      pomodoro.syncTodayCount();
      customMin.value = Math.round(pomodoro.presetMinutes || 25);
      initPosition();
    } else {
      isMinimized.value = false;
    }
  },
);

function onOpenPomodoroSignal(e: Event) {
  const detail = (e as CustomEvent<{ mini?: boolean }> | undefined)?.detail;
  if (detail?.mini) {
    activateInlineMiniCapsule();
  }
}

onMounted(() => {
  initPosition();
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('solomd:open-pomodoro', onOpenPomodoroSignal);
  document.addEventListener('mousedown', onDocClick);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('solomd:open-pomodoro', onOpenPomodoroSignal);
  document.removeEventListener('mousedown', onDocClick);
  window.removeEventListener('mousemove', onDragMove);
  window.removeEventListener('mouseup', onDragEnd);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="pomo-card"
      :class="{
        'pomo-card--pinned': isPinned,
        'pomo-card--dragging': isDragging,
        'pomo-card--minimized': isMinimized,
        'pomo-card--active': pomodoro.active,
        'pomo-card--break': pomodoro.isBreak,
        'pomo-card--dark': isDark,
      }"
      :style="{ left: `${posX}px`, top: `${posY}px` }"
      role="dialog"
      aria-modal="true"
      :aria-label="t('pomodoro.heading')"
    >
      <!-- 1. DRAGGABLE HEADER -->
      <header class="pomo-card__header" @mousedown="onDragStart" :title="t('pomo.dragHint')">
        <div class="pomo-card__title-group">
          <div class="pomo-card__grip" :title="t('pomo.gripHint')">
            <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
              <circle cx="2" cy="2" r="1.4" />
              <circle cx="2" cy="7" r="1.4" />
              <circle cx="2" cy="12" r="1.4" />
              <circle cx="7" cy="2" r="1.4" />
              <circle cx="7" cy="7" r="1.4" />
              <circle cx="7" cy="12" r="1.4" />
            </svg>
          </div>
          <svg class="pomo-card__icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <polyline points="12 7 12 12 15 15" />
          </svg>
          <span class="pomo-card__title">
            {{ isMinimized ? (pomodoro.active ? pomodoro.countdown : t('pomo.brandTitle')) : t('pomodoro.heading') }}
          </span>
          <span v-if="pomodoro.active && !isMinimized" class="pomo-card__status-tag" :class="{ 'is-paused': pomodoro.isPaused }">
            {{ statusTagText }}
          </span>
        </div>

        <div class="pomo-card__actions" @mousedown.stop>
          <button
            class="pomo-card__btn pomo-card__btn--pin"
            :class="{ 'is-pinned': isPinned }"
            :title="isPinned ? t('pomo.pinActive') : t('pomo.pinInactive')"
            type="button"
            @click="togglePin"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="12" y1="17" x2="12" y2="22" />
              <path d="M5 17h14v-2l-2-2V5a2 2 0 0 0-2-2H9a2 2 0 0 0-2 2v8l-2 2v2z" />
            </svg>
          </button>

          <button
            class="pomo-card__btn pomo-card__btn--pip"
            :title="nativePip ? t('pomo.pipTooltip') : t('pomo.minimizePanel')"
            type="button"
            @click="switchToPiP"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <rect x="11" y="9" width="9" height="7" rx="1.5" fill="currentColor" fill-opacity="0.25" stroke="currentColor" stroke-width="1.6" />
            </svg>
          </button>

          <button
            class="pomo-card__btn"
            :title="isMinimized ? t('pomo.expandPanel') : t('pomo.minimizePanel')"
            type="button"
            @click="toggleMinimize"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
              <line v-if="!isMinimized" x1="5" y1="12" x2="19" y2="12" />
              <rect v-else x="4" y="4" width="16" height="16" rx="2" stroke-width="2" />
            </svg>
          </button>

          <button
            class="pomo-card__btn pomo-card__btn--close"
            :title="t('pomo.closePanel')"
            type="button"
            @click="emit('close')"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </header>

      <!-- 2. MINIMIZED SLIM BODY -->
      <div v-if="isMinimized" class="pomo-card__min-body">
        <div v-if="pomodoro.active" class="pomo-card__min-controls">
          <span class="pomo-card__min-time">{{ pomodoro.countdown }}</span>
          <div class="pomo-card__min-btns">
            <button
              class="pomo-btn-mini"
              type="button"
              :title="pomodoro.isPaused ? t('pomo.resume') : t('pomo.pause')"
              @click="pomodoro.togglePause()"
            >
              <svg v-if="pomodoro.isPaused" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
              <svg v-else width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            </button>
            <button class="pomo-btn-mini" type="button" :title="t('pomo.addFiveTitle')" @click="addFiveMinutes">+5m</button>
            <button class="pomo-btn-mini" type="button" :title="t('pomo.expandShort')" @click="toggleMinimize">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            </button>
          </div>
        </div>
        <div v-else class="pomo-card__min-controls">
          <span class="pomo-card__min-text">{{ t('pomo.idleReady') }}</span>
          <div class="pomo-card__min-btns">
            <button class="pomo-btn-mini pomo-btn-mini--primary" type="button" @click="startWith(25)">{{ t('pomo.start25Short') }}</button>
            <button class="pomo-btn-mini" type="button" :title="t('pomo.expandShort')" @click="toggleMinimize">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <!-- 3. EXPANDED AURORA RING BODY -->
      <div v-else class="pomo-card__body">
        <!-- Hero Row: SVG Circular Progress Ring + Today's Sessions Badge -->
        <div class="pomo-hero">
          <div class="pomo-hero__meta">
            <span class="pomo-sessions-badge">
              <span class="pomo-sessions-badge__dot" aria-hidden="true" />
              <span>{{ t('pomo.sessionsToday', { n: pomodoro.completedToday }) }}</span>
            </span>
          </div>

          <div
            class="pomo-ring-wrap"
            role="progressbar"
            :aria-label="t('pomo.ringProgress')"
            :aria-valuenow="progressPercent"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <svg
              class="pomo-ring-svg"
              :width="RING_SIZE"
              :height="RING_SIZE"
              :viewBox="`0 0 ${RING_SIZE} ${RING_SIZE}`"
              aria-hidden="true"
            >
              <!-- Track circle -->
              <circle
                class="pomo-ring__track"
                :cx="RING_SIZE / 2"
                :cy="RING_SIZE / 2"
                :r="RING_RADIUS"
                :stroke-width="RING_STROKE"
              />
              <!-- Clean Progress Arc -->
              <circle
                class="pomo-ring__arc"
                :class="{ 'is-idle': !pomodoro.active, 'is-break': pomodoro.isBreak }"
                :cx="RING_SIZE / 2"
                :cy="RING_SIZE / 2"
                :r="RING_RADIUS"
                :stroke-width="RING_STROKE"
                :stroke-dasharray="RING_CIRCUMFERENCE"
                :stroke-dashoffset="pomodoro.active ? ringDashOffset : RING_CIRCUMFERENCE * 0.75"
              />
            </svg>

            <div class="pomo-ring__center">
              <div class="pomo-ring__clock">{{ centerClockDisplay }}</div>
              <div class="pomo-ring__phase">{{ phaseSubText }}</div>
            </div>
          </div>
        </div>

        <!-- Focus Mini-Goal Input -->
        <div class="pomo-goal-field">
          <label class="pomo-goal-field__label" for="pomo-focus-goal-input">
            {{ t('pomo.focusGoalLabel') }}
          </label>
          <input
            id="pomo-focus-goal-input"
            v-model="focusGoalModel"
            class="pomo-goal-field__input"
            type="text"
            maxlength="120"
            :placeholder="t('pomo.focusGoalPlaceholder')"
            @keydown.stop
          />
        </div>

        <!-- Quick Duration Preset Chips (15m / 25m / 45m / 60m) -->
        <div class="pomo-presets-block">
          <span class="pomo-section-label">{{ t('pomo.presetsLabel') }}</span>
          <div class="pomo-chips-row">
            <button
              v-for="m in quickPresets"
              :key="m"
              type="button"
              class="pomo-chip"
              :class="{ 'is-active': Math.round(customMin) === m }"
              @click="selectPresetChip(m)"
            >
              {{ t('pomo.minutesUnit', { n: m }) }}
            </button>
          </div>
        </div>

        <!-- MODE A: ACTIVE CONTROLS -->
        <section v-if="pomodoro.active" class="pomo-active-controls">
          <div class="pomo-action-row">
            <button
              class="pomo-act-btn pomo-act-btn--main"
              :class="{ 'is-paused': pomodoro.isPaused }"
              type="button"
              @click="pomodoro.togglePause"
            >
              <svg v-if="pomodoro.isPaused" class="pomo-act-btn__icon" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
              <svg v-else class="pomo-act-btn__icon" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
              <span>{{ pomodoro.isPaused ? t('pomo.resumeFocus') : t('pomo.pause') }}</span>
            </button>
            <button class="pomo-act-btn" type="button" :title="t('pomo.addFiveTitle')" @click="addFiveMinutes">
              <span>{{ t('pomo.addFiveShort') }}</span>
            </button>
            <button class="pomo-act-btn pomo-act-btn--danger" type="button" :title="t('pomo.endFocus')" @click="pomodoro.stop">
              <span>{{ t('pomo.endShort') }}</span>
            </button>
          </div>
        </section>

        <!-- MODE B: SETUP CONTROLS -->
        <section v-else class="pomo-setup-controls">
          <div class="pomo-custom-row">
            <div class="pomo-stepper">
              <button class="pomo-stepper__btn" type="button" :title="t('pomo.decrease5')" @click="adjustCustom(-5)">−</button>
              <input
                v-model.number="customMin"
                type="number"
                min="1"
                max="300"
                class="pomo-stepper__input"
                :aria-label="t('pomo.customMinutesAria')"
              />
              <span class="pomo-stepper__unit">{{ t('pomodoro.minShort') }}</span>
              <button class="pomo-stepper__btn" type="button" :title="t('pomo.increase5')" @click="adjustCustom(5)">+</button>
            </div>

            <button class="pomo-start-custom-btn" type="button" @click="startCustom">
              <span>{{ t('pomo.startFocus') }}</span>
            </button>
          </div>

          <div class="pomo-options">
            <label class="pomo-switch-row">
              <input v-model="autoBreak" type="checkbox" class="pomo-checkbox" />
              <span class="pomo-switch-label">{{ t('pomo.autoBreakLabel') }}</span>
            </label>
            <label class="pomo-switch-row">
              <input v-model="notify" type="checkbox" class="pomo-checkbox" />
              <span class="pomo-switch-label">{{ t('pomo.notifyLabel') }}</span>
            </label>
          </div>
        </section>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.pomo-card {
  position: fixed;
  width: 252px;
  max-width: calc(100vw - 16px);
  background: var(--bg-elev, #ffffff);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(0, 0, 0, 0.05);
  z-index: 2100;
  user-select: none;
  overflow: hidden;
  color: var(--text, #1e293b);
  transition: box-shadow 0.18s ease, border-color 0.18s ease;
  animation: pomoCardIn 0.16s cubic-bezier(0.16, 1, 0.3, 1);
}

.pomo-card--dark {
  background: var(--bg-elev, #161b22);
  border-color: var(--border);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48);
}

@keyframes pomoCardIn {
  from {
    opacity: 0;
    transform: scale(0.97) translateY(-4px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

.pomo-card--pinned {
  border-color: color-mix(in srgb, var(--accent) 34%, var(--border));
}

.pomo-card--dark.pomo-card--pinned {
  border-color: color-mix(in srgb, var(--accent) 38%, var(--border));
}

.pomo-card--dragging {
  opacity: 0.96;
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.22);
  cursor: grabbing !important;
}

.pomo-card--minimized {
  width: 224px;
  border-radius: 10px;
}

/* Header & Drag Handle */
.pomo-card__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
  cursor: grab;
}

.pomo-card__header:active {
  cursor: grabbing;
}

.pomo-card__title-group {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  pointer-events: none;
}

.pomo-card__grip {
  color: var(--text-muted, #94a3b8);
  display: flex;
  align-items: center;
  opacity: 0.65;
}

.pomo-card__icon {
  color: var(--accent, #2563eb);
  flex-shrink: 0;
  width: 13px;
  height: 13px;
}

.pomo-card__title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text, #1e293b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pomo-card__status-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  font-weight: 600;
  flex-shrink: 0;
}

.pomo-card__status-tag.is-paused {
  background: var(--bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--text-muted, #64748b);
}

.pomo-card__actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.pomo-card__btn {
  background: transparent;
  border: none;
  color: var(--text-muted, #64748b);
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.pomo-card__btn:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--text, #1e293b);
}

.pomo-card__btn--pin.is-pinned {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}

.pomo-card__btn--close:hover {
  background: rgba(239, 68, 68, 0.14);
  color: #ef4444;
}

/* Minimized Body */
.pomo-card__min-body {
  padding: 6px 8px;
}

.pomo-card__min-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.pomo-card__min-time {
  font-size: 14px;
  font-weight: 700;
  font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  color: var(--accent);
}

.pomo-card__min-text {
  font-size: 11.5px;
  color: var(--text-muted, #64748b);
}

.pomo-card__min-btns {
  display: flex;
  align-items: center;
  gap: 3px;
}

.pomo-btn-mini {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  min-width: 24px;
  background: var(--bg, rgba(128, 128, 128, 0.08));
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 0 6px;
  font-size: 11px;
  color: var(--text);
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.pomo-btn-mini:hover {
  background: var(--bg-hover);
}

.pomo-btn-mini--primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-fg, #ffffff);
  font-weight: 600;
}

/* Full Body */
.pomo-card__body {
  padding: 8px 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

/* Hero SVG Circular Progress Ring */
.pomo-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.pomo-hero__meta {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
}

.pomo-sessions-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-muted);
  background: color-mix(in srgb, var(--text) 5%, transparent);
}

.pomo-sessions-badge__dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--accent);
}

.pomo-ring-wrap {
  position: relative;
  width: 88px;
  height: 88px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.pomo-ring-svg {
  transform: rotate(-90deg);
}

.pomo-ring__track {
  fill: none;
  stroke: color-mix(in srgb, var(--border, rgba(148, 163, 184, 0.28)) 90%, transparent);
}

.pomo-card--dark .pomo-ring__track {
  stroke: rgba(255, 255, 255, 0.1);
}

.pomo-ring__arc {
  fill: none;
  stroke: var(--accent);
  stroke-linecap: round;
  transition: stroke-dashoffset 0.4s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
}

.pomo-ring__arc.is-break {
  stroke: #10b981;
}

.pomo-ring__arc.is-idle {
  opacity: 0.28;
}

.pomo-ring__center {
  position: absolute;
  inset: 9px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 2px;
  pointer-events: none;
}

.pomo-ring__clock {
  font-size: 19px;
  font-weight: 750;
  letter-spacing: 0.01em;
  line-height: 1;
  font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  color: var(--text, #0f172a);
}

.pomo-card--active .pomo-ring__clock {
  color: var(--accent);
}

.pomo-card--dark .pomo-ring__clock {
  color: #f8fafc;
}

.pomo-card--dark.pomo-card--active .pomo-ring__clock {
  color: var(--accent);
}

.pomo-card--break .pomo-ring__clock {
  color: #10b981;
}

.pomo-ring__phase {
  font-size: 9.5px;
  line-height: 1.2;
  color: var(--text-muted, #64748b);
  max-width: 66px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Focus Mini-Goal Input */
.pomo-goal-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pomo-goal-field__label,
.pomo-section-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-muted, #64748b);
}

.pomo-goal-field__input {
  width: 100%;
  box-sizing: border-box;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg, #ffffff);
  color: var(--text, #0f172a);
  font-size: 11.5px;
  outline: none;
  user-select: text;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.pomo-goal-field__input::placeholder {
  color: var(--text-muted, #94a3b8);
  opacity: 0.78;
}

.pomo-goal-field__input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 16%, transparent);
}

.pomo-card--dark .pomo-goal-field__input {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
  color: #f1f5f9;
}

/* Quick Preset Chips */
.pomo-presets-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pomo-chips-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
}

.pomo-chip {
  background: var(--bg, #ffffff);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 4px 0;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
  cursor: pointer;
  text-align: center;
  transition: border-color 0.12s ease, background-color 0.12s ease, color 0.12s ease;
}

.pomo-chip:hover {
  color: var(--text);
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  background: var(--bg-hover);
}

.pomo-chip.is-active {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent) 52%, transparent);
  color: var(--accent);
  font-weight: 600;
}

.pomo-card--dark .pomo-chip {
  background: rgba(255, 255, 255, 0.03);
  border-color: rgba(255, 255, 255, 0.1);
}

.pomo-card--dark .pomo-chip.is-active {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  border-color: var(--accent);
  color: var(--accent);
}

/* Active Controls */
.pomo-active-controls {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pomo-action-row {
  display: grid;
  grid-template-columns: 1.5fr 1fr 0.9fr;
  gap: 5px;
}

.pomo-act-btn {
  background: var(--bg, #ffffff);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 5px 6px;
  font-size: 11.5px;
  color: var(--text);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-weight: 500;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.pomo-act-btn:hover {
  background: var(--bg-hover);
}

.pomo-act-btn--main {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-fg, #ffffff);
  font-weight: 600;
}

.pomo-act-btn--main:hover {
  background: var(--accent);
  filter: brightness(1.06);
}

.pomo-act-btn--main.is-paused {
  background: #10b981;
  border-color: #10b981;
  color: #ffffff;
}

.pomo-act-btn--danger:hover {
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.36);
  color: #ef4444;
}

/* Setup Controls */
.pomo-setup-controls {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.pomo-custom-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.pomo-stepper {
  display: flex;
  align-items: center;
  background: var(--bg, #ffffff);
  border: 1px solid var(--border);
  border-radius: 7px;
  overflow: hidden;
  flex: 1;
}

.pomo-card--dark .pomo-stepper {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
}

.pomo-stepper__btn {
  background: transparent;
  border: none;
  color: var(--text);
  width: 24px;
  height: 26px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 600;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.pomo-stepper__btn:hover {
  background: var(--bg-hover);
  color: var(--accent);
}

.pomo-stepper__input {
  width: 32px;
  border: none;
  background: transparent;
  color: var(--text);
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
  outline: none;
  -moz-appearance: textfield;
}

.pomo-stepper__input::-webkit-outer-spin-button,
.pomo-stepper__input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.pomo-stepper__unit {
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  margin-right: 3px;
}

.pomo-start-custom-btn {
  background: var(--accent);
  border: none;
  border-radius: 7px;
  padding: 0 11px;
  height: 28px;
  color: var(--accent-fg, #ffffff);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: filter 0.12s ease;
}

.pomo-start-custom-btn:hover {
  filter: brightness(1.07);
}

/* Switches & Options */
.pomo-options {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-top: 1px solid var(--border);
  padding-top: 6px;
}

.pomo-switch-row {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.pomo-checkbox {
  accent-color: var(--accent);
  width: 12.5px;
  height: 12.5px;
  margin: 0;
  cursor: pointer;
}

.pomo-switch-label {
  font-size: 11px;
  color: var(--text-muted, #64748b);
}
</style>
