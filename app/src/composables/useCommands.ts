import { openPathExternal, quickCaptureOpen } from '../lib/commands';
import { useFiles } from './useFiles';
import { useSettingsStore } from '../stores/settings';
import { shortcutLabel } from '../lib/keybindings';
import { isMacOS, isMobile } from '../lib/platform';
import { useTabsStore } from '../stores/tabs';
import { useTilesStore } from '../stores/tiles';
import { useExport } from './useExport';
import { useToastsStore } from '../stores/toasts';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { openNewWindow } from '../lib/new-window';
import { pickFile } from '../lib/user-pick';
import { toggleFullscreen } from '../lib/fullscreen';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { cleanAIArtifacts, stripMarkdownToPlain } from '../lib/clean-ai';
import { openWelcomeTour } from '../lib/welcome-tour';
import { useDailyNotes } from './useDailyNotes';
import { usePandocExport } from './usePandocExport';
import { useBasesView } from './useBasesView';
import { useInboxView } from './useInboxView';
import { useInbox } from './useInbox';
import { useSavedViews } from './useSavedViews';
import { useAutoCommit } from './useAutoCommit';
import { useWorkspaceIndexStore } from '../stores/workspaceIndex';
import { useGitHistoryStore } from '../stores/gitHistory';
import { useWorkspaceStore } from '../stores/workspace';
import { useGithubSyncStore } from '../stores/githubSync';
import { useGithubSync } from './useGithubSync';
import { repositoryNoteUrl } from '../lib/repository-url';
import { IS_APP_STORE_BUILD } from '../lib/app-build';
import { hasGitBackend } from '../lib/platform';
import { useI18n } from '../i18n';

export interface Command {
  id: string;
  title: string;
  hint?: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}

export function useCommands(): Command[] {
  const { t } = useI18n();
  const files = useFiles();
  const settings = useSettingsStore();
  // #180 — the palette must show the chord that actually works today, not
  // the one that shipped: a rebound action would otherwise advertise a key
  // that now does something else.
  const mac = isMacOS();
  const kb = (actionId: string) => shortcutLabel(actionId, settings.keybindings, mac) || undefined;
  const tabs = useTabsStore();
  const tiles = useTilesStore();
  const exporter = useExport();
  const toasts = useToastsStore();
  const daily = useDailyNotes();
  const pandoc = usePandocExport();
  const bases = useBasesView();
  const inboxView = useInboxView();
  const inbox = useInbox();
  const savedViews = useSavedViews();
  const auto = useAutoCommit();
  const gh = useGitHistoryStore();
  const ws = useWorkspaceStore();
  const ghSync = useGithubSyncStore();
  const ghSyncOps = useGithubSync();

  /** Heading folding runs inside the editor component; the focused pane picks
   *  the event up (same routing as find). */
  function dispatchFold(action: 'toggle' | 'all' | 'none' | 'level', level?: number) {
    window.dispatchEvent(
      new CustomEvent('solomd:fold', {
        detail: { action, level, paneId: tiles.focusedPaneId },
      }),
    );
  }

  function activeShareUrl(): string | null {
    return activeGitUrl();
  }

  /**
   * Repository-backed Git URL for the active note (Tolaria-parity "Copy Note
   * Git URL"). Builds `<host>/<owner>/<repo>/blob/<branch>/<path>` from the
   * linked remote + default branch, normalising ssh/https remotes. GitHub +
   * GitLab (which uses `/-/blob/`) are handled; other hosts fall through to the
   * GitHub-style `/blob/` path. Returns null when not in a git-linked workspace
   * or no note is open.
   */
  function activeGitUrl(): string | null {
    const folder = ws.currentFolder;
    const tab = tabs.activeTab;
    if (!folder || !tab?.filePath || ghSync.folder !== folder || ghSync.status?.encrypted) return null;
    const branch = ghSync.status?.branch ?? (gh.folder === folder ? gh.status?.branch : null) ?? 'main';
    return repositoryNoteUrl(ghSync.status?.remote_url ?? '', branch, folder, tab.filePath);
  }

  /** Replace the active editor's content (used for the Chinese conversion commands). */
  async function transformActive(fn: (s: string) => string | Promise<string>, successMsg: string) {
    const tDoc = tabs.activeTab;
    if (!tDoc) {
      toasts.warning(t('toast.noActiveDoc'));
      return;
    }
    try {
      const next = await fn(tDoc.content);
      tabs.setContent(tDoc.id, next);
      toasts.success(successMsg);
    } catch (e) {
      console.error('transform failed', e);
      toasts.error(t('toast.conversionFailed'));
    }
  }

  function dispatchFormat(action: string, options?: any) {
    window.dispatchEvent(
      new CustomEvent('solomd:format-action', {
        detail: { action, options, paneId: tiles.focusedPaneId },
      }),
    );
  }

  function dispatchMenuAction(id: string) {
    window.dispatchEvent(new CustomEvent('solomd:menu-action', { detail: id }));
  }

  const all: Command[] = [
    // ---- Typora Formatting ----
    { id: 'format.bold', title: 'Format: Bold', shortcut: kb('format.bold'), run: () => dispatchFormat('bold') },
    { id: 'format.italic', title: 'Format: Italic', shortcut: kb('format.italic'), run: () => dispatchFormat('italic') },
    { id: 'format.underline', title: 'Format: Underline', shortcut: kb('format.underline'), run: () => dispatchFormat('underline') },
    { id: 'format.strikethrough', title: 'Format: Strikethrough', shortcut: kb('format.strikethrough'), run: () => dispatchFormat('strikethrough') },
    { id: 'format.highlight', title: 'Format: Highlight', hint: 'Wrap selection with ==highlight==', run: () => dispatchFormat('highlight') },
    { id: 'format.callout', title: 'Format: Callout Box', hint: 'Wrap selection or line in a > [!NOTE] callout', run: () => dispatchFormat('callout') },
    { id: 'format.cjkSpacing', title: 'Format: CJK Spacing', hint: 'Insert spaces between CJK characters and Latin/digits', run: () => dispatchFormat('cjkSpacing') },
    { id: 'format.inlineCode', title: 'Format: Inline Code', shortcut: kb('format.inlineCode'), run: () => dispatchFormat('inlineCode') },
    { id: 'format.link', title: 'Format: Insert Link', shortcut: kb('format.link'), run: () => dispatchFormat('link') },
    { id: 'format.image', title: 'Format: Insert Image', shortcut: kb('format.image'), run: () => dispatchFormat('image') },
    { id: 'format.h1', title: 'Paragraph: Heading 1', shortcut: kb('format.h1'), run: () => dispatchFormat('h1') },
    { id: 'format.h2', title: 'Paragraph: Heading 2', shortcut: kb('format.h2'), run: () => dispatchFormat('h2') },
    { id: 'format.h3', title: 'Paragraph: Heading 3', shortcut: kb('format.h3'), run: () => dispatchFormat('h3') },
    { id: 'format.h4', title: 'Paragraph: Heading 4', shortcut: kb('format.h4'), run: () => dispatchFormat('h4') },
    { id: 'format.h5', title: 'Paragraph: Heading 5', shortcut: kb('format.h5'), run: () => dispatchFormat('h5') },
    { id: 'format.h6', title: 'Paragraph: Heading 6', shortcut: kb('format.h6'), run: () => dispatchFormat('h6') },
    { id: 'format.paragraph', title: 'Paragraph: Normal Text', shortcut: kb('format.paragraph'), run: () => dispatchFormat('paragraph') },
    { id: 'format.table', title: 'Paragraph: Insert Table', shortcut: kb('format.table'), run: () => dispatchFormat('table') },
    { id: 'format.codeBlock', title: 'Paragraph: Insert Code Block', shortcut: kb('format.codeBlock'), run: () => dispatchFormat('codeBlock') },
    { id: 'format.mathBlock', title: 'Paragraph: Insert Math Block', shortcut: kb('format.mathBlock'), run: () => dispatchFormat('mathBlock') },

    // ---- View / Typora Navigation ----
    { id: 'view.toggleSidebar', title: 'View: Toggle Sidebar', shortcut: kb('view.toggleSidebar'), run: () => settings.toggleLeftSidebar() },
    { id: 'view.sidebarOutline', title: 'View: Sidebar Outline', shortcut: kb('view.sidebarOutline'), run: () => settings.setLeftSidebarTab('outline') },
    {
      id: 'view.sidebarSearch',
      title: 'View: Sidebar Search',
      shortcut: kb('view.sidebarSearch'),
      run: () => {
        settings.setLeftSidebarTab('files');
        window.dispatchEvent(new CustomEvent('solomd:focus-file-search'));
      },
    },
    { id: 'view.toggleSourceMode', title: 'View: Toggle Source Code Mode / Live Preview', shortcut: kb('view.toggleSourceMode'), run: () => settings.toggleLivePreview() },
    { id: 'view.toggleFullscreen', title: 'View: Toggle Fullscreen', shortcut: kb('view.toggleFullscreen'), run: () => void toggleFullscreen() },
    { id: 'file.new', title: 'New Markdown File', shortcut: kb('file.new'), run: () => files.newFile() },
    { id: 'file.newText', title: 'New Plain Text File', shortcut: kb('file.newText'), run: () => files.newTextFile() },
    { id: 'file.open', title: 'Open File…', shortcut: kb('file.open'), run: () => files.openFile() },
    { id: 'file.save', title: 'Save', shortcut: kb('file.save'), run: () => files.saveActive() },
    { id: 'file.saveAs', title: 'Save As…', shortcut: kb('file.saveAs'), run: () => files.saveActiveAs() },
    {
      id: 'file.openFolder',
      title: 'Open Folder…',
      hint: 'Browse files in the sidebar',
      run: () => files.openFolder(),
    },
    { id: 'file.closeTab', title: 'Close Tab', shortcut: kb('file.closeTab'), run: () => tabs.activeId && files.closeTabSafe(tabs.activeId) },

    // ---- Wave 3: Tab Pinning, Batch Tab Ops, Starred Notes & Templates ----
    {
      id: 'tabs.togglePin',
      title: 'File: Pin / Unpin Tab',
      hint: 'Keep the active tab pinned to the left and protect it from accidental close',
      run: () => dispatchMenuAction('tabs.togglePin'),
    },
    {
      id: 'tabs.closeOthers',
      title: 'File: Close Other Tabs',
      hint: 'Close all unpinned tabs except the active one',
      run: () => dispatchMenuAction('tabs.closeOthers'),
    },
    {
      id: 'tabs.closeSaved',
      title: 'File: Close Saved Tabs',
      hint: 'Close all unpinned tabs without unsaved changes',
      run: () => dispatchMenuAction('tabs.closeSaved'),
    },
    {
      id: 'tabs.reopenClosed',
      title: 'File: Reopen Closed Tab',
      hint: 'Restore the most recently closed tab',
      run: () => dispatchMenuAction('tabs.reopenClosed'),
    },
    {
      id: 'workspace.toggleStar',
      title: 'File: Star / Unstar Active Note',
      hint: 'Add or remove the active note from your Starred favorites',
      run: () => dispatchMenuAction('workspace.toggleStar'),
    },
    {
      id: 'note.fromTemplate:meeting',
      title: 'File: New from Template — Meeting Notes',
      hint: 'Attendees, agenda, decisions & action items',
      run: () => dispatchMenuAction('note.fromTemplate:meeting'),
    },
    {
      id: 'note.fromTemplate:spec',
      title: 'File: New from Template — Project Spec',
      hint: 'Goals, architecture, milestones & risks',
      run: () => dispatchMenuAction('note.fromTemplate:spec'),
    },
    {
      id: 'note.fromTemplate:reading',
      title: 'File: New from Template — Reading Notes',
      hint: 'Summary, key quotes & personal takeaways',
      run: () => dispatchMenuAction('note.fromTemplate:reading'),
    },
    {
      id: 'note.fromTemplate:weekly',
      title: 'File: New from Template — Weekly Review',
      hint: 'Highlights, progress, blockers & next week',
      run: () => dispatchMenuAction('note.fromTemplate:weekly'),
    },
    {
      id: 'note.fromTemplate:article',
      title: 'File: New from Template — Tech / Essay Draft',
      hint: 'Structured outline, body sections & references',
      run: () => dispatchMenuAction('note.fromTemplate:article'),
    },

    // v4.0.3 — Open active document in system default editor
    {
      id: 'file.openExternal',
      title: 'Open in External Editor',
      hint: 'Open file with system default editor',
      run: async () => {
        const tab = useTabsStore().activeTab;
        const path = tab?.filePath;
        if (!path) {
          toasts.warning(t('toast.openExternalNoFile'));
          return;
        }
        try {
          // S20 — opener:allow-open-path is gone; the Rust command
          // authorizes the path before the OS default editor opens it.
          await openPathExternal(path);
        } catch (e) {
          toasts.warning(t('toast.failedWithReason', { error: String(e) }));
        }
      },
    },

    { id: 'view.editor', title: 'View: Edit Only', run: () => settings.setViewMode('edit') },
    { id: 'view.split', title: 'View: Split', run: () => settings.setViewMode('split') },
    { id: 'view.preview', title: 'View: Preview Only', run: () => settings.setViewMode('preview') },
    { id: 'view.cycleView', title: 'View: Cycle Mode', shortcut: kb('view.cycleView'), run: () => settings.cycleViewMode() },
    { id: 'view.toggleOutline', title: 'View: Toggle Outline', shortcut: kb('view.toggleOutline'), run: () => { const tabs = useTabsStore(); if (tabs.activeId) tabs.toggleOutline(tabs.activeId); } },
    { id: 'view.toggleFileTree', title: 'View: Toggle File Tree', shortcut: kb('view.toggleFileTree'), run: () => settings.toggleFileTree() },
    { id: 'view.toggleRightSidebar', title: 'View: Toggle Right Sidebar', hint: 'Hide / show the Outline / Backlinks / Tags / History / Agent strip without losing per-pane preferences', shortcut: kb('view.toggleRightSidebar'), run: () => settings.toggleRightSidebar() },
    { id: 'view.toggleAgentPanel', title: 'View: Toggle Agent Panel', shortcut: kb('view.toggleAgentPanel'), hint: 'Right-side chat-with-vault panel — streamed multi-turn AI with tool-call cards, persisted run history, and trace replay', run: () => settings.toggleAgentPanel() },
    { id: 'view.toggleBacklinks', title: 'View: Toggle Backlinks Pane', run: () => settings.toggleBacklinks() },
    { id: 'view.relationships', title: 'View: Toggle Relationships Pane', hint: 'Typed relationships — forward edges authored in YAML front matter plus computed inverses (Referenced by)', run: () => settings.toggleRelationships() },
    { id: 'view.toggleTagsPanel', title: 'View: Toggle Tags Pane', run: () => settings.toggleTagsPanel() },
    {
      id: 'view.toggleTasksPanel',
      title: 'View: Toggle Tasks Pane',
      hint: 'Every unfinished `- [ ]` in this workspace, grouped by file',
      run: () => settings.toggleTasksPanel(),
    },
    { id: 'view.toggleNeighborhood', title: 'View: Toggle Neighborhood Pane', hint: 'Per-note relationship explorer — frontmatter wikilink groups, inverse relationships, and backlinks; click to open, ⌘/Ctrl-click to pivot', run: () => settings.toggleNeighborhood() },
    { id: 'view.toggleTypesPanel', title: 'View: Toggle Types Pane', hint: 'Type-driven sidebar — notes with `type:<Name>` grouped into collapsible first-class sections (types-as-lenses)', run: () => settings.toggleTypesPanel() },
    { id: 'type.create', title: 'Types: New Type…', hint: 'Create a type-definition note (`type: Type`) so its members get a first-class sidebar section', run: () => { if (!settings.showTypesPanel) settings.toggleTypesPanel(); window.dispatchEvent(new CustomEvent('solomd:create-type')); } },
    { id: 'view.toggleHistoryPanel', title: 'View: Toggle History Pane', hint: 'Show / hide the per-note version history pane (does not disable Auto-Git)', run: () => settings.toggleHistoryPanel() },
    { id: 'view.toggleInspector', title: 'View: Toggle Properties Inspector', shortcut: kb('view.toggleInspector'), hint: 'Edit the active note’s YAML frontmatter as typed properties (text / number / date / status / tags / relation)', run: () => settings.toggleInspector() },
    { id: 'view.resetSidebarPanes', title: 'View: Reset Sidebar Pane Heights', hint: 'Clear stored per-pane heights so the right sidebar returns to even-share flex layout', run: () => settings.clearRightSidebarPaneHeights() },
    { id: 'view.toggleWrap', title: 'View: Toggle Word Wrap', run: () => settings.toggleWordWrap() },
    { id: 'view.toggleLineNumbers', title: 'View: Toggle Line Numbers', run: () => settings.toggleLineNumbers() },
    { id: 'view.toggleTheme', title: 'View: Toggle Theme', run: () => settings.toggleTheme() },
    { id: 'view.toggleLivePreview', title: 'View: Toggle Live Preview / Raw Source (Markdown)', shortcut: kb('view.toggleSourceMode'), run: () => settings.toggleLivePreview() },
    { id: 'view.toggleSpellCheck', title: 'View: Toggle Spell Check', run: () => settings.toggleSpellCheck() },
    { id: 'view.toggleFocusMode', title: 'View: Toggle Focus Mode', shortcut: kb('view.toggleFocusMode'), run: () => settings.toggleFocusMode() },
    { id: 'view.toggleTypewriter', title: 'View: Toggle Typewriter Mode', shortcut: kb('view.toggleTypewriter'), run: () => settings.toggleTypewriterMode() },

    // ---- Tile layout ----
    { id: 'tile.splitRight', title: 'Split Editor Right', shortcut: kb('tile.splitRight'), run: () => tiles.splitPane(tiles.focusedPaneId, 'horizontal') },
    { id: 'tile.splitDown', title: 'Split Editor Down', shortcut: kb('tile.splitDown'), run: () => tiles.splitPane(tiles.focusedPaneId, 'vertical') },
    { id: 'tile.closePane', title: 'Close Pane', shortcut: kb('tile.closePane'), run: () => tiles.closePane(tiles.focusedPaneId) },
    { id: 'tile.focusNext', title: 'Focus Next Pane', shortcut: kb('tile.focusNext'), run: () => tiles.focusNextPane() },
    { id: 'tile.focusPrev', title: 'Focus Previous Pane', shortcut: kb('tile.focusPrev'), run: () => tiles.focusPrevPane() },

    {
      id: 'search.global',
      title: 'Search in Folder…',
      shortcut: kb('search.global'),
      hint: 'Search across all .md / .txt files in the open folder',
      run: () => window.dispatchEvent(new CustomEvent('solomd:open-global-search')),
    },

    {
      id: 'theme.customCss',
      title: 'Theme: Set Custom CSS File…',
      hint: 'Pick a .css file to override Catstep MD styles',
      run: async () => {
        const path = await pickFile({
          filters: [{ name: 'CSS', extensions: ['css'] }],
        });
        if (path) {
          settings.setCustomCssPath(path);
          toasts.success(t('toast.cssThemeLoaded'));
        }
      },
    },
    {
      id: 'theme.clearCustomCss',
      title: 'Theme: Clear Custom CSS',
      run: () => {
        settings.setCustomCssPath('');
        toasts.info(t('toast.cssThemeCleared'));
      },
    },

    {
      id: 'cn.s2t',
      title: 'Chinese: Simplified → Traditional',
      hint: 'Convert document content',
      run: async () => {
        const tid = toasts.info(t('toast.toTraditional'), 0);
        try {
          const { simplifiedToTraditional } = await import('../lib/chinese');
          await transformActive(simplifiedToTraditional, t('toast.convertedTraditional'));
        } finally {
          toasts.dismiss(tid);
        }
      },
    },
    {
      id: 'cn.t2s',
      title: 'Chinese: Traditional → Simplified',
      run: async () => {
        const tid = toasts.info(t('toast.toSimplified'), 0);
        try {
          const { traditionalToSimplified } = await import('../lib/chinese');
          await transformActive(traditionalToSimplified, t('toast.convertedSimplified'));
        } finally {
          toasts.dismiss(tid);
        }
      },
    },
    {
      id: 'cn.copyPinyin',
      title: 'Chinese: Copy Active Document as Pinyin',
      run: async () => {
        const tDoc = tabs.activeTab;
        if (!tDoc) {
          toasts.warning(t('toast.noActiveDoc'));
          return;
        }
        const tid = toasts.info(t('toast.toPinyin'), 0);
        try {
          const { pinyin } = await import('../lib/chinese');
          const py = await pinyin(tDoc.content);
          await writeText(py);
          toasts.success(t('toast.pinyinCopied'));
        } catch (e) {
          console.error('copy pinyin failed', e);
          toasts.error(t('toast.pinyinFailed'));
        } finally {
          toasts.dismiss(tid);
        }
      },
    },

    // v2.5 F6: CJK proofread — flag common Chinese typos in the
    // active doc. The actual panel is owned by App.vue; we dispatch
    // a custom event because useCommands has no DOM/component
    // handles (same pattern as `help.markdown` and `search.global`).
    {
      id: 'proofread.cjk',
      title: 'CJK Proofread — flag Chinese typos',
      shortcut: kb('proofread.cjk'),
      hint: 'Half-/full-width punct, 的/地/得 misuse, repeats, spacing',
      run: () => window.dispatchEvent(new CustomEvent('solomd:open-cjk-proofread')),
    },

    {
      id: 'editor.find',
      title: 'Find / Replace in note…',
      shortcut: kb('editor.find'),
      hint: 'Open the find & replace bar in the current editor',
      run: () =>
        window.dispatchEvent(
          new CustomEvent('solomd:editor-find', { detail: { paneId: tiles.focusedPaneId } }),
        ),
    },

    {
      id: 'file.import',
      title: 'Import Documents…',
      shortcut: kb('file.import'),
      hint: 'Convert Word / PDF / HTML / spreadsheets / slides / EPUB into Markdown notes in this workspace',
      run: () => void files.importDocuments(),
    },

    {
      id: 'capture.quick',
      title: 'Quick Capture…',
      hint: 'Open the small capture box and file a note straight into the Inbox',
      run: async () => {
        try {
          await quickCaptureOpen();
        } catch (e) {
          toasts.error(t('toast.quickCaptureFailed', { error: String(e) }));
        }
      },
    },

    {
      id: 'editor.formulaEditor',
      title: 'Edit Formula…',
      shortcut: kb('editor.formulaEditor'),
      hint: 'Edit the LaTeX under the cursor with a live preview and a symbol palette, or insert a new formula',
      run: () =>
        window.dispatchEvent(
          new CustomEvent('solomd:edit-formula', { detail: { paneId: tiles.focusedPaneId } }),
        ),
    },

    {
      id: 'editor.tableEditor',
      title: 'Edit Table…',
      shortcut: kb('editor.tableEditor'),
      hint: 'Edit the table under the cursor as a grid — add / move / delete rows and columns, set alignment',
      run: () =>
        window.dispatchEvent(
          new CustomEvent('solomd:edit-table', { detail: { paneId: tiles.focusedPaneId } }),
        ),
    },

    {
      id: 'fold.toggle',
      title: 'Fold: Toggle Section at Cursor',
      shortcut: kb('fold.toggle'),
      hint: 'Collapse (or expand) the heading section the cursor is in',
      run: () => dispatchFold('toggle'),
    },
    {
      id: 'fold.all',
      title: 'Fold: Collapse All Sections',
      shortcut: kb('fold.all'),
      hint: 'Collapse every heading section in this note',
      run: () => dispatchFold('all'),
    },
    {
      id: 'fold.none',
      title: 'Fold: Expand All',
      shortcut: kb('fold.none'),
      hint: 'Expand everything that is folded, including code blocks and tables',
      run: () => dispatchFold('none'),
    },
    ...[1, 2, 3, 4, 5, 6].map((level) => ({
      id: `fold.level${level}`,
      title: `Fold: Show Down to Level ${level}`,
      hint:
        level === 1
          ? 'Collapse the whole outline — only H1 headings stay visible'
          : `Keep headings H1–H${level} visible and fold everything under them`,
      run: () => dispatchFold('level', level),
    })),

    {
      id: 'editor.insertImage',
      title: 'Insert image…',
      hint: 'Pick an image — it is copied into the note’s attachments folder and a Markdown image link is inserted',
      run: async () => {
        if (!tabs.activeTab) {
          toasts.warning(t('toast.noActiveDoc'));
          return;
        }
        const sel = await pickFile({
          filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tiff'] }],
        });
        if (!sel) return;
        window.dispatchEvent(
          new CustomEvent('solomd:insert-image-path', {
            detail: { path: sel, paneId: tiles.focusedPaneId },
          }),
        );
      },
    },

    // Gitee IK8QG3. Acts on the selection, or the word under the caret when
    // there is nothing selected. Shift+F3 cycles lower → UPPER → Title, which
    // is the Word convention most writers already have in their fingers.
    {
      id: 'editor.caseCycle',
      title: 'Cycle Case (lower / UPPER / Title)',
      hint: 'Selection, or the word under the cursor',
      shortcut: kb('editor.caseCycle'),
      run: () => window.dispatchEvent(new CustomEvent('solomd:transform-case', { detail: { mode: 'cycle' } })),
    },
    {
      id: 'editor.caseUpper',
      title: 'UPPERCASE',
      hint: 'Selection, or the word under the cursor',
      run: () => window.dispatchEvent(new CustomEvent('solomd:transform-case', { detail: { mode: 'upper' } })),
    },
    {
      id: 'editor.caseLower',
      title: 'lowercase',
      hint: 'Selection, or the word under the cursor',
      run: () => window.dispatchEvent(new CustomEvent('solomd:transform-case', { detail: { mode: 'lower' } })),
    },
    {
      id: 'editor.caseTitle',
      title: 'Title Case',
      hint: 'Selection, or the word under the cursor',
      run: () => window.dispatchEvent(new CustomEvent('solomd:transform-case', { detail: { mode: 'title' } })),
    },

    {
      id: 'editor.insertImageUrl',
      title: 'Image from URL…',
      hint: 'Insert a Markdown image link for an external image URL (image host / 图床)',
      run: () => window.dispatchEvent(new CustomEvent('solomd:open-image-url-dialog')),
    },

    {
      id: 'image.uploadLocalImages',
      title: 'Upload local images to image host…',
      hint: 'Upload every local image in this note to the configured image host and rewrite the links',
      run: () => {
        if (!tabs.activeTab) {
          toasts.warning(t('toast.noActiveDoc'));
          return;
        }
        window.dispatchEvent(
          new CustomEvent('solomd:upload-local-images', {
            detail: { paneId: tiles.focusedPaneId },
          }),
        );
      },
    },

    {
      id: 'format.markdown',
      title: 'Format Markdown (Prettier)',
      shortcut: kb('format.markdown'),
      hint: 'Reformat the active document — normalize lists, tables, spacing',
      run: async () => {
        const tab = tabs.activeTab;
        if (!tab) {
          toasts.warning(t('toast.noActiveDoc'));
          return;
        }
        if (tab.language !== 'markdown') {
          toasts.warning(t('toast.formatMarkdownOnly'));
          return;
        }
        const tid = toasts.info(t('toast.formatting'), 0);
        try {
          const { formatMarkdown } = await import('../lib/markdown-format');
          const next = await formatMarkdown(tab.content);
          if (next === tab.content) {
            toasts.info(t('toast.alreadyFormatted'));
            return;
          }
          tabs.setContent(tab.id, next);
          toasts.success(t('toast.formatted'));
        } catch (e) {
          console.error('format failed', e);
          toasts.warning(t('toast.formatFailed'));
        } finally {
          toasts.dismiss(tid);
        }
      },
    },

    // ---- AI text cleanup ----
    {
      id: 'clean.aiArtifacts',
      title: 'Clean AI Artifacts (smart quotes, em-dashes, invisible chars)',
      hint: 'Strip junk Unicode that LLM chat interfaces leak into copied text',
      run: () => transformActive(cleanAIArtifacts, t('toast.aiCleaned')),
    },
    {
      id: 'clean.stripMarkdown',
      title: 'Strip All Markdown to Plain Text',
      hint: 'Remove headings, bold, lists, code fences — leave only prose',
      run: () => transformActive(stripMarkdownToPlain, t('toast.strippedToPlainText')),
    },

    { id: 'export.html', title: 'Export to HTML…', run: () => exporter.exportHtml() },
    { id: 'export.htmlPlain', title: 'Export to HTML (Without Styles)…', run: () => exporter.exportHtmlPlain() },
    { id: 'export.markdown', title: 'Export to Markdown (.md)…', run: () => exporter.exportMarkdown() },
    { id: 'export.docx', title: 'Export to Word (DOCX)…', run: () => exporter.exportDocx() },
    // Gitee IK8QJQ — the raster/text distinction decides whether the output
    // is searchable, so it belongs in the palette too, not just the toolbar.
    { id: 'export.pdfPrint', title: 'Export to PDF (text)…', hint: 'real selectable text, via system print', shortcut: kb('export.pdfPrint'), run: () => exporter.exportPdfPrint() },
    { id: 'export.pdf', title: 'Export to PDF (image)…', hint: 'rasterised, text not selectable', run: () => exporter.exportPdf() },
    { id: 'export.image', title: 'Export to Image (PNG)…', run: () => exporter.exportImage() },
    { id: 'export.last', title: 'Export with Previous Settings', shortcut: kb('file.exportLast'), run: () => exporter.exportLast() },
    { id: 'export.overwriteLast', title: 'Export and Overwrite Previous File', run: () => exporter.exportOverwriteLast() },
    { id: 'export.epub', title: 'Export to EPUB…', hint: 'via Pandoc', run: () => pandoc.exportTo('epub') },
    { id: 'export.odt', title: 'Export to ODT…', hint: 'via Pandoc', run: () => pandoc.exportTo('odt') },
    { id: 'export.latex', title: 'Export to LaTeX…', hint: 'via Pandoc', run: () => pandoc.exportTo('latex') },
    { id: 'export.rtf', title: 'Export to RTF…', hint: 'via Pandoc', run: () => pandoc.exportTo('rtf') },
    { id: 'export.pandocCustom', title: 'Export via Pandoc Template…', run: () => pandoc.exportTo('custom') },
    { id: 'export.copyHtml', title: 'Copy as HTML', shortcut: kb('export.copyHtml'), run: () => exporter.copyAsHtml() },
    { id: 'export.copyPlain', title: 'Copy as Plain Text', run: () => exporter.copyAsPlainText() },
    { id: 'export.copyMd', title: 'Copy as Markdown', shortcut: kb('export.copyMd'), run: () => exporter.copyAsMarkdown() },
    { id: 'export.copyImage', title: 'Copy as Image (PNG)', run: () => exporter.copyAsImage() },

    {
      id: 'daily.openToday',
      title: "Open Today's Daily Note",
      shortcut: kb('daily.openToday'),
      hint: 'Create / open today\'s note in the workspace daily folder',
      run: () => daily.openTodayNote(),
    },
    {
      id: 'daily.openYesterday',
      title: "Open Yesterday's Daily Note",
      run: () => daily.openYesterday(),
    },
    {
      id: 'daily.openTomorrow',
      title: "Open Tomorrow's Daily Note",
      run: () => daily.openTomorrow(),
    },
    {
      id: 'tags.refresh',
      title: 'Refresh Tag Index',
      run: () => useWorkspaceIndexStore().rescan(),
    },
    {
      id: 'bases.open',
      title: 'Workspace: Properties Table (Bases)',
      hint: 'Browse all notes as a sortable / filterable table',
      run: () => bases.openBases(),
    },
    {
      id: 'views.toggle',
      title: 'View: Toggle Saved Views Panel',
      hint: 'Show / hide the Saved Views section in the left sidebar',
      run: () => settings.toggleViewsPanel(),
    },
    {
      id: 'views.create',
      title: 'View: Create Saved View…',
      hint: 'Define a persistent filtered note list (saved to .solomd/views/)',
      run: () => savedViews.newView(),
    },
    {
      id: 'history.initWorkspace',
      title: 'History: Initialize Git History',
      hint: 'Run `git init` + initial commit of all .md/.txt files in this workspace',
      run: async () => {
        if (!ws.currentFolder) {
          toasts.warning(t('toast.openFolderFirst'));
          return;
        }
        try {
          await gh.init(ws.currentFolder);
          toasts.success(t('toast.gitHistoryInitialized'));
        } catch (e) {
          toasts.warning(t('toast.gitInitFailed', { error: String(e) }));
        }
      },
    },
    {
      id: 'history.commitNow',
      title: 'History: Save Snapshot Now',
      hint: 'Force an auto-commit immediately (skips the debounce window)',
      run: () => auto.commitNow(),
    },
    {
      id: 'history.toggleAutoGit',
      title: 'History: Toggle Auto-Commit on Save',
      run: () => settings.toggleAutoGit(),
    },

    // v2.6 — GitHub sync command-palette entries.
    {
      id: 'sync.pushNow',
      title: 'GitHub Sync: Push Now',
      hint: 'Push commits to the linked GitHub repo, even if auto-push is off',
      run: () => ghSyncOps.pushNow(),
    },
    {
      id: 'sync.pullNow',
      title: 'GitHub Sync: Pull Now',
      hint: 'Fetch + merge / fast-forward from the linked GitHub repo',
      run: () => ghSyncOps.pullNow(),
    },
    {
      id: 'sync.copyShareLink',
      title: 'GitHub Sync: Copy Share Link for This Note',
      hint: 'Copy GitHub URL for this note in the linked remote repository',
      run: async () => {
        const url = activeShareUrl();
        if (!url) {
          toasts.warning(
            t(ghSync.status?.encrypted ? 'toast.ghEncryptedLink' : 'toast.gitNoWorkspace'),
          );
          return;
        }
        await writeText(url);
        toasts.success(t('toast.ghLinkCopied'));
      },
    },
    {
      id: 'note.copyGitUrl',
      title: 'Copy Note Git URL',
      hint: 'Copy the repository-backed URL (host/owner/repo/blob/main/path) for the active note',
      run: async () => {
        const url = activeGitUrl();
        if (!url) {
          toasts.warning(t(ghSync.status?.encrypted ? 'toast.ghEncryptedLink' : 'toast.gitNoWorkspace'));
          return;
        }
        await writeText(url);
        toasts.success(t('toast.gitUrlCopied'));
      },
    },

    {
      id: 'help.welcomeTour',
      title: 'Open Welcome Tour',
      hint: 'Open 4 in-memory tutorial tabs (Welcome, Syntax, Slideshow, Shortcuts)',
      run: () => {
        openWelcomeTour();
        toasts.success(t('toast.tourOpened'));
      },
    },
    {
      id: 'help.markdown',
      title: 'Markdown Cheatsheet',
      shortcut: kb('help.markdown'),
      hint: 'Quick reference for Markdown syntax',
      run: () => {
        // Triggered via App-level event since useCommands has no DOM access.
        window.dispatchEvent(new CustomEvent('solomd:open-help'));
      },
    },
    {
      id: 'view.slideshow',
      title: 'Present Slideshow',
      shortcut: kb('view.slideshow'),
      hint: 'Render the active document as a fullscreen slideshow (split on `---`)',
      run: async () => {
        const tab = tabs.activeTab;
        if (!tab) {
          toasts.warning(t('toast.noActiveDoc'));
          return;
        }
        try {
          localStorage.setItem('solomd:slideshow:content', tab.content || '');
          localStorage.setItem(
            'solomd:slideshow:title',
            tab.fileName || 'Untitled',
          );
          localStorage.setItem('solomd:slideshow:filePath', tab.filePath || '');
        } catch {}

        const openFallback = () => {
          try {
            window.open('/?slideshow=1', '_blank', 'width=1200,height=800,menubar=no,toolbar=no,location=no');
          } catch (e) {
            console.error('failed to open slideshow window fallback', e);
            toasts.warning(t('toast.slideshowFailed'));
          }
        };

        if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
          const label = `catstep-slideshow-${Date.now()}`;
          try {
            const win = new WebviewWindow(label, {
              url: '/?slideshow=1',
              title: 'Catstep MD — Slideshow',
              width: 1200,
              height: 800,
              decorations: true,
              resizable: true,
            });
            win.once('tauri://error', (e) => {
              console.warn('slideshow tauri window error, falling back to window.open', e);
              openFallback();
            });
          } catch (e) {
            console.warn('slideshow WebviewWindow creation failed, falling back to window.open', e);
            openFallback();
          }
        } else {
          openFallback();
        }
      },
    },
    {
      id: 'window.new',
      title: 'New Window',
      shortcut: kb('window.new'),
      run: async () => {
        try {
          await openNewWindow();
        } catch (e) {
          console.error('failed to create window', e);
          try {
            window.open('/', '_blank');
          } catch {
            toasts.warning(t('toast.newWindowFailed'));
          }
        }
      },
    },

    // v4.6 F6 — Inbox workflow command-palette entries.
    {
      id: 'inbox.open',
      title: 'Open Inbox',
      hint: 'Review notes flagged `inbox: true` — Week / Month / All, ⌘E to organize & advance',
      run: () => {
        if (!settings.inboxWorkflowEnabled) {
          toasts.info(t('toast.inboxDisabled'));
          return;
        }
        inboxView.openInbox();
      },
    },
    {
      id: 'inbox.organizeAndAdvance',
      title: 'Inbox: Mark Organized & Advance',
      shortcut: kb('inbox.organizeAndAdvance'),
      hint: 'Set `inbox: false` on the active note and jump to the next inbox note',
      run: () => {
        if (!settings.inboxWorkflowEnabled) {
          inbox.toggleActive();
          return;
        }
        void inbox.organizeAndAdvance();
      },
    },
  ];

  // App Store builds strip AI / Agent commands (Apple 3.1.1).
  const built = IS_APP_STORE_BUILD
    ? all.filter((c) => c.id !== 'view.toggleAgentPanel')
    : all;

  // #230 — Android has no libgit2, so every `history.*` / `sync.*` entry would
  // resolve to a `Command … not found`. Keep them out of the palette entirely
  // rather than letting the user find a command that can only fail.
  // Quick capture is a desktop window opened by an OS-level hotkey; neither
  // half exists on a phone, so the command would only ever fail there.
  const desktopOnly = isMobile() ? built.filter((c) => c.id !== 'capture.quick') : built;
  if (!hasGitBackend()) {
    return desktopOnly.filter(
      (c) => !c.id.startsWith('history.') && !c.id.startsWith('sync.'),
    );
  }
  return desktopOnly;
}
