<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch, watchEffect, computed, provide, nextTick, defineAsyncComponent } from 'vue';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { convertFileSrc } from '@tauri-apps/api/core';
import { readText as readClipboardText } from '@tauri-apps/plugin-clipboard-manager';
import {
  aiHasKey as aiHasKeyCmd,
  androidRestartApp,
  androidRequestAllFilesAccess,
  androidSystemInsets,
  captureSetWorkspace,
  drainPendingOpens,
  forceCloseWindow,
  openPathExternal,
  quickCaptureSetShortcut,
  restSetWorkspace,
  saveLanguagePreference,
  setMenuConfig,
  spellcheckInit,
} from './lib/commands';
import { openPipFocusTimer } from './lib/pip-window';
import { setMarkdownHardBreaks, setMarkdownAutoNumberHeadings, setMarkdownSmartQuotes } from './lib/markdown';
import { openNewWindow } from './lib/new-window';
import { toggleFullscreen } from './lib/fullscreen';
import Toolbar from './components/Toolbar.vue';
import TileRoot from './components/TileRoot.vue';
import StatusBar from './components/StatusBar.vue';
import FileTree from './components/FileTree.vue';
import RsSplitter from './components/RsSplitter.vue';
import Toast from './components/Toast.vue';

const CommandPalette = defineAsyncComponent(() => import('./components/CommandPalette.vue'));
const QuickSwitcher = defineAsyncComponent(() => import('./components/QuickSwitcher.vue'));
const Outline = defineAsyncComponent(() => import('./components/Outline.vue'));
const BacklinksPanel = defineAsyncComponent(() => import('./components/BacklinksPanel.vue'));
const AndroidFolderPicker = defineAsyncComponent(() => import('./components/AndroidFolderPicker.vue'));
const NeighborhoodPanel = defineAsyncComponent(() => import('./components/NeighborhoodPanel.vue'));
const RelationshipsPanel = defineAsyncComponent(() => import('./components/RelationshipsPanel.vue'));
const TagsPanel = defineAsyncComponent(() => import('./components/TagsPanel.vue'));
const TasksPanel = defineAsyncComponent(() => import('./components/TasksPanel.vue'));
const TableEditor = defineAsyncComponent(() => import('./components/TableEditor.vue'));
const FormulaEditor = defineAsyncComponent(() => import('./components/FormulaEditor.vue'));
const TypesPanel = defineAsyncComponent(() => import('./components/TypesPanel.vue'));
const HistoryPanel = defineAsyncComponent(() => import('./components/HistoryPanel.vue'));
const PropertiesInspector = defineAsyncComponent(() => import('./components/PropertiesInspector.vue'));
const AgentPanel = defineAsyncComponent(() => import('./components/AgentPanel.vue'));
const SessionRestoreDialog = defineAsyncComponent(() => import('./components/SessionRestoreDialog.vue'));
const RecoveryDialog = defineAsyncComponent(() => import('./components/RecoveryDialog.vue'));
const WhiteboardOverlay = defineAsyncComponent(() => import('./components/WhiteboardOverlay.vue'));
const AIRewriteOverlay = defineAsyncComponent(() => import('./components/AIRewriteOverlay.vue'));
const BasesView = defineAsyncComponent(() => import('./components/BasesView.vue'));
const InboxView = defineAsyncComponent(() => import('./components/InboxView.vue'));
const TypeLensView = defineAsyncComponent(() => import('./components/TypeLensView.vue'));
const ViewsPanel = defineAsyncComponent(() => import('./components/ViewsPanel.vue'));
const ViewNoteList = defineAsyncComponent(() => import('./components/ViewNoteList.vue'));
const ViewEditorDialog = defineAsyncComponent(() => import('./components/ViewEditorDialog.vue'));
const SettingsPanel = defineAsyncComponent(() => import('./components/SettingsPanel.vue'));
const MarkdownHelp = defineAsyncComponent(() => import('./components/MarkdownHelp.vue'));
const GlobalSearch = defineAsyncComponent(() => import('./components/GlobalSearch.vue'));
const RagSearch = defineAsyncComponent(() => import('./components/RagSearch.vue'));
const CjkProofread = defineAsyncComponent(() => import('./components/CjkProofread.vue'));
const ReadingView = defineAsyncComponent(() => import('./components/ReadingView.vue'));
const AboutDialog = defineAsyncComponent(() => import('./components/AboutDialog.vue'));
const SponsorModal = defineAsyncComponent(() => import('./components/SponsorModal.vue'));
const UpdateModal = defineAsyncComponent(() => import('./components/UpdateModal.vue'));
const AgentSetupWizard = defineAsyncComponent(() => import('./components/AgentSetupWizard.vue'));
const UnsavedDialog = defineAsyncComponent(() => import('./components/UnsavedDialog.vue'));
const FileChangedDialog = defineAsyncComponent(() => import('./components/FileChangedDialog.vue'));
const ImageUrlDialog = defineAsyncComponent(() => import('./components/ImageUrlDialog.vue'));
const MobileBottomDock = defineAsyncComponent(() => import('./components/MobileBottomDock.vue'));
const MobileOutlineSheet = defineAsyncComponent(() => import('./components/MobileOutlineSheet.vue'));
const MobileAgentView = defineAsyncComponent(() => import('./components/MobileAgentView.vue'));
const MobileAccessoryBar = defineAsyncComponent(() => import('./components/MobileAccessoryBar.vue'));
const MobileFindBar = defineAsyncComponent(() => import('./components/MobileFindBar.vue'));

import { useAutoCommit } from './composables/useAutoCommit';
import { useGithubSync } from './composables/useGithubSync';
import { useSessionRestore } from './composables/useSessionRestore';
import { useRecovery } from './composables/useRecovery';
import { BASES_OPEN_EVENT, BASES_CLOSE_EVENT } from './composables/useBasesView';
import { INBOX_OPEN_EVENT, INBOX_CLOSE_EVENT } from './composables/useInboxView';
// v4.6.1 F2 — Type lens (center-pane filtered view of one type's members).
import { TYPE_LENS_OPEN_EVENT, TYPE_LENS_CLOSE_EVENT } from './composables/useTypeLens';
// v4.6 F5 — Saved filtered views (sidebar panel + filtered list + editor).
import { VIEW_OPEN_EVENT, VIEW_CLOSE_EVENT } from './composables/useSavedViews';
import { useTabsStore } from './stores/tabs';
import { useSettingsStore, buildEditorFontStack } from './stores/settings';
import { useWindowsStore, isAuxLabel } from './stores/windows';
import { useTilesStore } from './stores/tiles';
import { usePomodoroStore } from './stores/pomodoro';
import { useToastsStore } from './stores/toasts';
import { useFiles } from './composables/useFiles';
import { useDailyNotes } from './composables/useDailyNotes';
import { getNoteTemplate } from './lib/note-templates';
import { useExport } from './composables/useExport';
import { useShortcuts } from './composables/useShortcuts';
import { useFileWatcher } from './composables/useFileWatcher';
import { loadUserCss, reloadAllCustomStyles } from './lib/custom-theme';
import { isIOS, isMacOS, isAndroid, isMobile, isTauri, isWindowsDesktop } from './lib/platform';
import { useViewport } from './composables/useViewport';
import { nativeMenuAccelerators } from './lib/keybindings';
import { useI18n } from './i18n';
import { quickCaptureError } from './lib/quick-capture-status';
import { isSafPicking, clearSafPicking } from './lib/saf-picker-state';
import { flushNoteEditors, waitForNoteEditors } from './lib/editor-flush';
import { sharedUpdaterState, type UpdateInstallContext, type UpdateResult } from './lib/check-update';
import { tableEditor, closeTableEditor } from './lib/table-editor-bus';
import { formulaEditor, closeFormulaEditor } from './lib/formula-editor-bus';
import { openWelcomeTour, getWelcomeTourDocs } from './lib/welcome-tour';
import { useWorkspaceStore } from './stores/workspace';
import { useWorkspaceIndexStore } from './stores/workspaceIndex';
import { useSavedViewsStore } from './stores/savedViews';
import { usePropertiesStore } from './stores/properties';
import { useRagStore } from './stores/rag';
import { IS_APP_STORE_BUILD } from './lib/app-build';
if (IS_APP_STORE_BUILD && typeof document !== 'undefined') {
  document.documentElement.dataset.appStoreBuild = '1';
}
const UiPreview = defineAsyncComponent(() => import('./components/UiPreview.vue'));

/* v4.6 dev-only UI gallery. `?uikit` renders ONLY the design-system preview
 * and skips the normal app, so the token layer can be eyeballed in isolation.
 * Pure read of location.search at module init — no effect on normal startup. */
const showUiKit = new URLSearchParams(location.search).has('uikit');

const tabs = useTabsStore();
const settings = useSettingsStore();
const windowsStore = useWindowsStore();
const tiles = useTilesStore();
const files = useFiles();
const mobileSavePending = ref(false);

async function saveActiveFromMobile() {
  if (mobileSavePending.value || !tabs.activeTab) return;
  mobileSavePending.value = true;
  try {
    await files.saveActive();
  } finally {
    mobileSavePending.value = false;
  }
}
const { openTodayNote, openYesterday, openTomorrow } = useDailyNotes();
const exporter = useExport();
const workspace = useWorkspaceStore();
const toasts = useToastsStore();

// #148 / #151 — Android real-folder vault picking. useFiles.openFolder()
// dispatches these events; the picker modal + permission request live here so
// they can react to app-resume (the all-files grant happens in system Settings,
// outside our process).
const androidPickerOpen = ref(false);
const updateModalOpen = ref(false);
const startupUpdateResult = ref<UpdateResult | null>(null);
let disposeUpdatePreparation: (() => void) | null = null;
let disposeAutoInstall: (() => void) | null = null;
const updateInteractionLocked = ref(false);
const appContentRef = ref<HTMLElement | null>(null);
const updateInstallOverlay = ref<HTMLElement | null>(null);
let updatePreviousFocus: HTMLElement | null = null;
let updatePreviousInert = false;
let lastUpdateEditorInputAt = 0;

function recordUpdateEditorInput() {
  if (!updateInteractionLocked.value) lastUpdateEditorInputAt = Date.now();
}
window.addEventListener('keydown', recordUpdateEditorInput, { capture: true, passive: true });
window.addEventListener('beforeinput', recordUpdateEditorInput, { capture: true, passive: true });

function blockUpdateInteraction(event: Event) {
  if (!updateInteractionLocked.value) return;
  if (event.cancelable) event.preventDefault();
  event.stopImmediatePropagation();
}

// Register before mounted shortcut listeners. The inert editor surface and
// overlay stop pointer/focus editing; capture also blocks global edit shortcuts.
const updateBlockedEvents = ['keydown', 'beforeinput', 'paste', 'cut', 'drop', 'pointerdown', 'click', 'contextmenu', 'solomd:menu-action'];
for (const name of updateBlockedEvents) {
  window.addEventListener(name, blockUpdateInteraction, { capture: true, passive: false });
}

async function lockUpdateInteraction() {
  const content = appContentRef.value;
  if (!content) throw new Error('The editor surface is unavailable for update preparation');
  updatePreviousFocus = document.activeElement as HTMLElement | null;
  updatePreviousInert = content.inert;
  updateInteractionLocked.value = true;
  content.inert = true;
  await nextTick();
  updateInstallOverlay.value?.focus({ preventScroll: true });
}

function unlockUpdateInteraction() {
  if (!updateInteractionLocked.value) return;
  try { localStorage.removeItem?.('catstep.updateSessionRestore.v1'); } catch {}
  if (appContentRef.value) appContentRef.value.inert = updatePreviousInert;
  updateInteractionLocked.value = false;
  if (updatePreviousFocus?.isConnected) updatePreviousFocus.focus({ preventScroll: true });
  updatePreviousFocus = null;
}

watch(() => sharedUpdaterState.isInstalling, (installing) => {
  if (!installing) unlockUpdateInteraction();
}, { flush: 'sync' });
// Shown after an all-files grant that didn't take effect on the running
// process (see the resume probe in onMounted); the app must restart so shared
// storage re-mounts.
const androidRestartNeeded = ref(false);
async function doAndroidRestart() {
  androidRestartNeeded.value = false;
  try {
    await androidRestartApp();
  } catch (e) {
    const toasts = (await import('./stores/toasts')).useToastsStore();
    toasts.error(String(e));
  }
}
function onAndroidFolderPick(path: string) {
  androidPickerOpen.value = false;
  workspace.setFolder(path);
  if (isOverlayLayout.value) {
    openOverlayLeftDrawer('files');
  } else if (!settings.showFileTree) {
    settings.toggleFileTree();
  }
}
async function requestAndroidStorage() {
  const toasts = (await import('./stores/toasts')).useToastsStore();
  try {
    // Mark that a grant round-trip is in flight; when we resume from Settings
    // with the permission held, the onMounted visibilitychange handler restarts
    // the app so the storage sandbox re-mounts (grant alone doesn't remount a
    // running process — see android_restart_app).
    localStorage.setItem('solomd:android-storage-pending', '1');
    await androidRequestAllFilesAccess();
    toasts.info(t('toast.androidAllFilesHint'));
  } catch (e) {
    toasts.error(String(e));
  }
}
const workspaceIndex = useWorkspaceIndexStore();
const properties = usePropertiesStore();
const rag = useRagStore();
const autoCommit = useAutoCommit();
autoCommit.start();
// v2.6: GitHub sync rides on top of AutoGit — push commits AutoGit creates,
// pull on a timer. Dormant unless the workspace has a `.solomd/sync.json`.
const githubSync = useGithubSync();
githubSync.start();
// v2.6.1: session-restore listens for cloud-folder workspace changes and
// offers to pick up tabs from a sibling device when one is fresher.
const sessionRestore = useSessionRestore();
sessionRestore.start();
// F3: crash-recovery snapshots — 15s beat copies dirty-tab content into
// <workspace>/.solomd/recovery/; startup scan offers leftovers back (the
// RecoveryDialog does the prompting, user-confirmed restore only).
const recovery = useRecovery();
recovery.start();
// v2.5 F4: pick up an in-progress focus session from before the reload.
// Fire-and-forget — the store handles the (rare) "session already past
// its end" case by short-circuiting into the completion path.
const pomodoro = usePomodoroStore();
pomodoro.rehydrate();
// Expose to the dev-bridge so the self-test harness can drive the store
// directly via window.usePomodoroStore() instead of fishing it out of
// Pinia internals. Dev-only convenience — release builds ignore the
// extra hook.
(window as any).usePomodoroStore = usePomodoroStore;
const { t } = useI18n();

const cursorLine = ref(1);
const cursorCol = ref(1);
// v4.3.0 issue #70: selection text from the editor, surfaced in StatusBar
// as "selected: N words / M chars". Empty string when nothing is selected.
const selectionText = ref('');
const paletteOpen = ref(false);
const quickSwitcherOpen = ref(false);
const settingsOpen = ref(false);
// "Image from URL" dialog (网络图片). Opened via the `solomd:open-image-url-
// dialog` window event (toolbar Insert menu / command palette); on confirm it
// dispatches `solomd:insert-image-url` to the focused pane's editor.
const imageUrlDialogOpen = ref(false);
function onOpenImageUrlDialog() {
  imageUrlDialogOpen.value = true;
}
function onImageUrlConfirm(url: string, alt: string) {
  imageUrlDialogOpen.value = false;
  window.dispatchEvent(
    new CustomEvent('solomd:insert-image-url', {
      detail: { url, alt, paneId: tiles.focusedPaneId },
    }),
  );
}
// When a caller wants the Settings panel to land on a specific category
// (e.g. the AI button → `integrations`), set this before opening; the
// SettingsPanel watches it and switches activeCategory accordingly.
const settingsInitialSection = ref<string | null>(null);
function openSettingsAt(section: string | null = null) {
  settingsInitialSection.value = section;
  settingsOpen.value = true;
}
const helpOpen = ref(false);
// Delay these async component trees until first use, then retain their dialog state.
const settingsOpened = computed<boolean>((opened) => opened || settingsOpen.value);
const helpOpened = computed<boolean>((opened) => opened || helpOpen.value);
const paletteOpened = computed<boolean>((opened) => opened || paletteOpen.value);
const quickSwitcherOpened = computed<boolean>((opened) => opened || quickSwitcherOpen.value);
const searchOpen = ref(false);
// v4.0.2 — search is now a sidebar pane (PR #50 by @beihai23). Tag clicks
// from TagsPanel prefill `#tag` into the search box; the watcher in
// GlobalSearch refocuses on every prefill change.
const searchPrefill = ref<string | undefined>(undefined);

// v4.3.0 PR #75 (beihai23) — right-click context menu on the sidebar gives
// quick access to per-pane visibility toggles. Toggling off the last
// visible pane auto-hides the whole sidebar (snapshotting the layout for
// restore on next open); toggling one on while hidden brings it back.
const sidebarCtx = ref<{ x: number; y: number } | null>(null);
function openSidebarCtx(e: MouseEvent) {
  e.preventDefault();
  sidebarCtx.value = { x: e.clientX, y: e.clientY };
}
function closeSidebarCtx() { sidebarCtx.value = null; }

function rsPaneSnapshot() {
  return {
    showBacklinks: settings.showBacklinks,
    showRelationships: settings.showRelationships,
    showTagsPanel: settings.showTagsPanel,
    showTasksPanel: settings.showTasksPanel,
    showNeighborhood: settings.showNeighborhood,
    showTypesPanel: settings.showTypesPanel,
    showHistoryPanel: settings.showHistoryPanel,
    showAgentPanel: settings.showAgentPanel,
  };
}
/** Run a pane toggle and reconcile sidebar visibility: hide it if the
 *  toggle left no panes on, restore it if a hidden sidebar gained a pane. */
function ctxToggle(toggleFn: () => void) {
  const before = rsPaneSnapshot();
  toggleFn();
  const noPanesVisible =
    !searchOpen.value &&
    !showOutlinePane.value &&
    !settings.showBacklinks &&
    !settings.showRelationships &&
    !settings.showTagsPanel &&
    !settings.showTasksPanel &&
    !showNeighborhoodPane.value &&
    !settings.showTypesPanel &&
    !settings.showHistoryPanel &&
    (IS_APP_STORE_BUILD || !settings.showAgentPanel);
  if (noPanesVisible) {
    settings.hideRightSidebarFromPane(before);
  } else if (settings.rightSidebarHidden) {
    settings.ensureRightSidebarVisible();
  }
  closeSidebarCtx();
}

/**
 * #209 — every way of opening the search pane has to go through `ctxToggle`,
 * never a bare `searchOpen` flip.
 *
 * `showRightSidebar` lets the persisted `rightSidebarHidden` master toggle win
 * over the individual panes, so once the user has dismissed the strip (toolbar
 * ×, ⌥⌘B, palette) flipping `searchOpen` renders nothing at all: ⌘⇧F, the
 * toolbar button and View → Search in Folder each looked completely dead, and
 * pressing again silently flipped the flag back off. The other panes never hit
 * this because they were already routed through `ctxToggle`, which un-hides the
 * strip when a toggle turns a pane on.
 */
function toggleGlobalSearch() {
  ctxToggle(() => {
    searchOpen.value = !searchOpen.value;
  });
}

/** As above, but for callers that mean "show it", not "flip it". */
function openGlobalSearchPane() {
  ctxToggle(() => {
    searchOpen.value = true;
  });
}

const ragSearchOpen = ref(false);
const ragSearchPrefill = ref<string | undefined>(undefined);

function onSwitchToGlobal(q: string) {
  ragSearchOpen.value = false;
  ragSearchPrefill.value = undefined;
  if (searchOpen.value && searchPrefill.value === q) {
    searchPrefill.value = undefined;
    nextTick(() => {
      searchPrefill.value = q;
    });
  } else {
    searchPrefill.value = q;
  }
  openGlobalSearchPane();
}

function onSwitchToRag(q: string) {
  ragSearchPrefill.value = q;
  ragSearchOpen.value = true;
}

const cjkProofreadOpen = ref(false);
const aboutOpen = ref(false);
const sponsorOpen = ref(false);
const wizardOpen = ref(false);

// Unsaved-changes dialog state
const unsavedOpen = ref(false);
const unsavedMode = ref<'tab' | 'window'>('tab');
const unsavedFileName = ref('');
const unsavedCount = ref(0);
let unsavedResolve: ((action: 'save' | 'discard' | 'cancel') => void) | null = null;

function showUnsavedDialog(mode: 'tab' | 'window', fileName: string, count: number): Promise<'save' | 'discard' | 'cancel'> {
  unsavedMode.value = mode;
  unsavedFileName.value = fileName;
  unsavedCount.value = count;
  unsavedOpen.value = true;
  return new Promise((resolve) => {
    unsavedResolve = resolve;
  });
}
function onUnsavedAction(action: 'save' | 'discard' | 'cancel') {
  unsavedOpen.value = false;
  if (unsavedResolve) {
    unsavedResolve(action);
    unsavedResolve = null;
  }
}

// Expose to child composables (useFiles) via provide/inject
provide('showUnsavedDialog', showUnsavedDialog);
(window as any).__solomd_showUnsavedDialog = showUnsavedDialog;
(window as any).__solomd_openProofread = () => { cjkProofreadOpen.value = true; };
window.addEventListener('solomd:open-proofread', () => { cjkProofreadOpen.value = true; });

// File-changed dialog state
const fileChangedOpen = ref(false);
const fileChangedFileName = ref('');
let fileChangedResolve: ((action: 'reload' | 'overwrite' | 'cancel') => void) | null = null;

function showFileChangedDialog(fileName: string): Promise<'reload' | 'overwrite' | 'cancel'> {
  fileChangedFileName.value = fileName;
  fileChangedOpen.value = true;
  return new Promise((resolve) => {
    fileChangedResolve = resolve;
  });
}
function onFileChangedAction(action: 'reload' | 'overwrite' | 'cancel') {
  fileChangedOpen.value = false;
  if (fileChangedResolve) {
    fileChangedResolve(action);
    fileChangedResolve = null;
  }
}

useShortcuts({
  openPalette: () => (paletteOpen.value = !paletteOpen.value),
  openSettings: () => (settingsOpen.value = !settingsOpen.value),
  openHelp: () => (helpOpen.value = !helpOpen.value),
  openGlobalSearch: () => toggleGlobalSearch(),
  openRagSearch: () => (ragSearchOpen.value = !ragSearchOpen.value),
  openQuickSwitcher: () => (quickSwitcherOpen.value = !quickSwitcherOpen.value),
  openCjkProofread: () => (cjkProofreadOpen.value = !cjkProofreadOpen.value),
});

useFileWatcher(showFileChangedDialog);

// v4.6.2 — Ctrl/Cmd + mouse wheel zooms the whole app (Obsidian-style),
// reusing the globalZoom axis so ⌘0 still resets it and it works in edit +
// preview + split (window-level capture handler). Trackpad pinch also arrives
// here (browsers set ctrlKey on pinch), so pinch-to-zoom works too. passive:false
// lets us preventDefault so the page doesn't scroll while zooming.
let lastWheelZoomAt = 0;
// #215 — how much wheel delta has to accumulate before one 0.1 zoom step
// fires. The old code stepped on any `deltaY !== 0`, so on macOS — where Cmd
// is held constantly for ⌘S, ⌘Tab, ⌘-click — a trackpad resting under a
// drifting finger emits deltas of well under 1 and silently rescaled the whole
// app ("有时候鼠标、触摸板没有滚动也容易引起缩放"). Rate-throttling alone could
// not fix that: it caps how often a step fires, not how little input it takes.
const WHEEL_ZOOM_STEP_DELTA = 12;
let wheelZoomAccum = 0;
function onWheelZoom(e: WheelEvent): void {
  if (!(e.ctrlKey || e.metaKey)) return;
  if (!settings.wheelZoomEnabled) return; // #215 — gesture switched off entirely
  e.preventDefault();
  if (e.deltaY === 0) return;

  // Reverse of direction ends a gesture: drop the accumulator so a deliberate
  // zoom-out right after a zoom-in isn't swallowed by leftover opposite delta.
  if (wheelZoomAccum !== 0 && Math.sign(e.deltaY) !== Math.sign(wheelZoomAccum)) {
    wheelZoomAccum = 0;
  }
  wheelZoomAccum += e.deltaY;
  if (Math.abs(wheelZoomAccum) < WHEEL_ZOOM_STEP_DELTA) return;

  // #125 — a trackpad pinch / momentum wheel fires dozens of events per gesture;
  // applying a 0.1 step to each rocketed the zoom and made the layout shake.
  // Throttle to one step per ~60ms so zooming is smooth and controllable.
  const now = Date.now();
  if (now - lastWheelZoomAt < 60) return;
  lastWheelZoomAt = now;
  const dir = wheelZoomAccum < 0 ? 1 : -1;
  wheelZoomAccum = 0;
  settings.setGlobalZoom((settings.globalZoom || 1) + dir * 0.1);
}

// Esc closes the topmost modal
function onZoomShortcut(e: KeyboardEvent): boolean {
  // Three independent zoom axes (v4.3.0 issue #72 + PR #74 yzcj105):
  //   ⌘= / ⌘- / ⌘⌥0          → globalZoom (whole app, CSS zoom)
  //   ⌘⇧= / ⌘⇧- / ⌘⇧0        → editor font size only
  //   ⌃⌘= / ⌃⌘- / ⌃⌘0        → preview font size only
  // On macOS the same shortcuts are also exposed via native View menu
  // accelerators (runner.rs) — this JS handler covers Linux/Windows and
  // catches keys before the WebView's built-in browser zoom intercepts them.
  const cmd = e.metaKey;          // macOS Cmd
  const ctrlOnly = e.ctrlKey && !e.metaKey; // Linux/Win Ctrl (no Cmd present)
  if (!cmd && !ctrlOnly) return false;

  const isIn = e.key === '=' || e.key === '+';
  const isOut = e.key === '-' || e.key === '_';
  const isReset = e.key === '0';
  if (!isIn && !isOut && !isReset) return false;

  // Identify axis: Shift = editor; Cmd+Ctrl (both) = preview; otherwise UI.
  let axis: 'ui' | 'editor' | 'preview' = 'ui';
  if (e.shiftKey && !(e.metaKey && e.ctrlKey)) axis = 'editor';
  else if (e.metaKey && e.ctrlKey) axis = 'preview';

  // Typora standard: Ctrl+0 is format.paragraph (Normal Text).
  // UI zoom reset requires Ctrl+Alt+0 / Cmd+Alt+0 (matches Toolbar.vue display).
  // Ctrl+0 without Alt must pass through cleanly to format.paragraph.
  if (axis === 'ui') {
    if (isReset) {
      if (!e.altKey) return false;
    } else {
      if (e.altKey) return false;
    }
  } else {
    if (e.altKey) return false;
  }

  e.preventDefault();
  if (axis === 'editor') {
    if (isIn) settings.editorFontIn();
    else if (isOut) settings.editorFontOut();
    else settings.resetEditorFontSize();
  } else if (axis === 'preview') {
    if (isIn) settings.previewFontIn();
    else if (isOut) settings.previewFontOut();
    else settings.resetPreviewFontSize();
  } else {
    if (isIn) settings.zoomIn();
    else if (isOut) settings.zoomOut();
    else settings.resetZoom();
  }
  return true;
}

function onEsc(e: KeyboardEvent) {
  if (onZoomShortcut(e)) return;
  if (e.key !== 'Escape') return;
  if (sidebarCtx.value) sidebarCtx.value = null;
  else if (sponsorOpen.value) sponsorOpen.value = false;
  else if (aboutOpen.value) aboutOpen.value = false;
  else if (cjkProofreadOpen.value) cjkProofreadOpen.value = false;
  else if (ragSearchOpen.value) ragSearchOpen.value = false;
  else if (fileChangedOpen.value) onFileChangedAction('cancel');
  else if (searchOpen.value) searchOpen.value = false;
  else if (helpOpen.value) helpOpen.value = false;
  else if (quickSwitcherOpen.value) quickSwitcherOpen.value = false;
  else if (paletteOpen.value) paletteOpen.value = false;
  else if (settingsOpen.value) settingsOpen.value = false;
  // v2.4: reading mode is "modal-like" too — Esc exits back to the
  // previous view. Lowest priority so any open dialog beats it.
  // When ReadingView is mounted, let its own Esc handler run so it captures
  // the active scroll line before exiting and avoids double-exit.
  else if (settings.viewMode === 'reading' && !document.querySelector('[data-reading-view]')) {
    settings.exitReadingMode();
  }
}

function onCursor(line: number, col: number) {
  cursorLine.value = line;
  cursorCol.value = col;
}

function onSelection(text: string) {
  selectionText.value = text;
}

function onOutlineGoto(line: number) {
  // Dispatch a custom event that PaneContent listens for
  window.dispatchEvent(new CustomEvent('solomd:outline-goto', {
    detail: { line, paneId: tiles.focusedPaneId, smooth: true },
  }));
  if (isOverlayLayout.value && narrowDrawer.value) {
    closeNarrowDrawer();
  }
}

import { dataThemeFor, isValidTheme, isDarkTheme } from './lib/themes';
import type { Theme } from './types';

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let lastQuotaWarn = 0;

function flushPendingPersist() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
    try {
      tabs.persist();
      tiles.persist();
    } catch {}
  }
}

async function prepareUpdateInstall({ automatic }: UpdateInstallContext): Promise<boolean> {
  if (automatic) {
    // Never interrupt active IME composition or live typing within the last 4s;
    // once idle, preserve all open tabs and unsaved/untitled drafts seamlessly.
    if (!flushNoteEditors()) return false;
    if (
      typeof lastUpdateEditorInputAt === 'number' &&
      lastUpdateEditorInputAt > 0 &&
      Date.now() - lastUpdateEditorInputAt < 4000
    ) {
      return false;
    }
  } else {
    // Wait for any active IME composition to commit before snapshotting buffers.
    await waitForNoteEditors();
  }
  if (
    settings.autoSaveOnBlur &&
    typeof files !== 'undefined' &&
    files &&
    typeof files.autoSaveDirtyTabs === 'function'
  ) {
    try {
      await files.autoSaveDirtyTabs();
    } catch {}
  }
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  // Force a fresh, strict session write (including any unsaved edits and untitled
  // scratch notes) plus a one-shot boot flag so post-update launch restores 100%
  // of open tabs and panes even if restoreSession is disabled in Settings.
  // Storage failures (QuotaExceededError / SecurityError) throw here and abort
  // installation before locking or exiting, preventing any data loss.
  tabs.persist(true);
  tiles.persist(true);
  localStorage.setItem('catstep.updateSessionRestore.v1', '1');
  await lockUpdateInteraction();
  return true;
}

function debouncedPersistTabs() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      tabs.persist();
      tiles.persist();
    } catch (e: any) {
      const now = Date.now();
      if (now - lastQuotaWarn > 10000) {
        lastQuotaWarn = now;
        toasts.warning(t('toast.quotaExceeded'));
      }
    }
  }, 400);
}

window.addEventListener('beforeunload', flushPendingPersist);

// Auto-persist tabs and tiles on every change (debounced 400ms without expensive string concatenation on every keystroke).
watch(
  () => [tabs.tabs, tabs.activeId],
  () => debouncedPersistTabs(),
  { deep: true },
);

// Persist tiles when root structure changes
watch(
  () => JSON.stringify(tiles.root),
  () => tiles.persist(),
);

// Sync tabs.activeId changes to the focused pane's leaf.
// When newTab() or openFromDisk() set activeId, propagate it to the tile leaf.
watch(
  () => tabs.activeId,
  (newActiveId) => {
    if (newActiveId) tiles.syncFromTabs(newActiveId);
  },
);

// Window title — keep "<filename> — 猫步 MD" so the OS taskbar /
// dock / Cmd-Tab can distinguish multiple Catstep MD windows. Falls back
// to "猫步 MD" when no document is active. Issue #53.
//
// Win11-ARM regression (v4.5 report, but pre-existing since v4.4.x — the
// cold-start-with-file path is byte-identical): the document loaded but
// the title stayed "猫步 MD". On Windows the JS `setTitle()` issued during
// the cold-start mount burst didn't land (the window isn't ready to accept
// it yet, and the rejected promise was swallowed), whereas macOS WKWebView
// applied it fine. Two-pronged, platform-agnostic fix:
//   1. Set `document.title` too — on Windows, WebView2 mirrors the native
//      window title from the page title, so this lands even when the
//      direct `setTitle()` call is dropped. (Also fixes the stale
//      "Tauri + Vue …" placeholder that index.html shipped with.)
//   2. Await `setTitle()` so a rejection is actually caught + logged,
//      instead of floating off as an unhandled promise.
const applyWindowTitle = async (name?: string) => {
  const title = name ? `${name} — 猫步 MD` : '猫步 MD';
  document.title = title;
  // macOS uses `titleBarStyle: "Overlay"` + `hiddenTitle: true` — the
  // document name is shown in the in-app toolbar (Catstep MD mark + filename).
  // Calling setTitle() here would un-hide the native macOS title bar text,
  // which overlaps and obscures the in-app toolbar's document name.
  // Skip the native call on macOS; document.title above is enough for
  // taskbar / mission-control / window-switcher labels.
  if (isMacOS() || !isTauri()) return;
  try {
    await getCurrentWindow().setTitle(title);
  } catch (err) {
    console.debug('setTitle failed (document.title fallback applied)', err);
  }
};
watch(
  () => tabs.activeTab?.fileName,
  (name) => {
    void applyWindowTitle(name);
  },
  { immediate: true },
);

// v2.4: on iOS / iPad, default to reading mode whenever a markdown tab
// becomes active (and the user hasn't opted out via the setting). Skips
// non-markdown docs and brand-new blank untitled notes so the user can
// start writing immediately.
watch(
  () => tabs.activeId,
  (newActiveId) => {
    if (!newActiveId) return;
    if (!isIOS()) return;
    if (!settings.readingByDefaultOnMobile) return;
    const t = tabs.activeTab;
    if (!t || t.language !== 'markdown') return;
    if (!t.filePath && !t.content.trim()) {
      if (settings.viewMode === 'reading') {
        settings.setTripleMode('edit');
      }
      return;
    }
    if (settings.viewMode === 'reading') return;
    settings.setTripleMode('reading');
  },
  { immediate: true },
);

// UI font size
watchEffect(() => {
  document.documentElement.style.setProperty('--ui-font-size', `${settings.uiFontSize}px`);
});

// v4.3.0 (issue #72): global zoom — scales everything for high-DPI screens.
// #192: CSS `zoom` on the root is render-only in WebKit — layout metrics and
// mouse coordinates stay unscaled, so after ⌘+/⌘- CodeMirror placed the caret
// at the *unzoomed* position under the pointer (drift grows away from the
// top-left corner). The native webview zoom (WKWebView pageZoom / WebView2 /
// webkit2gtk zoom level) keeps one coordinate space end to end; CSS zoom
// stays as the browser-mode fallback where getCurrentWebview() throws.
watchEffect(() => {
  const z = settings.globalZoom || 1;
  try {
    const webview = getCurrentWebview();
    void webview
      .setZoom(z)
      .then(() => {
        (document.documentElement.style as any).zoom = '';
      })
      .catch(() => {
        (document.documentElement.style as any).zoom = String(z);
      });
  } catch {
    (document.documentElement.style as any).zoom = String(z);
  }
});

// #190 — dedicated code font. Overrides the --font-mono token app-wide
// (code blocks in preview/live edit, inline code, fenced editors). Empty
// keeps the built-in monospace stack from tokens.css.
watchEffect(() => {
  const f = (settings.codeFontFamily || '').trim();
  if (f) {
    const quoted = /\s/.test(f) && !/^["']/.test(f) && !f.includes(',') ? `"${f}"` : f;
    document.documentElement.style.setProperty(
      '--font-mono',
      `${quoted}, "JetBrains Mono", "SF Mono", "Cascadia Code", Menlo, Consolas, monospace`,
    );
  } else {
    document.documentElement.style.removeProperty('--font-mono');
  }
});

// v4.3.0 (PR #74 — yzcj105): preview-pane font size, surfaced as a CSS
// custom property so Preview.vue can read it without re-rendering content.
watchEffect(() => {
  document.documentElement.style.setProperty(
    '--content-font-size',
    `${settings.previewFontSize || 15}px`,
  );
});

// #141 — keep the markdown-it singleton's `breaks` option in lockstep with
// the setting (runs once on hydration and again on every toggle).
watchEffect(() => {
  setMarkdownHardBreaks(settings.markdownHardBreaks);
});

// Keep the numbered-section auto-heading preprocessor in lockstep with its
// opt-in setting (same singleton-flag pattern as breaks above).
watchEffect(() => {
  setMarkdownAutoNumberHeadings(settings.markdownAutoNumberHeadings);
});

// #216 — curly-quote substitution is opt-in (same pattern as breaks above).
watchEffect(() => {
  setMarkdownSmartQuotes(settings.smartQuotes);
});

// #133 — the rendered preview previously ignored the editor `fontFamily`
// setting (it was hardcoded to the UI font), so in split view the two panes
// used different typefaces. Surface the chosen face — with the same CJK
// fallback stack the editor uses — so Preview.vue / ReadingView render in it.
watchEffect(() => {
  const root = document.documentElement;
  root.style.setProperty('--content-font-family', buildEditorFontStack(settings.fontFamily));
  // Gitee IK9BBG — reading mode has its own serif stack, so it swallowed the
  // font setting whole. `--content-font-family` can't be used as the override
  // (it's always set, and would replace the serif look for everyone), so
  // publish a second variable only when the user actually picked a face.
  if (settings.fontFamily.trim()) {
    root.style.setProperty('--content-font-user', buildEditorFontStack(settings.fontFamily));
  } else {
    root.style.removeProperty('--content-font-user');
  }
});

// Sync native menu bar language — and, since #180, the accelerators too:
// a rebound action must lose its old chord from the native menu, or macOS
// keeps firing the original and the rebind only ever adds a second key.
watchEffect(() => {
  if (typeof window === 'undefined' || !isTauri()) return;
  // Spread rather than passing the reactive object straight through: reading
  // it with `hasOwnProperty` (as nativeMenuAccelerators does) does not register
  // a dependency on a key that does not exist yet, so the first rebind of an
  // action never re-ran this effect and the native menu kept the old chord.
  const overrides = { ...settings.keybindings };
  setMenuConfig({
    lang: settings.language,
    accels: nativeMenuAccelerators(overrides),
  }).catch(() => {});
  saveLanguagePreference({ lang: settings.language }).catch(() => {});
});

// Per-note Frontmatter Theme resolution
const activeNoteFrontmatterTheme = computed<Theme | null>(() => {
  if (!settings.perNoteThemeEnabled) return null;
  const tab = tabs.activeTab;
  if (!tab || !tab.content) return null;
  const match = tab.content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const themeMatch = match[1].match(/^theme:\s*([a-zA-Z0-9_-]+)/m);
  if (!themeMatch) return null;
  const candidate = themeMatch[1].trim();
  return isValidTheme(candidate) ? (candidate as Theme) : null;
});

const currentActiveTheme = computed<Theme>(() => {
  if (activeNoteFrontmatterTheme.value) return activeNoteFrontmatterTheme.value;
  if (settings.activeCustomThemeId && isValidTheme(settings.activeCustomThemeId)) {
    return settings.activeCustomThemeId as Theme;
  }
  return settings.theme;
});

watchEffect(() => {
  document.documentElement.setAttribute('data-theme', dataThemeFor(currentActiveTheme.value));
});

// Typora-grade typography: line height, paragraph spacing, and heading serif styles
watchEffect(() => {
  const root = document.documentElement;
  const lh = settings.lineHeight ?? 1.75;
  root.style.setProperty('--content-line-height', String(lh));

  const ps = settings.paragraphSpacing ?? 1.0;
  root.style.setProperty('--content-p-margin', `${ps}em`);

  if (settings.headingFontSerif) {
    root.style.setProperty(
      '--heading-font-family',
      '"Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "SimSun", Georgia, "Times New Roman", serif',
    );
  } else {
    root.style.removeProperty('--heading-font-family');
  }
});

// v2.0: keep the Rust workspace index in sync with the active folder.
watchEffect(() => {
  workspaceIndex.setFolder(workspace.currentFolder).catch(() => {});
});

// v4.6.1 F1: bind the properties store to the workspace so display-mode
// overrides + pinned list load/save from .solomd/properties.json (the store
// shipped in 4.6 but setFolder was never called → persistence silently no-op'd).
watchEffect(() => {
  properties.setFolder(workspace.currentFolder).catch(() => {});
});

// v2.4: push the active folder into the capture endpoint's view of the
// world, so the localhost HTTP server knows where to write captured notes
// (or returns 503 when no folder is open).
watchEffect(() => {
  if (typeof window === 'undefined' || !isTauri()) return;
  const folder = workspace.currentFolder;
  // Best-effort pushes — a failed registration must never break folder open.
  captureSetWorkspace(folder ?? null).catch(() => {});
  // v4.0: same dance for the public REST API server. Both endpoints share
  // the "I 503 when no folder is open" contract, so they read from
  // independent state but get pushed together.
  restSetWorkspace(folder ?? null).catch(() => {});
});

// Quick capture's hotkey is an OS-level registration owned by Rust, but the
// setting that decides it lives in the frontend — so push it on start and on
// every change. Passing null unregisters, which is what "off" has to mean for
// a chord that would otherwise stay stolen from every other application.
watchEffect(() => {
  if (typeof window === 'undefined' || !isTauri()) return;
  const accel = settings.quickCaptureEnabled ? settings.quickCaptureShortcut : null;
  quickCaptureSetShortcut({ accelerator: accel })
    .then(() => {
      quickCaptureError.value = '';
    })
    .catch((e) => {
      // Almost always "another app already owns this chord". Surfaced in
      // Settings rather than as a toast: nothing is broken, and a modal
      // complaint at every launch would be worse than the conflict.
      quickCaptureError.value = String(e);
      console.warn('[quickCapture] shortcut not registered', e);
    });
});

// v2.3: keep the RAG index in sync with the toggle + active folder. When
// `ragEnabled` flips on we trigger a background scan via the Rust side
// (`rag_set_enabled` already wraps run_indexer). When the folder
// changes we refresh the status line so the panel shows the right
// counters.
watch([() => workspace.currentFolder, () => settings.ragEnabled], async ([folder, enabled], previous, onCleanup) => {
  const toggled = previous[1] !== undefined && previous[1] !== enabled;
  if (folder && (enabled || toggled)) {
    let current = true;
    onCleanup(() => { current = false; });
    await rag.setEnabled(folder, enabled);
    if (current && toggled && rag.lastError) {
      toasts.error(t('toast.moduleError', { module: 'RAG', error: rag.lastError }));
    }
  } else {
    await rag.refreshStatus(folder);
  }
}, { immediate: true });

// v2.6: a successful GitHub pull touched files on disk under us. Refresh
// the workspace index so the file tree + backlinks pick up renames /
// deletions, and rebuild git history caches so the History panel reflects
// the merge commit. Active editor tabs reload from disk only if they're
// clean (we never blow away a user's unsaved edits, even from a sync).
window.addEventListener('solomd:remote-pulled', () => {
  void workspaceIndex.rescan();
  // gitHistory's own listener on `solomd://index-updated` rebuilds caches,
  // but rescan() above doesn't re-emit that event. Bust the caches here.
  // (Keep this scoped — we don't want to re-fetch every commit on every
  // remote-pull; the panel will lazy-reload as the user opens it.)
});

// Listen for the `solomd://index-updated` event the workspace_index
// emits on watcher debounces. When semantic search is on, mirror that
// event into a single-file rescan so the embeddings stay fresh without
// a full reindex on every save.
window.addEventListener(
  'solomd:rag-bus',
  (e) => {
    if (!settings.ragEnabled) return;
    const detail = (e as CustomEvent).detail || {};
    const path = detail.path;
    if (typeof path === 'string') {
      rag.reindexFile(workspace.currentFolder, path).catch(() => {});
    }
  },
);

// v2.0 F2: load the Hunspell dictionary on demand.
// #246 — the language is no longer pinned to en_US. `spellcheckLang` drives
// it, and changing it reloads, so a user who drops es_ES into
// `<config>/dictionaries/` and picks it gets Spanish checking immediately
// instead of every word flagged against an English dictionary.
let spellcheckLoadedFor: string | null = null;
watchEffect(async () => {
  const lang = settings.spellcheckLang || 'en_US';
  if (settings.spellcheckEnabled && spellcheckLoadedFor !== lang) {
    try {
      await spellcheckInit({ lang });
      spellcheckLoadedFor = lang;
    } catch (e) {
      console.warn('spellcheck_init failed', e);
    }
  }
});

watch(
  () => settings.customCssPath,
  (path) => {
    void reloadAllCustomStyles(path);
  },
  { immediate: true }
);

// ── Catstep MD Visual Canvas & Background Engine ─────────────────────────────
const effectiveBgImage = computed(() => {
  const isDark = isDarkTheme(currentActiveTheme.value);
  if (isDark && settings.bgImageDark) {
    return settings.bgImageDark;
  }
  return settings.bgImage;
});

const hasActiveBackground = computed(() => {
  if (settings.bgType === 'image' && !!effectiveBgImage.value) return true;
  if (settings.bgType === 'texture') return true;
  return false;
});

const bgImageUrl = computed(() => {
  const img = effectiveBgImage.value;
  if (!img) return '';
  if (
    img.startsWith('http://') ||
    img.startsWith('https://') ||
    img.startsWith('data:')
  ) {
    return img;
  }
  return convertFileSrc(img);
});

const bgTextureClass = computed(() => {
  if (settings.bgType === 'texture') {
    return `catstep-texture--${settings.bgTexture || 'dots'}`;
  }
  return '';
});

const bgCanvasStyle = computed(() => {
  const style: Record<string, string> = {};
  if (settings.bgType === 'image' && bgImageUrl.value) {
    style.backgroundImage = `url("${bgImageUrl.value}")`;
    const fit = settings.bgFit || 'cover';
    if (fit === 'contain') {
      style.backgroundSize = 'contain';
      style.backgroundPosition = 'center';
      style.backgroundRepeat = 'no-repeat';
    } else if (fit === 'stamp') {
      style.backgroundSize = 'auto 260px';
      style.backgroundPosition = 'right 24px bottom 36px';
      style.backgroundRepeat = 'no-repeat';
    } else if (fit === 'tile') {
      style.backgroundSize = 'auto';
      style.backgroundPosition = 'top left';
      style.backgroundRepeat = 'repeat';
    } else {
      style.backgroundSize = 'cover';
      style.backgroundPosition = 'center';
      style.backgroundRepeat = 'no-repeat';
    }
    const op = typeof settings.bgOpacity === 'number' ? settings.bgOpacity : 25;
    style.opacity = `${Math.max(0, Math.min(100, op)) / 100}`;
    if (settings.bgBlur > 0) {
      style.filter = `blur(${settings.bgBlur}px)`;
      style.transform = 'scale(1.05)';
    }
  }
  return style;
});

function onOpenHelpEvent() {
  helpOpen.value = true;
}
function onOpenSearchEvent() {
  toggleGlobalSearch();
}
function onOpenCjkProofreadEvent() {
  cjkProofreadOpen.value = true;
}

// TagsPanel emits `filter-tag` when the user clicks a tag — open the search
// pane and prefill `#tag`. If the same tag is clicked while search is
// already open, clear/reset the prefill ref to retrigger the watcher.
function onFilterTag(tag: string) {
  const newPrefill = `#${tag}`;
  if (searchOpen.value && searchPrefill.value === newPrefill) {
    searchPrefill.value = undefined;
    nextTick(() => {
      searchPrefill.value = newPrefill;
    });
  } else {
    searchPrefill.value = newPrefill;
  }
  // #209 — same hidden-sidebar trap: clicking a tag has to un-hide the strip,
  // otherwise the prefill lands in a pane nobody can see.
  openGlobalSearchPane();
}

let unlistenOpened: UnlistenFn | null = null;
let unlistenMenu: UnlistenFn | null = null;
let unlistenWindowDestroyed: UnlistenFn | null = null;

async function openExternalFile() {
  const filePath = tabs.activeTab?.filePath;
  if (!filePath) {
    console.warn('openExternal: no file path');
    return;
  }
  try {
    // S20 — opener:allow-open-path is gone; the Rust command authorizes the
    // path before handing it to the OS default program.
    await openPathExternal(filePath);
  } catch (e) {
    console.warn('openExternal failed', e);
  }
}

function dispatchMenuAction(id: string) {
  if (updateInteractionLocked.value) return;
  if (id.startsWith('note.fromTemplate:')) {
    const tplId = id.slice('note.fromTemplate:'.length);
    const tpl = getNoteTemplate(tplId);
    if (!tpl) {
      console.warn('unknown note template', tplId);
      return;
    }
    const now = new Date();
    const langCode = settings.language?.startsWith('zh') ? 'zh' : 'en';
    const fileName = tpl.buildFileName(now);
    const content = tpl.buildContent(langCode, now);
    tabs.newTab({ fileName, content });
    if (settings.viewMode === 'reading' || settings.viewMode === 'preview') {
      settings.setTripleMode('edit');
    }
    return;
  }
  switch (id) {
    case 'file.new':
      files.newFile();
      break;
    case 'file.newText':
      files.newTextFile();
      break;
    case 'daily.openToday':
      void openTodayNote();
      break;
    case 'daily.openYesterday':
      void openYesterday();
      break;
    case 'daily.openTomorrow':
      void openTomorrow();
      break;
    case 'workspace.toggleStar': {
      const path = tabs.activeTab?.filePath;
      if (!path) {
        toasts.warning(t('explorer.starNeedSavedFile'));
        break;
      }
      const starred = workspace.toggleStar(path);
      if (starred) toasts.success(t('explorer.starredToast'));
      else toasts.info(t('explorer.unstarredToast'));
      break;
    }
    case 'tabs.togglePin':
      if (tabs.activeId) tabs.togglePinTab(tabs.activeId);
      break;
    case 'tabs.closeOthers':
      if (tabs.activeId) tabs.closeOtherTabs(tabs.activeId);
      break;
    case 'tabs.closeSaved':
      tabs.closeSavedTabs();
      break;
    case 'tabs.reopenClosed':
      tabs.reopenLastClosedTab();
      break;
    case 'file.open':
      files.openFile();
      break;
    case 'file.openFolder':
      files.openFolder();
      break;
    case 'file.import':
      void files.importDocuments();
      break;
    case 'file.save':
      files.saveActive();
      break;
    case 'file.saveAs':
      files.saveActiveAs();
      break;
    case 'file.openExternal':
      openExternalFile();
      break;
    case 'file.print':
      exporter.exportPdfPrint();
      break;
    case 'file.closeTab':
      if (tabs.activeId) files.closeTabSafe(tabs.activeId);
      break;
    case 'window.new':
      // #280 — this used to dispatch a `solomd:new-window` event that nothing
      // listened for, so the menu item did nothing at all.
      void openNewWindow().catch(async (e) => {
        console.error('failed to create window', e);
        const toasts = (await import('./stores/toasts')).useToastsStore();
        toasts.warning(t('toast.newWindowFailed'));
      });
      break;
    case 'file.exit':
      // #221 — the Windows in-app menubar dropped the native menu's 退出 item.
      // Routes through Tauri's close-requested flow → unsaved-tabs confirm,
      // same as the caption ✕ button.
      void getCurrentWindow().close();
      break;
    case 'view.toggleTheme':
      settings.toggleTheme();
      break;
    case 'view.toggleFileTree':
      if (isOverlayLayout.value) {
        if (narrowDrawer.value) closeNarrowDrawer();
        else openOverlayLeftDrawer('files');
      } else {
        settings.toggleFileTree();
      }
      break;
    case 'view.toggleOutline':
      if (tabs.activeId) tabs.toggleOutline(tabs.activeId);
      break;
    case 'view.cycleView':
      settings.cycleViewMode();
      break;
    // v4.3.0 PR #74 — 3-axis zoom from the native View menu.
    case 'view.zoomUiIn':
      settings.zoomIn();
      break;
    case 'view.zoomUiOut':
      settings.zoomOut();
      break;
    case 'view.zoomUiReset':
      settings.resetZoom();
      break;
    case 'view.zoomEditorIn':
      settings.editorFontIn();
      break;
    case 'view.zoomEditorOut':
      settings.editorFontOut();
      break;
    case 'view.zoomEditorReset':
      settings.resetEditorFontSize();
      break;
    case 'view.zoomPreviewIn':
      settings.previewFontIn();
      break;
    case 'view.zoomPreviewOut':
      settings.previewFontOut();
      break;
    case 'view.zoomPreviewReset':
      settings.resetPreviewFontSize();
      break;
    case 'palette.open':
    case 'view.cmdPalette':
      paletteOpen.value = true;
      break;
    case 'quickSwitcher.open':
      quickSwitcherOpen.value = true;
      break;
    case 'ragSearch.open':
      ragSearchOpen.value = true;
      break;
    case 'themes.marketplace':
      window.dispatchEvent(new CustomEvent('solomd:open-theme-marketplace'));
      break;
    case 'view.settings':
      settingsOpen.value = true;
      break;
    case 'search.global':
      toggleGlobalSearch();
      break;
    case 'help.markdown':
      helpOpen.value = true;
      break;
    case 'help.about':
      aboutOpen.value = true;
      break;
    case 'help.sponsor':
      sponsorOpen.value = true;
      break;
    // Windows unified title bar — the in-app Edit menu (Toolbar.vue). The
    // native menu used PredefinedMenuItems here; in-app we drive the focused
    // editor directly. `execCommand` covers the Windows editors (plain
    // textarea + contenteditable live blocks); the menubar buttons use
    // `mousedown.prevent` so focus never leaves the editor. (CodeMirror —
    // Vim mode on Windows — keeps its own keyboard-driven undo history.)
    case 'edit.undo':
      document.execCommand('undo');
      break;
    case 'edit.redo':
      document.execCommand('redo');
      break;
    case 'edit.cut':
      document.execCommand('cut');
      break;
    case 'edit.copy':
      document.execCommand('copy');
      break;
    case 'edit.paste':
      // execCommand('paste') is blocked in modern engines; read the clipboard
      // through the Tauri plugin and insert as text at the selection.
      void readClipboardText()
        .then((text) => {
          if (text) document.execCommand('insertText', false, text);
        })
        .catch(() => {});
      break;
    case 'edit.selectAll':
      document.execCommand('selectAll');
      break;
    case 'format.bold':
    case 'format.italic':
    case 'format.underline':
    case 'format.strikethrough':
    case 'format.highlight':
    case 'format.callout':
    case 'format.cjkSpacing':
    case 'format.inlineCode':
    case 'format.code':
    case 'format.link':
    case 'format.image':
    case 'format.comment':
    case 'format.h1':
    case 'format.h2':
    case 'format.h3':
    case 'format.h4':
    case 'format.h5':
    case 'format.h6':
    case 'format.paragraph':
    case 'format.table':
    case 'format.codeBlock':
    case 'format.codeblock':
    case 'format.mathBlock':
    case 'format.mathblock':
    case 'format.math':
    case 'format.inlineMath':
    case 'format.ul':
    case 'format.ol':
    case 'format.task':
      window.dispatchEvent(
        new CustomEvent('solomd:format-action', {
          detail: { action: id.replace('format.', ''), paneId: tiles.focusedPaneId },
        })
      );
      break;
    case 'insert.table':
      window.dispatchEvent(
        new CustomEvent('solomd:format-action', {
          detail: { action: 'table', paneId: tiles.focusedPaneId },
        })
      );
      break;
    case 'insert.quote':
      window.dispatchEvent(
        new CustomEvent('solomd:format-action', {
          detail: { action: 'quote', paneId: tiles.focusedPaneId },
        })
      );
      break;
    case 'view.modeEdit':
      settings.setTripleMode('source');
      break;
    case 'view.modeLiveEdit':
      settings.setTripleMode('edit');
      break;
    case 'view.modeReading':
      settings.setTripleMode('reading');
      break;
    case 'view.modeSplit':
      settings.setViewMode('split');
      break;
    case 'view.toggleSidebar':
      if (isOverlayLayout.value) {
        if (narrowDrawer.value) closeNarrowDrawer();
        else openOverlayLeftDrawer();
      } else {
        settings.toggleLeftSidebar();
      }
      break;
    case 'view.sidebarOutline':
      if (isOverlayLayout.value) {
        openOverlayLeftDrawer('outline');
      } else {
        settings.setLeftSidebarTab('outline');
      }
      break;
    case 'view.sidebarFiles':
      if (isOverlayLayout.value) {
        openOverlayLeftDrawer('files');
      } else {
        settings.setLeftSidebarTab('files');
      }
      break;
    case 'view.sidebarSearch':
      if (isOverlayLayout.value) {
        openOverlayLeftDrawer('files');
      } else {
        settings.setLeftSidebarTab('files');
      }
      nextTick(() => {
        window.dispatchEvent(new CustomEvent('solomd:focus-file-search'));
      });
      break;
    case 'view.toggleSourceMode':
      settings.toggleLivePreview();
      break;
    case 'view.toggleFocusMode':
      settings.toggleFocusMode();
      break;
    case 'view.toggleTypewriter':
      settings.toggleTypewriterMode();
      break;
    case 'view.toggleFullscreen':
      void toggleFullscreen();
      break;
    case 'view.toggleAgentPanel':
    case 'tools.agent':
      if (isOverlayLayout.value) {
        if (isNarrow.value) {
          onOpenMobileAgent();
        } else if (mobileDrawerSide.value === 'right' && showAgentPane.value) {
          closeNarrowDrawer();
        } else {
          settings.showAgentPanel = true;
          settings.rightSidebarHidden = false;
          settings.persist();
          mobileDrawerSide.value = 'right';
        }
      } else {
        settings.toggleAgentPanel();
      }
      break;
    case 'file.exportHtml':
      exporter.exportHtml();
      break;
    case 'file.exportHtmlPlain':
      exporter.exportHtmlPlain();
      break;
    case 'file.exportDocx':
      exporter.exportDocx();
      break;
    case 'file.exportPdfPrint':
      exporter.exportPdfPrint();
      break;
    case 'file.exportPdf':
      exporter.exportPdf();
      break;
    case 'file.exportImage':
      exporter.exportImage();
      break;
    case 'file.exportMarkdown':
      exporter.exportMarkdown();
      break;
    case 'file.exportOdt':
      exporter.exportOdt();
      break;
    case 'file.exportRtf':
      exporter.exportRtf();
      break;
    case 'file.exportEpub':
      exporter.exportEpub();
      break;
    case 'file.exportLatex':
      exporter.exportLatex();
      break;
    case 'file.exportLast':
      exporter.exportLast();
      break;
    case 'file.exportOverwriteLast':
      exporter.exportOverwriteLast();
      break;
    case 'file.exportSettings':
      openSettingsAt('export');
      break;
    case 'file.copyHtml':
      exporter.copyAsHtml();
      break;
    case 'file.copyMarkdown':
      exporter.copyAsMarkdown();
      break;
    case 'file.copyImage':
      exporter.copyAsImage();
      break;
    case 'format.imageNetwork':
      onOpenImageUrlDialog();
      break;
    case 'tools.cjkProofread':
      cjkProofreadOpen.value = true;
      break;
    case 'tools.cmdPalette':
      paletteOpen.value = true;
      break;
    case 'tools.pomodoro':
      window.dispatchEvent(new CustomEvent('solomd:toggle-pomodoro'));
      break;
    case 'tools.pomodoroPip':
      // Same handling as Toolbar.vue's menu entry — the pip-window facade
      // owns the Rust command + webview fallback chain. Fire-and-forget.
      openPipFocusTimer().catch(() => {});
      break;
    default:
      console.warn('unknown menu action', id);
  }
}

function onDomMenuAction(e: Event) {
  const id = (e as CustomEvent<string>).detail;
  if (id) dispatchMenuAction(id);
}

// Window size + position are persisted by tauri-plugin-window-state on the
// Rust side. The plugin clamps restored coordinates to the current monitor
// set, which prevents the "window is off-screen, only taskbar thumbnail
// visible" bug that the old localStorage approach had.
// Remove stale localStorage entry from earlier versions on first run.
try {
  localStorage.removeItem('solomd.window.v1');
} catch {}

// #85 — auto-save dirty tabs when the app window loses focus. Gated on the
// `autoSaveOnBlur` setting (default off) inside autoSaveDirtyTabs().
function onWindowBlur() {
  void files.autoSaveDirtyTabs();
}

onMounted(async () => {
  void loadUserCss();
  // #153 (mobile) — Android's WebView reports env(safe-area-inset-top) as 0
  // under forced edge-to-edge, so the toolbar rendered under the status bar
  // and was untappable. Read the real bar heights natively and inject them as
  // CSS vars (the .app padding uses max(env, var)). Physical px → CSS px via
  // devicePixelRatio. Runs only on Android; failures leave the vars unset (0).
  if (isAndroid()) {
    try {
      const insets = await androidSystemInsets();
      const dpr = window.devicePixelRatio || 1;
      const root = document.documentElement;
      root.style.setProperty('--android-safe-top', `${Math.round((insets.top || 0) / dpr)}px`);
      root.style.setProperty('--android-safe-bottom', `${Math.round((insets.bottom || 0) / dpr)}px`);
    } catch (e) {
      console.warn('android_system_insets failed', e);
    }

    // #148 — restore a previously-opened SAF vault. The tree URI + name are
    // persisted in the workspace store; the OS-level grant is separately
    // persisted (takePersistableUriPermission). If that grant is gone (revoked,
    // or a fresh install), drop the stale vault so the user gets a clean "Open
    // Folder" prompt instead of a tree that errors on every read.
    if (workspace.safTreeUri) {
      try {
        const { safPersistedTrees } = await import('./lib/saf-fs');
        const held = await safPersistedTrees();
        if (!held.includes(workspace.safTreeUri)) {
          workspace.setFolder(null);
        }
      } catch (e) {
        console.warn('SAF vault restore check failed', e);
      }
    }

    // #148 — resolve a SAF folder pick after the system picker returns. The
    // picker is a separate activity that backgrounds our WebView, so the result
    // (onActivityResult → native AtomicReference) can't be awaited inline; we
    // drain it on resume. The 'solomd:saf-picking' flag (set in openFolder)
    // scopes this to an in-flight pick.
    const resolveSafPick = async () => {
      if (!isSafPicking(localStorage)) return;
      const { safResolvePicked } = await import('./lib/saf-fs');
      for (let i = 0; i < 12; i++) {
        let r: Awaited<ReturnType<typeof safResolvePicked>>;
        try {
          r = await safResolvePicked();
        } catch {
          return;
        }
        if (r === 'pending') {
          await new Promise((res) => setTimeout(res, 300));
          continue;
        }
        clearSafPicking(localStorage);
        if (r) {
          workspace.setSafVault(r.treeUri, `saf:${r.rootDocId}`, r.name);
          if (isOverlayLayout.value) {
            openOverlayLeftDrawer('files');
          } else if (!settings.showFileTree) {
            settings.toggleFileTree();
          }
        }
        return; // resolved (folder or cancel)
      }
      // still pending after retries — leave the flag so the next resume retries
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void resolveSafPick();
    });
    void resolveSafPick();
  }

  // #87(3) — if a startup view mode is pinned, force it now (overrides the
  // persisted last-used `viewMode`). Empty/null = resume whatever the user
  // left in, as before.
  // #128 — a pinned "reading" mode with nothing to show (restore-tabs off, or
  // no tabs persisted → just a blank Untitled) lands on a blank reading window,
  // so reading is deferred until there's a real document to read.
  // #144(B) — but the #128 gate must not silently DROP the pin (that made the
  // setting look dead whenever restore-tabs was off: last-used mode always
  // won). Defer instead: apply reading the moment the first readable tab
  // appears (file opened / first text typed), then stop watching.
  if (settings.startupViewMode && settings.startupViewMode !== settings.viewMode) {
    const hasReadable = () =>
      tabs.tabs.some((t) => t.filePath || (t.content && t.content.trim().length > 0));
    if (settings.startupViewMode !== 'reading' || hasReadable()) {
      settings.setViewMode(settings.startupViewMode);
    } else {
      const stop = watch(hasReadable, (ok) => {
        if (!ok) return;
        settings.setViewMode('reading');
        stop();
      });
    }
  }

  window.addEventListener('keydown', onEsc);
  window.addEventListener('wheel', onWheelZoom, { passive: false, capture: true });
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('solomd:open-help', onOpenHelpEvent as EventListener);
  window.addEventListener('solomd:open-global-search', onOpenSearchEvent as EventListener);
  window.addEventListener('solomd:open-cjk-proofread', onOpenCjkProofreadEvent as EventListener);
  window.addEventListener('solomd:open-mobile-agent', onOpenMobileAgent);
  window.addEventListener('solomd:open-mobile-outline', onOpenMobileOutline);
  window.addEventListener('solomd:open-mobile-find', onOpenMobileFind);
  window.addEventListener('solomd:open-right-pane', onOpenRightPane as EventListener);
  window.addEventListener('solomd:open-left-drawer', onOpenLeftDrawer);
  window.addEventListener('solomd:close-drawer', onHandleCloseDrawer);
  window.addEventListener('focusin', onFocusIn);
  window.addEventListener('focusout', onFocusOut);

  // OS file association — an OS-level file-open always belongs in the current
  // window (this window was just spawned for it). Bypass new-window routing.
  if (isTauri()) {
    try {
      unlistenOpened = await listen<string>('solomd://opened-file', async (e) => {
        if (e.payload) await files.openPath(e.payload, { bypassNewWindow: true });
      });
    } catch (err) {
      console.warn('opened-file listener not available', err);
    }
  }

  // #148 / #151 — Android real-folder vault picking wiring.
  window.addEventListener('solomd:android-folder-picker', () => {
    androidPickerOpen.value = true;
  });
  window.addEventListener('solomd:android-request-storage', () => {
    void requestAndroidStorage();
  });
  window.addEventListener('solomd:android-restart-needed', () => {
    androidRestartNeeded.value = true;
  });

  // iOS / Android — tauri-plugin-deep-link delivers incoming files
  // (Files app "Open with…", Mail attachments, AirDrop) as a list of URL
  // strings. file:// URLs point into our app's Documents dir (the OS
  // already copied the file there before launching us, or it's a
  // bookmark into a third-party cloud-folder we asked to open in place).
  if (isTauri() && (isIOS() || isAndroid())) {
    try {
      const { onOpenUrl, getCurrent } = await import('@tauri-apps/plugin-deep-link');
      const handleUrls = async (urls: string[] | null | undefined) => {
        if (!urls) return;
        for (const raw of urls) {
          try {
            // openPath normalizes file:// → path itself (#139); pass raw through.
            await files.openPath(raw, { bypassNewWindow: true });
          } catch (err) {
            console.warn('deep-link openPath failed', raw, err);
          }
        }
      };
      // Live listener — files arriving while the app is already open.
      await onOpenUrl(handleUrls);
      // Initial payload — file that LAUNCHED the app (iOS cold start with
      // tap-on-file from Files / Mail).
      const initial = await getCurrent();
      await handleUrls(initial);
    } catch (err) {
      // Plugin only present on mobile + matching platforms; harmless to
      // skip on macOS/Linux/Windows (those use 'solomd://opened-file' above).
      console.debug('deep-link plugin not active', err);
    }
  }

  if (isTauri()) {
    try {
      const pending = await drainPendingOpens();
      for (const p of pending || []) {
        await files.openPath(p, { bypassNewWindow: true });
      }
    } catch (err) {
      console.warn('drain_pending_opens failed', err);
    }
  }

  // New-window launched via `?path=<encoded>` (used by the "open in new
  // window" setting). Same reasoning as above — bypass the setting.
  let initialPath: string | null = null;
  try {
    const params = new URLSearchParams(window.location.search);
    initialPath = params.get('path');
    if (initialPath) {
      await files.openPath(initialPath, { bypassNewWindow: true });
    }
  } catch {}

  // #103 — stale-registry hygiene, main window only.
  //
  // Nothing in the app re-spawns auxiliary windows on launch (the
  // `windows.ts` banner describing that is aspirational; see the note
  // there). The registry's live job is bookkeeping: entries are added
  // when an aux window opens and removed when it is destroyed, via
  // `solomd://window-destroyed` or the window's own onCloseRequested.
  // A crash can skip both, leaving an entry that nothing will ever
  // clear — so the main window drops them once, at startup.
  //
  // The check is a POSITIVE main-window test, not `!isAuxLabel(...)`:
  // with a negated check, any future window kind that doesn't happen to
  // carry the aux prefix would wipe the whole registry on open. That is
  // exactly what the old `catstep-` label in lib/new-window.ts did.
  if (isTauri() && getCurrentWindow().label === 'main') {
    try {
      windowsStore.reload();
      for (const label of [...windowsStore.auxLabels]) {
        windowsStore.unregister(label);
      }
    } catch (err) {
      console.warn('aux-window registry cleanup failed', err);
    }
  }

  // First-launch welcome tour: only when there are no tabs at all (fresh
  // install or user has cleared session) and we haven't shown it before.
  const isFreshLaunch = tabs.tabs.length === 0 && !settings.welcomeShown;
  if (isFreshLaunch) {
    openWelcomeTour();
    settings.markWelcomeShown();
  } else if (tabs.tabs.length === 0) {
    tabs.newTab();
  }

  // Catstep MD v2: If existing in-memory tabs match tour documents from a previous run,
  // refresh their content to the new Catstep MD tour docs once.
  if (!settings.catstepTourV2Migrated) {
    const zh = settings.language === 'zh';
    const docs = getWelcomeTourDocs(zh);
    for (const d of docs) {
      const existing = tabs.tabs.find(
        (t) => !t.filePath && t.fileName === d.name,
      );
      if (existing) {
        existing.content = d.content;
        existing.savedContent = d.content;
      }
    }
    settings.catstepTourV2Migrated = true;
  }

  // v4.0 first-run agent setup wizard. Fires after the welcome tour on a
  // fresh install — once. Re-openable from Settings → AI ("Run setup
  // wizard again") for users who skipped it. We wait one tick so the
  // welcome tour overlay (if any) shows first. App Store builds skip
  // entirely (Apple 3.1.1 — no AI surface).
  if (!IS_APP_STORE_BUILD && !settings.agentWizardSeen) {
    setTimeout(() => {
      wizardOpen.value = true;
    }, isFreshLaunch ? 800 : 0);
  }
  // Settings → AI's "Run setup wizard again" button asks here. Registered
  // as a named handler (see `onOpenAgentWizard` below) so onBeforeUnmount
  // can detach it — otherwise every HMR remount stacks another listener.
  window.addEventListener('solomd:open-agent-wizard', onOpenAgentWizard);
  window.addEventListener('solomd:open-image-url-dialog', onOpenImageUrlDialog);

  // Initialize tile layout: validate persisted state or create default
  tiles.validate(tabs.tabs);
  if (!tiles.focusedLeaf?.activeTabId && tabs.tabs.length > 0) {
    tiles.initDefault(tabs.tabs[0].id);
  }
  tiles.syncActiveTab();

  // Window close & desktop shell listeners
  if (isTauri()) {
    try {
      await listen('solomd://close-requested', async () => {
        if (updateInteractionLocked.value) return;
        // S08 — the CodeMirror editor syncs doc→tab.content on a 350ms
        // debounce. Clicking ✕ inside that window used to persist (and, with
        // auto-save off, leave on disk) a stale document — the tail of the
        // edit was silently lost. Flush first so the dirty check below and
        // the persisted session both see the last keystroke. While an IME
        // composition is in flight, wait for its commit before deciding which
        // buffers need saving or including them in the persisted session.
        await waitForNoteEditors();
        const dirty = tabs.tabs.filter((t) => t.content !== t.savedContent);
        if (dirty.length > 0) {
          const action = await showUnsavedDialog('window', dirty[0].fileName, dirty.length);
          if (action === 'cancel') return; // stay open, keep editing
          if (action === 'save') {
            // Save every dirty tab, then close. A failure (including a
            // cancelled Save-As on an untitled tab) blocks the close so
            // nothing is discarded behind the user's back.
            for (const tab of dirty) {
              const ok = await files.saveTab(tab, { silent: true });
              if (!ok || tabs.isDirty(tab.id)) return;
            }
          }
          // 'discard' → the dirty content is part of the persisted session
          // (restore brings tabs back with content), so persist + close.
        }
        // F3 follow-up (was TODO): the recovery copies under
        // <workspace>/.solomd/recovery/ now exist — useRecovery snapshots
        // dirty tabs on a 15s beat while they're open, so nothing extra is
        // needed on the close path. The loop risks that deferred the original
        // TODO are closed: the Rust watcher only emits for whitelisted note
        // paths (watcher.rs `watched_files`), the workspace index escalates
        // .md/.markdown/.mdown only (workspace_index.rs scan_into/handle_event),
        // and AutoGit staging skips `.solomd` paths (git_history.rs
        // `skip_workspace_metadata_cb`) with the entry added to the default
        // gitignore.
        try {
          tabs.persist?.();
          tiles.persist();
        } catch (e: any) {
          // tabs.persist rethrows only QuotaExceededError (tiles.persist
          // swallows everything). Block the close and say why — closing now
          // would restore an incomplete session on next launch.
          toasts.warning(t('toast.quotaCloseBlocked'));
          return;
        }
        await forceCloseWindow();
      });
    } catch (err) {
      console.warn('close-requested listener failed', err);
    }

    // #103 — backstop registry cleanup. The destroyed window normally
    // unregisters itself via onCloseRequested, but a webview teardown that
    // skips CloseRequested would leave a stale entry that resurrects on the
    // next launch. Rust emits `solomd://window-destroyed` with the label so
    // any surviving window drops it from the registry.
    try {
      unlistenWindowDestroyed = await listen<string>('solomd://window-destroyed', (e) => {
        if (e.payload && isAuxLabel(e.payload)) windowsStore.unregister(e.payload);
      });
    } catch (err) {
      console.warn('window-destroyed listener not available', err);
    }

    // Native menu bar
    try {
      unlistenMenu = await listen<string>('solomd://menu', (e) => {
        if (e.payload) dispatchMenuAction(e.payload);
      });
    } catch (err) {
      console.warn('menu listener not available', err);
    }

    // Drag-drop file open
    try {
      const webview = getCurrentWebview();
      const IMAGE_DROP_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'tiff']);
      await webview.onDragDropEvent(async (event) => {
        if (event.payload.type === 'drop') {
          for (const path of event.payload.paths) {
            const ext = (path.split('.').pop() || '').toLowerCase();
            if (IMAGE_DROP_EXTS.has(ext)) {
              // An image file dropped onto the editor should be inserted, not
              // run through the markitdown document converter (png/jpg/etc are
              // in useFiles' CONVERT_CLI set). Route it to the focused editor's
              // insertImageFromPath, which copies it into the note's assets dir
              // and inserts a Markdown image link.
              window.dispatchEvent(
                new CustomEvent('solomd:insert-image-path', {
                  detail: { path, paneId: tiles.focusedPaneId },
                }),
              );
              continue;
            }
            // Drop targets this window explicitly — bypass new-window routing.
            await files.openPath(path, { bypassNewWindow: true });
          }
        }
      });
    } catch (e) {
      console.warn('drag-drop not available', e);
    }
  }

  // Windows unified title bar: the in-app menubar (Toolbar.vue) dispatches
  // the same action ids through a DOM event — no Tauri round-trip needed.
  window.addEventListener('solomd:menu-action', onDomMenuAction);

  // Every desktop window supplies its own editor/session guard. Rust also
  // refuses installation while another editor window is still open.
  if (isTauri() && !isIOS()) {
    try {
      const {
        initUpdaterEventListener,
        registerUpdateInstallPreparation,
        configureAutoInstall,
        formatUpdateError,
      } = await import('./lib/check-update');
      const mainWindow = getCurrentWindow().label === 'main';
      if (!isMobile()) {
        disposeUpdatePreparation = registerUpdateInstallPreparation(prepareUpdateInstall);
        disposeAutoInstall = configureAutoInstall({
          enabled: () => mainWindow && settings.autoInstallUpdate,
          onStarting: () => { toasts.info(t('settings.updateInstalling')); },
          onError: (error) => {
            const wasOpen = updateModalOpen.value;
            updateModalOpen.value = true;
            if (!wasOpen) {
              toasts.error(t('settings.installUpdateFailed', { error: formatUpdateError(error) }), 8000,
                () => { updateModalOpen.value = true; });
            }
          },
        });
      }
      await initUpdaterEventListener();
    } catch { /* silent */ }
  }

  // Ensure desktop window is displayed and focused once the view has fully mounted
  try {
    const { getCurrentWindow, currentMonitor, LogicalSize } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    // Guard against startup fullscreen trap (e.g. stale window-state or accidental F11 before closing)
    if (await win.isFullscreen()) {
      await win.setFullscreen(false);
    }
    const isMax = await win.isMaximized();
    if (!isMax) {
      const mon = await currentMonitor();
      if (mon) {
        const outer = await win.outerSize();
        const scale = mon.scaleFactor || 1;
        const curW = Math.round(outer.width / scale);
        const curH = Math.round(outer.height / scale);
        const monW = Math.round(mon.size.width / scale);
        const monH = Math.round(mon.size.height / scale);
        const isOverflowing = curW > monW || curH > monH;
        const isFullscreenLeftover = curW >= monW && curH >= monH - 20;
        const isTooSmallOnLargeDisplay =
          monW >= 1280 && monH >= 800 && (curW < 920 || curH < 620);
        if (isOverflowing || isFullscreenLeftover || isTooSmallOnLargeDisplay) {
          const targetW = Math.max(520, Math.min(1680, Math.round(monW * 0.84)));
          const targetH = Math.max(420, Math.min(1020, Math.round(monH * 0.86)));
          await win.setSize(new LogicalSize(targetW, targetH));
          await win.center();
        }
      }
    }
    await win.show();
    await win.setFocus();
  } catch {}

  // Check for updates in the background after the window is visible and focused
  // so startup rendering is never blocked and any auto-opened UpdateModal appears reliably.
  // Auxiliary windows keep manual update controls, but do not each start
  // their own background download and installation.
  if (isTauri() && !isIOS() && settings.autoCheckUpdate) {
    void (async () => {
      try {
        if (getCurrentWindow().label !== 'main') return;
        const {
          checkForUpdateOnStartup,
          startUpdateDownload,
          resolveMatchedAsset,
        } = await import('./lib/check-update');
        const result = await checkForUpdateOnStartup(true);
        if (result && result.hasUpdate) {
          startupUpdateResult.value = result;
          const toastsStore = (await import('./stores/toasts')).useToastsStore();
          const { useI18n } = await import('./i18n');
          const { t: tr } = useI18n();

          const asset = result.matchedAsset || resolveMatchedAsset(result);
          if (settings.autoDownloadUpdate && asset && !isMobile()) {
            // Notify user that background download is starting
            toastsStore.info(
              tr('settings.updateDownloadingBackground'),
              5000,
              () => { updateModalOpen.value = true; },
            );
            void startUpdateDownload(asset, result.latest || '', result).then(() => {
              // The shared scheduler owns automatic installation and its cancel
              // action. Open the modal so the user sees the ready state / countdown.
              updateModalOpen.value = true;
              toastsStore.success(tr('settings.downloadComplete'), 16000,
                () => { updateModalOpen.value = true; });
            }).catch((err) => {
              if (/download cancelled by user/i.test(String(err))) return;
              console.warn('Background auto-update download failed:', err);
              toastsStore.error(
                tr('settings.downloadFailed'),
                8000,
                () => { updateModalOpen.value = true; },
              );
            });
          } else {
            // Normal mode: auto-open in-app UpdateModal and keep toast shortcut
            updateModalOpen.value = true;
            toastsStore.success(
              tr('settings.updateAvailable', { version: result.latest || '' }),
              12000,
              () => { updateModalOpen.value = true; },
            );
          }
        }
      } catch { /* silent */ }
    })();
  }
});

function onAIRewriteAccept(e: Event) {
  const detail = (e as CustomEvent).detail || {};
  const { from, to, replacement } = detail;
  if (typeof from !== 'number' || typeof to !== 'number' || typeof replacement !== 'string') return;
  // The Editor doesn't expose its EditorView directly, so route through the
  // existing insert-markdown channel — `cm-image-paste`'s insertMarkdown helper
  // replaces the current selection. We piggyback on the same convention.
  const ev = new CustomEvent('solomd:insert-markdown', {
    detail: { snippet: replacement, paneId: tiles.focusedPaneId, replaceFrom: from, replaceTo: to },
  });
  window.dispatchEvent(ev);
}
function onAIRewriteCancel() {
  // No-op for now; AIRewriteOverlay self-closes.
}
function onOpenBases() { workspaceView.value = 'bases'; }
function onCloseBases() { if (workspaceView.value === 'bases') workspaceView.value = null; }
function onOpenInbox() { workspaceView.value = 'inbox'; }
function onCloseInbox() { if (workspaceView.value === 'inbox') workspaceView.value = null; }
// v4.6.1 F2 — type lens content swap. Mutually exclusive with the other
// center-pane overlays (mirrors basesOpen / inboxViewOpen). The open event
// carries which type to focus; we pass it down as a prop so the view is
// ready on mount (the event fired before the component existed).
function onOpenTypeLens(e: Event) {
  const name = (e as CustomEvent).detail?.typeName;
  if (typeof name !== 'string' || !name) return;
  typeLensName.value = name;
  workspaceView.value = 'type';
}
function onCloseTypeLens() { if (workspaceView.value === 'type') workspaceView.value = null; }
// v4.6 F5 — saved-view content swap.
function onOpenView() { workspaceView.value = 'saved'; }
function onCloseView() { if (workspaceView.value === 'saved') workspaceView.value = null; }

async function onWikiOpen(e: Event) {
  const detail = (e as CustomEvent).detail || {};
  const target: string = detail.target || '';
  if (!target) return;
  // #116 — a path-like target (`./sub/foo.md`, `../notes/bar.md`, `dir/x.md`)
  // is a RELATIVE reference, not a bare wiki stem. Resolve it against the
  // active file's directory and open directly — the same logic Preview.vue
  // uses for rendered links. workspaceIndex.resolve() only matches bare
  // stems/titles, so it silently failed for these (the reported bug).
  // #278 — only `./x` and `../x` are relative paths. A bare folder component
  // like [[folder/note]] is an Obsidian-style vault path, not a path relative
  // to the current file, and is resolved by the index's path-suffix match.
  if (/^\.\.?\//.test(target)) {
    const cur = tabs.activeTab?.filePath;
    if (cur) {
      const sep = Math.max(cur.lastIndexOf('/'), cur.lastIndexOf('\\'));
      const dir = sep >= 0 ? cur.slice(0, sep + 1) : '';
      // "./sub/foo.md" → "sub/foo.md"; "../notes/bar.md" is kept so the
      // filesystem normalizes dir + "../…" itself.
      const cleaned = target.startsWith('./') ? target.slice(2) : target;
      try {
        await files.openPath(dir + cleaned, { bypassNewWindow: true });
        return;
      } catch (err) {
        console.warn('[wiki-open] relative openPath failed:', dir + cleaned, err);
        // fall through to stem resolution as a best effort
      }
    }
  }
  const path = await workspaceIndex.resolve(target);
  if (path) {
    await files.openPath(path, { bypassNewWindow: true });
  } else {
    // #278 — the index can miss a folder-style target (a file created since
    // the last scan, or a path the scanner normalized differently). Try it
    // against the workspace root before giving up and creating a draft, so a
    // link to an existing note never silently makes a second empty one.
    if (target.includes('/') && workspace.currentFolder && !workspace.currentFolder.startsWith('saf:')) {
      const base = workspace.currentFolder.replace(/\/$/, '');
      const candidates = /\.md$/i.test(target)
        ? [`${base}/${target}`]
        : [`${base}/${target}.md`, `${base}/${target}`];
      for (const cand of candidates) {
        try {
          await files.openPath(cand, { bypassNewWindow: true });
          return;
        } catch {
          // try the next candidate
        }
      }
    }
    // Unresolved: create a new tab with the wikilink target as filename.
    const fileName = /\.md$/i.test(target) ? target : `${target}.md`;
    const tab = tabs.newTab({ fileName, language: 'markdown' });
    tab.content = `# ${target}\n\n`;
    tabs.activate(tab.id);
  }
}
function onOpenSettingsEvent(e: Event) {
  // Optional `detail.section` lets callers (toolbar AI button, RAG
  // empty state, etc.) deep-link into a specific Settings category.
  const section = (e as CustomEvent).detail?.section ?? null;
  openSettingsAt(section);
}
function onOpenAgentWizard() {
  wizardOpen.value = true;
}

window.addEventListener('solomd:wiki-open', onWikiOpen as EventListener);
window.addEventListener('solomd:ai-rewrite-accept', onAIRewriteAccept as EventListener);
window.addEventListener('solomd:ai-rewrite-cancel', onAIRewriteCancel as EventListener);
window.addEventListener(BASES_OPEN_EVENT, onOpenBases as EventListener);
window.addEventListener(BASES_CLOSE_EVENT, onCloseBases as EventListener);
window.addEventListener(INBOX_OPEN_EVENT, onOpenInbox as EventListener);
window.addEventListener(INBOX_CLOSE_EVENT, onCloseInbox as EventListener);
window.addEventListener(TYPE_LENS_OPEN_EVENT, onOpenTypeLens as EventListener);
window.addEventListener(TYPE_LENS_CLOSE_EVENT, onCloseTypeLens as EventListener);
window.addEventListener(VIEW_OPEN_EVENT, onOpenView as EventListener);
window.addEventListener(VIEW_CLOSE_EVENT, onCloseView as EventListener);
window.addEventListener('solomd:open-settings', onOpenSettingsEvent as EventListener);

onBeforeUnmount(() => {
  disposeAutoInstall?.();
  disposeUpdatePreparation?.();
  unlockUpdateInteraction();
  for (const name of updateBlockedEvents) window.removeEventListener(name, blockUpdateInteraction, true);
  window.removeEventListener('keydown', recordUpdateEditorInput, true);
  window.removeEventListener('beforeinput', recordUpdateEditorInput, true);
  flushPendingPersist();
  window.removeEventListener('beforeunload', flushPendingPersist);
  window.removeEventListener('keydown', onEsc);
  window.removeEventListener('wheel', onWheelZoom, { capture: true } as EventListenerOptions);
  window.removeEventListener('blur', onWindowBlur);
  window.removeEventListener('solomd:open-help', onOpenHelpEvent as EventListener);
  window.removeEventListener('solomd:open-global-search', onOpenSearchEvent as EventListener);
  window.removeEventListener('solomd:open-cjk-proofread', onOpenCjkProofreadEvent as EventListener);
  window.removeEventListener('solomd:open-mobile-agent', onOpenMobileAgent);
  window.removeEventListener('solomd:open-mobile-outline', onOpenMobileOutline);
  window.removeEventListener('solomd:open-mobile-find', onOpenMobileFind);
  window.removeEventListener('solomd:open-right-pane', onOpenRightPane as EventListener);
  window.removeEventListener('solomd:open-left-drawer', onOpenLeftDrawer);
  window.removeEventListener('solomd:close-drawer', onHandleCloseDrawer);
  window.removeEventListener('focusin', onFocusIn);
  window.removeEventListener('focusout', onFocusOut);
  window.removeEventListener('solomd:wiki-open', onWikiOpen as EventListener);
  window.removeEventListener('solomd:ai-rewrite-accept', onAIRewriteAccept as EventListener);
  window.removeEventListener('solomd:ai-rewrite-cancel', onAIRewriteCancel as EventListener);
  window.removeEventListener(BASES_OPEN_EVENT, onOpenBases as EventListener);
  window.removeEventListener(BASES_CLOSE_EVENT, onCloseBases as EventListener);
  window.removeEventListener(INBOX_OPEN_EVENT, onOpenInbox as EventListener);
  window.removeEventListener(INBOX_CLOSE_EVENT, onCloseInbox as EventListener);
  window.removeEventListener(TYPE_LENS_OPEN_EVENT, onOpenTypeLens as EventListener);
  window.removeEventListener(TYPE_LENS_CLOSE_EVENT, onCloseTypeLens as EventListener);
  window.removeEventListener(VIEW_OPEN_EVENT, onOpenView as EventListener);
  window.removeEventListener(VIEW_CLOSE_EVENT, onCloseView as EventListener);
  window.removeEventListener('solomd:open-settings', onOpenSettingsEvent as EventListener);
  window.removeEventListener('solomd:open-agent-wizard', onOpenAgentWizard);
  window.removeEventListener('solomd:open-image-url-dialog', onOpenImageUrlDialog);
  if (unlistenOpened) {
    unlistenOpened();
    unlistenOpened = null;
  }
  if (unlistenMenu) {
    unlistenMenu();
    unlistenMenu = null;
  }
  window.removeEventListener('solomd:menu-action', onDomMenuAction);
  if (unlistenWindowDestroyed) {
    unlistenWindowDestroyed();
    unlistenWindowDestroyed = null;
  }
});

const showOutlinePane = computed(
  () => !!tabs.activeTab?.showOutline && tabs.activeTab?.language === 'markdown'
);
const showBacklinksPane = computed(
  () =>
    settings.showBacklinks &&
    tabs.activeTab?.language === 'markdown' &&
    !!workspace.currentFolder,
);
const showRelationshipsPane = computed(
  () =>
    settings.showRelationships &&
    tabs.activeTab?.language === 'markdown' &&
    !!workspace.currentFolder,
);
const showTagsPane = computed(
  () => settings.showTagsPanel && !!workspace.currentFolder,
);
// Workspace-scoped like Tags: the task list is the vault's, not the note's.
const showTasksPane = computed(
  () => settings.showTasksPanel && !!workspace.currentFolder,
);
// v4.6 F4 — Neighborhood relationship explorer. Markdown-only, needs a folder
// (frontmatter wikilink groups are resolved against the workspace index).
const showNeighborhoodPane = computed(
  () =>
    settings.showNeighborhood &&
    tabs.activeTab?.language === 'markdown' &&
    !!workspace.currentFolder,
);
// v4.6 F2 — Types pane (types-as-lenses). Workspace-scoped like Tags.
const showTypesPane = computed(
  () => settings.showTypesPanel && !!workspace.currentFolder,
);
const showHistoryPane = computed(
  // v4.0.2 — decoupled from autoGitEnabled (#55). Hiding the pane via
  // its × button no longer disables git sync; users can keep snapshots
  // running in the background while reclaiming vertical space.
  () =>
    settings.autoGitEnabled &&
    settings.showHistoryPanel &&
    tabs.activeTab?.language === 'markdown',
);
// v4.6 F1 + Wave 5: Properties inspector — frontmatter editor for the active
// markdown note. Toggled via ⌘⇧I / command palette `view.toggleInspector`.
// Works both in indexed workspaces and in single-note direct YAML mode without
// an open folder.
const showInspectorPane = computed(
  () =>
    settings.showInspector &&
    tabs.activeTab?.language === 'markdown',
);
// v4.0 pillar 1: Agent Panel — workspace-level visibility (not per-tab).
// Toggled via command palette `view.toggleAgentPanel`; persists in settings.
// App Store builds strip the AI/Agent surface entirely (Apple 3.1.1).
const showAgentPane = computed(() => !IS_APP_STORE_BUILD && settings.showAgentPanel);
// v4.0.2 — search is a session-only pane (PR #50). ⌘⇧F toggles searchOpen;
// no setting persisted because users don't want search living in their
// sidebar across launches.
const showSearchPane = computed(() => searchOpen.value);

const showRightSidebar = computed(() => {
  // Master "hide" toggle wins over individual panes — preserves which panes
  // the user had on while still letting them dismiss the whole strip with
  // a single action (toolbar close button / ⌥⌘B / command palette).
  if (settings.rightSidebarHidden) return false;
  return (
    showSearchPane.value ||
    showOutlinePane.value ||
    showBacklinksPane.value ||
    showRelationshipsPane.value ||
    showTagsPane.value ||
    showTasksPane.value ||
    showNeighborhoodPane.value ||
    showTypesPane.value ||
    showHistoryPane.value ||
    showInspectorPane.value ||
    showAgentPane.value
  );
});
// #168 — phone and tablet shell.
const { isNarrow, isTablet, isCompactTablet } = useViewport();

const mobileAgentOpen = ref(false);
const mobileOutlineOpen = ref(false);
const mobileFindOpen = ref(false);
const mobileFindSeed = ref('');
watch([() => tabs.activeId, () => settings.viewMode], () => { mobileFindOpen.value = false; });
const isMobileEditorFocused = ref(false);

async function onOpenMobileDaily() {
  if (narrowDrawer.value) {
    closeNarrowDrawer();
  }
  mobileOutlineOpen.value = false;
  mobileFindOpen.value = false;
  mobileAgentOpen.value = false;
  try {
    if (workspace.currentFolder) {
      await openTodayNote();
    } else {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const existingTab = tabs.tabs.find((t) => t.fileName.startsWith(dateStr));
      if (existingTab) {
        tabs.activeId = existingTab.id;
      } else {
        tabs.newTab({ fileName: `${dateStr}.md`, content: `# ${dateStr}\n\n` });
      }
      toasts.success(t('toast.dailyNoteOpened', { date: dateStr }));
    }
  } catch (err) {
    console.error('Failed to open daily note:', err);
  }
}

function onToolbarSearch() {
  if (isNarrow.value) {
    onOpenMobileFind();
  } else {
    toggleGlobalSearch();
  }
}

function onOpenMobileFiles() {
  mobileOutlineOpen.value = false;
  mobileFindOpen.value = false;
  mobileAgentOpen.value = false;
  if (isOverlayLayout.value) {
    if (mobileDrawerSide.value === 'left') {
      closeNarrowDrawer();
    } else {
      openOverlayLeftDrawer('files');
    }
    return;
  }
  if (settings.showFileTree || settings.showViewsPanel) {
    if (settings.showFileTree) settings.toggleFileTree();
    if (settings.showViewsPanel) settings.toggleViewsPanel();
  } else {
    if (showRightSidebar.value) settings.toggleRightSidebar();
    settings.setLeftSidebarTab('files');
  }
}

function onOpenMobileSearch() {
  if (narrowDrawer.value) {
    closeNarrowDrawer();
  }
  mobileOutlineOpen.value = false;
  mobileFindOpen.value = false;
  mobileAgentOpen.value = false;
  quickSwitcherOpen.value = true;
}

type RightPaneId =
  | 'search'
  | 'outline'
  | 'backlinks'
  | 'relationships'
  | 'tags'
  | 'tasks'
  | 'neighborhood'
  | 'types'
  | 'history'
  | 'inspector'
  | 'agent';

function onOpenRightPane(e: Event) {
  const pane = (e as CustomEvent<{ pane?: RightPaneId }>).detail?.pane;
  if (!pane) return;

  if (isOverlayLayout.value) {
    mobileOutlineOpen.value = false;
    mobileFindOpen.value = false;
    mobileAgentOpen.value = false;
  }

  const vaultDependent: RightPaneId[] = [
    'backlinks',
    'relationships',
    'tags',
    'tasks',
    'neighborhood',
    'types',
  ];

  switch (pane) {
    case 'search':
      searchOpen.value = true;
      break;
    case 'outline':
      if (tabs.activeTab && !tabs.activeTab.showOutline) {
        tabs.toggleOutline(tabs.activeTab.id);
      }
      break;
    case 'backlinks':
      settings.showBacklinks = true;
      break;
    case 'relationships':
      settings.showRelationships = true;
      break;
    case 'tags':
      settings.showTagsPanel = true;
      break;
    case 'tasks':
      settings.showTasksPanel = true;
      break;
    case 'neighborhood':
      settings.showNeighborhood = true;
      break;
    case 'types':
      settings.showTypesPanel = true;
      break;
    case 'history':
      settings.autoGitEnabled = true;
      settings.showHistoryPanel = true;
      break;
    case 'inspector':
      settings.showInspector = true;
      break;
    case 'agent':
      if (!IS_APP_STORE_BUILD) {
        settings.showAgentPanel = true;
      }
      break;
  }

  if (collapsedPanes.value[pane]) {
    collapsedPanes.value = { ...collapsedPanes.value, [pane]: false };
  }
  settings.rightSidebarHidden = false;
  settings.persist();

  if (isOverlayLayout.value) {
    mobileDrawerSide.value = 'right';
  }

  if (vaultDependent.includes(pane) && !workspace.currentFolder) {
    toasts.info(t('toast.openFolderFirst'));
  }
}

function onOpenMobileAgent() {
  mobileOutlineOpen.value = false;
  mobileFindOpen.value = false;
  mobileAgentOpen.value = true;
}

function onOpenMobileOutline() {
  if (narrowDrawer.value) {
    closeNarrowDrawer();
  }
  mobileFindOpen.value = false;
  mobileAgentOpen.value = false;
  mobileOutlineOpen.value = true;
}

function onOpenMobileFind() {
  if (narrowDrawer.value) {
    closeNarrowDrawer();
  }
  mobileOutlineOpen.value = false;
  mobileAgentOpen.value = false;
  if (settings.viewMode === 'reading' || (settings.viewMode === 'preview' && tabs.activeTab?.language === 'markdown')) {
    window.dispatchEvent(new CustomEvent('solomd:preview-search', { detail: { paneId: tiles.focusedPaneId } }));
    return;
  }
  const text = selectionText.value;
  mobileFindSeed.value = text && !text.includes('\n') && text.length <= 60 ? text : '';
  mobileFindOpen.value = true;
}

function onFocusIn(e: FocusEvent) {
  if (!isNarrow.value) return;
  const target = e.target as HTMLElement | null;
  if (!target) return;
  if (
    target.closest('.cm-content') ||
    target.closest('.plain-editor') ||
    target.closest('.cm-editor') ||
    (target.tagName === 'TEXTAREA' && target.closest('.catstep-prose-wrap'))
  ) {
    isMobileEditorFocused.value = true;
  }
}

function onFocusOut(e: FocusEvent) {
  if (!isNarrow.value) return;
  const related = e.relatedTarget as HTMLElement | null;
  if (
    !related ||
    (!related.closest('.cm-content') &&
      !related.closest('.plain-editor') &&
      !related.closest('.cm-editor') &&
      !related.closest('.mobile-accessory-bar') &&
      !related.closest('.mobile-ai-popover'))
  ) {
    setTimeout(() => {
      const active = document.activeElement;
      if (
        !active ||
        (!active.closest('.cm-content') &&
          !active.closest('.plain-editor') &&
          !active.closest('.cm-editor') &&
          !active.closest('.mobile-accessory-bar') &&
          !active.closest('.mobile-ai-popover'))
      ) {
        isMobileEditorFocused.value = false;
      }
    }, 150);
  }
}

const isOverlayLayout = computed(() => isNarrow.value || (isMobile() && (isTablet.value || isCompactTablet.value)));

/**
 * #168 — local overlay drawer state for phones and compact tablets.
 *
 * Decoupled from persisted desktop `localStorage` flags (`showFileTree`,
 * `showViewsPanel`, `rightSidebarHidden`) so narrow viewports always start
 * with the editor unobstructed, multi-iframe previews never fight over shared
 * storage, and closing a drawer closes it in one click without ever popping
 * open the opposite side.
 */
const mobileDrawerSide = ref<'left' | 'right' | null>(null);

watch(isOverlayLayout, () => {
  mobileDrawerSide.value = null;
});

watch(showRightSidebar, (visible) => {
  if (!visible && mobileDrawerSide.value === 'right') {
    mobileDrawerSide.value = null;
  }
});

const narrowDrawer = computed<'left' | 'right' | null>(() => {
  return isOverlayLayout.value ? mobileDrawerSide.value : null;
});

/** Tap outside or close a drawer to put the editor back in one step. */
function closeNarrowDrawer(): void {
  mobileDrawerSide.value = null;
}

function openOverlayLeftDrawer(tab?: 'files' | 'outline'): void {
  mobileOutlineOpen.value = false;
  mobileFindOpen.value = false;
  mobileAgentOpen.value = false;
  if (tab) {
    settings.leftSidebarTab = tab;
  }
  mobileDrawerSide.value = 'left';
}

function onOpenLeftDrawer(e?: Event): void {
  const tab = (e as CustomEvent<{ tab?: 'files' | 'outline' }> | undefined)?.detail?.tab;
  if (isOverlayLayout.value) {
    openOverlayLeftDrawer(tab);
    return;
  }
  if (tab) {
    settings.setLeftSidebarTab(tab);
  } else if (!settings.showFileTree) {
    settings.toggleFileTree();
  }
}

function onSelectLeftSidebarTab(tab: 'files' | 'outline'): void {
  if (isOverlayLayout.value) {
    settings.leftSidebarTab = tab;
    return;
  }
  settings.setLeftSidebarTab(tab);
}

function onHandleCloseDrawer(): void {
  if (isOverlayLayout.value && narrowDrawer.value) {
    closeNarrowDrawer();
  }
}

// v4.0.2 — ordered list of currently-visible right-sidebar panes. Drives
// the v-for that interleaves <RsSplitter> between adjacent panes (#6 / #52).
// Search slots in at the top because users typically want results visible
// while scanning the rest of the sidebar context.
const visibleRsPanes = computed(() => {
  // v4.3.0 issue #57b — order driven by settings.rsPaneOrder so users can
  // drag-reorder. Unknown ids (newly-shipped future panes) get appended at
  // the end so a Catstep MD update doesn't blow away an existing user layout.
  const all: Record<'search' | 'outline' | 'backlinks' | 'relationships' | 'tags' | 'tasks' | 'neighborhood' | 'types' | 'history' | 'inspector' | 'agent', boolean> = {
    search: showSearchPane.value && !(settings.showFileTree && settings.leftSidebarTab === 'search'),
    outline: showOutlinePane.value && !(settings.showFileTree && settings.leftSidebarTab === 'outline'),
    backlinks: showBacklinksPane.value,
    relationships: showRelationshipsPane.value,
    tags: showTagsPane.value,
    tasks: showTasksPane.value,
    neighborhood: showNeighborhoodPane.value,
    types: showTypesPane.value,
    history: showHistoryPane.value,
    inspector: showInspectorPane.value,
    agent: showAgentPane.value,
  };
  const known = ['search', 'outline', 'backlinks', 'relationships', 'tags', 'tasks', 'neighborhood', 'types', 'history', 'inspector', 'agent'] as const;
  const ordered: string[] = [];
  for (const id of settings.rsPaneOrder || []) {
    if (id in all && !ordered.includes(id)) ordered.push(id);
  }
  for (const id of known) {
    if (!ordered.includes(id)) ordered.push(id);
  }
  return ordered
    .filter((id) => all[id as keyof typeof all])
    .map((id) => ({ id: id as 'search' | 'outline' | 'backlinks' | 'relationships' | 'tags' | 'tasks' | 'neighborhood' | 'types' | 'history' | 'inspector' | 'agent' }));
});

// #131 — sidebar pane reordering via the ⋮⋮ grip.
//
// This used HTML5 drag-and-drop (`draggable` + dragstart/dragover/drop), but
// the Tauri webview ships with `dragDropEnabled: true` (the app needs the
// native OS file-drop for "drop a file to open it" + image drop), and that
// native handler swallows in-webview HTML5 DnD — so the grip silently did
// Sidebar visibility / pane composition changes the editor's available
// width. CodeMirror's ResizeObserver may lag for a frame, so dispatch
// solomd:relayout on the next paint and let Editor.vue requestMeasure().
watch(visibleRsPanes, () => {
  nextTick(() => {
    requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('solomd:relayout'));
    });
  });
});

// Collapsible sidebar accordion panes & smooth drag reorder
const collapsedPanes = ref<Record<string, boolean>>({});
function togglePaneCollapse(id: string) {
  collapsedPanes.value = {
    ...collapsedPanes.value,
    [id]: !collapsedPanes.value[id],
  };
}

const draggingPaneId = ref<string | null>(null);
const dragOverPaneId = ref<string | null>(null);
let wasDragging = false;

function onPaneHeaderPointerDown(e: PointerEvent, id: string) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  const el = e.target as HTMLElement | null;
  if (!el) return;
  if (el.closest('button, input, textarea, a, select, [data-no-drag]')) return;
  const isHeader = el.closest(
    'header, .sp__head, .backlinks__head, .tags-panel__head, .history__head, .agent-panel__head, .tasks-panel__head, .inspector__head, .ds-panel__head, .outline__head, .outline__header'
  );
  if (!isHeader) return;

  const startX = e.clientX;
  const startY = e.clientY;
  let isDragging = false;
  wasDragging = false;

  const paneUnder = (x: number, y: number): string | null => {
    const host = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest(
      '[data-rs-pane]',
    ) as HTMLElement | null;
    return host?.getAttribute('data-rs-pane') || null;
  };

  const onMove = (m: PointerEvent) => {
    const dist = Math.hypot(m.clientX - startX, m.clientY - startY);
    if (!isDragging && dist > 6) {
      isDragging = true;
      wasDragging = true;
      draggingPaneId.value = id;
    }
    if (isDragging) {
      const over = paneUnder(m.clientX, m.clientY);
      dragOverPaneId.value = over && over !== id ? over : null;
    }
  };

  const onUp = () => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);

    if (isDragging) {
      const src = draggingPaneId.value;
      const tgt = dragOverPaneId.value;
      draggingPaneId.value = null;
      dragOverPaneId.value = null;
      setTimeout(() => {
        wasDragging = false;
      }, 60);

      if (!src || !tgt || src === tgt) return;
      const order = [...(settings.rsPaneOrder || [])];
      const targetIdx = order.indexOf(tgt);
      if (targetIdx < 0) return;
      settings.moveRsPane(src, targetIdx);
    } else {
      draggingPaneId.value = null;
      dragOverPaneId.value = null;
    }
  };

  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

function onPaneHeaderClick(e: MouseEvent, id: string) {
  if (wasDragging) {
    wasDragging = false;
    return;
  }
  const el = e.target as HTMLElement | null;
  if (!el) return;
  if (el.closest('button, input, textarea, a, select, [data-no-collapse]')) return;
  const isHeader = el.closest(
    'header, .sp__head, .backlinks__head, .tags-panel__head, .history__head, .agent-panel__head, .tasks-panel__head, .inspector__head, .ds-panel__head, .outline__head, .outline__header'
  );
  if (isHeader) {
    togglePaneCollapse(id);
  }
}

// Per-pane height map → inline flex-basis.
function paneStyle(id: string) {
  if (collapsedPanes.value[id]) {
    return { flex: '0 0 34px', height: '34px', minHeight: '34px', maxHeight: '34px', overflow: 'hidden' };
  }
  const h = settings.rightSidebarPaneHeights[id];
  if (h && h > 0) {
    return { flex: `0 0 ${h}px`, height: `${h}px` };
  }
  if (id === 'agent') {
    return { flex: '2.5 1 0', minHeight: '180px' };
  }
  return { flex: '1 1 0', minHeight: '80px' };
}

const sideSidebarStyle = computed(() => {
  if (isNarrow.value) return undefined;
  const w = settings.sideSidebarWidth || (showAgentPane.value ? 440 : 260);
  return {
    width: `${w}px`,
    flexBasis: `${w}px`,
    '--side-sidebar-w': `${w}px`,
  };
});

const isSideSidebarResizing = ref(false);

function onSidebarResize(side: 'left' | 'right', ev: MouseEvent) {
  ev.preventDefault();
  isSideSidebarResizing.value = true;
  const startX = ev.clientX;
  const startW = settings.sideSidebarWidth || (showAgentPane.value ? 440 : 260);
  const onMove = (m: MouseEvent) => {
    const dx = m.clientX - startX;
    // Right sidebar: drag left = wider. Left sidebar: drag right = wider.
    const delta = side === 'right' ? -dx : dx;
    settings.setSideSidebarWidth(startW + delta);
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    isSideSidebarResizing.value = false;
  };
  document.body.style.cursor = 'ew-resize';
  document.body.style.userSelect = 'none';
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

const typoraSidebarStyle = computed(() => {
  if (isNarrow.value) return undefined;
  const w = Math.max(220, settings.fileTreeWidth || 240);
  return {
    width: `${w}px`,
    flexBasis: `${w}px`,
    '--typora-sidebar-w': `${w}px`,
  };
});

function onSidebarTransitionEnd(): void {
  // Let CodeMirror's native ResizeObserver handle viewport re-measurement
  // smoothly without forcing layout thrashing or end-of-transition twitches.
}

const isTyporaSidebarResizing = ref(false);

function onTyporaSidebarResize(ev: MouseEvent) {
  ev.preventDefault();
  isTyporaSidebarResizing.value = true;
  const startX = ev.clientX;
  const startW = settings.fileTreeWidth || 240;
  const onMove = (m: MouseEvent) => {
    const dx = m.clientX - startX;
    settings.setFileTreeWidth(startW + dx);
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    isTyporaSidebarResizing.value = false;
  };
  document.body.style.cursor = 'ew-resize';
  document.body.style.userSelect = 'none';
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}
const workspaceView = ref<'bases' | 'inbox' | 'type' | 'saved' | null>(null);
const typeLensName = ref('');
/**
 * #245 — only let a saved view displace the editor while there is actually a
 * view to show.
 *
 * `ViewNoteList`'s entire template — including its ‹ back button — sits behind
 * `v-if="view"`, and `view` is `savedViews.activeView`, which the store nulls
 * out on reload whenever the active slug no longer exists on disk
 * (savedViews.ts:123). Nothing told `viewOpen` about that, so the content area
 * rendered ViewNoteList (nothing at all) while `TileRoot` stayed suppressed in
 * the `v-else` branch: a blank pane with no way back, surviving every attempt
 * to open a file. Files still opened — the toast fired and the status bar
 * counted the lines — but nothing could draw them. Reported on Android, where
 * a SAF-mounted workspace that can't read `.solomd/views/` hits it easily,
 * though it is not Android-specific.
 */
const savedViewsStore = useSavedViewsStore();
const viewPaneVisible = computed(() => workspaceView.value === 'saved' && !!savedViewsStore.activeView);
const aiHasKey = ref(false);
/**
 * The AI configuration every rewrite request authenticates against. Read from
 * the profile list rather than the flat `settings.aiProvider` / `aiModel` /
 * `aiBaseUrl` mirrors so the provider/model/endpoint in the request always
 * describe the same profile whose id is used as the keychain slot.
 */
const activeAiProfile = computed(
  () => settings.aiProfiles.find((p) => p.id === settings.activeProfileId) ?? null,
);
async function refreshAiHasKey() {
  if (!settings.aiEnabled) { aiHasKey.value = false; return; }
  try {
    // Ask about the profile's own slot first; `provider` is only a legacy
    // fallback for profiles created before keys moved to profile-scoped ids.
    const slot = activeAiProfile.value?.id || settings.aiProvider;
    aiHasKey.value = await aiHasKeyCmd(slot);
    if (!aiHasKey.value && slot !== settings.aiProvider) {
      aiHasKey.value = await aiHasKeyCmd(settings.aiProvider);
    }
  } catch {
    aiHasKey.value = false;
  }
}

onMounted(() => {
  if (isWindowsDesktop()) {
    document.body.classList.add('os-windows');
    document.documentElement.classList.add('os-windows');
  }
  document.body.classList.add('no-collapse-outline');
  document.documentElement.classList.add('no-collapse-outline');
});

watchEffect(() => { void settings.aiEnabled; void settings.aiProvider; void settings.activeProfileId; refreshAiHasKey(); });

const leftSidebarSlideName = ref<'sidebar-tab-left' | 'sidebar-tab-right'>('sidebar-tab-left');
const sidebarGliderStretching = ref(false);
let sidebarGliderTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => settings.leftSidebarTab,
  (next, prev) => {
    if (next === 'outline' && prev !== 'outline') {
      leftSidebarSlideName.value = 'sidebar-tab-left';
    } else if (next !== 'outline' && prev === 'outline') {
      leftSidebarSlideName.value = 'sidebar-tab-right';
    }
    if ((next === 'outline') !== (prev === 'outline')) {
      sidebarGliderStretching.value = false;
      if (sidebarGliderTimer) clearTimeout(sidebarGliderTimer);
      requestAnimationFrame(() => {
        sidebarGliderStretching.value = true;
        sidebarGliderTimer = setTimeout(() => {
          sidebarGliderStretching.value = false;
          sidebarGliderTimer = null;
        }, 380);
      });
    }
  },
);
onBeforeUnmount(() => {
  if (sidebarGliderTimer) {
    clearTimeout(sidebarGliderTimer);
    sidebarGliderTimer = null;
  }
});
</script>

<template>
  <UiPreview v-if="showUiKit" />
  <div
    v-else
    ref="appContentRef"
    class="app"
    :class="{
      'app--reading': settings.viewMode === 'reading',
      'app--mobile': isMobile(),
      'app--narrow': isNarrow,
      'app--overlay': isOverlayLayout,
      'app--drawer-left': narrowDrawer === 'left',
      'app--drawer-right': narrowDrawer === 'right',
      'is-mobile-focused': isNarrow && isMobileEditorFocused,
      'has-app-custom-bg': hasActiveBackground,
      'has-app-texture-bg': hasActiveBackground && settings.bgType === 'texture',
      'has-app-image-bg': hasActiveBackground && settings.bgType === 'image',
    }"
  >
    <!-- Layer 1: GPU Background Canvas (Covers entire application) -->
    <div
      v-if="hasActiveBackground"
      class="catstep-app-bg-canvas"
      :class="bgTextureClass"
      :style="bgCanvasStyle"
    />

    <!--
      Toolbar is always pinned at the top across all modes, hosting the
      dual-mode switcher capsule [ 编辑 | 阅读 ], document info,
      killer feature capsules, and window caption controls.
    -->
    <Toolbar
      :mobile-saving="mobileSavePending"
      :overlay-layout="isOverlayLayout"
      :drawer-open="narrowDrawer !== null"
      @save="saveActiveFromMobile"
      @open-palette="paletteOpen = true"
      @open-settings="(sec?: string) => openSettingsAt(sec)"
      @open-help="helpOpen = true"
      @open-search="onToolbarSearch"
      @open-about="aboutOpen = true"
    />

    <!-- Mobile Floating Find Bar (Safari / Notes style pinned below Toolbar) -->
    <Transition name="find-slide">
      <MobileFindBar
        v-if="isNarrow && mobileFindOpen"
        :initial-query="mobileFindSeed"
        @close="mobileFindOpen = false"
      />
    </Transition>

    <!-- Mobile Top Formatting Bar (Placed below toolbar, completely freeing bottom space) -->
    <Transition name="find-slide">
      <MobileAccessoryBar
        v-if="isNarrow && isMobileEditorFocused && !mobileFindOpen && !mobileAgentOpen"
        @dismiss="isMobileEditorFocused = false"
      />
    </Transition>

    <div class="workspace">
        <!-- #168 — on a phone the side panes float over the editor instead of
             stealing its width; this catches the tap that dismisses them. -->
        <div
          v-if="narrowDrawer"
          class="workspace__scrim"
          aria-hidden="true"
          @click="closeNarrowDrawer"
        />
        <Transition
          name="sidebar-left"
          @after-enter="onSidebarTransitionEnd"
          @after-leave="onSidebarTransitionEnd"
        >
          <div
            v-if="isOverlayLayout ? narrowDrawer === 'left' : (settings.showFileTree || settings.showViewsPanel)"
            id="typora-sidebar"
            :class="[
              'left-stack typora-sidebar pane-sm sidebar no-collapse-outline',
              settings.leftSidebarTab === 'files' ? 'active-tab-files' : '',
              settings.leftSidebarTab === 'outline' ? 'active-tab-outline' : '',
              settings.leftSidebarTab === 'search' ? 'ty-show-search' : '',
              isTyporaSidebarResizing ? 'is-resizing' : '',
            ]"
            :style="typoraSidebarStyle"
          >
            <div
              class="typora-sidebar__resize"
              :class="{ 'is-resizing': isTyporaSidebarResizing }"
              @mousedown="onTyporaSidebarResize"
            />
            <div class="typora-sidebar__header">
              <div class="typora-sidebar__tabs info-panel-tab-wrapper sidebar-tabs">
                <div
                  class="typora-sidebar__tab-glider"
                  :class="{
                    'is-outline': settings.leftSidebarTab === 'outline',
                    'is-stretching-x': sidebarGliderStretching,
                  }"
                  aria-hidden="true"
                >
                  <span class="typora-sidebar__tab-glider-inner" />
                </div>
                <button
                  id="info-panel-tab-file"
                  class="typora-sidebar__tab typora-sidebar__tab--files info-panel-tab"
                  :class="{ active: settings.leftSidebarTab === 'files' || settings.leftSidebarTab === 'search' }"
                  @click="onSelectLeftSidebarTab('files')"
                  :title="t('toolbar.fileTreeTooltip') + ' (Ctrl+Shift+2)'"
                >
                  <span class="info-panel-tab-title typora-sidebar__tab-title">
                    <span class="typora-sidebar__tab-text">{{ t('menubar.file') }}</span>
                  </span>
                </button>
                <button
                  id="info-panel-tab-outline"
                  class="typora-sidebar__tab typora-sidebar__tab--outline info-panel-tab"
                  :class="{ active: settings.leftSidebarTab === 'outline' }"
                  @click="onSelectLeftSidebarTab('outline')"
                  :title="t('menubar.toggleOutline') + ' (Ctrl+Shift+1)'"
                >
                  <span class="info-panel-tab-title typora-sidebar__tab-title">
                    <span class="typora-sidebar__tab-text">{{ t('toolbar.outline') }}</span>
                  </span>
                </button>
              </div>
              <button
                v-if="isOverlayLayout"
                type="button"
                class="typora-sidebar__overlay-close"
                :title="t('mobileUi.closeDrawer')"
                :aria-label="t('mobileUi.closeDrawer')"
                @click="closeNarrowDrawer"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            <div class="typora-sidebar__body">
              <Transition :name="leftSidebarSlideName">
                <div
                  v-if="settings.leftSidebarTab === 'files' || settings.leftSidebarTab === 'search'"
                  key="files"
                  class="typora-sidebar__pane"
                >
                  <FileTree v-if="!settings.showViewsPanel" />
                  <ViewsPanel v-if="settings.showViewsPanel" />
                </div>
                <div
                  v-else-if="settings.leftSidebarTab === 'outline'"
                  key="outline"
                  class="typora-sidebar__pane"
                >
                  <Outline :cursor-line="cursorLine" @goto="onOutlineGoto" />
                </div>
              </Transition>
            </div>
          </div>
        </Transition>
        <Transition
          name="sidebar-left"
          @after-enter="onSidebarTransitionEnd"
          @after-leave="onSidebarTransitionEnd"
        >
          <aside
            v-if="showRightSidebar && settings.outlineSide === 'left' && !isOverlayLayout"
            class="side-sidebar side-sidebar--left"
            :class="{ 'is-resizing': isSideSidebarResizing }"
            :style="sideSidebarStyle"
            @contextmenu.prevent="openSidebarCtx"
          >
          <div
            class="side-sidebar__resize side-sidebar__resize--right"
            :class="{ 'is-resizing': isSideSidebarResizing }"
            @mousedown="onSidebarResize('left', $event)"
          />
          <template v-for="(p, idx) in visibleRsPanes" :key="p.id">
            <RsSplitter v-if="idx > 0 && !collapsedPanes[visibleRsPanes[idx-1].id] && !collapsedPanes[p.id]" :above="visibleRsPanes[idx-1].id" :below="p.id" />
            <div
              :data-rs-pane="p.id"
              :class="[
                'rs-pane-host',
                `rs-pane-host--${p.id}`,
                draggingPaneId === p.id ? 'rs-pane-host--dragging' : '',
                dragOverPaneId === p.id ? 'rs-pane-host--drop-target' : '',
                collapsedPanes[p.id] ? 'rs-pane-host--collapsed' : '',
              ]"
              :style="paneStyle(p.id)"
              @pointerdown="onPaneHeaderPointerDown($event, p.id)"
              @click="onPaneHeaderClick($event, p.id)"
            >
              <GlobalSearch
                v-if="p.id === 'search'"
                :collapsed="!!collapsedPanes['search']"
                :prefill="searchPrefill"
                @toggle-collapse="togglePaneCollapse('search')"
                @close="searchOpen = false"
                @switch-to-rag="onSwitchToRag"
              />
              <Outline
                v-if="p.id === 'outline'"
                :collapsed="!!collapsedPanes['outline']"
                :cursor-line="cursorLine"
                @toggle-collapse="togglePaneCollapse('outline')"
                @goto="onOutlineGoto"
              />
              <BacklinksPanel
                v-if="p.id === 'backlinks'"
                :collapsed="!!collapsedPanes['backlinks']"
                @toggle-collapse="togglePaneCollapse('backlinks')"
                @close="ctxToggle(() => settings.toggleBacklinks())"
              />
              <RelationshipsPanel
                v-if="p.id === 'relationships'"
                :collapsed="!!collapsedPanes['relationships']"
                @toggle-collapse="togglePaneCollapse('relationships')"
                @close="ctxToggle(() => settings.toggleRelationships())"
              />
              <TagsPanel
                v-if="p.id === 'tags'"
                :collapsed="!!collapsedPanes['tags']"
                @toggle-collapse="togglePaneCollapse('tags')"
                @close="ctxToggle(() => settings.toggleTagsPanel())"
                @filter-tag="onFilterTag"
              />
              <TasksPanel
                v-if="p.id === 'tasks'"
                :collapsed="!!collapsedPanes['tasks']"
                @toggle-collapse="togglePaneCollapse('tasks')"
                @close="ctxToggle(() => settings.toggleTasksPanel())"
              />
              <NeighborhoodPanel
                v-if="p.id === 'neighborhood'"
                :collapsed="!!collapsedPanes['neighborhood']"
                @toggle-collapse="togglePaneCollapse('neighborhood')"
                @close="ctxToggle(() => settings.toggleNeighborhood())"
              />
              <TypesPanel
                v-if="p.id === 'types'"
                :collapsed="!!collapsedPanes['types']"
                @toggle-collapse="togglePaneCollapse('types')"
                @close="ctxToggle(() => settings.toggleTypesPanel())"
              />
              <HistoryPanel
                v-if="p.id === 'history'"
                :collapsed="!!collapsedPanes['history']"
                @toggle-collapse="togglePaneCollapse('history')"
                @close="ctxToggle(() => settings.toggleHistoryPanel())"
              />
              <PropertiesInspector
                v-if="p.id === 'inspector'"
                :collapsed="!!collapsedPanes['inspector']"
                @toggle-collapse="togglePaneCollapse('inspector')"
                @close="ctxToggle(() => settings.toggleInspector())"
              />
              <AgentPanel
                v-if="p.id === 'agent'"
                :collapsed="!!collapsedPanes['agent']"
                @toggle-collapse="togglePaneCollapse('agent')"
                @open-settings="(section?: string) => openSettingsAt(section ?? 'integrations')"
                @close="ctxToggle(() => settings.toggleAgentPanel())"
              />
            </div>
          </template>
        </aside>
        </Transition>
        <div class="content" :class="{ 'has-custom-bg': hasActiveBackground }">
          <!-- Prose Writing Area -->
          <div class="catstep-prose-wrap">
            <BasesView v-if="workspaceView === 'bases'" />
            <InboxView v-else-if="workspaceView === 'inbox'" />
            <TypeLensView v-else-if="workspaceView === 'type'" :type-name="typeLensName" />
            <ViewNoteList v-else-if="viewPaneVisible" />
            <ReadingView
              v-else-if="settings.viewMode === 'reading'"
              :cursor-line="cursorLine"
              @cursor="onCursor"
              @goto="onOutlineGoto"
            />
            <TileRoot v-else :node="tiles.root" @cursor="onCursor" @selection="onSelection" />
          </div>
          <StatusBar v-if="!isNarrow" :line="cursorLine" :col="cursorCol" :selection-text="selectionText" />
        </div>
        <Transition
          name="sidebar-right"
          @after-enter="onSidebarTransitionEnd"
          @after-leave="onSidebarTransitionEnd"
        >
          <aside
            v-if="isOverlayLayout ? (narrowDrawer === 'right' && showRightSidebar) : (showRightSidebar && settings.outlineSide !== 'left')"
            class="side-sidebar side-sidebar--right typora-right-drawer"
            :class="{ 'is-resizing': isSideSidebarResizing }"
            :style="sideSidebarStyle"
            @contextmenu.prevent="openSidebarCtx"
          >
          <div
            class="side-sidebar__resize side-sidebar__resize--left"
            :class="{ 'is-resizing': isSideSidebarResizing }"
            @mousedown="onSidebarResize('right', $event)"
          />
          <div v-if="isOverlayLayout" class="side-sidebar__overlay-bar">
            <button
              type="button"
              class="side-sidebar__overlay-close"
              @click="closeNarrowDrawer"
              :aria-label="t('mobileUi.closeDrawer')"
            >
              <span>{{ t('mobileUi.closeDrawer') }}</span>
              <svg class="side-sidebar__overlay-close-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <template v-for="(p, idx) in visibleRsPanes" :key="p.id">
            <RsSplitter v-if="idx > 0 && !collapsedPanes[visibleRsPanes[idx-1].id] && !collapsedPanes[p.id]" :above="visibleRsPanes[idx-1].id" :below="p.id" />
            <div
              :data-rs-pane="p.id"
              :class="[
                'rs-pane-host',
                `rs-pane-host--${p.id}`,
                draggingPaneId === p.id ? 'rs-pane-host--dragging' : '',
                dragOverPaneId === p.id ? 'rs-pane-host--drop-target' : '',
                collapsedPanes[p.id] ? 'rs-pane-host--collapsed' : '',
              ]"
              :style="paneStyle(p.id)"
              @pointerdown="onPaneHeaderPointerDown($event, p.id)"
              @click="onPaneHeaderClick($event, p.id)"
            >
              <GlobalSearch
                v-if="p.id === 'search'"
                :collapsed="!!collapsedPanes['search']"
                :prefill="searchPrefill"
                @toggle-collapse="togglePaneCollapse('search')"
                @close="searchOpen = false"
                @switch-to-rag="onSwitchToRag"
              />
              <Outline
                v-if="p.id === 'outline'"
                :collapsed="!!collapsedPanes['outline']"
                :cursor-line="cursorLine"
                @toggle-collapse="togglePaneCollapse('outline')"
                @goto="onOutlineGoto"
              />
              <BacklinksPanel
                v-if="p.id === 'backlinks'"
                :collapsed="!!collapsedPanes['backlinks']"
                @toggle-collapse="togglePaneCollapse('backlinks')"
                @close="ctxToggle(() => settings.toggleBacklinks())"
              />
              <RelationshipsPanel
                v-if="p.id === 'relationships'"
                :collapsed="!!collapsedPanes['relationships']"
                @toggle-collapse="togglePaneCollapse('relationships')"
                @close="ctxToggle(() => settings.toggleRelationships())"
              />
              <TagsPanel
                v-if="p.id === 'tags'"
                :collapsed="!!collapsedPanes['tags']"
                @toggle-collapse="togglePaneCollapse('tags')"
                @close="ctxToggle(() => settings.toggleTagsPanel())"
                @filter-tag="onFilterTag"
              />
              <TasksPanel
                v-if="p.id === 'tasks'"
                :collapsed="!!collapsedPanes['tasks']"
                @toggle-collapse="togglePaneCollapse('tasks')"
                @close="ctxToggle(() => settings.toggleTasksPanel())"
              />
              <NeighborhoodPanel
                v-if="p.id === 'neighborhood'"
                :collapsed="!!collapsedPanes['neighborhood']"
                @toggle-collapse="togglePaneCollapse('neighborhood')"
                @close="ctxToggle(() => settings.toggleNeighborhood())"
              />
              <TypesPanel
                v-if="p.id === 'types'"
                :collapsed="!!collapsedPanes['types']"
                @toggle-collapse="togglePaneCollapse('types')"
                @close="ctxToggle(() => settings.toggleTypesPanel())"
              />
              <HistoryPanel
                v-if="p.id === 'history'"
                :collapsed="!!collapsedPanes['history']"
                @toggle-collapse="togglePaneCollapse('history')"
                @close="ctxToggle(() => settings.toggleHistoryPanel())"
              />
              <PropertiesInspector
                v-if="p.id === 'inspector'"
                :collapsed="!!collapsedPanes['inspector']"
                @toggle-collapse="togglePaneCollapse('inspector')"
                @close="ctxToggle(() => settings.toggleInspector())"
              />
              <AgentPanel
                v-if="p.id === 'agent'"
                :collapsed="!!collapsedPanes['agent']"
                @toggle-collapse="togglePaneCollapse('agent')"
                @open-settings="(section?: string) => openSettingsAt(section ?? 'integrations')"
                @close="ctxToggle(() => settings.toggleAgentPanel())"
              />
            </div>
          </template>
        </aside>
        </Transition>
      </div>

      <!-- Mobile Bottom Dock (Floating 5-slot aurora dock on mobile < 640px) -->
      <MobileBottomDock
        v-if="isNarrow && !mobileAgentOpen && !mobileFindOpen && !isMobileEditorFocused && !narrowDrawer"
        :is-ai-active="showAgentPane"
        @open-files="onOpenMobileFiles"
        @open-search="onOpenMobileSearch"
        @open-daily="onOpenMobileDaily"
        @open-agent="onOpenMobileAgent"
        @open-settings="openSettingsAt()"
      />

      <!-- Mobile Outline Bottom Sheet (Enhanced with search, snap height, empty actions) -->
      <MobileOutlineSheet
        :open="isNarrow && mobileOutlineOpen"
        :cursor-line="cursorLine"
        @close="mobileOutlineOpen = false"
        @goto="onOutlineGoto"
      />

      <!-- Mobile Standalone AI Agent Fullscreen View (100% full screen page) -->
      <MobileAgentView
        v-if="isNarrow && mobileAgentOpen"
        @close="mobileAgentOpen = false"
        @open-settings="(sec?: string) => openSettingsAt(sec)"
      />

      <!-- Grid editor for the table under the caret. The pane that found the
           table supplies the write-back closure, so this stays pane-agnostic. -->
      <TableEditor
        v-if="tableEditor.session"
        :source="tableEditor.session.source"
        @apply="(md: string) => tableEditor.session?.apply(md)"
        @close="closeTableEditor()"
      />

      <FormulaEditor
        v-if="formulaEditor.session"
        :latex="formulaEditor.session.latex"
        :display="formulaEditor.session.display"
        :labels="formulaEditor.session.labels"
        @apply="(latex: string, display: boolean) => formulaEditor.session?.apply(latex, display)"
        @close="closeFormulaEditor()"
      />

      <!-- v4.3.0 PR #75 — right-click context menu for sidebar pane toggles. -->
      <Teleport to="body">
        <div
          v-if="sidebarCtx"
          class="sidebar-ctx"
          :style="{ left: sidebarCtx.x + 'px', top: sidebarCtx.y + 'px' }"
          @click.stop
        >
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { searchOpen = !searchOpen })">
            <span class="sidebar-ctx__check">{{ searchOpen ? '✓' : '' }}</span>
            {{ t('rsPane.search') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { if (tabs.activeTab) tabs.toggleOutline(tabs.activeTab.id) })">
            <span class="sidebar-ctx__check">{{ showOutlinePane ? '✓' : '' }}</span>
            {{ t('rsPane.outline') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleBacklinks() })">
            <span class="sidebar-ctx__check">{{ settings.showBacklinks ? '✓' : '' }}</span>
            {{ t('rsPane.backlinks') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleRelationships() })">
            <span class="sidebar-ctx__check">{{ settings.showRelationships ? '✓' : '' }}</span>
            {{ t('rsPane.relationships') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleTagsPanel() })">
            <span class="sidebar-ctx__check">{{ settings.showTagsPanel ? '✓' : '' }}</span>
            {{ t('rsPane.tags') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleTasksPanel() })">
            <span class="sidebar-ctx__check">{{ settings.showTasksPanel ? '✓' : '' }}</span>
            {{ t('rsPane.tasks') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleNeighborhood() })">
            <span class="sidebar-ctx__check">{{ settings.showNeighborhood ? '✓' : '' }}</span>
            {{ t('rsPane.neighborhood') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleTypesPanel() })">
            <span class="sidebar-ctx__check">{{ settings.showTypesPanel ? '✓' : '' }}</span>
            {{ t('rsPane.types') }}
          </label>
          <label class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleHistoryPanel() })">
            <span class="sidebar-ctx__check">{{ settings.showHistoryPanel ? '✓' : '' }}</span>
            {{ t('rsPane.history') }}
          </label>
          <label v-if="!IS_APP_STORE_BUILD" class="sidebar-ctx__item" @click="ctxToggle(() => { settings.toggleAgentPanel() })">
            <span class="sidebar-ctx__check">{{ settings.showAgentPanel ? '✓' : '' }}</span>
            {{ t('rsPane.agent') }}
          </label>
        </div>
        <div v-if="sidebarCtx" class="sidebar-ctx__backdrop" @click="closeSidebarCtx" />
      </Teleport>

    <AIRewriteOverlay
      v-if="!IS_APP_STORE_BUILD"
      :enabled="settings.aiEnabled && settings.aiRewriteEnabled"
      :provider="((activeAiProfile?.provider ?? settings.aiProvider) as any)"
      :model="activeAiProfile?.selectedModel || settings.aiModel"
      :base-url="activeAiProfile?.baseUrl || settings.aiBaseUrl"
      :profile-id="activeAiProfile?.id || ''"
      :has-key="aiHasKey"
      :prompt-overrides="settings.agentPromptOverrides"
      @open-settings="(section?: string) => openSettingsAt(section ?? 'integrations')"
    />
    <CommandPalette v-if="paletteOpened" :open="paletteOpen" @close="paletteOpen = false" />
    <QuickSwitcher v-if="quickSwitcherOpened" :open="quickSwitcherOpen" @close="quickSwitcherOpen = false" />
    <SettingsPanel
      v-if="settingsOpened"
      :open="settingsOpen"
      :initial-section="settingsInitialSection"
      @close="settingsOpen = false; settingsInitialSection = null; refreshAiHasKey()"
    />
    <MarkdownHelp v-if="helpOpened" :open="helpOpen" @close="helpOpen = false" />
    <RagSearch
      :open="ragSearchOpen"
      :prefill="ragSearchPrefill"
      @close="ragSearchOpen = false; ragSearchPrefill = undefined"
      @switch-to-global="onSwitchToGlobal"
      @open-settings="() => { ragSearchOpen = false; openSettingsAt('integrations'); }"
    />
    <CjkProofread :open="cjkProofreadOpen" @close="cjkProofreadOpen = false" />
    <AboutDialog
      :open="aboutOpen"
      @close="aboutOpen = false"
      @open-sponsor="aboutOpen = false; sponsorOpen = true"
      @open-settings="aboutOpen = false; openSettingsAt('about')"
    />
    <SponsorModal v-model="sponsorOpen" />
    <UpdateModal v-model="updateModalOpen" :update-info="startupUpdateResult" />
    <Teleport to="body">
      <div v-if="updateInteractionLocked" ref="updateInstallOverlay" class="update-install-lock"
        role="alertdialog" aria-modal="true" :aria-label="t('settings.updateInstalling')" tabindex="-1">
        {{ t('settings.updateInstalling') }}
      </div>
    </Teleport>
    <AgentSetupWizard v-if="!IS_APP_STORE_BUILD" :open="wizardOpen" @close="wizardOpen = false" />
    <UnsavedDialog
      :open="unsavedOpen"
      :mode="unsavedMode"
      :file-name="unsavedFileName"
      :count="unsavedCount"
      @save="onUnsavedAction('save')"
      @discard="onUnsavedAction('discard')"
      @cancel="onUnsavedAction('cancel')"
    />
    <ImageUrlDialog
      :open="imageUrlDialogOpen"
      @confirm="onImageUrlConfirm"
      @cancel="imageUrlDialogOpen = false"
    />
    <SessionRestoreDialog />
    <!-- F3 — crash-recovery prompt (self-mounts via `solomd:recovery-available`). -->
    <RecoveryDialog />
    <!-- v4.6 F5 — saved-view create/edit modal (self-mounts via window events). -->
    <ViewEditorDialog />
    <WhiteboardOverlay />
    <FileChangedDialog
      :open="fileChangedOpen"
      :file-name="fileChangedFileName"
      @reload="onFileChangedAction('reload')"
      @overwrite="onFileChangedAction('overwrite')"
      @cancel="onFileChangedAction('cancel')"
    />
    <Toast />
    <AndroidFolderPicker
      :open="androidPickerOpen"
      :start="workspace.currentFolder ?? undefined"
      @pick="onAndroidFolderPick"
      @close="androidPickerOpen = false"
      @request-permission="androidPickerOpen = false; requestAndroidStorage()"
    />
    <!-- #148 (follow-up) — all-files access granted but not yet effective on
         this process; a restart re-mounts shared storage. -->
    <div v-if="androidRestartNeeded" class="arn-backdrop" role="dialog" aria-modal="true" :aria-label="t('mobileUi.androidRestartTitle')">
      <div class="arn">
        <div class="arn__title">{{ t('mobileUi.androidRestartTitle') }}</div>
        <p class="arn__body">{{ t('mobileUi.androidRestartBody') }}</p>
        <div class="arn__foot">
          <button type="button" class="arn__btn" @click="androidRestartNeeded = false">{{ t('mobileUi.androidRestartLater') }}</button>
          <button type="button" class="arn__btn arn__btn--primary" @click="doAndroidRestart">{{ t('mobileUi.androidRestartNow') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.update-install-lock {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  display: grid;
  place-items: center;
  background: var(--bg);
  color: var(--text);
  cursor: wait;
  outline: none;
}

/* #148 (follow-up) — post-grant restart prompt. */
.arn-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  z-index: var(--z-modal, 2000);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.arn {
  background:
    radial-gradient(ellipse 85% 40% at 50% 0%, color-mix(in srgb, var(--accent) 14%, transparent), transparent 72%),
    color-mix(in srgb, var(--bg-elev, #fff) 90%, var(--bg, #fff));
  color: var(--text, #111);
  border: 1px solid color-mix(in srgb, var(--accent) 24%, var(--border, #ddd));
  border-radius: 18px;
  backdrop-filter: blur(24px) saturate(170%);
  -webkit-backdrop-filter: blur(24px) saturate(170%);
  width: 100%;
  max-width: 380px;
  box-shadow: var(--glass-shadow-pop, 0 18px 44px rgba(0, 0, 0, 0.28));
  padding: 20px 20px 16px;
}
.arn__title { font-weight: 700; font-size: 16px; margin-bottom: 10px; letter-spacing: -0.01em; }
.arn__body { font-size: 13.5px; line-height: 1.6; color: var(--text-muted, #555); margin: 0 0 18px; }
.arn__foot { display: flex; gap: 10px; justify-content: flex-end; }
.arn__btn {
  border: 1px solid var(--border, #ddd);
  background: color-mix(in srgb, var(--bg-hover, #f5f5f5) 85%, transparent);
  border-radius: 10px;
  padding: 9px 16px;
  min-height: 40px;
  cursor: pointer;
  font-size: 13.5px;
  font-weight: 500;
  color: inherit;
  transition: transform 0.12s ease, opacity 0.15s ease;
}
.arn__btn:active { transform: scale(0.97); }
.arn__btn--primary {
  background: var(--accent, #ff9f40);
  color: var(--accent-fg, #fff);
  border-color: color-mix(in srgb, var(--accent) 70%, transparent);
  font-weight: 600;
  box-shadow: 0 4px 14px color-mix(in srgb, var(--accent) 30%, transparent);
}

.app {
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
  /* #125 — 100% (not 100vw/100vh) so the app-wide CSS `zoom` doesn't render
     the root wider/taller than the window (vw/vh ignore zoom). See the matching
     note in main.css on `html, body, #app`. */
  height: 100%;
  width: 100%;
  background: var(--bg);
  color: var(--text);
  /* v4.3.x issue #73 — respect mobile system-bar insets so the toolbar
     doesn't render under the Android status bar (carrier signal / battery
     / clock) and the bottom status bar doesn't overlap the gesture-nav
     bar. `env(safe-area-inset-*)` returns 0 on desktops where the
     property isn't defined, so this is a no-op there.
     #153 (mobile) — Android 15 forces edge-to-edge (targetSdk 36, can't opt
     out), but Android's WebView reports `env(safe-area-inset-top)` as 0, so
     the toolbar rendered UNDER the status bar and was untappable. We read the
     real bar heights natively (android_system_insets) and inject
     `--android-safe-top/bottom`; `max()` uses whichever is larger so iOS (env)
     and Android (native var) both work, and desktop stays 0. */
  padding-top: max(env(safe-area-inset-top, 0px), var(--android-safe-top, 0px));
  padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--android-safe-bottom, 0px));
  padding-left: env(safe-area-inset-left, 0);
  padding-right: env(safe-area-inset-right, 0);
  box-sizing: border-box;
}
.app:not(.has-app-custom-bg)::before {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  background:
    radial-gradient(640px circle at 14% -4%, color-mix(in srgb, var(--accent) 5%, transparent), transparent 46%),
    radial-gradient(560px circle at 88% -2%, color-mix(in srgb, var(--accent) 4%, #8b5cf6) 0%, transparent 44%);
  opacity: 0.7;
}
.workspace {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
  position: relative;
  z-index: 1;
}
/* ============================================================
 * #168 — phone shell.
 *
 * The desktop shell is three columns in a row: file tree | editor |
 * right sidebar. At 390 CSS px that leaves the editor a sliver, which is
 * exactly the reported "所有 UI 都挤到一块了". On a narrow viewport the two
 * side panes stop being columns and float over the editor as drawers, so
 * the editor always has the full width and one tap puts it back.
 *
 * Keyed off `.app--narrow` (see composables/useViewport.ts) rather than a
 * bare media query so the UA-detected phone case and the width case can't
 * drift apart, and so the same layout is reachable on a desktop by making
 * the window narrow — which is how it gets tested.
 * ============================================================ */
.app--overlay .workspace {
  position: relative;
}
.app--overlay .left-stack,
.app--overlay .side-sidebar {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 50;
  width: clamp(240px, 72vw, 310px);
  max-width: 82vw;
  flex: none;
  min-width: 0;
  box-shadow: 6px 0 28px -4px rgba(0, 0, 0, 0.28);
  border-right: 1px solid var(--border);
  border-radius: 0 18px 18px 0;
  overflow: hidden;
  background: var(--bg-elev);
}
.app--overlay .left-stack {
  left: 0;
}
.app--overlay .side-sidebar--right {
  right: 0;
  border-right: none;
  border-left: 1px solid var(--border);
  border-radius: 18px 0 0 18px;
  box-shadow: -6px 0 28px -4px rgba(0, 0, 0, 0.28);
}
.app--overlay .side-sidebar--left {
  left: 0;
}
.side-sidebar__overlay-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 40px;
  min-height: 40px;
  padding: 0 10px;
  background: color-mix(in srgb, var(--bg-elev) 90%, transparent);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.side-sidebar__overlay-close {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-hover);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, transform 0.1s ease;
  -webkit-tap-highlight-color: transparent;
}
.side-sidebar__overlay-close:active {
  background: var(--border);
  color: var(--text);
  transform: scale(0.95);
}
.side-sidebar__overlay-close-icon {
  font-size: 11px;
  line-height: 1;
}
/* The drag-to-resize handles are a mouse affordance and a 8px touch trap. */
.app--overlay .side-sidebar__resize,
.app--overlay .typora-sidebar__resize {
  display: none;
}
/* Touch-friendly tabs in mobile/tablet overlay drawer */
.app--overlay .typora-sidebar__header {
  height: 44px;
  min-height: 44px;
  padding: 0 10px;
  gap: 8px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
}
.app--overlay .typora-sidebar__tabs {
  flex: 1;
  min-width: 0;
  gap: 6px;
  background: transparent;
  border-bottom: none;
}
.typora-sidebar__overlay-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.14s ease, color 0.14s ease, transform 0.1s ease;
  -webkit-tap-highlight-color: transparent;
}
.typora-sidebar__overlay-close:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.typora-sidebar__overlay-close:active {
  background: var(--border);
  color: var(--text);
  transform: scale(0.94);
}
.app--overlay .typora-sidebar__tab {
  height: 32px;
  font-size: 13px;
  border-radius: 8px;
  padding: 0 10px;
  color: var(--text-muted);
}
.app--overlay .typora-sidebar__tab.active {
  background: color-mix(in srgb, var(--accent) 14%, var(--bg-elev));
  color: var(--accent);
  font-weight: 600;
}
.app--overlay .typora-sidebar__tab-close {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  margin-left: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-hover);
  color: var(--text-muted);
  border: none;
  cursor: pointer;
  transition: all 0.12s ease;
}
.app--overlay .typora-sidebar__tab-close:active {
  background: var(--border);
  color: var(--text);
  transform: scale(0.92);
}
.workspace__scrim {
  position: absolute;
  inset: 0;
  z-index: 45;
  background: rgba(0, 0, 0, 0.38);
  border: 0;
  padding: 0;
  cursor: pointer;
  animation: mobileScrimFadeIn 0.2s ease both;
}
@keyframes mobileScrimFadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
/* The editor keeps the full width underneath the drawer. */
.app--overlay .content {
  flex: 1 1 100%;
  min-width: 0;
}
.app--narrow .content {
  padding-bottom: 60px;
}
.app--narrow .statusbar,
.app--narrow .statusbar-dock-host {
  display: none;
}

/* v4.6 F5 — left column stacks the file tree above the Saved Views panel. */
.left-stack {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 0 0 auto;
}
.typora-sidebar__body :deep(.ftree),
.typora-sidebar__body :deep(.outline),
.typora-sidebar__body :deep(.sp) {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  height: 100%;
  width: 100%;
  border-right: none;
}
/* #148 (mobile) — the file tree used to go full-width on a phone so the tree
   and the editor didn't squeeze each other into slivers. #168 replaces that
   with the drawer above: same goal, but the editor stays visible underneath
   and one tap outside returns to it, instead of the tree taking the screen. */
.app--mobile .typora-sidebar__body :deep(.ftree),
.app--mobile .typora-sidebar__body :deep(.outline) {
  width: 100%;
}
.side-sidebar {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 260px;
  flex: 0 0 260px;
  min-width: 200px;
  background: var(--glass-chrome, var(--bg-elev));
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
}
.side-sidebar--left {
  border-right: 1px solid var(--glass-border, var(--border));
}
.side-sidebar--right {
  border-left: 1px solid var(--glass-border, var(--border));
}
/* Drag handle for live-resize. Sits on the inner edge of the sidebar
   (right edge of left sidebar, left edge of right sidebar) as a 5px
   hit zone. v4.0 — agent panel chat needs more width than read-only
   panes. */
.side-sidebar__resize {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 8px;
  cursor: ew-resize;
  z-index: 10;
  background: transparent;
}
.side-sidebar__resize--right {
  right: -4px;
}
.side-sidebar__resize--left {
  left: -4px;
}
.side-sidebar__resize::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 2px;
  border-radius: 1px;
  background: transparent;
  transition: background-color 0.15s ease;
}
.side-sidebar__resize:hover::after {
  background: linear-gradient(180deg, var(--accent), color-mix(in srgb, var(--accent) 55%, #8b5cf6));
  box-shadow: 0 0 8px var(--accent-ring);
}
.side-sidebar__resize.is-resizing::after {
  background: linear-gradient(180deg, var(--accent), color-mix(in srgb, var(--accent) 60%, #8b5cf6));
  box-shadow: 0 0 10px var(--accent-ring);
}
/* v4.3.0 PR #75 — right-click context menu floats over the workspace via
   <Teleport to="body">. Toolbar's master-toggle is the canonical hide
   action; the per-sidebar × close button is gone, since the menu doubles
   as a hide path (uncheck every pane = sidebar auto-hides). */
.sidebar-ctx {
  position: fixed;
  z-index: 9999;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(20px) saturate(170%);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 10px;
  padding: 5px;
  min-width: 164px;
  box-shadow: var(--glass-shadow-pop, 0 6px 20px rgba(0, 0, 0, 0.25)), var(--glass-highlight);
  font-size: 13px;
  user-select: none;
}
.sidebar-ctx__item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 12px;
  text-align: left;
  background: none;
  border: none;
  color: var(--text);
  cursor: pointer;
  font: inherit;
  box-sizing: border-box;
}
.sidebar-ctx__item:hover {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
}
.sidebar-ctx__check {
  display: inline-block;
  width: 16px;
  text-align: center;
  font-size: 12px;
  color: var(--accent);
  flex-shrink: 0;
}
.sidebar-ctx__backdrop {
  position: fixed;
  inset: 0;
  z-index: 9998;
}
/* v4.0.2 — each pane lives inside an .rs-pane-host wrapper so the
   <RsSplitter> can find adjacent panes via [data-rs-pane] and resize
   them. Direct children of .side-sidebar are now: the resize handle,
   .rs-pane-host wrappers, and .rs-splitter elements between them. */
.rs-pane-host {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
}
/* Agent Panel needs vertical room — chat scrollback, tool-call cards,
   compose box. Give it 4× the share Outline/Backlinks/Tags/History get
   when they coexist (so Agent ≈ 50% of sidebar height with all 5 on
   AND no splitter has been touched yet). Once the user drags a
   splitter the inline style overrides this. */
.rs-pane-host--agent {
  flex: 4 1 0;
  min-height: 240px;
}
.rs-pane-host > :deep(*) {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  height: 100%;
}
.rs-pane-host :deep(.outline),
.rs-pane-host :deep(.backlinks),
.rs-pane-host :deep(.rel),
.rs-pane-host :deep(.tags-panel),
.rs-pane-host :deep(.history),
.rs-pane-host :deep(.agent-panel),
.rs-pane-host :deep(.ds-panel),
.rs-pane-host :deep(.tasks-panel),
.rs-pane-host :deep(.inspector),
.rs-pane-host :deep(.sp) {
  width: 100% !important;
  border-left: 0 !important;
  border-right: 0 !important;
}
.rs-pane-host {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  position: relative;
  transition: flex-basis 0.15s ease;
}
.rs-pane-host--collapsed {
  flex: 0 0 34px !important;
  height: 34px !important;
  min-height: 34px !important;
  max-height: 34px !important;
  overflow: hidden !important;
}
.rs-pane-host--collapsed > :deep(*) {
  height: 34px !important;
  min-height: 34px !important;
  max-height: 34px !important;
  overflow: hidden !important;
}
.content {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  position: relative;
}

/* ============================================================
 * Desktop & Mobile Sidebar Slide Transitions (Typora / Native Feel)
 * ============================================================ */
.sidebar-left-enter-active,
.sidebar-left-leave-active {
  transition: margin-left 0.28s var(--ease-liquid, cubic-bezier(0.22, 1, 0.36, 1)), opacity 0.22s ease !important;
  overflow: hidden !important;
  pointer-events: none !important;
}

.sidebar-left-enter-from,
.sidebar-left-leave-to {
  margin-left: calc(-1 * var(--typora-sidebar-w, 240px)) !important;
  opacity: 0;
}

.side-sidebar--left.sidebar-left-enter-from,
.side-sidebar--left.sidebar-left-leave-to {
  margin-left: calc(-1 * var(--side-sidebar-w, 260px)) !important;
  opacity: 0;
}

.sidebar-left-enter-to,
.sidebar-left-leave-from {
  margin-left: 0 !important;
  opacity: 1;
}

.sidebar-right-enter-active,
.sidebar-right-leave-active {
  transition: margin-right 0.28s var(--ease-liquid, cubic-bezier(0.22, 1, 0.36, 1)), opacity 0.22s ease !important;
  overflow: hidden !important;
  pointer-events: none !important;
}

.sidebar-right-enter-from,
.sidebar-right-leave-to {
  margin-right: calc(-1 * var(--side-sidebar-w, 260px)) !important;
  opacity: 0;
}

.sidebar-right-enter-to,
.sidebar-right-leave-from {
  margin-right: 0 !important;
  opacity: 1;
}

/* Mobile/tablet overlay drawer slide overrides */
.app--overlay .sidebar-left-enter-active,
.app--overlay .sidebar-left-leave-active {
  transition: transform 0.24s cubic-bezier(0.16, 1, 0.3, 1),
              opacity 0.2s ease !important;
  animation: none !important;
}
.app--overlay .sidebar-left-enter-from,
.app--overlay .sidebar-left-leave-to {
  transform: translateX(-100%) !important;
  opacity: 0 !important;
  margin-left: 0 !important;
}
.app--overlay .sidebar-left-enter-to,
.app--overlay .sidebar-left-leave-from {
  transform: translateX(0) !important;
  opacity: 1 !important;
  margin-left: 0 !important;
}

.app--overlay .sidebar-right-enter-active,
.app--overlay .sidebar-right-leave-active {
  transition: transform 0.24s cubic-bezier(0.16, 1, 0.3, 1),
              opacity 0.2s ease !important;
  animation: none !important;
}
.app--overlay .sidebar-right-enter-from,
.app--overlay .sidebar-right-leave-to {
  transform: translateX(100%) !important;
  opacity: 0 !important;
  margin-right: 0 !important;
}
.app--overlay .sidebar-right-enter-to,
.app--overlay .sidebar-right-leave-from {
  transform: translateX(0) !important;
  opacity: 1 !important;
  margin-right: 0 !important;
}

/* During drag resizing, eliminate transitions completely for instantaneous response */
.typora-sidebar.is-resizing,
.side-sidebar.is-resizing,
.typora-sidebar__resize.is-resizing,
.side-sidebar__resize.is-resizing {
  transition: none !important;
}

/* Typora-style 3-in-1 Left Sidebar */
.typora-sidebar {
  position: relative;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--glass-border, var(--border));
  background: var(--glass-chrome, var(--bg-elev));
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  min-width: 220px;
  max-width: 600px;
  flex-shrink: 0;
}
.typora-sidebar__resize {
  position: absolute;
  top: 0;
  bottom: 0;
  right: -4px;
  width: 8px;
  cursor: ew-resize;
  z-index: 20;
  background: transparent;
}
.typora-sidebar__resize::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 2px;
  border-radius: 1px;
  background: transparent;
  transition: background-color 0.15s ease;
}
.typora-sidebar__resize:hover::after {
  background: linear-gradient(180deg, var(--accent), color-mix(in srgb, var(--accent) 55%, #8b5cf6));
  box-shadow: 0 0 8px var(--accent-ring);
}
.typora-sidebar__resize.is-resizing::after {
  background: linear-gradient(180deg, var(--accent), color-mix(in srgb, var(--accent) 60%, #8b5cf6));
  box-shadow: 0 0 10px var(--accent-ring);
}
.typora-sidebar__header {
  height: var(--tabbar-h, 36px);
  min-height: var(--tabbar-h, 36px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 10px;
  border-bottom: 1px solid transparent;
  background: transparent;
  white-space: nowrap;
  position: relative;
}
.typora-sidebar__tabs {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 28px;
  padding: 2px;
  background: color-mix(in srgb, var(--text) 5%, transparent);
  border: 1px solid color-mix(in srgb, var(--text) 7%, transparent);
  border-radius: 7px;
  box-sizing: border-box;
  user-select: none;
  min-width: 0;
}
:root[data-theme="dark"] .typora-sidebar__tabs,
body.dark .typora-sidebar__tabs {
  background: rgba(0, 0, 0, 0.28);
  border-color: rgba(255, 255, 255, 0.08);
}
.typora-sidebar__tab-glider {
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 2px;
  width: calc(50% - 2px);
  background: transparent;
  transition: transform 0.34s cubic-bezier(0.34, 1.56, 0.64, 1);
  pointer-events: none;
  z-index: 1;
}
.typora-sidebar__tab-glider-inner {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--bg);
  border-radius: 5px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1), 0 0.5px 1px rgba(0, 0, 0, 0.06);
  transform-origin: center center;
}
:root[data-theme="dark"] .typora-sidebar__tab-glider-inner,
body.dark .typora-sidebar__tab-glider-inner {
  background: var(--bg-elev, #2b303c);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
}
.typora-sidebar__tab-glider.is-outline {
  transform: translateX(100%);
}
@keyframes sidebarJellyX {
  0% { transform: scaleX(1) scaleY(1); }
  38% { transform: scaleX(1.14) scaleY(0.86); }
  72% { transform: scaleX(0.95) scaleY(1.04); }
  100% { transform: scaleX(1) scaleY(1); }
}
.typora-sidebar__tab-glider.is-stretching-x .typora-sidebar__tab-glider-inner {
  animation: sidebarJellyX 0.36s ease-out;
}
@media (prefers-reduced-motion: reduce) {
  .typora-sidebar__tab-glider {
    transition: none;
  }
  .typora-sidebar__tab-glider.is-stretching-x .typora-sidebar__tab-glider-inner {
    animation: none;
  }
}
.typora-sidebar__tab {
  position: relative;
  z-index: 2;
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  border-radius: 5px;
  cursor: pointer;
  background: transparent;
  border: none;
  white-space: nowrap;
  word-break: keep-all;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  transition: color 0.18s ease;
}
.typora-sidebar__tab-title {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
  word-break: keep-all;
  overflow: hidden;
  text-overflow: ellipsis;
}
.typora-sidebar__tab:hover {
  color: var(--text);
}
.typora-sidebar__tab.active {
  color: var(--accent);
  font-weight: 600;
  background: transparent;
  box-shadow: none;
}
.typora-sidebar__body {
  position: relative;
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.typora-sidebar__pane {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.sidebar-tab-left-enter-active,
.sidebar-tab-left-leave-active,
.sidebar-tab-right-enter-active,
.sidebar-tab-right-leave-active {
  transition:
    transform 0.26s var(--ease-liquid, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 0.2s ease;
}
.sidebar-tab-left-leave-active,
.sidebar-tab-right-leave-active {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.sidebar-tab-left-enter-from {
  transform: translateX(18%);
  opacity: 0;
}
.sidebar-tab-left-leave-to {
  transform: translateX(-18%);
  opacity: 0;
}
.sidebar-tab-right-enter-from {
  transform: translateX(-18%);
  opacity: 0;
}
.sidebar-tab-right-leave-to {
  transform: translateX(18%);
  opacity: 0;
}

/* Mobile Floating Find Bar Slide Transition */
.find-slide-enter-active,
.find-slide-leave-active {
  transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.16s ease;
}

.find-slide-enter-from,
.find-slide-leave-to {
  transform: translateY(-100%);
  opacity: 0;
}

/* Hide desktop pane tabs while focused on mobile to maximize editing height and eliminate tab jumping */
.is-mobile-focused :deep(.pane-tabbar) {
  display: none !important;
}

</style>
