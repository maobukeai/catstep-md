<script setup lang="ts">
/**
 * InPlaceTableToolbar — sleek floating toolbar directly adjacent to a Markdown table.
 *
 * Provides quick in-place actions without interrupting writing flow:
 * - Insert Row (Above / Below)
 * - Delete Row
 * - Insert Column (Left / Right)
 * - Delete Column
 * - Align (Left / Center / Right)
 * - Full Grid Editor
 * - Delete Table
 * - Close Floating Bar
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from '../i18n';
import type { TableAlign } from '../lib/markdown-table';

const props = withDefaults(
  defineProps<{
    top: number;
    left: number;
    align?: TableAlign;
    canDeleteRow?: boolean;
    canDeleteCol?: boolean;
  }>(),
  {
    align: null,
    canDeleteRow: true,
    canDeleteCol: true,
  },
);

const emit = defineEmits<{
  (e: 'action', type: 'insertRowAbove' | 'insertRowBelow' | 'deleteRow' | 'insertColLeft' | 'insertColRight' | 'deleteCol' | 'alignLeft' | 'alignCenter' | 'alignRight' | 'deleteTable'): void;
  (e: 'open-full'): void;
  (e: 'close'): void;
}>();

const { t } = useI18n();

const viewportW = ref(typeof window !== 'undefined' ? window.innerWidth : 1024);
const viewportH = ref(typeof window !== 'undefined' ? window.innerHeight : 768);

function syncViewport() {
  if (typeof window === 'undefined') return;
  viewportW.value = window.visualViewport?.width ?? window.innerWidth;
  viewportH.value = window.visualViewport?.height ?? window.innerHeight;
}

onMounted(() => {
  syncViewport();
  window.addEventListener('resize', syncViewport, { passive: true });
  window.addEventListener('orientationchange', syncViewport, { passive: true });
  window.visualViewport?.addEventListener('resize', syncViewport, { passive: true });
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', syncViewport);
  window.removeEventListener('orientationchange', syncViewport);
  window.visualViewport?.removeEventListener('resize', syncViewport);
});

const style = computed(() => {
  const vw = Math.max(240, viewportW.value);
  const vh = Math.max(200, viewportH.value);
  const maxWidth = Math.max(120, vw - 24);
  const toolbarWidth = Math.min(440, maxWidth);
  const maxLeft = Math.max(12, vw - toolbarWidth - 12);
  const clampedLeft = Math.max(12, Math.min(maxLeft, props.left));
  const minTop = 52;
  const maxTop = Math.max(minTop, vh - 56);
  const clampedTop = Math.max(minTop, Math.min(maxTop, props.top));
  return {
    top: `${clampedTop}px`,
    left: `${clampedLeft}px`,
    maxWidth: `${maxWidth}px`,
  };
});
</script>

<template>
  <div class="inplace-tbl-toolbar" :style="style" @mousedown.prevent @click.stop>
    <!-- Row Actions Group -->
    <div class="btn-group">
      <span class="group-label" :title="t('tableEditor.row')">{{ t('tableEditor.row') }}</span>
      <button
        type="button"
        class="tbl-tool-btn"
        :title="t('tableEditor.rowAbove')"
        :aria-label="t('tableEditor.rowAbove')"
        @click="emit('action', 'insertRowAbove')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <!-- Table row below -->
          <rect x="2" y="8.5" width="12" height="5" rx="1" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.2" />
          <!-- Up arrow above -->
          <path d="M8 6.5V1.5M5.5 3.5L8 1l2.5 2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        class="tbl-tool-btn"
        :title="t('tableEditor.rowBelow')"
        :aria-label="t('tableEditor.rowBelow')"
        @click="emit('action', 'insertRowBelow')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <!-- Table row above -->
          <rect x="2" y="2.5" width="12" height="5" rx="1" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.2" />
          <!-- Down arrow below -->
          <path d="M8 9.5v5M5.5 12.5L8 15l2.5-2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        class="tbl-tool-btn tbl-tool-btn--danger"
        :disabled="!canDeleteRow"
        :title="t('tableEditor.rowDelete')"
        :aria-label="t('tableEditor.rowDelete')"
        @click="emit('action', 'deleteRow')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <!-- Dashed row with cross -->
          <rect x="2" y="4" width="12" height="8" rx="1" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 1.5" fill="none" />
          <path d="M6 6l4 4M10 6l-4 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none" />
        </svg>
      </button>
    </div>

    <div class="toolbar-sep" aria-hidden="true"></div>

    <!-- Column Actions Group -->
    <div class="btn-group">
      <span class="group-label" :title="t('tableEditor.column')">{{ t('tableEditor.column') }}</span>
      <button
        type="button"
        class="tbl-tool-btn"
        :title="t('tableEditor.colLeft')"
        :aria-label="t('tableEditor.colLeft')"
        @click="emit('action', 'insertColLeft')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <!-- Table col on right -->
          <rect x="8.5" y="2" width="5" height="12" rx="1" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.2" />
          <!-- Left arrow on left -->
          <path d="M6.5 8H1.5M3.5 5.5L1 8l2.5 2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        class="tbl-tool-btn"
        :title="t('tableEditor.colRight')"
        :aria-label="t('tableEditor.colRight')"
        @click="emit('action', 'insertColRight')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <!-- Table col on left -->
          <rect x="2.5" y="2" width="5" height="12" rx="1" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.2" />
          <!-- Right arrow on right -->
          <path d="M9.5 8h5M12.5 5.5L15 8l-2.5 2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        class="tbl-tool-btn tbl-tool-btn--danger"
        :disabled="!canDeleteCol"
        :title="t('tableEditor.colDelete')"
        :aria-label="t('tableEditor.colDelete')"
        @click="emit('action', 'deleteCol')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <!-- Dashed col with cross -->
          <rect x="4" y="2" width="8" height="12" rx="1" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 1.5" fill="none" />
          <path d="M6 6l4 4M10 6l-4 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none" />
        </svg>
      </button>
    </div>

    <div class="toolbar-sep" aria-hidden="true"></div>

    <!-- Alignment Group (inherits Scheme 1 jelly gliding) -->
    <div v-jelly-glider="'pill'" class="btn-group btn-group--align">
      <button
        type="button"
        class="tbl-tool-btn"
        :class="{ active: align === 'left' }"
        :title="t('editorCtx.alignLeft')"
        :aria-label="t('editorCtx.alignLeft')"
        @click="emit('action', 'alignLeft')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <line x1="2.5" y1="4" x2="13.5" y2="4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          <line x1="2.5" y1="8" x2="9.5" y2="8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          <line x1="2.5" y1="12" x2="11.5" y2="12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
      </button>
      <button
        type="button"
        class="tbl-tool-btn"
        :class="{ active: align === 'center' }"
        :title="t('editorCtx.alignCenter')"
        :aria-label="t('editorCtx.alignCenter')"
        @click="emit('action', 'alignCenter')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <line x1="2.5" y1="4" x2="13.5" y2="4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          <line x1="4.5" y1="8" x2="11.5" y2="8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          <line x1="3.5" y1="12" x2="12.5" y2="12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
      </button>
      <button
        type="button"
        class="tbl-tool-btn"
        :class="{ active: align === 'right' }"
        :title="t('editorCtx.alignRight')"
        :aria-label="t('editorCtx.alignRight')"
        @click="emit('action', 'alignRight')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <line x1="2.5" y1="4" x2="13.5" y2="4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          <line x1="6.5" y1="8" x2="13.5" y2="8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          <line x1="4.5" y1="12" x2="13.5" y2="12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
      </button>
    </div>

    <div class="toolbar-sep" aria-hidden="true"></div>

    <!-- Table Level Actions -->
    <div class="btn-group">
      <button
        type="button"
        class="tbl-tool-btn"
        :title="t('tableEditor.heading')"
        :aria-label="t('tableEditor.heading')"
        @click="emit('open-full')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <rect x="2" y="2.5" width="12" height="11" rx="1.5" stroke="currentColor" stroke-width="1.2" fill="none" />
          <line x1="2" y1="6.5" x2="14" y2="6.5" stroke="currentColor" stroke-width="1.2" />
          <line x1="7.5" y1="2.5" x2="7.5" y2="13.5" stroke="currentColor" stroke-width="1.2" />
          <line x1="2" y1="10" x2="14" y2="10" stroke="currentColor" stroke-width="1.2" />
        </svg>
      </button>
      <button
        type="button"
        class="tbl-tool-btn tbl-tool-btn--danger"
        :title="t('editorCtx.deleteTable')"
        :aria-label="t('editorCtx.deleteTable')"
        @click="emit('action', 'deleteTable')"
      >
        <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
          <path d="M2.5 4.5h11" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" fill="none" />
          <path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5" stroke="currentColor" stroke-width="1.2" fill="none" />
          <path d="M4 4.5l.8 8.2a1.2 1.2 0 0 0 1.2 1.1h4a1.2 1.2 0 0 0 1.2-1.1l.8-8.2" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" fill="none" />
          <line x1="6.5" y1="7.5" x2="6.5" y2="11" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
          <line x1="9.5" y1="7.5" x2="9.5" y2="11" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
        </svg>
      </button>
    </div>

    <div class="toolbar-sep" aria-hidden="true"></div>

    <!-- Dismiss Button -->
    <button
      type="button"
      class="tbl-tool-btn tbl-tool-btn--close"
      :title="t('common.close')"
      :aria-label="t('common.close')"
      @click="emit('close')"
    >
      <svg viewBox="0 0 16 16" class="btn-svg" aria-hidden="true">
        <line x1="4.5" y1="4.5" x2="11.5" y2="11.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        <line x1="11.5" y1="4.5" x2="4.5" y2="11.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.inplace-tbl-toolbar {
  position: fixed;
  z-index: 1200;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px 6px;
  background: var(--bg-elev, #f7f6f3);
  border: 1px solid var(--border, #e9e9e7);
  border-radius: 8px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.12);
  font-family: var(--font-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
  font-size: 12px;
  color: var(--text, #333);
  user-select: none;
  animation: fadeIn 0.16s var(--ease, ease-out);
}

@media (max-width: 640px) {
  .inplace-tbl-toolbar {
    max-width: calc(100vw - 24px);
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
  }
  .inplace-tbl-toolbar::-webkit-scrollbar {
    display: none;
  }
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.btn-group {
  display: inline-flex;
  align-items: center;
  gap: 1px;
}
.btn-group--align {
  padding: 1px;
  border-radius: 6px;
  --jelly-bg: var(--bg);
  --jelly-radius: 5px;
  --jelly-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
.btn-group--align[data-jelly-ready="true"] .tbl-tool-btn.active {
  background: transparent;
  border-color: transparent;
}

.group-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-faint, var(--text-muted, #888));
  padding: 0 3px;
  line-height: 1;
  user-select: none;
}

.toolbar-sep {
  width: 1px;
  height: 14px;
  background: var(--border, #e9e9e7);
  margin: 0 3px;
  flex-shrink: 0;
}

.tbl-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted, #666);
  cursor: pointer;
  outline: none;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.tbl-tool-btn:hover:not(:disabled) {
  background: var(--bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--text, #111);
}

.tbl-tool-btn:active:not(:disabled) {
  background: var(--bg-active, rgba(0, 0, 0, 0.1));
}

.tbl-tool-btn.active {
  background: var(--bg);
  color: var(--accent, #0366d6);
  border-color: var(--border);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}

.tbl-tool-btn--danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger, #e53e3e) 10%, transparent);
  color: var(--danger, #e53e3e);
}

.tbl-tool-btn--close {
  color: var(--text-muted, #888);
}

.tbl-tool-btn--close:hover {
  color: var(--text, #333);
}

.tbl-tool-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.btn-svg {
  width: 13px;
  height: 13px;
  display: block;
}
</style>

<style>
:root.narrow-viewport .inplace-tbl-toolbar {
  max-width: calc(100vw - 24px);
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  padding: 5px 8px;
  gap: 4px;
  box-sizing: border-box;
}

:root.narrow-viewport .inplace-tbl-toolbar::-webkit-scrollbar {
  display: none;
}

:root.narrow-viewport .inplace-tbl-toolbar .btn-group,
:root.narrow-viewport .inplace-tbl-toolbar .toolbar-sep,
:root.narrow-viewport .inplace-tbl-toolbar .tbl-tool-btn {
  flex-shrink: 0;
}

:root.narrow-viewport .inplace-tbl-toolbar .tbl-tool-btn {
  min-width: 32px;
  min-height: 32px;
  width: 32px;
  height: 32px;
  border-radius: 7px;
}

@media (max-height: 440px) {
  .inplace-tbl-toolbar {
    max-width: calc(100vw - 24px);
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    padding: 3px 6px;
    box-sizing: border-box;
  }

  .inplace-tbl-toolbar::-webkit-scrollbar {
    display: none;
  }

  .inplace-tbl-toolbar .btn-group,
  .inplace-tbl-toolbar .toolbar-sep,
  .inplace-tbl-toolbar .tbl-tool-btn {
    flex-shrink: 0;
  }

  :root.narrow-viewport .inplace-tbl-toolbar .tbl-tool-btn {
    min-width: 28px;
    min-height: 28px;
    width: 28px;
    height: 28px;
  }
}
</style>
