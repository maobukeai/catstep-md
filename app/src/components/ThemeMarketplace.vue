<script setup lang="ts">
/**
 * Catstep MD Theme Marketplace 2.0 — 3-Tier Theme Ecosystem:
 *
 * 1. Built-in — 100% offline, official hand-crafted vector cards, zero external network dependency.
 * 2. Typora Gallery — Real-time GitHub community themes with star counts, direct repo links,
 *    and dual-channel resilient CDN acceleration.
 * 3. Installed — Manage and inspect locally installed custom theme files in <config_dir>/themes.
 *
 * Plus: Aurora Live Markdown Preview Bar, Favorite pinning & filtering, Day/Night quick pairing,
 * and Direct GitHub URL installation.
 */
import { ref, computed, onMounted, watch, onBeforeUnmount } from 'vue';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  useThemesStore,
  resolveThemeTone,
  type ThemeManifestEntry,
  type TyporaThemeEntry,
  type GitHubRepoSummary,
  type DiscoveredCssFile,
} from '../stores/themes';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { useI18n } from '../i18n';
import { isValidTheme } from '../lib/themes';
import type { Theme } from '../types';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const themes = useThemesStore();
const settings = useSettingsStore();
const toasts = useToastsStore();
const { t } = useI18n();

// 1. Top-Level Mode: 'builtin' | 'typora' | 'github' | 'installed'
type MarketMode = 'builtin' | 'typora' | 'github' | 'installed';
const marketMode = ref<MarketMode>('builtin');

// Live Preview Bar state (default expanded for instant visual feedback)
const showLivePreview = ref(true);
const previewTaskOpenChecked = ref(false);

// 2. Sub-category and Search filters
const searchQuery = ref('');
type BuiltinCategory = 'all' | 'favorites' | 'light' | 'dark';
const builtinCategory = ref<BuiltinCategory>('all');

type TyporaCategory = 'all' | 'favorites' | 'light' | 'dark' | 'stars' | 'chinese' | 'developer' | 'reading';
const typoraCategory = ref<TyporaCategory>('all');

const installedFavoritesOnly = ref(false);

// GitHub Live Exploration state
const githubSearchInput = ref('');
const githubSearchTopic = ref('');
const githubSortMode = ref<'stars' | 'updated'>('stars');
const isSniffingRepo = ref<Record<string, boolean>>({});

// Variant Picker Modal state
const variantModalOpen = ref(false);
const variantModalRepo = ref<GitHubRepoSummary | null>(null);
const variantModalFiles = ref<DiscoveredCssFile[]>([]);
const variantModalSelected = ref<DiscoveredCssFile | null>(null);
const isInstallingVariant = ref(false);

// Custom GitHub URL installation modal state
const showUrlModal = ref(false);
const customUrlInput = ref('');
const isInstallingUrl = ref(false);

onMounted(() => {
  if (themes.manifest === null) {
    void themes.loadManifest();
  }
  if (themes.typoraManifest === null) {
    void themes.loadTyporaManifest();
  }
  void themes.refreshInstalled();
});

watch(marketMode, (mode) => {
  searchQuery.value = '';
  if (mode === 'typora' && themes.typoraManifest === null) {
    void themes.loadTyporaManifest();
  }
  if (mode === 'github' && themes.githubRepos.length === 0 && !themes.githubLoading) {
    void triggerGitHubSearch();
  }
  void themes.refreshInstalled();
});

// Counts
const builtinCount = computed(() => themes.manifest?.themes?.length || 9);
const typoraCount = computed(() => themes.typoraManifest?.themes?.length || 36);
const installedCount = computed(() => themes.installed.length);

const builtinFavoriteCount = computed(() =>
  (themes.manifest?.themes ?? []).filter((th) => themes.isFavorite(th.id)).length
);
const typoraFavoriteCount = computed(() =>
  (themes.typoraManifest?.themes ?? []).filter((th) => themes.isFavorite(th.id)).length
);
const installedFavoriteCount = computed(() =>
  themes.installed.filter((th) => themes.isFavorite(th.id)).length
);

// Active theme display name for the Live Preview Bar
const activeThemeLabel = computed(() => {
  const activeId = settings.activeCustomThemeId || settings.theme;
  const builtin = themes.manifest?.themes?.find((th) => th.id === activeId);
  if (builtin) return builtin.name;
  const typora = themes.typoraManifest?.themes?.find((th) => th.id === activeId);
  if (typora) return typora.name;
  const installed = themes.installedById[activeId];
  if (installed?.name) return installed.name;
  return activeId || 'github-light';
});

// Parse inline `code` and ==highlight== inside the localized preview body safely (no v-html)
interface PreviewSegment {
  type: 'text' | 'code' | 'mark';
  value: string;
}

const previewBodySegments = computed<PreviewSegment[]>(() => {
  const raw = t('themeMarketPro.previewBody');
  const out: PreviewSegment[] = [];
  const regex = /(==[^=]+==|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      out.push({ type: 'text', value: raw.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('==') && token.endsWith('==')) {
      out.push({ type: 'mark', value: token.slice(2, -2) });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      out.push({ type: 'code', value: token.slice(1, -1) });
    } else {
      out.push({ type: 'text', value: token });
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < raw.length) {
    out.push({ type: 'text', value: raw.slice(lastIndex) });
  }
  return out;
});

// Stable favorite-first sorter
function sortFavoritesFirst<T extends { id: string }>(items: T[]): T[] {
  if (themes.favoriteThemeIds.length === 0) return items;
  const favSet = new Set(themes.favoriteThemeIds);
  const favs: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    if (favSet.has(item.id)) favs.push(item);
    else rest.push(item);
  }
  return [...favs, ...rest];
}

// Helpers
function isThemeActive(id: string): boolean {
  if (settings.activeCustomThemeId === id) return true;
  if (isValidTheme(id) && settings.theme === id && !settings.customCssPath) return true;
  const installed = themes.installedById[id];
  if (!installed) return false;
  return settings.customCssPath === installed.path;
}

function isThemeInstalled(id: string): boolean {
  return themes.installedById[id] !== undefined;
}

function getBuiltinTone(theme: ThemeManifestEntry): 'light' | 'dark' {
  return (theme.tags ?? []).includes('dark') ? 'dark' : 'light';
}

function onToggleFavorite(id: string) {
  themes.toggleFavorite(id);
}

// Filtered Local Built-in themes (favorites pinned to top)
const filteredBuiltinThemes = computed(() => {
  let list = themes.manifest?.themes ?? [];
  if (builtinCategory.value === 'favorites') {
    list = list.filter((th) => themes.isFavorite(th.id));
  } else if (builtinCategory.value === 'light') {
    list = list.filter((th) => th.tags?.includes('light'));
  } else if (builtinCategory.value === 'dark') {
    list = list.filter((th) => th.tags?.includes('dark'));
  }

  const q = searchQuery.value.trim().toLowerCase();
  if (q) {
    list = list.filter((th) => {
      return (
        th.name.toLowerCase().includes(q) ||
        th.author.toLowerCase().includes(q) ||
        th.description.toLowerCase().includes(q) ||
        (th.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }
  return sortFavoritesFirst(list);
});

// Filtered Typora Online themes (favorites pinned to top)
const filteredTyporaThemes = computed(() => {
  let list = themes.typoraManifest?.themes ?? [];
  if (typoraCategory.value === 'favorites') {
    list = list.filter((th) => themes.isFavorite(th.id));
  } else if (typoraCategory.value === 'light') {
    list = list.filter((th) => th.tone === 'light' || th.tags?.includes('light'));
  } else if (typoraCategory.value === 'dark') {
    list = list.filter((th) => th.tone === 'dark' || th.tags?.includes('dark'));
  } else if (typoraCategory.value === 'stars') {
    list = [...list].sort((a, b) => {
      const parseStars = (s?: string) => {
        if (!s) return 0;
        if (s.endsWith('k')) return parseFloat(s) * 1000;
        return parseFloat(s) || 0;
      };
      return parseStars(b.stars) - parseStars(a.stars);
    });
  } else if (typoraCategory.value === 'chinese') {
    list = list.filter((th) => th.tags?.includes('chinese') || th.tags?.includes('academic') || th.tags?.includes('serif'));
  } else if (typoraCategory.value === 'developer') {
    list = list.filter((th) => th.tags?.includes('developer') || th.tags?.includes('contrast') || th.tags?.includes('neon') || th.tags?.includes('code') || th.tags?.includes('atom'));
  } else if (typoraCategory.value === 'reading') {
    list = list.filter((th) => th.tags?.includes('reading') || th.tags?.includes('zen') || th.tags?.includes('nature') || th.tags?.includes('warm') || th.tags?.includes('pink') || th.tags?.includes('mint'));
  }

  const q = searchQuery.value.trim().toLowerCase();
  if (q) {
    list = list.filter((th) => {
      return (
        th.name.toLowerCase().includes(q) ||
        th.author.toLowerCase().includes(q) ||
        th.description.toLowerCase().includes(q) ||
        (th.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }
  return sortFavoritesFirst(list);
});

// Filtered Installed themes list (favorites pinned to top)
const filteredInstalledThemes = computed(() => {
  let list = themes.installed.map((inst) => {
    const builtin = themes.manifest?.themes?.find((tItem) => tItem.id === inst.id);
    const typora = themes.typoraManifest?.themes?.find((tItem) => tItem.id === inst.id);
    const isDarkHint = inst.id.toLowerCase().includes('dark') || inst.id.toLowerCase().includes('night');
    return {
      id: inst.id,
      name: builtin?.name || typora?.name || inst.name || inst.id,
      author: builtin?.author || typora?.author || inst.author || (inst.id.startsWith('custom-') || inst.id.startsWith('gh-') ? 'GitHub' : 'User'),
      description:
        builtin?.description ||
        typora?.description ||
        t('themeMarketPro.localCustomDesc'),
      preview: builtin?.preview || typora?.preview,
      tags: builtin?.tags || typora?.tags || ['installed'],
      path: inst.path,
      isTypora: typora !== undefined,
      repo: typora?.repo,
      tone: (inst.tone || typora?.tone || (builtin?.tags?.includes('dark') || isDarkHint ? 'dark' : 'light')) as 'light' | 'dark',
      bg_color: inst.bg_color,
      text_color: inst.text_color,
      accent_color: inst.accent_color,
    };
  });

  if (installedFavoritesOnly.value) {
    list = list.filter((th) => themes.isFavorite(th.id));
  }

  const q = searchQuery.value.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (th) =>
        th.name.toLowerCase().includes(q) ||
        th.id.toLowerCase().includes(q) ||
        th.description.toLowerCase().includes(q)
    );
  }
  return sortFavoritesFirst(list);
});

// Error message sanitizer for Tauri IPC Err(String) rejections
function formatErrorMessage(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && 'message' in e && typeof (e as any).message === 'string') {
    return (e as any).message;
  }
  return String(e || t('themeMarketPro.unknownError'));
}

// Activate an installed theme
function onActivateInstalled(id: string, path: string, tone?: 'light' | 'dark') {
  settings.setActiveCustomThemeId(id);
  settings.setCustomCssPath(path);
  if (isValidTheme(id)) {
    settings.setTheme(id as Theme);
  } else {
    const effTone = tone || resolveThemeTone({ id, path });
    settings.setTheme(effTone === 'dark' ? 'night' : 'github-light');
  }
  toasts.success(t('themes.activated'));
}

// Core helper to apply a built-in theme (works in both Tauri desktop & browser preview)
async function applyBuiltinTheme(theme: ThemeManifestEntry, opts?: { silent?: boolean }) {
  try {
    const installed = themes.installedById[theme.id];
    const path = installed ? installed.path : await themes.install(theme);
    settings.setActiveCustomThemeId(theme.id);
    settings.setCustomCssPath(path);
    if (isValidTheme(theme.id)) {
      settings.setTheme(theme.id as Theme);
    } else {
      const tone = getBuiltinTone(theme);
      settings.setTheme(tone === 'dark' ? 'night' : 'github-light');
    }
    if (!opts?.silent) {
      toasts.success(t('themes.activatedName', { name: theme.name }));
    }
  } catch (e) {
    toasts.error(t('themes.installFailed', { error: formatErrorMessage(e) }));
  }
}

// Built-in install & apply
async function onInstallBuiltin(theme: ThemeManifestEntry) {
  await applyBuiltinTheme(theme);
}

// Clicking any built-in card switches immediately so Live Preview reflects the new theme
async function onSelectBuiltinCard(theme: ThemeManifestEntry) {
  if (themes.installingId === theme.id) return;
  if (isThemeActive(theme.id)) return;
  await applyBuiltinTheme(theme);
}

// Quick Day / Night default theme pairing
async function onPairDayNight(theme: ThemeManifestEntry, tone: 'light' | 'dark') {
  const mode = tone === 'dark' ? 'night' : 'day';
  themes.setPairedTheme(mode, theme.id);

  // Sync with settings.lastLightTheme / lastDarkTheme if supported by settings store
  const settingsRecord = settings as unknown as Record<string, unknown>;
  const targetKey = tone === 'dark' ? 'lastDarkTheme' : 'lastLightTheme';
  if (targetKey in settingsRecord && isValidTheme(theme.id)) {
    settingsRecord[targetKey] = theme.id;
    if (typeof settings.persist === 'function') {
      settings.persist();
    }
  }

  // Safely apply the theme directly so Live Preview updates immediately
  await applyBuiltinTheme(theme, { silent: true });
  toasts.success(t(tone === 'dark' ? 'themeMarketPro.setNightDone' : 'themeMarketPro.setDayDone'));
}

// Typora theme online download & apply
async function onInstallTypora(theme: TyporaThemeEntry) {
  try {
    const path = await themes.installTyporaTheme(theme);
    settings.setActiveCustomThemeId(theme.id);
    settings.setCustomCssPath(path);
    const tone = theme.tone || (theme.tags?.includes('dark') ? 'dark' : undefined) || resolveThemeTone({ id: theme.id, name: theme.name });
    settings.setTheme(tone === 'dark' ? 'night' : 'github-light');
    toasts.success(t('themes.installedAndApplied', { name: theme.name }));
  } catch (e) {
    toasts.error(t('themes.githubInstallFailed', { error: formatErrorMessage(e) }));
  }
}

// Uninstall theme
async function onUninstall(id: string, name?: string) {
  try {
    const wasActive = settings.activeCustomThemeId === id;
    await themes.uninstall(id);
    if (wasActive) {
      settings.setActiveCustomThemeId('');
      settings.setCustomCssPath('');
      settings.setTheme('github-light');
    }
    toasts.success(t('themes.uninstalled', { name: name || id }));
  } catch (e) {
    toasts.error(t('themes.uninstallFailed', { error: formatErrorMessage(e) }));
  }
}

// Install from user-provided GitHub / CSS URL
async function onInstallCustomUrl() {
  const url = customUrlInput.value.trim();
  if (!url || isInstallingUrl.value) return;
  isInstallingUrl.value = true;
  try {
    const files = await themes.sniffGitHubRepo(url);
    if (!files || files.length === 0) {
      toasts.error(t('themes.noCssInLink'));
      return;
    }
    if (files.length === 1) {
      const file = files[0];
      const path = await themes.installDiscoveredTheme(file);
      settings.setActiveCustomThemeId(file.id);
      settings.setCustomCssPath(path);
      settings.setTheme(file.is_dark ? 'night' : 'github-light');
      toasts.success(t('themes.installed', { name: file.name }));
      customUrlInput.value = '';
      showUrlModal.value = false;
      marketMode.value = 'installed';
    } else {
      variantModalRepo.value = {
        id: 0,
        name: url.split('/').pop() || 'Custom Theme',
        full_name: url,
        owner_login: 'GitHub',
        owner_avatar: '',
        html_url: url,
        description: '',
        stars: 0,
        forks: 0,
        updated_at: '',
        topics: [],
        default_branch: 'master',
      };
      variantModalFiles.value = files;
      variantModalSelected.value = files[0];
      showUrlModal.value = false;
      variantModalOpen.value = true;
    }
  } catch (e) {
    toasts.error(t('themes.installFailed', { error: formatErrorMessage(e) }));
  } finally {
    isInstallingUrl.value = false;
  }
}

// Open GitHub Repo in browser
async function onOpenRepo(url?: string) {
  if (!url) return;
  try {
    await openUrl(url);
  } catch {
    window.open(url, '_blank');
  }
}

// GitHub Live Discovery Handlers
let githubSearchTimer: ReturnType<typeof setTimeout> | null = null;
function onGitHubSearchInput() {
  if (githubSearchTimer) clearTimeout(githubSearchTimer);
  githubSearchTimer = setTimeout(() => {
    void triggerGitHubSearch();
  }, 400);
}

function onSelectGitHubTopic(topic: string) {
  if (githubSearchTopic.value === topic) {
    githubSearchTopic.value = '';
  } else {
    githubSearchTopic.value = topic;
  }
  void triggerGitHubSearch();
}

function onToggleGitHubSort(sort: 'stars' | 'updated') {
  if (githubSortMode.value !== sort) {
    githubSortMode.value = sort;
    void triggerGitHubSearch();
  }
}

async function triggerGitHubSearch() {
  const combined = [githubSearchTopic.value, githubSearchInput.value.trim()]
    .filter(Boolean)
    .join(' ');
  await themes.searchGitHubThemes(combined, githubSortMode.value);
}

async function onSniffAndInstallRepo(repo: GitHubRepoSummary) {
  if (isSniffingRepo.value[repo.full_name]) return;
  isSniffingRepo.value[repo.full_name] = true;
  try {
    const files = await themes.sniffGitHubRepo(repo.full_name);
    if (!files || files.length === 0) {
      toasts.error(t('themes.noCssInRepo'));
      return;
    }
    if (files.length === 1) {
      const file = files[0];
      const path = await themes.installDiscoveredTheme(file);
      settings.setActiveCustomThemeId(file.id);
      settings.setCustomCssPath(path);
      settings.setTheme(file.is_dark ? 'night' : 'github-light');
      toasts.success(t('themes.installed', { name: file.name }));
    } else {
      variantModalRepo.value = repo;
      variantModalFiles.value = files;
      variantModalSelected.value = files[0];
      variantModalOpen.value = true;
    }
  } catch (e) {
    toasts.error(t('themes.sniffInstallFailed', { error: formatErrorMessage(e) }));
  } finally {
    isSniffingRepo.value[repo.full_name] = false;
  }
}

async function onConfirmVariantInstall() {
  if (!variantModalSelected.value || isInstallingVariant.value) return;
  const file = variantModalSelected.value;
  isInstallingVariant.value = true;
  try {
    const path = await themes.installDiscoveredTheme(file);
    settings.setActiveCustomThemeId(file.id);
    settings.setCustomCssPath(path);
    settings.setTheme(file.is_dark ? 'night' : 'github-light');
    toasts.success(t('themes.installed', { name: file.name }));
    variantModalOpen.value = false;
    marketMode.value = 'installed';
  } catch (e) {
    toasts.error(t('themes.installFailed', { error: formatErrorMessage(e) }));
  } finally {
    isInstallingVariant.value = false;
  }
}

function formatStars(s: number): string {
  if (!s) return '0';
  if (s >= 1000) return (s / 1000).toFixed(1) + 'k';
  return s.toString();
}

function formatDate(isoStr: string): string {
  if (!isoStr) return '';
  return isoStr.split('T')[0];
}

// Refresh logic
const isRefreshing = ref(false);
async function onRefresh() {
  if (isRefreshing.value) return;
  isRefreshing.value = true;
  try {
    if (marketMode.value === 'builtin') {
      await themes.loadManifest(true);
    } else if (marketMode.value === 'typora') {
      await themes.loadTyporaManifest(true);
    } else if (marketMode.value === 'github') {
      await triggerGitHubSearch();
    }
    await themes.refreshInstalled();
    toasts.success(t('themes.marketplaceRefreshed'));
  } finally {
    isRefreshing.value = false;
  }
}

// Backdrop click
let backdropPointerDown = false;
function onBackdropPointerDown(e: MouseEvent) {
  backdropPointerDown = e.target === e.currentTarget;
}
function onBackdropClick(e: MouseEvent) {
  if (backdropPointerDown && e.target === e.currentTarget) {
    emit('close');
  }
  backdropPointerDown = false;
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open) {
    if (showUrlModal.value) {
      showUrlModal.value = false;
      return;
    }
    if (variantModalOpen.value) {
      variantModalOpen.value = false;
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    emit('close');
  }
}

watch(
  () => props.open,
  (val) => {
    if (val) {
      window.addEventListener('keydown', onKeydown, true);
    } else {
      window.removeEventListener('keydown', onKeydown, true);
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
  if (githubSearchTimer) clearTimeout(githubSearchTimer);
});

const KNOWN_TAG_KEYS = new Set([
  'official', 'light', 'dark', 'serif', 'literature', 'warm', 'minimal',
  'catppuccin', 'pastel', 'nature', 'dracula', 'developer', 'reading',
  'sepia', 'clean', 'vue', 'contrast', 'rounded', 'modern', 'popular',
  'indigo', 'bear', 'nord', 'cool', 'material', 'google', 'cyan',
  'chinese', 'orange', 'creative', 'documentation', 'monokai', 'red', 'zen',
]);

// Localized tag display
function getDisplayTags(tags?: string[]): string[] {
  if (!tags) return [];
  return tags
    .filter((tag) => tag !== 'official' && tag !== 'typora')
    .slice(0, 3)
    .map((tag) => {
      const key = tag.toLowerCase();
      return KNOWN_TAG_KEYS.has(key) ? t(`themeMarketPro.tag_${key}`) : tag;
    });
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="tm__backdrop"
      data-no-drag
      @mousedown="onBackdropPointerDown"
      @click="onBackdropClick"
    >
      <div
        class="tm"
        role="dialog"
        aria-modal="true"
        :aria-label="t('themes.title')"
        data-no-drag
        @mousedown.stop
        @click.stop
      >
        <!-- 1. Header: Brand, 3-Tier Segmented Switcher, Actions -->
        <header class="tm__header">
          <div class="tm__header-main">
            <div class="tm__title-row">
              <svg class="tm__logo-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
                <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
                <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
                <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
                <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
              </svg>
              <h2 class="tm__title">{{ t('themes.title') }}</h2>
            </div>
            <p class="tm__subtitle">
              {{ t('themeMarketPro.subtitle') }}
            </p>
          </div>

          <!-- 3-Tier Segmented Source Switcher -->
          <div v-jelly-glider="'pill'" class="tm__mode-switcher">
            <button
              class="tm__mode-btn"
              :class="{ 'is-active': marketMode === 'builtin' }"
              @click="marketMode = 'builtin'"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                <circle cx="8.5" cy="8.5" r="1.5"/>
                <polyline points="21 15 16 10 5 21"/>
              </svg>
              <span>{{ t('themeMarketPro.modeBuiltin') }}</span>
              <span class="tm__mode-badge">{{ builtinCount }}</span>
            </button>

            <button
              class="tm__mode-btn"
              :class="{ 'is-active': marketMode === 'typora' }"
              @click="marketMode = 'typora'"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10"/>
                <line x1="2" y1="12" x2="22" y2="12"/>
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
              </svg>
              <span>{{ t('themeMarketPro.modeTypora') }}</span>
              <span class="tm__mode-badge tm__mode-badge--github">{{ typoraCount }}</span>
            </button>

            <button
              class="tm__mode-btn"
              :class="{ 'is-active': marketMode === 'github' }"
              @click="marketMode = 'github'"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>
              </svg>
              <span>{{ t('themeMarketPro.modeGithub') }}</span>
              <span class="tm__mode-badge tm__mode-badge--live">700+</span>
            </button>

            <button
              class="tm__mode-btn"
              :class="{ 'is-active': marketMode === 'installed' }"
              @click="marketMode = 'installed'"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              <span>{{ t('themeMarketPro.modeInstalled') }}</span>
              <span v-if="installedCount > 0" class="tm__mode-badge tm__mode-badge--accent">{{ installedCount }}</span>
            </button>
          </div>

          <!-- Actions: Live Preview Toggle, Refresh & Close -->
          <div class="tm__header-actions">
            <button
              type="button"
              class="tm__icon-btn tm__preview-toggle-btn"
              :class="{ 'is-active': showLivePreview }"
              :aria-pressed="showLivePreview"
              @click="showLivePreview = !showLivePreview"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
              <span>{{ showLivePreview ? t('themeMarketPro.hidePreview') : t('themeMarketPro.livePreview') }}</span>
            </button>

            <button
              class="tm__icon-btn"
              :disabled="isRefreshing || themes.loading || themes.typoraLoading"
              :title="t('themeMarketPro.refreshTitle')"
              @click="onRefresh"
            >
              <svg :class="{ 'is-spinning': isRefreshing || themes.loading || themes.typoraLoading }" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
                <path d="M21 3v5h-5" />
              </svg>
              <span>{{ t('themes.refresh') }}</span>
            </button>

            <button class="tm__close-btn" @click="emit('close')" :title="t('themeMarketPro.close')">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </header>

        <!-- 2. Controls Bar: Sub-filters (incl. Starred Filter) + Search + Quick GitHub Import Action -->
        <div class="tm__controls">
          <!-- Builtin Sub-Filters -->
          <div v-if="marketMode === 'builtin'" key="tm-builtin" v-jelly-glider="'pill'" class="tm__tabs">
            <button class="tm__tab" :class="{ 'is-active': builtinCategory === 'all' }" @click="builtinCategory = 'all'">
              {{ t('themeMarketPro.allStyles') }}
            </button>
            <button
              class="tm__tab tm__tab--fav"
              :class="{ 'is-active': builtinCategory === 'favorites' }"
              @click="builtinCategory = 'favorites'"
            >
              <svg class="tm__star-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
              <span>{{ t('themeMarketPro.favoritesOnly', { n: builtinFavoriteCount }) }}</span>
            </button>
            <button class="tm__tab" :class="{ 'is-active': builtinCategory === 'light' }" @click="builtinCategory = 'light'">
              {{ t('themeMarketPro.light') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': builtinCategory === 'dark' }" @click="builtinCategory = 'dark'">
              {{ t('themeMarketPro.dark') }}
            </button>
          </div>

          <!-- Typora Online Sub-Filters -->
          <div v-else-if="marketMode === 'typora'" key="tm-typora" v-jelly-glider="'pill'" class="tm__tabs">
            <button class="tm__tab" :class="{ 'is-active': typoraCategory === 'all' }" @click="typoraCategory = 'all'">
              {{ t('themeMarketPro.allCount', { n: typoraCount }) }}
            </button>
            <button
              class="tm__tab tm__tab--fav"
              :class="{ 'is-active': typoraCategory === 'favorites' }"
              @click="typoraCategory = 'favorites'"
            >
              <svg class="tm__star-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
              <span>{{ t('themeMarketPro.favoritesOnly', { n: typoraFavoriteCount }) }}</span>
            </button>
            <button class="tm__tab" :class="{ 'is-active': typoraCategory === 'light' }" @click="typoraCategory = 'light'">
              {{ t('themeMarketPro.light') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': typoraCategory === 'dark' }" @click="typoraCategory = 'dark'">
              {{ t('themeMarketPro.dark') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': typoraCategory === 'stars' }" @click="typoraCategory = 'stars'">
              <svg class="tm__star-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
              <span>{{ t('themeMarketPro.popular') }}</span>
            </button>
            <button class="tm__tab" :class="{ 'is-active': typoraCategory === 'chinese' }" @click="typoraCategory = 'chinese'">
              {{ t('themeMarketPro.academicCn') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': typoraCategory === 'developer' }" @click="typoraCategory = 'developer'">
              {{ t('themeMarketPro.geekCode') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': typoraCategory === 'reading' }" @click="typoraCategory = 'reading'">
              {{ t('themeMarketPro.cleanReading') }}
            </button>
          </div>

          <!-- GitHub Live Sub-Filters -->
          <div v-else-if="marketMode === 'github'" key="tm-github" v-jelly-glider="'pill'" class="tm__tabs tm__tabs--gh">
            <button class="tm__tab" :class="{ 'is-active': githubSearchTopic === '' }" @click="onSelectGitHubTopic('')">
              {{ t('themeMarketPro.ghTopAll') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': githubSearchTopic === 'latex' }" @click="onSelectGitHubTopic('latex')">
              {{ t('themeMarketPro.ghLatex') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': githubSearchTopic === 'code' }" @click="onSelectGitHubTopic('code')">
              {{ t('themeMarketPro.ghCode') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': githubSearchTopic === 'minimal' }" @click="onSelectGitHubTopic('minimal')">
              {{ t('themeMarketPro.ghMinimal') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': githubSearchTopic === 'notion' }" @click="onSelectGitHubTopic('notion')">
              {{ t('themeMarketPro.ghNotion') }}
            </button>
            <button class="tm__tab" :class="{ 'is-active': githubSearchTopic === 'sakura' }" @click="onSelectGitHubTopic('sakura')">
              {{ t('themeMarketPro.ghSakura') }}
            </button>
          </div>

          <!-- Installed Mode Filters -->
          <div v-else class="tm__installed-left">
            <div class="tm__tabs">
              <button class="tm__tab" :class="{ 'is-active': !installedFavoritesOnly }" @click="installedFavoritesOnly = false">
                {{ t('themes.allTags') }}
              </button>
              <button class="tm__tab tm__tab--fav" :class="{ 'is-active': installedFavoritesOnly }" @click="installedFavoritesOnly = true">
                <svg class="tm__star-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
                <span>{{ t('themeMarketPro.favoritesOnly', { n: installedFavoriteCount }) }}</span>
              </button>
            </div>
            <span class="tm__installed-hint">{{ t('themeMarketPro.installedHint') }}</span>
          </div>

          <!-- Search & External Action Buttons -->
          <div class="tm__controls-right">
            <!-- GitHub Mode Sort Options -->
            <div v-if="marketMode === 'github'" v-jelly-glider="'pill'" class="tm__gh-sort-pills">
              <button
                class="tm__sort-pill"
                :class="{ 'is-active': githubSortMode === 'stars' }"
                @click="onToggleGitHubSort('stars')"
                :title="t('themeMarketPro.sortStarsTitle')"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
                <span>{{ t('themeMarketPro.sortStars') }}</span>
              </button>
              <button
                class="tm__sort-pill"
                :class="{ 'is-active': githubSortMode === 'updated' }"
                @click="onToggleGitHubSort('updated')"
                :title="t('themeMarketPro.sortUpdatedTitle')"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <polyline points="12 7 12 12 15 14" />
                </svg>
                <span>{{ t('themeMarketPro.sortUpdated') }}</span>
              </button>
            </div>

            <!-- Typora & GitHub Mode: Quick GitHub URL Import Button -->
            <button
              v-if="marketMode === 'typora' || marketMode === 'github'"
              class="tm__github-url-btn"
              @click="showUrlModal = true"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>
              </svg>
              <span>{{ t('themeMarketPro.installFromGithubUrl') }}</span>
            </button>

            <!-- Installed Mode: Open Folder & Edit User CSS -->
            <template v-if="marketMode === 'installed'">
              <button class="tm__aux-btn" @click="themes.openThemeFolder" :title="t('themeMarketPro.openFolderTitle')">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                </svg>
                <span>{{ t('themeMarketPro.openFolder') }}</span>
              </button>
              <button class="tm__aux-btn" @click="themes.openUserCss" :title="t('themeMarketPro.editUserCssTitle')">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
                <span>{{ t('themeMarketPro.editUserCss') }}</span>
              </button>
            </template>

            <!-- Search Input -->
            <div class="tm__search-wrap">
              <svg class="tm__search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                v-if="marketMode === 'github'"
                v-model="githubSearchInput"
                type="text"
                class="tm__search-input"
                :placeholder="t('themeMarketPro.searchGithubPlaceholder')"
                spellcheck="false"
                @input="onGitHubSearchInput"
                @keydown.enter="triggerGitHubSearch"
              />
              <input
                v-else
                v-model="searchQuery"
                type="text"
                class="tm__search-input"
                :placeholder="t('themeMarketPro.searchPlaceholder')"
                spellcheck="false"
              />
              <button
                v-if="marketMode === 'github' ? githubSearchInput : searchQuery"
                type="button"
                class="tm__search-clear"
                @click="marketMode === 'github' ? (githubSearchInput = '', triggerGitHubSearch()) : (searchQuery = '')"
              >
                ✕
              </button>
            </div>
          </div>
        </div>

        <!-- 2.5. Aurora Live Markdown Typography Preview Bar -->
        <section v-if="showLivePreview" class="tm__live-preview" aria-live="polite">
          <div class="tm__lp-card">
            <div class="tm__lp-bar">
              <div class="tm__lp-bar-left">
                <span class="tm__lp-dot" />
                <span class="tm__lp-active-label">
                  {{ t('themeMarketPro.previewCurrent', { name: activeThemeLabel }) }}
                </span>
                <span v-if="themes.pairedDayThemeId" class="tm__lp-pair-chip tm__lp-pair-chip--day">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
                  </svg>
                  <span>{{ themes.pairedDayThemeId }}</span>
                </span>
                <span v-if="themes.pairedNightThemeId" class="tm__lp-pair-chip tm__lp-pair-chip--night">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                  </svg>
                  <span>{{ themes.pairedNightThemeId }}</span>
                </span>
              </div>
              <button
                type="button"
                class="tm__lp-hide-btn"
                @click="showLivePreview = false"
              >
                {{ t('themeMarketPro.hidePreview') }}
              </button>
            </div>

            <div class="tm__lp-grid">
              <div class="tm__lp-prose-col">
                <h1 class="tm__lp-h1">{{ t('themeMarketPro.previewHeading') }}</h1>
                <p class="tm__lp-body">
                  <template v-for="(seg, idx) in previewBodySegments" :key="idx">
                    <code v-if="seg.type === 'code'" class="tm__lp-code">{{ seg.value }}</code>
                    <mark v-else-if="seg.type === 'mark'" class="tm__lp-mark">{{ seg.value }}</mark>
                    <span v-else>{{ seg.value }}</span>
                  </template>
                </p>
              </div>

              <div class="tm__lp-side-col">
                <div class="tm__lp-callout">
                  <span class="tm__lp-callout-icon">✦</span>
                  <span class="tm__lp-callout-text">{{ t('themeMarketPro.previewCallout') }}</span>
                </div>
                <div class="tm__lp-tasks">
                  <label class="tm__lp-task is-done">
                    <input type="checkbox" checked disabled class="tm__lp-checkbox" />
                    <span>{{ t('themeMarketPro.previewTaskDone') }}</span>
                  </label>
                  <label class="tm__lp-task" :class="{ 'is-done': previewTaskOpenChecked }">
                    <input
                      v-model="previewTaskOpenChecked"
                      type="checkbox"
                      class="tm__lp-checkbox"
                    />
                    <span>{{ t('themeMarketPro.previewTaskOpen') }}</span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- 3. Scrollable Body -->
        <div class="tm__body">
          <!-- MODE 1: Built-in Themes -->
          <div v-if="marketMode === 'builtin'">
            <div v-if="filteredBuiltinThemes.length === 0" class="tm__state-box">
              <p class="tm__state-desc">
                {{ builtinCategory === 'favorites' ? t('themeMarketPro.noFavorites') : t('themeMarketPro.noMatchBuiltin') }}
              </p>
              <button class="tm__action-btn" @click="searchQuery = ''; builtinCategory = 'all'">{{ t('themeMarketPro.resetFilter') }}</button>
            </div>
            <div v-else class="tm__grid">
              <article
                v-for="theme in filteredBuiltinThemes"
                :key="theme.id"
                class="tm__card tm__card--clickable"
                :class="{
                  'is-active': isThemeActive(theme.id),
                  'is-installed': isThemeInstalled(theme.id),
                  'is-starred': themes.isFavorite(theme.id),
                }"
                @click="onSelectBuiltinCard(theme)"
              >
                <div class="tm__preview">
                  <img
                    v-if="theme.preview"
                    :src="theme.preview"
                    :alt="theme.name"
                    loading="lazy"
                    class="tm__preview-img"
                  />
                  <div class="tm__preview-badges">
                    <span class="tm__badge tm__badge--official">{{ t('themeMarketPro.badgeOfficial') }}</span>
                    <span v-if="theme.tags?.includes('light')" class="tm__badge tm__badge--tone">{{ t('themeMarketPro.light') }}</span>
                    <span v-else-if="theme.tags?.includes('dark')" class="tm__badge tm__badge--tone">{{ t('themeMarketPro.dark') }}</span>
                    <span v-if="themes.pairedDayThemeId === theme.id" class="tm__badge tm__badge--day">{{ t('themeMarketPro.dayDefault') }}</span>
                    <span v-if="themes.pairedNightThemeId === theme.id" class="tm__badge tm__badge--night">{{ t('themeMarketPro.nightDefault') }}</span>
                  </div>

                  <div class="tm__preview-top-right">
                    <div v-if="isThemeActive(theme.id)" class="tm__badge tm__badge--active">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <span>{{ t('themes.activeBadge') }}</span>
                    </div>
                    <button
                      type="button"
                      class="tm__star-btn"
                      :class="{ 'is-starred': themes.isFavorite(theme.id) }"
                      :aria-pressed="themes.isFavorite(theme.id)"
                      :title="themes.isFavorite(theme.id) ? t('themeMarketPro.unstarTheme') : t('themeMarketPro.starTheme')"
                      @click.stop="onToggleFavorite(theme.id)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" :fill="themes.isFavorite(theme.id) ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div class="tm__meta">
                  <div class="tm__card-header">
                    <h3 class="tm__name" :title="theme.name">{{ theme.name }}</h3>
                    <span class="tm__author">{{ t('themes.byAuthor', { author: theme.author }) }}</span>
                  </div>
                  <p class="tm__desc" :title="theme.description">{{ theme.description }}</p>
                  <div class="tm__tags">
                    <span v-for="tag in getDisplayTags(theme.tags)" :key="tag" class="tm__tag">{{ tag }}</span>
                  </div>
                  <div class="tm__card-footer">
                    <button
                      v-if="isThemeActive(theme.id)"
                      type="button"
                      class="tm__action-btn tm__action-btn--active"
                      disabled
                      @click.stop
                    >
                      ✓ {{ t('themes.activeBadge') }}
                    </button>
                    <button
                      v-else-if="isThemeInstalled(theme.id)"
                      type="button"
                      class="tm__action-btn tm__action-btn--primary"
                      @click.stop="onActivateInstalled(theme.id, themes.installedById[theme.id].path, getBuiltinTone(theme))"
                    >
                      {{ t('themeMarketPro.applyTheme') }}
                    </button>
                    <button
                      v-else
                      type="button"
                      class="tm__action-btn tm__action-btn--primary"
                      :disabled="themes.installingId === theme.id"
                      @click.stop="onInstallBuiltin(theme)"
                    >
                      <span v-if="themes.installingId === theme.id" class="tm__btn-spinner"></span>
                      <span>{{ themes.installingId === theme.id ? t('themeMarketPro.applying') : t('themeMarketPro.installAndApply') }}</span>
                    </button>

                    <!-- Quick Day / Night Default Pairing Button -->
                    <button
                      v-if="getBuiltinTone(theme) === 'light'"
                      type="button"
                      class="tm__pair-btn tm__pair-btn--day"
                      :class="{ 'is-paired': themes.pairedDayThemeId === theme.id }"
                      :title="t('themeMarketPro.setAsDay')"
                      @click.stop="onPairDayNight(theme, 'light')"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="4" />
                        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
                      </svg>
                      <span>{{ t('themeMarketPro.setAsDay') }}</span>
                    </button>
                    <button
                      v-else
                      type="button"
                      class="tm__pair-btn tm__pair-btn--night"
                      :class="{ 'is-paired': themes.pairedNightThemeId === theme.id }"
                      :title="t('themeMarketPro.setAsNight')"
                      @click.stop="onPairDayNight(theme, 'dark')"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                      </svg>
                      <span>{{ t('themeMarketPro.setAsNight') }}</span>
                    </button>
                  </div>
                </div>
              </article>
            </div>
          </div>

          <!-- MODE 2: Typora Online Marketplace -->
          <div v-else-if="marketMode === 'typora'">
            <div v-if="themes.typoraLoading && !themes.typoraManifest" class="tm__state-box">
              <div class="tm__state-spinner"></div>
              <p class="tm__state-desc">{{ t('themeMarketPro.typoraLoading') }}</p>
            </div>
            <div v-else-if="themes.typoraError && !themes.typoraManifest" class="tm__state-box tm__state-box--error">
              <p class="tm__state-title">{{ t('themeMarketPro.typoraErrorTitle') }}</p>
              <p class="tm__state-desc">{{ themes.typoraError }}</p>
              <button class="tm__action-btn tm__action-btn--primary" @click="themes.loadTyporaManifest(true)">{{ t('themeMarketPro.retryConnect') }}</button>
            </div>
            <div v-else-if="filteredTyporaThemes.length === 0" class="tm__state-box">
              <p class="tm__state-desc">
                {{ typoraCategory === 'favorites' ? t('themeMarketPro.noFavorites') : t('themeMarketPro.noMatchTypora') }}
              </p>
              <button class="tm__action-btn" @click="searchQuery = ''; typoraCategory = 'all'">{{ t('themeMarketPro.resetFilter') }}</button>
            </div>
            <div v-else class="tm__grid">
              <article
                v-for="theme in filteredTyporaThemes"
                :key="theme.id"
                class="tm__card tm__card--typora"
                :class="{
                  'is-active': isThemeActive(theme.id),
                  'is-installed': isThemeInstalled(theme.id),
                  'is-starred': themes.isFavorite(theme.id),
                }"
              >
                <div class="tm__preview">
                  <img
                    v-if="theme.preview"
                    :src="theme.preview"
                    :alt="theme.name"
                    loading="lazy"
                    class="tm__preview-img"
                  />
                  <!-- Typora Brand Badge + Tone -->
                  <div class="tm__preview-badges">
                    <span class="tm__badge tm__badge--typora">{{ t('themeMarketPro.badgeTypora') }}</span>
                    <span v-if="theme.tone === 'light'" class="tm__badge tm__badge--tone">{{ t('themeMarketPro.light') }}</span>
                    <span v-else-if="theme.tone === 'dark'" class="tm__badge tm__badge--tone">{{ t('themeMarketPro.dark') }}</span>
                  </div>

                  <div class="tm__preview-top-right">
                    <span v-if="theme.stars" class="tm__badge tm__badge--stars">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                      <span>{{ theme.stars }}</span>
                    </span>
                    <div v-if="isThemeActive(theme.id)" class="tm__badge tm__badge--active">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <span>{{ t('themes.activeBadge') }}</span>
                    </div>
                    <button
                      type="button"
                      class="tm__star-btn"
                      :class="{ 'is-starred': themes.isFavorite(theme.id) }"
                      :aria-pressed="themes.isFavorite(theme.id)"
                      :title="themes.isFavorite(theme.id) ? t('themeMarketPro.unstarTheme') : t('themeMarketPro.starTheme')"
                      @click.stop="onToggleFavorite(theme.id)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" :fill="themes.isFavorite(theme.id) ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div class="tm__meta">
                  <div class="tm__card-header">
                    <h3 class="tm__name" :title="theme.name">{{ theme.name }}</h3>
                    <button class="tm__author-link" :title="t('themeMarketPro.openRepoTitle')" @click.stop="onOpenRepo(theme.repo)">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>
                      </svg>
                      <span>{{ theme.author }}</span>
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                        <polyline points="15 3 21 3 21 9"/>
                        <line x1="10" y1="14" x2="21" y2="3"/>
                      </svg>
                    </button>
                  </div>

                  <p class="tm__desc" :title="theme.description">{{ theme.description }}</p>

                  <div class="tm__tags">
                    <span v-for="tag in getDisplayTags(theme.tags)" :key="tag" class="tm__tag">{{ tag }}</span>
                  </div>

                  <div class="tm__card-footer">
                    <button
                      v-if="isThemeActive(theme.id)"
                      type="button"
                      class="tm__action-btn tm__action-btn--active"
                      disabled
                    >
                      ✓ {{ t('themes.activeBadge') }}
                    </button>
                    <button
                      v-else-if="isThemeInstalled(theme.id)"
                      type="button"
                      class="tm__action-btn tm__action-btn--primary"
                      @click="onActivateInstalled(theme.id, themes.installedById[theme.id].path, theme.tone)"
                    >
                      {{ t('themeMarketPro.applyTheme') }}
                    </button>
                    <button
                      v-else
                      type="button"
                      class="tm__action-btn tm__action-btn--github"
                      :disabled="themes.installingId === theme.id"
                      @click="onInstallTypora(theme)"
                    >
                      <span v-if="themes.installingId === theme.id" class="tm__btn-spinner"></span>
                      <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                        <polyline points="7 10 12 15 17 10"/>
                        <line x1="12" y1="15" x2="12" y2="3"/>
                      </svg>
                      <span>{{ themes.installingId === theme.id ? t('themeMarketPro.downloading') : t('themeMarketPro.installFromGithub') }}</span>
                    </button>

                    <button
                      type="button"
                      class="tm__action-btn tm__action-btn--ghost"
                      :title="t('themeMarketPro.viewRepoTitle')"
                      @click="onOpenRepo(theme.repo)"
                    >
                      {{ t('themeMarketPro.repoLink') }}
                    </button>
                  </div>
                </div>
              </article>
            </div>
          </div>

          <!-- MODE 3: GitHub Live Discovery -->
          <div v-else-if="marketMode === 'github'">
            <!-- Rate limit hint banner if applicable -->
            <div v-if="themes.githubRateLimited" class="tm__gh-banner tm__gh-banner--warn">
              <span>{{ t('themeMarketPro.ghRateLimitBanner') }}</span>
            </div>

            <!-- Loading State -->
            <div v-if="themes.githubLoading" class="tm__state-box">
              <div class="tm__state-spinner"></div>
              <p class="tm__state-desc">{{ t('themeMarketPro.ghLoading') }}</p>
            </div>

            <!-- Error State -->
            <div v-else-if="themes.githubError && themes.githubRepos.length === 0" class="tm__state-box tm__state-box--error">
              <p class="tm__state-title">{{ t('themeMarketPro.ghErrorTitle') }}</p>
              <p class="tm__state-desc">{{ themes.githubError }}</p>
              <button class="tm__action-btn tm__action-btn--primary" @click="triggerGitHubSearch">{{ t('themeMarketPro.retrySearch') }}</button>
            </div>

            <!-- Empty Results -->
            <div v-else-if="themes.githubRepos.length === 0" class="tm__state-box">
              <p class="tm__state-title">{{ t('themeMarketPro.ghEmptyTitle') }}</p>
              <p class="tm__state-desc">{{ t('themeMarketPro.ghEmptyDesc') }}</p>
              <button class="tm__action-btn" @click="githubSearchInput = ''; githubSearchTopic = ''; triggerGitHubSearch()">{{ t('themeMarketPro.ghViewTop') }}</button>
            </div>

            <!-- Repos Grid -->
            <div v-else class="tm__grid">
              <article
                v-for="repo in themes.githubRepos"
                :key="repo.id"
                class="tm__card tm__card--github-live"
              >
                <!-- Card Header with Avatar and Repo info -->
                <div class="tm__gh-card-top">
                  <div class="tm__gh-header-row">
                    <img
                      v-if="repo.owner_avatar"
                      :src="repo.owner_avatar"
                      :alt="repo.owner_login"
                      class="tm__gh-avatar"
                      loading="lazy"
                    />
                    <div class="tm__gh-titles">
                      <h3 class="tm__name" :title="repo.name">{{ repo.name }}</h3>
                      <span class="tm__author">{{ repo.owner_login }}</span>
                    </div>
                    <div class="tm__gh-badges">
                      <span class="tm__badge tm__badge--stars">
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">
                          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                        <span>{{ formatStars(repo.stars) }}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div class="tm__meta">
                  <p class="tm__desc" :title="repo.description || t('themeMarketPro.ghDefaultDesc')">
                    {{ repo.description || t('themeMarketPro.ghDefaultDesc') }}
                  </p>

                  <div class="tm__tags">
                    <span v-for="tag in (repo.topics || []).slice(0, 3)" :key="tag" class="tm__tag tm__tag--github">
                      #{{ tag }}
                    </span>
                    <span v-if="repo.updated_at" class="tm__tag tm__tag--time">
                      {{ formatDate(repo.updated_at) }}
                    </span>
                  </div>

                  <div class="tm__card-footer">
                    <button
                      type="button"
                      class="tm__action-btn tm__action-btn--github"
                      :disabled="isSniffingRepo[repo.full_name]"
                      @click="onSniffAndInstallRepo(repo)"
                    >
                      <span v-if="isSniffingRepo[repo.full_name]" class="tm__btn-spinner"></span>
                      <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="11" cy="11" r="8"/>
                        <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                      </svg>
                      <span>{{ isSniffingRepo[repo.full_name] ? t('themeMarketPro.sniffing') : t('themeMarketPro.sniffAndInstall') }}</span>
                    </button>

                    <button
                      type="button"
                      class="tm__action-btn tm__action-btn--ghost"
                      :title="t('themeMarketPro.viewRepoTitle')"
                      @click="onOpenRepo(repo.html_url)"
                    >
                      {{ t('themeMarketPro.repoLink') }}
                    </button>
                  </div>
                </div>
              </article>
            </div>
          </div>

          <!-- MODE 4: Locally Installed Themes -->
          <div v-else-if="marketMode === 'installed'">
            <div v-if="filteredInstalledThemes.length === 0" class="tm__state-box">
              <p class="tm__state-title">
                {{ installedFavoritesOnly ? t('themeMarketPro.noFavorites') : t('themeMarketPro.installedEmptyTitle') }}
              </p>
              <p class="tm__state-desc">{{ t('themeMarketPro.installedEmptyDesc') }}</p>
              <button
                v-if="installedFavoritesOnly"
                class="tm__action-btn"
                @click="installedFavoritesOnly = false"
              >
                {{ t('themeMarketPro.resetFilter') }}
              </button>
              <button v-else class="tm__action-btn tm__action-btn--primary" @click="marketMode = 'builtin'">
                {{ t('themeMarketPro.exploreBuiltin') }}
              </button>
            </div>
            <div v-else class="tm__grid">
              <article
                v-for="theme in filteredInstalledThemes"
                :key="theme.id"
                class="tm__card tm__card--installed"
                :class="{
                  'is-active': isThemeActive(theme.id),
                  'is-starred': themes.isFavorite(theme.id),
                }"
              >
                <div class="tm__preview">
                  <img
                    v-if="theme.preview"
                    :src="theme.preview"
                    :alt="theme.name"
                    loading="lazy"
                    class="tm__preview-img"
                  />
                  <div
                    v-else
                    class="tm__preview-fallback tm__preview-canvas"
                    :style="{
                      backgroundColor: theme.bg_color || (theme.tone === 'dark' ? '#1e1e20' : '#fcfcfc'),
                      color: theme.text_color || (theme.tone === 'dark' ? '#dcdcdc' : '#24292e'),
                    }"
                  >
                    <div class="tm__card-canvas">
                      <div class="tm__canvas-bar">
                        <span
                          class="tm__canvas-dot"
                          :style="{ backgroundColor: theme.accent_color || (theme.tone === 'dark' ? '#528bff' : '#0969da') }"
                        ></span>
                        <span
                          class="tm__canvas-badge"
                          :style="{
                            color: theme.accent_color || (theme.tone === 'dark' ? '#528bff' : '#0969da'),
                            borderColor: theme.accent_color || (theme.tone === 'dark' ? '#528bff' : '#0969da'),
                          }"
                        >
                          {{ theme.tone === 'dark' ? 'DARK' : 'LIGHT' }}
                        </span>
                      </div>
                      <div class="tm__canvas-body">
                        <div
                          class="tm__canvas-title"
                          :style="{ color: theme.accent_color || theme.text_color || (theme.tone === 'dark' ? '#528bff' : '#0969da') }"
                        >
                          {{ theme.name }}
                        </div>
                        <div
                          class="tm__canvas-prose"
                          :style="{ color: theme.text_color || (theme.tone === 'dark' ? '#a0a0a0' : '#57606a') }"
                        >
                          Typora CSS Theme
                        </div>
                        <div
                          class="tm__canvas-quote"
                          :style="{
                            borderLeftColor: theme.accent_color || (theme.tone === 'dark' ? '#528bff' : '#0969da'),
                            backgroundColor: theme.tone === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)',
                          }"
                        >
                          <span
                            class="tm__canvas-quote-text"
                            :style="{ color: theme.text_color || (theme.tone === 'dark' ? '#c0c0c0' : '#444') }"
                          >
                            {{ theme.id }}.css
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div class="tm__preview-badges">
                    <span v-if="theme.isTypora" class="tm__badge tm__badge--typora">Typora</span>
                    <span v-else class="tm__badge tm__badge--official">{{ t('themeMarketPro.badgeLocal') }}</span>
                  </div>

                  <div class="tm__preview-top-right">
                    <div v-if="isThemeActive(theme.id)" class="tm__badge tm__badge--active">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <span>{{ t('themes.activeBadge') }}</span>
                    </div>
                    <button
                      type="button"
                      class="tm__star-btn"
                      :class="{ 'is-starred': themes.isFavorite(theme.id) }"
                      :aria-pressed="themes.isFavorite(theme.id)"
                      :title="themes.isFavorite(theme.id) ? t('themeMarketPro.unstarTheme') : t('themeMarketPro.starTheme')"
                      @click.stop="onToggleFavorite(theme.id)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" :fill="themes.isFavorite(theme.id) ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div class="tm__meta">
                  <div class="tm__card-header">
                    <h3 class="tm__name" :title="theme.name">{{ theme.name }}</h3>
                    <span class="tm__author">{{ theme.author }}</span>
                  </div>
                  <p class="tm__desc" :title="theme.description">{{ theme.description }}</p>
                  <div class="tm__tags">
                    <span class="tm__tag tm__tag--mono" :title="theme.path">{{ theme.id }}.css</span>
                  </div>

                  <div class="tm__card-footer">
                    <button
                      v-if="isThemeActive(theme.id)"
                      type="button"
                      class="tm__action-btn tm__action-btn--active"
                      disabled
                    >
                      ✓ {{ t('themes.activeBadge') }}
                    </button>
                    <button
                      v-else
                      type="button"
                      class="tm__action-btn tm__action-btn--primary"
                      @click="onActivateInstalled(theme.id, theme.path, theme.tone)"
                    >
                      {{ t('themes.activate') }}
                    </button>

                    <button
                      type="button"
                      class="tm__action-btn tm__action-btn--ghost tm__action-btn--danger"
                      :title="t('themeMarketPro.uninstallTitle')"
                      @click="onUninstall(theme.id, theme.name)"
                    >
                      {{ t('themes.uninstall') }}
                    </button>
                  </div>
                </div>
              </article>
            </div>
          </div>
        </div>

        <!-- 4. Footer -->
        <footer class="tm__footer">
          <span class="tm__footer-hint">
            {{ t('themeMarketPro.footerHint') }}
          </span>
          <span class="tm__footer-dot">·</span>
          <button class="tm__footer-btn" @click="showUrlModal = true">
            {{ t('themeMarketPro.footerUrlBtn') }}
          </button>
        </footer>
      </div>

      <!-- 5. Custom GitHub URL Install Modal -->
      <div v-if="showUrlModal" class="tm__url-modal-backdrop" @click="showUrlModal = false">
        <div class="tm__url-modal" @click.stop>
          <div class="tm__url-modal-header">
            <h3 class="tm__url-modal-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>
              </svg>
              <span>{{ t('themeMarketPro.urlModalTitle') }}</span>
            </h3>
            <button class="tm__close-btn" @click="showUrlModal = false">✕</button>
          </div>

          <div class="tm__url-modal-body">
            <p class="tm__url-modal-desc">
              {{ t('themeMarketPro.urlModalDesc') }}
            </p>
            <input
              v-model="customUrlInput"
              type="text"
              class="tm__url-input"
              :placeholder="t('themeMarketPro.urlModalPlaceholder')"
              spellcheck="false"
              @keydown.enter="onInstallCustomUrl"
            />
            <div class="tm__url-hint">
              {{ t('themeMarketPro.urlModalHint') }}
            </div>
          </div>

          <div class="tm__url-modal-footer">
            <button class="tm__action-btn" @click="showUrlModal = false">{{ t('themeMarketPro.cancel') }}</button>
            <button
              class="tm__action-btn tm__action-btn--primary"
              :disabled="!customUrlInput.trim() || isInstallingUrl"
              @click="onInstallCustomUrl"
            >
              <span v-if="isInstallingUrl" class="tm__btn-spinner"></span>
              <span>{{ isInstallingUrl ? t('themeMarketPro.fetching') : t('themeMarketPro.fetchAndInstall') }}</span>
            </button>
          </div>
        </div>
      </div>

      <!-- 6. Variant Picker Modal (When repo has multiple CSS variants) -->
      <div v-if="variantModalOpen" class="tm__url-modal-backdrop" @click="variantModalOpen = false">
        <div class="tm__url-modal tm__variant-modal" @click.stop>
          <div class="tm__url-modal-header">
            <h3 class="tm__url-modal-title">
              <span>{{ t('themeMarketPro.variantModalTitle') }}</span>
            </h3>
            <button class="tm__close-btn" @click="variantModalOpen = false">✕</button>
          </div>

          <div class="tm__url-modal-body">
            <p class="tm__url-modal-desc">
              {{ t('themeMarketPro.variantModalDesc', { n: variantModalFiles.length }) }}
            </p>
            <div class="tm__variant-list">
              <label
                v-for="file in variantModalFiles"
                :key="file.id"
                class="tm__variant-item"
                :class="{ 'is-selected': variantModalSelected?.id === file.id }"
                @click="variantModalSelected = file"
              >
                <input
                  type="radio"
                  name="theme-variant"
                  :checked="variantModalSelected?.id === file.id"
                  class="tm__variant-radio"
                />
                <div class="tm__variant-info">
                  <div class="tm__variant-name-row">
                    <span class="tm__variant-name">{{ file.name }}</span>
                    <span class="tm__badge" :class="file.is_dark ? 'tm__badge--tone' : 'tm__badge--light'">
                      {{ file.is_dark ? t('themeMarketPro.dark') : t('themeMarketPro.light') }}
                    </span>
                  </div>
                  <span class="tm__variant-file">{{ file.file_name }} <span v-if="file.size">({{ (file.size / 1024).toFixed(1) }} KB)</span></span>
                </div>
              </label>
            </div>
          </div>

          <div class="tm__url-modal-footer">
            <button class="tm__action-btn" @click="variantModalOpen = false">{{ t('themeMarketPro.cancel') }}</button>
            <button
              class="tm__action-btn tm__action-btn--primary"
              :disabled="!variantModalSelected || isInstallingVariant"
              @click="onConfirmVariantInstall"
            >
              <span v-if="isInstallingVariant" class="tm__btn-spinner"></span>
              <span>{{ isInstallingVariant ? t('themes.installing') : t('themeMarketPro.installSelected') }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tm__backdrop {
  position: fixed;
  inset: 0;
  background: rgba(8, 12, 22, 0.54);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: var(--z-modal);
  padding: 20px;
}

.tm {
  position: relative;
  background: var(--bg-elev);
  border: 1px solid color-mix(in srgb, var(--border) 92%, transparent);
  border-radius: 16px;
  width: min(1080px, 95vw);
  height: min(850px, 92vh);
  display: flex;
  flex-direction: column;
  box-shadow: 0 24px 68px -12px rgba(0, 0, 0, 0.42);
  overflow: hidden;
  animation: tm-fade-in 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes tm-fade-in {
  from {
    opacity: 0;
    transform: scale(0.97) translateY(8px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

/* Header */
.tm__header {
  position: relative;
  z-index: 1;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 22px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  background: transparent;
  flex-shrink: 0;
  gap: 16px;
}

.tm__header-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.tm__title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tm__logo-icon {
  color: var(--accent);
  flex-shrink: 0;
  display: block;
}

.tm__title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.01em;
}

.tm__subtitle {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

/* 3-Tier Segmented Switcher */
.tm__mode-switcher {
  display: inline-flex;
  background: color-mix(in srgb, var(--text) 4.5%, var(--bg));
  padding: 3px;
  border-radius: 10px;
  gap: 3px;
  border: 1px solid color-mix(in srgb, var(--border) 88%, transparent);
  --jelly-bg: var(--bg-elev);
  --jelly-radius: 7px;
  --jelly-shadow: 0 2px 8px rgba(15, 23, 42, 0.1), inset 0 0 0 1px color-mix(in srgb, var(--accent) 18%, var(--border));
}

.tm__mode-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 5px 12px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.16s ease;
  white-space: nowrap;
}

.tm__mode-btn:hover:not(.is-active) {
  color: var(--text);
  background: var(--bg-hover);
}

.tm__mode-btn.is-active {
  background: var(--bg-elev);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
}
.tm__mode-switcher[data-jelly-ready="true"] .tm__mode-btn.is-active {
  background: transparent;
  box-shadow: none;
}

.tm__mode-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 10px;
  background: var(--bg-hover);
  color: var(--text-muted);
}

.tm__mode-btn.is-active .tm__mode-badge {
  background: var(--border);
  color: var(--text);
}

.tm__mode-badge--github {
  background: rgba(16, 185, 129, 0.14) !important;
  color: #10b981 !important;
}

.tm__mode-badge--accent {
  background: var(--accent) !important;
  color: var(--accent-fg, #ffffff) !important;
}

.tm__header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.tm__icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 5px 10px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.tm__icon-btn:hover:not(:disabled) {
  color: var(--text);
  border-color: var(--accent);
  background: var(--bg-hover);
}

.tm__icon-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.tm__close-btn {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 1px solid transparent;
  background: var(--bg-hover);
  color: var(--text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s ease;
  padding: 0;
}

.tm__close-btn:hover {
  background: var(--border);
  color: var(--text);
  transform: scale(1.06);
}

/* Controls Bar */
.tm__controls {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 22px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
  background: color-mix(in srgb, var(--bg-hover) 32%, var(--bg));
  flex-shrink: 0;
  flex-wrap: wrap;
}

.tm__tabs {
  display: inline-flex;
  background: var(--bg-hover);
  padding: 3px;
  border-radius: 9px;
  gap: 2px;
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  --jelly-bg: var(--bg-elev);
  --jelly-radius: 6px;
  --jelly-shadow: 0 1px 4px rgba(15, 23, 42, 0.1);
}

.tm__tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
}

.tm__tab:hover:not(.is-active) {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 4%, transparent);
}

.tm__tab.is-active {
  background: var(--bg-elev);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.tm__tabs[data-jelly-ready="true"] .tm__tab.is-active {
  background: transparent;
  box-shadow: none;
}

.tm__star-icon {
  flex-shrink: 0;
  display: block;
}

.tm__installed-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.tm__controls-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tm__github-url-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 11px;
  background: color-mix(in srgb, #10b981 12%, var(--bg));
  color: #10b981;
  border: 1px solid color-mix(in srgb, #10b981 30%, transparent);
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
}

.tm__github-url-btn:hover {
  background: #10b981;
  color: #ffffff;
  border-color: #10b981;
}

.tm__aux-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  padding: 5px 10px;
  background: var(--bg-elev);
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
}

.tm__aux-btn:hover {
  color: var(--text);
  border-color: var(--accent);
  background: var(--bg-hover);
}

.tm__search-wrap {
  position: relative;
  width: 220px;
  max-width: 100%;
  display: flex;
  align-items: center;
}

.tm__search-icon {
  position: absolute;
  left: 10px;
  color: var(--text-faint);
  pointer-events: none;
}

.tm__search-input {
  width: 100%;
  height: 30px;
  padding: 0 26px 0 30px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--text);
  font-size: 12px;
  outline: none;
  transition: all 0.15s ease;
}

.tm__search-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);
}

.tm__search-clear {
  position: absolute;
  right: 8px;
  background: transparent;
  border: none;
  color: var(--text-faint);
  cursor: pointer;
  font-size: 11px;
}

/* Preview Toggle Active */
.tm__preview-toggle-btn.is-active {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
  background: color-mix(in srgb, var(--accent) 11%, var(--bg));
}

.tm__installed-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
}

.tm__tab--fav .tm__star-icon {
  color: #f59e0b;
}

/* 2.5 Compact Live Markdown Typography Preview Bar */
.tm__live-preview {
  position: relative;
  z-index: 1;
  padding: 8px 22px 0;
  flex-shrink: 0;
}

.tm__lp-card {
  position: relative;
  background: color-mix(in srgb, var(--bg) 94%, var(--bg-elev));
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px 12px 9px;
  transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;
  overflow: hidden;
}

.tm__lp-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  padding-bottom: 5px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 72%, transparent);
}

.tm__lp-bar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}

.tm__lp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  flex-shrink: 0;
}

.tm__lp-active-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tm__lp-pair-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-hover);
  color: var(--text-muted);
  white-space: nowrap;
}

.tm__lp-pair-chip--day {
  border-color: color-mix(in srgb, #f59e0b 40%, transparent);
  background: color-mix(in srgb, #f59e0b 12%, var(--bg));
  color: #d97706;
}

.tm__lp-pair-chip--night {
  border-color: color-mix(in srgb, #6366f1 40%, transparent);
  background: color-mix(in srgb, #6366f1 12%, var(--bg));
  color: #818cf8;
}

.tm__lp-hide-btn {
  border: none;
  background: transparent;
  color: var(--text-faint);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  padding: 1px 6px;
  border-radius: 5px;
  transition: color 0.15s ease, background-color 0.15s ease;
  flex-shrink: 0;
}

.tm__lp-hide-btn:hover {
  color: var(--text);
  background: var(--bg-hover);
}

.tm__lp-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 10px;
  align-items: center;
}

.tm__lp-prose-col {
  min-width: 0;
}

.tm__lp-h1 {
  margin: 0 0 3px;
  font-size: 14.5px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--text);
  letter-spacing: -0.015em;
}

.tm__lp-body {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.48;
  color: var(--text-muted);
}

.tm__lp-code {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--md-code-bg, var(--bg-hover));
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
}

.tm__lp-mark {
  background: color-mix(in srgb, #f59e0b 28%, transparent);
  color: var(--text);
  padding: 0 4px;
  border-radius: 4px;
}

.tm__lp-side-col {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.tm__lp-callout {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 7px;
  border-left: 3px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--bg-elev));
  color: var(--text);
  font-size: 11px;
  line-height: 1.38;
}

.tm__lp-callout-icon {
  color: var(--accent);
  font-size: 10px;
  line-height: 1.45;
  flex-shrink: 0;
}

.tm__lp-tasks {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tm__lp-task {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text);
  cursor: pointer;
  user-select: none;
}

.tm__lp-task.is-done span {
  color: var(--text-muted);
  text-decoration: line-through;
  opacity: 0.85;
}

.tm__lp-checkbox {
  width: 13px;
  height: 13px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
  flex-shrink: 0;
}

/* Body & Grid */
.tm__body {
  position: relative;
  z-index: 1;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px 22px 22px;
}

.tm__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 18px;
}

/* Cards — Aurora Glass Grid */
.tm__card {
  background: color-mix(in srgb, var(--bg-elev) 90%, var(--bg));
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border: 1px solid color-mix(in srgb, var(--border) 82%, transparent);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  transition:
    transform 0.24s cubic-bezier(0.16, 1, 0.3, 1),
    border-color 0.2s ease,
    box-shadow 0.24s ease;
  position: relative;
  box-shadow: 0 2px 12px -3px rgba(15, 23, 42, 0.06);
}

.tm__card--clickable {
  cursor: pointer;
}

.tm__card:hover {
  transform: translateY(-3px);
  border-color: color-mix(in srgb, var(--accent) 48%, var(--border));
  box-shadow:
    0 14px 30px -10px color-mix(in srgb, var(--accent) 20%, rgba(15, 23, 42, 0.2)),
    0 0 0 1px color-mix(in srgb, var(--accent) 16%, transparent);
}

.tm__card.is-starred {
  border-color: color-mix(in srgb, #f59e0b 42%, var(--border));
}

.tm__card.is-active {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent), 0 12px 28px -8px color-mix(in srgb, var(--accent) 22%, transparent);
}

/* Preview Image Area */
.tm__preview {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: var(--bg-hover);
  overflow: hidden;
  border-bottom: 1px solid var(--border);
}

.tm__preview-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.tm__preview-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-hover);
  position: relative;
  overflow: hidden;
}

.tm__fallback-text {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-muted);
}

.tm__card-canvas {
  width: 100%;
  height: 100%;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  box-sizing: border-box;
  overflow: hidden;
  user-select: none;
}

.tm__canvas-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.tm__canvas-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  box-shadow: 0 0 8px currentColor;
}

.tm__canvas-badge {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.6px;
  padding: 1px 6px;
  border-radius: 3px;
  border: 1px solid currentColor;
  opacity: 0.9;
}

.tm__canvas-body {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tm__canvas-title {
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}

.tm__canvas-prose {
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.8;
}

.tm__canvas-quote {
  border-left-width: 3px;
  border-left-style: solid;
  padding: 3px 8px;
  border-radius: 2px;
  margin-top: 2px;
}

.tm__canvas-quote-text {
  font-size: 9.5px;
  font-family: ui-monospace, monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}

.tm__preview-badges {
  position: absolute;
  top: 8px;
  left: 8px;
  display: flex;
  gap: 5px;
  z-index: 2;
}

.tm__preview-top-right {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  align-items: center;
  gap: 5px;
  z-index: 2;
}

.tm__star-btn {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(15, 23, 42, 0.52);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  color: rgba(255, 255, 255, 0.9);
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  transition: transform 0.16s ease, background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.tm__star-btn svg {
  display: block;
}

.tm__star-btn:hover {
  transform: scale(1.08);
  background: rgba(15, 23, 42, 0.78);
  color: #fbbf24;
  border-color: rgba(251, 191, 36, 0.6);
}

.tm__star-btn.is-starred {
  background: rgba(245, 158, 11, 0.92);
  border-color: rgba(254, 243, 199, 0.78);
  color: #ffffff;
}

.tm__badge--day {
  background: rgba(245, 158, 11, 0.86);
  color: #ffffff;
}

.tm__badge--night {
  background: rgba(99, 102, 241, 0.88);
  color: #ffffff;
}

.tm__pair-btn {
  flex: none;
  height: 30px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.16s ease;
}

.tm__pair-btn--day:hover,
.tm__pair-btn--day.is-paired {
  background: color-mix(in srgb, #f59e0b 14%, var(--bg));
  border-color: color-mix(in srgb, #f59e0b 45%, transparent);
  color: #d97706;
}

.tm__pair-btn--night:hover,
.tm__pair-btn--night.is-paired {
  background: color-mix(in srgb, #6366f1 14%, var(--bg));
  border-color: color-mix(in srgb, #6366f1 45%, transparent);
  color: #818cf8;
}

.tm__badge {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 6px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  line-height: 1.3;
}

.tm__badge--official {
  background: rgba(245, 158, 11, 0.9);
  color: #ffffff;
}

.tm__badge--typora {
  background: rgba(14, 165, 233, 0.9);
  color: #ffffff;
}

.tm__badge--tone {
  background: rgba(0, 0, 0, 0.65);
  color: #f1f5f9;
}

.tm__badge--stars {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  background: rgba(0, 0, 0, 0.72);
  color: #fbbf24;
  font-family: monospace;
}

.tm__badge--active {
  background: #10b981;
  color: #ffffff;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

/* Meta Content */
.tm__meta {
  padding: 14px 14px 12px;
  display: flex;
  flex-direction: column;
  flex: 1;
}

.tm__card-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.tm__name {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tm__author {
  font-size: 11px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.tm__author-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-muted);
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
  transition: color 0.15s ease;
}

.tm__author-link:hover {
  color: var(--accent);
  text-decoration: underline;
}

.tm__desc {
  margin: 0 0 10px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 35px;
}

.tm__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 12px;
}

.tm__tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-hover);
  color: var(--text-muted);
}

.tm__tag--mono {
  font-family: monospace;
}

.tm__card-footer {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.tm__action-btn {
  flex: 1;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--border);
  background: var(--bg-hover);
  color: var(--text);
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s ease;
}

.tm__action-btn:hover:not(:disabled) {
  background: var(--border);
}

.tm__action-btn--primary {
  background: var(--accent, #0366d6);
  color: var(--accent-fg, #ffffff);
  border-color: var(--accent, #0366d6);
}

.tm__action-btn--primary:hover:not(:disabled) {
  filter: brightness(1.08);
  box-shadow: 0 4px 12px color-mix(in srgb, var(--accent, #0366d6) 28%, transparent);
}

.tm__action-btn--github {
  background: #0f172a;
  color: #f8fafc;
  border-color: #334155;
}

.tm__action-btn--github:hover:not(:disabled) {
  background: #1e293b;
}

.tm__action-btn--active {
  background: color-mix(in srgb, #10b981 16%, var(--bg));
  color: #10b981;
  border-color: color-mix(in srgb, #10b981 35%, transparent);
  cursor: default;
}

.tm__action-btn--ghost {
  flex: none;
  padding: 0 10px;
  background: transparent;
  color: var(--text-muted);
}

.tm__action-btn--ghost:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
}

.tm__action-btn--danger {
  color: #ef4444;
}

.tm__action-btn--danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.1);
  color: #ef4444;
}

.tm__btn-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: tm-spin 0.7s linear infinite;
}

@keyframes tm-spin {
  to {
    transform: rotate(360deg);
  }
}

.is-spinning {
  animation: tm-spin 0.8s linear infinite;
}

/* State Box */
.tm__state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 20px;
  text-align: center;
}

.tm__state-spinner {
  width: 28px;
  height: 28px;
  border: 3px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: tm-spin 0.8s linear infinite;
  margin-bottom: 12px;
}

.tm__state-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  margin-bottom: 4px;
}

.tm__state-desc {
  font-size: 12.5px;
  color: var(--text-muted);
  margin-bottom: 14px;
}

/* Footer */
.tm__footer {
  position: relative;
  z-index: 1;
  padding: 10px 22px;
  border-top: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
  background: var(--bg);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.tm__footer-btn {
  background: transparent;
  border: none;
  color: var(--accent);
  padding: 0;
  font-size: 11.5px;
  cursor: pointer;
  text-decoration: underline;
}

/* Custom GitHub URL Modal */
.tm__url-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 20;
  padding: 20px;
}

.tm__url-modal {
  background: var(--bg-elev);
  border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border));
  border-radius: 16px;
  width: min(520px, 92vw);
  box-shadow: 0 20px 60px -10px rgba(0, 0, 0, 0.5);
  overflow: hidden;
  animation: tm-fade-in 0.16s ease;
}

.tm__url-modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
}

.tm__url-modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  display: flex;
  align-items: center;
  gap: 8px;
}

.tm__url-modal-body {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tm__url-modal-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}

.tm__url-input {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 12.5px;
  outline: none;
  font-family: monospace;
}

.tm__url-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 20%, transparent);
}

.tm__url-hint {
  font-size: 11px;
  color: #10b981;
}

.tm__url-modal-footer {
  padding: 12px 18px;
  border-top: 1px solid var(--border);
  background: var(--bg);
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

/* Live Badge */
.tm__mode-badge--live {
  background: rgba(245, 158, 11, 0.16) !important;
  color: #f59e0b !important;
}

/* GitHub Live Cards */
.tm__card--github-live {
  min-height: 180px;
  display: flex;
  flex-direction: column;
}

.tm__gh-card-top {
  padding: 14px 14px 0;
}

.tm__gh-header-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tm__gh-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg);
  flex-shrink: 0;
}

.tm__gh-titles {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.tm__gh-titles .tm__name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tm__gh-titles .tm__author {
  font-size: 11px;
  color: var(--text-muted);
}

.tm__gh-banner {
  margin: 0 0 16px 0;
  padding: 10px 14px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
}

.tm__gh-banner--warn {
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.3);
  color: #d97706;
}

.tm__gh-sort-pills {
  display: inline-flex;
  background: var(--bg);
  padding: 2px;
  border-radius: 8px;
  gap: 2px;
  border: 1px solid var(--border);
  --jelly-bg: var(--bg-elev);
  --jelly-radius: 5px;
}

.tm__sort-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 5px;
  cursor: pointer;
  transition: all 0.14s ease;
  white-space: nowrap;
}

.tm__sort-pill.is-active {
  background: var(--bg-elev);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.tm__gh-sort-pills[data-jelly-ready="true"] .tm__sort-pill.is-active {
  background: transparent;
  box-shadow: none;
}

.tm__tag--github {
  background: rgba(99, 102, 241, 0.1) !important;
  color: #6366f1 !important;
}

.tm__tag--time {
  background: var(--bg) !important;
  color: var(--text-muted) !important;
}

/* Variant Modal */
.tm__variant-modal {
  width: min(540px, 94vw);
}

.tm__variant-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 280px;
  overflow-y: auto;
  margin-top: 6px;
}

.tm__variant-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  cursor: pointer;
  transition: all 0.15s ease;
}

.tm__variant-item:hover {
  background: var(--bg-hover);
  border-color: var(--border-hover, var(--border));
}

.tm__variant-item.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--bg-elev));
}

.tm__variant-radio {
  cursor: pointer;
  accent-color: var(--accent);
}

.tm__variant-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tm__variant-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tm__variant-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.tm__variant-file {
  font-size: 11px;
  color: var(--text-muted);
  font-family: monospace;
}

@media (max-width: 780px) {
  .tm__header {
    flex-wrap: wrap;
    gap: 10px;
    padding: 12px 16px;
  }
  .tm__mode-switcher {
    order: 3;
    width: 100%;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tm__mode-switcher::-webkit-scrollbar {
    display: none;
  }
  .tm__controls {
    padding: 8px 16px;
    gap: 8px;
  }
  .tm__tabs {
    max-width: 100%;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tm__tabs::-webkit-scrollbar {
    display: none;
  }
  .tm__controls-right {
    width: 100%;
    flex-wrap: wrap;
  }
  .tm__search-wrap {
    flex: 1;
    min-width: 150px;
  }
  .tm__live-preview {
    padding: 10px 16px 2px;
  }
  .tm__lp-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }
  .tm__body {
    padding: 12px 16px 18px;
  }
  .tm__grid {
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 14px;
  }
}

@media (max-width: 640px) {
  .tm__backdrop {
    padding: 0;
  }
  .tm {
    width: 100vw;
    height: 100%;
    height: 100dvh;
    border-radius: 0;
    border: none;
  }
  .tm__header {
    padding: 10px 12px;
  }
  .tm__subtitle {
    display: none;
  }
  .tm__footer {
    padding: 8px 12px;
    flex-wrap: wrap;
    text-align: center;
  }
  .tm__grid {
    grid-template-columns: 1fr;
  }
}
</style>

<style>
/* Unscoped responsive overrides for mobile and narrow viewports */
:root.narrow-viewport .tm__backdrop {
  padding: 0;
}

:root.narrow-viewport .tm {
  width: 100vw;
  max-width: 100vw;
  height: 100dvh;
  border-radius: 0;
  border: none;
}

:root.narrow-viewport .tm__header {
  padding: 10px 12px;
  gap: 8px;
  flex-wrap: wrap;
}

:root.narrow-viewport .tm__subtitle {
  display: none;
}

:root.narrow-viewport .tm__mode-switcher {
  order: 3;
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}

:root.narrow-viewport .tm__mode-switcher::-webkit-scrollbar {
  display: none;
}

:root.narrow-viewport .tm__controls {
  padding: 8px 12px;
  gap: 8px;
}

:root.narrow-viewport .tm__tabs {
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}

:root.narrow-viewport .tm__tabs::-webkit-scrollbar {
  display: none;
}

:root.narrow-viewport .tm__controls-right {
  width: 100%;
  flex-wrap: wrap;
  gap: 6px;
}

:root.narrow-viewport .tm__search-wrap {
  flex: 1;
  width: auto;
  min-width: 140px;
}

:root.narrow-viewport .tm__live-preview {
  padding: 8px 12px 2px;
}

:root.narrow-viewport .tm__lp-card {
  padding: 10px 12px;
}

:root.narrow-viewport .tm__lp-grid {
  grid-template-columns: 1fr;
  gap: 8px;
}

:root.narrow-viewport .tm__lp-h1 {
  font-size: 15px;
}

:root.narrow-viewport .tm__body {
  padding: 10px 12px 16px;
}

:root.narrow-viewport .tm__grid {
  grid-template-columns: 1fr;
  gap: 12px;
}

:root.narrow-viewport .tm__footer {
  padding: 8px 12px;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-height: 460px) {
  :root.narrow-viewport .tm__lp-card {
    padding: 8px 10px;
  }
  :root.narrow-viewport .tm__lp-side-col {
    display: none;
  }
}
</style>
