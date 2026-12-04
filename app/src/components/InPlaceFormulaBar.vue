<script setup lang="ts">
/**
 * InPlaceFormulaBar — lightweight floating formula bar with live preview,
 * symbol palette, error status, and quick actions directly adjacent to
 * the math formula being edited.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import katex from 'katex';
import { useI18n } from '../i18n';

const props = defineProps<{
  top: number;
  left: number;
  latex: string;
  display: boolean;
}>();

const emit = defineEmits<{
  (e: 'insert', text: string, caret?: number): void;
  (e: 'toggle-display'): void;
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
  const barWidth = Math.min(460, maxWidth);
  const maxLeft = Math.max(12, vw - barWidth - 12);
  const clampedLeft = Math.max(12, Math.min(maxLeft, props.left));
  const minTop = 52;
  const estHeight = vh <= 440 ? 112 : 160;
  const maxTop = Math.max(minTop, vh - estHeight);
  const clampedTop = Math.max(minTop, Math.min(maxTop, props.top));
  return {
    top: `${clampedTop}px`,
    left: `${clampedLeft}px`,
    maxWidth: `${maxWidth}px`,
  };
});

const rendered = computed<{ html: string; error: string }>(() => {
  const src = props.latex.trim();
  if (!src) return { html: `<span class="katex-empty">${t('formulaEditor.livePreview')}</span>`, error: '' };
  try {
    const html = katex.renderToString(src, {
      displayMode: props.display,
      throwOnError: true,
      macros: { '\\label': '\\text{}' },
    });
    return { html, error: '' };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Strip "KaTeX parse error: " prefix if present for cleaner inline display
    const cleanMsg = msg.replace(/^KaTeX parse error:\s*/i, '');
    return { html: '', error: cleanMsg };
  }
});

interface PaletteItem {
  label: string;
  insert: string;
  caret?: number;
  title?: string;
}

const COMMON_SYMBOLS: PaletteItem[] = [
  { label: 'a/b', insert: '\\frac{}{}', caret: 6, title: 'a/b' },
  { label: '√', insert: '\\sqrt{}', caret: 6, title: 'sqrt' },
  { label: 'xⁿ', insert: '^{}', caret: 2, title: 'sup' },
  { label: 'xₙ', insert: '_{}', caret: 2, title: 'sub' },
  { label: '∑', insert: '\\sum_{i=1}^{n} ', caret: 15, title: 'sum' },
  { label: '∫', insert: '\\int_{a}^{b} ', caret: 13, title: 'int' },
  { label: 'lim', insert: '\\lim_{x \\to 0} ', caret: 15, title: 'lim' },
  { label: '()', insert: '\\left( \\right)', caret: 7, title: '( )' },
  { label: 'matrix', insert: '\\begin{pmatrix}\n a & b \\\\\n c & d\n\\end{pmatrix}', caret: 17, title: 'matrix' },
  { label: 'α', insert: '\\alpha ', title: 'alpha' },
  { label: 'β', insert: '\\beta ', title: 'beta' },
  { label: 'θ', insert: '\\theta ', title: 'theta' },
  { label: 'λ', insert: '\\lambda ', title: 'lambda' },
  { label: 'π', insert: '\\pi ', title: 'pi' },
  { label: 'σ', insert: '\\sigma ', title: 'sigma' },
  { label: 'ω', insert: '\\omega ', title: 'omega' },
  { label: 'Δ', insert: '\\Delta ', title: 'Delta' },
  { label: '≤', insert: '\\le ', title: '\\le' },
  { label: '≥', insert: '\\ge ', title: '\\ge' },
  { label: '≠', insert: '\\ne ', title: '\\ne' },
  { label: '≈', insert: '\\approx ', title: '\\approx' },
  { label: '±', insert: '\\pm ', title: '\\pm' },
  { label: '×', insert: '\\times ', title: '\\times' },
  { label: '÷', insert: '\\div ', title: '\\div' },
  { label: '·', insert: '\\cdot ', title: '\\cdot' },
  { label: '∞', insert: '\\infty ', title: '\\infty' },
  { label: '→', insert: '\\to ', title: '\\to' },
  { label: '∈', insert: '\\in ', title: '\\in' },
];

function insertPaletteItem(item: PaletteItem) {
  if (item.label === 'matrix' && !props.display) {
    emit('insert', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', 16);
    return;
  }
  emit('insert', item.insert, item.caret);
}
</script>

<template>
  <div class="inplace-formula-bar" :style="style" @mousedown.prevent @click.stop>
    <!-- Header / Live Preview -->
    <div class="formula-preview-strip">
      <div v-if="rendered.html" class="formula-render" v-html="rendered.html"></div>
      <div v-else class="formula-error" :title="rendered.error">
        <span class="error-badge">{{ t('formulaEditor.syntaxError') }}</span>
        <span class="error-text">{{ rendered.error }}</span>
      </div>

      <div class="formula-head-actions">
        <div v-jelly-glider="'pill'" class="formula-mode-seg">
          <button
            type="button"
            class="formula-mode-btn"
            :class="{ 'is-active': !display }"
            :title="t('formulaEditor.switchInline')"
            @click="display && emit('toggle-display')"
          >{{ t('formulaEditor.inline') }}</button>
          <button
            type="button"
            class="formula-mode-btn"
            :class="{ 'is-active': display }"
            :title="t('formulaEditor.switchBlock')"
            @click="!display && emit('toggle-display')"
          >{{ t('formulaEditor.block') }}</button>
        </div>
        <button
          type="button"
          class="formula-btn"
          :title="t('formulaEditor.heading')"
          :aria-label="t('formulaEditor.heading')"
          @click="emit('open-full')"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9.5 2.5h4v4" />
            <path d="M6.5 13.5h-4v-4" />
            <path d="M13.5 2.5L9 7" />
            <path d="M2.5 13.5L7 9" />
          </svg>
        </button>
        <button
          type="button"
          class="formula-btn formula-btn--close"
          :title="t('common.close')"
          :aria-label="t('common.close')"
          @click="emit('close')"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
            <line x1="4" y1="4" x2="12" y2="12" />
            <line x1="12" y1="4" x2="4" y2="12" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Quick Math Symbol Palette -->
    <div class="formula-palette">
      <button
        v-for="item in COMMON_SYMBOLS"
        :key="item.label"
        class="palette-btn"
        :title="item.title || item.label"
        @click="insertPaletteItem(item)"
      >
        {{ item.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.inplace-formula-bar {
  position: fixed;
  z-index: 1200;
  display: flex;
  flex-direction: column;
  width: min(440px, 92vw);
  background: var(--bg-elev, #f7f6f3);
  border: 1px solid var(--border, #e9e9e7);
  border-radius: 8px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.12);
  font-family: var(--font-ui, sans-serif);
  font-size: 12px;
  color: var(--text, #333);
  user-select: none;
  animation: fadeIn 0.16s var(--ease, ease-out);
  overflow: hidden;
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

.formula-preview-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: var(--bg);
  border-bottom: 1px solid var(--border, #e9e9e7);
  min-height: 34px;
}

.formula-render {
  flex: 1;
  overflow-x: auto;
  overflow-y: hidden;
  font-size: 13.5px;
  max-height: 46px;
  display: flex;
  align-items: center;
}

:deep(.katex-empty) {
  color: var(--text-faint, #999);
  font-style: italic;
  font-size: 12px;
}

.formula-error {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  color: var(--danger, #d64545);
}

.error-badge {
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.error-text {
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.85;
}

.formula-head-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.formula-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.formula-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.formula-mode-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  gap: 1px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--bg-hover) 72%, var(--bg-elev));
  border: 1px solid var(--border);
  --jelly-bg: var(--bg);
  --jelly-radius: 4px;
}

.formula-mode-btn {
  height: 20px;
  padding: 0 7px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.14s ease;
}

.formula-mode-btn.is-active {
  color: var(--text);
  font-weight: 600;
}

.formula-mode-seg:not([data-jelly-ready="true"]) .formula-mode-btn.is-active {
  background: var(--bg);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.formula-btn--close {
  color: var(--text-muted);
}

.formula-palette {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 4px 6px;
  max-height: 64px;
  overflow-y: auto;
  background: var(--bg-elev);
}

.palette-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text);
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.palette-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border);
  color: var(--accent);
}
</style>

<style>
:root.narrow-viewport .inplace-formula-bar {
  width: min(460px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  box-sizing: border-box;
}

:root.narrow-viewport .inplace-formula-bar .formula-preview-strip {
  padding: 6px 8px;
  gap: 6px;
}

:root.narrow-viewport .inplace-formula-bar .formula-btn,
:root.narrow-viewport .inplace-formula-bar .formula-btn--close {
  min-width: 28px;
  height: 28px;
}

:root.narrow-viewport .inplace-formula-bar .formula-mode-btn {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
}

:root.narrow-viewport .inplace-formula-bar .formula-palette {
  flex-wrap: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  gap: 4px;
  padding: 6px 8px;
  max-height: none;
}

:root.narrow-viewport .inplace-formula-bar .formula-palette::-webkit-scrollbar {
  display: none;
}

:root.narrow-viewport .inplace-formula-bar .palette-btn {
  flex-shrink: 0;
  min-width: 32px;
  height: 32px;
  padding: 0 8px;
  font-size: 13px;
}

@media (max-height: 440px) {
  .inplace-formula-bar {
    max-width: calc(100vw - 24px);
    max-height: calc(100dvh - 64px);
    box-sizing: border-box;
  }

  .inplace-formula-bar .formula-preview-strip {
    padding: 5px 8px;
    min-height: 34px;
  }

  .inplace-formula-bar .formula-palette {
    flex-wrap: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    padding: 4px 6px;
    max-height: 40px;
  }

  .inplace-formula-bar .formula-palette::-webkit-scrollbar {
    display: none;
  }

  .inplace-formula-bar .palette-btn {
    flex-shrink: 0;
    min-width: 28px;
    height: 28px;
  }
}
</style>
