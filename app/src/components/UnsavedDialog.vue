<script setup lang="ts">
import { computed, watch, onBeforeUnmount } from 'vue';
import { DsModal, DsButton } from '../ui';
import { useI18n } from '../i18n';

const { t } = useI18n();

const props = defineProps<{
  open: boolean;
  fileName: string;
  /** 'tab' = closing a single tab, 'window' = closing the entire window */
  mode: 'tab' | 'window';
  count?: number;
}>();

const emit = defineEmits<{
  (e: 'save'): void;
  (e: 'discard'): void;
  (e: 'cancel'): void;
}>();

const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

const displayFileName = computed(() => {
  return props.fileName?.trim() || 'Untitled.md';
});

const discardKeyLabel = computed(() => (isMac ? '⌘D' : 'Ctrl+D'));

function onKeydown(e: KeyboardEvent) {
  if (!props.open) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    emit('cancel');
    return;
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    e.stopPropagation();
    emit('save');
    return;
  }

  if ((e.metaKey || e.ctrlKey) && (e.key === 'd' || e.key === 'D')) {
    e.preventDefault();
    e.stopPropagation();
    emit('discard');
    return;
  }

  if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
    e.preventDefault();
    e.stopPropagation();
    emit('save');
    return;
  }

  if (e.altKey && (e.key === 'd' || e.key === 'D')) {
    e.preventDefault();
    e.stopPropagation();
    emit('discard');
    return;
  }

  if (e.altKey && (e.key === 's' || e.key === 'S')) {
    e.preventDefault();
    e.stopPropagation();
    emit('save');
    return;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      window.addEventListener('keydown', onKeydown, true);
    } else {
      window.removeEventListener('keydown', onKeydown, true);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <DsModal
    :model-value="open"
    width="400px"
    :close-on-backdrop="false"
    panel-class="ud-panel"
    body-padding="16px 18px 12px 18px"
    :aria-label="t('unsaved.prompt')"
    @update:model-value="emit('cancel')"
  >
    <div class="ud-layout">
      <!-- Amber warning icon badge on left -->
      <div class="ud-badge" aria-hidden="true">
        <svg class="ud-badge__icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" stroke-width="2.8" />
        </svg>
      </div>

      <!-- Text content on right -->
      <div class="ud-content">
        <h2 class="ud-prompt">
          {{ mode === 'window' && count && count > 1 ? t('unsaved.windowPrompt', { count }) : t('unsaved.prompt') }}
        </h2>

        <div v-if="fileName" class="ud-file-pill" :title="fileName">
          <svg class="ud-file-pill__icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
          <span class="ud-file-pill__name">{{ displayFileName }}</span>
        </div>

        <p class="ud-warning">
          {{ t('unsaved.discardWarning') }}
        </p>
      </div>
    </div>

    <!-- Action buttons with clean hierarchy + shortcut badges -->
    <template #footer>
      <div class="ud-footer">
        <DsButton
          variant="subtle"
          size="sm"
          class="ud-btn ud-btn--cancel"
          title="Esc"
          @click="emit('cancel')"
        >
          <span>{{ t('unsaved.cancel') }}</span>
          <kbd class="ud-kbd">Esc</kbd>
        </DsButton>
        <div class="ud-footer__actions">
          <button
            type="button"
            class="ud-btn-discard"
            :title="discardKeyLabel"
            @click="emit('discard')"
          >
            <span>{{ t('unsaved.dontSave') }}</span>
            <kbd class="ud-kbd ud-kbd--danger">{{ discardKeyLabel }}</kbd>
          </button>
          <DsButton
            variant="primary"
            size="sm"
            class="ud-btn ud-btn--save"
            title="Enter"
            @click="emit('save')"
          >
            <span>{{ t('unsaved.save') }}</span>
            <kbd class="ud-kbd ud-kbd--primary">↵</kbd>
          </DsButton>
        </div>
      </div>
    </template>
  </DsModal>
</template>

<style scoped>
/* Horizontal Left-Icon + Right-Content Layout */
.ud-layout {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  text-align: left;
}

/* Restrained amber warning icon badge */
.ud-badge {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: color-mix(in srgb, #f59e0b 12%, var(--bg));
  border: 1px solid color-mix(in srgb, #f59e0b 26%, var(--border));
  color: #d97706;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 1px;
}

/* Right content column */
.ud-content {
  flex: 1;
  min-width: 0;
}

/* Main prompt question */
.ud-prompt {
  margin: 0 0 7px 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text);
}

/* Compact file chip */
.ud-file-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 7px;
  padding: 5px 9px;
  border-radius: 6px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  width: 100%;
  box-sizing: border-box;
  user-select: none;
}

.ud-file-pill__icon {
  flex-shrink: 0;
  color: var(--text-muted);
}

.ud-file-pill__name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 500;
  font-family: var(--font-mono, monospace);
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Secondary warning text */
.ud-warning {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-muted);
}

/* Footer layout */
.ud-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}

.ud-footer__actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ud-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

/* Soft danger Discard button */
.ud-btn-discard {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  line-height: 1;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
  background: color-mix(in srgb, var(--danger) 7%, var(--bg));
  color: var(--danger);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  user-select: none;
  transition: background var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}

.ud-btn-discard:hover {
  background: var(--danger);
  border-color: var(--danger);
  color: var(--danger-fg);
}

.ud-btn-discard:hover .ud-kbd--danger {
  background: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.28);
  color: inherit;
}

.ud-btn-discard:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px color-mix(in srgb, var(--danger) 45%, transparent);
}

.ud-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 16px;
  padding: 0 4px;
  border-radius: 4px;
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
  background: color-mix(in srgb, var(--text) 7%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  color: var(--text-muted);
}

.ud-kbd--danger {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: color-mix(in srgb, var(--danger) 28%, transparent);
  color: var(--danger);
}

.ud-kbd--primary {
  background: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.28);
  color: inherit;
}
</style>

<style>
/* Unscoped styles for teleported DsModal panel, dark theme & narrow-viewport */
.ud-panel {
  background: var(--bg) !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border: 1px solid var(--border) !important;
  border-radius: 12px !important;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.16) !important;
}

.ud-panel::before {
  display: none !important;
}

.ud-panel .ds-modal__foot {
  border-top: none !important;
  padding: 0 18px 14px 18px !important;
}

:root[data-theme="dark"] .ud-panel {
  border-color: var(--border) !important;
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.5) !important;
}

:root[data-theme="dark"] .ud-panel .ud-badge {
  background: color-mix(in srgb, #fbbf24 14%, var(--bg-elev));
  border-color: color-mix(in srgb, #fbbf24 28%, var(--border));
  color: #fbbf24;
}

:root.narrow-viewport .ud-panel {
  width: calc(100vw - 24px) !important;
  max-width: calc(100vw - 24px) !important;
}

:root.narrow-viewport .ud-panel .ud-footer {
  flex-direction: column-reverse;
  align-items: stretch;
  gap: 8px;
}

:root.narrow-viewport .ud-panel .ud-footer__actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

:root.narrow-viewport .ud-panel .ud-btn,
:root.narrow-viewport .ud-panel .ud-btn-discard {
  min-height: 36px;
  width: 100%;
  justify-content: center;
}

:root.narrow-viewport .ud-panel .ud-kbd {
  display: none;
}
</style>
