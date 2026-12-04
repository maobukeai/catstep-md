<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { getVersion } from '@tauri-apps/api/app';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { DsModal } from '../ui';
import { useViewport } from '../composables/useViewport';
import BrandMark from './BrandMark.vue';
import SettingCategoryIcon from './settings/SettingCategoryIcon.vue';
import GeneralSettingsTab from './settings/GeneralSettingsTab.vue';
import EditorSettingsTab from './settings/EditorSettingsTab.vue';
import SyncSettingsTab from './settings/SyncSettingsTab.vue';
import AISettingsTab from './settings/AISettingsTab.vue';
import ExportSettingsTab from './settings/ExportSettingsTab.vue';
import ShortcutsSettingsTab from './settings/ShortcutsSettingsTab.vue';
import AdvancedSettingsTab from './settings/AdvancedSettingsTab.vue';
import AboutSettingsTab from './settings/AboutSettingsTab.vue';
import type { Theme } from '../types';
import { allThemeLabels } from '../lib/themes';

const { t } = useI18n();
const kbSettings = useSettingsStore();
const toasts = useToastsStore();
const { isNarrow } = useViewport();

export type SettingsCategory =
  | 'basics'
  | 'writing'
  | 'sync'
  | 'integrations'
  | 'export'
  | 'keys'
  | 'advanced'
  | 'about';

const categoryPanels = {
  basics: GeneralSettingsTab,
  writing: EditorSettingsTab,
  sync: SyncSettingsTab,
  integrations: AISettingsTab,
  export: ExportSettingsTab,
  keys: ShortcutsSettingsTab,
  advanced: AdvancedSettingsTab,
  about: AboutSettingsTab,
};
const activeCategory = ref<SettingsCategory>('basics');
const mobileSubPage = ref<SettingsCategory | null>(null);
const searchQuery = ref('');
const searchInputRef = ref<HTMLInputElement | null>(null);
const selectedSearchIndex = ref(0);
const importFileInputRef = ref<HTMLInputElement | null>(null);

const bodyEl = ref<HTMLElement | null>(null);
const mobileBodyEl = ref<HTMLElement | null>(null);

// C14 — real app version from the Tauri runtime (falls back like AboutSettings
// and check-update do), so badges/hero never show a stale hardcoded number.
const appVersion = ref('');
const versionLabel = computed(() => appVersion.value || '…');

const backLabel = computed(() => t('common.back'));
const doneLabel = computed(() => t('common.done'));
const settingsTitle = computed(() => t('settings.title'));

interface CategoryMeta {
  id: SettingsCategory;
  color: string;
  gradient: string;
  labelKey: string;
  subtitleKey: string;
  descKey: string;
  group: 'appearance' | 'data' | 'extension' | 'system';
}

const categories: CategoryMeta[] = [
  {
    id: 'basics',
    color: '#3b82f6',
    gradient: 'linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%)',
    labelKey: 'settings.catBasics',
    subtitleKey: 'settingsHub.catBasicsSub',
    descKey: 'settingsHub.catBasicsDesc',
    group: 'appearance',
  },
  {
    id: 'writing',
    color: '#f97316',
    gradient: 'linear-gradient(135deg, #fb923c 0%, #ea580c 100%)',
    labelKey: 'settings.catWriting',
    subtitleKey: 'settingsHub.catWritingSub',
    descKey: 'settingsHub.catWritingDesc',
    group: 'appearance',
  },
  {
    id: 'sync',
    color: '#0284c7',
    gradient: 'linear-gradient(135deg, #38bdf8 0%, #0284c7 100%)',
    labelKey: 'settings.catSync',
    subtitleKey: 'settingsHub.catSyncSub',
    descKey: 'settingsHub.catSyncDesc',
    group: 'data',
  },
  {
    id: 'export',
    color: '#10b981',
    gradient: 'linear-gradient(135deg, #34d399 0%, #059669 100%)',
    labelKey: 'settings.catExport',
    subtitleKey: 'settingsHub.catExportSub',
    descKey: 'settingsHub.catExportDesc',
    group: 'data',
  },
  {
    id: 'integrations',
    color: '#8b5cf6',
    gradient: 'linear-gradient(135deg, #a78bfa 0%, #7c3aed 100%)',
    labelKey: 'settings.catIntegrations',
    subtitleKey: 'settingsHub.catIntegrationsSub',
    descKey: 'settingsHub.catIntegrationsDesc',
    group: 'extension',
  },
  {
    id: 'advanced',
    color: '#64748b',
    gradient: 'linear-gradient(135deg, #94a3b8 0%, #475569 100%)',
    labelKey: 'settings.catAdvanced',
    subtitleKey: 'settingsHub.catAdvancedSub',
    descKey: 'settingsHub.catAdvancedDesc',
    group: 'system',
  },
  {
    id: 'keys',
    color: '#4f46e5',
    gradient: 'linear-gradient(135deg, #818cf8 0%, #4338ca 100%)',
    labelKey: 'settings.catKeys',
    subtitleKey: 'settingsHub.catKeysSub',
    descKey: 'settingsHub.catKeysDesc',
    group: 'system',
  },
  {
    id: 'about',
    color: '#ec4899',
    gradient: 'linear-gradient(135deg, #f472b6 0%, #db2777 100%)',
    labelKey: 'settings.catAbout',
    subtitleKey: 'settingsHub.catAboutSub',
    descKey: 'settingsHub.catAboutDesc',
    group: 'system',
  },
];

const mobileCategories = computed(() => {
  if (isNarrow.value) {
    return categories.filter((c) => c.id !== 'keys');
  }
  return categories;
});

const mobileCategoryGroups = computed(() => [
  { id: 'appearance', title: t('settings.groupAppearance') },
  { id: 'data', title: t('settings.groupSyncGit') },
  { id: 'extension', title: t('settings.groupIntegrations') },
  { id: 'system', title: t('settings.groupSystemAdvanced') },
]);

const currentCategoryMeta = computed(() => {
  const cat = categories.find((c) => c.id === activeCategory.value) || categories[0];
  return {
    ...cat,
    label: t(cat.labelKey),
    subtitle: categorySubtitle(cat),
    desc: t(cat.descKey),
  };
});

const currentThemeLabel = computed(() => {
  const found = allThemeLabels.find((th) => th.value === kbSettings.theme);
  if (!found) return t('settingsHub.defaultTheme');
  return found.label.split(' ')[0] || found.label;
});

const quickThemes = computed<{ id: Theme; label: string; bg: string; dot: string; border: string }[]>(() => [
  { id: 'github-light', label: t('settingsHub.quickThemeLight'), bg: '#ffffff', dot: '#2563eb', border: '#e2e8f0' },
  { id: 'night', label: t('settingsHub.quickThemeNight'), bg: '#18181b', dot: '#38bdf8', border: '#3f3f46' },
  { id: 'sepia', label: t('settingsHub.quickThemeSepia'), bg: '#fbf7ee', dot: '#b45309', border: '#e7dfd1' },
  { id: 'forest', label: t('settingsHub.quickThemeForest'), bg: '#14231c', dot: '#34d399', border: '#233d32' },
]);

function setQuickTheme(th: Theme) {
  kbSettings.setActiveCustomThemeId('');
  kbSettings.setCustomCssPath('');
  kbSettings.setTheme(th);
}

function adjustFontSize(delta: number) {
  const cur = kbSettings.fontSize || 16;
  const next = Math.min(28, Math.max(12, cur + delta));
  kbSettings.setFontSize(next);
}

/** Explicit whitelist of safe, portable preference fields for JSON backup/import.
 *  Excludes transient UI state, one-time migration flags, and arbitrary command configs (MCP). */
const PORTABLE_SETTING_KEYS = [
  'theme',
  'viewMode',
  'startupViewMode',
  'fontSize',
  'fontFamily',
  'wordWrap',
  'showLineNumbers',
  'solidCursor',
  'codeFontFamily',
  'lineHeight',
  'paragraphSpacing',
  'headingFontSerif',
  'showOutline',
  'outlineSide',
  'outlineMarker',
  'showFileTree',
  'showViewsPanel',
  'rightSidebarHidden',
  'livePreview',
  'spellCheck',
  'focusMode',
  'typewriterMode',
  'vimMode',
  'uiFontSize',
  'language',
  'autoCheckUpdate',
  'autoDownloadUpdate',
  'autoInstallUpdate',
  'previewFitWidth',
  'previewMaxWidth',
  'plantumlEnabled',
  'plantumlServer',
  'limitEditorWidth',
  'perNoteThemeEnabled',
  'bgType',
  'bgFit',
  'bgTexture',
  'bgBlur',
  'bgOpacity',
  'bgFrostedCard',
  'restoreSession',
  'perWorkspaceTabs',
  'autoReloadExternalChanges',
  'autoSaveOnBlur',
  'openFileInNewWindow',
  'revealInFileTreeOnOpen',
  'openLinkedFilesExternally',
  'showBacklinks',
  'showRelationships',
  'spellcheckEnabled',
  'dailyNotesFolder',
  'dailyNotesFormat',
  'dailyNotesTemplate',
  'showTagsPanel',
  'showTasksPanel',
  'showNeighborhood',
  'showTypesPanel',
  'showAgentPanel',
  'agentAllowWrite',
  'agentToolLoopCap',
  'sideSidebarWidth',
  'fileTreeWidth',
  'aiEnabled',
  'aiRewriteEnabled',
  'showSelectionBubble',
  'autoGitEnabled',
  'autoGitDebounceSeconds',
  'showHistoryPanel',
  'showInspector',
  'ragEnabled',
  'agentRagGrounding',
  'readingByDefaultOnMobile',
  'showWritingStats',
  'showWorkspaceDailyTotal',
  'pdfDefaults',
  'pomodoroShowControls',
  'pomodoroAutoEngageFocus',
  'pomodoroDefaultMinutes',
  'slashCommandsEnabled',
  'imageExportBranding',
  'globalZoom',
  'wheelZoomEnabled',
  'codeBlockLineNumbers',
  'quickCaptureEnabled',
  'quickCaptureShortcut',
  'docxPreset',
  'printTheme',
  'foldingEnabled',
  'codeBlockWrap',
  'explorerFullNames',
  'markdownHardBreaks',
  'spellcheckLang',
  'smartQuotes',
  'keybindings',
] as const;

const PORTABLE_KEY_SET = new Set<string>(PORTABLE_SETTING_KEYS);

function exportSettingsJson() {
  try {
    const state = kbSettings.$state as unknown as Record<string, unknown>;
    const snapshot: Record<string, unknown> = {};
    for (const key of PORTABLE_SETTING_KEYS) {
      if (key in state) {
        snapshot[key] = state[key];
      }
    }
    const payload = {
      format: 'catstep-md-settings',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: snapshot,
    };
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `catstep-settings-${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toasts.success(t('settingsHub.exportSuccess'));
  } catch (err) {
    console.error('[SettingsPanel] Export settings failed:', err);
    toasts.error(t('settingsHub.importInvalid'));
  }
}

function triggerImportConfig() {
  importFileInputRef.value?.click();
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function onImportConfigFile(e: Event) {
  const input = e.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const raw: unknown = JSON.parse(text);
    if (!isPlainObject(raw)) {
      toasts.error(t('settingsHub.importInvalid'));
      return;
    }
    const source = isPlainObject(raw.settings) ? raw.settings : raw;
    const currentState = kbSettings.$state as unknown as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    let importedCount = 0;

    for (const [key, val] of Object.entries(source)) {
      if (!PORTABLE_KEY_SET.has(key)) continue;
      const cur = currentState[key];

      if (key === 'startupViewMode') {
        if (val === null || ['edit', 'split', 'liveEdit', 'preview', 'reading'].includes(String(val))) {
          patch[key] = val;
          importedCount += 1;
        }
        continue;
      }

      if (key === 'keybindings') {
        if (isPlainObject(val)) {
          const cleanKb: Record<string, string | null> = {};
          for (const [actId, chord] of Object.entries(val)) {
            if (typeof actId === 'string' && (typeof chord === 'string' || chord === null)) {
              cleanKb[actId] = chord;
            }
          }
          patch[key] = cleanKb;
          importedCount += 1;
        }
        continue;
      }

      if (key === 'pdfDefaults') {
        if (isPlainObject(val) && isPlainObject(cur)) {
          const cleanPdf: Record<string, unknown> = { ...cur };
          for (const [pk, pv] of Object.entries(val)) {
            if (pk in cur && (typeof pv === typeof cur[pk] || pv === null || cur[pk] === null)) {
              cleanPdf[pk] = pv;
            }
          }
          patch[key] = cleanPdf;
          importedCount += 1;
        }
        continue;
      }

      if (typeof cur === 'boolean' && typeof val === 'boolean') {
        patch[key] = val;
        importedCount += 1;
      } else if (typeof cur === 'number' && typeof val === 'number' && Number.isFinite(val)) {
        patch[key] = val;
        importedCount += 1;
      } else if (typeof cur === 'string' && typeof val === 'string') {
        patch[key] = val;
        importedCount += 1;
      }
    }

    if (importedCount === 0) {
      toasts.error(t('settingsHub.importInvalid'));
      return;
    }

    kbSettings.$patch(patch as Partial<typeof kbSettings.$state>);
    kbSettings.persist();
    toasts.success(t('settingsHub.importSuccess', { n: importedCount }));
  } catch (err) {
    console.error('[SettingsPanel] Import settings failed:', err);
    toasts.error(t('settingsHub.importInvalid'));
  } finally {
    if (input) input.value = '';
  }
}

interface SearchableItem {
  id: string;
  category: SettingsCategory;
  /** i18n keys under settings.searchEntries.* so every locale gets its own copy */
  titleKey: string;
  descKey: string;
  /** i18n key under settingsHub.kw_* for localized + bilingual fuzzy search */
  keywordsKey: string;
  /** data-setting-anchor of the target row; undefined → only open the category */
  anchor?: string;
}

/** Shorthand for the searchEntries i18n key triple of a catalog entry. */
const se = (id: string) => ({
  titleKey: `settings.searchEntries.${id}.title`,
  descKey: `settings.searchEntries.${id}.desc`,
  keywordsKey: `settingsHub.kw_${id}`,
});

const searchableCatalog: SearchableItem[] = [
  // basics
  { id: 'theme', category: 'basics', anchor: 'theme', ...se('theme') },
  { id: 'language', category: 'basics', anchor: 'language', ...se('language') },
  { id: 'fontFamily', category: 'basics', anchor: 'fontFamily', ...se('fontFamily') },
  { id: 'fontSize', category: 'basics', anchor: 'fontSize', ...se('fontSize') },
  { id: 'wallpaper', category: 'basics', anchor: 'wallpaper', ...se('wallpaper') },
  { id: 'frontmatter', category: 'basics', anchor: 'frontmatter', ...se('frontmatter') },
  // writing
  { id: 'typewriter', category: 'writing', ...se('typewriter') },
  { id: 'wordWrap', category: 'writing', anchor: 'wordWrap', ...se('wordWrap') },
  { id: 'livePreview', category: 'writing', anchor: 'livePreview', ...se('livePreview') },
  { id: 'outline', category: 'writing', anchor: 'outline', ...se('outline') },
  { id: 'lineNumbers', category: 'writing', anchor: 'lineNumbers', ...se('lineNumbers') },
  { id: 'stats', category: 'writing', anchor: 'stats', ...se('stats') },
  { id: 'spellcheck', category: 'writing', anchor: 'spellcheck', ...se('spellcheck') },
  { id: 'imageUpload', category: 'writing', anchor: 'imageUpload', ...se('imageUpload') },
  { id: 'imageUploadKeepLocal', category: 'writing', anchor: 'imageUploadKeepLocal', ...se('imageUploadKeepLocal') },
  { id: 'attachments', category: 'writing', anchor: 'attachments', ...se('attachments') },
  { id: 'pasteRichText', category: 'writing', anchor: 'pasteRichText', ...se('pasteRichText') },
  // sync
  { id: 'syncGithub', category: 'sync', anchor: 'syncGithub', ...se('syncGithub') },
  { id: 'history', category: 'sync', anchor: 'history', ...se('history') },
  // export
  { id: 'exportPdf', category: 'export', anchor: 'exportPdf', ...se('exportPdf') },
  { id: 'exportImage', category: 'export', anchor: 'exportImage', ...se('exportImage') },
  // integrations
  { id: 'aiModel', category: 'integrations', anchor: 'aiModel', ...se('aiModel') },
  { id: 'recipes', category: 'integrations', anchor: 'recipes', ...se('recipes') },
  { id: 'mcp', category: 'integrations', anchor: 'mcp', ...se('mcp') },
  // advanced
  { id: 'dailyNotes', category: 'advanced', anchor: 'dailyNotes', ...se('dailyNotes') },
  { id: 'restoreSession', category: 'advanced', anchor: 'restoreSession', ...se('restoreSession') },
  { id: 'fileBehavior', category: 'advanced', anchor: 'fileBehavior', ...se('fileBehavior') },
  { id: 'fileAssoc', category: 'advanced', anchor: 'fileAssoc', ...se('fileAssoc') },
  // system
  { id: 'shortcuts', category: 'keys', anchor: 'shortcuts', ...se('shortcuts') },
  { id: 'about', category: 'about', anchor: 'about', ...se('about') },
];

function getCategoryName(cat: SettingsCategory): string {
  const meta = categories.find((c) => c.id === cat);
  if (!meta) return '';
  return t(meta.labelKey);
}

/** Category subtitle with the {version} placeholder filled from the runtime. */
function categorySubtitle(cat: CategoryMeta): string {
  return t(cat.subtitleKey, { version: versionLabel.value });
}

const searchResults = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return [];
  return searchableCatalog
    .filter((item) => {
      if (isNarrow.value && (item.category === 'keys' || item.id === 'mcp')) return false;
      const keywords = t(item.keywordsKey).toLowerCase();
      return (
        t(item.titleKey).toLowerCase().includes(q) ||
        t(item.descKey).toLowerCase().includes(q) ||
        getCategoryName(item.category).toLowerCase().includes(q) ||
        keywords.includes(q)
      );
    })
    .map((item) => ({
      ...item,
      title: t(item.titleKey),
      desc: t(item.descKey),
      categoryName: getCategoryName(item.category),
    }));
});

watch(searchResults, () => {
  selectedSearchIndex.value = 0;
});

function scrollActiveSearchItemIntoView() {
  nextTick(() => {
    const el = document.querySelector<HTMLElement>(
      `[data-settings-search-idx="${selectedSearchIndex.value}"]`,
    );
    el?.scrollIntoView({ block: 'nearest' });
  });
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (searchQuery.value) {
      e.preventDefault();
      e.stopPropagation();
      clearSearch();
    }
    return;
  }
  const len = searchResults.value.length;
  if (!searchQuery.value.trim() || len === 0) return;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    selectedSearchIndex.value = (selectedSearchIndex.value + 1) % len;
    scrollActiveSearchItemIntoView();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    selectedSearchIndex.value = (selectedSearchIndex.value - 1 + len) % len;
    scrollActiveSearchItemIntoView();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const target = searchResults.value[selectedSearchIndex.value];
    if (target) openSetting(target);
  }
}

function openCategory(cat: SettingsCategory) {
  activeCategory.value = cat;
  mobileSubPage.value = cat;
  searchQuery.value = '';
}

let highlightTimer: ReturnType<typeof setTimeout> | null = null;
let highlightedEl: HTMLElement | null = null;

function clearAnchorHighlight() {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
  if (highlightedEl) {
    highlightedEl.classList.remove('is-anchor-highlighted');
    highlightedEl = null;
  }
}

/**
 * Scroll the active category body to the row carrying `data-setting-anchor`
 * and flash a temporary highlight so the hit is easy to spot.
 */
async function scrollToSetting(anchor: string) {
  clearAnchorHighlight();
  // Wait for the category switch to render (and the scroll-to-top watcher to run).
  await nextTick();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const container = isNarrow.value ? mobileBodyEl.value : bodyEl.value;
  if (!container) return;
  const el = container.querySelector<HTMLElement>(`[data-setting-anchor="${CSS.escape(anchor)}"]`);
  if (!el) return;
  const delta = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
  container.scrollTo({ top: Math.max(0, container.scrollTop + delta - 12), behavior: 'smooth' });
  highlightedEl = el;
  el.classList.add('is-anchor-highlighted');
  highlightTimer = setTimeout(() => {
    el.classList.remove('is-anchor-highlighted');
    if (highlightedEl === el) highlightedEl = null;
    highlightTimer = null;
  }, 2000);
}

/** Open a search hit: switch category, then scroll to its row and flash it. */
function openSetting(item: SearchableItem) {
  openCategory(item.category);
  if (item.anchor) void scrollToSetting(item.anchor);
}

function goBackToHub() {
  mobileSubPage.value = null;
  searchQuery.value = '';
}

function clearSearch() {
  searchQuery.value = '';
  selectedSearchIndex.value = 0;
  searchInputRef.value?.focus();
}

function getCategoryStatusBadge(catId: SettingsCategory): string {
  switch (catId) {
    case 'basics':
      return currentThemeLabel.value;
    case 'writing':
      return `${kbSettings.fontSize || 16}px`;
    case 'sync':
      return t('settingsHub.statusBackup');
    case 'integrations':
      return kbSettings.aiModel ? kbSettings.aiModel.split('/')[0] || 'AI' : t('settingsHub.statusAiReady');
    case 'about':
      return `v${versionLabel.value}`;
    default:
      return '';
  }
}

watch(activeCategory, () => {
  bodyEl.value?.scrollTo({ top: 0 });
  mobileBodyEl.value?.scrollTo({ top: 0 });
});

const props = defineProps<{ open: boolean; initialSection?: string | null }>();
const emit = defineEmits<{ (e: 'close'): void }>();

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) {
      searchQuery.value = '';
      return;
    }
    const target = props.initialSection;
    if (target && Object.prototype.hasOwnProperty.call(categoryPanels, target)) {
      if (isNarrow.value && target === 'keys') {
        activeCategory.value = 'basics';
        mobileSubPage.value = 'basics';
      } else {
        activeCategory.value = target as SettingsCategory;
        mobileSubPage.value = target as SettingsCategory;
      }
    } else {
      mobileSubPage.value = null;
    }
  },
  { immediate: true },
);

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !props.open || e.isComposing) return;
  // Capture-phase on `window` runs before DsModal's `document` capture listener,
  // so pressing Esc while a search query is active clears the search first
  // instead of closing the whole settings dialog.
  if (searchQuery.value) {
    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();
    clearSearch();
    return;
  }
  if (isNarrow.value) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (mobileSubPage.value) {
      mobileSubPage.value = null;
    } else {
      emit('close');
    }
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown, true);
  try {
    appVersion.value = await getVersion();
  } catch {
    // non-Tauri (web preview) — keep the same fallback as AboutSettings
    appVersion.value = '1.0.18';
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
  clearAnchorHighlight();
});
</script>

<template>
  <!-- Hidden file input shared by desktop & mobile JSON config import -->
  <input
    ref="importFileInputRef"
    type="file"
    accept=".json,application/json"
    class="settings-hidden-file-input"
    @change="onImportConfigFile"
  />

  <!-- Mobile Dedicated Full-Screen Experience -->
  <Teleport to="body" :disabled="!isNarrow">
    <transition name="settings-mobile-slide">
      <div
        v-if="open && isNarrow"
        class="settings-mobile-page"
        role="dialog"
        aria-modal="true"
        :aria-label="settingsTitle"
      >
        <!-- ====================================================================
             LEVEL 1: Mobile Settings Hub
             ==================================================================== -->
        <div v-if="!mobileSubPage" class="settings-mobile-hub">
          <!-- Hub Top Bar -->
          <header class="settings-mobile-hub__header">
            <div class="settings-mobile-hub__brand-wrap">
              <div class="settings-mobile-hub__logo-wrap">
                <BrandMark :size="20" class="settings-mobile-hub__brand-icon" />
              </div>
              <h1 class="settings-mobile-hub__title">{{ settingsTitle }}</h1>
            </div>
            <button
              type="button"
              class="settings-mobile-hub__done-btn"
              @click="emit('close')"
            >
              {{ doneLabel }}
            </button>
          </header>

          <!-- iOS-style Embedded Search Bar -->
          <div class="settings-mobile-search">
            <div class="settings-mobile-search__inner">
              <svg class="settings-mobile-search__icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
              <input
                ref="searchInputRef"
                v-model="searchQuery"
                type="text"
                class="settings-mobile-search__input"
                :placeholder="t('settings.search.placeholder')"
                @keydown="onSearchKeydown"
              />
              <button
                v-if="searchQuery"
                type="button"
                class="settings-mobile-search__clear"
                @click="clearSearch"
                aria-label="Clear search"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>
          </div>

          <!-- Content Mode A: Live Search Results -->
          <div v-if="searchQuery.trim()" class="settings-mobile-search-results">
            <div class="settings-mobile-search-results__count">
              {{ t('settings.search.resultsCount', { n: searchResults.length }) }}
            </div>

            <div v-if="!searchResults.length" class="settings-mobile-search-results__empty">
              <p>{{ t('settings.search.noResults') }}</p>
              <span class="text-xs text-[var(--text-muted)]">
                {{ t('settings.search.noResultsHint') }}
              </span>
            </div>

            <div v-else class="settings-mobile-search-results__list">
              <button
                v-for="(item, idx) in searchResults"
                :key="item.id"
                type="button"
                class="settings-mobile-search-item"
                :class="{ 'is-selected': idx === selectedSearchIndex }"
                :data-settings-search-idx="idx"
                :aria-selected="idx === selectedSearchIndex"
                @mouseenter="selectedSearchIndex = idx"
                @click="openSetting(item)"
              >
                <div class="settings-mobile-search-item__header">
                  <span class="settings-mobile-search-item__title">{{ item.title }}</span>
                  <span class="settings-mobile-search-item__badge">{{ item.categoryName }}</span>
                </div>
                <p class="settings-mobile-search-item__desc">{{ item.desc }}</p>
              </button>
            </div>
          </div>

          <!-- Content Mode B: Normal Hub Overview with Inset Group Cards -->
          <div v-else class="settings-mobile-hub__content">
            <!-- App Identity Hero Card -->
            <div class="settings-mobile-hero">
              <div class="settings-mobile-hero__brand">
                <BrandMark :size="30" class="settings-mobile-hero__icon" />
                <div class="settings-mobile-hero__info">
                  <div class="settings-mobile-hero__name">{{ t('settingsHub.brandName') }} <span class="settings-mobile-hero__ver">v{{ versionLabel }}</span></div>
                  <div class="settings-mobile-hero__desc">{{ t('settingsHub.heroDesc') }}</div>
                </div>
              </div>
              <div class="settings-mobile-hero__status">
                <span class="settings-mobile-hero__dot"></span>
                <span>{{ t('settingsHub.statusReady') }}</span>
              </div>
            </div>

            <!-- Group 1: Quick Preferences -->
            <div class="settings-mobile-group">
              <div class="settings-mobile-group__title">{{ t('settingsHub.quickPrefsTitle') }}</div>
              <div class="settings-mobile-group__card">
                <!-- Theme Swatches Row -->
                <div class="settings-mobile-quick-theme-row">
                  <div class="settings-mobile-row-header">
                    <div class="settings-mobile-icon-badge" style="background: linear-gradient(135deg, #a855f7, #6366f1); box-shadow: 0 2px 6px rgba(168, 85, 247, 0.28);">
                      <SettingCategoryIcon name="basics" :size="16" />
                    </div>
                    <div class="settings-mobile-row-info">
                      <div class="settings-mobile-row-title">{{ t('settingsHub.quickThemeTitle') }}</div>
                      <div class="settings-mobile-row-desc">{{ currentThemeLabel }}</div>
                    </div>
                  </div>
                  <div class="settings-mobile-swatches">
                    <button
                      v-for="th in quickThemes"
                      :key="th.id"
                      type="button"
                      class="settings-mobile-swatch"
                      :class="{ 'is-active': kbSettings.theme === th.id }"
                      @click="setQuickTheme(th.id)"
                    >
                      <div class="settings-mobile-swatch__preview" :style="{ background: th.bg, borderColor: th.border }">
                        <div class="settings-mobile-swatch__paper" :style="{ borderColor: th.border }">
                          <span class="settings-mobile-swatch__line-primary" :style="{ background: th.dot }"></span>
                          <span class="settings-mobile-swatch__line-secondary" :style="{ background: th.border }"></span>
                        </div>
                        <div v-if="kbSettings.theme === th.id" class="settings-mobile-swatch__check-badge">
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12"></polyline>
                          </svg>
                        </div>
                      </div>
                      <span class="settings-mobile-swatch__label">{{ th.label }}</span>
                    </button>
                  </div>
                </div>

                <!-- Font Size Stepper Row -->
                <div class="settings-mobile-row">
                  <div class="settings-mobile-row-header">
                    <div class="settings-mobile-icon-badge" style="background: linear-gradient(135deg, #3b82f6, #1d4ed8); box-shadow: 0 2px 6px rgba(59, 130, 246, 0.28);">
                      <SettingCategoryIcon name="writing" :size="16" />
                    </div>
                    <div class="settings-mobile-row-info">
                      <div class="settings-mobile-row-title">{{ t('settingsHub.fontSizeTitle') }}</div>
                      <div class="settings-mobile-row-desc">{{ t('settingsHub.fontSizeDesc') }}</div>
                    </div>
                  </div>
                  <div class="settings-mobile-stepper">
                    <button
                      type="button"
                      class="settings-mobile-stepper__btn"
                      @click="adjustFontSize(-1)"
                      :disabled="(kbSettings.fontSize || 16) <= 12"
                      aria-label="Decrease font size"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round">
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                      </svg>
                    </button>
                    <span class="settings-mobile-stepper__val">{{ kbSettings.fontSize || 16 }}px</span>
                    <button
                      type="button"
                      class="settings-mobile-stepper__btn"
                      @click="adjustFontSize(1)"
                      :disabled="(kbSettings.fontSize || 16) >= 28"
                      aria-label="Increase font size"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round">
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                      </svg>
                    </button>
                  </div>
                </div>

                <!-- Typewriter Mode Switch Row -->
                <div class="settings-mobile-row">
                  <div class="settings-mobile-row-header">
                    <div class="settings-mobile-icon-badge" style="background: linear-gradient(135deg, #f59e0b, #d97706); box-shadow: 0 2px 6px rgba(245, 158, 11, 0.28);">
                      <SettingCategoryIcon name="writing" :size="16" />
                    </div>
                    <div class="settings-mobile-row-info">
                      <div class="settings-mobile-row-title">{{ t('settingsHub.typewriterTitle') }}</div>
                      <div class="settings-mobile-row-desc">{{ t('settingsHub.typewriterDesc') }}</div>
                    </div>
                  </div>
                  <label class="settings-mobile-switch">
                    <input
                      type="checkbox"
                      :checked="kbSettings.typewriterMode"
                      @change="kbSettings.toggleTypewriterMode()"
                    />
                  </label>
                </div>

                <!-- Writing Stats Switch Row -->
                <div class="settings-mobile-row">
                  <div class="settings-mobile-row-header">
                    <div class="settings-mobile-icon-badge" style="background: linear-gradient(135deg, #10b981, #059669); box-shadow: 0 2px 6px rgba(16, 185, 129, 0.28);">
                      <SettingCategoryIcon name="export" :size="16" />
                    </div>
                    <div class="settings-mobile-row-info">
                      <div class="settings-mobile-row-title">{{ t('settingsHub.writingStatsTitle') }}</div>
                      <div class="settings-mobile-row-desc">{{ t('settingsHub.writingStatsDesc') }}</div>
                    </div>
                  </div>
                  <label class="settings-mobile-switch">
                    <input
                      type="checkbox"
                      :checked="kbSettings.showWritingStats"
                      @change="kbSettings.toggleWritingStats()"
                    />
                  </label>
                </div>
              </div>
            </div>

            <!-- Grouped Inset Category Entries -->
            <div
              v-for="grp in mobileCategoryGroups"
              :key="grp.id"
              class="settings-mobile-group"
            >
              <div class="settings-mobile-group__title">{{ grp.title }}</div>
              <div class="settings-mobile-group__card">
                <button
                  v-for="cat in mobileCategories.filter(c => c.group === grp.id)"
                  :key="cat.id"
                  type="button"
                  class="settings-mobile-entry"
                  @click="openCategory(cat.id)"
                >
                  <div
                    class="settings-mobile-entry__icon-badge"
                    :style="{ background: cat.gradient, boxShadow: `0 2px 8px ${cat.color}33` }"
                  >
                    <SettingCategoryIcon :name="cat.id" :size="17" />
                  </div>
                  <div class="settings-mobile-entry__info">
                    <div class="settings-mobile-entry__name">
                      {{ t(cat.labelKey) }}
                    </div>
                    <div class="settings-mobile-entry__sub">
                      {{ categorySubtitle(cat) }}
                    </div>
                  </div>
                  <div class="settings-mobile-entry__trailing">
                    <span v-if="getCategoryStatusBadge(cat.id)" class="settings-mobile-entry__badge">
                      {{ getCategoryStatusBadge(cat.id) }}
                    </span>
                    <svg class="settings-mobile-entry__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="9 18 15 12 9 6"></polyline>
                    </svg>
                  </div>
                </button>
              </div>
            </div>

            <!-- Config Backup & Transfer Group -->
            <div class="settings-mobile-group">
              <div class="settings-mobile-group__title">{{ t('settingsHub.backupSection') }}</div>
              <div class="settings-mobile-group__card">
                <div class="settings-mobile-backup-row">
                  <button
                    type="button"
                    class="settings-mobile-backup-btn"
                    @click="exportSettingsJson"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span>{{ t('settingsHub.exportConfig') }}</span>
                  </button>
                  <button
                    type="button"
                    class="settings-mobile-backup-btn"
                    @click="triggerImportConfig"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="17 8 12 3 7 8" />
                      <line x1="12" y1="3" x2="12" y2="15" />
                    </svg>
                    <span>{{ t('settingsHub.importConfig') }}</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- Footer App Info -->
            <footer class="settings-mobile-footer">
              <BrandMark :size="24" class="settings-mobile-footer__logo" />
              <div class="settings-mobile-footer__name">{{ t('settingsHub.brandNameFull') }}</div>
              <div class="settings-mobile-footer__motto">
                {{ t('settingsHub.footerMotto') }}
              </div>
            </footer>
          </div>
        </div>

        <!-- ====================================================================
             LEVEL 2: Mobile Subpage
             ==================================================================== -->
        <div v-else class="settings-mobile-subpage">
          <!-- Subpage Top Bar -->
          <header class="settings-mobile-subpage__header">
            <button
              type="button"
              class="settings-mobile-subpage__back-btn"
              @click="goBackToHub"
              :aria-label="backLabel"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6"></polyline>
              </svg>
              <span>{{ settingsTitle }}</span>
            </button>
            <div class="settings-mobile-subpage__title">
              <div
                class="settings-mobile-subpage__title-badge"
                :style="{ background: currentCategoryMeta.gradient }"
              >
                <SettingCategoryIcon :name="currentCategoryMeta.id" :size="15" />
              </div>
              <span>{{ currentCategoryMeta.label }}</span>
            </div>
            <button
              type="button"
              class="settings-mobile-subpage__done-btn"
              @click="emit('close')"
            >
              {{ doneLabel }}
            </button>
          </header>

          <!-- Scrollable Subpage Content Body -->
          <main ref="mobileBodyEl" class="settings-mobile-subpage__body">

            <!-- Tab Panels Component Render -->
            <KeepAlive>
              <component :is="categoryPanels[activeCategory]" />
            </KeepAlive>

            <!-- Subpage Bottom Return Button -->
            <div class="settings-mobile-subpage__footer-nav">
              <button
                type="button"
                class="settings-mobile-subpage__hub-btn"
                @click="goBackToHub"
              >
                ‹ {{ t('settingsHub.backToOverview') }}
              </button>
            </div>
          </main>
        </div>
      </div>
    </transition>
  </Teleport>

  <!-- Desktop Floating Modal Dialog -->
  <DsModal
    v-if="!isNarrow"
    :model-value="open"
    :title="t('settings.title')"
    width="min(820px, calc(100vw - 48px))"
    height="min(640px, calc(100vh - 56px))"
    min-height="min(640px, calc(100vh - 56px))"
    panel-class="settings-modal"
    body-padding="0"
    head-padding="10px 18px"
    @update:model-value="emit('close')"
  >
    <template #header>
      <div class="settings-modal__title-wrap">
        <BrandMark :size="20" class="settings-modal__brand" />
        <h2 class="ds-modal__title">{{ t('settings.title') }}</h2>
      </div>
    </template>
    <!-- C14: Settings search, shared with the mobile hub (same searchQuery/searchResults data) -->
    <div class="settings-desktop-search">
      <div class="settings-desktop-search__inner">
        <svg class="settings-desktop-search__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          class="settings-desktop-search__input"
          :placeholder="t('settings.search.placeholder')"
          @keydown="onSearchKeydown"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="settings-desktop-search__clear"
          aria-label="Clear search"
          @click="clearSearch"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
    </div>

    <!-- Search results replace the two-column layout while querying -->
    <div v-if="searchQuery.trim()" class="settings-desktop-search-results">
      <div class="settings-desktop-search-results__bar">
        <span class="settings-desktop-search-results__count">
          {{ t('settings.search.resultsCount', { n: searchResults.length }) }}
        </span>
        <span v-if="searchResults.length" class="settings-desktop-search-results__hint">
          {{ t('settingsHub.searchResultsHint') }}
        </span>
      </div>

      <div v-if="!searchResults.length" class="settings-desktop-search-results__empty">
        <p>{{ t('settings.search.noResults') }}</p>
        <span>{{ t('settings.search.noResultsHint') }}</span>
      </div>

      <div v-else class="settings-desktop-search-results__list">
        <button
          v-for="(item, idx) in searchResults"
          :key="item.id"
          type="button"
          class="settings-desktop-search-item"
          :class="{ 'is-selected': idx === selectedSearchIndex }"
          :data-settings-search-idx="idx"
          :aria-selected="idx === selectedSearchIndex"
          @mouseenter="selectedSearchIndex = idx"
          @click="openSetting(item)"
        >
          <div class="settings-desktop-search-item__header">
            <span class="settings-desktop-search-item__title">{{ item.title }}</span>
            <span class="settings-desktop-search-item__badge">{{ item.categoryName }}</span>
          </div>
          <p class="settings-desktop-search-item__desc">{{ item.desc }}</p>
        </button>
      </div>
    </div>

    <div v-else class="settings__layout">
      <!-- Left-side category navigation + backup footer -->
      <aside class="settings__sidebar">
        <nav v-jelly-glider="'row'" class="settings__nav">
          <button
            v-for="c in categories"
            :key="c.id"
            class="settings__nav-item"
            :class="{ 'settings__nav-item--active': activeCategory === c.id }"
            @click="activeCategory = c.id"
          >
            <span class="settings__nav-icon" aria-hidden="true">
              <SettingCategoryIcon :name="c.id" :size="14" />
            </span>
            <span class="settings__nav-label">{{ t(c.labelKey) }}</span>
          </button>
        </nav>

        <div class="settings__nav-footer">
          <button
            type="button"
            class="settings__backup-btn"
            :title="t('settingsHub.exportConfig')"
            @click="exportSettingsJson"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <span>{{ t('settingsHub.exportConfig') }}</span>
          </button>
          <button
            type="button"
            class="settings__backup-btn"
            :title="t('settingsHub.importConfig')"
            @click="triggerImportConfig"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <span>{{ t('settingsHub.importConfig') }}</span>
          </button>
        </div>
      </aside>

      <!-- Right-side content body -->
      <div ref="bodyEl" class="settings__body">
        <div class="settings__category-header">
          <h2>{{ t(currentCategoryMeta.labelKey) }}</h2>
          <p class="settings__category-desc">{{ currentCategoryMeta.desc }}</p>
        </div>

        <!-- Category Tab Panels -->
        <KeepAlive>
          <component :is="categoryPanels[activeCategory]" />
        </KeepAlive>
      </div>
    </div>
  </DsModal>
</template>

<style scoped>
/* ==========================================================================
   Desktop Modal Styles (820px two-column modal)
   ========================================================================== */
.settings-modal__title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  user-select: none;
}
.settings-modal__brand {
  flex-shrink: 0;
  border-radius: 5px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}
.settings-modal__title-wrap .ds-modal__title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.settings__layout {
  flex: 1 1 0%;
  display: flex;
  min-height: 0;
  height: auto;
  overflow: hidden;
}

/* ==========================================================================
   Desktop Settings Search (C14: same searchQuery/searchResults as mobile hub)
   ========================================================================== */
.settings-desktop-search {
  flex-shrink: 0;
  padding: 8px 16px;
  background: var(--bg-elev);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
}
.settings-desktop-search__inner {
  display: flex;
  align-items: center;
  height: 36px;
  padding: 0 12px;
  background: color-mix(in srgb, var(--text) 4.5%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--border) 88%, transparent);
  border-radius: 10px;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background-color 0.16s ease;
}
.settings-desktop-search__inner:focus-within {
  background: var(--bg-elev);
  border-color: var(--accent, #ea580c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent, #ea580c) 16%, transparent);
}
.settings-desktop-search__icon {
  color: var(--text-muted);
  margin-right: 8px;
  flex-shrink: 0;
}
.settings-desktop-search__input {
  flex: 1;
  height: 100% !important;
  padding: 0 !important;
  background: transparent !important;
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
  font-size: 13px;
  color: var(--text);
}
.settings-desktop-search__clear {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  margin-left: 6px;
  border: none;
  border-radius: 50%;
  background: color-mix(in srgb, var(--text-muted) 22%, transparent);
  color: var(--text);
  cursor: pointer;
}
.settings-hidden-file-input {
  display: none;
}

.settings-desktop-search-results {
  flex: 1 1 0%;
  min-height: 0;
  height: auto;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 12px 16px 18px;
}
.settings-desktop-search-results__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.settings-desktop-search-results__count {
  font-size: 12px;
  color: var(--text-muted);
}
.settings-desktop-search-results__hint {
  font-size: 11px;
  color: var(--text-muted);
  opacity: 0.85;
}
.settings-desktop-search-results__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 48px 16px;
  text-align: center;
}
.settings-desktop-search-results__empty p {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--text);
}
.settings-desktop-search-results__empty span {
  font-size: 12px;
  color: var(--text-muted);
}
.settings-desktop-search-results__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.settings-desktop-search-item {
  text-align: start;
  font: inherit;
  color: inherit;
  padding: 11px 14px;
  background: var(--bg-elev);
  border: 1px solid color-mix(in srgb, var(--border) 84%, transparent);
  border-radius: 12px;
  cursor: pointer;
  transition: border-color 0.16s ease, background-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
}
.settings-desktop-search-item:hover,
.settings-desktop-search-item.is-selected {
  border-color: color-mix(in srgb, var(--accent, #ea580c) 55%, var(--border));
  background: color-mix(in srgb, var(--accent, #ea580c) 6%, var(--bg-elev));
  transform: translateY(-1px);
  box-shadow: 0 4px 12px color-mix(in srgb, var(--accent, #ea580c) 12%, transparent);
}
.settings-desktop-search-item__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 3px;
}
.settings-desktop-search-item__title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}
.settings-desktop-search-item__badge {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent, #ea580c) 12%, transparent);
  color: var(--accent, #ea580c);
}
.settings-desktop-search-item__desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.45;
}

/* Search-hit anchor flash (C14): rows tagged with data-setting-anchor in the
   settings tabs highlight briefly after a search result is clicked. */
:deep([data-setting-anchor]) {
  transition: background-color 0.4s ease, box-shadow 0.4s ease;
}
:deep([data-setting-anchor].is-anchor-highlighted) {
  background: color-mix(in srgb, var(--accent, #ea580c) 12%, transparent) !important;
  box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--accent, #ea580c) 45%, transparent);
  border-radius: 8px;
}
.settings__sidebar {
  width: 164px;
  flex-shrink: 0;
  border-right: 1px solid color-mix(in srgb, var(--border) 78%, transparent);
  background: color-mix(in srgb, var(--bg-elev) 76%, var(--bg));
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.settings__nav {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 9px;
  gap: 3px;
  overflow-x: hidden;
  overflow-y: auto;
  --jelly-bg: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent) 14%, var(--bg-elev)),
    color-mix(in srgb, var(--accent) 7%, var(--bg-elev))
  );
  --jelly-radius: 10px;
  --jelly-shadow: 0 3px 10px color-mix(in srgb, var(--accent) 12%, transparent),
    inset 0 0 0 1px color-mix(in srgb, var(--accent) 26%, transparent);
}
.settings__nav-footer {
  flex-shrink: 0;
  padding: 8px 9px 10px;
  border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.settings__backup-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border) 82%, transparent);
  background: var(--bg-elev);
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.14s ease, border-color 0.14s ease, background-color 0.14s ease;
}
.settings__backup-btn svg {
  flex-shrink: 0;
}
.settings__backup-btn span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.settings__backup-btn:hover {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  background: color-mix(in srgb, var(--accent) 6%, var(--bg-elev));
}
.settings-mobile-search-item.is-selected {
  border-color: color-mix(in srgb, var(--accent, #ea580c) 55%, var(--border));
  background: color-mix(in srgb, var(--accent, #ea580c) 6%, var(--bg-elev));
}
.settings-mobile-backup-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 12px;
}
.settings-mobile-backup-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  background: color-mix(in srgb, var(--text) 3%, var(--bg));
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.settings-mobile-backup-btn:active {
  background: color-mix(in srgb, var(--accent) 10%, var(--bg));
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
}
.settings__nav-item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  padding: 7px 10px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-muted);
  background: transparent;
  border: none;
  border-radius: 10px;
  cursor: pointer;
  text-align: left;
  font: inherit;
  transition: color 0.16s ease, background-color 0.16s ease;
  white-space: nowrap;
}
.settings__nav-icon {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--text) 6%, transparent);
  color: var(--text-muted);
  transition: color 0.16s ease, background-color 0.16s ease;
}
.settings__nav-item:hover:not(.settings__nav-item--active) {
  background: color-mix(in srgb, var(--accent) 6%, var(--bg-hover));
  color: var(--text);
}
.settings__nav-item:hover:not(.settings__nav-item--active) .settings__nav-icon {
  color: var(--text);
}
.settings__nav-item:focus,
.settings__nav-item:focus-visible {
  outline: none;
}
.settings__nav-item--active {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  font-weight: 600;
}
.settings__nav-item--active .settings__nav-icon {
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  color: var(--accent);
}
.settings__nav[data-jelly-ready="true"] .settings__nav-item--active {
  background: transparent;
}

.settings__body {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  padding: 12px 20px 24px 20px;
  overflow-y: auto;
  scrollbar-gutter: stable;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.settings__category-header {
  margin-bottom: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
}
.settings__category-header h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.015em;
}
.settings__category-desc {
  margin: 3px 0 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
}

.settings__body::-webkit-scrollbar,
.settings__nav::-webkit-scrollbar {
  width: 5px;
  height: 5px;
}
.settings__body::-webkit-scrollbar-track,
.settings__nav::-webkit-scrollbar-track {
  background: transparent;
}
.settings__body::-webkit-scrollbar-thumb,
.settings__nav::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--text-muted) 28%, transparent);
  border-radius: 9999px;
  transition: background 0.15s ease;
}

/* ==========================================================================
   Mobile Full-Screen Container & Push Transitions
   ========================================================================== */
.settings-mobile-page {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100%;
  height: 100dvh;
  z-index: 10000;
  background: var(--bg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
}

.settings-mobile-slide-enter-active,
.settings-mobile-slide-leave-active {
  transition: transform 0.28s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.22s ease;
}
.settings-mobile-slide-enter-from,
.settings-mobile-slide-leave-to {
  transform: translateX(100%);
  opacity: 0.92;
}

/* ==========================================================================
   LEVEL 1: Mobile Settings Hub Styles
   ========================================================================== */
.settings-mobile-hub {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  overflow: hidden;
}

.settings-mobile-hub__header {
  height: calc(52px + env(safe-area-inset-top, 0px));
  padding-top: env(safe-area-inset-top, 0px);
  padding-left: 16px;
  padding-right: 16px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  box-sizing: border-box;
  z-index: 10;
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
}

.settings-mobile-hub__brand-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
}
.settings-mobile-hub__logo-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent, #ea580c) 12%, transparent);
  flex-shrink: 0;
}
.settings-mobile-hub__brand-icon {
  border-radius: 5px;
}
.settings-mobile-hub__title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.02em;
}

.settings-mobile-hub__done-btn {
  background: transparent;
  border: none;
  color: var(--accent, #ea580c);
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  padding: 6px 4px;
  transition: opacity 0.15s ease, transform 0.1s ease;
}
.settings-mobile-hub__done-btn:active {
  opacity: 0.65;
  transform: scale(0.96);
}

/* iOS-style Embedded Search Bar */
.settings-mobile-search {
  padding: 10px 16px;
  background: var(--bg-elev);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  flex-shrink: 0;
}
.settings-mobile-search__inner {
  display: flex;
  align-items: center;
  background: color-mix(in srgb, var(--text) 6%, var(--bg));
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 0 10px;
  height: 38px;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.settings-mobile-search__inner:focus-within {
  border-color: var(--accent, #ea580c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent, #ea580c) 18%, transparent);
}
.settings-mobile-search__icon {
  color: var(--text-muted);
  margin-right: 8px;
  flex-shrink: 0;
}
.settings-mobile-search__input {
  flex: 1;
  background: transparent !important;
  border: none !important;
  outline: none !important;
  box-shadow: none !important;
  font-size: 14px;
  color: var(--text);
  padding: 0 !important;
  height: 100% !important;
}
.settings-mobile-search__clear {
  background: color-mix(in srgb, var(--text-muted) 22%, transparent);
  border: none;
  border-radius: 50%;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text);
  cursor: pointer;
  padding: 0;
  margin-left: 6px;
}

/* Search Results View */
.settings-mobile-search-results {
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 14px 16px calc(48px + env(safe-area-inset-bottom, 20px));
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.settings-mobile-search-results::-webkit-scrollbar {
  display: none;
}
.settings-mobile-search-results__count {
  font-size: 12.5px;
  color: var(--text-muted);
  margin-bottom: 10px;
  padding-left: 2px;
}
.settings-mobile-search-results__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 48px 16px;
  text-align: center;
}
.settings-mobile-search-results__empty p {
  margin: 6px 0 2px 0;
  font-size: 14.5px;
  font-weight: 500;
  color: var(--text);
}
.settings-mobile-search-results__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.settings-mobile-search-item {
  width: 100%;
  text-align: start;
  font: inherit;
  color: inherit;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 14px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.settings-mobile-search-item:active {
  transform: scale(0.99);
  border-color: var(--accent, #ea580c);
  background: color-mix(in srgb, var(--accent, #ea580c) 5%, var(--bg-elev));
}
.settings-mobile-search-item__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
}
.settings-mobile-search-item__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}
.settings-mobile-search-item__badge {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent, #ea580c) 12%, transparent);
  color: var(--accent, #ea580c);
  font-weight: 500;
}
.settings-mobile-search-item__desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.45;
}

/* Hub Normal Content */
.settings-mobile-hub__content {
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 14px 16px calc(56px + env(safe-area-inset-bottom, 24px));
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.settings-mobile-hub__content::-webkit-scrollbar {
  display: none;
}

/* App Identity Hero Card */
.settings-mobile-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  margin-bottom: 18px;
  background: color-mix(in srgb, var(--accent, #ea580c) 5%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--accent, #ea580c) 18%, var(--border));
  border-radius: 14px;
}
.settings-mobile-hero__brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.settings-mobile-hero__icon {
  border-radius: 8px;
  flex-shrink: 0;
}
.settings-mobile-hero__info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.settings-mobile-hero__name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  display: flex;
  align-items: center;
  gap: 6px;
}
.settings-mobile-hero__ver {
  font-size: 10.5px;
  font-weight: 500;
  padding: 1px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--accent, #ea580c) 14%, transparent);
  color: var(--accent, #ea580c);
}
.settings-mobile-hero__desc {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.settings-mobile-hero__status {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted);
  flex-shrink: 0;
  margin-left: 8px;
}
.settings-mobile-hero__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 6px #10b98188;
}

/* Grouped Inset Cards (iOS-Style) */
.settings-mobile-group {
  margin-bottom: 20px;
}
.settings-mobile-group__title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-muted);
  margin-left: 8px;
  margin-bottom: 7px;
  letter-spacing: 0.02em;
}
.settings-mobile-group__card {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.03);
}

/* Category Entry Item */
.settings-mobile-entry {
  width: 100%;
  text-align: start;
  background: transparent;
  border: 0;
  font: inherit;
  color: inherit;
  display: flex;
  align-items: center;
  padding: 12px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  cursor: pointer;
  transition: background 0.12s ease;
  user-select: none;
  min-height: 58px;
  box-sizing: border-box;
}
.settings-mobile-entry:last-child {
  border-bottom: none;
}
.settings-mobile-entry:active {
  background: color-mix(in srgb, var(--text) 5%, var(--bg-elev));
}
.settings-mobile-entry__icon-badge {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  margin-right: 12px;
  flex-shrink: 0;
}
.settings-mobile-entry__info {
  flex: 1;
  min-width: 0;
}
.settings-mobile-entry__name {
  font-size: 15px;
  font-weight: 500;
  color: var(--text);
  line-height: 1.35;
}
.settings-mobile-entry__sub {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.4;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.settings-mobile-entry__trailing {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: 8px;
  flex-shrink: 0;
}
.settings-mobile-entry__badge {
  font-size: 12.5px;
  color: var(--text-muted);
  font-weight: 400;
}
.settings-mobile-entry__chevron {
  color: var(--text-muted);
  opacity: 0.6;
  flex-shrink: 0;
}

/* Quick Preference Rows */
.settings-mobile-quick-theme-row {
  padding: 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
}
.settings-mobile-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  min-height: 56px;
  box-sizing: border-box;
}
.settings-mobile-row:last-child {
  border-bottom: none;
}
.settings-mobile-row-header {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}
.settings-mobile-icon-badge {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  flex-shrink: 0;
}
.settings-mobile-row-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.settings-mobile-row-title {
  font-size: 14.5px;
  font-weight: 500;
  color: var(--text);
  line-height: 1.35;
}
.settings-mobile-row-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 1px;
}

/* Theme Swatches Selector */
.settings-mobile-swatches {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-top: 12px;
}
.settings-mobile-swatch {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 4px 0;
  transition: transform 0.12s ease;
}
.settings-mobile-swatch:active {
  transform: scale(0.96);
}
.settings-mobile-swatch__preview {
  position: relative;
  width: 100%;
  height: 48px;
  border-radius: 8px;
  border: 1.5px solid;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.settings-mobile-swatch.is-active .settings-mobile-swatch__preview {
  border-color: var(--accent, #ea580c) !important;
  box-shadow: 0 0 0 2px var(--accent, #ea580c);
}
.settings-mobile-swatch__paper {
  width: 68%;
  height: 60%;
  border-radius: 4px;
  border: 1px solid;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  padding: 3px 4px;
  background: rgba(125, 125, 125, 0.08);
}
.settings-mobile-swatch__line-primary {
  display: block;
  height: 3px;
  border-radius: 2px;
  width: 65%;
}
.settings-mobile-swatch__line-secondary {
  display: block;
  height: 2px;
  border-radius: 2px;
  width: 90%;
}
.settings-mobile-swatch__check-badge {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--accent, #ea580c);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}
.settings-mobile-swatch__label {
  font-size: 11.5px;
  color: var(--text);
  font-weight: 500;
}
.settings-mobile-swatch.is-active .settings-mobile-swatch__label {
  color: var(--accent, #ea580c);
  font-weight: 600;
}

/* Stepper */
.settings-mobile-stepper {
  display: flex;
  align-items: center;
  background: color-mix(in srgb, var(--text) 5%, var(--bg));
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
.settings-mobile-stepper__btn {
  background: transparent;
  border: none;
  width: 36px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--accent, #ea580c);
  cursor: pointer;
  transition: background 0.12s;
}
.settings-mobile-stepper__btn:active:not(:disabled) {
  background: color-mix(in srgb, var(--accent, #ea580c) 15%, transparent);
}
.settings-mobile-stepper__btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}
.settings-mobile-stepper__val {
  min-width: 44px;
  text-align: center;
  font-size: 13px;
  font-weight: 600;
  font-family: var(--font-mono, monospace);
  color: var(--text);
}

/* Native iOS-style Fluid Switch Toggles (Applies to all checkboxes on mobile!) */
.settings-mobile-page input[type='checkbox'] {
  appearance: none !important;
  -webkit-appearance: none !important;
  width: 46px !important;
  min-width: 46px !important;
  max-width: 46px !important;
  height: 27px !important;
  border-radius: 27px !important;
  background: color-mix(in srgb, var(--text-faint, #888) 45%, transparent) !important;
  cursor: pointer !important;
  position: relative !important;
  outline: none !important;
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent) !important;
  flex-shrink: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  transition: background-color 0.22s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.22s ease !important;
  box-sizing: border-box !important;
}
.settings-mobile-page input[type='checkbox']::after {
  content: '' !important;
  position: absolute !important;
  top: 2px !important;
  left: 2px !important;
  width: 21px !important;
  height: 21px !important;
  border-radius: 999px !important;
  background: #ffffff !important;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.25), 0 0 1px rgba(0, 0, 0, 0.15) !important;
  transition:
    transform var(--dur-jelly, 340ms) var(--ease-jelly, cubic-bezier(0.34, 1.56, 0.64, 1)),
    width 160ms ease !important;
}
.settings-mobile-page input[type='checkbox']:active::after {
  width: 25px !important;
}
.settings-mobile-page input[type='checkbox']:checked {
  background: var(--accent, #ea580c) !important;
  border-color: var(--accent, #ea580c) !important;
}
.settings-mobile-page input[type='checkbox']:checked::after {
  transform: translateX(19px) !important;
}
.settings-mobile-page input[type='checkbox']:checked:active::after {
  transform: translateX(15px) !important;
}

/* Footer App Info */
.settings-mobile-footer {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 16px 12px;
  text-align: center;
}
.settings-mobile-footer__logo {
  border-radius: 6px;
  margin-bottom: 6px;
  opacity: 0.9;
}
.settings-mobile-footer__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.settings-mobile-footer__motto {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
}

/* ==========================================================================
   LEVEL 2: Mobile Subpage Styles
   ========================================================================== */
.settings-mobile-subpage {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  overflow: hidden;
}

.settings-mobile-subpage__header {
  height: calc(52px + env(safe-area-inset-top, 0px));
  padding-top: env(safe-area-inset-top, 0px);
  padding-left: 8px;
  padding-right: 16px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  box-sizing: border-box;
  z-index: 10;
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
}

.settings-mobile-subpage__back-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  background: transparent;
  border: none;
  color: var(--accent, #ea580c);
  font-size: 16px;
  font-weight: 500;
  cursor: pointer;
  padding: 6px 8px;
  border-radius: 6px;
  transition: opacity 0.15s ease;
  user-select: none;
}
.settings-mobile-subpage__back-btn:active {
  opacity: 0.65;
}

.settings-mobile-subpage__title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
  letter-spacing: -0.01em;
}

.settings-mobile-subpage__title-badge {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  flex-shrink: 0;
}

.settings-mobile-subpage__done-btn {
  background: transparent;
  border: none;
  color: var(--accent, #ea580c);
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  padding: 6px 4px;
  transition: opacity 0.15s ease;
}
.settings-mobile-subpage__done-btn:active {
  opacity: 0.65;
}

/* Subpage Scrollable Body */
.settings-mobile-subpage__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 14px 16px calc(64px + env(safe-area-inset-bottom, 24px)) 16px;
  background: var(--bg);
  box-sizing: border-box;
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.settings-mobile-subpage__body::-webkit-scrollbar {
  display: none;
}

.settings-mobile-subpage__footer-nav {
  margin-top: 28px;
  display: flex;
  justify-content: center;
}
.settings-mobile-subpage__hub-btn {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  color: var(--accent, #ea580c);
  font-size: 13.5px;
  font-weight: 500;
  padding: 10px 24px;
  border-radius: 22px;
  cursor: pointer;
  transition: all 0.15s ease;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}
.settings-mobile-subpage__hub-btn:active {
  transform: scale(0.97);
  background: var(--bg-hover);
}
</style>

<style>
/* Teleported DsModal panel overrides (must be non-scoped to reach <Teleport to="body">) */
.settings-modal.ds-modal__panel {
  width: min(820px, calc(100vw - 48px));
  height: min(640px, calc(100vh - 56px));
  min-height: min(640px, calc(100vh - 56px));
  max-height: min(640px, calc(100vh - 56px));
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  box-shadow: 0 24px 64px -14px rgba(15, 23, 42, 0.32);
  overflow: hidden;
}
.settings-modal.ds-modal__panel .ds-modal__body {
  flex: 1 1 0%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.settings-modal.ds-modal__panel .ds-modal__head {
  border-bottom: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  background: var(--bg-elev);
}
</style>
