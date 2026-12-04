<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Icon from './Icons.vue';
import BrandMark from './BrandMark.vue';
import PomodoroPopover from './PomodoroPopover.vue';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { useTilesStore } from '../stores/tiles';
import { useWorkspaceStore } from '../stores/workspace';
import { getPlainSelection } from '../lib/plain-selection';
import { useFiles } from '../composables/useFiles';
import { useViewport } from '../composables/useViewport';
import { shortcutLabel } from '../lib/keybindings';
import { useExport } from '../composables/useExport';
import { useToastsStore } from '../stores/toasts';
import { cleanAIArtifactsWithReport, formatCleanReport } from '../lib/clean-ai';
import { useI18n } from '../i18n';
import { pickFile } from '../lib/user-pick';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { openPathExternal, setMaxButtonRect } from '../lib/commands';
import { forceWinChromePreview, isAndroid, isIOS, isMacOS, isWindowsDesktop } from '../lib/platform';
import { EditorView } from '@codemirror/view';
import { openPipFocusTimer } from '../lib/pip-window';
import { themeLabels, allThemeLabels, isDarkTheme as checkIsDarkTheme, isValidTheme } from '../lib/themes';
import { NOTE_TEMPLATES } from '../lib/note-templates';
import { useThemesStore, resolveThemeTone } from '../stores/themes';
import type { Theme } from '../types';

const ThemeMarketplace = defineAsyncComponent(() => import('./ThemeMarketplace.vue'));
const MobileActionSheet = defineAsyncComponent(() => import('./MobileActionSheet.vue'));

const { t } = useI18n();

const props = defineProps<{
  mobileSaving?: boolean;
  overlayLayout?: boolean;
  drawerOpen?: boolean;
}>();

const emit = defineEmits<{
  (e: 'save'): void;
  (e: 'open-palette'): void;
  (e: 'open-settings', section?: string): void;
  (e: 'open-help'): void;
  (e: 'open-search'): void;
  (e: 'open-about'): void;
}>();

const tabs = useTabsStore();
const settings = useSettingsStore();
const themesStore = useThemesStore();
const tiles = useTilesStore();
const workspace = useWorkspaceStore();
const files = useFiles();
const exporter = useExport();
const toasts = useToastsStore();

const isZh = computed(() => settings.language?.startsWith('zh') ?? true);
const isDarkTheme = computed(() => checkIsDarkTheme(settings.theme));

const { isNarrow } = useViewport();
const isOverlay = computed(() => props.overlayLayout ?? isNarrow.value);
const isSidebarBtnActive = computed(() =>
  isOverlay.value ? Boolean(props.drawerOpen) : settings.showFileTree,
);

function onToggleSidebarBtn() {
  if (isOverlay.value) {
    if (props.drawerOpen) {
      window.dispatchEvent(new CustomEvent('solomd:close-drawer'));
    } else {
      window.dispatchEvent(new CustomEvent('solomd:open-left-drawer'));
    }
    return;
  }
  settings.toggleLeftSidebar();
}

const isActiveDocStarred = computed(() => workspace.isStarred(tabs.activeTab?.filePath));

function toggleActiveDocStar() {
  const filePath = tabs.activeTab?.filePath;
  if (!filePath) return;
  const starred = workspace.toggleStar(filePath);
  toasts.info(starred ? t('explorer.starredToast') : t('explorer.unstarredToast'));
}

const macChord = isMacOS();
function tip(labelKey: string, actionId: string): string {
  const label = t(labelKey);
  const chord = shortcutLabel(actionId, settings.keybindings, macChord);
  return chord ? `${label} (${chord})` : label;
}

const phoneMoreOpen = ref(false);
const themeMarketplaceOpen = ref(false);
function openThemeMarketplace() {
  themeMarketplaceOpen.value = true;
}
function togglePhoneMore(): void {
  phoneMoreOpen.value = !phoneMoreOpen.value;
}
function onToolbarActivate(e: Event): void {
  if (!phoneMoreOpen.value) return;
  const el = e.target as HTMLElement | null;
  if (el?.closest('[data-phone-more]')) return;
  if (el?.closest('button, [role="menuitem"], a')) phoneMoreOpen.value = false;
}

function onMobileExport(type: 'image' | 'pdf' | 'docx' | 'html') {
  if (type === 'image') exporter.exportImage();
  else if (type === 'pdf') exporter.exportPdfPrint();
  else if (type === 'docx') exporter.exportDocx();
  else if (type === 'html') exporter.exportHtml();
}

function onMobileOutline() {
  window.dispatchEvent(new CustomEvent('solomd:open-mobile-outline'));
}

const isMarkdown = computed(() => tabs.activeTab?.language === 'markdown');

const macTitleBar = isMacOS();
const hasTauriShell = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const winTitleBar =
  (isWindowsDesktop() && hasTauriShell) || (import.meta.env.DEV && forceWinChromePreview());
const customTitleBar = macTitleBar || winTitleBar;
const showInAppMenubar = winTitleBar || !macTitleBar || !hasTauriShell;

function isInteractiveTitleBarTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  return !!node?.closest?.(
    'button, input, select, textarea, a, [contenteditable="true"], .dropdown__menu, [data-no-drag]',
  );
}
function onTitleBarMouseDown(e: MouseEvent) {
  if (!customTitleBar || e.button !== 0 || e.detail > 1) return;
  if (isInteractiveTitleBarTarget(e.target)) return;
  if (!('__TAURI_INTERNALS__' in window)) return;
  void getCurrentWindow().startDragging();
}
function onTitleBarDblClick(e: MouseEvent) {
  if (!customTitleBar) return;
  if (isInteractiveTitleBarTarget(e.target)) return;
  if (!('__TAURI_INTERNALS__' in window)) return;
  void getCurrentWindow().toggleMaximize();
}

function onToolbarWheel(e: WheelEvent) {
  if (e.ctrlKey || e.metaKey || e.deltaY === 0) return;
  const el = e.currentTarget as HTMLElement;
  if (el.scrollWidth <= el.clientWidth) return;
  el.scrollLeft += e.deltaY;
  e.preventDefault();
}

function onOpenCjkProofread() {
  window.dispatchEvent(new CustomEvent('solomd:open-cjk-proofread'));
}

function onCleanAI() {
  const tab = tabs.activeTab;
  if (!tab) {
    toasts.warning(t('toast.noActiveDoc'));
    return;
  }

  // 1. Find active CodeMirror editor and check if user selected text
  const focusedPaneSel = tiles.focusedPaneId
    ? document.querySelector<HTMLElement>(`[data-pane-id="${tiles.focusedPaneId}"] .cm-editor`)
    : null;
  const editors = [
    focusedPaneSel,
    document.querySelector<HTMLElement>('.cm-editor.cm-focused'),
    ...Array.from(document.querySelectorAll<HTMLElement>('.cm-editor')),
  ].filter((e): e is HTMLElement => e != null);

  let targetView: EditorView | null = null;
  let range: { from: number; to: number; text: string } | null = null;

  for (const el of editors) {
    const view = EditorView.findFromDOM(el);
    if (!view) continue;
    const main = view.state.selection.main;
    if (!main.empty) {
      const text = view.state.sliceDoc(main.from, main.to);
      if (text.trim()) {
        targetView = view;
        range = { from: main.from, to: main.to, text };
        break;
      }
    } else if (!targetView) {
      targetView = view;
    }
  }

  const isSelection = !!range;
  const originalText = range ? range.text : tab.content;
  const report = cleanAIArtifactsWithReport(originalText);

  if (report.count === 0 || report.text === originalText) {
    toasts.info(isSelection ? t('toast.noAiSelection') : t('toast.noAi'));
    return;
  }

  // 2. Dispatch changes through CodeMirror (preserves Ctrl+Z undo history)
  if (targetView) {
    if (range) {
      targetView.dispatch({
        changes: { from: range.from, to: range.to, insert: report.text },
      });
    } else {
      targetView.dispatch({
        changes: { from: 0, to: targetView.state.doc.length, insert: report.text },
      });
    }
    targetView.focus();
  } else {
    tabs.setContent(tab.id, report.text);
  }

  // 3. User-facing feedback with precise cleanup summary
  const reportMsg = formatCleanReport(report, isZh.value, isSelection);
  toasts.success(reportMsg);
}

function onAIRewrite() {
  const tab = tabs.activeTab;
  if (!tab) {
    toasts.warning(t('toast.noActiveDoc'));
    return;
  }
  if (!settings.aiEnabled) {
    toasts.info(t('toast.aiRewriteDisabled'));
    window.dispatchEvent(
      new CustomEvent('solomd:open-settings', { detail: { section: 'integrations' } }),
    );
    return;
  }
  const focusedPaneSel = tiles.focusedPaneId
    ? document.querySelector<HTMLElement>(`[data-pane-id="${tiles.focusedPaneId}"] .cm-editor`)
    : null;
  const editors = [
    focusedPaneSel,
    document.querySelector<HTMLElement>('.cm-editor.cm-focused'),
    ...Array.from(document.querySelectorAll<HTMLElement>('.cm-editor')),
  ].filter((e): e is HTMLElement => e != null);
  let picked: { selection: string; from: number; to: number } | null = null;
  for (const el of editors) {
    const view = EditorView.findFromDOM(el);
    if (!view) continue;
    const main = view.state.selection.main;
    if (main.empty) continue;
    const text = view.state.sliceDoc(main.from, main.to);
    if (text.trim()) {
      picked = { selection: text, from: main.from, to: main.to };
      break;
    }
  }
  if (!picked) {
    picked = getPlainSelection();
  }
  if (!picked) {
    const jChord = shortcutLabel('editor.aiRewrite', settings.keybindings, isMacOS()) || '—';
    toasts.info(t('toast.aiRewriteNeedSelection', { chord: jChord }));
    return;
  }
  window.dispatchEvent(
    new CustomEvent('solomd:ai-rewrite-open', { detail: picked }),
  );
}

async function onOpenExternal() {
  const path = tabs.activeTab?.filePath;
  if (!path) {
    toasts.warning(t('toast.openExternalNoFile'));
    return;
  }
  if (isIOS() || isAndroid()) {
    const tab = tabs.activeTab;
    const fileName = path.split(/[\\/]/).pop() ?? 'note.md';
    const content = tab?.content ?? '';
    try {
      if (navigator.share && typeof File === 'function') {
        const mime = fileName.endsWith('.md') || fileName.endsWith('.markdown')
          ? 'text/markdown'
          : 'text/plain';
        const file = new File([content], fileName, { type: mime });
        const data: ShareData = { title: fileName, files: [file] };
        const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
        if (!nav.canShare || nav.canShare(data)) {
          await navigator.share(data);
          return;
        }
      }
      if (navigator.share) {
        await navigator.share({ title: fileName, text: content });
        return;
      }
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === 'AbortError') return;
      toasts.warning(t('toast.shareFailed', { error: String(e) }));
      return;
    }
    toasts.info(t('toast.shareUnsupported'));
    return;
  }
  try {
    // S20 — opener:allow-open-path is gone; the Rust command authorizes the
    // path before the OS default program opens it.
    await openPathExternal(path);
  } catch (e) {
    toasts.warning(t('toast.failedWithReason', { error: String(e) }));
  }
}

const pomoOpen = ref(false);
const menuPos = ref<{ top: number; left?: number; right?: number } | null>(null);
const floatStyle = computed<Record<string, string | number> | undefined>(() => {
  if (!menuPos.value) return undefined;
  const s: Record<string, string | number> = {
    position: 'fixed',
    top: `${menuPos.value.top}px`,
    zIndex: 1000,
  };
  if (menuPos.value.left !== undefined) s.left = `${menuPos.value.left}px`;
  if (menuPos.value.right !== undefined) s.right = `${menuPos.value.right}px`;
  return s;
});

function positionMenuFromButton(btn: HTMLElement | null, align: 'left' | 'right' = 'left') {
  if (!btn) { menuPos.value = null; return; }
  const rect = btn.getBoundingClientRect();
  if (align === 'right') {
    menuPos.value = { top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) };
  } else {
    menuPos.value = { top: rect.bottom + 4, left: Math.min(rect.left, window.innerWidth - 16) };
  }
}

function togglePomo() {
  closeAllDropdowns();
  pomoOpen.value = !pomoOpen.value;
}

function dispatchInsert(snippet: string) {
  window.dispatchEvent(
    new CustomEvent('solomd:insert-markdown', {
      detail: { snippet, paneId: tiles.focusedPaneId },
    })
  );
}

async function pickAndInsertImage() {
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

function openImageUrlDialog() {
  window.dispatchEvent(new CustomEvent('solomd:open-image-url-dialog'));
}

const activeSubmenu = ref<{
  id: string;
  items: MenubarEntry[];
  top: number;
  left: number;
} | null>(null);

let submenuTimer: ReturnType<typeof setTimeout> | null = null;

function closeAllDropdowns() {
  menubarOpen.value = null;
  activeSubmenu.value = null;
  if (submenuTimer) {
    clearTimeout(submenuTimer);
    submenuTimer = null;
  }
}

function onMenuItemMouseEnter(entry: MenubarEntry, e: MouseEvent) {
  if (submenuTimer) {
    clearTimeout(submenuTimer);
    submenuTimer = null;
  }
  if ('children' in entry && entry.children && entry.children.length > 0) {
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    let left = rect.right + 2;
    if (left + 230 > window.innerWidth) {
      left = Math.max(8, rect.left - 230);
    }
    let top = rect.top - 4;
    if (top + 400 > window.innerHeight) {
      top = Math.max(8, window.innerHeight - 410);
    }
    activeSubmenu.value = {
      id: entry.id,
      items: entry.children,
      top,
      left,
    };
  } else {
    submenuTimer = setTimeout(() => {
      activeSubmenu.value = null;
    }, 120);
  }
}

function onSubmenuMouseEnter() {
  if (submenuTimer) {
    clearTimeout(submenuTimer);
    submenuTimer = null;
  }
}

function onSubmenuMouseLeave() {
  submenuTimer = setTimeout(() => {
    activeSubmenu.value = null;
  }, 180);
}

const submenuStyle = computed<Record<string, string | number> | undefined>(() => {
  if (!activeSubmenu.value) return undefined;
  return {
    position: 'fixed',
    top: `${activeSubmenu.value.top}px`,
    left: `${activeSubmenu.value.left}px`,
    zIndex: 1001,
  };
});

// ── Mode Switcher (Edit / Reading / Source + Desktop Split) ──────────────
const isEditing = computed(() => (settings.viewMode === 'liveEdit' || settings.viewMode === 'edit') && settings.livePreview);
const isReading = computed(() => settings.viewMode === 'reading');
const isSource = computed(() => (settings.viewMode === 'edit' && !settings.livePreview) || (settings.viewMode as any) === 'source');
const isSplit = computed(() => settings.viewMode === 'split');
const isEditBtnActive = computed(() => isEditing.value || (isNarrow.value && isSplit.value));

const segmentedControlRef = ref<HTMLElement | null>(null);
const editBtnRef = ref<HTMLElement | null>(null);
const readingBtnRef = ref<HTMLElement | null>(null);
const sourceBtnRef = ref<HTMLElement | null>(null);
const splitBtnRef = ref<HTMLElement | null>(null);

const indicatorReady = ref(false);
const indicatorStretching = ref(false);
let indicatorStretchTimer: ReturnType<typeof setTimeout> | null = null;
const indicatorPos = ref<{ left: number; width: number } | null>(null);

const indicatorStyle = computed(() => {
  if (!indicatorPos.value) return { opacity: 0 };
  return {
    transform: `translateX(${indicatorPos.value.left}px)`,
    width: `${indicatorPos.value.width}px`,
    opacity: 1,
  };
});

function updateIndicator(animate = true) {
  if (!segmentedControlRef.value) return;
  let targetBtn: HTMLElement | null = null;
  if (isSplit.value) {
    targetBtn = isNarrow.value ? editBtnRef.value : splitBtnRef.value;
  } else if (isEditing.value) {
    targetBtn = editBtnRef.value;
  } else if (isReading.value) {
    targetBtn = readingBtnRef.value;
  } else if (isSource.value) {
    targetBtn = sourceBtnRef.value;
  }
  if (!targetBtn) {
    indicatorPos.value = null;
    return;
  }

  const prevLeft = indicatorPos.value?.left;
  const left = targetBtn.offsetLeft;
  const width = targetBtn.offsetWidth;
  indicatorPos.value = { left, width };

  if (!indicatorReady.value) {
    requestAnimationFrame(() => {
      indicatorReady.value = true;
    });
    return;
  }

  if (animate && prevLeft !== undefined && prevLeft !== left) {
    indicatorStretching.value = false;
    if (indicatorStretchTimer) clearTimeout(indicatorStretchTimer);
    requestAnimationFrame(() => {
      indicatorStretching.value = true;
      indicatorStretchTimer = setTimeout(() => {
        indicatorStretching.value = false;
        indicatorStretchTimer = null;
      }, 380);
    });
  }
}

watch(
  [isEditing, isReading, isSource, isSplit, isNarrow, () => settings.viewMode, () => settings.livePreview],
  () => {
    nextTick(() => {
      updateIndicator(true);
    });
  },
  { flush: 'post' },
);

watch(
  () => settings.language,
  () => {
    nextTick(() => {
      updateIndicator(false);
    });
  },
);

watch(isMarkdown, (val) => {
  if (val) {
    nextTick(() => {
      updateIndicator(false);
      if (segmentedControlRef.value && segmentedResizeObserver) {
        segmentedResizeObserver.observe(segmentedControlRef.value);
      }
    });
  }
});

let segmentedResizeObserver: ResizeObserver | null = null;

function onSelectEditMode() {
  settings.setTripleMode('edit');
}

function onSelectReadingMode() {
  settings.setTripleMode('reading');
}

function onSelectSourceMode() {
  settings.setTripleMode('source');
}

function onSelectSplitMode() {
  settings.toggleSplitView();
}

function toggleDayNight() {
  settings.toggleTheme();
}

// ── In-App Typora Menubar ───────────────────────────────────────────────────
type MenubarName = 'file' | 'edit' | 'paragraph' | 'format' | 'view' | 'themes' | 'tools' | 'help';
const menubarNames: MenubarName[] = ['file', 'edit', 'paragraph', 'format', 'view', 'themes', 'tools', 'help'];
const menubarOpen = ref<MenubarName | null>(null);

function menuTitle(name: MenubarName): string {
  return t(`menubar.${name}`);
}

function toggleMenubar(name: MenubarName, e: MouseEvent) {
  const wasOpen = menubarOpen.value === name;
  closeAllDropdowns();
  if (wasOpen) return;
  positionMenuFromButton(e.currentTarget as HTMLElement);
  menubarOpen.value = name;
}

function menubarHover(name: MenubarName, e: MouseEvent) {
  if (menubarOpen.value && menubarOpen.value !== name) {
    activeSubmenu.value = null;
    positionMenuFromButton(e.currentTarget as HTMLElement);
    menubarOpen.value = name;
  }
}

const menubarPill = ref({ left: 0, width: 0, visible: false });
const menubarPillStyle = computed(() => ({
  width: `${menubarPill.value.width}px`,
  transform: `translateX(${menubarPill.value.left}px)`,
  opacity: menubarPill.value.visible ? 1 : 0,
}));

function onMenubarBtnEnter(name: MenubarName, e: MouseEvent) {
  const btn = e.currentTarget as HTMLElement | null;
  if (btn) {
    menubarPill.value = {
      left: btn.offsetLeft,
      width: btn.offsetWidth,
      visible: true,
    };
  }
  menubarHover(name, e);
}

function onMenubarLeave() {
  menubarPill.value = { ...menubarPill.value, visible: false };
}

const isDirty = computed(() => !!tabs.activeTab && tabs.activeTab.content !== tabs.activeTab.savedContent);

const isAiDrawerActive = computed(() => {
  return !settings.rightSidebarHidden && settings.showAgentPanel;
});

function toggleAiDrawer() {
  if (isNarrow.value) {
    window.dispatchEvent(new CustomEvent('solomd:open-mobile-agent'));
    return;
  }
  if (isAiDrawerActive.value) {
    settings.rightSidebarHidden = true;
  } else {
    settings.rightSidebarHidden = false;
    settings.showAgentPanel = true;
    settings.showHistoryPanel = false;
    settings.rightDrawerTab = 'agent';
    if (settings.sideSidebarWidth < 360) {
      settings.sideSidebarWidth = 420;
    }
  }
  settings.persist();
}

function menuAction(id: string) {
  closeAllDropdowns();
  if (id === 'file.new') files.newFile();
  else if (id === 'file.newText') files.newTextFile();
  else if (id === 'file.open') files.openFile();
  else if (id === 'file.openFolder') files.openFolder();
  else if (id === 'file.save') files.saveActive();
  else if (id === 'file.saveAs') files.saveActiveAs();
  else if (id === 'file.openExternal') void onOpenExternal();
  else if (id.startsWith('recent:')) void files.openPath(id.slice(7));
  else if (id === 'file.exportHtml') exporter.exportHtml();
  else if (id === 'file.exportHtmlPlain') exporter.exportHtmlPlain();
  else if (id === 'file.exportDocx') exporter.exportDocx();
  else if (id === 'file.exportPdfPrint' || id === 'file.print') exporter.exportPdfPrint();
  else if (id === 'file.exportPdf') exporter.exportPdf();
  else if (id === 'file.exportImage') exporter.exportImage();
  else if (id === 'file.exportMarkdown') exporter.exportMarkdown();
  else if (id === 'file.exportOdt') exporter.exportOdt();
  else if (id === 'file.exportRtf') exporter.exportRtf();
  else if (id === 'file.exportEpub') exporter.exportEpub();
  else if (id === 'file.exportLatex') exporter.exportLatex();
  else if (id === 'file.exportLast') exporter.exportLast();
  else if (id === 'file.exportOverwriteLast') exporter.exportOverwriteLast();
  else if (id === 'file.exportSettings') emit('open-settings', 'export');
  else if (id === 'file.copyHtml') exporter.copyAsHtml();
  else if (id === 'file.copyMarkdown') exporter.copyAsMarkdown();
  else if (id === 'file.copyImage') exporter.copyAsImage();
  else if (id === 'format.aiRewrite' || id === 'editor.aiRewrite') onAIRewrite();
  else if (id === 'format.cleanAI' || id === 'tools.cleanAI') onCleanAI();
  else if (id === 'format.image') void pickAndInsertImage();
  else if (id === 'format.imageNetwork') openImageUrlDialog();
  else if (id === 'tools.cjkProofread') onOpenCjkProofread();
  else if (id === 'tools.agent') toggleAiDrawer();
  else if (id === 'tools.cmdPalette') emit('open-palette');
  else if (id === 'tools.pomodoro') togglePomo();
  else if (id === 'tools.pomodoroPip') void openPipFocusTimer();
  else if (id === 'view.settings') emit('open-settings');
  else if (id === 'help.markdown') emit('open-help');
  else if (id === 'help.about') emit('open-about');
  else if (id === 'insert.quote') dispatchInsert('> $|$');
  else if (id === 'insert.divider') dispatchInsert('\n---\n');
  else if (id === 'view.limitEditorWidth') {
    settings.toggleLimitEditorWidth();
  }
  else if (id === 'view.toggleTheme') {
    toggleDayNight();
  }
  else if (id === 'themes.openFolder') {
    void themesStore.openThemeFolder();
  }
  else if (id === 'themes.openUserCss') {
    void themesStore.openUserCss();
  }
  else if (id === 'themes.visualSettings') {
    emit('open-settings', 'basics');
  }
  else if (id.startsWith('theme:')) {
    const themeName = id.slice(6) as Theme;
    settings.setActiveCustomThemeId('');
    settings.setCustomCssPath('');
    settings.setTheme(themeName);
  }
  else if (id.startsWith('custom-theme:')) {
    const customId = id.slice(13);
    const found = themesStore.installed.find((t) => t.id === customId);
    if (found) {
      settings.setActiveCustomThemeId(found.id);
      settings.setCustomCssPath(found.path);
      if (isValidTheme(found.id)) {
        settings.setTheme(found.id as Theme);
      } else {
        const matched = themesStore.manifest?.themes?.find((m) => m.id === found.id);
        const tone = found.tone || (matched?.tags?.includes('dark') || matched?.tags?.includes('black') ? 'dark' : undefined) || resolveThemeTone(found);
        settings.setTheme(tone === 'dark' ? 'night' : 'github-light');
      }
    }
  } else if (id === 'themes.marketplace') {
    openThemeMarketplace();
  } else {
    window.dispatchEvent(new CustomEvent('solomd:menu-action', { detail: id }));
  }
}

type MenubarEntry =
  | { id: string; label: string; shortcut?: string; children?: MenubarEntry[] }
  | { sep: true };

const menubarMenus = computed<Record<MenubarName, MenubarEntry[]>>(() => {
  // Helper: look up a menubar.* i18n key for menu item labels.
  const m = (key: string) => t(`menubar.${key}`);
  return {
    file: [
      { id: 'file.new', label: m('newMd'), shortcut: shortcutLabel('file.new', settings.keybindings, macChord) || 'Ctrl+N' },
      { id: 'file.newText', label: m('newText'), shortcut: shortcutLabel('file.newText', settings.keybindings, macChord) || 'Ctrl+Alt+N' },
      { id: 'daily.openToday', label: `📅 ${t('explorer.dailyToday')}`, shortcut: shortcutLabel('daily.openToday', settings.keybindings, macChord) },
      {
        id: 'note.fromTemplate',
        label: `📄 ${t('explorer.newFromTemplate')}`,
        children: NOTE_TEMPLATES.map((tpl) => ({
          id: `note.fromTemplate:${tpl.id}`,
          label: `${tpl.icon} ${t(tpl.labelKey)}`,
        })),
      },
      { sep: true },
      { id: 'file.open', label: m('openFile'), shortcut: shortcutLabel('file.open', settings.keybindings, macChord) || 'Ctrl+O' },
      { id: 'file.openFolder', label: m('openFolder') },
      { id: 'file.import', label: m('importDocs'), shortcut: shortcutLabel('file.import', settings.keybindings, macChord) || 'Ctrl+Alt+O' },
      { id: 'tabs.reopenClosed', label: t('tabs.reopenClosed') },
      { sep: true },
      { id: 'file.save', label: m('save'), shortcut: shortcutLabel('file.save', settings.keybindings, macChord) || 'Ctrl+S' },
      { id: 'file.saveAs', label: m('saveAs'), shortcut: shortcutLabel('file.saveAs', settings.keybindings, macChord) || 'Ctrl+Shift+S' },
      { id: 'file.openExternal', label: m('openExternal'), shortcut: shortcutLabel('file.openExternal', settings.keybindings, macChord) },
      { sep: true },
      {
        id: 'file.export',
        label: m('exportMenu'),
        children: [
          // 1. Web & Image
          { id: 'file.exportPdf', label: m('exportPdf') },
          { id: 'file.exportHtml', label: m('exportHtml') },
          { id: 'file.exportHtmlPlain', label: m('exportHtmlPlain') },
          { id: 'file.exportImage', label: m('exportImage') },
          { sep: true },
          // 2. Document formats
          { id: 'file.exportDocx', label: m('exportDocx') },
          { id: 'file.exportMarkdown', label: m('exportMarkdown') },
          { id: 'file.exportOdt', label: m('exportOdt') },
          { id: 'file.exportRtf', label: m('exportRtf') },
          { id: 'file.exportEpub', label: m('exportEpub') },
          { id: 'file.exportLatex', label: m('exportLatex') },
          { sep: true },
          // 3. Quick actions
          { id: 'file.exportOverwriteLast', label: m('exportOverwriteLast') },
          { id: 'file.exportLast', label: m('exportLast'), shortcut: shortcutLabel('file.exportLast', settings.keybindings, macChord) || 'Ctrl+Shift+E' },
          { sep: true },
          // 4. Settings
          { id: 'file.exportSettings', label: m('exportSettings') },
        ],
      },
      { id: 'file.exportPdfPrint', label: m('exportPdfPrint'), shortcut: shortcutLabel('file.print', settings.keybindings, macChord) || 'Ctrl+P' },
      { sep: true },
      { id: 'file.copyMarkdown', label: m('copyMarkdown') },
      { id: 'file.copyHtml', label: m('copyHtml') },
      { id: 'file.copyImage', label: m('copyImage') },
      { sep: true },
      // C23 — the menu opens Settings, whose chord is settings.open (Mod+,);
      // the old palette.open probe displayed 'Ctrl+,' even when the user
      // rebound or unbound settings.open.
      { id: 'view.settings', label: m('preferences'), shortcut: shortcutLabel('settings.open', settings.keybindings, macChord) },
      { sep: true },
      { id: 'file.exit', label: m('exit'), shortcut: shortcutLabel('file.exit', settings.keybindings, macChord) || 'Alt+F4' },
    ],
    edit: [
      { id: 'edit.undo', label: m('undo'), shortcut: 'Ctrl+Z' },
      { id: 'edit.redo', label: m('redo'), shortcut: 'Ctrl+Y' },
      { sep: true },
      { id: 'edit.cut', label: m('cut'), shortcut: 'Ctrl+X' },
      { id: 'edit.copy', label: m('copy'), shortcut: 'Ctrl+C' },
      { id: 'edit.paste', label: m('paste'), shortcut: 'Ctrl+V' },
      { id: 'edit.selectAll', label: m('selectAll'), shortcut: 'Ctrl+A' },
      { sep: true },
      { id: 'edit.find', label: m('find'), shortcut: 'Ctrl+F' },
      { id: 'edit.replace', label: m('replace'), shortcut: 'Ctrl+H' },
    ],
    paragraph: [
      // C23 — headings follow the rebindable table; a hardcoded 'Ctrl+1'
      // here stayed stale after a rebind (same for everything below).
      { id: 'format.h1', label: m('h1'), shortcut: shortcutLabel('format.h1', settings.keybindings, macChord) },
      { id: 'format.h2', label: m('h2'), shortcut: shortcutLabel('format.h2', settings.keybindings, macChord) },
      { id: 'format.h3', label: m('h3'), shortcut: shortcutLabel('format.h3', settings.keybindings, macChord) },
      { id: 'format.h4', label: m('h4'), shortcut: shortcutLabel('format.h4', settings.keybindings, macChord) },
      { id: 'format.h5', label: m('h5'), shortcut: shortcutLabel('format.h5', settings.keybindings, macChord) },
      { id: 'format.h6', label: m('h6'), shortcut: shortcutLabel('format.h6', settings.keybindings, macChord) },
      { id: 'format.paragraph', label: m('paragraphText'), shortcut: shortcutLabel('format.paragraph', settings.keybindings, macChord) },
      { sep: true },
      { id: 'format.ul', label: m('bulletList'), shortcut: shortcutLabel('format.bulletList', settings.keybindings, macChord) || 'Ctrl+Shift+U' },
      { id: 'format.ol', label: m('numberedList'), shortcut: shortcutLabel('format.orderedList', settings.keybindings, macChord) || 'Ctrl+Shift+O' },
      { id: 'format.task', label: m('taskList'), shortcut: shortcutLabel('format.taskList', settings.keybindings, macChord) || 'Ctrl+Shift+X' },
      { sep: true },
      { id: 'insert.table', label: m('insertTable'), shortcut: shortcutLabel('insert.table', settings.keybindings, macChord) || 'Ctrl+T' },
      { id: 'insert.quote', label: m('blockquote'), shortcut: shortcutLabel('format.quote', settings.keybindings, macChord) || 'Ctrl+Shift+Q' },
      { id: 'format.codeblock', label: m('codeBlock'), shortcut: shortcutLabel('insert.codeBlock', settings.keybindings, macChord) || 'Ctrl+Shift+K' },
      { id: 'format.mathblock', label: m('mathBlock'), shortcut: shortcutLabel('insert.mathBlock', settings.keybindings, macChord) || 'Ctrl+Shift+M' },
      { id: 'insert.divider', label: m('horizontalRule') },
    ],
    format: [
      { id: 'format.bold', label: m('bold'), shortcut: shortcutLabel('format.bold', settings.keybindings, macChord) || 'Ctrl+B' },
      { id: 'format.italic', label: m('italic'), shortcut: shortcutLabel('format.italic', settings.keybindings, macChord) || 'Ctrl+I' },
      { id: 'format.underline', label: m('underline'), shortcut: shortcutLabel('format.underline', settings.keybindings, macChord) || 'Ctrl+U' },
      { id: 'format.strikethrough', label: m('strikethrough'), shortcut: shortcutLabel('format.strikethrough', settings.keybindings, macChord) || 'Alt+Shift+5' },
      { id: 'format.highlight', label: `==${t('bubble.highlight')}==` },
      { id: 'format.callout', label: t('bubble.callout') },
      { id: 'format.cjkSpacing', label: t('bubble.cjkSpace') },
      { id: 'format.code', label: m('inlineCode'), shortcut: shortcutLabel('format.code', settings.keybindings, macChord) || 'Ctrl+`' },
      { id: 'format.math', label: m('inlineMath'), shortcut: shortcutLabel('format.inlineMath', settings.keybindings, macChord) || 'Ctrl+Shift+M' },
      { sep: true },
      { id: 'format.link', label: m('insertLink'), shortcut: shortcutLabel('format.link', settings.keybindings, macChord) || 'Ctrl+K' },
      { id: 'format.image', label: m('insertImage'), shortcut: shortcutLabel('format.image', settings.keybindings, macChord) || 'Ctrl+Shift+I' },
      { id: 'format.imageNetwork', label: m('insertWebImage') },
      { sep: true },
      // C12 — show the user's actual `editor.aiRewrite` chord; the old
      // hard-coded 'Ctrl+J' was never the binding (Mod+Alt+J) and stayed
      // stale after a rebind. Unbound → empty → no shortcut rendered.
      { id: 'format.aiRewrite', label: m('aiRewrite'), shortcut: shortcutLabel('editor.aiRewrite', settings.keybindings, macChord) },
    ],
    view: [
      { id: 'view.modeLiveEdit', label: m('editMode') },
      // C23 — reading mode's chord is the rebindable view.toggleReading.
      { id: 'view.modeReading', label: m('readingMode'), shortcut: shortcutLabel('view.toggleReading', settings.keybindings, macChord) },
      { id: 'view.modeEdit', label: m('sourceMode') },
      { id: 'view.modeSplit', label: m('splitView') },
      { sep: true },
      // C23 — these two were hardcoded AND swapped (files showed the outline's
      // Ctrl+Shift+1 and vice versa); the labels now follow the real bindings.
      { id: 'view.sidebarFiles', label: m('fileTreeSidebar'), shortcut: shortcutLabel('view.sidebarFiles', settings.keybindings, macChord) },
      { id: 'view.sidebarOutline', label: m('docOutline'), shortcut: shortcutLabel('view.sidebarOutline', settings.keybindings, macChord) },
      { id: 'view.sidebarSearch', label: m('globalSearchMenu'), shortcut: shortcutLabel('view.sidebarSearch', settings.keybindings, macChord) || 'Ctrl+Shift+3' },
      { sep: true },
      { id: 'view.toggleSourceMode', label: m('toggleSourceMode'), shortcut: shortcutLabel('view.toggleSourceMode', settings.keybindings, macChord) || 'Ctrl+/' },
      { id: 'view.toggleFocusMode', label: m('focusMode'), shortcut: 'F8' },
      { id: 'view.toggleTypewriter', label: m('typewriterMode'), shortcut: 'F9' },
      { id: 'view.toggleFullscreen', label: m('fullscreen'), shortcut: 'F11' },
      {
        id: 'view.limitEditorWidth',
        label: (settings.limitEditorWidth ? '✓  ' : '    ') + m('limitEditorWidth'),
      },
      { sep: true },
      { id: 'view.toggleTheme', label: m('toggleTheme') },
      { sep: true },
      { id: 'view.zoomUiIn', label: t('menubar.uiZoomIn'), shortcut: 'Ctrl+=' },
      { id: 'view.zoomUiOut', label: t('menubar.uiZoomOut'), shortcut: 'Ctrl+-' },
      { id: 'view.zoomUiReset', label: t('menubar.uiZoomReset'), shortcut: 'Ctrl+Alt+0' },
    ],
    themes: [
      // 官方默认基石主题 (猫步晴白 & 猫步玄夜)
      ...themeLabels.map((th) => ({
        id: `theme:${th.value}`,
        label: (!settings.activeCustomThemeId && settings.theme === th.value ? '✓  ' : '    ') + th.label,
      })),
      // 兼容回退：若当前正使用未在官方两款中的内置预设，也展示其标签
      ...(!settings.activeCustomThemeId && !themeLabels.some((d) => d.value === settings.theme) && allThemeLabels.some((a) => a.value === settings.theme)
        ? [
            { sep: true as const },
            {
              id: `theme:${settings.theme}`,
              label: '✓  ' + (allThemeLabels.find((a) => a.value === settings.theme)?.label || settings.theme),
            },
          ]
        : []),
      // 用户从主题市场安装的主题
      ...(themesStore.installed.length > 0
        ? [
            { sep: true as const },
            ...themesStore.installed.map((th) => {
              const matched = themesStore.manifest?.themes?.find((m) => m.id === th.id);
              const displayName = matched?.name || th.name || th.id;
              return {
                id: `custom-theme:${th.id}`,
                label:
                  (settings.activeCustomThemeId === th.id ? '✓  ' : '    ') +
                  displayName,
              };
            }),
          ]
        : []),
      { sep: true as const },
      { id: 'themes.marketplace', label: t('themes.browseBtn') },
    ],
    tools: [
      { id: 'tools.agent', label: m('aiAgent'), shortcut: 'Ctrl+J / Ctrl+Shift+A' },
      { id: 'tools.cjkProofread', label: m('cjkProofread'), shortcut: 'F6' },
      { id: 'tools.cleanAI', label: m('cleanAI') },
      { id: 'tools.cmdPalette', label: m('cmdPalette'), shortcut: shortcutLabel('palette.open', settings.keybindings, macChord) || 'Ctrl+Shift+P' },
      { id: 'tools.pomodoro', label: m('pomodoro') },
    ],
    help: [
      { id: 'help.markdown', label: m('mdHelp'), shortcut: shortcutLabel('help.markdown', settings.keybindings, macChord) || 'F1' },
      { sep: true },
      { id: 'help.about', label: m('about') },
    ],
  };
});

const toolbarRef = ref<HTMLElement | null>(null);

// ── Windows Caption Controls ────────────────────────────────────────────────
const isMaximized = ref(false);
const maxBtnHover = ref(false);
const maxBtnRef = ref<HTMLElement | null>(null);
let unlistenWinChrome: UnlistenFn[] = [];
function winMinimize() {
  if (hasTauriShell) void getCurrentWindow().minimize();
}
function winToggleMax() {
  if (hasTauriShell) void getCurrentWindow().toggleMaximize();
}
function winClose() {
  if (hasTauriShell) void getCurrentWindow().close();
}
async function refreshMaximized() {
  if (!hasTauriShell) return;
  try {
    isMaximized.value = await getCurrentWindow().isMaximized();
  } catch {
    /* not fatal */
  }
}
let rectRaf = 0;
function reportMaxBtnRect() {
  if (!winTitleBar || !hasTauriShell || !isWindowsDesktop()) return;
  if (getCurrentWindow().label !== 'main') return;
  cancelAnimationFrame(rectRaf);
  rectRaf = requestAnimationFrame(() => {
    const scale = window.devicePixelRatio || 1;
    const r = maxBtnRef.value?.getBoundingClientRect();
    void setMaxButtonRect(r && r.width > 0
      ? { x: r.left, y: r.top, w: r.width, h: r.height, scale }
      : { x: 0, y: 0, w: 0, h: 0, scale });
  });
}

onMounted(async () => {
  if (!winTitleBar || !hasTauriShell) return;
  await refreshMaximized();
  reportMaxBtnRect();
  window.addEventListener('resize', reportMaxBtnRect);
  try {
    unlistenWinChrome.push(
      await getCurrentWindow().onResized(() => {
        void refreshMaximized();
        reportMaxBtnRect();
      }),
    );
    unlistenWinChrome.push(
      await listen<boolean>('solomd://maxbtn-hover', (e) => {
        maxBtnHover.value = !!e.payload;
      }),
    );
  } catch {
    /* browser dev preview */
  }
});

onBeforeUnmount(() => {
  if (!winTitleBar) return;
  window.removeEventListener('resize', reportMaxBtnRect);
  for (const un of unlistenWinChrome) un();
  unlistenWinChrome = [];
  if (hasTauriShell && isWindowsDesktop()) {
    void setMaxButtonRect({ x: 0, y: 0, w: 0, h: 0, scale: 1 });
  }
});

function onDocClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (target && (target.closest('.dropdown') || target.closest('.dropdown__menu') || target.closest('.menubar') || target.closest('.theme-picker-wrapper'))) return;
  closeAllDropdowns();
}
function onViewportChange() {
  closeAllDropdowns();
}
function onScrollAnywhere(e: Event) {
  const t = e.target as Node | null;
  if (t && t !== document && toolbarRef.value && !toolbarRef.value.contains(t)) return;
  closeAllDropdowns();
}

function onTogglePomodoroEvent() {
  togglePomo();
}
function onOpenPomodoroEvent() {
  pomoOpen.value = true;
}

onMounted(() => {
  void themesStore.refreshInstalled();
  if (!themesStore.manifest) {
    void themesStore.loadManifest();
  }
  document.addEventListener('click', onDocClick, true);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onScrollAnywhere, true);
  window.addEventListener('solomd:toggle-pomodoro', onTogglePomodoroEvent);
  window.addEventListener('solomd:open-pomodoro', onOpenPomodoroEvent);
  window.addEventListener('solomd:open-theme-marketplace', openThemeMarketplace);

  nextTick(() => {
    updateIndicator(false);
    if (segmentedControlRef.value && typeof ResizeObserver !== 'undefined') {
      segmentedResizeObserver = new ResizeObserver(() => {
        updateIndicator(false);
      });
      segmentedResizeObserver.observe(segmentedControlRef.value);
    }
  });
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick, true);
  window.removeEventListener('resize', onViewportChange);
  window.removeEventListener('scroll', onScrollAnywhere, true);
  window.removeEventListener('solomd:toggle-pomodoro', onTogglePomodoroEvent);
  window.removeEventListener('solomd:open-pomodoro', onOpenPomodoroEvent);
  window.removeEventListener('solomd:open-theme-marketplace', openThemeMarketplace);
  if (indicatorStretchTimer) clearTimeout(indicatorStretchTimer);
  segmentedResizeObserver?.disconnect();
});
</script>

<template>
  <div
    ref="toolbarRef"
    class="toolbar"
    :class="{
      'toolbar--mac': macTitleBar,
      'toolbar--win': winTitleBar,
      'toolbar--phone-open': isNarrow && phoneMoreOpen,
    }"
    @mousedown.capture="onTitleBarMouseDown"
    @dblclick="onTitleBarDblClick"
    @wheel="onToolbarWheel"
    @click="onToolbarActivate"
  >
    <!-- Left Section: Sidebar Toggle, BrandMark, Menubar -->
    <div class="toolbar__left" data-no-drag>
      <button
        class="icon-btn toolbar__sidebar-btn"
        :class="{ active: isSidebarBtnActive }"
        @click="onToggleSidebarBtn"
        :title="tip('toolbar.fileTreeTooltip', 'view.toggleSidebar')"
      >
        <Icon name="sidebar" :size="15" />
      </button>
      <button
        class="toolbar__brand-btn"
        type="button"
        @click="emit('open-about')"
        :title="t('menubar.about')"
        :aria-label="t('menubar.about')"
      >
        <BrandMark class="toolbar__brand" :size="19" />
      </button>

      <!-- In-app Typora Menubar (Windows/Linux/Dev) -->
      <nav v-if="showInAppMenubar && !isNarrow" class="menubar" data-no-drag @mouseleave="onMenubarLeave">
        <div class="menubar__pill" :style="menubarPillStyle" aria-hidden="true" />
        <button
          v-for="name in menubarNames"
          :key="name"
          class="menubar__btn"
          :class="{ active: menubarOpen === name }"
          @click="toggleMenubar(name, $event)"
          @mouseenter="onMenubarBtnEnter(name, $event)"
        >{{ menuTitle(name) }}</button>

        <Teleport to="body">
          <Transition name="menu-pop">
            <div v-if="menubarOpen" class="dropdown__menu" :style="floatStyle">
              <template v-for="(entry, i) in menubarMenus[menubarOpen]" :key="i">
                <div v-if="'sep' in entry" class="dropdown__sep"></div>
                <button
                  v-else
                  class="dropdown__item dropdown__item--single"
                  :class="{
                    'dropdown__item--has-sub': 'children' in entry && !!entry.children && entry.children.length > 0,
                    active: activeSubmenu?.id === entry.id,
                  }"
                  @mouseenter="onMenuItemMouseEnter(entry, $event)"
                  @mousedown.prevent="'children' in entry && entry.children ? undefined : menuAction(entry.id)"
                >
                  <span class="dropdown__name">{{ entry.label }}</span>
                  <span v-if="'shortcut' in entry && entry.shortcut" class="dropdown__shortcut">{{ entry.shortcut }}</span>
                  <span v-if="'children' in entry && entry.children && entry.children.length > 0" class="dropdown__arrow">›</span>
                </button>
              </template>
            </div>
          </Transition>

          <Transition name="menu-pop">
            <div
              v-if="menubarOpen && activeSubmenu"
              class="dropdown__menu dropdown__submenu"
              :style="submenuStyle"
              @mouseenter="onSubmenuMouseEnter"
              @mouseleave="onSubmenuMouseLeave"
            >
              <template v-for="(subEntry, j) in activeSubmenu.items" :key="j">
                <div v-if="'sep' in subEntry" class="dropdown__sep"></div>
                <button
                  v-else
                  class="dropdown__item dropdown__item--single"
                  @mousedown.prevent="menuAction(subEntry.id)"
                >
                  <span class="dropdown__name">{{ subEntry.label }}</span>
                  <span v-if="'shortcut' in subEntry && subEntry.shortcut" class="dropdown__shortcut">{{ subEntry.shortcut }}</span>
                </button>
              </template>
            </div>
          </Transition>
        </Teleport>
      </nav>
    </div>

    <!-- Center Section: Mode Switcher Capsule + Active Document Title -->
    <div class="toolbar__center" data-tauri-drag-region>
      <!-- Top Bar Mode Switcher: Edit / Read / Source (+ Split on desktop) -->
      <div
        v-if="isMarkdown"
        ref="segmentedControlRef"
        class="segmented-control mode-segmented-control"
        :class="{ 'is-initialized': indicatorReady }"
        data-no-drag
      >
        <div
          class="segmented-indicator"
          :class="{ 'has-transition': indicatorReady, 'is-stretching-x': indicatorStretching }"
          :style="indicatorStyle"
          aria-hidden="true"
        >
          <span class="segmented-indicator__inner" />
        </div>
        <button
          ref="editBtnRef"
          class="segmented-btn"
          :class="{ 'is-active': isEditBtnActive }"
          @click="onSelectEditMode"
          :title="t('menubar.editMode')"
        >
          <svg class="segmented-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
          <span class="segmented-text">{{ t('toolbar.edit') }}</span>
        </button>
        <button
          ref="readingBtnRef"
          class="segmented-btn"
          :class="{ 'is-active': isReading }"
          @click="onSelectReadingMode"
          :title="t('menubar.readingMode')"
        >
          <svg class="segmented-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
            <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
          </svg>
          <span class="segmented-text">{{ t('toolbar.read') }}</span>
        </button>
        <button
          ref="sourceBtnRef"
          class="segmented-btn"
          :class="{ 'is-active': isSource }"
          @click="onSelectSourceMode"
          :title="t('menubar.sourceMode')"
        >
          <svg class="segmented-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="16 18 22 12 16 6" />
            <path d="M8 6 2 12 8 18" />
          </svg>
          <span class="segmented-text">{{ t('toolbar.source') }}</span>
        </button>
        <button
          v-if="!isNarrow"
          ref="splitBtnRef"
          class="segmented-btn"
          :class="{ 'is-active': isSplit }"
          @click="onSelectSplitMode"
          :title="t('menubar.splitMode')"
        >
          <svg class="segmented-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="12" y1="4" x2="12" y2="20" />
          </svg>
          <span class="segmented-text">{{ t('toolbar.split') }}</span>
        </button>
      </div>

      <span
        v-if="isNarrow && isDirty"
        class="toolbar__mobile-dirty-dot"
        :title="t('toolbar.unsavedChanges')"
        :aria-label="t('toolbar.unsavedChanges')"
      />

      <div class="toolbar__doc-info" data-tauri-drag-region>
        <span
          class="toolbar__doc-name"
          :title="tabs.activeTab?.filePath || tabs.activeTab?.fileName || '猫步 MD'"
        >{{ tabs.activeTab?.fileName || '猫步 MD' }}</span>
        <span
          v-if="isDirty"
          class="toolbar__dirty-dot"
          :title="t('toolbar.unsavedChanges')"
          :aria-label="t('toolbar.unsavedChanges')"
        >●</span>
        <button
          v-if="tabs.activeTab?.filePath"
          type="button"
          class="toolbar__star-btn"
          :class="{ 'is-starred': isActiveDocStarred }"
          data-no-drag
          :title="isActiveDocStarred ? t('explorer.unstar') : t('explorer.star')"
          :aria-label="isActiveDocStarred ? t('explorer.unstar') : t('explorer.star')"
          :aria-pressed="isActiveDocStarred"
          @click.stop="toggleActiveDocStar"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            :fill="isActiveDocStarred ? 'currentColor' : 'none'"
            stroke="currentColor"
            stroke-width="1.9"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Right Section: Highlighting Killer Features & Window Controls -->
    <div class="toolbar__right" data-no-drag>
      <!-- Desktop Quick Actions: Vault Search & Command Palette -->
      <div v-if="!isNarrow" class="toolbar__quick-group">
        <button
          class="toolbar__quick-btn"
          type="button"
          @click="emit('open-search')"
          :title="tip('toolbar.searchTooltip', 'search.global')"
          :aria-label="t('toolbar.search')"
        >
          <Icon name="search" :size="13" />
        </button>
        <button
          class="toolbar__quick-btn"
          type="button"
          @click="emit('open-palette')"
          :title="tip('toolbar.paletteTooltip', 'palette.open')"
          :aria-label="t('toolbar.commandPalette')"
        >
          <Icon name="palette" :size="13" />
        </button>
      </div>

      <!-- 1. [猫步 AI 助手] -->
      <button
        class="killer-capsule killer-capsule--ai"
        :class="{ 'is-active': isAiDrawerActive, 'is-dark': isDarkTheme }"
        @click="toggleAiDrawer"
        :title="t('toolbar.aiAssistant') + ' (Ctrl+J / Ctrl+Shift+A)'"
      >
        <svg class="killer-capsule__svg" width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
          <path d="M10 2L12.5 8.5L19 11L12.5 13.5L10 20L7.5 13.5L1 11L7.5 8.5L10 2Z" />
          <path d="M19 16L20.2 19L23 20L20.2 21L19 24L17.8 21L15 20L17.8 19L19 16Z" opacity="0.85" />
        </svg>
        <span class="killer-capsule__label">{{ t('toolbar.aiLabel') }}</span>
      </button>

      <!-- 3. [快捷键] Keybindings & Shortcuts Panel Button -->
      <button
        class="killer-capsule killer-capsule--shortcuts"
        @click="emit('open-help')"
        :title="t('toolbar.shortcutsPanel')"
      >
        <svg class="killer-capsule__svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="2" y="4" width="20" height="16" rx="3" />
          <path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8" />
        </svg>
        <span class="killer-capsule__label">{{ t('toolbar.shortcuts') }}</span>
      </button>

      <!-- 4. [主题浅色/深色切换] Theme Light/Dark Toggle Button -->
      <button
        class="killer-capsule killer-capsule--theme"
        @click="toggleDayNight"
        :title="isDarkTheme ? t('toolbar.switchToLight') : t('toolbar.switchToDark')"
      >
        <!-- Sun icon in light mode -->
        <svg v-if="!isDarkTheme" class="killer-capsule__svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
        <!-- Moon icon in dark mode -->
        <svg v-else class="killer-capsule__svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
        <span class="killer-capsule__label">{{ isDarkTheme ? t('toolbar.darkMode') : t('toolbar.lightMode') }}</span>
      </button>

      <!-- 5. [设置] Preferences -->
      <button
        class="killer-capsule killer-capsule--settings"
        @click="emit('open-settings')"
        :title="t('toolbar.preferencesTitle')"
      >
        <svg class="killer-capsule__svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
          <circle cx="12" cy="12" r="3"/>
        </svg>
        <span class="killer-capsule__label">{{ t('toolbar.settings') }}</span>
      </button>

      <PomodoroPopover :open="pomoOpen" @close="pomoOpen = false" />
    </div>

    <!-- Windows Caption Controls (Min / Max / Close) -->
    <div v-if="winTitleBar" class="win-controls" data-no-drag>
      <button class="win-controls__btn" @click="winMinimize" :title="t('menubar.minimize')" tabindex="-1">
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" stroke-width="1" /></svg>
      </button>
      <button
        ref="maxBtnRef"
        class="win-controls__btn win-controls__btn--max"
        :class="{ 'is-hover': maxBtnHover }"
        @click="winToggleMax"
        :title="isMaximized ? t('menubar.restore') : t('menubar.maximize')"
        tabindex="-1"
      >
        <svg v-if="!isMaximized" width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1" /></svg>
        <svg v-else width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 2.5V0.5h7v7h-2" fill="none" stroke="currentColor" stroke-width="1" /><rect x="0.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1" /></svg>
      </button>
      <button class="win-controls__btn win-controls__btn--close" @click="winClose" :title="t('menubar.close')" tabindex="-1">
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10" stroke="currentColor" stroke-width="1" /></svg>
      </button>
    </div>

    <!-- Phone-only find button (Safari / Notes style top-bar search) -->
    <button
      v-if="isNarrow"
      class="icon-btn toolbar__mobile-search"
      data-phone-primary
      type="button"
      :title="t('find.find') || '查找'"
      @click="emit('open-search')"
    >
      <Icon name="search" :size="15" />
    </button>

    <!-- Phone-only more sheet button -->
    <button
      v-if="isNarrow"
      class="icon-btn toolbar__more"
      data-phone-primary
      data-phone-more
      :class="{ active: phoneMoreOpen }"
      :aria-expanded="phoneMoreOpen"
      :title="phoneMoreOpen ? t('toolbar.phoneLess') : t('toolbar.phoneMore')"
      @click="togglePhoneMore"
    >
      <span aria-hidden="true">{{ phoneMoreOpen ? '✕' : '⋯' }}</span>
    </button>

    <!-- Theme Marketplace Modal -->
    <ThemeMarketplace
      :open="themeMarketplaceOpen"
      @close="themeMarketplaceOpen = false"
    />

    <!-- Mobile More Action Sheet -->
    <MobileActionSheet
      :open="isNarrow && phoneMoreOpen"
      :saving="mobileSaving"
      @save="emit('save')"
      @close="phoneMoreOpen = false"
      @export="onMobileExport"
      @clean-ai="onCleanAI"
      @cjk-proofread="onOpenCjkProofread"
      @open-outline="onMobileOutline"
      @open-help="emit('open-help')"
      @open-about="emit('open-about')"
      @open-settings="(sec) => emit('open-settings', sec)"
    />
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: var(--titlebar-h);
  padding: 0 10px;
  background: var(--glass-chrome, var(--bg-elev));
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  border-bottom: 1px solid var(--glass-border, var(--border));
  box-shadow: var(--glass-highlight);
  user-select: none;
  position: relative;
  z-index: 30;
  transition: background 0.25s ease, border-color 0.25s ease;
}
.toolbar--mac {
  padding-left: 76px;
}
.toolbar--win {
  padding-right: 0;
}

.toolbar__left {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.toolbar__sidebar-btn {
  margin-right: 2px;
}
.toolbar__brand-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px;
  margin-right: 2px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
  transition: background-color 0.18s ease, border-color 0.18s ease, transform 0.24s var(--ease-spring, ease);
  line-height: 1;
}
.toolbar__brand-btn:hover {
  background: var(--bg-hover, rgba(0, 0, 0, 0.05));
  border-color: var(--glass-border, var(--border));
  transform: scale(1.07) rotate(-2deg);
}
.toolbar__brand-btn:active {
  transform: scale(0.95);
  background: var(--bg-active, rgba(0, 0, 0, 0.1));
}
.toolbar__brand-btn:focus-visible {
  outline: 2px solid var(--accent, #ff9f40);
  outline-offset: 1px;
}
.toolbar__brand {
  width: 19px;
  height: 19px;
  border-radius: 5px;
  flex: 0 0 19px;
  pointer-events: none;
}

.menubar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 2px 0;
}
.menubar__pill {
  position: absolute;
  top: 2px;
  left: 0;
  height: 24px;
  border-radius: 7px;
  background: var(--bg-hover);
  border: 1px solid var(--glass-border, var(--border));
  pointer-events: none;
  z-index: 0;
  transition:
    transform 0.24s var(--ease-liquid, ease),
    width 0.22s var(--ease-liquid, ease),
    opacity 0.16s ease;
}
.menubar__btn {
  position: relative;
  z-index: 1;
  font-size: 12px;
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  color: var(--text-muted);
  white-space: nowrap;
  transition: background 0.14s ease, color 0.14s ease;
}
.menubar__btn:hover {
  background: transparent;
  color: var(--text);
}
.menubar__btn.active {
  background: var(--bg-active);
  color: var(--text);
}

.toolbar__center {
  flex: 1 1 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  min-width: 0;
  padding: 0 12px;
  height: 100%;
  cursor: default;
}
.segmented-control {
  grid-column: 2;
  justify-self: center;
  position: relative;
  display: inline-flex;
  align-items: center;
  background: color-mix(in srgb, var(--bg-hover) 72%, transparent);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 9px;
  padding: 2px;
  gap: 2px;
  flex-shrink: 0;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.04);
  user-select: none;
}
.segmented-indicator {
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 0;
  background: transparent;
  pointer-events: none;
  z-index: 1;
  opacity: 0;
  will-change: transform, width;
}
.segmented-indicator__inner {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 7px;
  background: var(--bg, #ffffff);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--accent) 16%, transparent), 0 0 0 1px color-mix(in srgb, var(--accent) 20%, var(--border));
  transform-origin: center center;
}
.segmented-indicator.has-transition {
  transition: transform var(--dur-jelly, 340ms) var(--ease-jelly, cubic-bezier(0.34, 1.56, 0.64, 1)),
              width var(--dur-jelly, 340ms) var(--ease-jelly, cubic-bezier(0.34, 1.56, 0.64, 1)),
              opacity 0.15s ease;
}
.segmented-indicator.is-stretching-x .segmented-indicator__inner {
  animation: catstepJellyX 360ms ease-out;
}
:root[data-theme="dark"] .segmented-indicator__inner {
  background: color-mix(in srgb, var(--accent) 22%, var(--bg-elev));
  box-shadow: 0 2px 12px color-mix(in srgb, var(--accent) 26%, transparent), inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent);
}
.segmented-btn {
  position: relative;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0 10px;
  height: 23px;
  border-radius: 7px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: color 0.18s ease, font-weight 0.18s ease, transform 0.1s ease;
  user-select: none;
  white-space: nowrap;
}
.segmented-btn:hover:not(.is-active) {
  color: var(--text);
}
.segmented-btn:focus {
  outline: none;
}
.segmented-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-ring);
}
.segmented-btn:active {
  transform: scale(0.95);
}
/* Fallback before indicator is initialized */
.segmented-control:not(.is-initialized) .segmented-btn.is-active {
  background: var(--bg, #ffffff);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--accent) 16%, transparent);
}
:root[data-theme="dark"] .segmented-control:not(.is-initialized) .segmented-btn.is-active {
  background: color-mix(in srgb, var(--accent) 22%, var(--bg-elev));
}
.segmented-btn.is-active {
  color: var(--accent);
  font-weight: 500;
  text-shadow: 0 0 0.35px currentColor;
  background: transparent;
  box-shadow: none;
}
.segmented-icon {
  display: inline-block;
  vertical-align: middle;
  stroke: currentColor;
  opacity: 0.82;
  transition: opacity 0.18s ease;
}
.segmented-btn.is-active .segmented-icon {
  opacity: 1;
}
.segmented-text {
  line-height: 1;
  letter-spacing: 0.01em;
}
.toolbar__doc-info {
  grid-column: 3;
  justify-self: start;
  margin-left: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: min(240px, calc(100% - 12px));
  min-width: 0;
  padding: 3px 9px;
  border-radius: 999px;
  overflow: hidden;
  transition: background-color 0.18s ease;
}
.toolbar__doc-info:hover {
  background: var(--bg-hover);
}
.toolbar__doc-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.toolbar__dirty-dot {
  color: var(--accent, #f59e0b);
  font-size: 8px;
  line-height: 1;
  flex-shrink: 0;
  animation: toolbarDirtyBreath 2.2s ease-in-out infinite;
}
.toolbar__star-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-faint, var(--text-muted));
  cursor: pointer;
  flex-shrink: 0;
  opacity: 0.72;
  transition: color 0.15s ease, background-color 0.15s ease, opacity 0.15s ease, transform 0.12s ease;
}
.toolbar__star-btn:hover {
  opacity: 1;
  color: var(--text);
  background: color-mix(in srgb, var(--text) 7%, transparent);
}
.toolbar__star-btn.is-starred {
  opacity: 1;
  color: var(--accent);
}
.toolbar__star-btn.is-starred:hover {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.toolbar__star-btn:active {
  transform: scale(0.9);
}
.toolbar__star-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-ring);
}
.toolbar__mobile-dirty-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent, #f59e0b);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #f59e0b) 22%, transparent);
  flex-shrink: 0;
  animation: toolbarDirtyBreath 2.2s ease-in-out infinite;
}
@keyframes toolbarDirtyBreath {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.62; transform: scale(0.86); }
}

.toolbar__right {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.toolbar__quick-group {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-hover) 58%, transparent);
  border: 1px solid var(--glass-border, var(--border));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}
.toolbar__quick-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    color 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.2s ease,
    transform 0.14s var(--ease-spring, ease);
}
.toolbar__quick-btn:hover {
  color: var(--accent);
  background: var(--accent-soft, var(--bg-hover));
  border-color: color-mix(in srgb, var(--accent) 28%, transparent);
  box-shadow: 0 2px 10px -2px color-mix(in srgb, var(--accent) 32%, transparent);
  transform: translateY(-0.5px);
}
.toolbar__quick-btn:active {
  transform: scale(0.92);
}
.toolbar__quick-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-ring);
}
.killer-capsule {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 10px;
  height: 26px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  background: var(--glass-chrome, var(--bg-hover));
  color: var(--text-muted);
  border: 1px solid var(--glass-border, var(--border));
  cursor: pointer;
  transition:
    all 0.2s var(--ease-liquid, cubic-bezier(0.22, 1, 0.36, 1)),
    transform 0.12s ease;
  user-select: none;
  white-space: nowrap;
}
.killer-capsule:hover {
  color: var(--text);
  background: var(--bg-hover);
  border-color: color-mix(in srgb, var(--text-faint) 60%, var(--border));
  transform: translateY(-0.5px);
}
.killer-capsule:active {
  transform: scale(0.95);
}
.killer-capsule.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent);
  font-weight: 500;
  text-shadow: 0 0 0.3px currentColor;
}
/* AI capsule: theme-adaptive aurora gradient when active */
.killer-capsule--ai.is-active {
  background: linear-gradient(125deg, var(--accent), color-mix(in srgb, var(--accent) 55%, #7c3aed), var(--accent));
  background-size: 220% 220%;
  animation: auroraFlow 3.4s ease infinite;
  border-color: transparent;
  color: var(--accent-fg, #ffffff);
  font-weight: 500;
  text-shadow: 0 0 0.3px currentColor;
  box-shadow: 0 4px 14px color-mix(in srgb, var(--accent) 36%, transparent);
}
.killer-capsule--ai.is-active:hover {
  filter: brightness(1.06);
  color: var(--accent-fg, #ffffff);
  border-color: transparent;
}
.killer-capsule--ai.is-active.is-dark {
  background: linear-gradient(125deg, var(--accent), color-mix(in srgb, var(--accent) 52%, #7c3aed), var(--accent));
  background-size: 220% 220%;
  color: var(--accent-fg, #1a1a1a);
  border-color: transparent;
}
.killer-capsule--ai.is-active.is-dark:hover {
  filter: brightness(1.08);
  color: var(--accent-fg, #1a1a1a);
}
@keyframes auroraFlow {
  0% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
  100% { background-position: 0% 50%; }
}
.killer-capsule--ai.is-active .killer-capsule__svg {
  color: currentColor;
  transform: rotate(90deg) scale(1.12);
}
/* Pomodoro capsule: matches project accent when active */
.killer-capsule--pomo.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent);
  font-weight: 600;
}
.killer-capsule--pomo.is-active:hover {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  border-color: var(--accent);
  color: var(--accent);
}
.killer-capsule__svg {
  display: block;
  flex-shrink: 0;
  transition: transform 0.34s var(--ease-spring, ease), color 0.16s ease;
}
.killer-capsule:hover .killer-capsule__svg {
  color: var(--text);
}
.killer-capsule--ai.is-active:hover .killer-capsule__svg {
  color: currentColor;
}
.killer-capsule--theme .killer-capsule__svg {
  transition: transform 0.42s var(--ease-spring, ease), color 0.16s ease;
}
.killer-capsule--theme:hover .killer-capsule__svg {
  color: var(--accent);
  transform: rotate(24deg);
}
.killer-capsule--settings:hover .killer-capsule__svg {
  transform: rotate(45deg);
}
.killer-capsule__label {
  letter-spacing: 0.02em;
}

.icon-btn {
  padding: 4px 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  border: 1px solid transparent;
  color: var(--text-muted);
  background: transparent;
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease, transform 0.12s ease;
}
.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
  border-color: var(--glass-border, var(--border));
}
.icon-btn:active {
  transform: scale(0.93);
}
.icon-btn.active {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  color: var(--accent);
  box-shadow: 0 0 12px var(--accent-soft);
}

.win-controls {
  display: flex;
  align-self: stretch;
  align-items: stretch;
  margin-left: 4px;
  border-left: 1px solid var(--glass-border, var(--border));
  position: sticky;
  right: 0;
  background: transparent;
}
.win-controls__btn {
  width: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  border-radius: 0;
  transition: background 0.14s ease, color 0.14s ease;
}
.win-controls__btn:hover,
.win-controls__btn.is-hover {
  background: var(--bg-hover);
  color: var(--text);
}
.win-controls__btn--close:hover {
  background: #e81123;
  color: #fff;
}

.dropdown__menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  width: max-content;
  min-width: 164px;
  max-width: min(360px, calc(100vw - 16px));
  box-sizing: border-box;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(175%);
  -webkit-backdrop-filter: blur(22px) saturate(175%);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 10px;
  box-shadow: var(--glass-shadow-pop, 0 8px 24px rgba(0,0,0,0.15)), var(--glass-highlight);
  z-index: var(--z-pop, 1000);
  padding: 5px;
  max-height: 420px;
  overflow-y: auto;
  transform-origin: top left;
}
.dropdown__item {
  display: flex;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
  padding: 6px 10px;
  font-size: 12px;
  text-align: left;
  border-radius: 6px;
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease;
}
.dropdown__item:hover {
  background: var(--accent-soft, var(--bg-active));
  color: var(--accent);
}
.dropdown__item:hover .dropdown__name {
  color: var(--accent);
}
.dropdown__name {
  color: var(--text);
  font-weight: 500;
  white-space: nowrap;
  transition: color 0.12s ease;
}
.dropdown__shortcut {
  margin-left: auto;
  padding-left: 20px;
  color: var(--text-faint);
  font-size: 10.5px;
  font-family: var(--font-mono);
  white-space: nowrap;
}
.dropdown__sep {
  height: 1px;
  background: var(--glass-border, var(--border));
  margin: 4px 6px;
}
.dropdown__item--has-sub {
  position: relative;
}
.dropdown__item.active {
  background: var(--accent-soft, var(--bg-active));
}
.dropdown__arrow {
  margin-left: auto;
  padding-left: 14px;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1;
}
.dropdown__submenu {
  min-width: 180px;
}

.menu-pop-enter-active,
.menu-pop-leave-active {
  transition: opacity 0.16s ease, transform 0.18s var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1));
}
.menu-pop-enter-from,
.menu-pop-leave-to {
  opacity: 0;
  transform: translateY(-5px) scale(0.96);
}

@media (max-width: 1120px) {
  .toolbar__doc-info {
    display: none;
  }
  .toolbar__center {
    padding: 0 8px;
  }
}

@media (max-width: 1060px) {
  .menubar__btn {
    padding: 0 6px;
  }
  .killer-capsule {
    padding: 0 8px;
    gap: 4px;
  }
  .toolbar__right {
    gap: 4px;
  }
}

@media (max-width: 980px) {
  .killer-capsule__label {
    display: none;
  }
  .killer-capsule {
    padding: 0 7px;
  }
}

@media (max-width: 820px) {
  .segmented-icon {
    display: none;
  }
  .segmented-text {
    display: inline;
  }
  .segmented-btn {
    padding: 0 8px;
    gap: 0;
    min-height: 26px;
    height: 26px;
    font-size: 11.5px;
  }
}

@media (max-width: 640px) {
  .toolbar {
    padding: 0 8px;
    justify-content: space-between;
  }
  .toolbar__left {
    gap: 4px;
  }
  .toolbar__center {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .toolbar__right {
    gap: 4px;
  }
  .segmented-icon {
    display: none;
  }
  .segmented-text {
    display: inline;
  }
  .segmented-btn {
    padding: 0 9px;
    gap: 0;
    min-height: 28px;
    height: 28px;
    font-size: 11.5px;
  }
  /* On mobile, brand logo, shortcuts, AI and settings are accessible via bottom dock & more menu */
  .toolbar__brand-btn,
  .toolbar__quick-group,
  .killer-capsule--shortcuts,
  .killer-capsule--ai,
  .killer-capsule--settings {
    display: none !important;
  }
  .win-controls {
    display: none;
  }
}

@media (max-width: 390px) {
  .segmented-btn {
    padding: 0 7px;
    font-size: 11.5px;
  }
}
</style>

<style>
/* Synchronize mobile landscape (e.g. 844x390, pointer: coarse) with portrait phone layout */
:root.narrow-viewport .toolbar {
  padding: 0 8px;
  justify-content: space-between;
}
:root.narrow-viewport .toolbar .toolbar__left {
  gap: 4px;
}
:root.narrow-viewport .toolbar .toolbar__center {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 4px;
}
:root.narrow-viewport .toolbar .toolbar__right {
  gap: 4px;
}
:root.narrow-viewport .toolbar .toolbar__doc-info,
:root.narrow-viewport .toolbar .toolbar__brand-btn,
:root.narrow-viewport .toolbar .toolbar__quick-group,
:root.narrow-viewport .toolbar .killer-capsule--shortcuts,
:root.narrow-viewport .toolbar .killer-capsule--ai,
:root.narrow-viewport .toolbar .killer-capsule--settings,
:root.narrow-viewport .toolbar .win-controls {
  display: none !important;
}
:root.narrow-viewport .toolbar .killer-capsule__label {
  display: none;
}
:root.narrow-viewport .toolbar .killer-capsule {
  padding: 0 7px;
}
:root.narrow-viewport .toolbar .segmented-icon {
  display: none;
}
:root.narrow-viewport .toolbar .segmented-text {
  display: inline;
}
:root.narrow-viewport .toolbar .segmented-btn {
  padding: 0 9px;
  gap: 0;
  min-height: 28px;
  height: 28px;
  font-size: 11.5px;
}
@media (max-width: 390px) {
  :root.narrow-viewport .toolbar .segmented-btn {
    padding: 0 7px;
  }
}
</style>
