<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icons.vue';
import { useI18n } from '../i18n';
import { isMacOS } from '../lib/platform';

const { t } = useI18n();
const isMac = isMacOS();
const modKey = isMac ? '⌘' : 'Ctrl+';

const props = defineProps<{
  visible: boolean;
  top: number;
  left: number;
  selectedText?: string;
  aiEnabled?: boolean;
}>();

type BubbleFormatAction =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'highlight'
  | 'inlineCode'
  | 'link'
  | 'quote'
  | 'comment'
  | 'cjkSpacing'
  | 'copy';

const emit = defineEmits<{
  (e: 'action', action: BubbleFormatAction): void;
  (e: 'ai-action', actionId: 'catstepPolish' | 'catstepExpand' | 'catstepFix' | 'catstepDeAI' | 'custom'): void;
  (e: 'close'): void;
}>();

const aiMenuOpen = ref(false);
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
const barRef = ref<HTMLElement | null>(null);
const barSize = ref({ width: 368, height: 32 });
const viewport = ref({
  width: typeof window !== 'undefined' ? window.innerWidth : 1024,
  height: typeof window !== 'undefined' ? window.innerHeight : 768,
});

function measureBar() {
  if (typeof window !== 'undefined') {
    viewport.value = { width: window.innerWidth, height: window.innerHeight };
  }
  const el = barRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    barSize.value = { width: rect.width, height: rect.height };
  }
}

const clampedPos = computed(() => {
  const pad = 8;
  const vw = viewport.value.width;
  const vh = viewport.value.height;
  const w = Math.min(barSize.value.width, Math.max(120, vw - pad * 2));
  const h = barSize.value.height;
  const maxLeft = Math.max(pad, vw - w - pad);
  const maxTop = Math.max(pad, vh - h - pad);
  return {
    left: Math.min(Math.max(pad, props.left), maxLeft),
    top: Math.min(Math.max(pad, props.top), maxTop),
  };
});

const barStyle = computed(() => ({
  top: `${clampedPos.value.top}px`,
  left: `${clampedPos.value.left}px`,
}));

const aiMenuPlacement = computed(() => {
  const vw = viewport.value.width;
  const vh = viewport.value.height;
  const menuW = Math.min(212, vw - 16);
  const menuH = 204;
  const barRight = clampedPos.value.left + barSize.value.width;
  const openAbove = clampedPos.value.top + barSize.value.height + menuH + 12 > vh && clampedPos.value.top > menuH + 12;
  const alignLeft = barRight - menuW < 8;
  return { openAbove, alignLeft };
});

watch(
  [() => props.visible, () => props.top, () => props.left, () => props.aiEnabled],
  ([v]) => {
    if (!v) {
      aiMenuOpen.value = false;
      copied.value = false;
      if (copiedTimer) {
        clearTimeout(copiedTimer);
        copiedTimer = null;
      }
      return;
    }
    void nextTick(() => measureBar());
  },
  { immediate: true },
);

function toggleAiMenu() {
  aiMenuOpen.value = !aiMenuOpen.value;
}

function handleAction(act: BubbleFormatAction) {
  aiMenuOpen.value = false;
  emit('action', act);
}

async function copySelectedText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below when Clipboard API is restricted
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function handleCopy() {
  aiMenuOpen.value = false;
  const text = props.selectedText || window.getSelection()?.toString() || '';
  if (text) {
    const ok = await copySelectedText(text);
    if (ok) {
      copied.value = true;
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copied.value = false;
        copiedTimer = null;
      }, 1200);
    }
  }
  emit('action', 'copy');
}

function handleAiAction(actId: 'catstepPolish' | 'catstepExpand' | 'catstepFix' | 'catstepDeAI' | 'custom') {
  aiMenuOpen.value = false;
  emit('ai-action', actId);
}

function onDocClick(e: MouseEvent) {
  if (!props.visible) return;
  const target = e.target as HTMLElement | null;
  if (!target?.closest('.selection-bubble-bar')) {
    aiMenuOpen.value = false;
    emit('close');
  }
}

function onDocKeyDown(e: KeyboardEvent) {
  if (!props.visible) return;
  if (e.key === 'Escape') {
    if (aiMenuOpen.value) {
      aiMenuOpen.value = false;
      e.stopPropagation();
    } else {
      emit('close');
    }
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onDocClick, true);
  window.addEventListener('keydown', onDocKeyDown);
  window.addEventListener('resize', measureBar);
});

onBeforeUnmount(() => {
  if (copiedTimer) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
  document.removeEventListener('mousedown', onDocClick, true);
  window.removeEventListener('keydown', onDocKeyDown);
  window.removeEventListener('resize', measureBar);
});
</script>

<template>
  <Transition name="bubble-fade">
    <div
      v-if="visible"
      ref="barRef"
      class="selection-bubble-bar"
      :style="barStyle"
      @mousedown.prevent
    >
      <div class="bubble-actions">
        <div class="bubble-scroll">
          <!-- Bold -->
          <button
            class="bubble-btn bubble-btn--bold"
            :title="`${t('bubble.bold')} (${modKey}B)`"
            :aria-label="t('bubble.bold')"
            @click="handleAction('bold')"
          >
            <b>B</b>
          </button>

          <!-- Italic -->
          <button
            class="bubble-btn bubble-btn--italic"
            :title="`${t('bubble.italic')} (${modKey}I)`"
            :aria-label="t('bubble.italic')"
            @click="handleAction('italic')"
          >
            <i>I</i>
          </button>

          <!-- Underline -->
          <button
            class="bubble-btn bubble-btn--underline"
            :title="`${t('bubble.underline')} (${modKey}U)`"
            :aria-label="t('bubble.underline')"
            @click="handleAction('underline')"
          >
            <u>U</u>
          </button>

          <!-- Strikethrough -->
          <button
            class="bubble-btn bubble-btn--strike"
            :title="t('bubble.strikethrough')"
            :aria-label="t('bubble.strikethrough')"
            @click="handleAction('strikethrough')"
          >
            <s>S</s>
          </button>

          <!-- Highlight (==...==) -->
          <button
            class="bubble-btn bubble-btn--highlight"
            :title="t('bubble.highlight')"
            :aria-label="t('bubble.highlight')"
            @click="handleAction('highlight')"
          >
            <span class="bubble-hl-chip">==</span>
          </button>

          <!-- Inline Code -->
          <button
            class="bubble-btn bubble-btn--code"
            :title="t('bubble.inlineCode')"
            :aria-label="t('bubble.inlineCode')"
            @click="handleAction('inlineCode')"
          >
            &lt;/&gt;
          </button>

          <!-- Insert Link -->
          <button
            class="bubble-btn bubble-btn--link"
            :title="`${t('bubble.link')} (${modKey}K)`"
            :aria-label="t('bubble.link')"
            @click="handleAction('link')"
          >
            <Icon name="link" :size="13" />
          </button>

          <!-- Blockquote / Callout -->
          <button
            class="bubble-btn bubble-btn--quote"
            :title="t('bubble.quote')"
            :aria-label="t('bubble.quote')"
            @click="handleAction('quote')"
          >
            <span class="bubble-quote-glyph">&gt;</span>
          </button>

          <!-- Comment / Annotation ({>> comment <<}) -->
          <button
            class="bubble-btn bubble-btn--comment"
            :title="t('bubble.comment')"
            :aria-label="t('bubble.comment')"
            @click="handleAction('comment')"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </button>

          <!-- CJK Spacing -->
          <button
            class="bubble-btn bubble-btn--cjk"
            :title="t('bubble.cjkSpace')"
            :aria-label="t('bubble.cjkSpace')"
            @click="handleAction('cjkSpacing')"
          >
            <span class="bubble-cjk-glyph">&#x5B57;A</span>
          </button>

          <!-- Copy selection -->
          <button
            class="bubble-btn bubble-btn--copy"
            :class="{ 'is-copied': copied }"
            :title="copied ? t('editor.copied') : t('bubble.copy')"
            :aria-label="copied ? t('editor.copied') : t('bubble.copy')"
            @click="handleCopy"
          >
            <svg v-if="copied" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
        </div>

        <div v-if="aiEnabled ?? true" class="bubble-sep"></div>

        <!-- Catstep AI Menu Capsule -->
        <div v-if="aiEnabled ?? true" class="bubble-ai-dropdown">
          <button
            class="bubble-btn bubble-btn--ai"
            :class="{ 'is-open': aiMenuOpen }"
            @click="toggleAiMenu"
            :title="`${t('bubble.aiTitle')} (${modKey}J)`"
          >
            <svg class="ai-sparkle-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>
            </svg>
            <span class="ai-label">AI</span>
            <svg class="ai-caret" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="m6 9 6 6 6-6"/>
            </svg>
          </button>

          <!-- AI Action Popover -->
          <Transition name="bubble-ai-pop">
            <div
              v-if="aiMenuOpen"
              class="bubble-ai-menu"
              :class="{
                'bubble-ai-menu--above': aiMenuPlacement.openAbove,
                'bubble-ai-menu--left': aiMenuPlacement.alignLeft,
              }"
              @click.stop
            >
            <!-- 1. 猫步润色 -->
            <button
              class="bubble-ai-item"
              @click="handleAiAction('catstepPolish')"
            >
              <div class="ai-item-icon-wrap">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m15 4-2 2"/>
                  <path d="m15 9-2-2"/>
                  <path d="M17.5 7.5 20 10"/>
                  <path d="M7 21 18 10l-4-4L3 17v4h4Z"/>
                </svg>
              </div>
              <div class="ai-item-text">
                <span class="ai-item-title">{{ t('ai.catstepPolish') }}</span>
                <span class="ai-item-desc">{{ t('ai.catstepPolishDesc') }}</span>
              </div>
            </button>

            <!-- 2. 扩展内容 -->
            <button
              class="bubble-ai-item"
              @click="handleAiAction('catstepExpand')"
            >
              <div class="ai-item-icon-wrap">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                  <polyline points="14 2 14 8 20 8"/>
                  <line x1="12" y1="18" x2="12" y2="12"/>
                  <line x1="9" y1="15" x2="15" y2="15"/>
                </svg>
              </div>
              <div class="ai-item-text">
                <span class="ai-item-title">{{ t('ai.catstepExpand') }}</span>
                <span class="ai-item-desc">{{ t('ai.catstepExpandDesc') }}</span>
              </div>
            </button>

            <!-- 3. 语法纠错 -->
            <button
              class="bubble-ai-item"
              @click="handleAiAction('catstepFix')"
            >
              <div class="ai-item-icon-wrap">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m18 6-7 7-3-3"/>
                  <path d="m22 10-7 7-2-2"/>
                  <line x1="2" y1="20" x2="22" y2="20"/>
                </svg>
              </div>
              <div class="ai-item-text">
                <span class="ai-item-title">{{ t('ai.catstepFix') }}</span>
                <span class="ai-item-desc">{{ t('ai.catstepFixDesc') }}</span>
              </div>
            </button>

            <!-- 4. 去 AI 味 -->
            <button
              class="bubble-ai-item"
              @click="handleAiAction('catstepDeAI')"
            >
              <div class="ai-item-icon-wrap">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/>
                  <line x1="16" y1="8" x2="2" y2="22"/>
                  <line x1="17.5" y1="15" x2="9" y2="15"/>
                </svg>
              </div>
              <div class="ai-item-text">
                <span class="ai-item-title">{{ t('ai.catstepDeAI') }}</span>
                <span class="ai-item-desc">{{ t('ai.catstepDeAIDesc') }}</span>
              </div>
            </button>

            <!-- 5. 自由指令 / 自定义改写… -->
            <button
              class="bubble-ai-item bubble-ai-item--custom"
              @click="handleAiAction('custom')"
            >
              <div class="ai-item-icon-wrap">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                  <line x1="9" y1="10" x2="15" y2="10"/>
                </svg>
              </div>
              <div class="ai-item-text">
                <span class="ai-item-title">{{ t('ai.custom') }}</span>
                <span class="ai-item-desc">{{ t('bubble.customDesc', { chord: `${modKey}J` }) }}</span>
              </div>
            </button>
            </div>
          </Transition>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.selection-bubble-bar {
  position: fixed;
  z-index: 1200;
  display: flex;
  align-items: center;
  max-width: calc(100vw - 16px);
  overflow: visible;
  background: color-mix(in srgb, var(--bg-elev, #ffffff) 96%, transparent);
  border: 1px solid var(--border, rgba(0, 0, 0, 0.12));
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.14), 0 1px 4px rgba(15, 23, 42, 0.06);
  border-radius: 8px;
  padding: 3px;
  user-select: none;
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
  pointer-events: auto;
}

.bubble-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  max-width: 100%;
  position: relative;
}

.bubble-scroll {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-x: contain;
}

.bubble-scroll::-webkit-scrollbar {
  display: none;
}

.bubble-btn {
  background: transparent;
  border: none;
  outline: none;
  width: 26px;
  min-width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 5px;
  color: var(--text, #333333);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.bubble-btn:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--accent, #2563eb);
}
.bubble-btn:active {
  background: color-mix(in srgb, var(--accent, #2563eb) 14%, transparent);
}

.bubble-btn--bold {
  font-family: serif;
  font-weight: 700;
}
.bubble-btn--italic {
  font-family: serif;
  font-style: italic;
}
.bubble-btn--underline {
  text-decoration: underline;
}
.bubble-btn--strike {
  text-decoration: line-through;
}
.bubble-btn--code {
  width: auto;
  padding: 0 5px;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
}
.bubble-btn--highlight {
  padding: 0;
}
.bubble-hl-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  color: currentColor;
}
.bubble-btn--quote {
  font-family: var(--font-mono, monospace);
  font-weight: 600;
  font-size: 12px;
}
.bubble-btn--cjk {
  width: auto;
  padding: 0 5px;
}
.bubble-cjk-glyph {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.bubble-btn--copy.is-copied {
  color: #16a34a;
  background: rgba(22, 163, 74, 0.1);
}

.bubble-sep {
  width: 1px;
  height: 14px;
  background: var(--border, rgba(0, 0, 0, 0.12));
  margin: 0 2px;
  flex-shrink: 0;
}

.bubble-ai-dropdown {
  position: relative;
  flex-shrink: 0;
}

@media (max-width: 560px) {
  .selection-bubble-bar {
    padding: 3px;
  }
  .bubble-btn {
    min-width: 28px;
    height: 28px;
  }
}

.bubble-btn--ai {
  width: auto;
  padding: 0 6px;
  gap: 3px;
  background: transparent;
  color: var(--accent, #2563eb);
  font-weight: 500;
  font-size: 11.5px;
}

.bubble-btn--ai:hover,
.bubble-btn--ai.is-open {
  background: color-mix(in srgb, var(--accent, #2563eb) 12%, transparent);
}

.ai-sparkle-icon {
  flex-shrink: 0;
}

.ai-caret {
  flex-shrink: 0;
  opacity: 0.7;
  transition: transform 0.15s ease;
}
.bubble-btn--ai.is-open .ai-caret {
  transform: rotate(180deg);
}

.bubble-ai-menu {
  position: absolute;
  top: calc(100% + 5px);
  right: 0;
  width: 212px;
  max-width: min(212px, calc(100vw - 16px));
  background: color-mix(in srgb, var(--bg-elev, #ffffff) 96%, transparent);
  border: 1px solid var(--border, rgba(0, 0, 0, 0.12));
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14), 0 1px 4px rgba(15, 23, 42, 0.06);
  border-radius: 8px;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  z-index: 1300;
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
  transform-origin: top right;
}
.bubble-ai-menu--above {
  top: auto;
  bottom: calc(100% + 5px);
  transform-origin: bottom right;
}
.bubble-ai-menu--left {
  right: auto;
  left: 0;
  transform-origin: top left;
}
.bubble-ai-menu--above.bubble-ai-menu--left {
  transform-origin: bottom left;
}

.bubble-ai-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 7px;
  border-radius: 5px;
  border: none;
  background: transparent;
  color: var(--text, #222);
  cursor: pointer;
  text-align: left;
  transition: background 0.1s ease;
  width: 100%;
}

.bubble-ai-item:hover {
  background: var(--bg-hover, rgba(128, 128, 128, 0.08));
}

.bubble-ai-item--custom {
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: 0 0 5px 5px;
  margin-top: 2px;
  padding-top: 5px;
}

.ai-item-icon-wrap {
  width: 18px;
  height: 18px;
  background: transparent;
  color: var(--text-muted, #666);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: color 0.1s ease;
}

.bubble-ai-item:hover .ai-item-icon-wrap {
  color: var(--accent, #2563eb);
}

.ai-item-text {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-width: 0;
  flex: 1;
}

.ai-item-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
  line-height: 1.25;
}

.ai-item-desc {
  font-size: 10.5px;
  color: var(--text-faint, var(--text-muted, #777));
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Animations */
.bubble-fade-enter-active {
  transition:
    opacity 0.2s ease,
    transform 0.24s var(--ease-jelly-soft, cubic-bezier(0.34, 1.48, 0.64, 1));
}
.bubble-fade-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.bubble-fade-enter-from {
  opacity: 0;
  transform: translateY(6px) scale(0.94);
}

.bubble-fade-leave-to {
  opacity: 0;
  transform: translateY(3px) scale(0.97);
}

.bubble-ai-pop-enter-active {
  transition:
    opacity 0.18s ease,
    transform 0.24s var(--ease-jelly-soft, cubic-bezier(0.34, 1.48, 0.64, 1));
}
.bubble-ai-pop-leave-active {
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.bubble-ai-pop-enter-from {
  opacity: 0;
  transform: translateY(-4px) scale(0.94);
}
.bubble-ai-pop-leave-to {
  opacity: 0;
  transform: translateY(-2px) scale(0.97);
}
</style>
