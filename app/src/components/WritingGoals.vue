<script setup lang="ts">
/**
 * Word goals + one-click writing goal setter pill (Aurora Edition).
 *
 * Mounts inside <StatusBar>. For any active Markdown document:
 *   - Without a goal: renders a compact "Set Goal" capsule.
 *   - With a goal: renders a live progress capsule with aurora fill bar
 *     and a celebratory badge upon reaching 100%.
 *   - Clicking opens the goal setup popover with streak badge, 5 one-click
 *     target presets (500 / 1000 / 1500 / 3000 / 5000), unit switcher,
 *     custom target input, and session stats.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useWritingSessionStore, computeStreakDays } from '../stores/writingSession';
import { useWritingGoals, type GoalUnit } from '../composables/useWritingGoals';
import { useI18n } from '../i18n';

const PRESET_TARGETS = [500, 1000, 1500, 3000, 5000] as const;

const { t } = useI18n();
const tabs = useTabsStore();
const settings = useSettingsStore();
const session = useWritingSessionStore();
const wg = useWritingGoals();

const activePathKey = computed(() => wg.activeTabPath.value);

const popoverOpen = ref(false);
const justCompleted = ref(false);
const customInput = ref('');
const selectedUnit = ref<GoalUnit>(settings.language?.startsWith('zh') ? 'cjk' : 'words');

let prevReached = wg.reachedGoal.value;
let pulseTimer: ReturnType<typeof setTimeout> | null = null;
let rolloverTimer: ReturnType<typeof setInterval> | null = null;

// Keep unit & custom input synced when opening popover or switching docs.
watch(
  () => wg.goal.value,
  (g) => {
    if (g) {
      selectedUnit.value = g.unit;
    } else {
      selectedUnit.value = settings.language?.startsWith('zh') ? 'cjk' : 'words';
    }
  },
  { immediate: true },
);

// Push live counts to session store while a goal is active.
watch(
  () => [wg.current.value, activePathKey.value, wg.goal.value?.goal ?? 0] as const,
  ([count, path, goalAmt]) => {
    if (!path || !goalAmt) return;
    session.observe(path, count);
  },
  { immediate: true },
);

// Fire celebration pulse on the 0 -> 1 reached-goal transition.
watch(
  () => wg.reachedGoal.value,
  (val) => {
    if (val && !prevReached) {
      justCompleted.value = true;
      if (pulseTimer) clearTimeout(pulseTimer);
      pulseTimer = setTimeout(() => {
        justCompleted.value = false;
      }, 1600);
    }
    prevReached = val;
  },
);

watch(
  () => tabs.activeId,
  () => {
    if (popoverOpen.value) {
      customInput.value = wg.goal.value ? String(wg.goal.value.goal) : '';
    }
  },
);

onMounted(() => {
  rolloverTimer = setInterval(() => {
    session.rolloverIfNewDay();
  }, 30_000);
});
onBeforeUnmount(() => {
  if (pulseTimer) clearTimeout(pulseTimer);
  if (rolloverTimer) clearInterval(rolloverTimer);
});

const unitOptions = computed<Array<{ value: GoalUnit; label: string }>>(() => [
  { value: 'words', label: t('writingStats.unitWords') },
  { value: 'cjk', label: t('writingStats.unitCjk') },
  { value: 'chars', label: t('writingStats.unitChars') },
]);

const unitLabel = computed(() => {
  const unit = wg.goal.value?.unit ?? selectedUnit.value;
  switch (unit) {
    case 'cjk':
      return t('writingStats.unitCjk');
    case 'chars':
      return t('writingStats.unitChars');
    case 'words':
    default:
      return t('writingStats.unitWords');
  }
});

const percentNum = computed(() => {
  if (!wg.goal.value) return 0;
  return Math.floor(wg.progress.value * 100);
});

const pillText = computed(() => {
  if (!wg.goal.value) return '';
  return `${wg.current.value.toLocaleString()} / ${wg.goal.value.goal.toLocaleString()} ${unitLabel.value} · ${percentNum.value}%`;
});

const sessionEntry = computed(() => session.sessionForPath(activePathKey.value));

const sessionDelta = computed(() => {
  const e = sessionEntry.value;
  if (!e) return 0;
  return Math.max(0, wg.current.value - e.openCount);
});

const sinceSavedDelta = computed(() => {
  if (!wg.goal.value) return 0;
  return Math.max(0, wg.current.value - wg.savedCount.value);
});

const deltaSource = computed<'open' | 'save'>(() => {
  return sessionEntry.value?.lastSavedAt ? 'save' : 'open';
});

const streakDays = computed(() =>
  computeStreakDays(wg.goal.value?.setAt ?? null),
);

const displayStreakDays = computed(() => {
  if (streakDays.value > 0) return streakDays.value;
  return session.todayDocCount > 0 ? 1 : 0;
});

const showWorkspaceTotal = computed(
  () => settings.showWorkspaceDailyTotal && session.todayDocCount > 0,
);

const parsedCustomTarget = computed(() => {
  const n = Math.round(Number(customInput.value));
  return Number.isFinite(n) && n > 0 ? n : null;
});

function togglePopover() {
  popoverOpen.value = !popoverOpen.value;
  if (popoverOpen.value) {
    customInput.value = wg.goal.value ? String(wg.goal.value.goal) : '';
    if (wg.goal.value) {
      selectedUnit.value = wg.goal.value.unit;
    }
  }
}

function closePopover() {
  popoverOpen.value = false;
}

function onSelectPreset(target: number) {
  wg.setWordGoal(target, selectedUnit.value);
  customInput.value = String(target);
}

function onSelectUnit(unit: GoalUnit) {
  selectedUnit.value = unit;
  if (wg.goal.value) {
    wg.setWordGoal(wg.goal.value.goal, unit);
  }
}

function onApplyCustom() {
  const target = parsedCustomTarget.value;
  if (!target) return;
  wg.setWordGoal(target, selectedUnit.value);
}

function onClearGoal() {
  wg.clearWordGoal();
  customInput.value = '';
  closePopover();
}

function onResetSession() {
  if (!activePathKey.value) return;
  session.resetSession(activePathKey.value, wg.current.value);
  closePopover();
}

// Click-outside dismissal.
const root = ref<HTMLElement | null>(null);
function onDocClick(e: MouseEvent) {
  if (!popoverOpen.value) return;
  const el = root.value;
  if (el && e.target instanceof Node && !el.contains(e.target)) {
    closePopover();
  }
}
onMounted(() => document.addEventListener('mousedown', onDocClick, true));
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocClick, true);
  document.removeEventListener('keydown', onDocKeydown, true);
});

// Unified Esc-to-close with IME guard.
function onDocKeydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closePopover();
  }
}
watch(popoverOpen, (v) => {
  if (v) document.addEventListener('keydown', onDocKeydown, true);
  else document.removeEventListener('keydown', onDocKeydown, true);
});
</script>

<template>
  <div
    v-if="settings.showWritingStats && wg.isMarkdownTab.value"
    ref="root"
    class="writing-goals"
  >
    <!-- Active goal progress capsule -->
    <button
      v-if="wg.goal.value"
      type="button"
      class="writing-goals__pill"
      :class="{
        'writing-goals__pill--complete': wg.reachedGoal.value,
        'writing-goals__pill--pulse': justCompleted,
        'is-open': popoverOpen,
      }"
      :title="t('writingStats.pillTooltip')"
      :aria-expanded="popoverOpen"
      :style="{ '--wg-progress': `${Math.round(wg.progress.value * 100)}%` }"
      @click="togglePopover"
    >
      <span class="writing-goals__bar"></span>
      <span class="writing-goals__label">
        <svg class="writing-goals__icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="5" />
          <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
        </svg>
        <span>{{ pillText }}</span>
        <span v-if="wg.reachedGoal.value" class="writing-goals__reached-badge">
          ✓ {{ t('goalsPro.goalReachedBadge') }}
        </span>
      </span>
    </button>

    <!-- Compact Set Goal trigger capsule when no goal is set -->
    <button
      v-else
      type="button"
      class="writing-goals__pill writing-goals__pill--empty"
      :class="{ 'is-open': popoverOpen }"
      :title="t('goalsPro.setGoalTitle')"
      :aria-expanded="popoverOpen"
      @click="togglePopover"
    >
      <span class="writing-goals__label">
        <svg class="writing-goals__icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="5" />
          <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
        </svg>
        <span>{{ t('goalsPro.setGoalBtn') }}</span>
      </span>
    </button>

    <!-- Compact Goal Setup & Stats Popover -->
    <Transition name="wg-pop">
      <div
        v-if="popoverOpen"
        class="writing-goals__popover"
        role="dialog"
        aria-modal="false"
        :aria-label="t('goalsPro.setGoalTitle')"
      >
        <header class="writing-goals__popover-header">
          <span class="writing-goals__title">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="5" />
              <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
            </svg>
            {{ t('goalsPro.setGoalTitle') }}
          </span>
          <span class="writing-goals__streak-pill">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 2c.5 4-2.5 6.5-2.5 10a4.5 4.5 0 0 0 9 0c0-3.5-2-5.5-3-7.5 0 2-1.2 3-2 3 .3-2-.2-4-1.5-5.5Z" />
            </svg>
            {{ t('goalsPro.streakLabel', { n: String(displayStreakDays) }) }}
          </span>
        </header>

        <!-- Live Progress Summary (when goal is active) -->
        <div v-if="wg.goal.value" class="writing-goals__summary">
          <div class="writing-goals__summary-top">
            <span class="writing-goals__summary-count">
              <strong>{{ wg.current.value.toLocaleString() }}</strong>
              / {{ wg.goal.value.goal.toLocaleString() }} {{ unitLabel }}
            </span>
            <span
              v-if="wg.reachedGoal.value"
              class="writing-goals__summary-badge writing-goals__summary-badge--done"
            >
              ✓ {{ t('goalsPro.goalReachedBadge') }}
            </span>
            <span v-else class="writing-goals__summary-pct">{{ percentNum }}%</span>
          </div>
          <div class="writing-goals__meter">
            <div
              class="writing-goals__meter-fill"
              :class="{ 'is-complete': wg.reachedGoal.value }"
              :style="{ width: `${Math.round(wg.progress.value * 100)}%` }"
            ></div>
          </div>

          <div class="writing-goals__stats">
            <div class="writing-goals__row">
              <span class="writing-goals__row-label">
                {{
                  deltaSource === 'save'
                    ? t('writingStats.deltaSinceSave')
                    : t('writingStats.deltaSinceOpen')
                }}
              </span>
              <span class="writing-goals__row-value">
                +{{ (deltaSource === 'save' ? sinceSavedDelta : sessionDelta).toLocaleString() }}
                {{ unitLabel }}
              </span>
            </div>

            <div v-if="showWorkspaceTotal" class="writing-goals__row">
              <span class="writing-goals__row-label">{{ t('writingStats.todayWorkspace') }}</span>
              <span class="writing-goals__row-value">
                {{
                  t('writingStats.todayWorkspaceValue', {
                    n: session.todayTotal.toLocaleString(),
                    docs: String(session.todayDocCount),
                  })
                }}
              </span>
            </div>
          </div>
        </div>

        <!-- Quick Preset Chips -->
        <div class="writing-goals__section">
          <div class="writing-goals__section-head">
            <span class="writing-goals__section-label">{{ t('goalsPro.presets') }}</span>
            <div class="writing-goals__units" role="group">
              <button
                v-for="u in unitOptions"
                :key="u.value"
                type="button"
                class="writing-goals__unit-btn"
                :class="{ 'is-active': selectedUnit === u.value }"
                @click="onSelectUnit(u.value)"
              >
                {{ u.label }}
              </button>
            </div>
          </div>

          <div class="writing-goals__presets">
            <button
              v-for="preset in PRESET_TARGETS"
              :key="preset"
              type="button"
              class="writing-goals__preset-chip"
              :class="{ 'is-active': wg.goal.value?.goal === preset }"
              @click="onSelectPreset(preset)"
            >
              {{ preset.toLocaleString() }}
            </button>
          </div>
        </div>

        <!-- Custom Target Input & Apply -->
        <form class="writing-goals__custom" @submit.prevent="onApplyCustom">
          <input
            v-model="customInput"
            type="number"
            min="1"
            step="100"
            inputmode="numeric"
            class="writing-goals__input"
            :placeholder="t('goalsPro.customPlaceholder')"
          />
          <button
            type="submit"
            class="writing-goals__apply-btn"
            :disabled="!parsedCustomTarget"
          >
            {{ t('goalsPro.applyGoal') }}
          </button>
        </form>

        <!-- Footer Actions (when goal is set) -->
        <div v-if="wg.goal.value" class="writing-goals__footer-actions">
          <button
            type="button"
            class="writing-goals__ghost-btn"
            @click="onResetSession"
          >
            {{ t('writingStats.resetSession') }}
          </button>
          <button
            type="button"
            class="writing-goals__ghost-btn writing-goals__ghost-btn--danger"
            @click="onClearGoal"
          >
            {{ t('goalsPro.clearGoal') }}
          </button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.writing-goals {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.writing-goals__pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  background: color-mix(in srgb, var(--bg-elev) 75%, var(--bg));
  color: var(--text);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.015em;
  cursor: pointer;
  overflow: hidden;
  font-family: inherit;
  line-height: 1;
  transition: border-color 0.16s ease, background-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.writing-goals__pill:hover,
.writing-goals__pill.is-open {
  border-color: color-mix(in srgb, var(--accent) 65%, var(--border));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 14%, transparent);
}

.writing-goals__pill--empty {
  color: var(--text-muted);
  border-style: dashed;
  background: transparent;
}

.writing-goals__pill--empty:hover,
.writing-goals__pill--empty.is-open {
  border-style: solid;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
}

.writing-goals__bar {
  position: absolute;
  inset: 0;
  width: var(--wg-progress, 0%);
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent) 26%, transparent),
    color-mix(in srgb, #8b5cf6 24%, var(--accent) 20%)
  );
  border-radius: 999px;
  pointer-events: none;
  transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.writing-goals__label {
  position: relative;
  z-index: 1;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.writing-goals__icon {
  flex-shrink: 0;
  display: block;
  opacity: 0.8;
}

.writing-goals__reached-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.18);
  color: #10b981;
  font-size: 9.5px;
  font-weight: 700;
}

.writing-goals__pill--complete {
  border-color: rgba(16, 185, 129, 0.55);
}

.writing-goals__pill--complete .writing-goals__bar {
  background: linear-gradient(90deg, rgba(16, 185, 129, 0.22), rgba(52, 211, 153, 0.28));
}

@keyframes wg-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.55);
    transform: scale(1);
  }
  35% {
    box-shadow: 0 0 0 10px rgba(16, 185, 129, 0);
    transform: scale(1.06);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(16, 185, 129, 0);
    transform: scale(1);
  }
}

.writing-goals__pill--pulse {
  animation: wg-pulse 1.6s ease-out 1;
}

/* ---------- Compact Popover ---------- */

.writing-goals__popover {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  width: min(276px, calc(100vw - 24px));
  padding: 10px 11px;
  background: color-mix(in srgb, var(--bg-elev) 94%, var(--bg));
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--border);
  border-radius: 11px;
  box-shadow: 0 12px 28px -8px rgba(0, 0, 0, 0.22);
  z-index: 220;
  font-size: 11.5px;
  color: var(--text);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.writing-goals__popover-header {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.writing-goals__title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.writing-goals__streak-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: color-mix(in srgb, #f97316 12%, transparent);
  color: #ea580c;
  border: 1px solid color-mix(in srgb, #f97316 24%, transparent);
  white-space: nowrap;
}

/* Summary box */
.writing-goals__summary {
  position: relative;
  padding: 7px 9px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg) 78%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.writing-goals__summary-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
}

.writing-goals__summary-count {
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.writing-goals__summary-count strong {
  color: var(--text);
  font-weight: 700;
}

.writing-goals__summary-pct {
  font-weight: 700;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}

.writing-goals__summary-badge--done {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  background: rgba(16, 185, 129, 0.16);
  color: #10b981;
}

.writing-goals__meter {
  height: 6px;
  width: 100%;
  border-radius: 999px;
  background: color-mix(in srgb, var(--border) 75%, transparent);
  overflow: hidden;
}

.writing-goals__meter-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent), #8b5cf6);
  transition: width 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.writing-goals__meter-fill.is-complete {
  background: linear-gradient(90deg, #10b981, #34d399);
}

.writing-goals__stats {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 2px;
}

.writing-goals__row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
  font-size: 11px;
}

.writing-goals__row-label {
  color: var(--text-muted);
}

.writing-goals__row-value {
  color: var(--text);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

/* Presets & unit switcher */
.writing-goals__section {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.writing-goals__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.writing-goals__section-label {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.writing-goals__units {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  border: 1px solid var(--border);
  gap: 2px;
}

.writing-goals__unit-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.writing-goals__unit-btn.is-active {
  background: var(--accent);
  color: var(--accent-fg, #ffffff);
}

.writing-goals__presets {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 5px;
}

.writing-goals__preset-chip {
  height: 25px;
  padding: 0 4px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 11px;
  font-weight: 600;
  font-family: inherit;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: all 0.14s ease;
}

.writing-goals__preset-chip:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  transform: translateY(-1px);
}

.writing-goals__preset-chip.is-active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 16%, var(--bg));
  color: var(--accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent);
}

/* Custom form */
.writing-goals__custom {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
}

.writing-goals__input {
  flex: 1;
  min-width: 0;
  height: 27px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 11.5px;
  font-family: inherit;
  font-variant-numeric: tabular-nums;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.writing-goals__input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent);
}

.writing-goals__apply-btn {
  height: 27px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--accent) 75%, transparent);
  background: var(--accent);
  color: var(--accent-fg, #ffffff);
  font-size: 11px;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: opacity 0.14s ease, transform 0.12s ease;
}

.writing-goals__apply-btn:hover:not(:disabled) {
  opacity: 0.92;
}

.writing-goals__apply-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.writing-goals__apply-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Footer actions */
.writing-goals__footer-actions {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
}

.writing-goals__ghost-btn {
  flex: 1;
  height: 25px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: all 0.14s ease;
}

.writing-goals__ghost-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}

.writing-goals__ghost-btn--danger:hover {
  border-color: rgba(239, 68, 68, 0.55);
  color: #ef4444;
  background: rgba(239, 68, 68, 0.08);
}

/* Transition */
.wg-pop-enter-active,
.wg-pop-leave-active {
  transition: opacity 0.16s ease, transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.wg-pop-enter-from,
.wg-pop-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.98);
}
</style>
