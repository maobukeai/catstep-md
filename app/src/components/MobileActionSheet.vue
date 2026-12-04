<script setup lang="ts">
/**
 * MobileActionSheet.vue
 *
 * Native iOS / Material 3 style bottom action sheet triggered by the `⋯` button
 * on mobile screens (<640px). Brings complete desktop feature parity to mobile:
 * 1. Document Info, Primary Save, Quick File Actions & Live Statistics
 * 2. Search, Command Palette, Quick Switcher & Knowledge Panel Hub
 * 3. Share & Export Hub (Image/PDF/Word/HTML + Copy MD/HTML + Native Share)
 * 4. Writing Assistants & View Modes (Clean AI, CJK Proofread, Reading, Focus, Typewriter)
 * 5. Help & About Quick Links
 */
import { ref, computed, onBeforeUnmount } from 'vue';
import { useTabsStore } from '../stores/tabs';
import { useSettingsStore } from '../stores/settings';
import { cjkWordCount } from '../lib/chinese';
import { useI18n } from '../i18n';
import BrandMark from './BrandMark.vue';

const isAppStoreBuild =
  typeof document !== 'undefined' && document.documentElement?.dataset?.appStoreBuild === '1';

const props = defineProps<{
  open: boolean;
  saving?: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'save'): void;
  (e: 'export', type: 'image' | 'pdf' | 'docx' | 'html'): void;
  (e: 'clean-ai'): void;
  (e: 'cjk-proofread'): void;
  (e: 'open-outline'): void;
  (e: 'open-help'): void;
  (e: 'open-about'): void;
  (e: 'open-settings', section?: string): void;
}>();

const tabs = useTabsStore();
const settings = useSettingsStore();
const { t } = useI18n();

const activeTab = computed(() => tabs.activeTab);

const QUICK_TEMPLATES = [
  { id: 'meeting', icon: '🤝', labelKey: 'templates.meeting' },
  { id: 'spec', icon: '📐', labelKey: 'templates.spec' },
  { id: 'reading', icon: '📖', labelKey: 'templates.reading' },
  { id: 'weekly', icon: '📊', labelKey: 'templates.weekly' },
  { id: 'article', icon: '✍️', labelKey: 'templates.article' },
] as const;

function normalizeStarPath(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

const isCurrentStarred = computed<boolean>(() => {
  if (!props.open) return false;
  const fp = activeTab.value?.filePath;
  if (!fp) return false;
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem('solomd.workspace.v1');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { starredFiles?: unknown };
    if (!Array.isArray(parsed.starredFiles)) return false;
    const target = normalizeStarPath(fp);
    return parsed.starredFiles.some((item) => typeof item === 'string' && normalizeStarPath(item) === target);
  } catch {
    return false;
  }
});

type TripleMode = 'edit' | 'reading' | 'source';

const DEFAULT_FONT_SIZE = 15;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 28;

const currentTripleMode = computed<TripleMode>(() => {
  if (settings.viewMode === 'reading' || settings.viewMode === 'preview') return 'reading';
  if (settings.viewMode === 'edit' && settings.livePreview === false) return 'source';
  return 'edit';
});

const currentFontSize = computed<number>(() => {
  const raw = Number(settings.fontSize);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_FONT_SIZE;
});

function selectTripleMode(mode: TripleMode) {
  settings.setTripleMode?.(mode);
  emit('close');
}

function stepFontSize(delta: number) {
  const next = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, currentFontSize.value + delta));
  settings.setFontSize?.(next);
}

function resetFontSize() {
  settings.setFontSize?.(DEFAULT_FONT_SIZE);
}

function toggleReadingMode() {
  if (settings.viewMode === 'reading') {
    settings.exitReadingMode();
  } else {
    settings.setTripleMode('reading');
  }
}

function requestSave() {
  if (!activeTab.value || props.saving) return;
  // Save immediately: the shared pipeline captures this tab before waiting
  // for IME. A delayed action could save a different tab after a switch.
  emit('save');
}

function dispatchMenu(actionId: string) {
  window.dispatchEvent(new CustomEvent('solomd:menu-action', { detail: actionId }));
}

function openRightPane(pane: string) {
  window.dispatchEvent(new CustomEvent('solomd:open-right-pane', { detail: { pane } }));
}

async function shareCurrentDoc() {
  const tab = activeTab.value;
  if (!tab) return;
  const title = tab.fileName || t('tabs.untitled');
  const text = tab.content || '';
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return;
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') return;
      console.warn('navigator.share failed, falling back to copy Markdown', err);
    }
  }
  dispatchMenu('file.copyMarkdown');
}

const stats = computed(() => {
  const content = activeTab.value?.content ?? '';
  return cjkWordCount(content);
});

const wordCount = computed(() => stats.value.total);
const charCount = computed(() => stats.value.chars);
const lineCount = computed(() => {
  const c = activeTab.value?.content ?? '';
  return c ? c.split('\n').length : 0;
});
const readingTime = computed(() => Math.max(1, Math.ceil(stats.value.total / 300)));

const dragOffsetY = ref(0);
const isDragging = ref(false);
let startPointerY = 0;
let hasDragged = false;
let capturedEl: HTMLElement | null = null;

function onHandlePointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  isDragging.value = true;
  hasDragged = false;
  startPointerY = e.clientY;
  dragOffsetY.value = 0;
  capturedEl = e.currentTarget as HTMLElement;
  try {
    capturedEl?.setPointerCapture?.(e.pointerId);
  } catch {}
  window.addEventListener('pointermove', onHandlePointerMove);
  window.addEventListener('pointerup', onHandlePointerUp);
  window.addEventListener('pointercancel', onHandlePointerUp);
}

function onHandlePointerMove(e: PointerEvent) {
  if (!isDragging.value) return;
  const deltaY = e.clientY - startPointerY;
  if (Math.abs(deltaY) > 6) {
    hasDragged = true;
  }
  dragOffsetY.value = deltaY > 0 ? deltaY : 0;
}

function onHandlePointerUp(e: PointerEvent) {
  if (!isDragging.value) return;
  isDragging.value = false;
  if (capturedEl) {
    try {
      if (capturedEl.hasPointerCapture(e.pointerId)) {
        capturedEl.releasePointerCapture(e.pointerId);
      }
    } catch {}
    capturedEl = null;
  }
  window.removeEventListener('pointermove', onHandlePointerMove);
  window.removeEventListener('pointerup', onHandlePointerUp);
  window.removeEventListener('pointercancel', onHandlePointerUp);

  const shouldClose = dragOffsetY.value > 60;
  if (shouldClose) {
    emit('close');
  }
  dragOffsetY.value = 0;
  setTimeout(() => {
    hasDragged = false;
  }, 50);
}

function onHandleClick() {
  if (hasDragged) return;
  emit('close');
}

onBeforeUnmount(() => {
  if (capturedEl) {
    capturedEl = null;
  }
  window.removeEventListener('pointermove', onHandlePointerMove);
  window.removeEventListener('pointerup', onHandlePointerUp);
  window.removeEventListener('pointercancel', onHandlePointerUp);
});

function handleAction(callback: () => void) {
  emit('close');
  // Defer slightly for smooth sheet dismiss animation
  setTimeout(callback, 120);
}
</script>

<template>
  <Teleport to="body">
    <Transition name="sheet-fade">
      <div
        v-if="open"
        class="mobile-sheet-backdrop"
        @click="emit('close')"
        aria-hidden="true"
      />
    </Transition>

    <Transition name="sheet-slide">
      <aside
        v-if="open"
        class="mobile-sheet"
        :style="{
          transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
          transition: isDragging ? 'none' : 'transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
        }"
        role="dialog"
        aria-modal="true"
        :aria-label="t('mobileUi.moreActions')"
      >
        <!-- Drag Handle Indicator -->
        <div
          class="mobile-sheet__handle-wrap"
          @click="onHandleClick"
          @pointerdown="onHandlePointerDown"
          :title="t('mobileUi.tapToDismiss')"
        >
          <div class="mobile-sheet__handle" />
        </div>

        <div class="mobile-sheet__scrollable">
          <!-- 1. Document Info, Save, Quick File Strip & Live Statistics Card -->
          <section class="mobile-sheet__card mobile-sheet__card--docinfo">
            <div class="docinfo-header">
              <div class="docinfo-title-wrap">
                <span class="docinfo-icon" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                </span>
                <span class="docinfo-filename" :title="activeTab?.fileName || t('tabs.untitled')">
                  {{ activeTab?.fileName || t('tabs.untitled') }}
                </span>
                <span
                  v-if="activeTab && tabs.isDirty(activeTab.id)"
                  class="docinfo-dirty-badge"
                  :title="t('unsaved.title')"
                >●</span>
              </div>
              <button
                type="button"
                class="docinfo-close-btn"
                @click="emit('close')"
                :aria-label="t('common.close')"
              >
                ✕
              </button>
            </div>

            <button
              type="button"
              class="docinfo-save-btn"
              :disabled="!activeTab || props.saving"
              :aria-busy="!!props.saving"
              @click="requestSave"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2Z" />
                <path d="M17 21v-8H7v8M7 3v5h9" />
              </svg>
              <span>{{ t('menubar.save') }}</span>
            </button>

            <!-- Quick File Action Strip -->
            <div class="docinfo-file-strip" :aria-label="t('mobileUi.fileActionsSection')">
              <button
                type="button"
                class="file-pill-btn file-pill-btn--daily"
                @click="handleAction(() => dispatchMenu('daily.openToday'))"
              >
                <span class="file-pill-emoji" aria-hidden="true">📅</span>
                <span>{{ t('explorer.dailyToday') }}</span>
              </button>
              <button
                type="button"
                class="file-pill-btn"
                :class="{ 'file-pill-btn--starred': isCurrentStarred }"
                :disabled="!activeTab"
                @click="handleAction(() => dispatchMenu('workspace.toggleStar'))"
              >
                <span class="file-pill-star" aria-hidden="true">{{ isCurrentStarred ? '★' : '☆' }}</span>
                <span>{{ isCurrentStarred ? t('explorer.unstar') : t('explorer.star') }}</span>
              </button>
              <button
                type="button"
                class="file-pill-btn"
                @click="handleAction(() => dispatchMenu('file.new'))"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="12" y1="18" x2="12" y2="12" />
                  <line x1="9" y1="15" x2="15" y2="15" />
                </svg>
                <span>{{ t('mobileUi.newNote') }}</span>
              </button>
              <button
                type="button"
                class="file-pill-btn"
                @click="handleAction(() => dispatchMenu('file.open'))"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
                  <polyline points="13 2 13 9 20 9" />
                </svg>
                <span>{{ t('mobileUi.openFile') }}</span>
              </button>
              <button
                type="button"
                class="file-pill-btn"
                @click="handleAction(() => dispatchMenu('file.openFolder'))"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
                <span>{{ t('mobileUi.openFolder') }}</span>
              </button>
              <button
                type="button"
                class="file-pill-btn"
                @click="handleAction(() => dispatchMenu('file.saveAs'))"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                  <polyline points="17 21 17 13 7 13 7 21" />
                </svg>
                <span>{{ t('mobileUi.saveAs') }}</span>
              </button>
              <button
                type="button"
                class="file-pill-btn"
                @click="handleAction(() => dispatchMenu('file.import'))"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span>{{ t('mobileUi.importDocs') }}</span>
              </button>
            </div>

            <!-- Quick Template Chips Row -->
            <div class="docinfo-template-section" :aria-label="t('explorer.newFromTemplate')">
              <div class="docinfo-template-label">
                <span aria-hidden="true">📄</span>
                <span>{{ t('explorer.newFromTemplate') }}</span>
              </div>
              <div class="docinfo-template-strip">
                <button
                  v-for="tpl in QUICK_TEMPLATES"
                  :key="tpl.id"
                  type="button"
                  class="template-chip-btn"
                  @click="handleAction(() => dispatchMenu(`note.fromTemplate:${tpl.id}`))"
                >
                  <span class="template-chip-btn__icon" aria-hidden="true">{{ tpl.icon }}</span>
                  <span>{{ t(tpl.labelKey) }}</span>
                </button>
              </div>
            </div>

            <div class="docinfo-grid">
              <div class="docinfo-stat">
                <div class="stat-value">{{ wordCount.toLocaleString() }}</div>
                <div class="stat-label">{{ t('statusbar.totalWords') }}</div>
              </div>
              <div class="docinfo-stat">
                <div class="stat-value">{{ charCount.toLocaleString() }}</div>
                <div class="stat-label">{{ t('statusbar.charsWithSpaces') }}</div>
              </div>
              <div class="docinfo-stat">
                <div class="stat-value">{{ lineCount.toLocaleString() }}</div>
                <div class="stat-label">{{ t('statusbar.totalLines') }}</div>
              </div>
              <div class="docinfo-stat">
                <div class="stat-value">
                  {{ readingTime }}<span class="stat-unit">{{ t('statusbar.minuteUnit') }}</span>
                </div>
                <div class="stat-label">{{ t('statusbar.readingTime') }}</div>
              </div>
            </div>
          </section>

          <!-- 1.5 Quick Display Controls: View Mode Switcher + Font Size Stepper -->
          <section class="mobile-sheet__card mobile-sheet__card--display">
            <div class="display-control-row">
              <span class="display-control-label">{{ t('mobileUi.viewModeLabel') }}</span>
              <div class="display-seg-group" role="group" :aria-label="t('mobileUi.viewModeLabel')">
                <button
                  type="button"
                  class="display-seg-btn"
                  :class="{ 'is-active': currentTripleMode === 'edit' }"
                  :aria-pressed="currentTripleMode === 'edit'"
                  @click="selectTripleMode('edit')"
                >
                  {{ t('toolbar.edit') }}
                </button>
                <button
                  type="button"
                  class="display-seg-btn"
                  :class="{ 'is-active': currentTripleMode === 'reading' }"
                  :aria-pressed="currentTripleMode === 'reading'"
                  @click="selectTripleMode('reading')"
                >
                  {{ t('toolbar.read') }}
                </button>
                <button
                  type="button"
                  class="display-seg-btn"
                  :class="{ 'is-active': currentTripleMode === 'source' }"
                  :aria-pressed="currentTripleMode === 'source'"
                  @click="selectTripleMode('source')"
                >
                  {{ t('toolbar.source') }}
                </button>
              </div>
            </div>

            <div class="display-control-row display-control-row--font">
              <span class="display-control-label">{{ t('mobileUi.fontSizeLabel') }}</span>
              <div class="display-font-controls">
                <div class="display-font-stepper" role="group" :aria-label="t('mobileUi.fontSizeLabel')">
                  <button
                    type="button"
                    class="font-step-btn"
                    :disabled="currentFontSize <= MIN_FONT_SIZE"
                    :title="t('reading.fontSmaller')"
                    :aria-label="t('reading.fontSmaller')"
                    @click="stepFontSize(-1)"
                  >
                    A-
                  </button>
                  <span class="font-size-value">{{ currentFontSize }}px</span>
                  <button
                    type="button"
                    class="font-step-btn"
                    :disabled="currentFontSize >= MAX_FONT_SIZE"
                    :title="t('reading.fontLarger')"
                    :aria-label="t('reading.fontLarger')"
                    @click="stepFontSize(1)"
                  >
                    A+
                  </button>
                </div>
                <button
                  type="button"
                  class="font-reset-btn"
                  :disabled="currentFontSize === DEFAULT_FONT_SIZE"
                  :title="`${t('mobileUi.fontReset')} ${DEFAULT_FONT_SIZE}px`"
                  @click="resetFontSize"
                >
                  {{ t('mobileUi.fontReset') }} {{ DEFAULT_FONT_SIZE }}px
                </button>
              </div>
            </div>
          </section>

          <!-- 2. Search, Commands & Knowledge Panels -->
          <div class="mobile-sheet__section-title">{{ t('mobileUi.navAndPanelsSection') }}</div>
          <div class="mobile-sheet__list-card">
            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => dispatchMenu('palette.open'))"
            >
              <div class="list-item__icon-box list-item__icon-box--palette">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="4 17 10 11 4 5" />
                  <line x1="12" y1="19" x2="20" y2="19" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('mobileUi.cmdPalette') }}</div>
                <div class="list-item__desc">{{ t('mobileUi.cmdPaletteDesc') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => dispatchMenu('quickSwitcher.open'))"
            >
              <div class="list-item__icon-box list-item__icon-box--switch">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="17 1 21 5 17 9" />
                  <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                  <polyline points="7 23 3 19 7 15" />
                  <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('mobileUi.quickSwitcher') }}</div>
                <div class="list-item__desc">{{ t('mobileUi.quickSwitcherDesc') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => openRightPane('search'))"
            >
              <div class="list-item__icon-box list-item__icon-box--search">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('mobileUi.vaultSearch') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              v-if="!isAppStoreBuild"
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => dispatchMenu('ragSearch.open'))"
            >
              <div class="list-item__icon-box list-item__icon-box--rag">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M10 2L12.5 8.5L19 11L12.5 13.5L10 20L7.5 13.5L1 11L7.5 8.5L10 2Z" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('mobileUi.semanticSearch') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => emit('open-outline'))"
            >
              <div class="list-item__icon-box list-item__icon-box--outline">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('menubar.docOutline') }}</div>
                <div class="list-item__desc">{{ t('mobileUi.outlineDesc') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>
          </div>

          <!-- Knowledge Panel Quick Tiles -->
          <div class="mobile-sheet__panel-grid">
            <button
              type="button"
              class="panel-tile"
              @click="handleAction(() => openRightPane('inspector'))"
            >
              <span class="panel-tile__icon panel-tile__icon--indigo" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="4" y1="6" x2="20" y2="6" />
                  <line x1="4" y1="12" x2="14" y2="12" />
                  <line x1="4" y1="18" x2="17" y2="18" />
                </svg>
              </span>
              <span class="panel-tile__label">{{ t('mobileUi.inspector') }}</span>
            </button>

            <button
              type="button"
              class="panel-tile"
              @click="handleAction(() => openRightPane('backlinks'))"
            >
              <span class="panel-tile__icon panel-tile__icon--sky" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                </svg>
              </span>
              <span class="panel-tile__label">{{ t('mobileUi.backlinks') }}</span>
            </button>

            <button
              type="button"
              class="panel-tile"
              @click="handleAction(() => openRightPane('tags'))"
            >
              <span class="panel-tile__icon panel-tile__icon--emerald" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                  <line x1="7" y1="7" x2="7.01" y2="7" />
                </svg>
              </span>
              <span class="panel-tile__label">{{ t('mobileUi.tags') }}</span>
            </button>

            <button
              type="button"
              class="panel-tile"
              @click="handleAction(() => openRightPane('tasks'))"
            >
              <span class="panel-tile__icon panel-tile__icon--amber" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="9 11 12 14 22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
              </span>
              <span class="panel-tile__label">{{ t('mobileUi.tasks') }}</span>
            </button>

            <button
              type="button"
              class="panel-tile"
              @click="handleAction(() => openRightPane('history'))"
            >
              <span class="panel-tile__icon panel-tile__icon--purple" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="9" />
                  <polyline points="12 7 12 12 15 15" />
                </svg>
              </span>
              <span class="panel-tile__label">{{ t('mobileUi.history') }}</span>
            </button>

            <button
              type="button"
              class="panel-tile"
              @click="handleAction(() => dispatchMenu('tools.pomodoro'))"
            >
              <span class="panel-tile__icon panel-tile__icon--rose" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="13" r="8" />
                  <path d="M12 9v4l2 2" />
                  <path d="M9 2h6" />
                </svg>
              </span>
              <span class="panel-tile__label">{{ t('mobileUi.pomodoro') }}</span>
            </button>

            <button
              type="button"
              class="panel-tile"
              @click="handleAction(() => dispatchMenu('themes.marketplace'))"
            >
              <span class="panel-tile__icon panel-tile__icon--teal" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="13.5" cy="6.5" r="1.5" />
                  <circle cx="17.5" cy="10.5" r="1.5" />
                  <circle cx="8.5" cy="7.5" r="1.5" />
                  <circle cx="6.5" cy="12.5" r="1.5" />
                  <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c3.31 0 6-2.69 6-6 0-4.96-4.49-9-10-9z" />
                </svg>
              </span>
              <span class="panel-tile__label">{{ t('mobileUi.themeMarket') }}</span>
            </button>
          </div>

          <!-- 3. Share & Export Section -->
          <div class="mobile-sheet__section-title">{{ t('mobileUi.shareExportSection') }}</div>
          <div class="mobile-sheet__grid">
            <button
              type="button"
              class="mobile-sheet__grid-btn"
              @click="handleAction(() => emit('export', 'image'))"
            >
              <div class="grid-btn-icon grid-btn-icon--image">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <polyline points="21 15 16 10 5 21" />
                </svg>
              </div>
              <span class="grid-btn-label">{{ t('menubar.exportImage') }}</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__grid-btn"
              @click="handleAction(() => emit('export', 'pdf'))"
            >
              <div class="grid-btn-icon grid-btn-icon--pdf">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="16" y1="13" x2="8" y2="13" />
                  <line x1="16" y1="17" x2="8" y2="17" />
                  <polyline points="10 9 9 9 8 9" />
                </svg>
              </div>
              <span class="grid-btn-label">{{ t('menubar.exportPdf') }}</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__grid-btn"
              @click="handleAction(() => emit('export', 'docx'))"
            >
              <div class="grid-btn-icon grid-btn-icon--word">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                  <polyline points="7 9 9 15 12 10 15 15 17 9" />
                </svg>
              </div>
              <span class="grid-btn-label">{{ t('menubar.exportDocx') }}</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__grid-btn"
              @click="handleAction(() => emit('export', 'html'))"
            >
              <div class="grid-btn-icon grid-btn-icon--html">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="16 18 22 12 16 6" />
                  <polyline points="8 6 2 12 8 18" />
                </svg>
              </div>
              <span class="grid-btn-label">{{ t('menubar.exportHtml') }}</span>
            </button>
          </div>

          <div class="mobile-sheet__share-strip">
            <button
              type="button"
              class="share-chip-btn"
              :disabled="!activeTab"
              @click="handleAction(() => dispatchMenu('file.copyMarkdown'))"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              <span>{{ t('mobileUi.copyMarkdown') }}</span>
            </button>
            <button
              type="button"
              class="share-chip-btn"
              :disabled="!activeTab"
              @click="handleAction(() => dispatchMenu('file.copyHtml'))"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="16 18 22 12 16 6" />
                <polyline points="8 6 2 12 8 18" />
              </svg>
              <span>{{ t('mobileUi.copyHtml') }}</span>
            </button>
            <button
              type="button"
              class="share-chip-btn share-chip-btn--accent"
              :disabled="!activeTab"
              @click="handleAction(() => void shareCurrentDoc())"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="18" cy="5" r="3" />
                <circle cx="6" cy="12" r="3" />
                <circle cx="18" cy="19" r="3" />
                <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
              </svg>
              <span>{{ t('mobileUi.shareDoc') }}</span>
            </button>
          </div>

          <!-- 4. Writing Assistants & View Modes -->
          <div class="mobile-sheet__section-title">{{ t('mobileUi.writingToolsSection') }}</div>
          <div class="mobile-sheet__list-card">
            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => emit('clean-ai'))"
            >
              <div class="list-item__icon-box list-item__icon-box--clean">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 2l1.8 4.6L18 8.4l-4.2 1.8L12 15l-1.8-4.8L6 8.4l4.2-1.8L12 2z" />
                  <path d="M5 19l1.2-3M19 19l-1.2-3" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('menubar.cleanAI') }}</div>
                <div class="list-item__desc">{{ t('mobileUi.cleanAiDesc') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => emit('cjk-proofread'))"
            >
              <div class="list-item__icon-box list-item__icon-box--cjk">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('menubar.cjkProofread') }}</div>
                <div class="list-item__desc">{{ t('mobileUi.cjkProofreadDesc') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              :disabled="!activeTab"
              @click="handleAction(() => dispatchMenu('format.cjkSpacing'))"
            >
              <div class="list-item__icon-box list-item__icon-box--spacing">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 17l3.5-10L11 17" />
                  <line x1="5.2" y1="14" x2="9.8" y2="14" />
                  <line x1="15" y1="7" x2="15" y2="17" />
                  <line x1="20" y1="7" x2="20" y2="17" />
                  <polyline points="13 10 15 12 13 14" />
                  <polyline points="22 10 20 12 22 14" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('bubble.cjkSpace') }}</div>
                <div class="list-item__desc">{{ t('mobileUi.cjkProofreadDesc') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(toggleReadingMode)"
            >
              <div class="list-item__icon-box list-item__icon-box--reading">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                  <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">
                  {{ settings.viewMode === 'reading' ? t('statusbar.returnToLive') : t('menubar.readingMode') }}
                </div>
                <div class="list-item__desc">
                  {{ settings.viewMode === 'reading' ? t('mobileUi.readingExitDesc') : t('mobileUi.readingEnterDesc') }}
                </div>
              </div>
              <span
                class="list-item__switch"
                :class="{ 'is-on': settings.viewMode === 'reading' }"
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              role="switch"
              :aria-checked="!!settings.focusMode"
              @click="settings.toggleFocusMode()"
            >
              <div class="list-item__icon-box list-item__icon-box--focus">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('mobileUi.focusMode') }}</div>
              </div>
              <span
                class="list-item__switch"
                :class="{ 'is-on': !!settings.focusMode }"
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              role="switch"
              :aria-checked="!!settings.typewriterMode"
              @click="settings.toggleTypewriterMode()"
            >
              <div class="list-item__icon-box list-item__icon-box--typewriter">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="4" y1="6" x2="20" y2="6" />
                  <line x1="4" y1="12" x2="20" y2="12" />
                  <line x1="4" y1="18" x2="20" y2="18" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('mobileUi.typewriterMode') }}</div>
              </div>
              <span
                class="list-item__switch"
                :class="{ 'is-on': !!settings.typewriterMode }"
                aria-hidden="true"
              />
            </button>
          </div>

          <!-- 5. Help & About -->
          <div class="mobile-sheet__section-title">{{ t('mobileUi.helpAboutSection') }}</div>
          <div class="mobile-sheet__list-card">
            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => emit('open-help'))"
            >
              <div class="list-item__icon-box list-item__icon-box--help">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('menubar.mdHelp') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              class="mobile-sheet__list-item"
              @click="handleAction(() => emit('open-about'))"
            >
              <div class="list-item__icon-box list-item__icon-box--about">
                <BrandMark :size="18" />
              </div>
              <div class="list-item__info">
                <div class="list-item__name">{{ t('menubar.about') }}</div>
              </div>
              <span class="list-item__arrow" aria-hidden="true">›</span>
            </button>
          </div>
        </div>
      </aside>
    </Transition>
  </Teleport>
</template>

<style scoped>
.mobile-sheet-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  z-index: 9998;
}

.mobile-sheet {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(ellipse 80% 34% at 50% 0%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 72%),
    color-mix(in srgb, var(--bg-elev) 88%, var(--bg));
  backdrop-filter: blur(26px) saturate(175%);
  -webkit-backdrop-filter: blur(26px) saturate(175%);
  border-top-left-radius: 24px;
  border-top-right-radius: 24px;
  border-top: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  box-shadow: 0 -14px 44px rgba(0, 0, 0, 0.24);
  z-index: 9999;
  user-select: none;
  box-sizing: border-box;
}

.mobile-sheet__handle-wrap {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 28px;
  flex-shrink: 0;
  cursor: grab;
  touch-action: none;
}

.mobile-sheet__handle {
  width: 38px;
  height: 4.5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-muted) 42%, transparent);
}

.mobile-sheet__scrollable {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 0 14px calc(24px + max(env(safe-area-inset-bottom, 20px), var(--android-safe-bottom, 20px))) 14px;
}

/* 1. Document Info Card */
.mobile-sheet__card--docinfo {
  background: color-mix(in srgb, var(--accent) 9%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  border-radius: 16px;
  padding: 12px 14px;
  margin-bottom: 14px;
}

.docinfo-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.docinfo-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.docinfo-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--accent);
  flex-shrink: 0;
}

.docinfo-filename {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.docinfo-dirty-badge {
  color: var(--accent);
  font-size: 9px;
  flex-shrink: 0;
}

.docinfo-close-btn {
  background: var(--bg-hover);
  border: none;
  color: var(--text-muted);
  width: 28px;
  height: 28px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  cursor: pointer;
  flex-shrink: 0;
}

.docinfo-close-btn:active {
  background: var(--border);
}

.docinfo-save-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  margin: 10px 0;
  border: 1px solid color-mix(in srgb, var(--accent) 60%, transparent);
  border-radius: 11px;
  color: var(--accent-fg, #ffffff);
  background: var(--accent);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  box-shadow: 0 4px 14px color-mix(in srgb, var(--accent) 30%, transparent);
  transition: transform 0.12s ease, opacity 0.15s ease;
  cursor: pointer;
}

.docinfo-save-btn:active:not(:disabled) {
  transform: scale(0.98);
  opacity: 0.92;
}

.docinfo-save-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* Quick File Action Strip */
.docinfo-file-strip {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 10px;
  margin-bottom: 2px;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}
.docinfo-file-strip::-webkit-scrollbar {
  display: none;
}

.file-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  min-height: 34px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-elev) 90%, transparent);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: transform 0.1s ease, background-color 0.12s ease, border-color 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.file-pill-btn:active:not(:disabled) {
  transform: scale(0.95);
  background: var(--bg-hover);
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
}

.file-pill-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.file-pill-btn--daily {
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-elev));
  border-color: color-mix(in srgb, var(--accent) 34%, var(--border));
  color: var(--accent);
  font-weight: 600;
}

.file-pill-btn--starred {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.38);
  color: #d97706;
  font-weight: 600;
}

.file-pill-emoji,
.file-pill-star {
  font-size: 13px;
  line-height: 1;
}

.file-pill-star {
  color: #f59e0b;
}

/* Quick Template Chips Row */
.docinfo-template-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 10px;
}

.docinfo-template-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.02em;
  padding-left: 2px;
}

.docinfo-template-strip {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}

.docinfo-template-strip::-webkit-scrollbar {
  display: none;
}

.template-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  min-height: 32px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  background: color-mix(in srgb, var(--bg-elev) 92%, transparent);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: transform 0.1s ease, background-color 0.12s ease, border-color 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.template-chip-btn:active {
  transform: scale(0.95);
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-elev));
  border-color: color-mix(in srgb, var(--accent) 42%, var(--border));
}

.template-chip-btn__icon {
  font-size: 12.5px;
  line-height: 1;
}

.docinfo-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  background: color-mix(in srgb, var(--bg-elev) 88%, transparent);
  border-radius: 12px;
  padding: 10px 4px;
  border: 1px solid var(--border);
}

.docinfo-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.stat-value {
  font-size: 15.5px;
  font-weight: 700;
  color: var(--text);
  font-family: var(--font-mono, monospace);
  line-height: 1.2;
}

.stat-unit {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  margin-left: 2px;
}

.stat-label {
  font-size: 10.5px;
  color: var(--text-muted);
  margin-top: 2px;
}

/* 1.5 Quick Display Controls Card */
.mobile-sheet__card--display {
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 12px 14px;
  margin-bottom: 12px;
}

.display-control-row {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.display-control-row--font {
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}

.display-control-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.display-seg-group {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--bg-hover) 78%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
}

.display-seg-btn {
  min-height: 36px;
  padding: 0 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease, transform 0.1s ease;
  -webkit-tap-highlight-color: transparent;
}

.display-seg-btn:active {
  transform: scale(0.96);
}

.display-seg-btn.is-active {
  background: var(--bg-elev, var(--bg));
  color: var(--accent);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.1), 0 0 0 1px color-mix(in srgb, var(--accent) 26%, transparent);
}

.display-font-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.display-font-stepper {
  display: inline-flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  padding: 3px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--bg-hover) 78%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
}

.font-step-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  height: 34px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: var(--bg-elev, var(--bg));
  color: var(--text);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  transition: transform 0.1s ease, background-color 0.12s ease, opacity 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.font-step-btn:active:not(:disabled) {
  transform: scale(0.94);
  background: color-mix(in srgb, var(--accent) 14%, var(--bg));
  color: var(--accent);
}

.font-step-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.font-size-value {
  flex: 1;
  text-align: center;
  font-size: 13.5px;
  font-weight: 700;
  font-family: var(--font-mono, monospace);
  color: var(--text);
  padding: 0 6px;
}

.font-reset-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 12px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-elev) 88%, transparent);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: transform 0.1s ease, background-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.font-reset-btn:active:not(:disabled) {
  transform: scale(0.95);
  background: var(--bg-hover);
  color: var(--accent);
}

.font-reset-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

/* Section Titles */
.mobile-sheet__section-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.03em;
  margin: 12px 0 6px 6px;
}

/* Knowledge Panel Quick Grid */
.mobile-sheet__panel-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}

.panel-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 68px;
  padding: 9px 4px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  cursor: pointer;
  transition: transform 0.12s ease, background-color 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.panel-tile:active {
  transform: scale(0.95);
  background: var(--bg-hover);
}

.panel-tile__icon {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.panel-tile__icon--indigo { background: rgba(99, 102, 241, 0.14); color: #6366f1; }
.panel-tile__icon--sky { background: rgba(14, 165, 233, 0.14); color: #0ea5e9; }
.panel-tile__icon--emerald { background: rgba(16, 185, 129, 0.14); color: #10b981; }
.panel-tile__icon--amber { background: rgba(245, 158, 11, 0.14); color: #f59e0b; }
.panel-tile__icon--purple { background: rgba(139, 92, 246, 0.14); color: #8b5cf6; }
.panel-tile__icon--rose { background: rgba(244, 63, 94, 0.14); color: #f43f5e; }
.panel-tile__icon--teal { background: rgba(20, 184, 166, 0.14); color: #14b8a6; }

.panel-tile__label {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  padding: 0 2px;
}

/* Export Grid */
.mobile-sheet__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 8px;
}

.mobile-sheet__grid-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 12px 4px;
  cursor: pointer;
  transition: transform 0.12s ease, background-color 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-sheet__grid-btn:active {
  transform: scale(0.95);
  background: var(--bg-hover);
}

.grid-btn-icon {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.grid-btn-icon--image {
  background: rgba(234, 88, 12, 0.12);
  color: #ea580c;
}

.grid-btn-icon--pdf {
  background: rgba(220, 38, 38, 0.12);
  color: #dc2626;
}

.grid-btn-icon--word {
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
}

.grid-btn-icon--html {
  background: rgba(16, 185, 129, 0.12);
  color: #10b981;
}

.grid-btn-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  padding: 0 2px;
}

/* Copy / Share Strip */
.mobile-sheet__share-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}

.share-chip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 38px;
  padding: 0 8px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: transform 0.1s ease, background-color 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.share-chip-btn:active:not(:disabled) {
  transform: scale(0.96);
  background: var(--bg-hover);
}

.share-chip-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.share-chip-btn--accent {
  background: color-mix(in srgb, var(--accent) 12%, var(--bg));
  border-color: color-mix(in srgb, var(--accent) 34%, var(--border));
  color: var(--accent);
  font-weight: 600;
}

/* List Cards */
.mobile-sheet__list-card {
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
  margin-bottom: 12px;
}

.mobile-sheet__list-item {
  width: 100%;
  display: flex;
  align-items: center;
  min-height: 48px;
  padding: 10px 14px;
  background: transparent;
  border: none;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease;
  -webkit-tap-highlight-color: transparent;
}

.mobile-sheet__list-item:last-child {
  border-bottom: none;
}

.mobile-sheet__list-item:active {
  background: var(--bg-hover);
}

.list-item__icon-box {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 12px;
  flex-shrink: 0;
}

.list-item__icon-box--palette { background: rgba(99, 102, 241, 0.14); color: #6366f1; }
.list-item__icon-box--switch { background: rgba(14, 165, 233, 0.14); color: #0ea5e9; }
.list-item__icon-box--search { background: rgba(20, 184, 166, 0.14); color: #14b8a6; }
.list-item__icon-box--rag { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
.list-item__icon-box--clean { background: rgba(245, 158, 11, 0.14); color: #f59e0b; }
.list-item__icon-box--cjk { background: rgba(14, 165, 233, 0.14); color: #0ea5e9; }
.list-item__icon-box--spacing { background: rgba(6, 182, 212, 0.14); color: #06b6d4; }
.list-item__icon-box--outline { background: rgba(139, 92, 246, 0.14); color: #8b5cf6; }
.list-item__icon-box--reading { background: rgba(16, 185, 129, 0.14); color: #10b981; }
.list-item__icon-box--focus { background: rgba(244, 63, 94, 0.14); color: #f43f5e; }
.list-item__icon-box--typewriter { background: rgba(168, 85, 247, 0.14); color: #a855f7; }
.list-item__icon-box--help { background: rgba(107, 114, 128, 0.14); color: var(--text-muted); }
.list-item__icon-box--about { background: rgba(234, 88, 12, 0.14); color: #ea580c; }

.list-item__info {
  flex: 1;
  min-width: 0;
}

.list-item__name {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text);
  line-height: 1.25;
}

.list-item__desc {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.list-item__arrow {
  color: var(--text-faint);
  font-size: 16px;
  margin-left: 8px;
  flex-shrink: 0;
}

/* Toggle switch indicator */
.list-item__switch {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-muted) 28%, var(--bg-hover));
  margin-left: 10px;
  flex-shrink: 0;
  transition: background-color 0.18s ease;
}

.list-item__switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
  transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}

.list-item__switch.is-on {
  background: var(--accent);
}

.list-item__switch.is-on::after {
  transform: translateX(16px);
}

/* Animations */
.sheet-fade-enter-active,
.sheet-fade-leave-active {
  transition: opacity 0.22s ease;
}

.sheet-fade-enter-from,
.sheet-fade-leave-to {
  opacity: 0;
}

.sheet-slide-enter-active {
  transition: transform 0.26s cubic-bezier(0.16, 1, 0.3, 1);
}

.sheet-slide-leave-active {
  transition: transform 0.2s cubic-bezier(0.4, 0, 1, 1);
}

.sheet-slide-enter-from,
.sheet-slide-leave-to {
  transform: translateY(100%);
}
</style>
