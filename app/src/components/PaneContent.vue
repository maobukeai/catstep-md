<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import Editor from './Editor.vue';
import Preview from './Preview.vue';
import { useSettingsStore } from '../stores/settings';
import { useTilesStore } from '../stores/tiles';
import { useTabsStore } from '../stores/tabs';
import { useWorkspaceStore } from '../stores/workspace';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';
import type { Tab } from '../types';
import { isWindowsEditorRuntime, shouldUsePlainWindowsEditor } from '../lib/platform';
import { NOTE_TEMPLATES, getNoteTemplate } from '../lib/note-templates';
import { notePathKey } from '../lib/note-document';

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
const tabs = useTabsStore();
const workspace = useWorkspaceStore();
const files = useFiles();
const { t } = useI18n();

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

const showLaunchpad = computed(
  () =>
    !!props.tab &&
    props.tab.language === 'markdown' &&
    !props.tab.filePath &&
    props.tab.content === '' &&
    showEditor.value
);

interface LaunchpadFileItem {
  path: string;
  name: string;
  starred: boolean;
}

const launchpadRecents = computed<LaunchpadFileItem[]>(() => {
  const starred = Array.isArray(workspace.starredFiles) ? workspace.starredFiles : [];
  const recent = Array.isArray(workspace.recentFiles) ? workspace.recentFiles : [];
  const seen = new Set<string>();
  const out: LaunchpadFileItem[] = [];
  const push = (p: string, isStar: boolean) => {
    if (!p || out.length >= 4) return;
    const key = notePathKey(p);
    if (seen.has(key)) return;
    seen.add(key);
    const name = p.split(/[\\/]/).pop() || p;
    out.push({ path: p, name, starred: isStar });
  };
  for (const p of starred) push(p, true);
  for (const p of recent) push(p, false);
  return out;
});

function openDailyNoteFromLaunchpad() {
  window.dispatchEvent(new CustomEvent('solomd:menu-action', { detail: 'daily.openToday' }));
}

function applyLaunchpadTemplate(tplId: string) {
  const tab = props.tab;
  if (!tab) return;
  const tpl = getNoteTemplate(tplId);
  if (!tpl) return;
  const now = new Date();
  const langCode = settings.language?.startsWith('zh') ? 'zh' : 'en';
  const content = tpl.buildContent(langCode, now);
  tab.fileName = tpl.buildFileName(now);
  tabs.setContent(tab.id, content);
}

function openLaunchpadPath(path: string) {
  void files.openPath(path, { bypassNewWindow: true });
}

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
  const { snippet, paneId, replaceFrom, replaceTo } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
  const ed = editorRef.value as unknown as {
    insertMarkdown?: (s: string, replaceFrom?: number, replaceTo?: number) => void;
  } | null;
  ed?.insertMarkdown?.(snippet, replaceFrom, replaceTo);
}

function onInsertImagePathEvent(e: Event) {
  const { path, paneId } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
  const ed = editorRef.value as unknown as { insertImageFromPath?: (p: string) => void } | null;
  ed?.insertImageFromPath?.(path);
}

function onInsertImageUrlEvent(e: Event) {
  const { url, alt, paneId } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
  const ed = editorRef.value as unknown as { insertImageUrl?: (u: string, a?: string) => void } | null;
  ed?.insertImageUrl?.(url, alt || '');
}

function onUploadLocalImagesEvent(e: Event) {
  const { paneId } = (e as CustomEvent).detail || {};
  if (paneId && paneId !== props.paneId) return;
  if (!paneId && !isFocused.value) return;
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
    <div v-if="!tab" class="pane-empty" role="status">
      <div class="pane-empty__inner">
        <h2 class="pane-empty__title">{{ t('editor.emptyTabTitle') }}</h2>
        <p class="pane-empty__subtitle">{{ t('launchpad.greeting') }}</p>
        <div class="pane-empty__actions">
          <button
            type="button"
            class="pane-empty__btn pane-empty__btn--primary"
            @click="files.newFile()"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="8" y1="3" x2="8" y2="13" />
              <line x1="3" y1="8" x2="13" y2="8" />
            </svg>
            <span>{{ t('launchpad.newBlank') }}</span>
          </button>
          <button
            type="button"
            class="pane-empty__btn"
            @click="openDailyNoteFromLaunchpad"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="3" width="12" height="11" rx="1.8" />
              <line x1="5" y1="1.6" x2="5" y2="4" />
              <line x1="11" y1="1.6" x2="11" y2="4" />
              <line x1="2" y1="6.5" x2="14" y2="6.5" />
            </svg>
            <span>{{ t('launchpad.dailyNote') }}</span>
          </button>
          <button
            type="button"
            class="pane-empty__btn"
            @click="files.openFolder()"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8z" />
            </svg>
            <span>{{ t('launchpad.openFolder') }}</span>
          </button>
          <button
            type="button"
            class="pane-empty__btn"
            @click="files.openFile()"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 2h5.2L13 5.8V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" />
              <polyline points="9 2 9 6 13 6" />
            </svg>
            <span>{{ t('launchpad.openFile') }}</span>
          </button>
        </div>
      </div>
    </div>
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

      <!-- Minimalist Typora / Linear Watermark Launchpad for blank untitled Markdown tabs -->
      <Transition name="launchpad-fade">
        <div
          v-if="showLaunchpad"
          class="empty-launchpad"
          role="region"
          :aria-label="t('launchpad.greeting')"
        >
          <div class="empty-launchpad__inner">
            <div class="empty-launchpad__greeting">{{ t('launchpad.greeting') }}</div>

            <!-- 3 Compact Hairline Quick Actions -->
            <div class="empty-launchpad__actions">
              <button
                type="button"
                class="empty-launchpad__action"
                @click="openDailyNoteFromLaunchpad"
              >
                <svg class="empty-launchpad__action-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="2" y="3" width="12" height="11" rx="1.8" />
                  <line x1="5" y1="1.6" x2="5" y2="4" />
                  <line x1="11" y1="1.6" x2="11" y2="4" />
                  <line x1="2" y1="6.5" x2="14" y2="6.5" />
                </svg>
                <span>{{ t('launchpad.dailyNote') }}</span>
              </button>
              <button
                type="button"
                class="empty-launchpad__action"
                @click="files.openFolder()"
              >
                <svg class="empty-launchpad__action-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.5h5.3A1.2 1.2 0 0 1 14 5.7v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8z" />
                </svg>
                <span>{{ t('launchpad.openFolder') }}</span>
              </button>
              <button
                type="button"
                class="empty-launchpad__action"
                @click="files.openFile()"
              >
                <svg class="empty-launchpad__action-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 2h5.2L13 5.8V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" />
                  <polyline points="9 2 9 6 13 6" />
                </svg>
                <span>{{ t('launchpad.openFile') }}</span>
              </button>
            </div>

            <!-- 5 Minimalist Inline Template Links -->
            <div class="empty-launchpad__templates" :aria-label="t('launchpad.templatesTitle')">
              <template v-for="(tpl, idx) in NOTE_TEMPLATES" :key="tpl.id">
                <span v-if="idx > 0" class="empty-launchpad__dot" aria-hidden="true">·</span>
                <button
                  type="button"
                  class="empty-launchpad__tpl"
                  :title="t(tpl.descKey)"
                  @click="applyLaunchpadTemplate(tpl.id)"
                >
                  {{ t(tpl.labelKey) }}
                </button>
              </template>
            </div>

            <!-- Starred & Recent Quick Links (up to 4) -->
            <div v-if="launchpadRecents.length > 0" class="empty-launchpad__recents" :aria-label="t('launchpad.recentTitle')">
              <template v-for="(item, idx) in launchpadRecents" :key="item.path">
                <span v-if="idx > 0" class="empty-launchpad__dot" aria-hidden="true">·</span>
                <button
                  type="button"
                  class="empty-launchpad__recent"
                  :class="{ 'is-starred': item.starred }"
                  :title="item.path"
                  @click="openLaunchpadPath(item.path)"
                >
                  <svg
                    v-if="item.starred"
                    class="empty-launchpad__star"
                    width="11"
                    height="11"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M8 2.1l1.75 3.55 3.92.57-2.84 2.76.67 3.9L8 11.04l-3.5 1.84.67-3.9-2.84-2.76 3.92-.57L8 2.1z" />
                  </svg>
                  <span class="empty-launchpad__recent-name">{{ item.name }}</span>
                </button>
              </template>
            </div>

            <div class="empty-launchpad__hint">
              {{ t('launchpad.typingHint') }}
            </div>
          </div>
        </div>
      </Transition>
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
.pane--editor {
  position: relative;
}
.pane--editor + .pane--preview {
  border-left: 1px solid var(--border);
}

/* ---------- Empty State (No Open Tab) — Minimalist Watermark ---------- */
.pane-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 20px clamp(48px, 14vh, 120px);
  min-width: 0;
  min-height: 0;
  background: var(--bg);
}

.pane-empty__inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  width: min(480px, 100%);
}

.pane-empty__title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-muted);
  letter-spacing: 0.01em;
  line-height: 1.4;
}

.pane-empty__subtitle {
  margin: -4px 0 4px;
  font-size: 12px;
  color: var(--text-faint, var(--text-muted));
  opacity: 0.85;
  line-height: 1.45;
}

.pane-empty__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
}

.pane-empty__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--border) 72%, transparent);
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.pane-empty__btn:hover {
  background: var(--bg-hover);
  border-color: var(--border);
  color: var(--text);
}

.pane-empty__btn--primary {
  color: var(--text);
  border-color: color-mix(in srgb, var(--border) 95%, transparent);
}

.pane-empty__btn--primary:hover {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
  background: color-mix(in srgb, var(--accent) 6%, transparent);
}

/* ---------- Minimalist Typora / Linear Watermark Launchpad ---------- */
.empty-launchpad {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 64px 24px clamp(96px, 22vh, 180px);
  pointer-events: none;
  z-index: 6;
  box-sizing: border-box;
}

.empty-launchpad__inner {
  width: min(520px, 100%);
  max-width: 100%;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
  box-sizing: border-box;
}

.empty-launchpad__greeting {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-muted);
  letter-spacing: 0.015em;
  opacity: 0.78;
}

.empty-launchpad__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.empty-launchpad__action {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--border) 68%, transparent);
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.empty-launchpad__action:hover {
  background: var(--bg-hover);
  border-color: var(--border);
  color: var(--text);
}

.empty-launchpad__action-icon {
  flex-shrink: 0;
  opacity: 0.78;
}

.empty-launchpad__action:hover .empty-launchpad__action-icon {
  opacity: 1;
}

.empty-launchpad__templates {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 2px;
  line-height: 1.5;
}

.empty-launchpad__tpl {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 450;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  opacity: 0.82;
  transition: background-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
}

.empty-launchpad__tpl:hover {
  background: var(--bg-hover);
  color: var(--text);
  opacity: 1;
}

.empty-launchpad__dot {
  color: var(--text-faint, var(--text-muted));
  opacity: 0.42;
  font-size: 11px;
  padding: 0 2px;
  user-select: none;
}

.empty-launchpad__recents {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 2px;
  max-width: 100%;
}

.empty-launchpad__recent {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 6px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: var(--text-faint, var(--text-muted));
  font-size: 11.5px;
  font-weight: 450;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.empty-launchpad__recent:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.empty-launchpad__star {
  flex-shrink: 0;
  color: var(--text-muted);
  opacity: 0.78;
}

.empty-launchpad__recent:hover .empty-launchpad__star {
  color: var(--text);
  opacity: 1;
}

.empty-launchpad__recent-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 180px;
}

.empty-launchpad__hint {
  font-size: 11px;
  color: var(--text-faint, var(--text-muted));
  opacity: 0.62;
  margin-top: 2px;
}

/* Smooth dismiss transition on first keystroke */
.launchpad-fade-enter-active,
.launchpad-fade-leave-active {
  transition: opacity 0.16s ease, transform 0.18s ease;
}

.launchpad-fade-enter-from,
.launchpad-fade-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
</style>

<style>
:root.narrow-viewport .pane-empty {
  padding: 20px 16px calc(var(--mobile-dock-h, 58px) + env(safe-area-inset-bottom, 0px) + 32px);
}

:root.narrow-viewport .pane-empty__btn {
  height: 34px;
  font-size: 12.5px;
  padding: 0 10px;
}

:root.narrow-viewport .empty-launchpad {
  padding: 48px 16px calc(var(--mobile-dock-h, 58px) + var(--kb-bar-h, 46px) + env(safe-area-inset-bottom, 0px) + 28px);
}

:root.narrow-viewport .empty-launchpad__inner {
  gap: 11px;
}

:root.narrow-viewport .empty-launchpad__action {
  height: 32px;
  padding: 0 9px;
  font-size: 11.5px;
}

:root.narrow-viewport .empty-launchpad__recent-name {
  max-width: 132px;
}

@media (max-height: 460px) {
  :root.narrow-viewport .empty-launchpad,
  .empty-launchpad {
    align-items: center;
    padding: 16px 14px calc(var(--mobile-dock-h, 58px) + 16px);
  }
  :root.narrow-viewport .empty-launchpad__inner,
  .empty-launchpad__inner {
    gap: 8px;
  }
  :root.narrow-viewport .empty-launchpad__hint,
  .empty-launchpad__hint {
    display: none;
  }
}
</style>
