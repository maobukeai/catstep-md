<script setup lang="ts">
import { useToastsStore, type Toast } from '../stores/toasts';

const toasts = useToastsStore();

const icons: Record<string, string> = {
  success: '✓',
  error: '✕',
  info: 'ℹ',
  warning: '!',
};

function onToastClick(t: Toast) {
  // A toast with an explicit action button keeps the old copy-on-click
  // behavior for the rest of its surface — a stray click on "Deleted x" must
  // not be read as "undo".
  if (t.onClick && !t.actionLabel) {
    t.onClick();
    toasts.resolve(t.id);
    return;
  }
  navigator.clipboard.writeText(t.message).catch(() => {});
}

function onToastAction(t: Toast) {
  t.onClick?.();
  toasts.resolve(t.id);
}
</script>

<template>
  <div class="toasts" role="status" aria-live="polite">
    <transition-group name="toast">
      <div
        v-for="t in toasts.items"
        :key="t.id"
        class="toast"
        :class="`toast--${t.kind}`"
        @click="onToastClick(t)"
      >
        <span class="toast__icon">{{ icons[t.kind] }}</span>
        <span class="toast__msg">{{ t.message }}</span>
        <button
          v-if="t.onClick && t.actionLabel"
          class="toast__action"
          @click.stop="onToastAction(t)"
        >{{ t.actionLabel }}</button>
      </div>
    </transition-group>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  bottom: 36px;
  right: 18px;
  z-index: var(--z-toast, 15000);
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}
.toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 13px;
  font-size: 13px;
  background: color-mix(in srgb, var(--bg-elev) 93%, var(--bg));
  backdrop-filter: blur(20px) saturate(160%);
  -webkit-backdrop-filter: blur(20px) saturate(160%);
  border: 1px solid color-mix(in srgb, var(--accent) 18%, var(--border));
  box-shadow: var(--glass-shadow-pop, 0 12px 32px -4px rgba(0, 0, 0, 0.18));
  cursor: pointer;
  min-width: 220px;
  max-width: 380px;
  color: var(--text);
}
.toast__icon {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  color: white;
}
.toast__msg {
  flex: 1;
}
.toast__action {
  flex-shrink: 0;
  padding: 3px 10px;
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  border-radius: 7px;
  background: color-mix(in srgb, var(--accent) 10%, var(--bg));
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}
.toast__action:hover {
  background: var(--bg-hover);
}
.toast--success .toast__icon { background: #2ea043; }
.toast--success { border-left: 3px solid #2ea043; }
.toast--error .toast__icon { background: #d64545; }
.toast--error { border-left: 3px solid #d64545; }
.toast--info .toast__icon { background: var(--accent); color: var(--accent-fg); }
.toast--info { border-left: 3px solid var(--accent); }
.toast--warning .toast__icon { background: #d4a017; }
.toast--warning { border-left: 3px solid #d4a017; }

.toast-enter-from { opacity: 0; transform: translateX(20px); }
.toast-enter-active { transition: all 240ms var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1)); }
.toast-leave-to { opacity: 0; transform: translateX(20px); }
.toast-leave-active { transition: all 0.2s ease-in; position: absolute; right: 0; }

@media (max-width: 640px) {
  .toasts {
    left: 16px;
    right: 16px;
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    align-items: center;
  }
  .toast {
    min-width: 0;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
}
</style>
