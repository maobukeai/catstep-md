<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { isMacOS } from '../lib/platform';
import { useI18n } from '../i18n';
import { DsModal } from '../ui';
import { ALL_SHORTCUTS } from './markdown-help/shortcuts.data';
import { syntaxItems } from './markdown-help/syntax.data';
import ShortcutsHelpTab from './markdown-help/ShortcutsHelpTab.vue';
import SyntaxHelpTab from './markdown-help/SyntaxHelpTab.vue';
import CliHelpTab from './markdown-help/CliHelpTab.vue';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const { t } = useI18n();

type MainTab = 'shortcuts' | 'syntax' | 'cli';
const activeTab = ref<MainTab>('shortcuts');

// Platform switcher: defaults to current system, users can toggle on demand
const targetPlatform = ref<'win' | 'mac'>(isMacOS() ? 'mac' : 'win');
const searchQuery = ref('');
const searchInputRef = ref<HTMLInputElement | null>(null);
const contentRef = ref<HTMLDivElement | null>(null);

provide('helpSearchQuery', searchQuery);

const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase());
const queryTokens = computed(() =>
  normalizedQuery.value ? normalizedQuery.value.split(/\s+/).filter(Boolean) : [],
);

// Cross-tab live match counts
const shortcutsMatchCount = computed(() => {
  const q = normalizedQuery.value;
  if (!q) return ALL_SHORTCUTS.length;
  return ALL_SHORTCUTS.filter((item) => {
    const hay = `${item.zh} ${item.en} ${item.winFallback} ${item.macFallback} ${item.tag ?? ''}`.toLowerCase();
    return hay.includes(q);
  }).length;
});

const syntaxMatchCount = computed(() => {
  const tokens = queryTokens.value;
  if (tokens.length === 0) return syntaxItems.length;
  return syntaxItems.filter((it) => {
    const hay = `${it.category} ${it.syntax} ${it.example} ${it.zh} ${it.en}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  }).length;
});

// Static ASCII index for CLI badge when another tab is active; refined by live DOM when CLI tab is open
const CLI_INDEX = [
  'solomd cli terminal command line install curl bash help',
  'solomd open title path note desktop',
  'solomd new title text create note daily',
  'solomd list folder workspace markdown files',
  'solomd search query ripgrep fuzzy',
  'solomd cat title path print grep fzf pipe',
];
const cliDomMatchCount = ref<number | null>(null);

const cliMatchCount = computed(() => {
  const tokens = queryTokens.value;
  if (tokens.length === 0) return CLI_INDEX.length;
  if (activeTab.value === 'cli' && cliDomMatchCount.value !== null) {
    return cliDomMatchCount.value;
  }
  return CLI_INDEX.filter((entry) => tokens.every((tok) => entry.includes(tok))).length;
});

const totalMatches = computed(() =>
  shortcutsMatchCount.value + syntaxMatchCount.value + cliMatchCount.value,
);

const currentTabMatches = computed(() => {
  if (activeTab.value === 'shortcuts') return shortcutsMatchCount.value;
  if (activeTab.value === 'syntax') return syntaxMatchCount.value;
  return cliMatchCount.value;
});

interface OtherTabMatch {
  id: MainTab;
  label: string;
  count: number;
}

const otherTabMatches = computed<OtherTabMatch[]>(() => {
  if (!normalizedQuery.value) return [];
  const all: OtherTabMatch[] = [
    { id: 'shortcuts', label: t('helpSearch.tabShortcuts'), count: shortcutsMatchCount.value },
    { id: 'syntax', label: t('helpSearch.tabSyntax'), count: syntaxMatchCount.value },
    { id: 'cli', label: t('helpSearch.tabCli'), count: cliMatchCount.value },
  ];
  return all.filter((tab) => tab.id !== activeTab.value && tab.count > 0);
});

const HIGHLIGHT_NAME = 'help-search-match';

function clearHighlights() {
  try {
    const cssAny = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
    cssAny?.highlights?.delete(HIGHLIGHT_NAME);
  } catch {}
}

function applyCliFilterAndHighlights() {
  const root = contentRef.value;
  if (!root) {
    clearHighlights();
    return;
  }

  const tokens = queryTokens.value;

  // 1. Safe non-destructive CSS-class filtering for CliHelpTab
  if (activeTab.value === 'cli') {
    const cliWrap = root.querySelector('.cli-wrap');
    if (cliWrap) {
      const intro = cliWrap.querySelector('.cli-intro');
      const sections = Array.from(cliWrap.querySelectorAll('.cli-section'));
      if (tokens.length === 0) {
        intro?.classList.remove('help-filter-hidden');
        for (const sec of sections) {
          sec.classList.remove('help-filter-hidden');
          sec.querySelectorAll('tr, .cli-code').forEach((el) => el.classList.remove('help-filter-hidden'));
        }
        cliDomMatchCount.value = null;
      } else {
        let matched = 0;
        const introText = (intro?.textContent || '').toLowerCase();
        const introHit = tokens.every((tok) => introText.includes(tok));
        intro?.classList.toggle('help-filter-hidden', !introHit);
        if (introHit) matched++;

        for (const sec of sections) {
          const rows = Array.from(sec.querySelectorAll('tbody tr'));
          const codes = Array.from(sec.querySelectorAll('.cli-code'));
          let secHits = 0;

          if (rows.length > 0) {
            for (const row of rows) {
              const txt = (row.textContent || '').toLowerCase();
              const hit = tokens.every((tok) => txt.includes(tok));
              row.classList.toggle('help-filter-hidden', !hit);
              if (hit) secHits++;
            }
          } else if (codes.length > 0) {
            const secHeading = (sec.querySelector('.cli-section__title')?.textContent || '').toLowerCase();
            const secHint = (sec.querySelector('.cli-hint')?.textContent || '').toLowerCase();
            for (const codeEl of codes) {
              const txt = `${secHeading} ${secHint} ${codeEl.textContent || ''}`.toLowerCase();
              const hit = tokens.every((tok) => txt.includes(tok));
              codeEl.classList.toggle('help-filter-hidden', !hit);
              if (hit) secHits++;
            }
          }

          sec.classList.toggle('help-filter-hidden', secHits === 0);
          matched += secHits;
        }
        cliDomMatchCount.value = matched;
      }
    }
  } else {
    cliDomMatchCount.value = null;
  }

  // 2. Real-time keyword highlight via CSS Custom Highlight API (zero DOM mutation)
  clearHighlights();
  if (tokens.length === 0) return;

  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  const cssAny = globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined;
  if (!HighlightCtor || !cssAny?.highlights) return;

  try {
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || parent.closest('.help-filter-hidden, .help-empty, .help-cross-banner')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });

    let node: Node | null = walker.nextNode();
    while (node && ranges.length < 300) {
      const text = node.nodeValue || '';
      const lower = text.toLowerCase();
      for (const tok of tokens) {
        let start = 0;
        let idx = lower.indexOf(tok, start);
        while (idx !== -1 && ranges.length < 300) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + tok.length);
          ranges.push(range);
          start = idx + tok.length;
          idx = lower.indexOf(tok, start);
        }
      }
      node = walker.nextNode();
    }

    if (ranges.length > 0) {
      cssAny.highlights.set(HIGHLIGHT_NAME, new HighlightCtor(...ranges));
    }
  } catch {}
}

watch(
  [searchQuery, activeTab, () => props.open],
  async ([_q, _tab, isOpen]) => {
    if (!isOpen) {
      clearHighlights();
      return;
    }
    await nextTick();
    applyCliFilterAndHighlights();
  },
);

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      await nextTick();
      const isNarrow =
        document.documentElement.classList.contains('narrow-viewport') || window.innerWidth <= 768;
      if (!isNarrow) {
        searchInputRef.value?.focus();
      }
      applyCliFilterAndHighlights();
    } else {
      clearHighlights();
    }
  },
);

function clearSearch() {
  searchQuery.value = '';
  searchInputRef.value?.focus();
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && searchQuery.value) {
    e.preventDefault();
    e.stopPropagation();
    searchQuery.value = '';
  }
}

function onModalKeydown(e: KeyboardEvent) {
  if (!props.open) return;
  if (e.key === '/' && document.activeElement !== searchInputRef.value) {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
      e.preventDefault();
      searchInputRef.value?.focus();
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onModalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onModalKeydown);
  clearHighlights();
});
</script>

<template>
  <DsModal
    :model-value="props.open"
    width="920px"
    height="min(680px, 85vh)"
    min-height="min(680px, 85vh)"
    panel-class="help-modal-panel"
    head-padding="10px 16px 8px"
    body-padding="8px 16px 12px"
    @update:model-value="emit('close')"
  >
    <template #header>
      <div class="help-header">
        <!-- Row 1: Brand title & Platform switcher -->
        <div class="help-header__top">
          <div class="help-header__brand">
            <div class="help-header__icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="4" width="20" height="16" rx="3" />
                <path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8" />
              </svg>
            </div>
            <div class="help-header__brand-text">
              <div class="help-header__title-line">
                <h2 class="help-header__title">{{ t('helpSearch.title') }}</h2>
                <span class="help-header__badge">{{ t('helpSearch.badge') }}</span>
              </div>
              <div class="help-header__sub">{{ t('helpSearch.subtitle') }}</div>
            </div>
          </div>

          <div
            v-jelly-glider="'pill'"
            class="platform-switcher"
            :title="t('helpSearch.platformTitle')"
          >
            <button
              class="platform-btn"
              :class="{ 'is-active': targetPlatform === 'win' }"
              @click="targetPlatform = 'win'"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                <path d="M0 3.449L9.75 2.1v9.451H0m10.949-9.602L24 0v11.4H10.949M0 12.6h9.75v9.451L0 20.699M10.949 12.6H24V24l-12.9-1.801" />
              </svg>
              <span>Windows / Linux</span>
            </button>
            <button
              class="platform-btn"
              :class="{ 'is-active': targetPlatform === 'mac' }"
              @click="targetPlatform = 'mac'"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.37c.63-.77 1.06-1.84.95-2.92-.92.04-2.02.62-2.67 1.39-.58.67-.99 1.76-.85 2.8.97.08 2.01-.54 2.57-1.27z" />
              </svg>
              <span>macOS</span>
            </button>
          </div>
        </div>

        <!-- Row 2: Navigation tabs & Aurora live search bar -->
        <div class="help-header__controls">
          <div v-jelly-glider="'pill'" class="help-tabs">
            <button
              class="help-tab"
              :class="{ 'is-active': activeTab === 'shortcuts' }"
              @click="activeTab = 'shortcuts'"
            >
              <svg class="help-tab__icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="2" y="4" width="20" height="16" rx="2" />
                <path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M7 16h10" />
              </svg>
              <span>{{ t('helpSearch.tabShortcuts') }}</span>
              <span
                class="help-tab__count"
                :class="{ 'is-hit': normalizedQuery && shortcutsMatchCount > 0 }"
              >{{ shortcutsMatchCount }}</span>
            </button>

            <button
              class="help-tab"
              :class="{ 'is-active': activeTab === 'syntax' }"
              @click="activeTab = 'syntax'"
            >
              <svg class="help-tab__icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
                <line x1="10" y1="9" x2="8" y2="9" />
              </svg>
              <span>{{ t('helpSearch.tabSyntax') }}</span>
              <span
                class="help-tab__count"
                :class="{ 'is-hit': normalizedQuery && syntaxMatchCount > 0 }"
              >{{ syntaxMatchCount }}</span>
            </button>

            <button
              class="help-tab"
              :class="{ 'is-active': activeTab === 'cli' }"
              @click="activeTab = 'cli'"
            >
              <svg class="help-tab__icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="4 17 10 11 4 5" />
                <line x1="12" y1="19" x2="20" y2="19" />
              </svg>
              <span>{{ t('helpSearch.tabCli') }}</span>
              <span
                v-if="normalizedQuery"
                class="help-tab__count"
                :class="{ 'is-hit': cliMatchCount > 0 }"
              >{{ cliMatchCount }}</span>
            </button>
          </div>

          <div class="help-search" :class="{ 'has-query': !!searchQuery }">
            <svg class="help-search__icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="8" />
              <path d="M21 21l-4.35-4.35" />
            </svg>
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              type="text"
              class="help-search__input"
              :placeholder="t('helpSearch.placeholder')"
              :aria-label="t('helpSearch.placeholder')"
              @keydown="onSearchKeydown"
            />
            <span v-if="normalizedQuery" class="help-search__badge">
              {{ t('helpSearch.matchCount', { n: totalMatches }) }}
            </span>
            <button
              v-if="searchQuery"
              class="help-search__clear"
              :title="t('helpSearch.clear')"
              :aria-label="t('helpSearch.clear')"
              @click="clearSearch"
            >
              ✕
            </button>
          </div>
        </div>
      </div>
    </template>

    <!-- Modal Body Content -->
    <div ref="contentRef" class="help-content">
      <!-- Cross-tab jump banner when current tab has 0 matches but other tabs match -->
      <div
        v-if="normalizedQuery && currentTabMatches === 0 && otherTabMatches.length > 0"
        class="help-cross-banner"
      >
        <span class="help-cross-banner__text">{{ t('helpSearch.noMatches') }}</span>
        <div class="help-cross-banner__pills">
          <button
            v-for="tab in otherTabMatches"
            :key="tab.id"
            class="help-cross-pill"
            @click="activeTab = tab.id"
          >
            <span>{{ tab.label }}</span>
            <span class="help-cross-pill__count">{{ tab.count }}</span>
          </button>
        </div>
      </div>

      <ShortcutsHelpTab
        v-if="activeTab === 'shortcuts'"
        :search-query="searchQuery"
        :target-platform="targetPlatform"
        @clear-search="clearSearch"
      />
      <SyntaxHelpTab
        v-else-if="activeTab === 'syntax'"
        :search-query="searchQuery"
      />
      <CliHelpTab
        v-else-if="activeTab === 'cli'"
        :search-query="searchQuery"
      />

      <!-- Unified friendly empty state for CLI tab when 0 matches -->
      <div
        v-if="activeTab === 'cli' && normalizedQuery && cliMatchCount === 0"
        class="help-cli-empty"
      >
        <div class="help-cli-empty__icon">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </div>
        <div class="help-cli-empty__text">{{ t('helpSearch.noMatches') }}</div>
        <button class="help-cli-empty__btn" @click="clearSearch">
          {{ t('helpSearch.clear') }}
        </button>
      </div>
    </div>

    <template #footer>
      <div class="help-ftr">
        <div class="help-ftr__hint">
          <svg class="help-ftr__hint-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="1" x2="12" y2="3" />
            <path d="M12 17v4m-3-1h6" />
            <path d="M9 18h6" />
            <path d="M10 22h4" />
            <path d="M18.36 5.64l-1.42 1.42M5.64 5.64l1.42 1.42M21 12h-2M5 12H3M9 13a4 4 0 1 1 6 0c-.5.5-1 1-1 2h-4c0-1-.5-1.5-1-2z" />
          </svg>
          <span>{{ t('helpSearch.footerHint') }}</span>
        </div>
        <div class="help-ftr__status">
          <span class="help-ftr__badge">{{ t('helpSearch.footerBadge') }}</span>
        </div>
      </div>
    </template>
  </DsModal>
</template>

<style scoped>
.help-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* ── Full Header Wrapper ─────────────────────────────────────────────────── */
.help-header {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 6px;
}

/* ── Row 1: Brand & Platform Switcher ─────────────────────────────────────── */
.help-header__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 12px;
}
.help-header__brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.help-header__brand-text {
  min-width: 0;
}
.help-header__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 11%, transparent);
  color: var(--accent, #ff9f40);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 22%, transparent);
  flex-shrink: 0;
}
.help-header__title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.help-header__title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
  line-height: 1.2;
}
.help-header__badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--accent, #007aff) 12%, transparent);
  color: var(--accent, #007aff);
  border: 1px solid color-mix(in srgb, var(--accent, #007aff) 25%, transparent);
  white-space: nowrap;
}
.help-header__sub {
  font-size: 11px;
  color: var(--text-muted);
  margin: 2px 0 0;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── Platform Switcher ─────────────────────────────────────────────────────── */
.platform-switcher {
  display: inline-flex;
  align-items: center;
  background: var(--bg-hover, rgba(128, 128, 128, 0.08));
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 3px;
  gap: 2px;
  flex-shrink: 0;
  --jelly-bg: var(--bg-elev, #ffffff);
  --jelly-radius: 6px;
  --jelly-shadow: 0 2px 6px rgba(15, 23, 42, 0.1);
}
.platform-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  height: 23px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  background: transparent;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  transition: color 0.12s ease, background-color 0.12s ease;
  user-select: none;
  white-space: nowrap;
}
.platform-btn:hover:not(.is-active) {
  color: var(--text);
  background: var(--bg-active, rgba(128, 128, 128, 0.1));
}
.platform-btn.is-active {
  background: var(--bg-elev, #ffffff);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.platform-switcher[data-jelly-ready="true"] .platform-btn.is-active {
  background: transparent;
  box-shadow: none;
}

/* ── Row 2: Controls (Tabs + Aurora Search) ───────────────────────────────── */
.help-header__controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 12px;
}
.help-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  background: var(--bg-hover, rgba(128, 128, 128, 0.06));
  border-radius: 9px;
  padding: 3px;
  border: 1px solid var(--border);
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;
  --jelly-bg: var(--bg-elev, #ffffff);
  --jelly-radius: 6px;
  --jelly-shadow: 0 2px 6px rgba(15, 23, 42, 0.1);
}
.help-tabs::-webkit-scrollbar {
  display: none;
}
.help-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  height: 25px;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 500;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: color 0.12s ease, background-color 0.12s ease;
  white-space: nowrap;
}
.help-tab:hover:not(.is-active) {
  color: var(--text);
  background: var(--bg-active, rgba(128, 128, 128, 0.08));
}
.help-tab.is-active {
  background: var(--bg-elev, #ffffff);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
}
.help-tabs[data-jelly-ready="true"] .help-tab.is-active {
  background: transparent;
  box-shadow: none;
}
.help-tab__count {
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  background: var(--bg-active, rgba(128, 128, 128, 0.15));
  padding: 1px 5px;
  border-radius: 9999px;
  color: var(--text-faint);
  transition: background-color 0.15s ease, color 0.15s ease;
}
.help-tab__count.is-hit {
  background: color-mix(in srgb, var(--accent, #ff9f40) 18%, transparent);
  color: var(--accent, #ff9f40);
  font-weight: 600;
}

/* Aurora Live Search Bar */
.help-search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1;
  max-width: 390px;
  min-width: 180px;
}
.help-search__icon {
  position: absolute;
  left: 10px;
  color: var(--text-faint);
  pointer-events: none;
  transition: color 0.15s ease;
}
.help-search.has-query .help-search__icon,
.help-search:focus-within .help-search__icon {
  color: var(--accent, #ff9f40);
}
.help-search__input {
  width: 100%;
  height: 31px;
  padding: 0 28px 0 30px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg-hover, rgba(128, 128, 128, 0.06));
  color: var(--text);
  font-size: 11.5px;
  outline: none;
  transition: border-color 0.16s ease, background-color 0.16s ease, box-shadow 0.16s ease;
}
.help-search.has-query .help-search__input {
  padding-right: 96px;
}
.help-search__input:focus {
  border-color: var(--accent, #ff9f40);
  background: var(--bg, #ffffff);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent, #ff9f40) 18%, transparent);
}
.help-search__badge {
  position: absolute;
  right: 26px;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 1px 6px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  color: var(--accent, #ff9f40);
  pointer-events: none;
  white-space: nowrap;
}
.help-search__clear {
  position: absolute;
  right: 6px;
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-active, rgba(128, 128, 128, 0.12));
  border: none;
  border-radius: 9999px;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 10px;
  padding: 0;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.help-search__clear:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 18%, transparent);
  color: var(--text);
}

/* Cross-tab Match Jump Banner */
.help-cross-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
  padding: 9px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 8%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 26%, transparent);
}
.help-cross-banner__text {
  font-size: 12px;
  color: var(--text-muted);
}
.help-cross-banner__pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.help-cross-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 9999px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 38%, transparent);
  background: var(--bg);
  color: var(--accent, #ff9f40);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 0.12s ease, background-color 0.12s ease;
}
.help-cross-pill:hover {
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--bg));
  transform: translateY(-1px);
}
.help-cross-pill__count {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 16%, transparent);
}

/* CLI Tab Empty State */
.help-cli-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 48px 16px;
  gap: 10px;
  color: var(--text-muted);
  text-align: center;
}
.help-cli-empty__icon {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
  color: var(--accent, #ff9f40);
}
.help-cli-empty__text {
  font-size: 13px;
  color: var(--text-muted);
}
.help-cli-empty__btn {
  padding: 5px 14px;
  border-radius: 9999px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease;
}
.help-cli-empty__btn:hover {
  border-color: var(--accent, #ff9f40);
  color: var(--accent, #ff9f40);
}

/* ── Footer ───────────────────────────────────────────────────────────────── */
.help-ftr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  font-size: 11px;
  color: var(--text-faint);
}
.help-ftr__hint {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.help-ftr__hint-icon {
  color: var(--accent, #ff9f40);
  flex-shrink: 0;
}
.help-ftr__badge {
  font-weight: 600;
  color: var(--accent, #ff9f40);
  white-space: nowrap;
}

@media (max-width: 820px) {
  .help-header__top {
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }
  .help-header__controls {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .help-search {
    max-width: 100%;
    min-width: 0;
  }
  .help-ftr {
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
}

@media (max-width: 540px) {
  .help-header__sub {
    display: none;
  }
  .help-header__badge {
    display: none;
  }
}
</style>

<style>
/* Teleported DsModal panel overrides (must be non-scoped to reach <Teleport to="body">) */
.help-modal-panel.ds-modal__panel {
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  border: 1px solid color-mix(in srgb, var(--border) 90%, transparent);
  box-shadow: var(--glass-shadow-pop, 0 20px 50px rgba(0, 0, 0, 0.22));
}
.help-modal-panel .ds-modal__head {
  align-items: flex-start;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 82%, transparent);
  background: transparent;
  flex-shrink: 0;
}
.help-modal-panel .ds-modal__close {
  margin-top: 2px;
  flex-shrink: 0;
}
.help-modal-panel .ds-modal__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.help-modal-panel .ds-modal__foot {
  flex-shrink: 0;
}

/* Non-scoped highlight & narrow-viewport rules (avoids :global inside scoped) */
::highlight(help-search-match) {
  background-color: rgba(255, 165, 77, 0.34);
  color: inherit;
}

.help-filter-hidden {
  display: none !important;
}

:root.narrow-viewport .help-header__top {
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
:root.narrow-viewport .help-header__sub,
:root.narrow-viewport .help-header__badge {
  display: none;
}
:root.narrow-viewport .help-header__controls {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}
:root.narrow-viewport .help-tabs {
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
}
:root.narrow-viewport .help-search {
  max-width: 100%;
  min-width: 0;
  width: 100%;
}
:root.narrow-viewport .help-ftr {
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
</style>
