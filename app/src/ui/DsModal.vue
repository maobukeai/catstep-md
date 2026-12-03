<script lang="ts">
const openModals: symbol[] = [];
</script>

<script setup lang="ts">
import { ref, watch, nextTick, onBeforeUnmount } from 'vue';

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    title?: string;
    closeOnBackdrop?: boolean;
    width?: string;
    height?: string;
    minHeight?: string;
    /**
     * Whether to teleport the modal to <body>. Defaults to true (the modal
     * self-teleports, so callers don't need their own <Teleport> wrapper).
     * Pass `false` when the caller is already inside a <Teleport to="body">
     * (e.g. a dialog mounted under an existing teleport in App.vue) to avoid
     * a redundant nested teleport.
     */
    teleport?: boolean;
    zIndex?: number | string;
    panelClass?: string;
    bodyPadding?: string;
    headPadding?: string;
  }>(),
  { closeOnBackdrop: true, width: '480px', teleport: true },
);

defineOptions({
  inheritAttrs: false,
});

const emit = defineEmits<{ 'update:modelValue': [boolean] }>();

const panelRef = ref<HTMLElement | null>(null);
const modalId = Symbol();
let lastFocused: HTMLElement | null = null;

function close() {
  emit('update:modelValue', false);
}

function focusables(): HTMLElement[] {
  if (!panelRef.value) return [];
  return Array.from(
    panelRef.value.querySelectorAll<HTMLElement>(
      'a[href],button:not([disabled]),textarea,input,select,[tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function onKeydown(e: KeyboardEvent) {
  if (openModals[openModals.length - 1] !== modalId || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    close();
    return;
  }
  if (e.key === 'Tab') {
    const items = focusables();
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement as HTMLElement;
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

function onBackdrop() {
  if (props.closeOnBackdrop) close();
}

function releaseFocus() {
  const index = openModals.indexOf(modalId);
  if (index === -1) return;
  const wasTop = index === openModals.length - 1;
  openModals.splice(index, 1);
  document.removeEventListener('keydown', onKeydown, true);
  if (wasTop && lastFocused?.isConnected) lastFocused.focus({ preventScroll: true });
  lastFocused = null;
}

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      openModals.push(modalId);
      lastFocused = document.activeElement as HTMLElement;
      document.addEventListener('keydown', onKeydown, true);
      await nextTick();
      if (openModals[openModals.length - 1] !== modalId) return;
      const bodyFocusable = panelRef.value?.querySelector<HTMLElement>(
        '.ds-modal__body .settings__nav-item--active, .ds-modal__body a[href], .ds-modal__body button:not([disabled]):not(.ds-modal__close), .ds-modal__body textarea, .ds-modal__body input, .ds-modal__body select'
      );
      (bodyFocusable ?? panelRef.value)?.focus({ preventScroll: true });
    } else {
      releaseFocus();
    }
  },
  { immediate: true },
);

onBeforeUnmount(releaseFocus);
</script>

<template>
  <Teleport to="body" :disabled="!teleport">
    <div
      v-if="modelValue"
      class="ds-modal"
      role="presentation"
      :style="zIndex ? { zIndex } : undefined"
    >
      <div class="ds-modal__backdrop" @click="onBackdrop" />
      <div
        ref="panelRef"
        class="ds-modal__panel"
        :class="[$attrs.class, panelClass]"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        tabindex="-1"
        :style="{ width, height, minHeight }"
      >
        <header
          v-if="title || $slots.header"
          class="ds-modal__head"
          :style="headPadding ? { padding: headPadding } : undefined"
        >
          <slot name="header">
            <h2 class="ds-modal__title">{{ title }}</h2>
          </slot>
          <button
            class="ds-modal__close"
            type="button"
            aria-label="Close"
            @click="close"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </header>
        <div
          class="ds-modal__body"
          :style="bodyPadding !== undefined ? { padding: bodyPadding } : undefined"
        >
          <slot />
        </div>
        <footer v-if="$slots.footer" class="ds-modal__foot">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ds-modal {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--sp-5);
}
.ds-modal__backdrop {
  position: absolute;
  inset: 0;
  background: rgba(8, 12, 22, 0.46);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  animation: ds-modal-fade var(--dur) var(--ease);
}
.ds-modal__panel {
  position: relative;
  max-width: calc(100vw - var(--sp-6));
  max-height: calc(100vh - var(--sp-6));
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--bg-elev) 96%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--accent) 18%, var(--border));
  border-radius: 18px;
  box-shadow:
    0 28px 72px -14px rgba(15, 23, 42, 0.34),
    0 0 0 1px color-mix(in srgb, var(--accent) 10%, transparent);
  overflow: hidden;
  animation: ds-modal-pop 200ms var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1));
}
.ds-modal__panel::before {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: 92px;
  background:
    radial-gradient(420px 92px at 18% 0%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 72%),
    radial-gradient(360px 84px at 84% 0%, color-mix(in srgb, var(--accent) 6%, transparent), transparent 70%);
  pointer-events: none;
  z-index: 0;
}
.ds-modal__panel:focus-visible {
  outline: none;
}
.ds-modal__head {
  position: relative;
  z-index: 1;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: 12px 18px;
  background: transparent;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
}
.ds-modal__title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text);
}
.ds-modal__close {
  background: transparent;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  border-radius: 999px;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.ds-modal__close:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.ds-modal__close:focus {
  outline: none;
}
.ds-modal__close:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--accent);
}
.ds-modal__body {
  position: relative;
  z-index: 1;
  flex: 1;
  min-height: 0;
  padding: var(--sp-5);
  overflow-y: auto;
  color: var(--text);
  font-size: 13px;
}
.ds-modal__foot {
  position: relative;
  z-index: 1;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-2);
  padding: var(--sp-4) var(--sp-5);
  border-top: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
}
@keyframes ds-modal-fade {
  from {
    opacity: 0;
  }
}
@keyframes ds-modal-pop {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
}
</style>
