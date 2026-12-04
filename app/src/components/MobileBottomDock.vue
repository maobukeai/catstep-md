<script setup lang="ts">
import Icon from './Icons.vue';
import { useI18n } from '../i18n';
import { IS_APP_STORE_BUILD } from '../lib/app-build';

const { t } = useI18n();

defineProps<{
  activeTab?: string;
  isAiActive?: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-files'): void;
  (e: 'open-search'): void;
  (e: 'open-daily'): void;
  (e: 'open-agent'): void;
  (e: 'open-settings'): void;
}>();
</script>

<template>
  <nav
    class="mobile-bottom-dock"
    :class="{ 'mobile-bottom-dock--no-ai': IS_APP_STORE_BUILD }"
    role="navigation"
    aria-label="Mobile Navigation Dock"
  >
    <!-- 1. Files / Vault Drawer -->
    <button
      class="mobile-bottom-dock__btn"
      type="button"
      @click="emit('open-files')"
      :title="t('mobileUi.dockFiles')"
      :aria-label="t('mobileUi.dockFiles')"
    >
      <Icon name="folder" :size="19" />
      <span class="mobile-bottom-dock__label">{{ t('mobileUi.dockFiles') }}</span>
    </button>

    <!-- 2. Quick Switcher -->
    <button
      class="mobile-bottom-dock__btn"
      type="button"
      @click="emit('open-search')"
      :title="t('mobileUi.dockSearch')"
      :aria-label="t('mobileUi.dockSearch')"
    >
      <Icon name="search" :size="19" />
      <span class="mobile-bottom-dock__label">{{ t('mobileUi.dockSearch') }}</span>
    </button>

    <!-- 3. Catstep AI Center Elevated Button (hidden on App Store builds) -->
    <button
      v-if="!IS_APP_STORE_BUILD"
      class="mobile-bottom-dock__btn mobile-bottom-dock__btn--ai"
      type="button"
      @click="emit('open-agent')"
      :title="t('mobileUi.dockAi')"
      :aria-label="t('mobileUi.dockAi')"
    >
      <div class="mobile-bottom-dock__ai-circle" :class="{ 'is-active': isAiActive }">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M10 2L12.5 8.5L19 11L12.5 13.5L10 20L7.5 13.5L1 11L7.5 8.5L10 2Z" />
          <path d="M19 16L20.2 19L23 20L20.2 21L19 24L17.8 21L15 20L17.8 19L19 16Z" opacity="0.88" />
        </svg>
      </div>
      <span class="mobile-bottom-dock__label mobile-bottom-dock__label--ai">{{ t('mobileUi.dockAi') }}</span>
    </button>

    <!-- 4. Daily Note -->
    <button
      class="mobile-bottom-dock__btn"
      type="button"
      @click="emit('open-daily')"
      :title="t('mobileUi.dockDaily')"
      :aria-label="t('mobileUi.dockDaily')"
    >
      <Icon name="daily" :size="19" />
      <span class="mobile-bottom-dock__label">{{ t('mobileUi.dockDaily') }}</span>
    </button>

    <!-- 5. Settings -->
    <button
      class="mobile-bottom-dock__btn"
      type="button"
      @click="emit('open-settings')"
      :title="t('mobileUi.dockSettings')"
      :aria-label="t('mobileUi.dockSettings')"
    >
      <Icon name="settings" :size="19" />
      <span class="mobile-bottom-dock__label">{{ t('mobileUi.dockSettings') }}</span>
    </button>
  </nav>
</template>

<style scoped>
.mobile-bottom-dock {
  position: absolute;
  bottom: calc(10px + max(env(safe-area-inset-bottom, 0px), var(--android-safe-bottom, 0px)));
  left: 50%;
  transform: translateX(-50%);
  width: min(392px, calc(100% - 24px));
  height: 56px;
  background:
    radial-gradient(ellipse 72% 95% at 50% 0%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 72%),
    var(--glass-chrome, color-mix(in srgb, var(--bg-elev) 85%, transparent));
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--glass-border, var(--border)));
  border-radius: 28px;
  box-shadow:
    var(--glass-shadow-dock, 0 12px 32px -4px rgba(0, 0, 0, 0.22), 0 3px 10px rgba(0, 0, 0, 0.08)),
    inset 0 1px 0 var(--glass-highlight, color-mix(in srgb, #ffffff 16%, transparent));
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  align-items: center;
  padding: 0 8px;
  z-index: 45;
  user-select: none;
  backdrop-filter: blur(24px) saturate(175%);
  -webkit-backdrop-filter: blur(24px) saturate(175%);
  transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.2s ease;
  box-sizing: border-box;
}

.mobile-bottom-dock--no-ai {
  grid-template-columns: repeat(4, minmax(0, 1fr));
  width: min(336px, calc(100% - 24px));
}

.mobile-bottom-dock__btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  background: transparent;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  padding: 4px 4px;
  min-height: 46px;
  min-width: 0;
  border-radius: 14px;
  transition: color 0.15s ease, transform 0.1s ease, background-color 0.15s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-bottom-dock__btn:active {
  transform: scale(0.92);
  color: var(--accent);
}

.mobile-bottom-dock__label {
  font-size: 10px;
  font-weight: 500;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  line-height: 1.15;
}

.mobile-bottom-dock__btn--ai {
  margin-top: -15px;
  padding: 0 2px;
  min-height: 54px;
}

.mobile-bottom-dock__ai-circle {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 82%, #ffffff) 0%, var(--accent) 100%);
  color: var(--accent-fg, #ffffff);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 18px color-mix(in srgb, var(--accent) 44%, transparent);
  border: 2.5px solid var(--bg-elev);
  transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), box-shadow 0.18s ease;
}

.mobile-bottom-dock__ai-circle.is-active {
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--accent) 26%, transparent),
    0 6px 20px color-mix(in srgb, var(--accent) 50%, transparent);
}

.mobile-bottom-dock__btn--ai:active .mobile-bottom-dock__ai-circle {
  transform: scale(0.92);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--accent) 30%, transparent);
}

.mobile-bottom-dock__label--ai {
  color: var(--accent);
  font-weight: 700;
  margin-top: 1px;
}
</style>
