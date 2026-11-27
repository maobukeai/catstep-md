<script setup lang="ts">
export interface DsSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

withDefaults(
  defineProps<{
    modelValue?: string;
    options: DsSelectOption[];
    disabled?: boolean;
    size?: 'sm' | 'md';
  }>(),
  { size: 'md' },
);

const emit = defineEmits<{ 'update:modelValue': [string] }>();

function onChange(e: Event) {
  emit('update:modelValue', (e.target as HTMLSelectElement).value);
}
</script>

<template>
  <div class="ds-select" :class="`ds-select--${size}`">
    <select
      class="ds-select__native"
      :value="modelValue"
      :disabled="disabled"
      @change="onChange"
    >
      <option
        v-for="opt in options"
        :key="opt.value"
        :value="opt.value"
        :disabled="opt.disabled"
      >
        {{ opt.label }}
      </option>
    </select>
    <svg
      class="ds-select__chevron"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.3"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  </div>
</template>

<style scoped>
.ds-select {
  position: relative;
  display: inline-flex;
  width: 100%;
}
.ds-select__native {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  font-family: inherit;
  color: var(--text);
  background: color-mix(in srgb, var(--bg-elev) 72%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--border) 92%, transparent);
  border-radius: 8px;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease),
    box-shadow var(--dur-fast) var(--ease),
    background-color var(--dur-fast) var(--ease);
}
.ds-select__native:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--accent) 46%, var(--border));
  background: color-mix(in srgb, var(--accent) 4%, var(--bg-elev));
}
.ds-select__native:focus-visible,
.ds-select__native:focus,
.ds-select__native[data-catstep-select-open="true"] {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);
}
.ds-select__native:disabled {
  opacity: 0.5;
  cursor: default;
}
.ds-select__chevron {
  position: absolute;
  right: 9px;
  top: 50%;
  transform: translateY(-50%);
  pointer-events: none;
  color: var(--text-muted);
  transition: transform 180ms var(--ease-spring, ease), color 150ms ease;
}
.ds-select__native[data-catstep-select-open="true"] + .ds-select__chevron {
  transform: translateY(-50%) rotate(180deg);
  color: var(--accent);
}
.ds-select--sm .ds-select__native {
  height: 32px;
  padding: 0 var(--sp-5) 0 var(--sp-3);
  font-size: 12px;
}
.ds-select--md .ds-select__native {
  height: 36px;
  padding: 0 var(--sp-5) 0 var(--sp-3);
  font-size: 13px;
}
</style>
