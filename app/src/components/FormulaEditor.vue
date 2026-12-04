<script setup lang="ts">
/**
 * Aurora Formula Studio — LaTeX editor with classic scientific formula
 * templates, categorized symbol palette, segmented display/inline toggle,
 * one-click LaTeX copy, and real-time KaTeX preview.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import katex from 'katex';
import { useI18n } from '../i18n';
import { useToastsStore } from '../stores/toasts';

const props = defineProps<{
  latex: string;
  display: boolean;
  labels: Array<{ label: string; display: string }>;
}>();
const emit = defineEmits<{
  (e: 'apply', latex: string, display: boolean): void;
  (e: 'close'): void;
}>();

const { t } = useI18n();
const toasts = useToastsStore();

const source = ref(props.latex);
const isDisplay = ref(props.display);
const box = ref<HTMLTextAreaElement | null>(null);

type PaletteTabKey = 'templates' | 'greek' | 'relations' | 'operators' | 'structures' | 'refs';
const activeTab = ref<PaletteTabKey>('templates');

const latexCopied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

onBeforeUnmount(() => {
  if (copyTimer) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
});

watch(
  () => props.latex,
  (v) => {
    source.value = v;
  },
  { immediate: true },
);

watch(
  () => props.display,
  (v) => {
    isDisplay.value = v;
  },
  { immediate: true },
);

/** Rendered HTML, or the KaTeX error so typos stay actionable. */
const rendered = computed<{ html: string; error: string }>(() => {
  const src = source.value.trim();
  if (!src) return { html: '', error: '' };
  try {
    return {
      html: katex.renderToString(src, {
        displayMode: isDisplay.value,
        throwOnError: true,
        macros: { '\\label': '\\text{}' },
      }),
      error: '',
    };
  } catch (e) {
    return { html: '', error: e instanceof Error ? e.message : String(e) };
  }
});

interface FormulaTemplate {
  id: string;
  titleKey: string;
  latex: string;
  previewHtml: string;
}

const RAW_TEMPLATES: Array<{ id: string; titleKey: string; latex: string; previewLatex?: string }> = [
  {
    id: 'quadratic',
    titleKey: 'formulaPro.tplQuadratic',
    latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
  },
  {
    id: 'euler',
    titleKey: 'formulaPro.tplEuler',
    latex: 'e^{i\\pi} + 1 = 0',
  },
  {
    id: 'gaussian',
    titleKey: 'formulaPro.tplGaussian',
    latex: '\\int_{-\\infty}^{+\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}',
  },
  {
    id: 'taylor',
    titleKey: 'formulaPro.tplTaylor',
    latex: 'f(x) = \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(a)}{n!}(x - a)^n',
  },
  {
    id: 'matrix2',
    titleKey: 'formulaPro.tplMatrix',
    latex: '\\det(A) = \\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix} = ad - bc',
    previewLatex: '\\det(A) = ad - bc',
  },
  {
    id: 'bayes',
    titleKey: 'formulaPro.tplBayes',
    latex: 'P(A \\mid B) = \\frac{P(B \\mid A)\\,P(A)}{P(B)}',
  },
  {
    id: 'cases',
    titleKey: 'formulaPro.tplCases',
    latex: 'f(x) = \\begin{cases}\n  x^2, & x \\ge 0 \\\\\n  -x, & x < 0\n\\end{cases}',
    previewLatex: 'f(x) = \\{x^2,\\,-x\\}',
  },
  {
    id: 'aligned',
    titleKey: 'formulaPro.tplAligned',
    latex: '\\begin{aligned}\n  (a + b)^2 &= a^2 + 2ab + b^2 \\\\\n  (a - b)^2 &= a^2 - 2ab + b^2\n\\end{aligned}',
    previewLatex: '(a \\pm b)^2 = a^2 \\pm 2ab + b^2',
  },
  {
    id: 'matrix3',
    titleKey: 'formulaPro.tplMatrix3',
    latex: 'M = \\begin{pmatrix}\n  a_{11} & a_{12} & a_{13} \\\\\n  a_{21} & a_{22} & a_{23} \\\\\n  a_{31} & a_{32} & a_{33}\n\\end{pmatrix}',
    previewLatex: 'M = (a_{ij})_{3\\times 3}',
  },
  {
    id: 'sumSeries',
    titleKey: 'formulaPro.tplSumSeries',
    latex: '\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}',
  },
];

const TEMPLATES: FormulaTemplate[] = RAW_TEMPLATES.map((tpl) => {
  let previewHtml = '';
  try {
    previewHtml = katex.renderToString(tpl.previewLatex ?? tpl.latex, {
      displayMode: false,
      throwOnError: false,
    });
  } catch {
    previewHtml = '';
  }
  return { ...tpl, previewHtml };
});

interface PaletteGroup {
  key: Exclude<PaletteTabKey, 'templates' | 'refs'>;
  items: Array<{ label: string; insert: string; caret?: number }>;
}

/** `caret` is where the cursor lands inside the inserted snippet. */
const PALETTE: PaletteGroup[] = [
  {
    key: 'greek',
    items: [
      { label: 'α', insert: '\\alpha ' },
      { label: 'β', insert: '\\beta ' },
      { label: 'γ', insert: '\\gamma ' },
      { label: 'θ', insert: '\\theta ' },
      { label: 'λ', insert: '\\lambda ' },
      { label: 'μ', insert: '\\mu ' },
      { label: 'π', insert: '\\pi ' },
      { label: 'σ', insert: '\\sigma ' },
      { label: 'φ', insert: '\\phi ' },
      { label: 'ω', insert: '\\omega ' },
      { label: 'Δ', insert: '\\Delta ' },
      { label: 'Σ', insert: '\\Sigma ' },
    ],
  },
  {
    key: 'relations',
    items: [
      { label: '≤', insert: '\\le ' },
      { label: '≥', insert: '\\ge ' },
      { label: '≠', insert: '\\ne ' },
      { label: '≈', insert: '\\approx ' },
      { label: '≡', insert: '\\equiv ' },
      { label: '∝', insert: '\\propto ' },
      { label: '∈', insert: '\\in ' },
      { label: '⊂', insert: '\\subset ' },
      { label: '∀', insert: '\\forall ' },
      { label: '∃', insert: '\\exists ' },
    ],
  },
  {
    key: 'operators',
    items: [
      { label: '×', insert: '\\times ' },
      { label: '÷', insert: '\\div ' },
      { label: '±', insert: '\\pm ' },
      { label: '·', insert: '\\cdot ' },
      { label: '∞', insert: '\\infty ' },
      { label: '∂', insert: '\\partial ' },
      { label: '∇', insert: '\\nabla ' },
      { label: '→', insert: '\\to ' },
      { label: '⇒', insert: '\\Rightarrow ' },
      { label: '↔', insert: '\\leftrightarrow ' },
    ],
  },
  {
    key: 'structures',
    items: [
      { label: 'a/b', insert: '\\frac{}{}', caret: 6 },
      { label: '√', insert: '\\sqrt{}', caret: 6 },
      { label: 'xⁿ', insert: '^{}', caret: 2 },
      { label: 'xₙ', insert: '_{}', caret: 2 },
      { label: '∑', insert: '\\sum_{i=1}^{n} ', caret: 15 },
      { label: '∏', insert: '\\prod_{i=1}^{n} ', caret: 16 },
      { label: '∫', insert: '\\int_{a}^{b} ', caret: 13 },
      { label: 'lim', insert: '\\lim_{x \\to 0} ', caret: 15 },
      { label: '()', insert: '\\left( \\right)', caret: 7 },
      { label: 'matrix', insert: '\\begin{pmatrix}\n a & b \\\\\n c & d\n\\end{pmatrix}', caret: 17 },
      { label: 'cases', insert: '\\begin{cases}\n a & x > 0 \\\\\n b & x \\le 0\n\\end{cases}', caret: 15 },
      { label: 'aligned', insert: '\\begin{aligned}\n a &= b \\\\\n c &= d\n\\end{aligned}', caret: 17 },
    ],
  },
];

const activePaletteGroup = computed(() =>
  PALETTE.find((g) => g.key === activeTab.value) ?? null,
);

function insert(text: string, caret?: number) {
  const el = box.value;
  if (!el) {
    source.value += text;
    return;
  }
  const start = el.selectionStart ?? source.value.length;
  const end = el.selectionEnd ?? start;
  source.value = source.value.slice(0, start) + text + source.value.slice(end);
  const pos = start + (caret ?? text.length);
  void nextTick(() => {
    el.focus();
    el.setSelectionRange(pos, pos);
  });
}

function applyTemplate(tpl: FormulaTemplate) {
  source.value = tpl.latex;
  void nextTick(() => {
    const el = box.value;
    if (!el) return;
    el.focus();
    const len = source.value.length;
    el.setSelectionRange(len, len);
  });
}

function insertLabel() {
  insert('\\label{}', 7);
}

function insertRef(label: string) {
  insert(`\\eqref{${label}}`);
}

async function copyLatex() {
  const text = source.value.trim();
  if (!text) return;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    latexCopied.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      latexCopied.value = false;
      copyTimer = null;
    }, 1800);
    toasts.success(t('formulaPro.latexCopied'));
  } catch (err) {
    console.error('[FormulaEditor] Failed to copy LaTeX to clipboard:', err);
  }
}

function apply() {
  const body = source.value.trim();
  if (!body) {
    emit('close');
    return;
  }
  emit('apply', body, isDisplay.value);
  emit('close');
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
    return;
  }
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    apply();
  }
}

onMounted(() => {
  void nextTick(() => {
    box.value?.focus();
    const len = source.value.length;
    box.value?.setSelectionRange(len, len);
  });
});
</script>

<template>
  <div class="fx__backdrop" @click.self="emit('close')" @keydown="onKeydown">
    <div class="fx" role="dialog" aria-modal="true" :aria-label="t('formulaEditor.heading')">
      <header class="fx__head">
        <span class="fx__title">{{ t('formulaEditor.heading') }}</span>
        <div class="fx__seg" role="group" :aria-label="t('formulaEditor.displayMode')">
          <button
            type="button"
            class="fx__seg-btn"
            :class="{ 'is-active': isDisplay }"
            :aria-pressed="isDisplay"
            :title="t('formulaEditor.switchBlock')"
            @click="isDisplay = true"
          >{{ t('formulaPro.modeBlock') }}</button>
          <button
            type="button"
            class="fx__seg-btn"
            :class="{ 'is-active': !isDisplay }"
            :aria-pressed="!isDisplay"
            :title="t('formulaEditor.switchInline')"
            @click="isDisplay = false"
          >{{ t('formulaPro.modeInline') }}</button>
        </div>
        <button
          class="fx__x"
          type="button"
          :title="t('formulaEditor.cancel')"
          :aria-label="t('formulaEditor.cancel')"
          @click="emit('close')"
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
            <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
            <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
          </svg>
        </button>
      </header>

      <div class="fx__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          class="fx__tab"
          :class="{ 'is-active': activeTab === 'templates' }"
          :aria-selected="activeTab === 'templates'"
          @click="activeTab = 'templates'"
        >{{ t('formulaPro.catTemplates') }}</button>
        <button
          v-for="group in PALETTE"
          :key="group.key"
          type="button"
          role="tab"
          class="fx__tab"
          :class="{ 'is-active': activeTab === group.key }"
          :aria-selected="activeTab === group.key"
          @click="activeTab = group.key"
        >{{ t(`formulaEditor.group.${group.key}`) }}</button>
        <button
          type="button"
          role="tab"
          class="fx__tab"
          :class="{ 'is-active': activeTab === 'refs' }"
          :aria-selected="activeTab === 'refs'"
          @click="activeTab = 'refs'"
        >
          {{ t('formulaEditor.group.refs') }}
          <span v-if="props.labels.length > 0" class="fx__tab-badge">{{ props.labels.length }}</span>
        </button>
      </div>

      <div class="fx__palette">
        <div v-if="activeTab === 'templates'" class="fx__templates">
          <button
            v-for="tpl in TEMPLATES"
            :key="tpl.id"
            type="button"
            class="fx__tpl-card"
            :class="{ 'is-active': source.trim() === tpl.latex.trim() }"
            :title="tpl.latex"
            @click="applyTemplate(tpl)"
          >
            <span class="fx__tpl-name">{{ t(tpl.titleKey) }}</span>
            <span class="fx__tpl-math" v-html="tpl.previewHtml"></span>
          </button>
        </div>

        <div v-else-if="activePaletteGroup" class="fx__symbols">
          <button
            v-for="item in activePaletteGroup.items"
            :key="item.label"
            type="button"
            class="fx__sym-btn"
            :title="item.insert.trim()"
            @click="insert(item.insert, item.caret)"
          >{{ item.label }}</button>
        </div>

        <div v-else class="fx__symbols">
          <button
            type="button"
            class="fx__sym-btn fx__sym-btn--ref"
            :title="'\\label{}'"
            @click="insertLabel"
          >{{ t('formulaEditor.addLabel') }}</button>
          <button
            v-for="l in props.labels"
            :key="l.label"
            type="button"
            class="fx__sym-btn fx__sym-btn--ref"
            :title="`\\eqref{${l.label}}`"
            @click="insertRef(l.label)"
          >({{ l.display }}) {{ l.label }}</button>
        </div>
      </div>

      <textarea
        ref="box"
        v-model="source"
        class="fx__source"
        spellcheck="false"
        :placeholder="t('formulaEditor.placeholder')"
        rows="4"
      ></textarea>

      <div class="fx__preview">
        <div v-if="rendered.error" class="fx__error">{{ rendered.error }}</div>
        <div v-else-if="rendered.html" class="fx__render" v-html="rendered.html"></div>
        <div v-else class="fx__empty">{{ t('formulaEditor.previewEmpty') }}</div>
      </div>

      <footer class="fx__foot">
        <span class="fx__hint">{{ t('formulaEditor.hint') }}</span>
        <button
          type="button"
          class="fx__btn fx__btn--copy"
          :class="{ 'is-copied': latexCopied }"
          :disabled="!source.trim()"
          :title="t('formulaPro.copyLatex')"
          @click="copyLatex"
        >
          <svg v-if="latexCopied" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="3.2 8.5 6.4 11.7 12.8 4.8" />
          </svg>
          <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.4" />
            <path d="M3.5 10.5H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5" />
          </svg>
          <span>{{ latexCopied ? t('formulaPro.latexCopied') : t('formulaPro.copyLatex') }}</span>
        </button>
        <button type="button" class="fx__btn" @click="emit('close')">{{ t('formulaEditor.cancel') }}</button>
        <button type="button" class="fx__btn fx__btn--primary" @click="apply">{{ t('formulaEditor.apply') }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.fx__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(8, 12, 22, 0.42);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2100;
  animation: fx-fade-in 150ms var(--ease, ease-out);
}
@keyframes fx-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@keyframes fx-pop-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.99);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
.fx {
  display: flex;
  flex-direction: column;
  width: min(600px, 94vw);
  max-height: 86vh;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.2);
  overflow: hidden;
  animation: fx-pop-in 170ms var(--ease, ease-out);
}
.fx__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elev);
}
.fx__title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--text);
  flex: 1;
}
.fx__seg {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 2px;
  box-sizing: border-box;
  border-radius: 6px;
  background: color-mix(in srgb, var(--bg-hover, var(--border)) 72%, var(--bg-elev));
  border: 1px solid var(--border);
  gap: 2px;
}
.fx__seg-btn {
  height: 100%;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 0 9px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background var(--dur-fast, 120ms),
    color var(--dur-fast, 120ms),
    box-shadow var(--dur-fast, 120ms);
}
.fx__seg-btn:hover:not(.is-active) {
  color: var(--text);
}
.fx__seg-btn.is-active {
  background: var(--bg);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
.fx__x {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background var(--dur-fast, 120ms), color var(--dur-fast, 120ms);
}
.fx__x:hover {
  background: var(--bg-hover, color-mix(in srgb, var(--text) 8%, transparent));
  color: var(--text);
}
.fx__tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elev);
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
.fx__tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition:
    background var(--dur-fast, 120ms),
    border-color var(--dur-fast, 120ms),
    color var(--dur-fast, 120ms);
}
.fx__tab:hover:not(.is-active) {
  background: var(--bg-hover, color-mix(in srgb, var(--text) 6%, transparent));
  color: var(--text);
}
.fx__tab.is-active {
  background: var(--bg);
  border-color: var(--border);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
}
.fx__tab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: var(--r-full, 999px);
  background: color-mix(in srgb, var(--accent, #0366d6) 14%, transparent);
  color: var(--accent, #0366d6);
  font-size: 10px;
  font-weight: 600;
}
.fx__palette {
  padding: 8px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-elev);
  max-height: 126px;
  overflow-y: auto;
}
.fx__templates {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.fx__tpl-card {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 36px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  transition:
    border-color var(--dur-fast, 120ms),
    background var(--dur-fast, 120ms);
}
.fx__tpl-card:hover {
  border-color: color-mix(in srgb, var(--accent, #0366d6) 45%, var(--border));
  background: color-mix(in srgb, var(--accent, #0366d6) 4%, var(--bg));
}
.fx__tpl-card.is-active {
  border-color: var(--accent, #0366d6);
  background: color-mix(in srgb, var(--accent, #0366d6) 8%, var(--bg));
}
.fx__tpl-name {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.fx__tpl-card.is-active .fx__tpl-name {
  color: var(--accent, #0366d6);
  font-weight: 600;
}
.fx__tpl-math {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  flex: 1;
  min-width: 0;
  max-height: 28px;
  font-size: 10.5px;
  line-height: 1;
  color: var(--text);
  overflow: hidden;
  white-space: nowrap;
  pointer-events: none;
}
.fx__tpl-math :deep(.katex) {
  font-size: 0.92em;
}
.fx__symbols {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.fx__sym-btn {
  min-width: 32px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background var(--dur-fast, 120ms),
    border-color var(--dur-fast, 120ms),
    color var(--dur-fast, 120ms);
}
.fx__sym-btn:hover {
  background: var(--bg-hover, color-mix(in srgb, var(--text) 6%, var(--bg)));
  border-color: color-mix(in srgb, var(--accent, #0366d6) 45%, var(--border));
  color: var(--accent, #0366d6);
}
.fx__sym-btn--ref {
  font-size: 11.5px;
  font-weight: 500;
}
.fx__source {
  margin: 0;
  padding: 10px 14px;
  min-height: 92px;
  border: 0;
  border-bottom: 1px solid var(--border);
  outline: none;
  resize: vertical;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.55;
}
.fx__source:focus {
  box-shadow: inset 2px 0 0 var(--accent, #0366d6);
}
.fx__preview {
  flex: 1;
  min-height: 104px;
  padding: 14px 16px;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg);
}
.fx__render {
  max-width: 100%;
  overflow-x: auto;
  color: var(--text);
  font-size: 1.1em;
  line-height: 1.5;
}
.fx__error {
  color: var(--danger, #d64545);
  font-family: var(--font-mono);
  font-size: 12px;
  white-space: pre-wrap;
  text-align: center;
}
.fx__empty {
  color: var(--text-faint, var(--text-muted));
  font-size: 12px;
}
.fx__foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
  background: var(--bg-elev);
}
.fx__hint {
  flex: 1;
  font-size: 11px;
  color: var(--text-faint, var(--text-muted));
}
.fx__btn {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  transition:
    background var(--dur-fast, 120ms),
    border-color var(--dur-fast, 120ms),
    color var(--dur-fast, 120ms);
}
.fx__btn:hover:not(:disabled) {
  background: var(--bg-hover, color-mix(in srgb, var(--text) 6%, var(--bg)));
}
.fx__btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.fx__btn--copy.is-copied {
  border-color: color-mix(in srgb, var(--success, #38a169) 40%, transparent);
  background: color-mix(in srgb, var(--success, #38a169) 10%, var(--bg));
  color: var(--success, #38a169);
  font-weight: 600;
}
.fx__btn--primary {
  background: var(--accent, #0366d6);
  border-color: transparent;
  color: var(--accent-fg, #ffffff);
  font-weight: 600;
}
.fx__btn--primary:hover:not(:disabled) {
  filter: brightness(1.06);
}

/* Mobile responsive adaptation (<640px) */
@media (max-width: 640px) {
  .fx {
    width: calc(100vw - 16px);
    max-height: 92vh;
    border-radius: 12px;
  }
  .fx__head {
    padding: 9px 12px;
    gap: 6px;
  }
  .fx__tabs {
    padding: 6px 10px;
  }
  .fx__tab {
    height: 28px;
    padding: 0 9px;
  }
  .fx__palette {
    padding: 8px 10px;
    max-height: 126px;
  }
  .fx__templates {
    grid-template-columns: 1fr;
    gap: 5px;
  }
  .fx__sym-btn {
    min-width: 36px;
    height: 32px;
    font-size: 14px;
  }
  .fx__foot {
    padding: 9px 12px;
    gap: 6px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .fx__hint {
    display: none;
  }
  .fx__btn {
    height: 34px;
    padding: 0 12px;
  }
}
</style>

<style>
/* Unscoped dark-theme & narrow-viewport overrides (strictly outside <style scoped>) */
:root[data-theme="dark"] .fx__seg-btn.is-active,
:root[data-theme="dark"] .fx__tab.is-active {
  background: color-mix(in srgb, var(--text) 12%, var(--bg-elev));
}
:root.narrow-viewport .fx {
  width: calc(100vw - 16px);
  max-height: 92vh;
  border-radius: 12px;
}
:root.narrow-viewport .fx__head {
  padding: 9px 12px;
  gap: 6px;
}
:root.narrow-viewport .fx__tabs {
  padding: 6px 10px;
}
:root.narrow-viewport .fx__tab {
  height: 28px;
  padding: 0 9px;
}
:root.narrow-viewport .fx__palette {
  padding: 8px 10px;
  max-height: 126px;
}
:root.narrow-viewport .fx__templates {
  grid-template-columns: 1fr;
  gap: 5px;
}
:root.narrow-viewport .fx__sym-btn {
  min-width: 36px;
  height: 32px;
}
:root.narrow-viewport .fx__foot {
  padding: 9px 12px;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
:root.narrow-viewport .fx__hint {
  display: none;
}
:root.narrow-viewport .fx__btn {
  height: 34px;
  padding: 0 12px;
}
</style>
