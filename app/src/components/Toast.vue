<script setup lang="ts">
import { useToastsStore, type Toast } from '../stores/toasts';

const toasts = useToastsStore();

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
        <span class="toast__icon" aria-hidden="true">
          <svg v-if="t.kind === 'success'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          <svg v-else-if="t.kind === 'error'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
          <svg v-else-if="t.kind === 'warning'" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 9v4" />
            <path d="M12 17h.01" />
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          </svg>
          <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
        </span>
        <span class="toast__msg">{{ t.message }}</span>
        <button
          v-if="t.onClick && t.actionLabel"
          type="button"
          class="toast__action"
          @click.stop="onToastAction(t)"
        >{{ t.actionLabel }}</button>
        <button
          type="button"
          class="toast__close"
          aria-label="Close"
          @click.stop="toasts.dismiss(t.id)"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </transition-group>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  bottom: 42px;
  right: 16px;
  z-index: var(--z-toast, 15000);
  display: flex;
  flex-direction: column;
  gap: 10px;
  pointer-events: none;
}

.toast {
  --toast-tone: var(--accent, #0ea5e9);
  position: relative;
  overflow: hidden;
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px 10px 16px;
  border-radius: 12px;
  background:
    linear-gradient(
      90deg,
      color-mix(in srgb, var(--toast-tone) 8%, transparent) 0%,
      transparent 48%
    ),
    color-mix(in srgb, var(--bg-elev) 94%, var(--bg));
  backdrop-filter: blur(20px) saturate(160%);
  -webkit-backdrop-filter: blur(20px) saturate(160%);
  border: 1px solid color-mix(in srgb, var(--toast-tone) 24%, var(--border));
  box-shadow:
    var(--glass-shadow-pop, 0 12px 32px -4px rgba(15, 23, 42, 0.18)),
    0 2px 6px rgba(15, 23, 42, 0.06);
  cursor: pointer;
  min-width: 240px;
  max-width: 390px;
  color: var(--text);
  transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
}

.toast::before {
  content: '';
  position: absolute;
  left: 5px;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 999px;
  background: var(--toast-tone);
  opacity: 0.9;
}

.toast:hover {
  border-color: color-mix(in srgb, var(--toast-tone) 38%, var(--border));
  box-shadow:
    var(--glass-shadow-pop, 0 16px 36px -4px rgba(15, 23, 42, 0.22)),
    0 4px 10px rgba(15, 23, 42, 0.08);
}

.toast--success { --toast-tone: #10b981; }
.toast--error { --toast-tone: #ef4444; }
.toast--info { --toast-tone: var(--accent, #0ea5e9); }
.toast--warning { --toast-tone: #f59e0b; }

.toast__icon {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  margin-top: 1px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--toast-tone) 14%, transparent);
  color: var(--toast-tone);
  border: 1px solid color-mix(in srgb, var(--toast-tone) 22%, transparent);
}

.toast__msg {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.5;
  font-weight: 500;
  color: var(--text);
  word-break: break-word;
  padding-top: 1px;
}

.toast__action {
  flex-shrink: 0;
  align-self: center;
  padding: 4px 10px;
  border: 1px solid color-mix(in srgb, var(--toast-tone) 28%, var(--border));
  border-radius: 7px;
  background: color-mix(in srgb, var(--toast-tone) 10%, var(--bg));
  color: var(--toast-tone);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.toast__action:hover {
  background: color-mix(in srgb, var(--toast-tone) 16%, var(--bg));
  border-color: color-mix(in srgb, var(--toast-tone) 42%, var(--border));
}

.toast__close {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  margin-top: 2px;
  margin-right: -2px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted, #94a3b8);
  opacity: 0.45;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: opacity 0.14s ease, background-color 0.14s ease, color 0.14s ease;
}

.toast__close:hover {
  opacity: 1;
  background: var(--bg-hover, rgba(128, 128, 128, 0.1));
  color: var(--text);
}

.toast-enter-from {
  opacity: 0;
  transform: translateY(8px) scale(0.97);
}
.toast-enter-active {
  transition: all 240ms var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1));
}
.toast-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.97);
}
.toast-leave-active {
  transition: all 0.18s ease-in;
  position: absolute;
  right: 0;
}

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
