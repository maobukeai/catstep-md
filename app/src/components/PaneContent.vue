<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import Editor from './Editor.vue';
import Preview from './Preview.vue';
import { useSettingsStore } from '../stores/settings';
import { useTilesStore } from '../stores/tiles';
import type { Tab } from '../types';
import { isWindowsEditorRuntime, shouldUsePlainWindowsEditor } from '../lib/platform';

const props = defineProps<{
  paneId: string;
  tab: Tab | undefined;
}>();

const emit = defineEmits<{
  (e: 'cursor', line: number, col: number): void;
  (e: 'selection', text: string): void;
}>();

const settings = useSettingsStore();
const tiles = useTilesStore();

const editorRef = ref<InstanceType<typeof Editor> | null>(null);
const previewRef = ref<InstanceType<typeof Preview> | null>(null);

const showEditor = computed(
  () => props.tab?.language !== 'markdown' || settings.viewMode !== 'preview'
);
// `liveEdit` mode is editor-only: the inline-rendered markdown IS the
// preview, so we don't show the separate Preview pane next to it.
const showPreview = computed(
  () =>
    props.tab?.language === 'markdown' &&
    settings.viewMode !== 'edit' &&
    settings.viewMode !== 'liveEdit'
);

const isFocused = computed(() => tiles.focusedPaneId === props.paneId);
const windowsEditorRuntime = isWindowsEditorRuntime();
// Preserve CodeMirror history/caret across platforms. Only explicit fallback
// via ?forcePlain needs a key switch between plain and vim.
const editorImplementationKey = computed(() => {
  if (!windowsEditorRuntime) return `${props.paneId}:codemirror`;
  return `${props.paneId}:${shouldUsePlainWindowsEditor(windowsEditorRuntime, settings.vimMode) ? 'plain' : 'vim'}`;
});

function onCursor(line: number, col: number) {
  if (isFocused.value) {
    emit('cursor', line, col);
  }
}

function onSelection(text: string) {
  if (isFocused.value) {
    emit('selection', text);
  }
}

function gotoLine(line?: number, from?: number, to?: number, original?: string, isProofread = false, heading?: string, isAgentJump = false, endLine?: number, smooth = true, pulse = true) {
  if (settings.viewMode === 'preview') {
    if (line) previewRef.value?.scrollToLine(line, smooth);
  } else {
    editorRef.value?.gotoLine(line, from, to, original, isProofread, heading, isAgentJump, endLine, smooth, pulse);
  }
}

// ---- Pane-scoped scroll sync ----
let syncEditorScroll: (() => void) | null = null;
let syncPreviewScroll: (() => void) | null = null;
let syncGuard = false;
let isPaneUnmounted = false;
const pendingSyncTimers = new Set<ReturnType<typeof setTimeout>>();

function scheduleSyncTask(fn: () => void, delayMs: number): void {
  const id = setTimeout(() => {
    pendingSyncTimers.delete(id);
    if (!isPaneUnmounted) fn();
  }, delayMs);
  pendingSyncTimers.add(id);
}

function getPreviewElementsByLine(preview: HTMLElement): Array<{ line: number; el: HTMLElement }> {
  const nodes = preview.querySelectorAll<HTMLElement>('[data-source-line]');
  const list: Array<{ line: number; el: HTMLElement }> = [];
  for (const el of Array.from(nodes)) {
    if (el.closest('section.footnotes')) continue;
    // Skip wrapper containers (<ul>, <ol>, <blockquote>) that contain nested
    // [data-source-line] children so scrolling inside a long list/quote isn't
    // trapped at the container's opening line.
    if (
      (el.tagName === 'UL' || el.tagName === 'OL' || el.tagName === 'BLOCKQUOTE') &&
      el.querySelector('[data-source-line]')
    ) {
      continue;
    }
    const n = Number(el.getAttribute('data-source-line') || '0');
    if (n > 0) list.push({ line: n, el });
  }
  list.sort((a, b) => a.line - b.line);
  return list;
}

function findNearestEntry<T extends { line: number }>(list: T[], line: number): T | null {
  if (!list.length) return null;
  let lo = 0, hi = list.length - 1, best = list[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].line <= line) { best = list[mid]; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

// Index of the last anchor at/before `line` (-1 when none). The anchor AFTER
// it brackets the viewport top, letting both sync directions interpolate
// between the two instead of snapping to the earlier one. Snapping kept the
// panes level only when an anchor sat exactly at the viewport top; anywhere
// inside a tall block (a long wrapped paragraph, an image) the panes were off
// by up to the block height difference — the 双栏内容上下错位 complaint.
function findAnchorIndex<T extends { line: number }>(list: T[], line: number): number {
  let lo = 0, hi = list.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].line <= line) { best = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

function bindScrollSync() {
  if (syncEditorScroll) syncEditorScroll();
  if (syncPreviewScroll) syncPreviewScroll();
  syncEditorScroll = null;
  syncPreviewScroll = null;

  if (isPaneUnmounted || settings.viewMode !== 'split') return;

  const paneEl = document.querySelector(`[data-pane-id="${props.paneId}"]`);
  if (!paneEl) return;
  const editor = paneEl.querySelector(
    '.pane--editor .cm-scroller, .pane--editor .plain-block-editor, .pane--editor .plain-editor',
  ) as HTMLElement | null;
  const preview = paneEl.querySelector('.pane--preview .preview-host') as HTMLElement | null;
  if (!editor || !preview) return;

  let cachedPreviewLines: Array<{ line: number; el: HTMLElement }> | null = null;
  const getCachedLines = () => {
    if (!cachedPreviewLines) cachedPreviewLines = getPreviewElementsByLine(preview);
    return cachedPreviewLines;
  };
  const anchorObserver = new MutationObserver(() => { cachedPreviewLines = null; });
  anchorObserver.observe(preview, { childList: true, subtree: true });

  let activePane: 'editor' | 'preview' | null = null;
  let activeTimer: ReturnType<typeof setTimeout> | null = null;
  const markActive = (which: 'editor' | 'preview') => {
    activePane = which;
    if (activeTimer) clearTimeout(activeTimer);
    activeTimer = setTimeout(() => { activePane = null; }, 350);
  };
  const intentEvents = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const;
  const editorIntent = () => markActive('editor');
  const previewIntent = () => markActive('preview');
  for (const ev of intentEvents) {
    editor.addEventListener(ev, editorIntent, { passive: true });
    preview.addEventListener(ev, previewIntent, { passive: true });
  }

  let editorRaf: number | null = null;
  let previewRaf: number | null = null;

  const runEditorScroll = () => {
    if (syncGuard || activePane === 'preview') return;
    if (activePane === 'editor') markActive('editor');
    const cmRef = editorRef.value as any;
    let currentLine: number | null = null;
    if (cmRef?.getViewLine) {
      currentLine = cmRef.getViewLine();
    }
    if (!currentLine) return;

    const previewLines = getCachedLines();
    const idx = findAnchorIndex(previewLines, Math.floor(currentLine));
    if (idx < 0) {
      const emax = editor.scrollHeight - editor.clientHeight;
      const pmax = preview.scrollHeight - preview.clientHeight;
      if (emax > 0 && pmax > 0) {
        syncGuard = true;
        preview.scrollTop = (editor.scrollTop / emax) * pmax;
        requestAnimationFrame(() => { syncGuard = false; });
      }
      return;
    }
    const wrapRect = preview.getBoundingClientRect();
    const a = previewLines[idx];
    const aRect = a.el.getBoundingClientRect();
    const aTop = aRect.top;
    let target = aTop;
    const b = previewLines.find((e, i) => i > idx && e.line > a.line);
    if (b && currentLine > a.line) {
      let t: number | null = null;
      const yA = cmRef?.lineTopY ? cmRef.lineTopY(a.line) : null;
      const yB = cmRef?.lineTopY ? cmRef.lineTopY(b.line) : null;
      if (yA != null && yB != null && yB > yA) {
        t = Math.max(0, Math.min(1, (editor.scrollTop - yA) / (yB - yA)));
      } else {
        t = Math.min(1, (currentLine - a.line) / (b.line - a.line));
      }
      target = aTop + t * (b.el.getBoundingClientRect().top - aTop);
    } else if (!b) {
      const yA = cmRef?.lineTopY ? cmRef.lineTopY(a.line) : null;
      const emax = Math.max(0, editor.scrollHeight - editor.clientHeight);
      const pmax = Math.max(0, preview.scrollHeight - preview.clientHeight);
      if (yA != null && emax > yA) {
        const t = Math.max(0, Math.min(1, (editor.scrollTop - yA) / (emax - yA)));
        const aDocTop = preview.scrollTop + (aTop - wrapRect.top) - 8;
        syncGuard = true;
        preview.scrollTop = aDocTop + t * Math.max(0, pmax - aDocTop);
        requestAnimationFrame(() => { syncGuard = false; });
        return;
      }
    }
    syncGuard = true;
    preview.scrollTop += target - wrapRect.top - 8;
    requestAnimationFrame(() => { syncGuard = false; });
  };

  const runPreviewScroll = () => {
    if (syncGuard || activePane === 'editor') return;
    if (activePane === 'preview') markActive('preview');
    const cmRef = editorRef.value as any;
    const previewLines = getCachedLines();
    const wrapTop = preview.getBoundingClientRect().top + 8;
    for (let i = 0; i < previewLines.length; i++) {
      const r = previewLines[i].el.getBoundingClientRect();
      if (r.bottom < wrapTop) continue;
      const a = previewLines[i];
      let targetLine: number = a.line;
      let t = 0;
      let b: { line: number } | null = null;
      const next = previewLines.find((e, j) => j > i && e.line > a.line);
      if (r.top < wrapTop && next) {
        const bTop = next.el.getBoundingClientRect().top;
        t = bTop > r.top ? Math.min(1, (wrapTop - r.top) / (bTop - r.top)) : 0;
        b = next;
        targetLine = a.line + t * (next.line - a.line);
      } else if (r.top < wrapTop && !next) {
        const totalLines = Math.max(a.line, (props.tab?.content || '').split('\n').length);
        const spanPx = Math.max(1, r.bottom - r.top);
        t = Math.max(0, Math.min(1, (wrapTop - r.top) / spanPx));
        const yA = cmRef?.lineTopY ? cmRef.lineTopY(a.line) : null;
        const emax = Math.max(0, editor.scrollHeight - editor.clientHeight);
        if (yA != null && emax > yA) {
          syncGuard = true;
          editor.scrollTop = Math.max(0, yA + t * Math.max(0, emax - yA) - 8);
          requestAnimationFrame(() => { syncGuard = false; });
          break;
        }
        targetLine = a.line + t * Math.max(0, totalLines - a.line);
      }
      const yA = cmRef?.lineTopY ? cmRef.lineTopY(a.line) : null;
      const yB = b && cmRef?.lineTopY ? cmRef.lineTopY(b.line) : null;
      syncGuard = true;
      if (yA != null && (t === 0 || (yB != null && yB > yA))) {
        editor.scrollTop = Math.max(0, yA + (yB != null ? t * (yB - yA) : 0) - 8);
      } else if (cmRef?.scrollToLine) {
        cmRef.scrollToLine(targetLine);
      }
      requestAnimationFrame(() => { syncGuard = false; });
      break;
    }
  };

  const onEditorScroll = () => {
    if (syncGuard || activePane === 'preview') return;
    if (editorRaf == null) {
      editorRaf = requestAnimationFrame(() => {
        editorRaf = null;
        runEditorScroll();
      });
    }
  };

  const onPreviewScroll = () => {
    if (syncGuard || activePane === 'editor') return;
    if (previewRaf == null) {
      previewRaf = requestAnimationFrame(() => {
        previewRaf = null;
        runPreviewScroll();
      });
    }
  };

  editor.addEventListener('scroll', onEditorScroll, { passive: true });
  preview.addEventListener('scroll', onPreviewScroll, { passive: true });
  syncEditorScroll = () => {
    if (editorRaf != null) cancelAnimationFrame(editorRaf);
    editor.removeEventListener('scroll', onEditorScroll);
    for (const ev of intentEvents) editor.removeEventListener(ev, editorIntent);
  };
  syncPreviewScroll = () => {
    if (previewRaf != null) cancelAnimationFrame(previewRaf);
    anchorObserver.disconnect();
    preview.removeEventListener('scroll', onPreviewScroll);
    for (const ev of intentEvents) preview.removeEventListener(ev, previewIntent);
    if (activeTimer) clearTimeout(activeTimer);
  };
}

// v4.3.0 issue #67: preserve scroll position across view-mode switches.
// User flow: scrolls down in preview → finds typo → flips to edit mode →
// previously snapped back to line 1, forcing them to find the spot again.
// We snapshot the "current top line" from whichever view is leaving the DOM,
// then scroll the newly mounted view(s) to that line so the cursor / reader
// stays in roughly the same place.
function getCurrentTopLine(paneEl: Element, fromMode: string): number | null {
  if (fromMode === 'preview' || fromMode === 'reading') {
    const preview = paneEl.querySelector('.pane--preview .preview-host') as HTMLElement | null;
    if (!preview) return null;
    const list = getPreviewElementsByLine(preview);
    const wrapTop = preview.getBoundingClientRect().top;
    for (const { line, el } of list) {
      const r = el.getBoundingClientRect();
      if (r.bottom >= wrapTop) return line;
    }
    return null;
  }
  // edit / liveEdit / split — use the editor's top visible line
  const cmRef = editorRef.value as any;
  return cmRef?.getViewLine ? cmRef.getViewLine() : null;
}

function restoreToLine(paneEl: Element, toMode: string, line: number) {
  try {
    if (toMode === 'edit' || toMode === 'liveEdit' || toMode === 'split') {
      const cmRef = editorRef.value as any;
      if (cmRef?.scrollToLine) cmRef.scrollToLine(line);
    }
    if (toMode === 'preview' || toMode === 'reading' || toMode === 'split') {
      const preview = paneEl.querySelector('.pane--preview .preview-host') as HTMLElement | null;
      if (preview) {
        const list = getPreviewElementsByLine(preview);
        const entry = findNearestEntry(list, line);
        if (entry) {
          const elRect = entry.el.getBoundingClientRect();
          const wrapRect = preview.getBoundingClientRect();
          preview.scrollTop += elRect.top - wrapRect.top - 8;
        }
      }
    }
  } catch {}
}

watch(() => settings.viewMode, (newMode, oldMode) => {
  const isBothEditor =
    (oldMode === 'edit' || oldMode === 'liveEdit') &&
    (newMode === 'edit' || newMode === 'liveEdit');
  if (isBothEditor) {
    bindScrollSync();
    return;
  }
  const paneEl = document.querySelector(`[data-pane-id="${props.paneId}"]`);
  const savedLine = paneEl ? getCurrentTopLine(paneEl, oldMode) : null;
  scheduleSyncTask(() => {
    if (savedLine != null) {
      const newPaneEl = document.querySelector(`[data-pane-id="${props.paneId}"]`);
      if (newPaneEl) restoreToLine(newPaneEl, newMode, savedLine);
    }
    bindScrollSync();
  }, 100);
});

watch(() => [props.tab?.id, editorImplementationKey.value], () => {
  scheduleSyncTask(bindScrollSync, 100);
});

onMounted(() => {
  isPaneUnmounted = false;
  scheduleSyncTask(bindScrollSync, 300);
  window.addEventListener('solomd:outline-goto', onOutlineGotoEvent);
  window.addEventListener('solomd:insert-markdown', onInsertMarkdownEvent);
  window.addEventListener('solomd:insert-image-path', onInsertImagePathEvent);
  window.addEventListener('solomd:insert-image-url', onInsertImageUrlEvent);
  window.addEventListener('solomd:upload-local-images', onUploadLocalImagesEvent);
  window.addEventListener('solomd:editor-find', onEditorFindEvent);
  window.addEventListener('solomd:preview-search', onPreviewSearchEvent);
  window.addEventListener('solomd:fold', onFoldEvent);
  window.addEventListener('solomd:edit-table', onEditTableEvent);
  window.addEventListener('solomd:edit-formula', onEditFormulaEvent);
  window.addEventListener('solomd:format-action', onFormatActionEvent);
});

onBeforeUnmount(() => {
  isPaneUnmounted = true;
  for (const id of pendingSyncTimers) clearTimeout(id);
  pendingSyncTimers.clear();
  syncEditorScroll?.();
  syncPreviewScroll?.();
  window.removeEventListener('solomd:outline-goto', onOutlineGotoEvent);
  window.removeEventListener('solomd:insert-markdown', onInsertMarkdownEvent);
  window.removeEventListener('solomd:insert-image-path', onInsertImagePathEvent);
  window.removeEventListener('solomd:insert-image-url', onInsertImageUrlEvent);
  window.removeEventListener('solomd:upload-local-images', onUploadLocalImagesEvent);
  window.removeEventListener('solomd:editor-find', onEditorFindEvent);
  window.removeEventListener('solomd:preview-search', onPreviewSearchEvent);
  window.removeEventListener('solomd:fold', onFoldEvent);
  window.removeEventListener('solomd:edit-table', onEditTableEvent);
  window.removeEventListener('solomd:edit-formula', onEditFormulaEvent);
  window.removeEventListener('solomd:format-action', onFormatActionEvent);
});

defineExpose({ gotoLine, editorRef });

function onOutlineGotoEvent(e: Event) {
  const { line, paneId, from, to, original, isProofread, heading, isAgentJump, endLine, smooth, pulse } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  tiles.setFocusedPane(props.paneId);
  gotoLine(line, from, to, original, !!isProofread, heading, !!isAgentJump, endLine, smooth ?? true, pulse ?? true);
}

function onInsertMarkdownEvent(e: Event) {
  const { snippet, paneId } = (e as CustomEvent).detail;
  if (paneId !== props.paneId) return;
  const ed = editorRef.value as unknown as { insertMarkdown?: (s: string) => void } | null;
  ed?.insertMarkdown?.(snippet);
}

function onInsertImagePathEvent(e: Event) {
  const { path, paneId } = (e as CustomEvent).detail;
  if (paneId !== props.paneId) return;
  const ed = editorRef.value as unknown as { insertImageFromPath?: (p: string) => void } | null;
  ed?.insertImageFromPath?.(path);
}

function onInsertImageUrlEvent(e: Event) {
  const { url, alt, paneId } = (e as CustomEvent).detail;
  if (paneId !== props.paneId) return;
  const ed = editorRef.value as unknown as { insertImageUrl?: (u: string, a?: string) => void } | null;
  ed?.insertImageUrl?.(url, alt || '');
}

function onUploadLocalImagesEvent(e: Event) {
  const { paneId } = (e as CustomEvent).detail;
  if (paneId !== props.paneId) return;
  const ed = editorRef.value as unknown as { uploadLocalImages?: () => void } | null;
  ed?.uploadLocalImages?.();
}

function onEditorFindEvent(e: Event) {
  const { paneId, replace } = (e as CustomEvent).detail || {};
  // No paneId → the focused pane handles it.
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
  const ed = editorRef.value as unknown as { openFind?: (opts?: { replace?: boolean }) => void } | null;
  ed?.openFind?.({ replace: !!replace });
}

/** Formula editor — same focused-pane routing as find. */
function onEditFormulaEvent(e: Event) {
  const { paneId } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
  const ed = editorRef.value as unknown as { openFormulaAtCursor?: () => void } | null;
  ed?.openFormulaAtCursor?.();
}

/** Grid table editor — same focused-pane routing as find. */
function onEditTableEvent(e: Event) {
  const { paneId } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
  const ed = editorRef.value as unknown as { openTableAtCursor?: () => void } | null;
  ed?.openTableAtCursor?.();
}

/** Heading folding — same focused-pane routing as find (#fold). */
function onFoldEvent(e: Event) {
  const { paneId, action, level } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
  const ed = editorRef.value as unknown as {
    applyFold?: (a: string, l?: number) => void;
  } | null;
  ed?.applyFold?.(action || 'toggle', level);
}

function onFormatActionEvent(e: Event) {
  const { paneId, action, options } = (e as CustomEvent).detail || {};
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  const containsActive = !!activeEl && (
    !!activeEl.closest('.pane--editor') ||
    !!activeEl.closest('.plain-host') ||
    !!activeEl.closest('.cm-editor')
  );
  if (paneId && paneId !== props.paneId && !containsActive) return;
  if (!paneId && !isFocused.value && !containsActive) return;
  const ed = editorRef.value as unknown as {
    applyFormat?: (act: string, opts?: any) => void;
  } | null;
  ed?.applyFormat?.(action, options);
}

function onPreviewScrollLine(line: number) {
  if (settings.viewMode === 'preview' && isFocused.value) {
    emit('cursor', line, 1);
  }
}
function onPreviewSearchEvent(e: Event) {
  const { paneId } = (e as CustomEvent).detail;
  if (paneId !== props.paneId) return;
  (previewRef.value as unknown as { openSearch?: () => void } | null)?.openSearch?.();
}
</script>

<template>
  <div class="pane-content">
    <div class="pane pane--editor" v-if="showEditor && tab">
      <Editor
        :key="editorImplementationKey"
        ref="editorRef"
        :tab="tab"
        :focus-mode="settings.focusMode"
        :typewriter-mode="settings.typewriterMode"
        :spell-check="settings.spellCheck"
        @cursor="onCursor"
        @selection="onSelection"
      />
    </div>
    <div class="pane pane--preview" v-if="showPreview && tab">
      <Preview
        ref="previewRef"
        :source="tab.content"
        :file-path="tab.filePath"
        :tab-id="tab.id"
        @scroll-line="onPreviewScrollLine"
      />
    </div>
  </div>
</template>

<style scoped>
.pane-content {
  flex: 1;
  display: flex;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
/* #168 phone layout for these panes lives in styles/main.css — a scoped
   block can't reach it: `:global(.x) .y` compiles down to `.x` here. */
.pane {
  flex: 1;
  min-width: 0;
  height: 100%;
}
.pane--editor + .pane--preview {
  border-left: 1px solid var(--border);
}
</style>
