<script setup lang="ts">
import { ref } from 'vue';
import { vJellyGlider, type JellyGliderVariant } from '../directives/vJellyGlider';

export interface DsSegmentedOption {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: DsSegmentedOption[];
    size?: 'sm' | 'md';
    variant?: Extract<JellyGliderVariant, 'pill' | 'accent-pill'>;
    ariaLabel?: string;
  }>(),
  {
    size: 'sm',
    variant: 'pill',
  },
);

const emit = defineEmits<{ 'update:modelValue': [string] }>();
const hostRef = ref<HTMLElement | null>(null);

function select(opt: DsSegmentedOption) {
  if (opt.disabled || opt.value === props.modelValue) return;
  emit('update:modelValue', opt.value);
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') {
    return;
  }
  e.preventDefault();
  const enabled = props.options.filter((o) => !o.disabled);
  if (enabled.length === 0) return;
  const curIdx = enabled.findIndex((o) => o.value === props.modelValue);
  let next = curIdx;
  if (e.key === 'ArrowRight') next = (curIdx + 1) % enabled.length;
  else if (e.key === 'ArrowLeft') next = (curIdx - 1 + enabled.length) % enabled.length;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = enabled.length - 1;
  const target = enabled[next];
  emit('update:modelValue', target.value);
  requestAnimationFrame(() => {
    hostRef.value
      ?.querySelector<HTMLElement>(`[data-seg-val="${CSS.escape(target.value)}"]`)
      ?.focus();
  });
}
</script>

<template>
  <div
    ref="hostRef"
    v-jelly-glider="{ variant }"
    class="ds-segmented"
    :class="[`ds-segmented--${size}`, `ds-segmented--${variant}`]"
    role="tablist"
    :aria-label="ariaLabel"
    @keydown="onKeydown"
  >
    <button
      v-for="opt in options"
      :key="opt.value"
      type="button"
      role="tab"
      class="ds-segmented__btn"
      :class="{ 'is-active': opt.value === modelValue }"
      :data-seg-val="opt.value"
      :aria-selected="opt.value === modelValue"
      :tabindex="opt.value === modelValue ? 0 : -1"
      :disabled="opt.disabled"
      :title="opt.title"
      @click="select(opt)"
    >
      <slot name="option" :option="opt" :active="opt.value === modelValue">
        {{ opt.label }}
      </slot>
    </button>
  </div>
</template>

<style scoped>
.ds-segmented {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  gap: 2px;
  border-radius: var(--r-md);
  border: 1px solid var(--glass-border, var(--border));
  background: color-mix(in srgb, var(--bg-hover, var(--border)) 72%, transparent);
  user-select: none;
  --jelly-radius: 6px;
}

.ds-segmented__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--dur-fast) var(--ease);
}

.ds-segmented--sm .ds-segmented__btn {
  height: 24px;
  padding: 0 9px;
  font-size: 12px;
}

.ds-segmented--md .ds-segmented__btn {
  height: 28px;
  padding: 0 12px;
  font-size: 13px;
}

.ds-segmented__btn:hover:not(.is-active):not(:disabled) {
  color: var(--text);
}

.ds-segmented__btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.ds-segmented__btn:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.ds-segmented--pill .ds-segmented__btn.is-active {
  color: var(--accent);
  font-weight: 600;
}

.ds-segmented--accent-pill .ds-segmented__btn.is-active {
  color: var(--accent-fg, #ffffff);
  font-weight: 600;
}

/* Fallback before v-jelly-glider measures first frame */
.ds-segmented--pill:not([data-jelly-ready="true"]) .ds-segmented__btn.is-active {
  background: var(--bg);
  box-shadow: var(--sh-1);
}

.ds-segmented--accent-pill:not([data-jelly-ready="true"]) .ds-segmented__btn.is-active {
  background: var(--accent);
}
</style>
