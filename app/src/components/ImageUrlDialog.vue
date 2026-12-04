<script setup lang="ts">
/**
 * "Image from URL" dialog 2.0 — insert an external or data-URI image with
 * live thumbnail preview, natural dimension badge, and one-click display size
 * presets.
 *
 * Props (`open`) and emits (`confirm(url, alt)`, `cancel()`) remain 100%
 * backwards-compatible with App.vue. Selecting `Auto 100%` uses the native
 * `confirm` event to emit standard `![alt](url)`. Selecting a scaled preset
 * (`75%`, `50%`, `320px`) emits an escaped HTML `<img>` tag through the
 * `solomd:insert-markdown` event and closes via `cancel`.
 */
import { computed, nextTick, ref, watch } from 'vue';
import { DsModal, DsButton, DsInput } from '../ui';
import { useI18n } from '../i18n';

type SizePreset = 'auto' | 'large' | 'medium' | 'compact';
type PreviewState = 'idle' | 'loading' | 'loaded' | 'error';

const { t } = useI18n();

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'confirm', url: string, alt: string): void;
  (e: 'cancel'): void;
}>();

const url = ref('');
const alt = ref('');
const sizePreset = ref<SizePreset>('auto');
const previewState = ref<PreviewState>('idle');
const naturalSize = ref<{ w: number; h: number } | null>(null);
const urlRef = ref<InstanceType<typeof DsInput> | null>(null);

const sizeOptions: { id: SizePreset; labelKey: string; badge: string }[] = [
  { id: 'auto', labelKey: 'imageDialogPro.sizeAuto', badge: 'MD' },
  { id: 'large', labelKey: 'imageDialogPro.sizeLarge', badge: '75%' },
  { id: 'medium', labelKey: 'imageDialogPro.sizeMedium', badge: '50%' },
  { id: 'compact', labelKey: 'imageDialogPro.sizeCompact', badge: '320px' },
];

const trimmedUrl = computed(() => url.value.trim());

const isPreviewableUrl = computed(() => {
  const u = trimmedUrl.value;
  if (!u) return false;
  return /^(https?:\/\/\S+|data:image\/[a-zA-Z0-9.+-]+(?:;[^,]*)*,.+)$/i.test(u);
});

const previewScaleStyle = computed(() => {
  switch (sizePreset.value) {
    case 'large':
      return { maxWidth: '75%' };
    case 'medium':
      return { maxWidth: '50%' };
    case 'compact':
      return { maxWidth: '220px' };
    default:
      return { maxWidth: '100%' };
  }
});

watch(
  () => props.open,
  (o) => {
    if (o) {
      url.value = '';
      alt.value = '';
      sizePreset.value = 'auto';
      previewState.value = 'idle';
      naturalSize.value = null;
      nextTick(() => {
        // Focus the URL field; DsInput forwards to its <input>.
        (urlRef.value?.$el?.querySelector?.('input') as HTMLInputElement | undefined)?.focus();
      });
    }
  },
);

watch(
  () => trimmedUrl.value,
  () => {
    naturalSize.value = null;
    if (isPreviewableUrl.value) {
      previewState.value = 'loading';
    } else {
      previewState.value = 'idle';
    }
  },
);

function onImgLoad(e: Event) {
  const img = e.target as HTMLImageElement | null;
  if (!img) return;
  previewState.value = 'loaded';
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    naturalSize.value = { w: img.naturalWidth, h: img.naturalHeight };
  }
}

function onImgError() {
  previewState.value = 'error';
  naturalSize.value = null;
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildScaledSnippet(u: string, a: string, preset: Exclude<SizePreset, 'auto'>): string {
  const safeSrc = escapeHtmlAttr(u);
  const safeAlt = escapeHtmlAttr(a);
  if (preset === 'large') {
    return `<img src="${safeSrc}" alt="${safeAlt}" style="zoom:75%;" />`;
  }
  if (preset === 'medium') {
    return `<img src="${safeSrc}" alt="${safeAlt}" style="zoom:50%;" />`;
  }
  return `<img src="${safeSrc}" alt="${safeAlt}" width="320" />`;
}

function onConfirm() {
  const u = trimmedUrl.value;
  if (!u) return;
  const a = alt.value.trim();
  if (sizePreset.value === 'auto') {
    emit('confirm', u, a);
    return;
  }
  const snippet = buildScaledSnippet(u, a, sizePreset.value);
  window.dispatchEvent(
    new CustomEvent('solomd:insert-markdown', {
      detail: { snippet },
    }),
  );
  emit('cancel');
}
</script>

<template>
  <DsModal
    :model-value="open"
    :title="t('imageUrlDialog.title')"
    width="420px"
    head-padding="12px 16px 10px"
    body-padding="12px 16px"
    panel-class="iud-panel"
    @update:model-value="emit('cancel')"
  >
    <div class="iud-body">
      <div class="iud-field">
        <label class="iud-label">{{ t('imageUrlDialog.urlLabel') }}</label>
        <DsInput
          ref="urlRef"
          v-model="url"
          :placeholder="t('imageUrlDialog.urlPlaceholder')"
          @keydown.enter="onConfirm"
        />
      </div>

      <!-- Live thumbnail preview frame -->
      <div v-if="isPreviewableUrl" class="iud-preview" :class="`iud-preview--${previewState}`">
        <div class="iud-preview__head">
          <span class="iud-preview__title">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
            <span>{{ t('imageDialogPro.previewTitle') }}</span>
          </span>
          <span v-if="naturalSize" class="iud-preview__dim">
            {{ naturalSize.w }} × {{ naturalSize.h }}
          </span>
          <span v-else-if="previewState === 'loading'" class="iud-preview__status">
            {{ t('imageDialogPro.previewLoading') }}
          </span>
        </div>

        <div class="iud-preview__stage">
          <div v-if="previewState === 'loading'" class="iud-preview__loader" aria-live="polite">
            <span class="iud-preview__spinner" aria-hidden="true" />
            <span>{{ t('imageDialogPro.previewLoading') }}</span>
          </div>

          <div v-if="previewState === 'error'" class="iud-preview__error" role="status">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <span>{{ t('imageDialogPro.previewError') }}</span>
          </div>

          <img
            v-show="previewState === 'loaded'"
            :key="trimmedUrl"
            class="iud-preview__img"
            :src="trimmedUrl"
            :alt="alt.trim() || t('imageDialogPro.previewTitle')"
            :style="previewScaleStyle"
            referrerpolicy="no-referrer"
            @load="onImgLoad"
            @error="onImgError"
          />
        </div>
      </div>

      <div class="iud-field">
        <label class="iud-label">{{ t('imageUrlDialog.altLabel') }}</label>
        <DsInput v-model="alt" @keydown.enter="onConfirm" />
      </div>

      <!-- One-click display size presets -->
      <div class="iud-field iud-sizes">
        <span class="iud-label">{{ t('imageDialogPro.sizeLabel') }}</span>
        <div
          class="iud-presets"
          role="radiogroup"
          :aria-label="t('imageDialogPro.sizeLabel')"
        >
            <button
              v-for="opt in sizeOptions"
              :key="opt.id"
              type="button"
              role="radio"
              :aria-checked="sizePreset === opt.id"
              :title="t(opt.labelKey)"
              class="iud-preset"
              :class="{ 'iud-preset--active': sizePreset === opt.id }"
              @click="sizePreset = opt.id"
            >
              <span class="iud-preset__label">{{ t(opt.labelKey) }}</span>
            </button>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="iud-footer">
        <DsButton variant="ghost" size="sm" class="iud-foot-btn" @click="emit('cancel')">
          <span>{{ t('imageUrlDialog.cancel') }}</span>
          <kbd class="iud-kbd">Esc</kbd>
        </DsButton>
        <DsButton
          variant="primary"
          size="sm"
          class="iud-foot-btn"
          :disabled="!trimmedUrl"
          @click="onConfirm"
        >
          <span>{{ t('imageUrlDialog.insert') }}</span>
          <kbd class="iud-kbd iud-kbd--primary">↵</kbd>
        </DsButton>
      </div>
    </template>
  </DsModal>
</template>

<style scoped>
.iud-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.iud-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.iud-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted, var(--text));
}

/* Compact flat live preview frame */
.iud-preview {
  position: relative;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  overflow: hidden;
}

.iud-preview--error {
  border-color: color-mix(in srgb, var(--warning, #d4a017) 45%, var(--border));
}

.iud-preview__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
}

.iud-preview__title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
}

.iud-preview__title svg {
  color: var(--text-muted);
}

.iud-preview__dim {
  font-size: 11px;
  font-weight: 500;
  font-family: var(--font-mono, monospace);
  font-variant-numeric: tabular-nums;
  color: var(--text-muted);
}

.iud-preview__status {
  font-size: 11px;
  color: var(--text-faint, var(--text-muted));
}

.iud-preview__stage {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 110px;
  padding: 8px;
  box-sizing: border-box;
  background: var(--bg);
  overflow: hidden;
}

.iud-preview__img {
  display: block;
  max-height: 94px;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 4px;
  transition: max-width 180ms var(--ease, ease);
}

.iud-preview__loader {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.iud-preview__spinner {
  width: 13px;
  height: 13px;
  border-radius: 999px;
  border: 1.5px solid var(--border);
  border-top-color: var(--text-muted);
  animation: iud-spin 0.8s linear infinite;
}

@keyframes iud-spin {
  to {
    transform: rotate(360deg);
  }
}

.iud-preview__error {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--text-muted);
  background: color-mix(in srgb, var(--warning, #d4a017) 10%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--warning, #d4a017) 26%, var(--border));
}

.iud-preview__error svg {
  flex-shrink: 0;
  color: #d97706;
}

/* Flat 4-segment display size control (matches topbar segmented style) */
.iud-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-items: center;
  height: 28px;
  padding: 2px;
  gap: 2px;
  box-sizing: border-box;
  border-radius: 6px;
  background: color-mix(in srgb, var(--bg-hover, var(--border)) 72%, var(--bg-elev));
  border: 1px solid var(--border);
}

.iud-preset {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-width: 0;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  transition:
    background var(--dur-fast, 120ms) var(--ease, ease),
    color var(--dur-fast, 120ms) var(--ease, ease),
    box-shadow var(--dur-fast, 120ms) var(--ease, ease);
}

.iud-preset__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.iud-preset:hover:not(.iud-preset--active) {
  color: var(--text);
}

.iud-preset--active {
  background: var(--bg);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.iud-preset:focus-visible {
  outline: none;
  box-shadow: var(--ring, 0 0 0 2px var(--accent));
}

.iud-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
}

.iud-foot-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.iud-kbd {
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

.iud-kbd--primary {
  background: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.28);
  color: inherit;
}

@media (prefers-reduced-motion: reduce) {
  .iud-preview__spinner {
    animation: none;
  }
  .iud-preview__img,
  .iud-preset {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
/* Unscoped flat modal surface & narrow-viewport overrides for ImageUrlDialog */
.iud-panel {
  background: var(--bg) !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border: 1px solid var(--border) !important;
  border-radius: 12px !important;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.16) !important;
}

.iud-panel::before {
  display: none !important;
}

.iud-panel .ds-modal__foot {
  padding: 10px 16px !important;
}

:root[data-theme="dark"] .iud-panel {
  border-color: var(--border) !important;
  box-shadow: 0 20px 48px rgba(0, 0, 0, 0.5) !important;
}

:root[data-theme="dark"] .iud-panel .iud-preset--active {
  background: color-mix(in srgb, var(--text) 12%, var(--bg-elev));
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
}

:root.narrow-viewport .iud-panel {
  width: calc(100vw - 24px) !important;
  max-width: calc(100vw - 24px) !important;
}

:root.narrow-viewport .iud-panel .iud-presets {
  height: auto;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
}

:root.narrow-viewport .iud-panel .iud-preset {
  height: 30px;
  font-size: 12px;
  padding: 0 8px;
}

:root.narrow-viewport .iud-panel .iud-footer {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

:root.narrow-viewport .iud-panel .iud-foot-btn {
  min-height: 36px;
  justify-content: center;
}

:root.narrow-viewport .iud-panel .iud-kbd {
  display: none;
}
</style>
