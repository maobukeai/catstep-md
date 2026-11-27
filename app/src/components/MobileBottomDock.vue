<script setup lang="ts">
import Icon from './Icons.vue';
import { useI18n } from '../i18n';

const { t } = useI18n();

defineProps<{
  activeTab?: string;
  isAiActive?: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-daily'): void;
  (e: 'open-agent'): void;
  (e: 'open-settings'): void;
}>();
</script>

<template>
  <nav class="mobile-bottom-dock" role="navigation" aria-label="Mobile Navigation Dock">
    <!-- 1. 灵感速记 (今日日记) -->
    <button
      class="mobile-bottom-dock__btn"
      type="button"
      @click="emit('open-daily')"
      :title="t('daily.title') || '灵感速记'"
    >
      <Icon name="daily" :size="19" />
      <span class="mobile-bottom-dock__label">{{ t('daily.title') || '灵感速记' }}</span>
    </button>

    <!-- 2. 猫步 AI 居中微升按钮 -->
    <button
      class="mobile-bottom-dock__btn mobile-bottom-dock__btn--ai"
      type="button"
      @click="emit('open-agent')"
      :title="t('toolbar.aiAssistant') || '猫步 AI'"
    >
      <div class="mobile-bottom-dock__ai-circle" :class="{ 'is-active': isAiActive }">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          <path d="M10 2L12.5 8.5L19 11L12.5 13.5L10 20L7.5 13.5L1 11L7.5 8.5L10 2Z" />
          <path d="M19 16L20.2 19L23 20L20.2 21L19 24L17.8 21L15 20L17.8 19L19 16Z" opacity="0.88" />
        </svg>
      </div>
      <span class="mobile-bottom-dock__label mobile-bottom-dock__label--ai">{{ t('toolbar.aiAssistant') || '猫步 AI' }}</span>
    </button>

    <!-- 3. 设置 -->
    <button
      class="mobile-bottom-dock__btn"
      type="button"
      @click="emit('open-settings')"
      :title="t('settings.title') || '设置'"
    >
      <Icon name="settings" :size="19" />
      <span class="mobile-bottom-dock__label">{{ t('settings.title') || '设置' }}</span>
    </button>
  </nav>
</template>

<style scoped>
.mobile-bottom-dock {
  position: absolute;
  bottom: calc(10px + env(safe-area-inset-bottom, 0px));
  left: 50%;
  transform: translateX(-50%);
  width: calc(100% - 40px);
  max-width: 320px;
  height: 54px;
  background: color-mix(in srgb, var(--bg-elev) 84%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  border-radius: 26px;
  box-shadow: 0 12px 32px -4px rgba(0, 0, 0, 0.2), 0 3px 10px rgba(0, 0, 0, 0.06), inset 0 1px 0 color-mix(in srgb, #ffffff 16%, transparent);
  display: flex;
  align-items: center;
  justify-content: space-around;
  padding: 0 10px;
  z-index: 45;
  user-select: none;
  backdrop-filter: blur(22px) saturate(170%);
  -webkit-backdrop-filter: blur(22px) saturate(170%);
  transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.2s ease;
}

:root[data-theme="dark"] .mobile-bottom-dock,
:root[data-theme="dracula"] .mobile-bottom-dock,
:root[data-theme="night"] .mobile-bottom-dock,
:root[data-theme="catppuccin-mocha"] .mobile-bottom-dock,
:root[data-theme="forest"] .mobile-bottom-dock,
:root[data-theme="frost-blue"] .mobile-bottom-dock,
:root[data-theme="pure-black-oled"] .mobile-bottom-dock {
  background: color-mix(in srgb, var(--bg-elev) 86%, transparent);
  box-shadow: 0 14px 36px -4px rgba(0, 0, 0, 0.65), 0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent);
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
  padding: 4px 14px;
  border-radius: 12px;
  transition: color 0.15s ease, transform 0.1s ease;
  -webkit-tap-highlight-color: transparent;
  min-width: 68px;
}

.mobile-bottom-dock__btn:active {
  transform: scale(0.92);
  color: var(--accent);
}

.mobile-bottom-dock__label {
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.mobile-bottom-dock__btn--ai {
  margin-top: -14px;
  padding: 0 8px;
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
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 26%, transparent), 0 6px 20px color-mix(in srgb, var(--accent) 50%, transparent);
}

.mobile-bottom-dock__btn--ai:active .mobile-bottom-dock__ai-circle {
  transform: scale(0.92);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--accent) 30%, transparent);
}

.mobile-bottom-dock__label--ai {
  color: var(--accent);
  font-weight: 700;
  margin-top: 2px;
}
</style>
