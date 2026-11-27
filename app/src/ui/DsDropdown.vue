<script setup lang="ts">
import { ref, nextTick, onBeforeUnmount, watch } from 'vue';

export interface DsDropdownItem {
  value: string;
  label: string;
  disabled?: boolean;
}

const props = withDefaults(
  defineProps<{
    items: DsDropdownItem[];
    align?: 'start' | 'end';
  }>(),
  { align: 'start' },
);

const emit = defineEmits<{ select: [string] }>();

const open = ref(false);
const triggerRef = ref<HTMLElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const activeIndex = ref(-1);
const pos = ref<{ top: number; left: number; minWidth: number }>({
  top: 0,
  left: 0,
  minWidth: 0,
});

const enabledIndexes = () =>
  props.items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);

async function position() {
  const el = triggerRef.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  await nextTick();
  const menuW = menuRef.value?.offsetWidth ?? r.width;
  const menuH = menuRef.value?.offsetHeight ?? 200;
  let left = props.align === 'end' ? r.right - menuW : r.left;
  left = Math.max(8, Math.min(left, window.innerWidth - menuW - 8));
  const spaceBelow = window.innerHeight - r.bottom - 8;
  const top = spaceBelow >= menuH + 6 || spaceBelow >= r.top - 8
    ? r.bottom + 6
    : Math.max(8, r.top - 6 - menuH);
  pos.value = { top, left, minWidth: Math.max(r.width, 148) };
}

async function toggle() {
  open.value = !open.value;
  if (open.value) {
    activeIndex.value = enabledIndexes()[0] ?? -1;
    await position();
  }
}

function close() {
  open.value = false;
  activeIndex.value = -1;
}

function choose(item: DsDropdownItem) {
  if (item.disabled) return;
  emit('select', item.value);
  close();
}

function moveActive(delta: number) {
  const enabled = enabledIndexes();
  if (enabled.length === 0) return;
  const cur = enabled.indexOf(activeIndex.value);
  const next = cur < 0 ? 0 : (cur + delta + enabled.length) % enabled.length;
  activeIndex.value = enabled[next];
}

function onTriggerKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (!open.value) toggle();
  }
}

function onMenuKeydown(e: KeyboardEvent) {
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault();
      moveActive(1);
      break;
    case 'ArrowUp':
      e.preventDefault();
      moveActive(-1);
      break;
    case 'Enter':
      e.preventDefault();
      if (activeIndex.value >= 0) choose(props.items[activeIndex.value]);
      break;
    case 'Escape':
      e.preventDefault();
      close();
      triggerRef.value?.focus();
      break;
    case 'Tab':
      close();
      break;
  }
}

function onDocPointer(e: PointerEvent) {
  const t = e.target as Node;
  if (triggerRef.value?.contains(t) || menuRef.value?.contains(t)) return;
  close();
}

watch(open, (v) => {
  if (v) {
    document.addEventListener('pointerdown', onDocPointer, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
  } else {
    document.removeEventListener('pointerdown', onDocPointer, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('scroll', close, true);
  }
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointer, true);
  window.removeEventListener('resize', close);
  window.removeEventListener('scroll', close, true);
});
</script>

<template>
  <span class="ds-dropdown">
    <span
      ref="triggerRef"
      class="ds-dropdown__trigger"
      role="button"
      tabindex="0"
      :aria-expanded="open"
      aria-haspopup="menu"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <slot name="trigger" :open="open" />
    </span>

    <Teleport to="body">
      <ul
        v-if="open"
        ref="menuRef"
        class="ds-dropdown__menu"
        role="menu"
        tabindex="-1"
        :style="{
          top: `${pos.top}px`,
          left: `${pos.left}px`,
          minWidth: `${pos.minWidth}px`,
        }"
        @keydown="onMenuKeydown"
      >
        <li
          v-for="(it, i) in items"
          :key="it.value"
          class="ds-dropdown__item"
          :class="{
            'ds-dropdown__item--active': i === activeIndex,
            'ds-dropdown__item--disabled': it.disabled,
          }"
          role="menuitem"
          :aria-disabled="it.disabled || undefined"
          @mouseenter="!it.disabled && (activeIndex = i)"
          @click="choose(it)"
        >
          <slot name="item" :item="it">{{ it.label }}</slot>
        </li>
      </ul>
    </Teleport>
  </span>
</template>

<style scoped>
.ds-dropdown {
  display: inline-flex;
}
.ds-dropdown__trigger {
  display: inline-flex;
  border-radius: var(--r-md);
}
.ds-dropdown__trigger:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
</style>

<style>
/* Teleported to body, so menu styles are global and inherit Aurora glass tokens. */
.ds-dropdown__menu {
  position: fixed;
  z-index: calc(var(--z-toast, 15000) + 200);
  margin: 0;
  padding: 5px;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: color-mix(in srgb, var(--bg-elev) 94%, var(--bg));
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border));
  border-radius: 12px;
  box-shadow:
    var(--glass-shadow-pop, 0 14px 36px -6px rgba(15, 23, 42, 0.18), 0 4px 12px rgba(15, 23, 42, 0.08)),
    inset 0 1px 0 rgba(255, 255, 255, 0.45);
  max-height: 60vh;
  overflow-x: hidden;
  overflow-y: auto;
  animation: catstepSelectPopDown 180ms var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1)) both;
}
.ds-dropdown__item {
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease;
}
.ds-dropdown__item--active {
  background: color-mix(in srgb, var(--accent) 10%, var(--bg-hover));
  color: var(--accent);
}
.ds-dropdown__item--disabled {
  color: var(--text-faint);
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
