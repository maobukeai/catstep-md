<script setup lang="ts">
/**
 * InPlaceFormulaBar — lightweight floating formula bar with live preview,
 * symbol palette, error status, and quick actions directly adjacent to
 * the math formula being edited.
 */
import { computed } from 'vue';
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

const style = computed(() => {
  const barWidth = Math.min(460, window.innerWidth - 24);
  const maxLeft = Math.max(12, window.innerWidth - barWidth - 12);
  const clampedLeft = Math.max(12, Math.min(maxLeft, props.left));
  const clampedTop = Math.max(8, Math.min(window.innerHeight - 160, props.top));
  return {
    top: `${clampedTop}px`,
    left: `${clampedLeft}px`,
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
          class="formula-btn"
          :title="t('formulaEditor.heading')"
          @click="emit('open-full')"
        >
          <span class="btn-icon">▦</span>
        </button>
        <button
          class="formula-btn formula-btn--close"
          :title="t('common.close')"
          :aria-label="t('common.close')"
          @click="emit('close')"
        >
          ×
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
  width: min(460px, 92vw);
  background: var(--glass-popover, var(--bg-elev, #ffffff));
  border: 1px solid var(--glass-border, var(--border, #dedad0));
  border-radius: 12px;
  box-shadow: var(--glass-shadow-pop, 0 4px 18px rgba(0, 0, 0, 0.18)), var(--glass-highlight);
  font-family: var(--font-ui, sans-serif);
  font-size: 12px;
  color: var(--text, #333);
  user-select: none;
  backdrop-filter: blur(22px) saturate(175%);
  -webkit-backdrop-filter: blur(22px) saturate(175%);
  animation: fadeIn 0.22s var(--ease-jelly-soft, cubic-bezier(0.34, 1.48, 0.64, 1));
  overflow: hidden;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.formula-preview-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  background: color-mix(in srgb, var(--bg) 75%, transparent);
  border-bottom: 1px solid var(--border, #dedad0);
  min-height: 38px;
}

.formula-render {
  flex: 1;
  overflow-x: auto;
  overflow-y: hidden;
  font-size: 14px;
  max-height: 48px;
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
  height: 24px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--border, #dedad0);
  background: var(--bg);
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
  transition: all 0.12s;
}

.formula-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
  border-color: var(--accent);
}

.formula-mode-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  gap: 1px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--bg-hover) 78%, transparent);
  border: 1px solid var(--glass-border, var(--border));
  --jelly-bg: var(--bg);
  --jelly-radius: 5px;
}

.formula-mode-btn {
  height: 20px;
  padding: 0 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s ease;
}

.formula-mode-btn.is-active {
  color: var(--accent);
  font-weight: 600;
}

.formula-mode-seg:not([data-jelly-ready="true"]) .formula-mode-btn.is-active {
  background: var(--bg);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.formula-btn--close {
  width: 24px;
  padding: 0;
  font-size: 14px;
  line-height: 1;
}

.formula-palette {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 4px 6px;
  max-height: 68px;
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
  transition: all 0.14s var(--ease-spring, ease);
}

.palette-btn:hover {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent);
  transform: translateY(-1px);
}
.palette-btn:active {
  transform: scale(0.92);
}
</style>
