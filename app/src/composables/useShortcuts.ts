import { onMounted, onUnmounted } from 'vue';
import { useFiles } from './useFiles';
import { useExport } from './useExport';
import { useSettingsStore } from '../stores/settings';
import { useTabsStore } from '../stores/tabs';
import { useTilesStore } from '../stores/tiles';
import { useCommands } from './useCommands';
import { useInbox } from './useInbox';
import { usePomodoroStore, getLastPreset } from '../stores/pomodoro';
import { eventToCombo, resolveBindings } from '../lib/keybindings';
import { IS_APP_STORE_BUILD } from '../lib/app-build';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { toggleFullscreen } from '../lib/fullscreen';

interface Hooks {
  openPalette?: () => void;
  openSettings?: () => void;
  openHelp?: () => void;
  openGlobalSearch?: () => void;
  /** v2.3: open the RAG / semantic-search panel. */
  openRagSearch?: () => void;
  /** v2.5: open the VSCode-style ⌘P quick file switcher. */
  openQuickSwitcher?: () => void;
  /** v2.5 F6: open the CJK proofread panel (⌘⇧J — J for "句"/sentence). */
  openCjkProofread?: () => void;
}

function isEditableTextTarget(target: Element | null): boolean {
  if (!target) return false;
  // Includes inherited contenteditable on CM lines and nested table content.
  if ((target as HTMLElement).isContentEditable) return true;
  const field = target as HTMLInputElement | HTMLTextAreaElement;
  if (field.disabled || field.readOnly) return false;
  if (target.tagName === 'TEXTAREA') return true;
  return target.tagName === 'INPUT' && ![
    'button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color', 'image', 'hidden',
  ].includes((target as HTMLInputElement).type);
}

export function useShortcuts(hooks: Hooks = {}) {
  const files = useFiles();
  const exporter = useExport();
  const settings = useSettingsStore();
  const tabs = useTabsStore();
  const tiles = useTilesStore();
  const commands = useCommands();
  const inbox = useInbox();
  const pomodoro = usePomodoroStore();

  function runById(id: string) {
    const cmd = commands.find((c) => c.id === id);
    if (cmd) cmd.run();
  }

  function dispatchFormat(action: string, options?: any) {
    window.dispatchEvent(
      new CustomEvent('solomd:format-action', {
        detail: { action, options, paneId: tiles.focusedPaneId },
      }),
    );
  }



  /** #106 — cycle the focused pane to the previous/next tab in the bar.
   *  Routes through tiles.setActiveTab so the pane's activeTabId stays in
   *  lock-step with tabs.activeId (the same path a click takes). Wraps
   *  around the ends so the shortcut never dead-ends. */
  function activateTabByOffset(offset: 1 | -1) {
    const list = tabs.tabs;
    if (list.length < 2) return;
    const cur = list.findIndex((t) => t.id === tabs.activeId);
    const idx = cur < 0 ? 0 : (cur + offset + list.length) % list.length;
    tiles.setActiveTab(tiles.focusedPaneId, list[idx].id);
  }

  /**
   * #180 — what each bindable action does. The table in `lib/keybindings.ts`
   * owns which chord reaches which id; this owns what the id means, keeping
   * the conditional behaviours (search mode, inbox workflow, preview-only
   * find) exactly where they were before the shortcuts became rebindable.
   *
   * Returning `false` means "not handled" — the event keeps its default, so
   * ⌘F in a non-preview pane still reaches CodeMirror's own find.
   */
  const actions: Record<string, () => boolean | void> = {
    'file.new': () => void files.newFile(),
    'file.newText': () => void files.newTextFile(),
    'file.open': () => void files.openFile(),
    'file.import': () => void files.importDocuments(),
    'file.save': () => void files.saveActive(),
    'file.saveAs': () => void files.saveActiveAs(),
    'file.closeTab': () => {
      if (tabs.activeId) files.closeTabSafe(tabs.activeId);
    },
    'tab.reopenClosed': () => void tabs.reopenLastClosedTab(),
    'file.exportLast': () => void exporter.exportLast(),
    'file.openExternal': () => runById('file.openExternal'),
    'window.new': () => runById('window.new'),
    'file.exit': () => {
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        try {
          void getCurrentWindow().close();
          return;
        } catch {}
      }
      window.close();
    },

    'editor.caseCycle': () => runById('editor.caseCycle'),
    'format.markdown': () => runById('format.markdown'),
    'editor.tableEditor': () => runById('editor.tableEditor'),
    'editor.formulaEditor': () => runById('editor.formulaEditor'),
    'export.copyHtml': () => void exporter.copyAsHtml(),
    // Markdown is what most people actually want to paste elsewhere (issues,
    // chat, other editors), so it earns the second copy binding. Plain-text
    // and PNG stay palette-only — they're one-off exports.
    'export.copyMd': () => void exporter.copyAsMarkdown(),
    'export.pdfPrint': () => runById('export.pdfPrint'),

    // ---- Typora Formatting ----
    'format.bold': () => dispatchFormat('bold'),
    'format.italic': () => dispatchFormat('italic'),
    'format.underline': () => dispatchFormat('underline'),
    'format.strikethrough': () => dispatchFormat('strikethrough'),
    'format.inlineCode': () => dispatchFormat('inlineCode'),
    'format.code': () => dispatchFormat('inlineCode'),
    'format.link': () => dispatchFormat('link'),
    'format.image': () => runById('editor.insertImage'),
    'format.h1': () => dispatchFormat('h1'),
    'format.h2': () => dispatchFormat('h2'),
    'format.h3': () => dispatchFormat('h3'),
    'format.h4': () => dispatchFormat('h4'),
    'format.h5': () => dispatchFormat('h5'),
    'format.h6': () => dispatchFormat('h6'),
    'format.paragraph': () => dispatchFormat('paragraph'),
    'format.headingUp': () => dispatchFormat('headingUp'),
    'format.headingDown': () => dispatchFormat('headingDown'),
    'format.table': () => dispatchFormat('table'),
    'format.codeBlock': () => dispatchFormat('codeBlock'),
    'format.mathBlock': () => dispatchFormat('mathBlock'),
    'format.inlineMath': () => dispatchFormat('inlineMath'),
    'format.math': () => dispatchFormat('inlineMath'),
    'format.bulletList': () => dispatchFormat('ul'),
    'format.orderedList': () => dispatchFormat('ol'),
    'format.taskList': () => dispatchFormat('task'),
    'format.quote': () => dispatchFormat('quote'),
    'format.clear': () => dispatchFormat('clearFormat'),
    'format.highlight': () => dispatchFormat('highlight'),
    'editor.selectLine': () => dispatchFormat('selectLine'),
    'editor.deleteLine': () => dispatchFormat('deleteLine'),
    'editor.selectWord': () => dispatchFormat('selectWord'),
    'editor.deleteWord': () => dispatchFormat('deleteWord'),
    'editor.replace': () => {
      window.dispatchEvent(
        new CustomEvent('solomd:editor-find', {
          detail: { paneId: tiles.focusedPaneId, replace: true },
        }),
      );
    },

    // ---- View / Typora Modes ----
    'view.toggleSidebar': () => settings.toggleLeftSidebar(),
    'view.sidebarOutline': () => settings.setLeftSidebarTab('outline'),
    'view.sidebarFiles': () => settings.setLeftSidebarTab('files'),
    'view.sidebarSearch': () => {
      settings.setLeftSidebarTab('files');
      window.dispatchEvent(new CustomEvent('solomd:focus-file-search'));
    },
    'view.toggleSourceMode': () => settings.toggleLivePreview(),
    'view.toggleFocusMode': () => settings.toggleFocusMode(),
    'view.toggleTypewriter': () => settings.toggleTypewriterMode(),
    'view.toggleFullscreen': () => void toggleFullscreen(),
    'view.toggleAgentPanel': () => settings.toggleAgentPanel(),
    'editor.aiRewrite': () => settings.toggleAgentPanel(),

    'view.cycleView': () => settings.cycleViewMode(),
    // Pressing the same combo while already in reading mode restores the
    // previous mode.
    'view.toggleReading': () => settings.toggleReadingMode(),
    'view.toggleFileTree': () => settings.toggleFileTree(),
    // Mirrors the file-tree toggle on the right: hides / shows the Outline /
    // Backlinks / Tags / History / Agent strip wholesale.
    'view.toggleRightSidebar': () => settings.toggleRightSidebar(),
    'view.toggleOutline': () => runById('view.toggleOutline'),
    'view.toggleInspector': () => settings.toggleInspector(),
    'view.slideshow': () => runById('view.slideshow'),
    'fold.toggle': () => runById('fold.toggle'),
    'fold.all': () => runById('fold.all'),
    'fold.none': () => runById('fold.none'),

    'palette.open': () => hooks.openPalette?.(),
    'quickSwitcher.open': () => hooks.openQuickSwitcher?.(),
    // Prefers semantic search when the user has opted in; otherwise keeps the
    // keyword search so muscle memory carries over.
    'search.global': () => {
      if (settings.ragEnabled) hooks.openRagSearch?.();
      else hooks.openGlobalSearch?.();
    },
    // Only the preview pane needs our own find; anywhere else the event must
    // fall through to CodeMirror's.
    'editor.find': () => {
      if (settings.viewMode !== 'preview' || tabs.activeTab?.language !== 'markdown') return false;
      window.dispatchEvent(
        new CustomEvent('solomd:preview-search', { detail: { paneId: tiles.focusedPaneId } }),
      );
    },
    'tab.prev': () => activateTabByOffset(-1),
    'tab.next': () => activateTabByOffset(1),
    'tile.splitRight': () => tiles.splitPane(tiles.focusedPaneId, 'horizontal'),
    'tile.splitDown': () => tiles.splitPane(tiles.focusedPaneId, 'vertical'),
    'tile.focusNext': () => tiles.focusNextPane(),
    'tile.focusPrev': () => tiles.focusPrevPane(),
    'tile.closePane': () => tiles.closePane(tiles.focusedPaneId),

    'settings.open': () => hooks.openSettings?.(),
    'help.markdown': () => hooks.openHelp?.(),
    'proofread.cjk': () => hooks.openCjkProofread?.(),
    'daily.openToday': () => runById('daily.openToday'),
    // v4.6 F6: inside the inbox context with auto-advance on, this marks the
    // note organized and jumps to the next one; elsewhere it degrades to the
    // plain front-matter toggle, and it's off entirely when opted out.
    'inbox.toggle': () => {
      if (settings.inboxWorkflowEnabled) void inbox.organizeAndAdvance();
      else inbox.toggleActive();
    },
    // A no-op while a session runs, so the shortcut can't restart one and
    // lose the writing window in progress.
    'pomodoro.startLast': () => {
      if (pomodoro.active) return;
      const last = getLastPreset();
      const min = Number.isFinite(last) && last > 0 ? last : settings.pomodoroDefaultMinutes;
      pomodoro.start(min, { notify: true });
    },
  };

  function handler(e: KeyboardEvent) {
    // 1. Intercept F11 immediately in capture phase before any editor / input / modal or browser default accelerator
    if (e.key === 'F11' || e.code === 'F11') {
      e.preventDefault();
      e.stopPropagation();
      void toggleFullscreen();
      return;
    }

    if (e.defaultPrevented) return;
    const composing = e.isComposing || e.keyCode === 229;
    const bindings = resolveBindings(settings.keybindings);
    let combo = eventToCombo(e);
    let actionId = combo ? bindings.get(combo) : undefined;
    if (!actionId && composing && (e.ctrlKey || e.metaKey)) {
      // IMEs can report Ctrl+S as composing/Process/229. Only recover an
      // explicitly resolved Save command: saveActive already waits for the
      // editor's composition-finished event before taking its snapshot.
      const key = ['Process', 'Unidentified', 'Dead'].includes(e.key) && /^Key[A-Z]$/.test(e.code)
        ? e.code.slice(3) : e.key;
      const saveCombo = eventToCombo({ key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
        altKey: e.altKey, shiftKey: e.shiftKey, isComposing: false } as KeyboardEvent);
      if (saveCombo && bindings.get(saveCombo) === 'file.save') {
        combo = saveCombo;
        actionId = 'file.save';
      }
    }
    if (!actionId) return;
    // The new Zen/history conflict protection must not swallow save requests
    // or other commands that already own a safe composition-waiting path.
    if (actionId === 'pomodoro.startLast' && composing) return;

    // Intercept custom-bound fullscreen shortcut immediately
    if (actionId === 'view.toggleFullscreen') {
      e.preventDefault();
      e.stopPropagation();
      void toggleFullscreen();
      return;
    }

    const target = e.target instanceof Element ? e.target : null;
    // The shipped Zen chord is also editor redo. Yield in text controls even
    // when redo has no entries; starting a timer is never a redo fallback.
    // A nonempty explicit override (including this same chord) is user intent.
    const hasCustomBinding = Object.prototype.hasOwnProperty.call(settings.keybindings, actionId)
      && !!settings.keybindings[actionId];
    if (actionId === 'pomodoro.startLast' && combo === 'Mod+Shift+Z'
        && !hasCustomBinding && isEditableTextTarget(target)) return;

    const isInsideEditor = !!target?.closest(
      '.plain-host, .pane--editor, .cm-editor, .plain-block__textarea, .plain-editor'
    ) && !target?.closest('.cm-search, .plain-find');
    const isFormInput = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || (target as HTMLElement).isContentEditable);
    const isInsideModal = !!target?.closest(
      '.palette, .quick-switcher, .settings-modal, .modal, .ds-modal, .recipes__modal, .fx, .wiz, [role="dialog"], [aria-modal="true"]'
    );

    // Prevent shortcuts from leaking through while the user is actively typing inside open modals/dialogs
    // (SettingsPanel, CommandPalette, QuickSwitcher, etc.) or form inputs, e.g. Ctrl+W closing background tabs.
    // However, allow the shortcut that toggles/closes the modal itself (e.g. F1 to toggle help, Ctrl+, to toggle settings, Ctrl+Shift+P for palette).
    const isModalToggle =
      isInsideModal &&
      (actionId === 'palette.open' ||
        actionId === 'quickSwitcher.open' ||
        actionId === 'settings.open' ||
        actionId === 'help.markdown');

    if (isInsideModal && !isModalToggle && (isFormInput || actionId === 'file.closeTab')) {
      return;
    }
    if (isFormInput && !isInsideEditor && (actionId.startsWith('format.') || actionId.startsWith('editor.') || actionId === 'file.closeTab')) {
      return;
    }

    // C12 — `editor.aiRewrite` is bound both here and inside the editors
    // (the CM keymap via aiRewriteExtension, the plain textareas via
    // usePlainKeydown), and the editor-side handler rewrites the *current
    // selection* while this one would only toggle the agent panel. Running
    // the panel toggle here would preventDefault first, and CM6 ignores
    // keydowns the page already prevented — the editor binding became a dead
    // key. So inside a focused editor this yields: no preventDefault, the
    // event reaches the editor's own keydown handling. App Store builds
    // strip the AI surface (no editor-side handler at all), so there the
    // panel toggle stays the sole consumer.
    if (actionId === 'editor.aiRewrite' && !IS_APP_STORE_BUILD && isInsideEditor) {
      return;
    }

    const run = actions[actionId];
    if (!run) return;
    if (run() === false) return; // action declined — leave the event alone
    e.preventDefault();
    // An explicit Zen override owns its chord. Nested table/plain handlers
    // cannot undo an action that already ran in this window capture handler.
    if (actionId === 'pomodoro.startLast') e.stopPropagation();
  }

  onMounted(() => window.addEventListener('keydown', handler, true));
  onUnmounted(() => window.removeEventListener('keydown', handler, true));
}
