import { defineStore } from 'pinia';
import type { Theme, ViewMode } from '../types';
import { isIOS, isMobile } from '../lib/platform';
import {
  LEGACY_SETTINGS_LS_KEY,
  readPersistedSettings,
  SETTINGS_LS_KEY,
} from '../lib/settings-storage';
import { isDarkTheme } from '../lib/themes';
import {
  providerById,
  providerModelIds,
  resolveProvider,
  type ProviderId,
} from '../lib/ai-providers';
import type { PromptLang, PromptOverrides } from '../lib/prompt-templates';

/** One user-registered third-party MCP server (stdio transport). Mirrors
 *  the Rust `mcp_client::McpServerConfig` — the object travels with each
 *  ai_chat request. `args` entries are separate argv items, not one
 *  space-joined string. */
export interface AgentMcpServer {
  /** Stable slug used in tool namespacing (mcp_<id>_<tool>). */
  id: string;
  command: string;
  args: string[];
  enabled: boolean;
  /** Per-call timeout in seconds; omit for the backend default (30s). */
  timeout_secs?: number;
  /** Streamable HTTP endpoint. When set the server is remote (HTTP
   *  transport) and command/args are ignored. */
  url?: string | null;
  /** Static headers sent with every HTTP request (bearer keys etc.). */
  headers?: Record<string, string>;
  /** Extra environment variables injected into the spawned stdio process
   *  (Rust side: `Command::envs`). HTTP servers ignore them. */
  env?: Record<string, string>;
}

export interface AIProviderProfile {
  id: string;
  provider: ProviderId;
  name: string;
  baseUrl?: string;
  models: string[];
  selectedModel: string;
  enabled?: boolean;
  createdAt?: number;
}

// Aliases keep the historical local names; the single source of truth for
// both keys (and the pre-hydration read) lives in lib/settings-storage.ts.
const LS_KEY = SETTINGS_LS_KEY;
const LEGACY_LS_KEY = LEGACY_SETTINGS_LS_KEY;

// CJK + generic fallback appended after the user's chosen face. This way
// Latin glyphs come from the user's pick while CJK still falls back to
// a real CJK font instead of whatever the generic `monospace` happens to be.
const CJK_FALLBACK =
  '"PingFang SC", "PingFang TC", "Hiragino Sans GB", "Microsoft YaHei", "Heiti SC", "Noto Sans CJK SC"';

export function buildEditorFontStack(face: string): string {
  const trimmed = face.trim();
  if (!trimmed) return `${CJK_FALLBACK}, sans-serif`;
  // If user pasted a full stack already (contains comma), use as-is but still
  // append CJK fallback for safety.
  if (trimmed.includes(',')) return `${trimmed}, ${CJK_FALLBACK}`;
  const needsQuote = /\s/.test(trimmed) && !/^["']/.test(trimmed);
  const quoted = needsQuote ? `"${trimmed}"` : trimmed;
  return `${quoted}, ${CJK_FALLBACK}, "JetBrains Mono", Menlo, Consolas, monospace`;
}

interface Settings {
  theme: Theme;
  viewMode: ViewMode;
  // #87(3) — if set, this view mode is forced on every launch, overriding
  // the persisted last-used `viewMode`. `null` (default) keeps the existing
  // behavior of resuming whatever mode the user left in.
  startupViewMode: ViewMode | null;
  fontSize: number;
  fontFamily: string;
  wordWrap: boolean;
  showLineNumbers: boolean;
  // #193 — non-blinking (solid) caret in the editor.
  solidCursor: boolean;
  // #190 — dedicated code font (code blocks / inline code / mono UI).
  codeFontFamily: string;
  // Typora-grade typography controls: line-height (1.4~2.4), paragraph spacing (em), and heading serif
  lineHeight: number;
  paragraphSpacing: number;
  headingFontSerif: boolean;
  showOutline: boolean;
  outlineSide: 'left' | 'right';
  // outline heading marker style. 'none' = clean Typora style (default);
  // 'number' = clean sequential 1/2/3…; 'jump' = a/b/c… keyboard-jump labels.
  outlineMarker: 'jump' | 'number' | 'none';
  outlineMarkerCleanMigrated: boolean;
  typewriterDefaultMigrated: boolean;
  showFileTree: boolean;
  /** v4.3.x release marker: set on first launch after the default flipped
   *  from `false` → `true` (desktop). If absent on load, `load()` force-enables
   *  `showFileTree` once for desktop users so the flip actually reaches the
   *  existing install base; mobile is left alone (file tree on a phone would
   *  crowd the editor). After the migration the user is free to toggle it
   *  off via the toolbar / ⌘B / command palette and the choice persists. */
  fileTreeDefaultDesktopMigrated: boolean;
  /** #143 (4.8.10) — one-time sync of a stale `previewFontSize`. The #133 fix
   *  only synced preview size when the slider was MOVED again, so installs
   *  whose `fontSize` predates 4.8.0 kept the old preview default (15) forever
   *  — "font size doesn't apply to the preview". On first load after upgrade,
   *  a previewFontSize still at the old default is aligned to fontSize once;
   *  the ⌃⌘+/− preview-zoom axis can still diverge it afterwards. */
  v4810PreviewFontSynced: boolean;
  // #148 (mobile) — one-time: hide the right sidebar on phones so the editor
  // isn't squeezed into an unreadable sliver.
  v491MobileLayoutMigrated: boolean;
  /** v4.6 F5 — show the Saved Views panel (left sidebar, below the file tree).
   *  Lists persistent filtered note lists from `.solomd/views/*.yml`. Default
   *  off so the panel only appears once the user opts in / creates a view. */
  showViewsPanel: boolean;
  /** Master toggle that hides the right side sidebar (Outline / Backlinks /
   *  Tags / History / Agent Panel) without forgetting which individual panes
   *  the user had on. Default false (= sidebar visible whenever any pane is
   *  enabled, i.e. legacy behavior). Set true via the toolbar close button,
   *  the ⌥⌘B shortcut, or the command palette to hide it; toggling again
   *  restores all previously-enabled panes in their previous state. */
  rightSidebarHidden: boolean;
  livePreview: boolean;
  // Editor super features
  spellCheck: boolean;
  focusMode: boolean;
  typewriterMode: boolean;
  vimMode: boolean;
  uiFontSize: number;
  language: 'en' | 'zh' | 'ja' | 'ko' | 'de' | 'fr' | 'es' | 'pt' | 'it' | 'pl' | 'nl' | 'tr' | 'sv' | 'uk';
  autoCheckUpdate: boolean;
  autoDownloadUpdate: boolean;
  autoInstallUpdate: boolean;
  autoUpdateV109Migrated?: boolean;
  // Preview layout
  previewFitWidth: boolean;
  /** v4.10 issue #165 — preview/reading content column width in px (was a
   *  hardcoded 760px). Clamped 480–1600; `previewFitWidth` still overrides
   *  to full-bleed when on. */
  previewMaxWidth: number;
  /** v4.10 issue #163 — PlantUML fences render via a PlantUML server (the
   *  diagram SOURCE is sent to it, so this is opt-in and off by default to
   *  honor local-first; point `plantumlServer` at a self-hosted instance to
   *  keep everything on your network). */
  plantumlEnabled: boolean;
  plantumlServer: string;
  // #109 — constrain the editor pane to a centered readable column instead of
  // letting long lines stretch the full window width.
  limitEditorWidth: boolean;
  limitEditorWidthDefaultMigrated?: boolean;
  // Custom CSS theme override (path to a .css file on disk)
  customCssPath: string;
  // v5.0 — Catstep Visual & Theme Engine 2.0
  activeCustomThemeId: string;
  perNoteThemeEnabled: boolean;
  bgType: 'none' | 'texture' | 'image';
  bgImage: string;
  bgImageDark: string;
  bgFit: 'cover' | 'contain' | 'stamp' | 'tile';
  bgTexture: 'paper' | 'grid' | 'dots' | 'linen' | '';
  bgBlur: number;
  bgOpacity: number;
  bgFrostedCard: boolean;

  // Restore previously-open tabs + pane layout at startup (default: true).
  restoreSession: boolean;
  // Scope open tabs to the active workspace folder (default: true). Each
  // folder remembers its own tabs, so opening folder A never resurfaces
  // folder B's accumulated tabs, and multiple windows on different folders
  // don't clobber one shared tab blob. Unsaved + untitled tabs always follow
  // the user across workspaces so no in-progress work is lost.
  perWorkspaceTabs: boolean;
  // When a file watched by Catstep MD is modified by another program (other
  // editor, git checkout, sync client), reload the buffer automatically
  // if the tab has no unsaved changes. Default on. Dirty tabs always
  // show the reload/overwrite/cancel dialog regardless of this setting —
  // we never silently throw away the user's in-progress edits.
  autoReloadExternalChanges: boolean;
  // When the app window loses focus (user switches to another app/window),
  // silently save every dirty tab that's already backed by a file. Untitled
  // tabs are skipped — they'd otherwise pop a Save-As dialog on blur. Default
  // off so the explicit-⌘S mental model stays the default.
  autoSaveOnBlur: boolean;
  // Opening a file from the toolbar/menu spawns a new Tauri window instead
  // of a new tab in the current window. Default off.
  openFileInNewWindow: boolean;
  // After opening a file, point the file tree sidebar at its parent folder
  // (and reveal the sidebar if hidden). Default off.
  revealInFileTreeOnOpen: boolean;
  // Clicking a Markdown link to a local NON-document file (e.g.
  // `[x](./report.pdf)`) opens it with the OS default app (Typora/Obsidian
  // style) instead of converting it to Markdown via markitdown. Applies to
  // links only (file-tree double-click keeps converting). Default on — a
  // link click reads as "open this file". Turn off to convert instead.
  openLinkedFilesExternally: boolean;
  // First-launch welcome tour: opened automatically once. Don't reopen.
  welcomeShown: boolean;
  // Catstep MD v2 welcome tour auto-refresh migration marker
  catstepTourV2Migrated: boolean;
  // v4.0 first-run agent setup wizard. Shown once after the welcome tour to
  // route the user into BYOK or Ollama. Re-openable from Settings → AI.
  agentWizardSeen: boolean;
  // v2.0 F1: show the Backlinks panel (right of editor) for markdown docs.
  showBacklinks: boolean;
  // v4.6 F3: show the Relationships panel (typed forward + inverse edges).
  showRelationships: boolean;
  // v2.0 F2: CodeMirror Hunspell spell-check (separate from browser-native `spellCheck` above).
  spellcheckEnabled: boolean;
  // v2.0 F3: daily notes
  dailyNotesFolder: string;
  dailyNotesFormat: string;
  dailyNotesTemplate: string;
  showTagsPanel: boolean;
  // Workspace-wide task panel: every `- [ ]` in the vault, grouped by file.
  showTasksPanel: boolean;
  // v4.6 F4: Neighborhood — per-note relationship explorer pane (frontmatter
  // wikilink groups + inverse scan + body backlinks).
  showNeighborhood: boolean;
  // v4.6 F2: Types sidebar pane (types-as-lenses). Notes with `type:<Name>`
  // grouped into collapsible first-class sidebar sections.
  showTypesPanel: boolean;
  // v4.0 pillar 1: Inline Agent Panel — chat-with-vault sidebar.
  showAgentPanel: boolean;
  // Legacy v4.0 marker; upgrades no longer force the panel open.
  v4AgentPanelMigrated: boolean;
  // Apply the closed default once to old saved settings, then preserve
  // subsequent explicit panel choices.
  agentPanelDefaultClosedMigrated: boolean;
  v4AgentAllowWriteMigrated: boolean;
  // v4.0 pillar 1: when true, the agent can call write_note / append_to_note
  // from chat. Defaults to true so the agent can edit notes upon request.
  agentAllowWrite: boolean;
  // v4.0 pillar 1: max number of LLM ↔ tool round-trips per chat turn.
  // Cap protects against a runaway tool loop. C3.2 default is 8.
  agentToolLoopCap: number;
  // v1.x MCP client: when true, the agent may call tools served by the
  // registered third-party MCP servers below. Default off — running
  // user-configured server commands is arbitrary code execution by design
  // (same trust model as Claude Desktop's MCP config), so it stays opt-in.
  agentMcpEnabled: boolean;
  agentMcpServers: AgentMcpServer[];
  // S21 — per-language user overrides for the agent system prompt and the
  // inline-rewrite action instructions. Template id (or action id) → slot;
  // a blank or missing slot falls back to the built-in zh/en default in
  // prompt-templates.ts. Edited from Settings → AI → "Agent prompts".
  agentPromptOverrides: PromptOverrides;
  // Width (in px) of the right/left side sidebar that hosts Outline /
  // Backlinks / Tags / History / Agent Panel. The agent panel needs more
  // room than read-only browsing; user-resizable via the drag handle.
  sideSidebarWidth: number;
  // Width (in px) of the left file tree sidebar. User-resizable via drag handle.
  fileTreeWidth: number;
  // v2.0 F4: BYOK AI rewrite. `aiProvider` is a stable id from
  // ai-providers.ts PROVIDERS — widened to string to avoid breaking when
  // new providers land.
  aiEnabled: boolean;
  aiRewriteEnabled: boolean;
  showSelectionBubble: boolean;
  aiProvider: string;
  aiModel: string;
  aiBaseUrl: string;
  aiProfiles: AIProviderProfile[];
  activeProfileId: string;
  // v2.0 F5: Pandoc + citations
  workspaceBibliography: string;
  workspaceCsl: string;
  // v2.2: AutoGit per-note version history
  autoGitEnabled: boolean;
  autoGitDebounceSeconds: number;
  /** Show the History pane in the right sidebar. v4.0.2: decoupled from
   *  autoGitEnabled so users can hide just the panel without disabling git
   *  sync entirely (issue #55 — Agent + History fighting for vertical space
   *  during conflict resolution). Defaults to true so existing AutoGit
   *  users see no behavior change. */
  showHistoryPanel: boolean;
  /** v4.6 F1 — show the Properties inspector pane (frontmatter editor) in the
   *  right sidebar. Toggled via ⌘⇧I / command palette. */
  showInspector: boolean;
  /** v4.0.2 — per-pane heights in the right sidebar (issue #6 / #52 / #55).
   *  Map of pane id → flex-basis pixels. Panes without an entry use
   *  proportional flex grow (legacy behavior). Once the user drags a
   *  splitter the touched panes get explicit pixel heights. */
  rightSidebarPaneHeights: Record<string, number>;
  // v2.3: Local RAG / semantic search. Off by default — when on, the
  // workspace is scanned + embedded into <workspace>/.solomd/embeddings.sqlite.
  ragEnabled: boolean;
  // v1.x — when true (default), agent panel chats automatically embed the
  // prompt and inject the top semantic-search hits as grounded context with
  // [[path]] citations. Turning it off keeps the ⌘⇧F search panel working
  // but stops the silent context injection.
  agentRagGrounding: boolean;
  // v2.4: when on, opening any tab on iPad / iPhone snaps view mode to
  // `reading` (no editor chrome — just the rendered prose). Defaults to
  // `true` on iOS, `false` everywhere else. Esc / Cmd+Shift+R still
  // toggles back into edit mode for power users.
  readingByDefaultOnMobile: boolean;
  // v2.4: last view mode the user was in before they entered reading mode.
  // Persisted so Esc / the close-button restores their previous workspace
  // even across reloads. Never set to 'reading' — sentinel only.
  lastNonReadingViewMode: ViewMode;
  // Pairs with `lastNonReadingViewMode` so exiting reading mode restores
  // whether the user was in Live Preview (`liveEdit`) vs raw Source (`edit`).
  lastNonReadingLivePreview: boolean;
  // v2.5 F2: writing stats — show the per-doc word/char goal pill in the
  // status bar. Off-by-default-ish: the pill stays inert unless the doc's
  // YAML front matter sets a `goal:` key, so this toggle is a hard kill
  // switch for the whole feature rather than a daily-use opt-in.
  showWritingStats: boolean;
  // v2.5 F2: optional "Today: 1,200 words across 3 docs" bauble in the bottom
  // right of the status bar. Stretch goal — defaults off because most users
  // care about per-doc progress, not workspace-wide.
  showWorkspaceDailyTotal: boolean;
  // v2.5 F3: PDF / print export defaults. When a field is the empty string
  // / `null` we fall back to whatever the webview / jsPDF chose (i.e. the
  // pre-v2.5 behavior). YAML front matter `pdf:` block on a doc overrides
  // these per-document.
  pdfDefaults: PdfDefaults;
  // v2.5 F4: Pomodoro / focus session timer.
  pomodoroShowControls: boolean;
  pomodoroAutoEngageFocus: boolean;
  pomodoroDefaultMinutes: 25 | 50 | 90 | number;
  // v2.5 F7: Affine/Notion-style "/" slash command popup in the markdown
  // editor. Default ON — can be turned off for users who don't like
  // the keyboard interception.
  slashCommandsEnabled: boolean;
  // v3.6: PNG export — show "Created with 猫步 MD · Catstep MD" footer
  // under the rendered note. Default ON (mild self-promotion is fine
  // for a free MIT app), but explicitly toggleable in Settings → Export
  // for users who don't want the watermark on screenshots they share.
  imageExportBranding: boolean;
  // v4.3.0: global UI zoom (scales the entire app — editor, preview, chrome,
  // sidebars, modals). Helpful on high-DPI screens where everything renders
  // too small even at the OS default scale. Range 0.75x – 2.5x. Wired via
  // `document.documentElement.style.zoom`, which Chromium / WebKit / wry all
  // support. Bound to ⌘=, ⌘-, ⌘0 shortcuts. Issue #72.
  globalZoom: number;
  // #215 — whether Ctrl/Cmd + wheel (and trackpad pinch, which arrives as a
  // ctrlKey wheel event) zooms the whole UI. On by default since v4.6.2, but
  // on macOS Cmd is held so often that an incidental trackpad drift would
  // rescale the app; this lets those users switch the gesture off entirely
  // while keeping ⌘= / ⌘- / ⌘0.
  wheelZoomEnabled: boolean;
  // v4.3.0: show line numbers next to each line of code in the rendered
  // preview (and Pandoc/PDF/PNG exports — they all share the preview HTML).
  // Default off so existing exports don't surprise anyone. Issue #65.
  codeBlockLineNumbers: boolean;
  // Quick capture: a system-wide hotkey that opens a small box, takes a line
  // of text and files it in the Inbox without bringing the app forward. The
  // chord is an OS-level accelerator (Tauri's spelling, e.g.
  // `CmdOrCtrl+Alt+C`), not one of the rebindable in-app shortcuts, because
  // it has to work while another application is focused.
  quickCaptureEnabled: boolean;
  quickCaptureShortcut: string;
  // DOCX export template: which of the built-in presets (plain / report /
  // academic) a Word export starts from. A per-document `docx:` front-matter
  // block overrides individual keys, the same way `pdf:` does.
  docxPreset: 'plain' | 'report' | 'academic';
  // Print / system-PDF palette, independent of the app theme. Printing in a
  // dark theme put a dark slab on paper and wasted ink; `light` (the default)
  // always prints on white, `dark` prints the dark palette on purpose, and
  // `follow` keeps whatever theme the app is in.
  printTheme: 'light' | 'dark' | 'follow';
  // Heading folding in the editor: fold arrows in the gutter, the fold
  // keymap, and the "fold to level N" commands. On by default — a long
  // document is barely navigable without it — but it adds a gutter column, so
  // it can be switched off.
  foldingEnabled: boolean;
  // #178: soft-wrap long lines inside fenced code blocks in the preview
  // instead of a horizontal scrollbar. Default off (scroll preserves exact
  // code layout); print/PDF always wraps regardless — paper can't scroll.
  codeBlockWrap: boolean;
  // #182: show full file names in the Explorer tree (wrapped across lines)
  // instead of the default middle-ellipsis truncation.
  explorerFullNames: boolean;
  // #141 (4.8.10): render a single newline as a real line break (Typora-like)
  // in preview / live editor / every export. Default ON — CJK users write
  // one-sentence-per-line and expect it to hold; standard blank-line
  // paragraphs render identically either way. OFF = strict CommonMark
  // soft-break (newline collapses to a space).
  markdownHardBreaks: boolean;
  // #216: rewrite straight quotes to curly ones in preview/exports
  // (markdown-it `smartquotes`). Default OFF — CJK font fallbacks draw
  // U+2019 fullwidth ("test'　s"), and the preview should match the typed
  // source unless the user opts into typographic quotes.
  // #246 — Hunspell dictionary to load. Only en_US ships with the app; any
  // `<code>.aff`/`.dic` pair the user drops into `<config>/dictionaries/`
  // becomes selectable. Kept separate from the UI `language` setting: people
  // routinely run an English interface while writing Spanish.
  spellcheckLang: string;
  smartQuotes: boolean;
  /** #180 — per-action shortcut overrides. Only what the user changed is
   *  stored; a `null` value means they unbound the action entirely. */
  keybindings: Record<string, string | null>;
  // #251 — `c4ca303` (#216) flipped the *default* to false, but `load()` does
  // `{...defaults(), ...parsed}`, so every install that already had `true`
  // saved kept it. Those users went on seeing U+2019 drawn fullwidth by a CJK
  // font fallback and reported the same "space after the apostrophe" bug
  // again. One-time marker that turns it off once for them.
  smartQuotesOptInMigrated: boolean;
  // Promote plain numbered-section lines (`6.2 出口许可证管理目录`,
  // `6.2.1 …`) to headings whose level tracks the numbering depth. Off by
  // default — the promotion is heuristic (a line opening with a decimal like
  // `3.14 …` also matches), so CJK-report users opt in.
  markdownAutoNumberHeadings: boolean;
  // S14 — rich-text paste → Markdown. When on (default), a paste whose
  // clipboard carries structured text/html (bold, links, lists, tables,
  // headings…) is converted to Markdown before insertion; plain-text-only
  // and image pastes keep their existing paths untouched.
  pasteRichTextAsMarkdown: boolean;
  // v4.3.0: user-customisable order of the right-sidebar panes. Each entry
  // is a pane id (search / outline / backlinks / tags / history / agent).
  // Default matches the pre-v4.3.0 hardcoded order. Panes not in the list
  // (newly added in a future release) get appended to the end so the user's
  // saved layout isn't blown away by a Catstep MD update. Issue #57b.
  rsPaneOrder: string[];
  // v4.3.0: preview-pane font size (px). Decoupled from editor `fontSize`
  // so users can tune editor density and preview readability separately
  // (PR #74 — yzcj105). Bound to ⌃⌘+/⌃⌘-/⌃⌘0; the editor axis (existing
  // `fontSize`) is bound to ⌘⇧+/⌘⇧-/⌘⇧0. Range 10–32.
  previewFontSize: number;
  /** v4.3.5 — where to write images pasted/dropped into the editor.
   *  - `shared` (default): one `_assets/` folder per directory. All notes in
   *    that dir share it. Matches pre-v4.3.5 behavior; safe for legacy vaults.
   *  - `per-file`: each note gets its own `<basename>.assets/` folder next to
   *    the .md. Moving / renaming the note moves the folder with it
   *    (handled in `fs_rename` on the Rust side, which also rewrites
   *    `<oldStem>.assets/...` link refs inside the file body when the stem
   *    changes). Better when notes get reshuffled often; clutters the file
   *    tree if every note has images. Issue: user feedback 2026-05-26.
   */
  attachmentMode: 'shared' | 'per-file' | 'custom';
  // #7 (顾河) — Typora-style custom path template for `custom` attachment mode.
  // Supports `${filename}` (the note's name without extension). Relative
  // templates (`./images/${filename}/`, `assets/`) resolve against the note's
  // folder; an absolute path is used as-is. Default mirrors Typora's default.
  attachmentCustomPath: string;
  // #88 — folder name for `shared` attachment mode (default `_assets`). Used
  // only when attachmentMode is 'shared'; per-file mode always uses
  // `<stem>.assets/`. Empty string falls back to `_assets`.
  assetsDirName: string;
  // ── Image upload / 图床 (external image hosting) ───────────────────────────
  // Like Typora / MarkText: instead of (or alongside) copying a pasted/dropped
  // image into the local attachments folder, upload it to an image host and
  // insert the returned URL. `none` = current local-only behavior. The actual
  // upload runs in the Rust `upload_image` command; the per-backend fields below
  // are forwarded to it. See `lib/image-upload.ts` for the config builder.
  imageUploader: 'none' | 'picgo' | 'command' | 'smms' | 's3' | 'github';
  // Auto-upload pasted/dropped images. When false, images still save locally and
  // the user uploads later via the command palette ("Upload local images…").
  imageUploadOnPaste: boolean;
  // Keep a local copy in the attachments folder too (link still points at the
  // uploaded URL). When false, only a temp copy is made for the upload.
  imageUploadKeepLocal: boolean;
  // PicGo app's built-in HTTP server endpoint.
  picgoEndpoint: string;
  // Custom uploader command template; `{path}` is replaced with the image file.
  imageUploadCommand: string;
  // SM.MS API token (optional; empty = anonymous upload).
  smmsToken: string;
  // S3-compatible (AWS S3 / Aliyun OSS / Tencent COS / Cloudflare R2 / MinIO).
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3PathPrefix: string;
  s3CustomDomain: string;
  s3UsePathStyle: boolean;
  // GitHub repo as an image host (served via raw.githubusercontent or jsDelivr).
  ghImageRepo: string;
  ghImageBranch: string;
  ghImageToken: string;
  ghImagePathPrefix: string;
  ghImageCdn: 'raw' | 'jsdelivr';
  // v4.6 F6 — Inbox workflow. Master opt-out for the whole inbox surface
  // (file-tree row, status-bar pill, dedicated InboxView, ⌘E auto-advance).
  // Default on — mirrors Tolaria's per-vault InboxConfig.explicitOrganization,
  // but stored locally (not in files). When off, ⌘E falls back to the plain
  // `inbox: true|false` toggle and the InboxView / inbox filter are hidden.
  inboxWorkflowEnabled: boolean;
  // v4.6 F6 — when on, marking a note organized (⌘E) inside the inbox context
  // (InboxView open or inbox filter active) auto-advances to the next inbox
  // note. Default on. Matches Tolaria's auto_advance_inbox_after_organize.
  autoAdvanceInboxAfterOrganize: boolean;
  // v4.3.0 PR #75 (beihai23) — transient (not persisted) snapshot of the
  // right-sidebar pane visibility taken when the sidebar is hidden, so
  // toggling it back on can restore the exact previous layout instead of
  // leaving the user with a blank sidebar.
  _rsPanesBeforeHide: {
    showBacklinks: boolean;
    showRelationships: boolean;
    showTagsPanel: boolean;
    showNeighborhood: boolean;
    showTypesPanel: boolean;
    showHistoryPanel: boolean;
    showAgentPanel: boolean;
  } | null;
  // Typora-style 3-in-1 Left Sidebar tab: 'files' | 'outline' | 'search'
  leftSidebarTab: 'files' | 'outline' | 'search';
  // Catstep MD Power Tools Right Drawer tab
  rightDrawerTab: 'agent' | 'history' | 'backlinks' | 'properties' | 'tools';
  rightDrawerOpen: boolean;
  typoraShortcutsMigrated: boolean;
  quickCaptureConflictMigrated: boolean;
}

/** v2.5 PDF / print export defaults. */
export interface PdfDefaults {
  /** Page size preset (`A4` / `A5` / `Letter` / `Legal`) or `Custom`. */
  pageSize: 'A4' | 'A5' | 'Letter' | 'Legal' | 'Custom';
  /** Custom page width in mm — only consulted when `pageSize === 'Custom'`. */
  customWidthMm: number;
  /** Custom page height in mm — only consulted when `pageSize === 'Custom'`. */
  customHeightMm: number;
  /** Margin preset (`Narrow` 10mm / `Normal` 15mm / `Wide` 25mm / `Custom`). */
  margin: 'Narrow' | 'Normal' | 'Wide' | 'Custom';
  /** Custom margins in mm — only consulted when `margin === 'Custom'`. */
  customMarginTopMm: number;
  customMarginRightMm: number;
  customMarginBottomMm: number;
  customMarginLeftMm: number;
  /** Font family for body text. Empty string = let the PDF stylesheet decide. */
  fontFamily: string;
  /** Font size in pt (9-16). */
  fontSize: number;
  /** When true, append a page-number footer. */
  footer: boolean;
  /** Code-block syntax highlighting in PDF: match preview / always light / always dark. */
  codeTheme: 'preview' | 'light' | 'dark';
  /** Compression / quality preset: 'low' (high quality/large file) | 'medium' (balanced/recommended) | 'high' (compact/smallest size). */
  compression: 'low' | 'medium' | 'high';
}

export function defaultPdfDefaults(): PdfDefaults {
  return {
    pageSize: 'A4',
    customWidthMm: 210,
    customHeightMm: 297,
    margin: 'Normal',
    customMarginTopMm: 15,
    customMarginRightMm: 15,
    customMarginBottomMm: 15,
    customMarginLeftMm: 15,
    fontFamily: '',
    fontSize: 11,
    footer: true,
    codeTheme: 'preview',
    compression: 'medium',
  };
}

/**
 * The AI profile a brand-new install starts with.
 *
 * `aiProfiles` used to default to `[]` with `activeProfileId: ''`, and the
 * only code that ever created a profile lived in the *migration* branch of
 * `load()` — which only runs when a saved blob exists. A genuine first run
 * therefore had no profile at all: the setup wizard wrote to the legacy flat
 * fields, AI Settings showed an empty list, and chat picked up a provider
 * that no profile described. Seeding one profile makes "no profiles" a state
 * that can only happen if the user deletes every provider on purpose.
 */
function firstRunAiProfile(): AIProviderProfile {
  const provider: ProviderId = 'openai';
  const cfg = providerById(provider);
  const ids = providerModelIds(provider);
  return {
    id: `profile-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    provider,
    name: cfg?.label || provider,
    baseUrl: cfg?.defaultBaseUrl || '',
    models: ids,
    selectedModel: cfg?.defaultModel || ids[0] || '',
    enabled: true,
    createdAt: Date.now(),
  };
}

function defaults(): Settings {
  const aiProfile = firstRunAiProfile();
  return {
    theme: 'github-light',
    viewMode: 'edit',
    startupViewMode: null,
    fontSize: 14,
    fontFamily: 'JetBrains Mono',
    wordWrap: true,
    showLineNumbers: true,
    solidCursor: false,
    codeFontFamily: '',
    lineHeight: 1.75,
    paragraphSpacing: 1.0,
    headingFontSerif: false,
    showOutline: false,
    outlineSide: 'right',
    outlineMarker: 'none',
    outlineMarkerCleanMigrated: true,
    typewriterDefaultMigrated: true,
    showFileTree: !isMobile(),
    // Fresh installs already see the new default — mark migration done so
    // load()'s one-time force-on path is a no-op for them.
    fileTreeDefaultDesktopMigrated: true,
    v4810PreviewFontSynced: true,
    v491MobileLayoutMigrated: true,
    showViewsPanel: false,
    // #148 (mobile) — on a phone the left tree + editor + right panels can't
    // share the narrow width (the doc becomes an unreadable sliver), so the
    // right sidebar starts hidden. The editor + file tree behave as mutually
    // exclusive full-width views (opening a file collapses the tree).
    rightSidebarHidden: isMobile(),
    livePreview: true,
    spellCheck: true,
    focusMode: false,
    typewriterMode: true,
    vimMode: false,
    uiFontSize: 13,
    autoCheckUpdate: true,
    autoDownloadUpdate: true,
    autoInstallUpdate: true,
    autoUpdateV109Migrated: true,
    language: (() => {
      // Detect browser language on first run. Maps navigator BCP-47 tag
      // to one of the 14 shipped UI locales; everything else → 'en'.
      try {
        const nav = typeof navigator !== 'undefined' ? navigator.language || '' : '';
        if (/^zh/i.test(nav)) return 'zh';
        if (/^ja/i.test(nav)) return 'ja';
        if (/^ko/i.test(nav)) return 'ko';
        if (/^de/i.test(nav)) return 'de';
        if (/^fr/i.test(nav)) return 'fr';
        if (/^es/i.test(nav)) return 'es';
        if (/^pt/i.test(nav)) return 'pt';
        if (/^it/i.test(nav)) return 'it';
        if (/^pl/i.test(nav)) return 'pl';
        if (/^nl/i.test(nav)) return 'nl';
        if (/^tr/i.test(nav)) return 'tr';
        if (/^sv/i.test(nav)) return 'sv';
        if (/^uk/i.test(nav)) return 'uk';
        return 'en';
      } catch { return 'en'; }
    })() as 'en' | 'zh' | 'ja' | 'ko' | 'de' | 'fr' | 'es' | 'pt' | 'it' | 'pl' | 'nl' | 'tr' | 'sv' | 'uk',
    previewFitWidth: false,
    previewMaxWidth: 780,
    plantumlEnabled: false,
    plantumlServer: 'https://www.plantuml.com/plantuml',
    limitEditorWidth: true,
    limitEditorWidthDefaultMigrated: true,
    customCssPath: '',
    activeCustomThemeId: '',
    perNoteThemeEnabled: true,
    bgType: 'none',
    bgImage: '',
    bgImageDark: '',
    bgFit: 'cover',
    bgTexture: 'dots',
    bgBlur: 0,
    bgOpacity: 25,
    bgFrostedCard: false,
    restoreSession: true,
    perWorkspaceTabs: true,
    autoReloadExternalChanges: true,
    autoSaveOnBlur: false,
    openFileInNewWindow: false,
    revealInFileTreeOnOpen: false,
    openLinkedFilesExternally: true,
    welcomeShown: false,
    catstepTourV2Migrated: false,
    agentWizardSeen: false,
    showBacklinks: true,
    showRelationships: false,
    spellcheckEnabled: false,
    dailyNotesFolder: 'Daily',
    dailyNotesFormat: 'YYYY-MM-DD.md',
    dailyNotesTemplate: '',
    showTagsPanel: true,
    showTasksPanel: false,
    showNeighborhood: false,
    showTypesPanel: false,
    showAgentPanel: false,
    v4AgentPanelMigrated: true,
    agentPanelDefaultClosedMigrated: true,
    v4AgentAllowWriteMigrated: true,
    agentAllowWrite: true,
    agentToolLoopCap: 8,
    agentMcpEnabled: false,
    agentMcpServers: [],
    agentPromptOverrides: {},
    agentRagGrounding: true,
    sideSidebarWidth: 260,
    fileTreeWidth: 240,
    aiEnabled: false,
    aiRewriteEnabled: true,
    showSelectionBubble: true,
    aiProvider: 'openai',
    aiModel: '',
    aiBaseUrl: '',
    aiProfiles: [aiProfile],
    activeProfileId: aiProfile.id,
    workspaceBibliography: '',
    workspaceCsl: '',
    autoGitEnabled: false,
    autoGitDebounceSeconds: 30,
    showHistoryPanel: true,
    showInspector: false,
    rightSidebarPaneHeights: {},
    ragEnabled: false,
    readingByDefaultOnMobile: (() => {
      try {
        return isIOS();
      } catch {
        return false;
      }
    })(),
    lastNonReadingViewMode: 'edit',
    lastNonReadingLivePreview: true,
    showWritingStats: true,
    showWorkspaceDailyTotal: false,
    pdfDefaults: defaultPdfDefaults(),
    pomodoroShowControls: true,
    pomodoroAutoEngageFocus: false,
    pomodoroDefaultMinutes: 25,
    slashCommandsEnabled: true,
    imageExportBranding: true,
    globalZoom: 1,
    wheelZoomEnabled: true,
    quickCaptureEnabled: true,
    quickCaptureShortcut: 'CmdOrCtrl+Alt+C',
    docxPreset: 'plain',
    printTheme: 'light',
    foldingEnabled: true,
    codeBlockLineNumbers: false,
    codeBlockWrap: false,
    explorerFullNames: false,
    markdownHardBreaks: true,
    spellcheckLang: 'en_US',
    smartQuotes: false,
    keybindings: {},
    smartQuotesOptInMigrated: true,
    markdownAutoNumberHeadings: false,
    pasteRichTextAsMarkdown: true,
    rsPaneOrder: ['search', 'outline', 'backlinks', 'relationships', 'tags', 'tasks', 'neighborhood', 'types', 'history', 'inspector', 'agent'],
    previewFontSize: 15,
    attachmentMode: 'shared',
    assetsDirName: '_assets',
    attachmentCustomPath: './images/${filename}/',
    imageUploader: 'none',
    imageUploadOnPaste: true,
    imageUploadKeepLocal: false,
    picgoEndpoint: 'http://127.0.0.1:36677/upload',
    imageUploadCommand: '',
    smmsToken: '',
    s3Endpoint: '',
    s3Region: 'us-east-1',
    s3Bucket: '',
    s3AccessKeyId: '',
    s3SecretAccessKey: '',
    s3PathPrefix: 'images/',
    s3CustomDomain: '',
    s3UsePathStyle: false,
    ghImageRepo: '',
    ghImageBranch: 'main',
    ghImageToken: '',
    ghImagePathPrefix: 'images/',
    ghImageCdn: 'jsdelivr',
    inboxWorkflowEnabled: true,
    autoAdvanceInboxAfterOrganize: true,
    _rsPanesBeforeHide: null,
    leftSidebarTab: 'files',
    rightDrawerTab: 'agent',
    rightDrawerOpen: false,
    typoraShortcutsMigrated: true,
    quickCaptureConflictMigrated: true,
  };
}

/**
 * Merge a (possibly partial / legacy) saved `pdfDefaults` blob with the
 * current schema defaults. Treats unknown / out-of-range numeric values
 * as "use the default" so a 5MB margin can never sneak in via tampered
 * localStorage.
 */
function mergePdfDefaults(saved: unknown): PdfDefaults {
  const base = defaultPdfDefaults();
  if (!saved || typeof saved !== 'object') return base;
  const s = saved as Partial<PdfDefaults>;
  const clamp = (n: unknown, min: number, max: number, fallback: number) => {
    const v = typeof n === 'number' && Number.isFinite(n) ? n : fallback;
    return Math.max(min, Math.min(max, v));
  };
  const okPageSize = ['A4', 'A5', 'Letter', 'Legal', 'Custom'] as const;
  const okMargin = ['Narrow', 'Normal', 'Wide', 'Custom'] as const;
  const okCodeTheme = ['preview', 'light', 'dark'] as const;
  const okCompression = ['low', 'medium', 'high'] as const;
  return {
    pageSize: okPageSize.includes(s.pageSize as never) ? (s.pageSize as PdfDefaults['pageSize']) : base.pageSize,
    customWidthMm: clamp(s.customWidthMm, 50, 500, base.customWidthMm),
    customHeightMm: clamp(s.customHeightMm, 50, 500, base.customHeightMm),
    margin: okMargin.includes(s.margin as never) ? (s.margin as PdfDefaults['margin']) : base.margin,
    customMarginTopMm: clamp(s.customMarginTopMm, 5, 100, base.customMarginTopMm),
    customMarginRightMm: clamp(s.customMarginRightMm, 5, 100, base.customMarginRightMm),
    customMarginBottomMm: clamp(s.customMarginBottomMm, 5, 100, base.customMarginBottomMm),
    customMarginLeftMm: clamp(s.customMarginLeftMm, 5, 100, base.customMarginLeftMm),
    fontFamily: typeof s.fontFamily === 'string' ? s.fontFamily : base.fontFamily,
    fontSize: clamp(s.fontSize, 9, 16, base.fontSize),
    footer: typeof s.footer === 'boolean' ? s.footer : base.footer,
    codeTheme: okCodeTheme.includes(s.codeTheme as never) ? (s.codeTheme as PdfDefaults['codeTheme']) : base.codeTheme,
    compression: okCompression.includes(s.compression as never) ? (s.compression as PdfDefaults['compression']) : base.compression,
  };
}

function load(): Settings {
  try {
    // Single shared read (new key first, legacy `solomd.settings.v1`
    // fallback) — the same one pre-hydration readers use, so nothing can
    // disagree with what this store loaded.
    const parsed = readPersistedSettings() as Partial<Settings> | null;
    if (parsed) {
      const merged: Settings = { ...defaults(), ...parsed };
      // pdfDefaults is a nested object: do a clamping merge so a missing
      // sub-key (older settings blob) doesn't yield `undefined` and a
      // tampered numeric stays in range.
      merged.pdfDefaults = mergePdfDefaults(parsed.pdfDefaults);
      // #180 — keybindings is a free-form map, so a tampered or older blob
      // could put anything here; keep only string/null values.
      merged.keybindings = {};
      if (parsed.keybindings && typeof parsed.keybindings === 'object') {
        for (const [k, v] of Object.entries(parsed.keybindings)) {
          if (v === null || typeof v === 'string') merged.keybindings[k] = v;
        }
      }
      // S21 — agent prompt overrides are free-form too: keep only
      // well-formed per-language string slots so a tampered blob can't
      // smuggle junk straight into the model prompts. Blank slots are
      // dropped (blank = "use the built-in default").
      merged.agentPromptOverrides = {};
      if (parsed.agentPromptOverrides && typeof parsed.agentPromptOverrides === 'object') {
        for (const [id, slot] of Object.entries(parsed.agentPromptOverrides)) {
          if (!slot || typeof slot !== 'object') continue;
          const clean: { zh?: string; en?: string } = {};
          const rec = slot as Record<string, unknown>;
          if (typeof rec.zh === 'string' && rec.zh.trim()) clean.zh = rec.zh.trim();
          if (typeof rec.en === 'string' && rec.en.trim()) clean.en = rec.en.trim();
          if (clean.zh || clean.en) merged.agentPromptOverrides[id] = clean;
        }
      }
      // Retire the old force-open upgrade without enabling the panel.
      if (!parsed.v4AgentPanelMigrated) {
        merged.v4AgentPanelMigrated = true;
      }
      // Old installs persisted the previous open default. Close it once;
      // opening the panel afterwards persists this marker with that choice.
      if (!parsed.agentPanelDefaultClosedMigrated) {
        merged.showAgentPanel = false;
        merged.agentPanelDefaultClosedMigrated = true;
      }
      if (!parsed.v4AgentAllowWriteMigrated) {
        merged.agentAllowWrite = true;
        merged.v4AgentAllowWriteMigrated = true;
      }
      if (merged.showAgentPanel && (!merged.sideSidebarWidth || merged.sideSidebarWidth <= 260)) {
        merged.sideSidebarWidth = 440;
      }
      if (merged.fileTreeWidth && merged.fileTreeWidth < 220) {
        merged.fileTreeWidth = 240;
      }
      // v4.3.x — file tree default flipped to "on" for desktop. Existing
      // installs (where the saved blob has the key as `false`) get the
      // sidebar opened once on next launch; mobile is skipped so phones
      // keep the editor full-width. Marker prevents re-applying after the
      // user explicitly closes it.
      if (!parsed.fileTreeDefaultDesktopMigrated) {
        if (!isMobile()) merged.showFileTree = true;
        merged.fileTreeDefaultDesktopMigrated = true;
      }
      // #251 — see `smartQuotesOptInMigrated`. Curly quotes were on for
      // everyone before #216 made them opt-in; the saved `true` outlived the
      // default change. Clear it once. Anyone who genuinely wants typographic
      // quotes can switch it back on and that choice sticks, because the
      // marker is written here regardless.
      if (!parsed.smartQuotesOptInMigrated) {
        merged.smartQuotes = false;
        merged.smartQuotesOptInMigrated = true;
      }
      // #143 — align a stale preview font size (see v4810PreviewFontSynced doc).
      // Only when the user actually customized the editor size (≠ the 14
      // default) while the preview is still at its own old default (15) —
      // untouched installs keep their 14/15 pair unchanged.
      if (!parsed.v4810PreviewFontSynced) {
        if ((parsed.previewFontSize ?? 15) === 15 && merged.fontSize !== 14) {
          merged.previewFontSize = Math.max(10, Math.min(32, merged.fontSize));
        }
        merged.v4810PreviewFontSynced = true;
      }
      // #148 (mobile) — one-time: existing phone installs had the right sidebar
      // on, squeezing the editor. Hide it once; desktop untouched. User can
      // re-open it and that choice persists.
      if (!parsed.v491MobileLayoutMigrated) {
        if (isMobile()) merged.rightSidebarHidden = true;
        merged.v491MobileLayoutMigrated = true;
      }
      // Typora shortcut parity migration: unbind old default Mod+B from view.toggleFileTree
      // so Mod+B is guaranteed to be Bold for all users.
      if (!parsed.typoraShortcutsMigrated) {
        if (merged.keybindings && merged.keybindings['view.toggleFileTree'] === 'Mod+B') {
          delete merged.keybindings['view.toggleFileTree'];
        }
        merged.typoraShortcutsMigrated = true;
      }
      // Clean outline migration: default to 'none' for clean Typora-style outline.
      // Migrates existing installs that had the old 'jump' default.
      if (!parsed.outlineMarkerCleanMigrated) {
        if (merged.outlineMarker === 'jump') {
          merged.outlineMarker = 'none';
        }
        merged.outlineMarkerCleanMigrated = true;
      }
      // Typewriter mode is now enabled by default for all users
      if (!parsed.typewriterDefaultMigrated) {
        merged.typewriterMode = true;
        merged.typewriterDefaultMigrated = true;
      }
      // Centered readable column width migration: default to true to match reading view.
      if (!parsed.limitEditorWidthDefaultMigrated) {
        merged.limitEditorWidth = true;
        merged.limitEditorWidthDefaultMigrated = true;
      }
      // Quick capture conflict migration: migrate default CmdOrCtrl+Alt+M to CmdOrCtrl+Alt+C
      // so in-app formula editor (Mod+Alt+M) is never shadowed.
      if (!parsed.quickCaptureConflictMigrated) {
        if (merged.quickCaptureShortcut === 'CmdOrCtrl+Alt+M') {
          merged.quickCaptureShortcut = 'CmdOrCtrl+Alt+C';
        }
        merged.quickCaptureConflictMigrated = true;
      }
      // Auto-update migration: ensure startup auto-check, silent download, and auto-install are active
      if (!parsed.autoUpdateV109Migrated) {
        merged.autoCheckUpdate = true;
        merged.autoDownloadUpdate = true;
        merged.autoInstallUpdate = true;
        merged.autoUpdateV109Migrated = true;
      }
      if (merged.leftSidebarTab === 'search') {
        merged.leftSidebarTab = 'files';
      }
      if (typeof parsed.catstepTourV2Migrated === 'boolean') {
        merged.catstepTourV2Migrated = parsed.catstepTourV2Migrated;
      }
      // Migrate legacy/removed themes to corresponding top-tier themes
      const legacyThemeMap: Record<string, Theme> = {
        light: 'github-light',
        nord: 'catppuccin-mocha',
        'solarized-light': 'sepia',
        'solarized-dark': 'night',
        monokai: 'catppuccin-mocha',
      };
      if (merged.theme && legacyThemeMap[merged.theme]) {
        merged.theme = legacyThemeMap[merged.theme];
      }

      // Multi-provider AI profile migration & sync
      if (!Array.isArray(merged.aiProfiles) || merged.aiProfiles.length === 0) {
        const pId = (merged.aiProvider || 'openai') as ProviderId;
        const cfg = providerById(pId);
        const initialModels: string[] = [];
        if (merged.aiModel && merged.aiModel.trim()) {
          initialModels.push(merged.aiModel.trim());
        }
        // Structured ids only. This used to re-derive ids by splitting the
        // human-readable `modelHint` on `·` and then on `/`, which corrupted
        // every vendor-namespaced model (`deepseek-ai/DeepSeek-V3` became
        // `deepseek-ai`) and truncated Ollama tags at the colon.
        for (const id of providerModelIds(pId)) {
          if (!initialModels.includes(id)) initialModels.push(id);
        }
        // No `gpt-4o` fallback: a custom OpenAI-compatible endpoint has no
        // such model, so inventing one only produced a confusing 404 on the
        // user's first request. An empty list is honest — the UI asks for a
        // model (or a `/models` fetch) before the profile can be used.

        const defaultProfile: AIProviderProfile = {
          id: pId,
          provider: pId,
          name: cfg?.label || pId,
          baseUrl: merged.aiBaseUrl || cfg?.defaultBaseUrl || '',
          models: initialModels,
          selectedModel: merged.aiModel || initialModels[0] || '',
          enabled: true,
          createdAt: Date.now(),
        };

        merged.aiProfiles = [defaultProfile];
        merged.activeProfileId = defaultProfile.id;
      }

      let active = merged.aiProfiles.find((p) => p.id === merged.activeProfileId);
      if (!active && merged.aiProfiles.length > 0) {
        active = merged.aiProfiles[0];
        merged.activeProfileId = active.id;
      }
      if (active) {
        merged.aiProvider = active.provider;
        merged.aiModel = active.selectedModel || active.models[0] || '';
        merged.aiBaseUrl = active.baseUrl || '';
      }

      // solomd→catstep storage-key migration (one launch). The blob used to
      // live under `solomd.settings.v1`; when this read came from the legacy
      // key, persist the merged snapshot under the new key, then delete the
      // legacy blob so it can never shadow what the user actually configured
      // (the pre-hydration readers in tabs/tiles/Slideshow would otherwise
      // see stale toggles forever). Transient-field carve-out matches
      // `persist()`. Write-before-remove so a failed setItem never destroys
      // the only copy.
      try {
        if (!localStorage.getItem(LS_KEY)) {
          const { _rsPanesBeforeHide: _transient, ...snapshot } = merged as unknown as Record<string, unknown>;
          void _transient;
          localStorage.setItem(LS_KEY, JSON.stringify(snapshot));
        }
        localStorage.removeItem(LEGACY_LS_KEY);
      } catch {}

      return merged;
    }
  } catch {}
  return defaults();
}

export const useSettingsStore = defineStore('settings', {
  state: (): Settings => load(),
  actions: {
    persist() {
      try {
        // v4.3.0 PR #75 — drop transient `_rsPanesBeforeHide` from disk;
        // it's only meaningful for the current session.
        const { _rsPanesBeforeHide, ...rest } = this.$state as any;
        void _rsPanesBeforeHide;
        localStorage.setItem(LS_KEY, JSON.stringify(rest));
      } catch {}
    },
    setTheme(theme: Theme) {
      this.theme = theme;
      this.persist();
    },
    toggleTheme() {
      const isCurrentlyDark = isDarkTheme(this.theme);
      this.setTheme(isCurrentlyDark ? 'github-light' : 'night');
    },
    setStartupViewMode(mode: ViewMode | null) {
      this.startupViewMode = mode;
      this.persist();
    },
    setViewMode(mode: ViewMode) {
      // Remember whatever non-reading mode we were in before — the
      // reading-mode close button / Esc handler restores it.
      if (mode === 'reading') {
        if (this.viewMode !== 'reading') {
          this.lastNonReadingViewMode = this.viewMode;
          this.lastNonReadingLivePreview = this.livePreview;
        }
      } else {
        this.lastNonReadingViewMode = mode;
        this.lastNonReadingLivePreview = mode === 'liveEdit' ? true : this.livePreview;
      }
      this.viewMode = mode;
      this.persist();
    },
    cycleViewMode() {
      // `liveEdit` (v2.3) joins the cycle — order chosen so the WYSIWYG
      // mode lives between split (markup-visible) and preview (rendered).
      // `reading` (v2.4) joins as the 5th cycle target — full-bleed serif
      // preview, last in the cycle so the common edit/split toggle keeps
      // its muscle memory at the top of the rotation.
      const order: ViewMode[] = ['edit', 'split', 'liveEdit', 'preview', 'reading'];
      const i = order.indexOf(this.viewMode);
      this.setViewMode(order[(i + 1) % order.length]);
    },
    /**
     * Toggle reading mode on/off. If the user is currently in reading mode
     * we restore whatever they were in before; otherwise we save the
     * current mode and snap to reading.
     */
    toggleReadingMode() {
      if (this.viewMode === 'reading') {
        this.exitReadingMode();
      } else {
        this.lastNonReadingViewMode = this.viewMode;
        this.lastNonReadingLivePreview = this.livePreview;
        this.viewMode = 'reading';
        this.persist();
      }
    },
    /** Restore the last non-reading view mode (used by Esc / close button). */
    exitReadingMode() {
      // Defensive: never exit *into* reading mode (would loop). Default
      // back to 'liveEdit' / 'edit' if the saved sentinel is somehow 'reading'.
      const prevMode = this.lastNonReadingViewMode;
      const next: ViewMode =
        prevMode === 'reading'
          ? (this.lastNonReadingLivePreview ? 'liveEdit' : 'edit')
          : prevMode;
      if (next === 'liveEdit') {
        this.livePreview = true;
      } else {
        this.livePreview = this.lastNonReadingLivePreview;
      }
      this.viewMode = next;
      this.persist();
    },
    toggleReadingByDefaultOnMobile() {
      this.readingByDefaultOnMobile = !this.readingByDefaultOnMobile;
      this.persist();
    },
    setFontSize(n: number) {
      this.fontSize = Math.max(10, Math.min(28, n));
      // #133 — the Settings "字号 / Font size" slider is the single base size
      // users expect to govern every view. Keep the preview pane in lockstep so
      // changing it visibly resizes the rendered side too (split panes then
      // match). The ⌃⌘+/− preview-zoom axis can still nudge previewFontSize on
      // its own afterwards for users who want the panes to differ.
      this.previewFontSize = Math.max(10, Math.min(32, this.fontSize));
      this.persist();
    },
    setFontFamily(f: string) {
      this.fontFamily = f;
      this.persist();
    },
    toggleWordWrap() {
      this.wordWrap = !this.wordWrap;
      this.persist();
    },
    setPreviewMaxWidth(n: number) {
      this.previewMaxWidth = Math.max(480, Math.min(1600, Math.round(n)));
      this.persist();
    },
    togglePlantuml() {
      this.plantumlEnabled = !this.plantumlEnabled;
      this.persist();
    },
    setPlantumlServer(s: string) {
      this.plantumlServer = s.trim();
      this.persist();
    },
    toggleLineNumbers() {
      this.showLineNumbers = !this.showLineNumbers;
      this.persist();
    },
    toggleSolidCursor() {
      this.solidCursor = !this.solidCursor;
      this.persist();
    },
    setCodeFontFamily(f: string) {
      this.codeFontFamily = f;
      this.persist();
    },
    toggleOutline() {
      this.showOutline = !this.showOutline;
      this.persist();
    },
    setOutlineSide(side: 'left' | 'right') {
      this.outlineSide = side;
      this.persist();
    },
    setOutlineMarker(marker: 'jump' | 'number' | 'none') {
      this.outlineMarker = marker;
      this.persist();
    },
    /** #180 — `combo` sets an override, `null` unbinds, `undefined` restores
     *  the default (we delete the key so future default changes reach the
     *  user instead of being pinned to whatever shipped today). */
    setKeybinding(actionId: string, combo: string | null | undefined) {
      if (combo === undefined) delete this.keybindings[actionId];
      else this.keybindings[actionId] = combo;
      this.persist();
    },
    resetKeybindings() {
      this.keybindings = {};
      this.persist();
    },
    toggleFileTree() {
      this.showFileTree = !this.showFileTree;
      this.persist();
    },
    // C23 — was a verbatim copy of toggleFileTree (both flip showFileTree,
    // the left sidebar's visibility). It stays as the alias behind
    // view.toggleSidebar, but delegates so the toggle has one owner.
    toggleLeftSidebar() {
      this.toggleFileTree();
    },
    setLeftSidebarTab(tab: 'files' | 'outline' | 'search') {
      this.leftSidebarTab = tab === 'search' ? 'files' : tab;
      this.showFileTree = true;
      this.persist();
    },
    toggleRightDrawer() {
      if (this.rightSidebarHidden) {
        this.rightSidebarHidden = false;
        if (this.rightDrawerTab === 'agent') {
          this.showAgentPanel = true;
        } else if (this.rightDrawerTab === 'history') {
          this.showHistoryPanel = true;
          this.autoGitEnabled = true;
        } else if (
          !this.showAgentPanel &&
          !this.showBacklinks &&
          !this.showHistoryPanel &&
          !this.showRelationships &&
          !this.showTagsPanel &&
          !this.showTasksPanel
        ) {
          this.showAgentPanel = true;
        }
      } else {
        this.rightSidebarHidden = true;
      }
      this.persist();
    },
    setRightDrawerTab(tab: 'agent' | 'history' | 'backlinks' | 'properties' | 'tools') {
      this.rightDrawerTab = tab;
      this.rightSidebarHidden = false;
      if (tab === 'agent') {
        this.showAgentPanel = true;
        this.showHistoryPanel = false;
        if (this.sideSidebarWidth < 360) {
          this.sideSidebarWidth = 440;
        }
      } else if (tab === 'history') {
        this.showHistoryPanel = true;
        this.autoGitEnabled = true;
      } else if (tab === 'backlinks') {
        this.showBacklinks = true;
      } else if (tab === 'properties') {
        this.showInspector = true;
      }
      this.persist();
    },
    toggleViewsPanel() {
      this.showViewsPanel = !this.showViewsPanel;
      this.persist();
    },
    toggleRightSidebar() {
      // v4.3.0 PR #75 — when hiding, snapshot the current pane visibility so
      // toggling back on can restore the exact layout instead of a blank
      // sidebar; when restoring, ensure at least one pane is on so the
      // sidebar isn't empty.
      if (!this.rightSidebarHidden) {
        this._rsPanesBeforeHide = {
          showBacklinks: this.showBacklinks,
          showRelationships: this.showRelationships,
          showTagsPanel: this.showTagsPanel,
          showNeighborhood: this.showNeighborhood,
          showTypesPanel: this.showTypesPanel,
          showHistoryPanel: this.showHistoryPanel,
          showAgentPanel: this.showAgentPanel,
        };
        this.rightSidebarHidden = true;
      } else {
        this.rightSidebarHidden = false;
        const saved = this._rsPanesBeforeHide;
        if (saved) {
          this.showBacklinks = saved.showBacklinks;
          this.showRelationships = saved.showRelationships;
          this.showTagsPanel = saved.showTagsPanel;
          this.showNeighborhood = saved.showNeighborhood;
          this.showTypesPanel = saved.showTypesPanel;
          this.showHistoryPanel = saved.showHistoryPanel;
          this.showAgentPanel = saved.showAgentPanel;
          this._rsPanesBeforeHide = null;
        }
        if (!this.showBacklinks && !this.showRelationships && !this.showTagsPanel && !this.showTypesPanel && !this.showNeighborhood && !this.showHistoryPanel && !this.showAgentPanel) {
          this.showBacklinks = true;
          this.showTagsPanel = true;
        }
      }
      this.persist();
    },
    /** v4.3.0 PR #75 — called when the user toggles off the last visible
     *  pane via the right-click context menu; auto-hides the sidebar and
     *  remembers the pre-toggle layout for later restore. */
    hideRightSidebarFromPane(paneBeforeToggle: {
      showBacklinks: boolean;
      showRelationships: boolean;
      showTagsPanel: boolean;
      showNeighborhood: boolean;
      showTypesPanel: boolean;
      showHistoryPanel: boolean;
      showAgentPanel: boolean;
    }) {
      this._rsPanesBeforeHide = paneBeforeToggle;
      this.rightSidebarHidden = true;
      this.persist();
    },
    /** v4.3.0 PR #75 — ensure the sidebar is visible (used when toggling a
     *  pane ON from the context menu while the sidebar was auto-hidden). */
    ensureRightSidebarVisible() {
      if (this.rightSidebarHidden) {
        this.rightSidebarHidden = false;
        this.persist();
      }
    },
    setTripleMode(mode: 'edit' | 'reading' | 'source') {
      if (mode === 'reading') {
        if (this.viewMode !== 'reading') {
          this.lastNonReadingViewMode = this.viewMode;
          this.lastNonReadingLivePreview = this.livePreview;
        }
        this.viewMode = 'reading';
        this.persist();
      } else if (mode === 'source') {
        this.livePreview = false;
        this.lastNonReadingViewMode = 'edit';
        this.lastNonReadingLivePreview = false;
        this.viewMode = 'edit';
        this.persist();
      } else {
        this.livePreview = true;
        this.lastNonReadingViewMode = 'liveEdit';
        this.lastNonReadingLivePreview = true;
        this.viewMode = 'liveEdit';
        this.persist();
      }
    },
    cycleTripleMode() {
      if (this.viewMode === 'reading') {
        this.setTripleMode('source');
      } else if (this.viewMode === 'edit' && !this.livePreview) {
        this.setTripleMode('edit');
      } else {
        this.setTripleMode('reading');
      }
    },
    toggleSplitView() {
      if (this.viewMode === 'split') {
        const next: ViewMode = this.livePreview ? 'liveEdit' : 'edit';
        this.lastNonReadingViewMode = next;
        this.lastNonReadingLivePreview = this.livePreview;
        this.viewMode = next;
        this.persist();
      } else {
        if (this.viewMode !== 'reading') {
          this.lastNonReadingViewMode = this.viewMode;
          this.lastNonReadingLivePreview = this.livePreview;
        }
        this.viewMode = 'split';
        this.lastNonReadingViewMode = 'split';
        this.lastNonReadingLivePreview = this.livePreview;
        this.persist();
      }
    },
    toggleLivePreview() {
      if (this.viewMode === 'reading') {
        this.setTripleMode('edit');
      } else if (this.viewMode === 'liveEdit' || this.livePreview) {
        this.setTripleMode('source');
      } else {
        this.setTripleMode('edit');
      }
    },
    toggleSpellCheck() {
      this.spellCheck = !this.spellCheck;
      this.persist();
    },
    toggleFocusMode() {
      this.focusMode = !this.focusMode;
      this.persist();
    },
    toggleTypewriterMode() {
      this.typewriterMode = !this.typewriterMode;
      this.persist();
    },
    toggleVimMode() {
      this.vimMode = !this.vimMode;
      this.persist();
    },
    toggleAutoCheckUpdate() {
      this.autoCheckUpdate = !this.autoCheckUpdate;
      this.persist();
    },
    toggleAutoDownloadUpdate() {
      this.autoDownloadUpdate = !this.autoDownloadUpdate;
      this.persist();
    },
    toggleAutoInstallUpdate() {
      this.autoInstallUpdate = !this.autoInstallUpdate;
      this.persist();
    },

    toggleRestoreSession() {
      this.restoreSession = !this.restoreSession;
      this.persist();
    },
    togglePerWorkspaceTabs() {
      this.perWorkspaceTabs = !this.perWorkspaceTabs;
      this.persist();
    },
    toggleAutoReloadExternalChanges() {
      this.autoReloadExternalChanges = !this.autoReloadExternalChanges;
      this.persist();
    },
    toggleAutoSaveOnBlur() {
      this.autoSaveOnBlur = !this.autoSaveOnBlur;
      this.persist();
    },
    toggleOpenFileInNewWindow() {
      this.openFileInNewWindow = !this.openFileInNewWindow;
      this.persist();
    },
    toggleRevealInFileTreeOnOpen() {
      this.revealInFileTreeOnOpen = !this.revealInFileTreeOnOpen;
      this.persist();
    },
    toggleOpenLinkedFilesExternally() {
      this.openLinkedFilesExternally = !this.openLinkedFilesExternally;
      this.persist();
    },
    markWelcomeShown() {
      this.welcomeShown = true;
      this.persist();
    },
    markAgentWizardSeen() {
      this.agentWizardSeen = true;
      this.persist();
    },
    resetAgentWizard() {
      this.agentWizardSeen = false;
      this.persist();
    },
    toggleBacklinks() {
      this.showBacklinks = !this.showBacklinks;
      if (this.showBacklinks) this.ensureRightSidebarVisible();
      this.persist();
    },
    toggleRelationships() {
      this.showRelationships = !this.showRelationships;
      if (this.showRelationships) this.ensureRightSidebarVisible();
      this.persist();
    },
    toggleSpellcheckEnabled() {
      this.spellcheckEnabled = !this.spellcheckEnabled;
      this.persist();
    },
    toggleTagsPanel() {
      this.showTagsPanel = !this.showTagsPanel;
      if (this.showTagsPanel) this.ensureRightSidebarVisible();
      this.persist();
    },
    toggleTasksPanel() {
      this.showTasksPanel = !this.showTasksPanel;
      this.persist();
    },
    toggleNeighborhood() {
      this.showNeighborhood = !this.showNeighborhood;
      if (this.showNeighborhood) this.ensureRightSidebarVisible();
      this.persist();
    },
    // v4.6 F2 — toggle the Types (types-as-lenses) sidebar pane.
    toggleTypesPanel() {
      this.showTypesPanel = !this.showTypesPanel;
      if (this.showTypesPanel) this.ensureRightSidebarVisible();
      this.persist();
    },
    toggleAgentPanel() {
      if (this.rightSidebarHidden) {
        this.showAgentPanel = true;
        this.ensureRightSidebarVisible();
      } else {
        this.showAgentPanel = !this.showAgentPanel;
        if (!this.showAgentPanel) {
          const allOtherOff =
            !this.showBacklinks &&
            !this.showRelationships &&
            !this.showTagsPanel &&
            !this.showNeighborhood &&
            !this.showTypesPanel &&
            !this.showHistoryPanel;
          if (allOtherOff) {
            this.rightSidebarHidden = true;
          }
        }
      }
      if (this.showAgentPanel && this.sideSidebarWidth < 360) {
        this.sideSidebarWidth = 440;
      }
      this.persist();
    },
    toggleAgentAllowWrite() {
      this.agentAllowWrite = !this.agentAllowWrite;
      this.persist();
    },
    setAgentAllowWrite(val: boolean) {
      this.agentAllowWrite = !!val;
      this.persist();
    },
    setAgentToolLoopCap(n: number) {
      const clean = Math.max(1, Math.min(20, Math.round(n) || 8));
      this.agentToolLoopCap = clean;
      this.persist();
    },
    /** S21 — set (or clear, when blank) one language slot of a prompt
     *  template override. Blanks delete the slot; a template whose slots
     *  are all blank is removed entirely, which is what "restore default"
     *  means — absence always resolves to the built-in prompt. */
    setAgentPromptOverride(id: string, lang: PromptLang, text: string) {
      const value = text.trim();
      const next: PromptOverrides = { ...(this.agentPromptOverrides || {}) };
      const slot = { ...next[id] };
      if (value) {
        slot[lang] = value;
      } else {
        delete slot[lang];
      }
      if (slot.zh?.trim() || slot.en?.trim()) {
        next[id] = slot;
      } else {
        delete next[id];
      }
      this.agentPromptOverrides = next;
      this.persist();
    },
    /** S21 — drop every language slot of one prompt template. */
    resetAgentPromptOverride(id: string) {
      if (!this.agentPromptOverrides?.[id]) return;
      const next = { ...this.agentPromptOverrides };
      delete next[id];
      this.agentPromptOverrides = next;
      this.persist();
    },
    /** S21 — drop all prompt template overrides at once. */
    resetAllAgentPromptOverrides() {
      if (!this.agentPromptOverrides || Object.keys(this.agentPromptOverrides).length === 0) return;
      this.agentPromptOverrides = {};
      this.persist();
    },
    toggleAgentMcpEnabled() {
      this.agentMcpEnabled = !this.agentMcpEnabled;
      this.persist();
    },
    addAgentMcpServer() {
      // Ids must be slug-safe: they become part of model-facing tool names.
      const base = 'server';
      let i = this.agentMcpServers.length + 1;
      let id = `${base}${i}`;
      while (this.agentMcpServers.some((s) => s.id === id)) {
        i += 1;
        id = `${base}${i}`;
      }
      this.agentMcpServers.push({ id, command: '', args: [], enabled: true });
      this.persist();
    },
    removeAgentMcpServer(id: string) {
      this.agentMcpServers = this.agentMcpServers.filter((s) => s.id !== id);
      this.persist();
    },
    /** Patch one server in place. `newId` renames the namespacing slug. */
    updateAgentMcpServer(id: string, patch: Partial<AgentMcpServer>) {
      const server = this.agentMcpServers.find((s) => s.id === id);
      if (!server) return;
      Object.assign(server, patch);
      // Keep the settings mirrors coherent if the id changed.
      this.persist();
    },
    setSideSidebarWidth(w: number) {
      // Reasonable bounds — narrower than 200 hides text, wider than 800
      // eats too much editor space.
      const clean = Math.max(200, Math.min(800, Math.round(w) || 260));
      this.sideSidebarWidth = clean;
      this.persist();
    },
    setFileTreeWidth(w: number) {
      // Reasonable bounds — narrower than 220 wraps tab text, wider than 600
      // eats too much editor space.
      const clean = Math.max(220, Math.min(600, Math.round(w) || 240));
      this.fileTreeWidth = clean;
      this.persist();
    },
    setDailyNotesFolder(p: string) {
      this.dailyNotesFolder = p;
      this.persist();
    },
    setDailyNotesFormat(f: string) {
      this.dailyNotesFormat = f;
      this.persist();
    },
    setDailyNotesTemplate(t: string) {
      this.dailyNotesTemplate = t;
      this.persist();
    },
    toggleAiEnabled() {
      this.aiEnabled = !this.aiEnabled;
      this.persist();
    },
    toggleAiRewriteEnabled() {
      this.aiRewriteEnabled = !this.aiRewriteEnabled;
      this.persist();
    },
    toggleShowSelectionBubble() {
      this.showSelectionBubble = !this.showSelectionBubble;
      if (this.showSelectionBubble) {
        this.aiRewriteEnabled = true;
      }
      this.persist();
    },
    syncActiveProfile() {
      let active = this.aiProfiles.find((p) => p.id === this.activeProfileId);
      if (!active && this.aiProfiles.length > 0) {
        active = this.aiProfiles[0];
        this.activeProfileId = active.id;
      }
      if (active) {
        this.aiProvider = active.provider;
        this.aiModel = active.selectedModel || active.models[0] || '';
        this.aiBaseUrl = active.baseUrl || '';
      }
    },
    setActiveProfile(id: string) {
      const target = this.aiProfiles.find((p) => p.id === id);
      if (!target) return;
      this.activeProfileId = id;
      this.syncActiveProfile();
      this.persist();
    },
    addAiProfile(profile: Omit<AIProviderProfile, 'id' | 'createdAt'> & { id?: string }): AIProviderProfile {
      const id = profile.id || `profile-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const cfg = providerById(profile.provider);
      let initialModels = Array.isArray(profile.models) && profile.models.length > 0 ? [...profile.models] : [];
      if (initialModels.length === 0 && cfg?.defaultModel) {
        initialModels.push(cfg.defaultModel);
      }
      const newProfile: AIProviderProfile = {
        ...profile,
        id,
        models: initialModels,
        selectedModel: profile.selectedModel || initialModels[0] || '',
        enabled: profile.enabled ?? true,
        createdAt: Date.now(),
      };
      this.aiProfiles.push(newProfile);
      if (!this.activeProfileId || this.aiProfiles.length === 1) {
        this.activeProfileId = id;
      }
      this.syncActiveProfile();
      this.persist();
      return newProfile;
    },
    updateAiProfile(id: string, patch: Partial<AIProviderProfile>) {
      const idx = this.aiProfiles.findIndex((p) => p.id === id);
      if (idx < 0) return;
      this.aiProfiles[idx] = { ...this.aiProfiles[idx], ...patch };
      if (this.activeProfileId === id) {
        this.syncActiveProfile();
      }
      this.persist();
    },
    removeAiProfile(id: string) {
      const idx = this.aiProfiles.findIndex((p) => p.id === id);
      if (idx < 0) return;
      this.aiProfiles.splice(idx, 1);
      if (this.activeProfileId === id) {
        this.activeProfileId = this.aiProfiles[0]?.id || '';
      }
      this.syncActiveProfile();
      this.persist();
    },
    addModelToProfile(profileId: string, modelName: string) {
      const name = modelName.trim();
      if (!name) return;
      const p = this.aiProfiles.find((x) => x.id === profileId);
      if (!p) return;
      if (!p.models.includes(name)) {
        p.models.push(name);
      }
      if (!p.selectedModel) {
        p.selectedModel = name;
      }
      if (this.activeProfileId === profileId) {
        this.syncActiveProfile();
      }
      this.persist();
    },
    removeModelFromProfile(profileId: string, modelName: string) {
      const p = this.aiProfiles.find((x) => x.id === profileId);
      if (!p) return;
      p.models = p.models.filter((m) => m !== modelName);
      if (p.selectedModel === modelName) {
        p.selectedModel = p.models[0] || '';
      }
      if (this.activeProfileId === profileId) {
        this.syncActiveProfile();
      }
      this.persist();
    },
    setProfileSelectedModel(profileId: string, modelName: string) {
      const p = this.aiProfiles.find((x) => x.id === profileId);
      if (!p) return;
      const name = modelName.trim();
      if (!name) return;
      if (!p.models.includes(name)) {
        p.models.push(name);
      }
      p.selectedModel = name;
      if (this.activeProfileId === profileId) {
        this.syncActiveProfile();
      }
      this.persist();
    },
    setAiProvider(p: string) {
      this.aiProvider = p;
      const active = this.aiProfiles.find((x) => x.id === this.activeProfileId);
      if (active) {
        const next = resolveProvider(p) as ProviderId;
        const changed = active.provider !== next;
        active.provider = next;
        // A model list belongs to the vendor it came from. Flipping the
        // provider used to leave `gpt-5.6` sitting in a DeepSeek profile,
        // which then got sent to api.deepseek.com as-is. Re-seed from the new
        // provider's own catalog whenever the vendor actually changes.
        if (changed) {
          const ids = providerModelIds(next);
          active.models = ids.length > 0 ? ids : [];
          active.selectedModel = providerById(next)?.defaultModel || ids[0] || '';
          if (!active.baseUrl || active.baseUrl === '') {
            active.baseUrl = providerById(next)?.defaultBaseUrl || '';
          }
        }
      }
      this.syncActiveProfile();
      this.persist();
    },
    /**
     * Make `providerId` the active AI configuration, atomically.
     *
     * This is the operation the Agent Setup Wizard and any "switch to vendor
     * X" flow must go through. Before it existed, the wizard called the flat
     * `setAiProvider` / `setAiModel` / `setAiBaseUrl` setters, each of which
     * writes into *whatever profile is currently active*. Picking DeepSeek on
     * a machine whose only profile was OpenAI produced a chimera: a profile
     * with an OpenAI id and name, `provider: deepseek`, a mix of OpenAI and
     * DeepSeek models, and a key stored under a slot nobody read. Nothing
     * created a DeepSeek profile and `activeProfileId` never moved.
     *
     * Steps:
     *   1. resolve the provider alias to its canonical id;
     *   2. reuse that provider's existing profile if there is one, else create;
     *   3. apply the caller's model / base URL / name overrides;
     *   4. point `activeProfileId` at it and sync the legacy flat fields.
     *
     * The caller saves the API key under the returned `profile.id` — the same
     * id every request now sends as `key_id`.
     */
    adoptProvider(
      providerId: string,
      opts?: { model?: string; baseUrl?: string; name?: string },
    ): AIProviderProfile {
      const canonical = resolveProvider(providerId) as ProviderId;
      const cfg = providerById(canonical);
      // Reuse only a profile that is genuinely this vendor. Prefer the one
      // that is already active so re-running the wizard is idempotent.
      let profile =
        this.aiProfiles.find((x) => x.provider === canonical && x.id === this.activeProfileId) ??
        this.aiProfiles.find((x) => x.provider === canonical);
      if (!profile) {
        const ids = providerModelIds(canonical);
        profile = this.addAiProfile({
          provider: canonical,
          name: opts?.name?.trim() || cfg?.label || canonical,
          baseUrl: opts?.baseUrl?.trim() || cfg?.defaultBaseUrl || '',
          models: ids,
          selectedModel: opts?.model?.trim() || cfg?.defaultModel || ids[0] || '',
          enabled: true,
        });
      } else {
        const patch: Partial<AIProviderProfile> = {};
        const wantedModel = opts?.model?.trim();
        if (wantedModel && !profile.models.includes(wantedModel)) {
          // The caller knows a model this profile doesn't carry yet (e.g. the
          // first one an Ollama install reported back).
          patch.models = [...profile.models, wantedModel];
          patch.selectedModel = wantedModel;
        } else if (wantedModel) {
          patch.selectedModel = wantedModel;
        }
        if (opts?.baseUrl !== undefined && opts.baseUrl.trim() !== '') {
          patch.baseUrl = opts.baseUrl.trim();
        }
        if (opts?.name?.trim()) patch.name = opts.name.trim();
        if (Object.keys(patch).length > 0) {
          this.updateAiProfile(profile.id, patch);
          profile = this.aiProfiles.find((x) => x.id === profile!.id) ?? profile;
        }
      }
      this.activeProfileId = profile.id;
      this.syncActiveProfile();
      this.persist();
      return profile;
    },
    setAiModel(m: string) {
      this.aiModel = m;
      const active = this.aiProfiles.find((x) => x.id === this.activeProfileId);
      if (active) {
        active.selectedModel = m;
        if (m && !active.models.includes(m)) {
          active.models.push(m);
        }
      }
      this.persist();
    },
    setAiBaseUrl(u: string) {
      this.aiBaseUrl = u;
      const active = this.aiProfiles.find((x) => x.id === this.activeProfileId);
      if (active) {
        active.baseUrl = u;
      }
      this.persist();
    },
    setWorkspaceBibliography(p: string) {
      this.workspaceBibliography = p;
      this.persist();
    },
    setWorkspaceCsl(p: string) {
      this.workspaceCsl = p;
      this.persist();
    },
    toggleAutoGit() {
      this.autoGitEnabled = !this.autoGitEnabled;
      // v4.0.2: panel visibility decoupled from autoGit (#55) — hiding the
      // pane no longer disables sync. Re-enabling sync surfaces the panel
      // again only if the user hasn't explicitly hidden it.
      if (this.autoGitEnabled && !this.showHistoryPanel) this.showHistoryPanel = true;
      this.persist();
    },
    toggleHistoryPanel() {
      this.showHistoryPanel = !this.showHistoryPanel;
      if (this.showHistoryPanel) this.ensureRightSidebarVisible();
      this.persist();
    },
    /** v4.6 F1 — toggle the Properties inspector pane (⌘⇧I). */
    toggleInspector() {
      this.showInspector = !this.showInspector;
      if (this.showInspector) this.ensureRightSidebarVisible();
      this.persist();
    },
    setRightSidebarPaneHeight(paneId: string, px: number) {
      const clean = Math.max(80, Math.min(2000, Math.round(px) || 0));
      // Allocate a fresh object so Vue reactivity picks up the mutation
      // (the persist() write would catch it, but watchers keyed on the
      // map need the identity change to fire).
      this.rightSidebarPaneHeights = { ...this.rightSidebarPaneHeights, [paneId]: clean };
      this.persist();
    },
    clearRightSidebarPaneHeights() {
      this.rightSidebarPaneHeights = {};
      this.persist();
    },
    setAutoGitDebounceSeconds(n: number) {
      this.autoGitDebounceSeconds = Math.max(5, Math.min(600, Math.round(n) || 30));
      this.persist();
    },
    setUiFontSize(n: number) {
      this.uiFontSize = Math.max(10, Math.min(20, n));
      this.persist();
    },
    setLanguage(lang: 'en' | 'zh' | 'ja' | 'ko' | 'de' | 'fr' | 'es' | 'pt' | 'it' | 'pl' | 'nl' | 'tr' | 'sv' | 'uk') {
      this.language = lang;
      this.persist();
    },
    setCustomCssPath(p: string) {
      this.customCssPath = p;
      this.persist();
    },
    setActiveCustomThemeId(id: string) {
      this.activeCustomThemeId = id;
      this.persist();
    },
    setBgType(type: 'none' | 'texture' | 'image') {
      this.bgType = type;
      if (type === 'texture' && !this.bgTexture) {
        this.bgTexture = 'dots';
      }
      this.persist();
    },
    setBgImage(path: string) {
      this.bgImage = path;
      this.persist();
    },
    setBgTexture(texture: 'paper' | 'grid' | 'dots' | 'linen' | '') {
      this.bgTexture = texture;
      this.persist();
    },
    setBgBlur(val: number) {
      this.bgBlur = Math.max(0, Math.min(40, Math.round(val)));
      this.persist();
    },
    setBgOpacity(val: number) {
      this.bgOpacity = Math.max(0, Math.min(100, Math.round(val)));
      this.persist();
    },
    setBgImageDark(path: string) {
      this.bgImageDark = path;
      this.persist();
    },
    setBgFit(fit: 'cover' | 'contain' | 'stamp' | 'tile') {
      this.bgFit = fit;
      this.persist();
    },
    setLineHeight(val: number) {
      this.lineHeight = Math.max(1.2, Math.min(2.8, val));
      this.persist();
    },
    setParagraphSpacing(val: number) {
      this.paragraphSpacing = Math.max(0.2, Math.min(2.5, val));
      this.persist();
    },
    setHeadingFontSerif(val: boolean) {
      this.headingFontSerif = val;
      this.persist();
    },
    toggleHeadingFontSerif() {
      this.headingFontSerif = !this.headingFontSerif;
      this.persist();
    },
    setPerNoteThemeEnabled(val: boolean) {
      this.perNoteThemeEnabled = val;
      this.persist();
    },
    togglePerNoteThemeEnabled() {
      this.perNoteThemeEnabled = !this.perNoteThemeEnabled;
      this.persist();
    },
    setBgFrostedCard(val: boolean) {
      this.bgFrostedCard = val;
      this.persist();
    },
    toggleBgFrostedCard() {
      this.bgFrostedCard = !this.bgFrostedCard;
      this.persist();
    },
    togglePreviewFitWidth() {
      this.previewFitWidth = !this.previewFitWidth;
      this.persist();
    },
    toggleLimitEditorWidth() {
      this.limitEditorWidth = !this.limitEditorWidth;
      this.persist();
    },
    toggleRagEnabled() {
      this.ragEnabled = !this.ragEnabled;
      this.persist();
    },
    setAgentRagGrounding(val: boolean) {
      this.agentRagGrounding = !!val;
      this.persist();
    },
    toggleWritingStats() {
      this.showWritingStats = !this.showWritingStats;
      this.persist();
    },
    toggleWorkspaceDailyTotal() {
      this.showWorkspaceDailyTotal = !this.showWorkspaceDailyTotal;
      this.persist();
    },
    /**
     * v2.5 F3: shallow-merge a partial `pdfDefaults` patch. Used by the
     * Settings panel so each `<select>`/`<input>` only has to send the one
     * field it changed.
     */
    setPdfDefaults(patch: Partial<PdfDefaults>) {
      this.pdfDefaults = mergePdfDefaults({ ...this.pdfDefaults, ...patch });
      this.persist();
    },
    resetPdfDefaults() {
      this.pdfDefaults = defaultPdfDefaults();
      this.persist();
    },
    togglePomodoroShowControls() {
      this.pomodoroShowControls = !this.pomodoroShowControls;
      this.persist();
    },
    togglePomodoroAutoEngageFocus() {
      this.pomodoroAutoEngageFocus = !this.pomodoroAutoEngageFocus;
      this.persist();
    },
    setPomodoroDefaultMinutes(n: number) {
      const clean = Math.max(1, Math.min(600, Math.round(n) || 25));
      this.pomodoroDefaultMinutes = clean;
      this.persist();
    },
    toggleSlashCommandsEnabled() {
      this.slashCommandsEnabled = !this.slashCommandsEnabled;
      this.persist();
    },
    toggleImageExportBranding() {
      this.imageExportBranding = !this.imageExportBranding;
      this.persist();
    },
    setGlobalZoom(n: number) {
      // Clamp to a sane range: 0.75 (text uncomfortably small) to 2.5 (text
      // huge for accessibility / 8K screens). Round to 0.05 so the slider
      // / shortcuts don't accumulate floating-point drift.
      const clean = Math.max(0.75, Math.min(2.5, Math.round((n || 1) * 20) / 20));
      this.globalZoom = clean;
      this.persist();
    },
    zoomIn() {
      this.setGlobalZoom((this.globalZoom || 1) + 0.1);
    },
    zoomOut() {
      this.setGlobalZoom((this.globalZoom || 1) - 0.1);
    },
    resetZoom() {
      this.setGlobalZoom(1);
    },
    toggleWheelZoom() {
      this.wheelZoomEnabled = !this.wheelZoomEnabled;
      this.persist();
    },
    setWheelZoomEnabled(val: boolean) {
      this.wheelZoomEnabled = val;
      this.persist();
    },
    toggleQuickCapture() {
      this.quickCaptureEnabled = !this.quickCaptureEnabled;
      this.persist();
    },
    setQuickCaptureShortcut(accel: string) {
      this.quickCaptureShortcut = accel.trim();
      this.persist();
    },
    setDocxPreset(preset: 'plain' | 'report' | 'academic') {
      this.docxPreset = preset;
      this.persist();
    },
    setPrintTheme(mode: 'light' | 'dark' | 'follow') {
      this.printTheme = mode;
      this.persist();
    },
    toggleFolding() {
      this.foldingEnabled = !this.foldingEnabled;
      this.persist();
    },

    toggleCodeBlockLineNumbers() {
      this.codeBlockLineNumbers = !this.codeBlockLineNumbers;
      this.persist();
    },
    toggleCodeBlockWrap() {
      this.codeBlockWrap = !this.codeBlockWrap;
      this.persist();
    },
    toggleExplorerFullNames() {
      this.explorerFullNames = !this.explorerFullNames;
      this.persist();
    },
    toggleMarkdownHardBreaks() {
      this.markdownHardBreaks = !this.markdownHardBreaks;
      this.persist();
    },
    setSpellcheckLang(code: string) {
      this.spellcheckLang = code || 'en_US';
      this.persist();
    },
    toggleSmartQuotes() {
      this.smartQuotes = !this.smartQuotes;
      this.persist();
    },
    toggleMarkdownAutoNumberHeadings() {
      this.markdownAutoNumberHeadings = !this.markdownAutoNumberHeadings;
      this.persist();
    },
    togglePasteRichTextAsMarkdown() {
      this.pasteRichTextAsMarkdown = !this.pasteRichTextAsMarkdown;
      this.persist();
    },
    /** v4.3.0 issue #57b — reorder the right sidebar by moving a pane id to
     *  a new index. Tolerates out-of-range targets (clamps), no-ops for
     *  unknown ids. */
    moveRsPane(paneId: string, targetIdx: number) {
      const order = [...(this.rsPaneOrder || [])];
      const from = order.indexOf(paneId);
      if (from < 0) return;
      const [item] = order.splice(from, 1);
      const clamped = Math.max(0, Math.min(order.length, targetIdx));
      order.splice(clamped, 0, item);
      this.rsPaneOrder = order;
      this.persist();
    },
    resetRsPaneOrder() {
      this.rsPaneOrder = ['search', 'outline', 'backlinks', 'relationships', 'tags', 'tasks', 'neighborhood', 'types', 'history', 'inspector', 'agent'];
      this.persist();
    },
    /** v4.3.0 PR #74 — preview-only font size. Editor font is the existing
     *  `setFontSize`; this one drives `--content-font-size` (Preview.vue). */
    setPreviewFontSize(n: number) {
      this.previewFontSize = Math.max(10, Math.min(32, Math.round(n || 15)));
      this.persist();
    },
    previewFontIn() { this.setPreviewFontSize((this.previewFontSize || 15) + 1); },
    previewFontOut() { this.setPreviewFontSize((this.previewFontSize || 15) - 1); },
    resetPreviewFontSize() { this.setPreviewFontSize(15); },
    /** v4.3.5 — flip between `shared` (`_assets/`) and `per-file`
     *  (`<basename>.assets/`) attachment storage layouts. */
    setAttachmentMode(mode: 'shared' | 'per-file' | 'custom') {
      this.attachmentMode =
        mode === 'per-file' ? 'per-file' : mode === 'custom' ? 'custom' : 'shared';
      this.persist();
    },
    // #7 — Typora-style custom path template (used when attachmentMode==='custom').
    setAttachmentCustomPath(tpl: string) {
      const cleaned = (tpl || '').trim();
      this.attachmentCustomPath = cleaned || './images/${filename}/';
      this.persist();
    },
    setAssetsDirName(name: string) {
      // Strip slashes/backslashes — the path is joined by the image-paste
      // helper using the platform separator, so a name with separators would
      // create nested folders or break URL prefixes. Trim whitespace; fall
      // back to the default when empty.
      const cleaned = (name || '').replace(/[\\/]/g, '').trim();
      this.assetsDirName = cleaned || '_assets';
      this.persist();
    },
    /** Image-upload / 图床 config. One generic patch action — the Settings
     *  panel binds each field through it. Only whitelisted keys are accepted so
     *  a stray key can't pollute the persisted blob. */
    setImageUpload(
      patch: Partial<
        Pick<
          Settings,
          | 'imageUploader'
          | 'imageUploadOnPaste'
          | 'imageUploadKeepLocal'
          | 'picgoEndpoint'
          | 'imageUploadCommand'
          | 'smmsToken'
          | 's3Endpoint'
          | 's3Region'
          | 's3Bucket'
          | 's3AccessKeyId'
          | 's3SecretAccessKey'
          | 's3PathPrefix'
          | 's3CustomDomain'
          | 's3UsePathStyle'
          | 'ghImageRepo'
          | 'ghImageBranch'
          | 'ghImageToken'
          | 'ghImagePathPrefix'
          | 'ghImageCdn'
        >
      >,
    ) {
      const keys: (keyof Settings)[] = [
        'imageUploader', 'imageUploadOnPaste', 'imageUploadKeepLocal',
        'picgoEndpoint', 'imageUploadCommand', 'smmsToken',
        's3Endpoint', 's3Region', 's3Bucket', 's3AccessKeyId',
        's3SecretAccessKey', 's3PathPrefix', 's3CustomDomain', 's3UsePathStyle',
        'ghImageRepo', 'ghImageBranch', 'ghImageToken', 'ghImagePathPrefix', 'ghImageCdn',
      ];
      for (const k of keys) {
        if (k in patch && (patch as any)[k] !== undefined) {
          (this as any)[k] = (patch as any)[k];
        }
      }
      this.persist();
    },
    /** v4.3.0 PR #74 — editor-only font size convenience wrappers. The
     *  underlying field is the existing `fontSize`. */
    editorFontIn() { this.setFontSize((this.fontSize || 14) + 1); },
    editorFontOut() { this.setFontSize((this.fontSize || 14) - 1); },
    resetEditorFontSize() { this.setFontSize(14); },
    // v4.6 F6 — Inbox workflow toggles.
    toggleInboxWorkflow() {
      this.inboxWorkflowEnabled = !this.inboxWorkflowEnabled;
      this.persist();
    },
    toggleAutoAdvanceInbox() {
      this.autoAdvanceInboxAfterOrganize = !this.autoAdvanceInboxAfterOrganize;
      this.persist();
    },
  },
});
