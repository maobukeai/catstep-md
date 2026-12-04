<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useAgentPanelStore } from '../stores/agentPanel';
import {
  AGENT_PERSONA_CHANGE_EVENT,
  getAgentPersona,
  isAgentPersonaId,
  readStoredPersonaId,
  type AgentPersonaId,
} from '../lib/agent-personas';
import { useI18n } from '../i18n';
import AgentPanel from './AgentPanel.vue';

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-settings', section?: string): void;
}>();

const tabs = useTabsStore();
const settings = useSettingsStore();
const agent = useAgentPanelStore();
const { t } = useI18n();

const activePersonaId = ref<AgentPersonaId>(readStoredPersonaId());
const activePersona = computed(() => getAgentPersona(activePersonaId.value));

function onPersonaChange(id: AgentPersonaId) {
  activePersonaId.value = id;
}

function onExternalPersonaChange(ev: Event) {
  const detail = (ev as CustomEvent<{ id?: unknown }>).detail;
  if (detail && isAgentPersonaId(detail.id)) {
    activePersonaId.value = detail.id;
  }
}

onMounted(() => {
  activePersonaId.value = readStoredPersonaId();
  if (typeof window !== 'undefined') {
    window.addEventListener(AGENT_PERSONA_CHANGE_EVENT, onExternalPersonaChange);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener(AGENT_PERSONA_CHANGE_EVENT, onExternalPersonaChange);
  }
});

const docTitle = computed(() => {
  if (tabs.activeTab) {
    return tabs.activeTab.fileName || t('tabs.untitled');
  }
  return t('mobileUi.freeChatMode');
});

const selectionCount = computed(() => {
  return tabs.activeEditorSelection?.text?.trim().length || 0;
});

function toggleMode() {
  settings.agentAllowWrite = !settings.agentAllowWrite;
  settings.persist();
}
</script>

<template>
  <div class="mobile-agent-view" role="dialog" aria-modal="true" :aria-label="t('mobileUi.agentTitle')">
    <!-- 1. Standalone fullscreen mobile header -->
    <header class="mobile-agent-view__header">
      <button
        class="mobile-agent-view__back-btn"
        type="button"
        @click="emit('close')"
        :title="t('mobileUi.backToNote')"
      >
        <span class="mobile-agent-view__back-arrow" aria-hidden="true">‹</span>
        <span class="mobile-agent-view__back-text">{{ t('mobileUi.backToNote') }}</span>
      </button>

      <div class="mobile-agent-view__title">
        <span class="mobile-agent-view__brand-text">{{ t('mobileUi.agentTitle') }}</span>
        <span
          class="mobile-agent-view__status-dot"
          :class="{ 'is-streaming': agent.isStreaming }"
          :title="agent.isStreaming ? t('mobileUi.statusStreaming') : t('mobileUi.statusReady')"
        />
      </div>

      <div class="mobile-agent-view__actions">
        <button
          class="mobile-agent-view__mode-capsule"
          :class="{ 'is-write': settings.agentAllowWrite }"
          type="button"
          @click="toggleMode"
          :title="settings.agentAllowWrite ? t('mobileUi.modeWriteTip') : t('mobileUi.modeSuggestTip')"
        >
          <span>{{ settings.agentAllowWrite ? t('mobileUi.modeWrite') : t('mobileUi.modeSuggest') }}</span>
        </button>
      </div>
    </header>

    <!-- 2. Document context bar -->
    <div class="mobile-agent-view__context-bar">
      <div class="mobile-agent-view__context-doc">
        <span class="mobile-agent-view__context-name" :title="docTitle">{{ docTitle }}</span>
      </div>
      <div class="mobile-agent-view__context-badges">
        <span
          class="mobile-agent-view__persona-badge"
          :class="{ 'is-custom': activePersona.id !== 'default' }"
          :data-persona="activePersona.id"
          :title="t('agentPersona.label')"
        >
          <span class="mobile-agent-view__persona-name">{{ t(activePersona.labelKey) }}</span>
        </span>
        <span v-if="selectionCount > 0" class="mobile-agent-view__selection-badge">
          {{ t('mobileUi.selectionBadge', { n: selectionCount }) }}
        </span>
      </div>
    </div>

    <!-- 3. Fullscreen agent panel body -->
    <main class="mobile-agent-view__body">
      <AgentPanel
        :mobile-mode="true"
        @persona-change="onPersonaChange"
        @open-settings="(sec?: string) => emit('open-settings', sec)"
        @close="emit('close')"
      />
    </main>
  </div>
</template>

<style scoped>
.mobile-agent-view {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: var(--bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  user-select: none;
  padding-top: max(env(safe-area-inset-top, 0px), var(--android-safe-top, 0px));
  padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--android-safe-bottom, 0px));
  animation: mobile-agent-fade-in 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes mobile-agent-fade-in {
  from {
    opacity: 0;
    transform: translateY(12px) scale(0.99);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

/* Header */
.mobile-agent-view__header {
  height: 46px;
  background:
    radial-gradient(ellipse 70% 100% at 50% 0%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 75%),
    color-mix(in srgb, var(--bg-elev) 88%, transparent);
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 16%, var(--border));
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  flex-shrink: 0;
}

.mobile-agent-view__back-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  background: transparent;
  border: none;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  padding: 6px 8px 6px 2px;
  border-radius: 8px;
  transition: background 0.15s ease, color 0.15s ease;
}

.mobile-agent-view__back-btn:active {
  background: var(--bg-hover);
  color: var(--text);
  transform: scale(0.97);
}

.mobile-agent-view__back-arrow {
  font-size: 18px;
  line-height: 1;
}

.mobile-agent-view__title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 14px;
  font-weight: 700;
  color: var(--accent);
}

.mobile-agent-view__brand-paw {
  font-size: 14px;
}

.mobile-agent-view__status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #22c55e;
  margin-left: 2px;
  display: inline-block;
  transition: background 0.2s ease;
}

.mobile-agent-view__status-dot.is-streaming {
  background: var(--accent);
  animation: mobile-pulse 1.2s infinite ease-in-out;
}

@keyframes mobile-pulse {
  0%, 100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.4);
    opacity: 0.5;
  }
}

.mobile-agent-view__actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mobile-agent-view__mode-capsule {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}

.mobile-agent-view__mode-capsule.is-write {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--accent) 36%, transparent);
  color: var(--accent);
}

.mobile-agent-view__mode-capsule:active {
  transform: scale(0.96);
}

/* Context bar */
.mobile-agent-view__context-bar {
  min-height: 32px;
  background: color-mix(in srgb, var(--bg-elev) 75%, var(--bg));
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px;
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.mobile-agent-view__context-doc {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
  overflow: hidden;
}

.mobile-agent-view__context-icon {
  font-size: 12px;
}

.mobile-agent-view__context-name {
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.mobile-agent-view__context-badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.mobile-agent-view__persona-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-faint);
  background: color-mix(in srgb, var(--text) 5%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 72%, transparent);
  white-space: nowrap;
  line-height: 1.3;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.mobile-agent-view__persona-badge.is-custom {
  color: var(--text);
  font-weight: 600;
  background: color-mix(in srgb, var(--text) 9%, transparent);
  border-color: color-mix(in srgb, var(--border) 90%, transparent);
}

.mobile-agent-view__persona-name {
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-agent-view__selection-badge {
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 11%, transparent);
  padding: 2px 6px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--accent) 28%, transparent);
  white-space: nowrap;
}

/* Body */
.mobile-agent-view__body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.mobile-agent-view__body :deep(.agent-panel) {
  border-left: none;
  width: 100%;
  height: 100%;
}
</style>
