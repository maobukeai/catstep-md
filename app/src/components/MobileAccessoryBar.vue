<script setup lang="ts">
/**
 * MobileAccessoryBar.vue
 *
 * Markdown formatting bar docked below the toolbar/tabs on mobile devices.
 * Provides one-touch formatting, list/indent controls, wikilink, code block,
 * horizontal rule, image insertion menu (local/web), context-aware table &
 * formula editing, cursor nudging, and AI Rewrite parity with desktop.
 */

import { ref, onMounted, onBeforeUnmount } from 'vue';
import { EditorView } from '@codemirror/view';
import { useSettingsStore } from '../stores/settings';
import { useTabsStore } from '../stores/tabs';
import { useTilesStore } from '../stores/tiles';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { getPlainSelection } from '../lib/plain-selection';
import { IS_APP_STORE_BUILD } from '../lib/app-build';
import { pickFile } from '../lib/user-pick';
import { findTableSpan } from '../lib/markdown-table';
import { findMathSpanAt } from '../lib/equations';

const emit = defineEmits<{
  (e: 'dismiss'): void;
}>();

const { t } = useI18n();
const settings = useSettingsStore();
const tabs = useTabsStore();
const tiles = useTilesStore();
const toasts = useToastsStore();

const aiMenuOpen = ref(false);
const aiBtnRef = ref<HTMLElement | null>(null);
const menuPos = ref({ top: 0, left: 0 });

const imageMenuOpen = ref(false);
const imageBtnRef = ref<HTMLElement | null>(null);
const imageMenuPos = ref({ top: 0, left: 0 });

const cursorInTable = ref(false);
const cursorInFormula = ref(false);
const isCollapsed = ref(false);

function computePopoverPos(
  anchorEl: HTMLElement,
  popoverWidth: number,
  estimatedHeight: number,
): { top: number; left: number } {
  const rect = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 8;
  const width = Math.min(popoverWidth, vw - margin * 2);
  const left = Math.max(margin, Math.min(vw - width - margin, rect.left));
  const maxAllowedHeight = Math.max(100, vh - margin * 2);
  const desiredTop = rect.bottom + 6;
  let top: number;
  if (desiredTop + estimatedHeight <= vh - margin) {
    top = desiredTop;
  } else if (rect.top - 6 - estimatedHeight >= margin) {
    top = rect.top - 6 - estimatedHeight;
  } else {
    top = Math.max(margin, vh - margin - Math.min(estimatedHeight, maxAllowedHeight));
  }
  return { top, left };
}

function toggleAiMenu() {
  if (IS_APP_STORE_BUILD) return;
  imageMenuOpen.value = false;
  if (!aiMenuOpen.value && aiBtnRef.value) {
    menuPos.value = computePopoverPos(aiBtnRef.value, 242, 268);
  }
  aiMenuOpen.value = !aiMenuOpen.value;
}

function toggleImageMenu() {
  aiMenuOpen.value = false;
  if (!imageMenuOpen.value && imageBtnRef.value) {
    imageMenuPos.value = computePopoverPos(imageBtnRef.value, 188, 96);
  }
  imageMenuOpen.value = !imageMenuOpen.value;
}

function closePopovers() {
  aiMenuOpen.value = false;
  imageMenuOpen.value = false;
}

function onDocClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (!target?.closest('.accessory-ai-wrap') && !target?.closest('.mobile-ai-popover')) {
    aiMenuOpen.value = false;
  }
  if (!target?.closest('.accessory-image-wrap') && !target?.closest('.mobile-image-popover')) {
    imageMenuOpen.value = false;
  }
}

function getEditorDocAndCaret(): { doc: string; caret: number } | null {
  const editors = [
    document.querySelector<HTMLElement>('.cm-editor.cm-focused'),
    ...Array.from(document.querySelectorAll<HTMLElement>('.cm-editor')),
  ].filter((e): e is HTMLElement => e != null);

  for (const el of editors) {
    const view = EditorView.findFromDOM(el);
    if (!view) continue;
    return {
      doc: view.state.doc.toString(),
      caret: view.state.selection.main.head,
    };
  }

  const textareas = Array.from(
    document.querySelectorAll<HTMLTextAreaElement>('textarea.plain-editor__textarea'),
  );
  for (const ta of textareas) {
    return {
      doc: ta.value,
      caret: ta.selectionStart ?? 0,
    };
  }

  return null;
}

function isCaretInTable(doc: string, caret: number): boolean {
  if (!doc) return false;
  const lines = doc.split('\n');
  let off = 0;
  let caretLine = 0;
  for (let i = 0; i < lines.length; i++) {
    if (off <= caret) caretLine = i;
    else break;
    off += lines[i].length + 1;
  }
  return findTableSpan(lines, caretLine) !== null;
}

function refreshContextualState() {
  try {
    const ctx = getEditorDocAndCaret();
    if (!ctx) {
      cursorInTable.value = false;
      cursorInFormula.value = false;
      return;
    }
    cursorInTable.value = isCaretInTable(ctx.doc, ctx.caret);
    cursorInFormula.value = findMathSpanAt(ctx.doc, ctx.caret) !== null;
  } catch {
    cursorInTable.value = false;
    cursorInFormula.value = false;
  }
}

function getTargetTextRange(): { selection: string; from: number; to: number } | null {
  // 1. Try CodeMirror views
  const editors = [
    document.querySelector<HTMLElement>('.cm-editor.cm-focused'),
    ...Array.from(document.querySelectorAll<HTMLElement>('.cm-editor')),
  ].filter((e): e is HTMLElement => e != null);

  for (const el of editors) {
    const view = EditorView.findFromDOM(el);
    if (!view) continue;
    const main = view.state.selection.main;
    if (!main.empty) {
      const text = view.state.sliceDoc(main.from, main.to);
      if (text.trim()) {
        return { selection: text, from: main.from, to: main.to };
      }
    }
    // Fallback: if no selection, grab the current line at caret
    const head = main.head;
    const line = view.state.doc.lineAt(head);
    if (line.text.trim()) {
      return { selection: line.text, from: line.from, to: line.to };
    }
  }

  // 2. Try Plain editor selection registry
  const plainSel = getPlainSelection();
  if (plainSel) return plainSel;

  // 3. Try plain textarea DOM
  const textareas = Array.from(document.querySelectorAll<HTMLTextAreaElement>('textarea.plain-editor__textarea'));
  for (const ta of textareas) {
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (start !== end) {
      const text = ta.value.slice(start, end);
      if (text.trim()) return { selection: text, from: start, to: end };
    }
    const val = ta.value;
    const lineStart = val.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = val.indexOf('\n', start);
    if (lineEnd === -1) lineEnd = val.length;
    const lineText = val.slice(lineStart, lineEnd);
    if (lineText.trim()) {
      return { selection: lineText, from: lineStart, to: lineEnd };
    }
  }

  // 4. Try active tab content
  const activeTab = tabs.activeTab;
  if (activeTab && activeTab.content.trim()) {
    return {
      selection: activeTab.content,
      from: 0,
      to: activeTab.content.length,
    };
  }

  return null;
}

function handleAiAction(actionId: 'catstepPolish' | 'catstepExpand' | 'catstepFix' | 'catstepDeAI' | 'custom') {
  aiMenuOpen.value = false;
  if (IS_APP_STORE_BUILD) return;

  if (!settings.aiEnabled) {
    toasts.info(t('toast.aiNotConfigured'));
    window.dispatchEvent(
      new CustomEvent('solomd:open-settings', { detail: { section: 'integrations' } }),
    );
    return;
  }

  const range = getTargetTextRange();
  if (!range || !range.selection.trim()) {
    toasts.info(t('toast.aiNeedSelection'));
    return;
  }

  window.dispatchEvent(
    new CustomEvent('solomd:ai-rewrite-open', {
      detail: {
        selection: range.selection,
        from: range.from,
        to: range.to,
        actionId: actionId === 'custom' ? undefined : actionId,
      },
    }),
  );
}

function applyFormat(action: string) {
  closePopovers();
  window.dispatchEvent(
    new CustomEvent('solomd:format-action', {
      detail: { action, paneId: tiles.focusedPaneId },
    }),
  );
}

function insertSnippet(snippet: string) {
  closePopovers();
  window.dispatchEvent(
    new CustomEvent('solomd:insert-markdown', {
      detail: { snippet, paneId: tiles.focusedPaneId },
    }),
  );
}

function onTableAction() {
  closePopovers();
  const ctx = getEditorDocAndCaret();
  if (ctx && isCaretInTable(ctx.doc, ctx.caret)) {
    window.dispatchEvent(
      new CustomEvent('solomd:edit-table', {
        detail: { paneId: tiles.focusedPaneId },
      }),
    );
    return;
  }
  applyFormat('table');
}

function onFormulaAction() {
  closePopovers();
  const ctx = getEditorDocAndCaret();
  if (ctx && findMathSpanAt(ctx.doc, ctx.caret)) {
    window.dispatchEvent(
      new CustomEvent('solomd:edit-formula', {
        detail: { paneId: tiles.focusedPaneId },
      }),
    );
    return;
  }
  applyFormat('mathBlock');
}

async function onInsertLocalImage() {
  imageMenuOpen.value = false;
  const sel = await pickFile({
    filters: [
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tiff'] },
    ],
  });
  if (!sel) return;
  window.dispatchEvent(
    new CustomEvent('solomd:insert-image-path', {
      detail: { path: sel, paneId: tiles.focusedPaneId },
    }),
  );
}

function onInsertWebImage() {
  imageMenuOpen.value = false;
  window.dispatchEvent(
    new CustomEvent('solomd:open-image-url-dialog', {
      detail: { paneId: tiles.focusedPaneId },
    }),
  );
}

function moveCursor(delta: number) {
  closePopovers();
  window.dispatchEvent(
    new CustomEvent('solomd:move-cursor', {
      detail: { delta, paneId: tiles.focusedPaneId },
    }),
  );
}

function toggleCollapsed() {
  closePopovers();
  isCollapsed.value = !isCollapsed.value;
}

function blurActiveElement() {
  const active = document.activeElement as HTMLElement | null;
  if (active && typeof active.blur === 'function') {
    active.blur();
  }
}

function switchToReading() {
  closePopovers();
  blurActiveElement();
  settings.setTripleMode('reading');
  emit('dismiss');
}

function doneKeyboard() {
  blurActiveElement();
  dismissBar();
}

function dismissBar() {
  closePopovers();
  emit('dismiss');
}

onMounted(() => {
  document.addEventListener('mousedown', onDocClick, true);
  document.addEventListener('selectionchange', refreshContextualState);
  document.addEventListener('keyup', refreshContextualState, true);
  window.addEventListener('resize', closePopovers);
  refreshContextualState();
});

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocClick, true);
  document.removeEventListener('selectionchange', refreshContextualState);
  document.removeEventListener('keyup', refreshContextualState, true);
  window.removeEventListener('resize', closePopovers);
});
</script>

<template>
  <div
    class="mobile-accessory-bar"
    :class="{ 'mobile-accessory-bar--collapsed': isCollapsed }"
    role="toolbar"
    :aria-label="t('mobileUi.toolbarLabel')"
  >
    <!-- Collapsed floating mini-capsule: [Expand | Undo | Redo | Quick Read] -->
    <div v-if="isCollapsed" class="mobile-accessory-capsule">
      <button
        type="button"
        class="capsule-btn capsule-btn--expand"
        @mousedown.prevent
        @click="toggleCollapsed"
        :aria-expanded="false"
        :title="t('mobileUi.toolbarLabel')"
        :aria-label="t('mobileUi.toolbarLabel')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <div class="capsule-sep" aria-hidden="true"></div>

      <button
        type="button"
        class="capsule-btn"
        @mousedown.prevent
        @click="applyFormat('undo')"
        :title="t('menubar.undo')"
        :aria-label="t('menubar.undo')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7v6h6" />
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
        </svg>
      </button>

      <button
        type="button"
        class="capsule-btn"
        @mousedown.prevent
        @click="applyFormat('redo')"
        :title="t('menubar.redo')"
        :aria-label="t('menubar.redo')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 7v6h-6" />
          <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" />
        </svg>
      </button>

      <div class="capsule-sep" aria-hidden="true"></div>

      <button
        type="button"
        class="capsule-btn capsule-btn--read"
        @mousedown.prevent
        @click="switchToReading"
        :title="t('mobileUi.quickRead')"
        :aria-label="t('mobileUi.quickRead')"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
          <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
        </svg>
        <span>{{ t('mobileUi.quickRead') }}</span>
      </button>
    </div>

    <div v-else class="mobile-accessory-bar__scroll">
      <!-- Undo -->
      <button
        type="button"
        class="accessory-btn accessory-btn--history"
        @mousedown.prevent
        @click="applyFormat('undo')"
        :title="t('menubar.undo')"
        :aria-label="t('menubar.undo')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 7v6h6" />
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
        </svg>
      </button>

      <!-- Redo -->
      <button
        type="button"
        class="accessory-btn accessory-btn--history"
        @mousedown.prevent
        @click="applyFormat('redo')"
        :title="t('menubar.redo')"
        :aria-label="t('menubar.redo')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 7v6h-6" />
          <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" />
        </svg>
      </button>

      <div class="accessory-sep"></div>

      <!-- Slash Block Insert -->
      <button
        type="button"
        class="accessory-btn accessory-btn--slash"
        @mousedown.prevent
        @click="applyFormat('slashMenu')"
        :title="t('bubble.slashInsert')"
        :aria-label="t('bubble.slashInsert')"
      >
        <span class="glyph-slash">/</span>
      </button>

      <!-- Heading -->
      <button
        type="button"
        class="accessory-btn accessory-btn--h"
        @mousedown.prevent
        @click="applyFormat('headingUp')"
        :title="t('editorCtx.promoteHeading')"
        :aria-label="t('editorCtx.promoteHeading')"
      >
        <span class="glyph-h">H</span><span class="glyph-hash">#</span>
      </button>

      <!-- Bold -->
      <button
        type="button"
        class="accessory-btn accessory-btn--bold"
        @mousedown.prevent
        @click="applyFormat('bold')"
        :title="t('menubar.bold')"
        :aria-label="t('menubar.bold')"
      >
        B
      </button>

      <!-- Italic -->
      <button
        type="button"
        class="accessory-btn accessory-btn--italic"
        @mousedown.prevent
        @click="applyFormat('italic')"
        :title="t('menubar.italic')"
        :aria-label="t('menubar.italic')"
      >
        I
      </button>

      <!-- Underline -->
      <button
        type="button"
        class="accessory-btn accessory-btn--underline"
        @mousedown.prevent
        @click="applyFormat('underline')"
        :title="t('menubar.underline')"
        :aria-label="t('menubar.underline')"
      >
        U
      </button>

      <!-- Strikethrough -->
      <button
        type="button"
        class="accessory-btn accessory-btn--strike"
        @mousedown.prevent
        @click="applyFormat('strikethrough')"
        :title="t('menubar.strikethrough')"
        :aria-label="t('menubar.strikethrough')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M16 4H9a3 3 0 0 0-2.83 4" />
          <path d="M14 12a4 4 0 0 1 0 8H6" />
          <line x1="4" y1="12" x2="20" y2="12" />
        </svg>
      </button>

      <!-- Highlight -->
      <button
        type="button"
        class="accessory-btn accessory-btn--highlight"
        @mousedown.prevent
        @click="applyFormat('highlight')"
        :title="t('bubble.highlight')"
        :aria-label="t('bubble.highlight')"
      >
        <span class="glyph-highlight">==</span>
      </button>

      <!-- CJK Spacing -->
      <button
        type="button"
        class="accessory-btn accessory-btn--cjk"
        @mousedown.prevent
        @click="applyFormat('cjkSpacing')"
        :title="t('bubble.cjkSpace')"
        :aria-label="t('bubble.cjkSpace')"
      >
        <span class="glyph-cjk">&#x5B57;A</span>
      </button>

      <!-- AI Polish capsule (hidden in App Store builds) -->
      <div v-if="!IS_APP_STORE_BUILD" class="accessory-ai-wrap">
        <button
          ref="aiBtnRef"
          type="button"
          class="accessory-btn accessory-btn--ai"
          :class="{ 'is-active': aiMenuOpen }"
          :aria-expanded="aiMenuOpen"
          @mousedown.prevent
          @click="toggleAiMenu"
          :title="t('bubble.aiTitle')"
        >
          <svg class="ai-sparkle-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>
          </svg>
          <span class="ai-label">{{ t('mobileUi.aiPolishShort') }}</span>
          <svg class="ai-caret" :class="{ 'is-rotated': aiMenuOpen }" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m6 9 6 6 6-6"/>
          </svg>
        </button>
      </div>

      <div class="accessory-sep"></div>

      <!-- Task List -->
      <button
        type="button"
        class="accessory-btn accessory-btn--task"
        @mousedown.prevent
        @click="applyFormat('task')"
        :title="t('menubar.taskList')"
        :aria-label="t('menubar.taskList')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <polyline points="8 12 11 15 16 9" />
        </svg>
      </button>

      <!-- Bullet List -->
      <button
        type="button"
        class="accessory-btn accessory-btn--list"
        @mousedown.prevent
        @click="applyFormat('ul')"
        :title="t('menubar.bulletList')"
        :aria-label="t('menubar.bulletList')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="9" y1="6" x2="20" y2="6" />
          <line x1="9" y1="12" x2="20" y2="12" />
          <line x1="9" y1="18" x2="20" y2="18" />
          <circle cx="4" cy="6" r="1.5" fill="currentColor" />
          <circle cx="4" cy="12" r="1.5" fill="currentColor" />
          <circle cx="4" cy="18" r="1.5" fill="currentColor" />
        </svg>
      </button>

      <!-- Ordered List -->
      <button
        type="button"
        class="accessory-btn accessory-btn--ol"
        @mousedown.prevent
        @click="applyFormat('ol')"
        :title="t('menubar.numberedList')"
        :aria-label="t('menubar.numberedList')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="10" y1="6" x2="21" y2="6" />
          <line x1="10" y1="12" x2="21" y2="12" />
          <line x1="10" y1="18" x2="21" y2="18" />
          <path d="M4 6h1v4" />
          <path d="M4 10h2" />
        </svg>
      </button>

      <!-- Outdent -->
      <button
        type="button"
        class="accessory-btn accessory-btn--outdent"
        @mousedown.prevent
        @click="applyFormat('outdent')"
        :title="t('mobileUi.outdent')"
        :aria-label="t('mobileUi.outdent')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="7 8 3 12 7 16" />
          <line x1="21" y1="12" x2="11" y2="12" />
          <line x1="21" y1="6" x2="11" y2="6" />
          <line x1="21" y1="18" x2="11" y2="18" />
        </svg>
      </button>

      <!-- Indent -->
      <button
        type="button"
        class="accessory-btn accessory-btn--indent"
        @mousedown.prevent
        @click="applyFormat('indent')"
        :title="t('mobileUi.indent')"
        :aria-label="t('mobileUi.indent')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 8 7 12 3 16" />
          <line x1="21" y1="12" x2="11" y2="12" />
          <line x1="21" y1="6" x2="11" y2="6" />
          <line x1="21" y1="18" x2="11" y2="18" />
        </svg>
      </button>

      <div class="accessory-sep"></div>

      <!-- Link -->
      <button
        type="button"
        class="accessory-btn accessory-btn--link"
        @mousedown.prevent
        @click="applyFormat('link')"
        :title="t('menubar.insertLink')"
        :aria-label="t('menubar.insertLink')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
      </button>

      <!-- Wikilink -->
      <button
        type="button"
        class="accessory-btn accessory-btn--wikilink"
        @mousedown.prevent
        @click="insertSnippet('[[$|$]]')"
        :title="t('mobileUi.insertWikilink')"
        :aria-label="t('mobileUi.insertWikilink')"
      >
        <span class="glyph-wiki">[[]]</span>
      </button>

      <!-- Image dropdown trigger -->
      <div class="accessory-image-wrap">
        <button
          ref="imageBtnRef"
          type="button"
          class="accessory-btn accessory-btn--image"
          :class="{ 'is-active': imageMenuOpen }"
          :aria-expanded="imageMenuOpen"
          @mousedown.prevent
          @click="toggleImageMenu"
          :title="t('toolbar.insertImage')"
          :aria-label="t('toolbar.insertImage')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
          <svg class="ai-caret" :class="{ 'is-rotated': imageMenuOpen }" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m6 9 6 6 6-6"/>
          </svg>
        </button>
      </div>

      <!-- Inline Code -->
      <button
        type="button"
        class="accessory-btn accessory-btn--code"
        @mousedown.prevent
        @click="applyFormat('code')"
        :title="t('menubar.inlineCode')"
        :aria-label="t('menubar.inlineCode')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      </button>

      <!-- Fenced Code Block -->
      <button
        type="button"
        class="accessory-btn accessory-btn--codeblock"
        @mousedown.prevent
        @click="applyFormat('codeBlock')"
        :title="t('menubar.codeBlock')"
        :aria-label="t('menubar.codeBlock')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <polyline points="9 10 7 12 9 14" />
          <polyline points="15 10 17 12 15 14" />
          <line x1="13" y1="9" x2="11" y2="15" />
        </svg>
      </button>

      <!-- Blockquote -->
      <button
        type="button"
        class="accessory-btn accessory-btn--quote"
        @mousedown.prevent
        @click="applyFormat('quote')"
        :title="t('menubar.blockquote')"
        :aria-label="t('menubar.blockquote')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z" />
          <path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z" />
        </svg>
      </button>

      <!-- Callout Box -->
      <button
        type="button"
        class="accessory-btn accessory-btn--callout"
        @mousedown.prevent
        @click="applyFormat('callout')"
        :title="t('bubble.callout')"
        :aria-label="t('bubble.callout')"
      >
        <span class="glyph-callout">[!]</span>
      </button>

      <!-- Horizontal Rule -->
      <button
        type="button"
        class="accessory-btn accessory-btn--hr"
        @mousedown.prevent
        @click="insertSnippet('\n---\n')"
        :title="t('menubar.horizontalRule')"
        :aria-label="t('menubar.horizontalRule')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
          <line x1="3" y1="12" x2="21" y2="12" />
        </svg>
      </button>

      <!-- Table (insert or open interactive table editor when caret is inside a table) -->
      <button
        type="button"
        class="accessory-btn accessory-btn--table"
        :class="{ 'is-contextual': cursorInTable }"
        @mousedown.prevent
        @click="onTableAction"
        :title="cursorInTable ? t('editorCtx.openTableEditor') : t('menubar.insertTable')"
        :aria-label="cursorInTable ? t('editorCtx.openTableEditor') : t('menubar.insertTable')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="3" y1="15" x2="21" y2="15" />
          <line x1="9" y1="3" x2="9" y2="21" />
          <line x1="15" y1="3" x2="15" y2="21" />
        </svg>
      </button>

      <!-- Math / Formula (insert math block or open interactive formula editor when caret is in formula) -->
      <button
        type="button"
        class="accessory-btn accessory-btn--math"
        :class="{ 'is-contextual': cursorInFormula }"
        @mousedown.prevent
        @click="onFormulaAction"
        :title="cursorInFormula ? t('editorCtx.editFormula') : t('menubar.mathBlock')"
        :aria-label="cursorInFormula ? t('editorCtx.editFormula') : t('menubar.mathBlock')"
      >
        <span class="glyph-math">∑</span>
      </button>

      <!-- Cursor navigation pill -->
      <div class="accessory-cursor-group">
        <button
          type="button"
          class="accessory-cursor-btn"
          @mousedown.prevent
          @click="moveCursor(-1)"
          :title="t('mobileUi.cursorLeft')"
          :aria-label="t('mobileUi.cursorLeft')"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <div class="accessory-cursor-divider"></div>
        <button
          type="button"
          class="accessory-cursor-btn"
          @mousedown.prevent
          @click="moveCursor(1)"
          :title="t('mobileUi.cursorRight')"
          :aria-label="t('mobileUi.cursorRight')"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Right quick actions: Collapse, Quick Read, Done -->
    <div v-if="!isCollapsed" class="mobile-accessory-bar__right">
      <button
        type="button"
        class="accessory-btn accessory-btn--dismiss"
        @mousedown.prevent
        @click="toggleCollapsed"
        :aria-expanded="true"
        :title="t('mobileUi.dismissKeyboardBar')"
        :aria-label="t('mobileUi.dismissKeyboardBar')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="18 15 12 9 6 15" />
        </svg>
      </button>

      <button
        type="button"
        class="accessory-btn accessory-btn--read"
        @mousedown.prevent
        @click="switchToReading"
        :title="t('mobileUi.quickRead')"
        :aria-label="t('mobileUi.quickRead')"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
          <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
        </svg>
        <span class="accessory-pill-label">{{ t('mobileUi.quickRead') }}</span>
      </button>

      <button
        type="button"
        class="accessory-btn accessory-btn--done"
        @click="doneKeyboard"
        :title="t('mobileUi.doneKeyboard')"
        :aria-label="t('mobileUi.doneKeyboard')"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
        <span class="accessory-pill-label">{{ t('mobileUi.doneKeyboard') }}</span>
      </button>
    </div>

    <!-- Image insert popover menu -->
    <Teleport to="body">
      <Transition name="bubble-fade">
        <div
          v-if="imageMenuOpen"
          class="mobile-image-popover"
          role="menu"
          :style="{ top: `${imageMenuPos.top}px`, left: `${imageMenuPos.left}px` }"
          @click.stop
        >
          <button
            type="button"
            class="mobile-ai-item"
            role="menuitem"
            @click="onInsertLocalImage"
          >
            <div class="ai-item-icon-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </div>
            <div class="ai-item-text">
              <span class="ai-item-title">{{ t('mobileUi.insertImageLocal') }}</span>
            </div>
          </button>

          <button
            type="button"
            class="mobile-ai-item"
            role="menuitem"
            @click="onInsertWebImage"
          >
            <div class="ai-item-icon-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="2" y1="12" x2="22" y2="12" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
            </div>
            <div class="ai-item-text">
              <span class="ai-item-title">{{ t('mobileUi.insertImageUrl') }}</span>
            </div>
          </button>
        </div>
      </Transition>
    </Teleport>

    <!-- Mobile AI Rewrite popover menu -->
    <Teleport to="body">
      <Transition name="bubble-fade">
        <div
          v-if="!IS_APP_STORE_BUILD && aiMenuOpen"
          class="mobile-ai-popover"
          role="menu"
          :style="{ top: `${menuPos.top}px`, left: `${menuPos.left}px` }"
          @click.stop
        >
          <!-- 1. CatStep Polish -->
          <button
            type="button"
            class="mobile-ai-item"
            role="menuitem"
            @click="handleAiAction('catstepPolish')"
          >
            <div class="ai-item-icon-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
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

          <!-- 2. Expand Content -->
          <button
            type="button"
            class="mobile-ai-item"
            role="menuitem"
            @click="handleAiAction('catstepExpand')"
          >
            <div class="ai-item-icon-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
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

          <!-- 3. Grammar Fix -->
          <button
            type="button"
            class="mobile-ai-item"
            role="menuitem"
            @click="handleAiAction('catstepFix')"
          >
            <div class="ai-item-icon-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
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

          <!-- 4. Remove AI Tone -->
          <button
            type="button"
            class="mobile-ai-item"
            role="menuitem"
            @click="handleAiAction('catstepDeAI')"
          >
            <div class="ai-item-icon-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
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

          <!-- 5. Custom instruction -->
          <button
            type="button"
            class="mobile-ai-item mobile-ai-item--custom"
            role="menuitem"
            @click="handleAiAction('custom')"
          >
            <div class="ai-item-icon-wrap">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                <line x1="9" y1="10" x2="15" y2="10"/>
              </svg>
            </div>
            <div class="ai-item-text">
              <span class="ai-item-title">{{ t('ai.custom') }}</span>
              <span class="ai-item-desc">{{ t('mobileUi.aiCustomDesc') }}</span>
            </div>
          </button>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.mobile-accessory-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  background: color-mix(in srgb, var(--bg-elev) 84%, transparent);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 16%, var(--border));
  box-shadow: 0 4px 16px -4px rgba(0, 0, 0, 0.08);
  user-select: none;
  z-index: 45;
  flex-shrink: 0;
  box-sizing: border-box;
}

.mobile-accessory-bar--collapsed {
  height: auto;
  padding: 5px 10px 3px;
  justify-content: flex-end;
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border-bottom: none;
  box-shadow: none;
  pointer-events: none;
}

.mobile-accessory-capsule {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-elev) 90%, transparent);
  backdrop-filter: blur(20px) saturate(175%);
  -webkit-backdrop-filter: blur(20px) saturate(175%);
  border: 1px solid color-mix(in srgb, var(--accent) 24%, var(--border));
  box-shadow: 0 6px 18px -4px rgba(0, 0, 0, 0.16), 0 1px 3px rgba(0, 0, 0, 0.08);
  pointer-events: auto;
}

.capsule-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  min-width: 30px;
  padding: 0 7px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, transform 0.1s ease;
  -webkit-tap-highlight-color: transparent;
}

.capsule-btn:active {
  background: var(--bg-hover);
  transform: scale(0.92);
}

.capsule-btn--expand {
  color: var(--text-muted);
}

.capsule-btn--read {
  padding: 0 10px;
  background: color-mix(in srgb, var(--accent) 13%, transparent);
  color: var(--accent);
}

.capsule-btn--read:active {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}

.capsule-sep {
  width: 1px;
  height: 15px;
  background: color-mix(in srgb, var(--border) 75%, transparent);
  margin: 0 2px;
  flex-shrink: 0;
}

.mobile-accessory-bar__scroll {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding: 0 8px;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  flex: 1;
  min-width: 0;
}

.mobile-accessory-bar__scroll::-webkit-scrollbar {
  display: none;
}

.mobile-accessory-bar__right {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border-left: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  flex-shrink: 0;
}

/* Accessory Button */
.accessory-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  min-width: 40px;
  padding: 0 8px;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  border-radius: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 0.12s ease;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
}

.accessory-btn:active {
  background: var(--bg-hover);
  transform: scale(0.92);
  border-color: var(--accent);
}

.accessory-btn.is-contextual {
  background: color-mix(in srgb, var(--accent) 14%, var(--bg));
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 14%, transparent);
}

/* Specific button styles */
.accessory-btn--h {
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, sans-serif);
  font-weight: 800;
  color: var(--accent);
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
}

.glyph-h {
  font-size: 13px;
  line-height: 1;
}

.glyph-hash {
  font-size: 10px;
  font-weight: 700;
  opacity: 0.85;
}

.accessory-btn--bold {
  font-weight: 900;
  font-size: 14px;
  font-family: var(--font-sans, sans-serif);
}

.accessory-btn--italic {
  font-style: italic;
  font-weight: 700;
  font-size: 14px;
  font-family: 'Times New Roman', Times, serif;
}

.accessory-btn--underline {
  text-decoration: underline;
  text-underline-offset: 2px;
  font-weight: 700;
  font-size: 13.5px;
}

.accessory-btn--strike {
  color: var(--text-muted);
}

.accessory-btn--task {
  color: var(--accent, #3b82f6);
}

.accessory-btn--wikilink {
  color: var(--accent);
  padding: 0 7px;
}

.glyph-wiki {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: -0.6px;
}

.accessory-image-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.accessory-btn--image {
  gap: 3px;
  padding: 0 8px;
}

.accessory-btn--image.is-active {
  background: color-mix(in srgb, var(--accent) 16%, var(--bg));
  border-color: var(--accent);
  color: var(--accent);
}

.accessory-btn--code,
.accessory-btn--codeblock {
  color: var(--accent);
}

.accessory-btn--table {
  color: var(--accent, #3b82f6);
}

.accessory-btn--math {
  color: #8b5cf6;
  font-family: 'Times New Roman', Times, serif;
}

.glyph-math {
  font-size: 15px;
  font-weight: 700;
  line-height: 1;
}

.accessory-btn--slash {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--bg));
  border-color: color-mix(in srgb, var(--accent) 32%, var(--border));
}

.glyph-slash {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 15px;
  font-weight: 800;
  line-height: 1;
}

.accessory-btn--highlight {
  padding: 0 7px;
}

.glyph-highlight {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 5px;
  border-radius: 5px;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 11px;
  font-weight: 800;
  line-height: 1.2;
  background: rgba(245, 158, 11, 0.24);
  color: color-mix(in srgb, #b45309 78%, var(--text));
  box-shadow: inset 0 -1px 0 rgba(245, 158, 11, 0.45);
}

.accessory-btn--callout {
  color: var(--accent, #3b82f6);
  padding: 0 7px;
}

.glyph-callout {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: -0.4px;
}

.accessory-btn--cjk {
  padding: 0 7px;
}

.glyph-cjk {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

/* Cursor navigation pill */
.accessory-cursor-group {
  display: inline-flex;
  align-items: center;
  height: 40px;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 0 2px;
  flex-shrink: 0;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
}

.accessory-cursor-btn {
  background: transparent;
  border: none;
  color: var(--text);
  width: 38px;
  height: 38px;
  min-width: 38px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  border-radius: 7px;
  transition: all 0.12s ease;
  padding: 0;
}

.accessory-cursor-btn:active {
  background: var(--bg-hover);
  color: var(--accent);
  transform: scale(0.9);
}

.accessory-cursor-divider {
  width: 1px;
  height: 18px;
  background: var(--border);
}

/* Collapse, Quick Read & Done buttons */
.accessory-btn--dismiss {
  height: 36px;
  width: 32px;
  min-width: 32px;
  background: var(--bg-hover);
  border-color: transparent;
  color: var(--text-muted);
  border-radius: 9px;
  padding: 0;
}

.accessory-btn--dismiss:active {
  background: var(--border);
  color: var(--text);
  transform: scale(0.92);
}

.accessory-btn--read {
  height: 36px;
  min-width: 0;
  padding: 0 8px;
  gap: 4px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--accent) 12%, var(--bg));
  border-color: color-mix(in srgb, var(--accent) 32%, transparent);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
}

.accessory-btn--read:active {
  background: color-mix(in srgb, var(--accent) 22%, var(--bg));
  transform: scale(0.93);
}

.accessory-btn--done {
  height: 36px;
  min-width: 0;
  padding: 0 9px;
  gap: 3px;
  border-radius: 9px;
  background: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 70%, transparent);
  color: var(--accent-fg, #ffffff);
  font-size: 12px;
  font-weight: 600;
}

.accessory-btn--done:active {
  opacity: 0.9;
  transform: scale(0.93);
}

.accessory-pill-label {
  line-height: 1;
}

/* AI Button & Capsule */
.accessory-ai-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.accessory-btn--ai {
  padding: 0 8px;
  gap: 4px;
  background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 15%, var(--bg)), color-mix(in srgb, var(--accent) 7%, var(--bg)));
  border: 1px solid color-mix(in srgb, var(--accent) 36%, transparent);
  color: var(--accent);
  font-weight: 600;
  font-size: 12px;
}

.accessory-btn--ai:hover,
.accessory-btn--ai.is-active {
  background: color-mix(in srgb, var(--accent) 18%, var(--bg));
  border-color: var(--accent);
}

.ai-sparkle-icon {
  flex-shrink: 0;
}

.ai-label {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: -0.2px;
}

.ai-caret {
  flex-shrink: 0;
  opacity: 0.7;
  transition: transform 0.15s ease;
}

.ai-caret.is-rotated {
  transform: rotate(180deg);
}

.accessory-sep {
  width: 1px;
  height: 18px;
  background: color-mix(in srgb, var(--border) 70%, transparent);
  margin: 0 2px;
  flex-shrink: 0;
}

/* Mobile Popover Menus (AI & Image) */
.mobile-ai-popover,
.mobile-image-popover {
  position: fixed;
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
  overscroll-behavior: contain;
  background: color-mix(in srgb, var(--bg-elev) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  box-shadow: 0 18px 44px -8px rgba(0, 0, 0, 0.28), 0 4px 12px rgba(0, 0, 0, 0.08), inset 0 1px 0 color-mix(in srgb, #ffffff 14%, transparent);
  border-radius: 14px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 9999;
  backdrop-filter: blur(24px) saturate(175%);
  -webkit-backdrop-filter: blur(24px) saturate(175%);
  user-select: none;
  box-sizing: border-box;
}

.mobile-ai-popover {
  width: 242px;
  max-width: min(242px, calc(100vw - 16px));
}

.mobile-image-popover {
  width: 188px;
  max-width: min(188px, calc(100vw - 16px));
}

.mobile-ai-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 9px;
  border-radius: 9px;
  border: none;
  background: transparent;
  color: var(--text, #222);
  cursor: pointer;
  text-align: left;
  transition: background 0.12s ease;
  width: 100%;
}

.mobile-ai-item:hover,
.mobile-ai-item:active {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.mobile-ai-item--custom {
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: 0 0 9px 9px;
  margin-top: 2px;
  padding-top: 8px;
}

.ai-item-icon-wrap {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent) 11%, transparent);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: all 0.12s ease;
}

.mobile-ai-item:active .ai-item-icon-wrap {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  color: var(--accent);
}

.ai-item-text {
  display: flex;
  flex-direction: column;
  gap: 1.5px;
  min-width: 0;
  flex: 1;
}

.ai-item-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.3;
}

.ai-item-desc {
  font-size: 10.5px;
  color: var(--text-muted, #777);
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Compact bar height in landscape (e.g. 844x390) */
@media (max-height: 440px) {
  .mobile-accessory-bar {
    height: 40px;
  }

  .accessory-btn,
  .accessory-cursor-group,
  .accessory-btn--dismiss,
  .accessory-btn--read,
  .accessory-btn--done {
    height: 30px;
  }

  .accessory-btn {
    min-width: 34px;
  }

  .accessory-btn--dismiss {
    width: 30px;
    min-width: 30px;
  }

  .accessory-btn--read,
  .accessory-btn--done {
    min-width: 0;
    padding: 0 7px;
    font-size: 11.5px;
  }

  .accessory-cursor-btn {
    width: 32px;
    height: 30px;
    min-width: 32px;
  }
}

/* Animations */
.bubble-fade-enter-active,
.bubble-fade-leave-active {
  transition: opacity 0.15s cubic-bezier(0.16, 1, 0.3, 1), transform 0.15s cubic-bezier(0.16, 1, 0.3, 1);
}

.bubble-fade-enter-from {
  opacity: 0;
  transform: translateY(-4px) scale(0.96);
}

.bubble-fade-leave-to {
  opacity: 0;
  transform: translateY(-2px) scale(0.98);
}
</style>
