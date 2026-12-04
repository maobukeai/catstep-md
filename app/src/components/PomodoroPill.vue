<script setup lang="ts">
/**
 * v4.14 — Pomodoro countdown & resident focus pill (100% i18n, zero hardcoded CJK).
 */
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { usePomodoroStore } from '../stores/pomodoro';
import { useSettingsStore } from '../stores/settings';
import { useI18n } from '../i18n';
import { isDarkTheme } from '../lib/themes';
import { openPipFocusTimer } from '../lib/pip-window';

const pomodoro = usePomodoroStore();
const settings = useSettingsStore();
const { t } = useI18n();

const isDark = computed(() => isDarkTheme(settings.theme));

const menuOpen = ref(false);
const menuX = ref(0);
const menuY = ref(0);

const pillTitle = computed(() => {
  if (!pomodoro.active) {
    return t('pomo.pillIdleTitle');
  }
  const base = pomodoro.flashing
    ? t('pomodoro.complete')
    : pomodoro.isPaused
      ? t('pomodoro.pillPaused')
      : pomodoro.isBreak
        ? t('pomodoro.pillBreak')
        : t('pomodoro.pillFocus');
  return pomodoro.focusGoal ? `${base} · ${pomodoro.focusGoal}` : base;
});

function onClick() {
  if (pomodoro.flashing) return;
  window.dispatchEvent(new CustomEvent('solomd:toggle-pomodoro'));
}

function onContextMenu(e: MouseEvent) {
  e.preventDefault();
  const menuWidth = 176;
  const menuHeight = pomodoro.active ? 176 : 196;
  menuX.value = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, e.clientX - 60));
  menuY.value = Math.max(8, e.clientY - menuHeight - 6);
  menuOpen.value = true;
}

function closeMenu() {
  menuOpen.value = false;
}

function onTogglePause() {
  pomodoro.togglePause();
  closeMenu();
}

function onAddFiveMinutes() {
  pomodoro.addMinutes(5);
  closeMenu();
}

function onStartPreset(minutes: number) {
  pomodoro.start(minutes, { notify: true, autoBreak: true });
  closeMenu();
}

function onOpenPiP() {
  closeMenu();
  void openPipFocusTimer();
}

function onOpenPopover() {
  closeMenu();
  window.dispatchEvent(new CustomEvent('solomd:open-pomodoro'));
}

function onStop() {
  pomodoro.stop();
  closeMenu();
}

function onReset() {
  pomodoro.reset();
  closeMenu();
}

function onDocClick(e: MouseEvent) {
  if (!menuOpen.value) return;
  const target = e.target as HTMLElement | null;
  if (target && target.closest('.pomo-pill__menu')) return;
  closeMenu();
}

onMounted(() => document.addEventListener('click', onDocClick, true));
onBeforeUnmount(() => document.removeEventListener('click', onDocClick, true));
</script>

<template>
  <button
    class="pomo-pill"
    :class="{
      'pomo-pill--active': pomodoro.active,
      'pomo-pill--idle': !pomodoro.active,
      'pomo-pill--flash': pomodoro.flashing,
      'pomo-pill--break': pomodoro.isBreak && !pomodoro.flashing,
      'pomo-pill--paused': pomodoro.isPaused,
      'is-dark': isDark,
    }"
    :title="pillTitle"
    type="button"
    @click="onClick"
    @contextmenu="onContextMenu"
  >
    <span v-if="pomodoro.active" class="pomo-pill__time">
      {{ pomodoro.flashing ? t('pomodoro.done') : pomodoro.countdown }}
    </span>
    <span v-else class="pomo-pill__label">
      {{ t('pomo.brandTitle') }}
    </span>
  </button>

  <!-- Context Menu (Teleported so it's never clipped by statusbar overflow) -->
  <Teleport to="body">
    <div
      v-if="menuOpen"
      class="pomo-pill__menu"
      :class="{ 'is-dark': isDark }"
      :style="{ left: `${menuX}px`, top: `${menuY}px` }"
      @click.stop
    >
      <template v-if="pomodoro.active">
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onTogglePause">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg v-if="pomodoro.isPaused" width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="6 4 20 12 6 20 6 4" />
            </svg>
            <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
          </span>
          <span>{{ pomodoro.isPaused ? t('pomo.resumeFocus') : t('pomo.pauseFocus') }}</span>
        </button>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onAddFiveMinutes">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <line x1="12" y1="8" x2="12" y2="16" />
              <line x1="8" y1="12" x2="16" y2="12" />
            </svg>
          </span>
          <span>{{ t('pomo.addFiveMenu') }}</span>
        </button>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onOpenPiP">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <rect x="11" y="9" width="9" height="7" rx="1.5" />
            </svg>
          </span>
          <span>{{ t('pomo.pillPipSwitch') }}</span>
        </button>
        <div class="pomo-pill__menu-divider"></div>
        <button class="pomo-pill__menu-item pomo-pill__menu-item--danger" type="button" @mousedown.prevent="onStop">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
          </span>
          <span>{{ t('pomodoro.stop') }}</span>
        </button>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onReset">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="1 4 1 10 7 10" />
              <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
            </svg>
          </span>
          <span>{{ t('pomodoro.reset') }}</span>
        </button>
      </template>
      <template v-else>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onStartPreset(15)">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
          </span>
          <span>{{ t('pomo.startPresetMin', { n: 15 }) }}</span>
        </button>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onStartPreset(25)">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
          </span>
          <span>{{ t('pomo.startPresetMin', { n: 25 }) }}</span>
        </button>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onStartPreset(45)">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
          </span>
          <span>{{ t('pomo.startPresetMin', { n: 45 }) }}</span>
        </button>
        <div class="pomo-pill__menu-divider"></div>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onOpenPiP">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <rect x="11" y="9" width="9" height="7" rx="1.5" />
            </svg>
          </span>
          <span>{{ t('pomo.pillPipOpen') }}</span>
        </button>
        <button class="pomo-pill__menu-item" type="button" @mousedown.prevent="onOpenPopover">
          <span class="pomo-pill__menu-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <line x1="3" y1="9" x2="21" y2="9" />
            </svg>
          </span>
          <span>{{ t('pomo.pillOpenPanel') }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.pomo-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  border: 1px solid transparent;
  cursor: pointer;
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  user-select: none;
  transition: all 0.15s ease;
  line-height: 1;
}

/* 1. Active Focus (Accent Pill Capsule) */
.pomo-pill--active {
  background: var(--accent);
  color: var(--accent-fg, #ffffff);
  border-color: color-mix(in srgb, var(--accent) 85%, #000000);
  box-shadow: 0 1px 4px color-mix(in srgb, var(--accent) 28%, transparent);
}
.pomo-pill--active:hover {
  background: var(--accent);
  filter: brightness(1.06);
}
.pomo-pill--active.is-dark {
  background: var(--accent);
  color: var(--accent-fg, #ffffff);
  border-color: color-mix(in srgb, var(--accent) 85%, #ffffff);
}

/* 2. Break Phase */
.pomo-pill--break {
  background: #059669;
  border-color: #047857;
  color: #ffffff;
}
.pomo-pill--break:hover {
  background: #047857;
}

/* 3. Paused */
.pomo-pill--paused {
  opacity: 0.7;
}

/* 4. Flashing at Completion */
.pomo-pill--flash {
  background: #10b981;
  border-color: #059669;
  animation: pomoFlash 0.6s ease-in-out infinite alternate;
}
@keyframes pomoFlash {
  from { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.0); }
  to   { box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.45); }
}

/* 5. Idle / Closed / Resident Button */
.pomo-pill--idle {
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 24%, transparent);
  color: var(--accent);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-weight: 500;
}
.pomo-pill--idle:hover {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  border-color: var(--accent);
  color: var(--accent);
}
.pomo-pill--idle.is-dark {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  border-color: color-mix(in srgb, var(--accent) 32%, transparent);
  color: var(--accent);
}
.pomo-pill--idle.is-dark:hover {
  background: color-mix(in srgb, var(--accent) 24%, transparent);
  border-color: var(--accent);
  color: var(--accent);
}

.pomo-pill__time {
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
}
.pomo-pill__label {
  font-size: 10.5px;
}

/* Context Menu — Aurora Frosted Popover */
.pomo-pill__menu {
  position: fixed;
  z-index: calc(var(--z-toast, 15000) + 100);
  min-width: 168px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 10px 24px -4px rgba(0, 0, 0, 0.18);
  padding: 4px;
  user-select: none;
  font-family: var(--font-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
}
.pomo-pill__menu.is-dark {
  background: var(--bg-elev);
  border-color: var(--border);
  color: var(--text);
  box-shadow: 0 12px 28px -4px rgba(0, 0, 0, 0.48);
}
.pomo-pill__menu-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 26px;
  text-align: left;
  padding: 0 8px;
  font-size: 12px;
  color: var(--text);
  background: transparent;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.pomo-pill__menu.is-dark .pomo-pill__menu-item {
  color: var(--text);
}
.pomo-pill__menu-item:hover {
  background: var(--bg-hover);
  color: var(--accent);
}
.pomo-pill__menu.is-dark .pomo-pill__menu-item:hover {
  background: var(--bg-hover);
  color: var(--accent);
}
.pomo-pill__menu-item--danger:hover {
  background: rgba(239, 68, 68, 0.1) !important;
  color: #dc2626 !important;
}
.pomo-pill__menu-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--text-muted);
  flex-shrink: 0;
}
.pomo-pill__menu-item:hover .pomo-pill__menu-icon {
  color: currentColor;
}
.pomo-pill__menu-divider {
  height: 1px;
  background: var(--border);
  margin: 3px 4px;
}
.pomo-pill__menu.is-dark .pomo-pill__menu-divider {
  background: var(--border);
}
</style>
