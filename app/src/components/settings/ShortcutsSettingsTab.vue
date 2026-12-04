<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue';
import { useSettingsStore } from '../../stores/settings';
import { useToastsStore } from '../../stores/toasts';
import { useI18n } from '../../i18n';
import { isMacOS, isMobile } from '../../lib/platform';
import { quickCaptureError } from '../../lib/quick-capture-status';
import ShortcutRecorder from './ShortcutRecorder.vue';
import {
  activeKeyActions,
  combosFor,
  conflictFor,
  eventToCombo,
  formatCombo,
  type KeyActionDef,
} from '../../lib/keybindings';

const { t } = useI18n();
const settings = useSettingsStore();
const toasts = useToastsStore();

const isPhoneOrTablet = isMobile();

const recordingAction = ref<string | null>(null);
const recordError = ref<string | null>(null);
const macKeys = isMacOS();

type ShortcutCategoryFilter = 'all' | KeyActionDef['category'];
const CATEGORY_KEYS: readonly KeyActionDef['category'][] = [
  'file',
  'edit',
  'view',
  'navigate',
  'tools',
];

const searchQuery = ref('');
const selectedCategory = ref<ShortcutCategoryFilter>('all');
const modifiedOnly = ref(false);
const conflictsOnly = ref(false);

const allActions = computed(() => activeKeyActions());

function actionLabel(action: KeyActionDef): string {
  const flatKey = `shortcutActions.${action.id.replace(/\./g, '_')}`;
  const localized = t(flatKey);
  if (localized && localized !== flatKey) return localized;
  const cmdKey = `cmd.${action.id}`;
  const translated = t(cmdKey);
  return translated && translated !== cmdKey ? translated : action.label;
}

function actionCombos(action: KeyActionDef): string[] {
  return combosFor(action.id, settings.keybindings).map((c) => formatCombo(c, macKeys));
}

function isCustomised(action: KeyActionDef): boolean {
  return action.id in settings.keybindings;
}

const modifiedCount = computed(() => allActions.value.filter(isCustomised).length);

/** Normalize a combo string so equivalent chords always map to the same key. */
function normalizeChordKey(combo: string): string {
  return combo.trim().toLowerCase().replace(/\s+/g, '');
}

/** Real-time conflict analysis across every active action binding. */
const conflictSummary = computed(() => {
  const comboToActions = new Map<string, KeyActionDef[]>();
  for (const action of allActions.value) {
    const combos = combosFor(action.id, settings.keybindings);
    const seenForAction = new Set<string>();
    for (const combo of combos) {
      const norm = normalizeChordKey(combo);
      if (!norm || seenForAction.has(norm)) continue;
      seenForAction.add(norm);
      const list = comboToActions.get(norm);
      if (list) list.push(action);
      else comboToActions.set(norm, [action]);
    }
  }

  let conflictComboCount = 0;
  const actionConflicts = new Map<string, Set<string>>();

  for (const actions of comboToActions.values()) {
    if (actions.length < 2) continue;
    conflictComboCount += 1;
    for (const act of actions) {
      let others = actionConflicts.get(act.id);
      if (!others) {
        others = new Set<string>();
        actionConflicts.set(act.id, others);
      }
      for (const peer of actions) {
        if (peer.id !== act.id) others.add(peer.id);
      }
    }
  }

  return {
    comboCount: conflictComboCount,
    actionConflicts,
  };
});

function conflictCountFor(actionId: string): number {
  return conflictSummary.value.actionConflicts.get(actionId)?.size ?? 0;
}

function conflictTooltipFor(actionId: string): string {
  const peerIds = conflictSummary.value.actionConflicts.get(actionId);
  if (!peerIds || peerIds.size === 0) return '';
  const names = [...peerIds].map((id) => {
    const found = allActions.value.find((a) => a.id === id);
    return found ? actionLabel(found) : id;
  });
  return t('shortcutsPro.conflictWith', { others: names.join(', ') });
}

const hasActiveFilter = computed(
  () =>
    searchQuery.value.trim().length > 0 ||
    selectedCategory.value !== 'all' ||
    modifiedOnly.value ||
    conflictsOnly.value,
);

function resetFilters(): void {
  searchQuery.value = '';
  selectedCategory.value = 'all';
  modifiedOnly.value = false;
  conflictsOnly.value = false;
}

const keyGroups = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const cats =
    selectedCategory.value === 'all' ? CATEGORY_KEYS : [selectedCategory.value];

  return cats
    .map((key) => {
      const items = allActions.value.filter((a) => {
        if (a.category !== key) return false;
        if (modifiedOnly.value && !isCustomised(a)) return false;
        if (conflictsOnly.value && conflictCountFor(a.id) === 0) return false;
        if (!q) return true;
        const label = actionLabel(a).toLowerCase();
        const chords = actionCombos(a).join(' ').toLowerCase();
        const rawChords = combosFor(a.id, settings.keybindings).join(' ').toLowerCase();
        return (
          label.includes(q) ||
          a.id.toLowerCase().includes(q) ||
          chords.includes(q) ||
          rawChords.includes(q)
        );
      });
      return { key, items };
    })
    .filter((g) => g.items.length > 0);
});

function categoryTitle(cat: KeyActionDef['category']): string {
  return t('settings.keysCat' + cat.charAt(0).toUpperCase() + cat.slice(1));
}

function startRecording(actionId: string): void {
  recordError.value = null;
  recordingAction.value = actionId;
  window.addEventListener('keydown', onRecordKey, true);
}

function stopRecording(): void {
  recordingAction.value = null;
  window.removeEventListener('keydown', onRecordKey, true);
}

function onRecordKey(e: KeyboardEvent): void {
  const id = recordingAction.value;
  if (!id) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') {
    stopRecording();
    return;
  }
  const combo = eventToCombo(e);
  if (!combo) return;
  const clash = conflictFor(combo, id, settings.keybindings);
  if (clash) {
    const other = activeKeyActions().find((a) => a.id === clash);
    recordError.value = t('settings.keysConflict', {
      combo: formatCombo(combo, macKeys),
      action: other ? actionLabel(other) : clash,
    });
    return;
  }
  settings.setKeybinding(id, combo);
  stopRecording();
}

/** C06 — "restore all defaults" wipes every custom binding and is not
 *  undoable, so confirm first (same pattern as the other settings panels)
 *  and toast when done. */
function onResetAllKeybindings() {
  if (!window.confirm(t('settings.keysResetAllConfirm'))) return;
  settings.resetKeybindings();
  conflictsOnly.value = false;
  toasts.success(t('settings.keysResetAllDone'));
}

onUnmounted(stopRecording);
</script>

<template>
  <div class="settings-tab-pane" data-setting-anchor="shortcuts">
    <!-- Global System Hotkeys (Desktop Only) -->
    <div v-if="!isPhoneOrTablet" class="settings-group global-hotkeys-group">
      <div class="settings-group__title">{{ t('settings.quickCaptureSectionTitle') }}</div>
      <div class="settings-group__card global-hotkey-card">
        <!-- Main Quick Capture Row -->
        <label class="setting-row setting-row--clickable">
          <div class="setting-row__info">
            <div class="global-hotkey-title-wrap">
              <span class="setting-row__title">{{ t('settings.quickCapture') }}</span>
              <span class="global-badge">{{ t('shortcutsPro.systemWide') }}</span>
            </div>
            <p class="setting-row__hint">{{ t('settings.quickCaptureHint') }}</p>
          </div>
          <div class="setting-row__control" @click.stop>
            <input
              type="checkbox"
              :checked="settings.quickCaptureEnabled"
              @change="settings.toggleQuickCapture()"
            />
          </div>
        </label>

        <!-- Hotkey Recorder Sub-row -->
        <div v-if="settings.quickCaptureEnabled" class="global-hotkey-config-row">
          <div class="global-hotkey-config-label">
            <span class="config-label-text">{{ t('shortcutsPro.activationHotkey') }}</span>
            <span class="config-sub-hint">{{ t('shortcutsPro.activationHint') }}</span>
          </div>
          <div class="global-hotkey-config-control">
            <ShortcutRecorder
              :model-value="settings.quickCaptureShortcut"
              default-shortcut="CmdOrCtrl+Alt+C"
              @update:model-value="settings.setQuickCaptureShortcut($event)"
            />
          </div>
        </div>

        <!-- Global shortcut error banner (if Tauri failed to register because chord was stolen by another app) -->
        <div v-if="quickCaptureError && settings.quickCaptureEnabled" class="global-hotkey-error-banner">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="error-icon">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <div class="error-text-wrap">
            <span class="error-main-msg">{{ t('settings.quickCaptureFailed', { error: quickCaptureError }) }}</span>
            <span class="error-guide-msg">
              {{ t('shortcutsPro.chordOccupiedGuide') }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- In-App Shortcuts Workbench -->
    <div class="settings-group">
      <div class="kb-section-header">
        <div class="settings-group__title">{{ t('shortcutsPro.inAppTitle') }}</div>
        <button
          v-if="conflictSummary.comboCount > 0"
          type="button"
          class="kb-conflict-summary"
          :class="{ 'is-active': conflictsOnly }"
          @click="conflictsOnly = !conflictsOnly"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          <span>{{ t('shortcutsPro.conflictWarning', { n: conflictSummary.comboCount }) }}</span>
        </button>
      </div>

      <section class="settings-section" style="margin-top: 0;">
        <p class="setting-hint" style="margin-top: 0;">{{ t('settings.keysHint') }}</p>

        <!-- Search + Modified-Only Toggle + Category Filter Bar -->
        <div class="kb-toolbar">
          <div class="kb-search-box">
            <svg class="kb-search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              v-model="searchQuery"
              type="text"
              class="kb-search-input"
              :placeholder="t('shortcutsPro.searchPlaceholder')"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="kb-search-clear"
              aria-label="Clear shortcut filter"
              @click="searchQuery = ''"
            >
              ×
            </button>
          </div>
          <button
            type="button"
            class="kb-toggle-pill"
            :class="{ 'is-active': modifiedOnly }"
            :aria-pressed="modifiedOnly"
            @click="modifiedOnly = !modifiedOnly"
          >
            {{ t('shortcutsPro.modifiedOnly', { n: modifiedCount }) }}
          </button>
        </div>

        <div class="kb-category-chips" role="tablist">
          <button
            type="button"
            class="kb-cat-chip"
            :class="{ 'is-active': selectedCategory === 'all' }"
            @click="selectedCategory = 'all'"
          >
            {{ t('shortcutsPro.allCategories') }}
          </button>
          <button
            v-for="cat in CATEGORY_KEYS"
            :key="cat"
            type="button"
            class="kb-cat-chip"
            :class="{ 'is-active': selectedCategory === cat }"
            @click="selectedCategory = cat"
          >
            {{ categoryTitle(cat) }}
          </button>
        </div>

        <div v-if="keyGroups.length === 0" class="kb-empty-state">
          <p>{{ t('shortcutsPro.noMatches') }}</p>
          <button
            v-if="hasActiveFilter"
            type="button"
            class="kb-btn"
            @click="resetFilters"
          >
            {{ t('shortcutsPro.resetFilters') }}
          </button>
        </div>

        <div v-for="group in keyGroups" :key="group.key" class="kb-group">
          <h4 class="kb-group__title">{{ categoryTitle(group.key) }}</h4>
          <div
            v-for="action in group.items"
            :key="action.id"
            class="kb-row"
            :class="{
              'kb-row--conflict': conflictCountFor(action.id) > 0,
              'kb-row--modified': isCustomised(action),
            }"
          >
            <span class="kb-row__label">
              <span>{{ actionLabel(action) }}</span>
              <span
                v-if="conflictCountFor(action.id) > 0"
                class="kb-conflict-badge"
                :title="conflictTooltipFor(action.id)"
              >
                {{ t('shortcutsPro.conflictBadge', { n: conflictCountFor(action.id) }) }}
              </span>
            </span>
            <span class="kb-row__combos">
              <template v-if="recordingAction === action.id">
                <kbd class="kb-chip kb-chip--recording">{{ t('settings.keysRecording') }}</kbd>
              </template>
              <template v-else-if="actionCombos(action).length">
                <kbd
                  v-for="c in actionCombos(action)"
                  :key="c"
                  class="kb-chip"
                  :class="{ 'kb-chip--conflict': conflictCountFor(action.id) > 0 }"
                >{{ c }}</kbd>
              </template>
              <span v-else class="kb-row__unbound">{{ t('settings.keysUnbound') }}</span>
            </span>
            <span class="kb-row__actions">
              <button
                class="kb-btn"
                :disabled="recordingAction !== null && recordingAction !== action.id"
                @click="recordingAction === action.id ? stopRecording() : startRecording(action.id)"
              >{{ recordingAction === action.id ? t('settings.keysCancel') : t('settings.keysChange') }}</button>
              <button class="kb-btn" @click="settings.setKeybinding(action.id, null)">{{ t('settings.keysUnbind') }}</button>
              <button
                class="kb-btn"
                :disabled="!isCustomised(action)"
                @click="settings.setKeybinding(action.id, undefined)"
              >{{ t('settings.keysReset') }}</button>
            </span>
          </div>
        </div>
        <p v-if="recordError" class="kb-error">{{ recordError }}</p>
        <button class="kb-btn kb-btn--wide" @click="onResetAllKeybindings">{{ t('settings.keysResetAll') }}</button>
      </section>
    </div>
  </div>
</template>

<style scoped>
@import './settings-common.css';

.settings-tab-pane {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.global-hotkeys-group {
  margin-bottom: 0;
}

.global-hotkey-card {
  background: var(--bg-elev);
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02);
}

.global-hotkey-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.global-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--accent) 12%, var(--bg));
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--accent) 26%, transparent);
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.global-hotkey-config-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  background: color-mix(in srgb, var(--bg-soft, var(--bg)) 45%, var(--bg-elev));
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  flex-wrap: wrap;
}

.global-hotkey-config-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.config-label-text {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text);
}

.config-sub-hint {
  font-size: 10.5px;
  color: var(--text-muted);
}

.global-hotkey-config-control {
  flex-shrink: 0;
}

.global-hotkey-error-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 18px;
  background: color-mix(in srgb, var(--danger, #e5484d) 10%, var(--bg));
  border-top: 1px solid color-mix(in srgb, var(--danger, #e5484d) 30%, transparent);
  color: var(--danger, #e5484d);
  font-size: 12px;
}

.global-hotkey-error-banner .error-icon {
  margin-top: 2px;
  flex-shrink: 0;
}

.error-text-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.error-main-msg {
  font-weight: 600;
}

.error-guide-msg {
  font-size: 11px;
  opacity: 0.85;
}

/* Workbench Header & Conflict Summary */
.kb-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 2px;
  flex-wrap: wrap;
}
.kb-section-header .settings-group__title {
  margin-bottom: 4px;
}
.settings-section .setting-hint {
  margin: 0 0 6px;
}

.kb-conflict-summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--danger, #e5484d) 38%, transparent);
  background: color-mix(in srgb, var(--danger, #e5484d) 12%, var(--bg-elev));
  color: var(--danger, #e5484d);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, transform 0.14s ease;
}

.kb-conflict-summary:hover,
.kb-conflict-summary.is-active {
  background: color-mix(in srgb, var(--danger, #e5484d) 20%, var(--bg-elev));
  border-color: var(--danger, #e5484d);
}

/* Search + Modified-only Toolbar */
.kb-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 7px;
  flex-wrap: wrap;
}

.kb-search-box {
  flex: 1;
  min-width: 180px;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text) 4%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--border) 88%, transparent);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.kb-search-box:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--accent) 16%, transparent);
  background: var(--bg-elev);
}

.kb-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.kb-search-input {
  flex: 1;
  min-width: 0;
  border: none !important;
  outline: none !important;
  background: transparent !important;
  box-shadow: none !important;
  padding: 0 !important;
  font-size: 12.5px;
  color: var(--text);
}

.kb-search-clear {
  border: none;
  background: color-mix(in srgb, var(--text-muted) 20%, transparent);
  color: var(--text);
  width: 17px;
  height: 17px;
  border-radius: 50%;
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
}

.kb-toggle-pill {
  height: 32px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-elev);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;
}

.kb-toggle-pill:hover {
  color: var(--text);
  border-color: color-mix(in srgb, var(--accent) 50%, var(--border));
}

.kb-toggle-pill.is-active {
  background: color-mix(in srgb, var(--accent) 14%, var(--bg-elev));
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  color: var(--accent);
  font-weight: 600;
}

/* Category Chips */
.kb-category-chips {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.kb-cat-chip {
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  background: var(--bg-elev);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.14s ease;
}

.kb-cat-chip:hover {
  color: var(--text);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}

.kb-cat-chip.is-active {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
  font-weight: 600;
}

/* Conflict Row & Badge */
.kb-row--conflict {
  background: color-mix(in srgb, var(--danger, #e5484d) 7%, transparent);
  border-radius: 7px;
  padding-left: 8px;
  padding-right: 8px;
  margin-left: -8px;
  margin-right: -8px;
}

.kb-row__label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.kb-conflict-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--danger, #e5484d);
  background: color-mix(in srgb, var(--danger, #e5484d) 14%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--danger, #e5484d) 36%, transparent);
}

.kb-chip--conflict {
  border-color: color-mix(in srgb, var(--danger, #e5484d) 65%, var(--border));
  color: var(--danger, #e5484d);
}

.kb-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 26px 12px;
  text-align: center;
  color: var(--text-muted);
  font-size: 12.5px;
  border: 1px dashed color-mix(in srgb, var(--border) 85%, transparent);
  border-radius: 10px;
  margin-bottom: 12px;
}

.kb-empty-state p {
  margin: 0;
}
</style>
