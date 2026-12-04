<script setup lang="ts">
/** v4.6 F1 + Wave 5 — Properties inspector pane (right sidebar, id `inspector`, ⌘⇧I).
 *
 * A Markdown-first frontmatter editor: the YAML `---` block of the active note
 * IS the data model.
 * - Indexed mode: reads parsed frontmatter from the workspace index (via
 *   `useProperties`) and writes back via the save pipeline.
 * - Single-note direct mode: automatically activates whenever the workspace
 *   index is not ready or the active Markdown tab is an unsaved draft /
 *   standalone file (`!isIndexedMode && isMarkdownTab`). Uses `js-yaml` to
 *   parse/update the top `--- ... ---` YAML block directly via
 *   `tabs.setContent(tab.id, next)` while keeping the body byte-identical.
 */
import { ref, computed, onBeforeUnmount } from 'vue';
import yaml from 'js-yaml';
import { useProperties, type PropertyEntry } from '../composables/useProperties';
import { usePropertiesStore } from '../stores/properties';
import { useWorkspaceStore } from '../stores/workspace';
import { useWorkspaceIndexStore } from '../stores/workspaceIndex';
import { useTabsStore } from '../stores/tabs';
import { useToastsStore } from '../stores/toasts';
import { waitForNoteEditors } from '../lib/editor-flush';
import { useI18n } from '../i18n';
import {
  inferDisplayMode,
  coerceForMode,
  type DisplayMode,
} from '../lib/property-types';
import PropertyRow from './properties/PropertyRow.vue';
import AddPropertyForm from './properties/AddPropertyForm.vue';

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ close: []; 'toggle-collapse': [] }>();

const props = useProperties();
const store = usePropertiesStore();
const workspace = useWorkspaceStore();
const idx = useWorkspaceIndexStore();
const tabs = useTabsStore();
const toasts = useToastsStore();
const { t } = useI18n();

/** Expanded quick-add suggested slots offered when not yet declared. */
const SUGGESTED: { key: string; mode: DisplayMode }[] = [
  { key: 'status', mode: 'status' },
  { key: 'date', mode: 'date' },
  { key: 'tags', mode: 'tags' },
  { key: 'author', mode: 'text' },
  { key: 'category', mode: 'text' },
  { key: 'url', mode: 'url' },
];

const FRONTMATTER_RE = /^(\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/;
const EMPTY_FRONTMATTER_RE = /^(\uFEFF)?---[ \t]*\r?\n---[ \t]*(\r?\n|$)/;

function normalizeYamlValue(value: unknown): unknown {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (Array.isArray(value)) {
    return value.map(normalizeYamlValue);
  }
  return value;
}

function parseFrontmatterEntries(text: string): PropertyEntry[] {
  const match = FRONTMATTER_RE.exec(text);
  if (!match) return [];
  try {
    const parsed = yaml.load(match[2], { schema: yaml.JSON_SCHEMA });
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [];
    }
    return Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
      key,
      value: normalizeYamlValue(value),
    }));
  } catch {
    return [];
  }
}

function applyDirectFrontmatterEdit(text: string, key: string, value: unknown): string {
  const match = FRONTMATTER_RE.exec(text);
  const emptyMatch = !match ? EMPTY_FRONTMATTER_RE.exec(text) : null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const bom = match?.[1] ?? emptyMatch?.[1] ?? (text.startsWith('\uFEFF') ? '\uFEFF' : '');

  let parsed: unknown = null;
  if (match) {
    parsed = yaml.load(match[2], { schema: yaml.JSON_SCHEMA });
    if (
      parsed !== undefined &&
      parsed !== null &&
      (typeof parsed !== 'object' || Array.isArray(parsed) || parsed instanceof Date)
    ) {
      throw new Error('Frontmatter must be a YAML mapping');
    }
  }

  const data: Record<string, unknown> = Object.assign(Object.create(null), parsed ?? {});
  if (value === undefined) {
    delete data[key];
  } else {
    data[key] = value;
  }

  if (!match && !emptyMatch && value === undefined) return text;

  const matched = match ?? emptyMatch;
  const body = matched ? text.slice(matched[0].length) : text.slice(bom.length);
  const keys = Object.keys(data);

  if (keys.length === 0) {
    return `${bom}${body}`;
  }

  const block = yaml
    .dump(data, { lineWidth: -1, noRefs: true })
    .replace(/\r?\n$/, '')
    .replace(/\r?\n/g, eol);

  if (matched) {
    const trailing = match ? match[3] : (emptyMatch?.[2] ?? '');
    return `${bom}---${eol}${block}${eol}---${trailing}${body}`;
  }

  const leadGap = body && !body.startsWith('\n') && !body.startsWith('\r\n') ? eol : '';
  return `${bom}---${eol}${block}${eol}---${eol}${leadGap}${body}`;
}

const activeTab = computed(() => tabs.activeTab ?? null);
const isMarkdownTab = computed(() => activeTab.value?.language === 'markdown');
const isIndexedMode = computed(
  () => !!workspace.currentFolder && idx.ready && props.ready.value,
);
const isSingleNoteMode = computed(() => !isIndexedMode.value && isMarkdownTab.value);
const canEdit = computed(() => isIndexedMode.value || isSingleNoteMode.value);

const activeEntries = computed<PropertyEntry[]>(() => {
  if (isIndexedMode.value) return props.entries.value;
  if (isSingleNoteMode.value && activeTab.value) {
    return parseFrontmatterEntries(activeTab.value.content);
  }
  return [];
});

/** Effective display mode = user override ?? inferred. */
function modeFor(key: string, value: unknown): DisplayMode {
  return store.overrideFor(key) ?? inferDisplayMode(key, value);
}

interface Row {
  key: string;
  value: unknown;
  mode: DisplayMode;
  pinned: boolean;
}

const rows = computed<Row[]>(() => {
  const list = activeEntries.value.map((e) => ({
    key: e.key,
    value: e.value,
    mode: modeFor(e.key, e.value),
    pinned: store.isPinned(e.key),
  }));
  // Pinned first (in pin order), then the rest in file order.
  const pinnedOrder = new Map(store.pinned.map((k, i) => [k, i]));
  return list.sort((a, b) => {
    const ap = pinnedOrder.has(a.key);
    const bp = pinnedOrder.has(b.key);
    if (ap && bp) return pinnedOrder.get(a.key)! - pinnedOrder.get(b.key)!;
    if (ap) return -1;
    if (bp) return 1;
    return 0;
  });
});

/** Suggested slots whose key the note doesn't already declare. */
const suggested = computed(() => {
  const existing = new Set(activeEntries.value.map((e) => e.key));
  return SUGGESTED.filter((s) => !existing.has(s.key));
});

const adding = ref(false);
const copiedYaml = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

onBeforeUnmount(() => {
  if (copiedTimer) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
});

async function editDirect(key: string, value: unknown): Promise<boolean> {
  const requested = tabs.activeTab;
  if (!requested) return false;
  await waitForNoteEditors(requested.id);
  const tab = tabs.tabs.find((item) => item.id === requested.id);
  if (!tab || tab.language !== 'markdown') return false;
  if (!key.trim()) {
    toasts.warning(t('properties.emptyKey'));
    return false;
  }
  try {
    const next = applyDirectFrontmatterEdit(tab.content, key, value);
    if (next !== tab.content) {
      tabs.setContent(tab.id, next);
    }
    return true;
  } catch (e) {
    toasts.warning(t('properties.writeFailed', { error: String(e) }));
    return false;
  }
}

async function onUpdate(key: string, value: unknown) {
  if (isIndexedMode.value) {
    await props.update(key, value);
  } else if (isSingleNoteMode.value) {
    await editDirect(key, value);
  }
}

async function onRemove(key: string) {
  if (isIndexedMode.value) {
    await props.remove(key);
  } else if (isSingleNoteMode.value) {
    await editDirect(key, undefined);
  }
  // Drop any out-of-band config for a key that no longer exists.
  if (store.overrideFor(key)) await store.setDisplayMode(key, null);
  if (store.isPinned(key)) await store.togglePinned(key);
}

async function onRecast(key: string, value: unknown, mode: DisplayMode) {
  await store.setDisplayMode(key, mode);
  // Coerce the persisted value so it matches the new mode's JS shape, unless
  // the value is empty (nothing to coerce / write).
  if (value != null && value !== '') {
    const coerced = coerceForMode(mode, value);
    await onUpdate(key, coerced);
  }
}

async function onTogglePin(key: string) {
  await store.togglePinned(key);
}

async function addSuggested(s: { key: string; mode: DisplayMode }) {
  const empty: unknown =
    s.mode === 'tags' || s.mode === 'relation' ? [] : s.mode === 'boolean' ? false : '';
  // Persist the suggested mode as an override so the new (empty) value renders
  // with the right editor even before inference has a value to chew on.
  await store.setDisplayMode(s.key, s.mode);
  await onUpdate(s.key, empty);
}

async function onAddConfirm(payload: { key: string; mode: DisplayMode; value: unknown }) {
  adding.value = false;
  // If the chosen mode isn't what inference would pick, record an override.
  const inferred = inferDisplayMode(payload.key, payload.value);
  if (payload.mode !== inferred) {
    await store.setDisplayMode(payload.key, payload.mode);
  }
  await onUpdate(payload.key, payload.value);
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function copyYaml() {
  if (!canEdit.value || activeEntries.value.length === 0) return;
  const obj: Record<string, unknown> = Object.create(null);
  for (const entry of activeEntries.value) {
    obj[entry.key] = entry.value;
  }
  const dumped = yaml.dump(obj, { lineWidth: -1, noRefs: true }).replace(/\r?\n$/, '');
  const snippet = `---\n${dumped}\n---`;
  await copyText(snippet);
  toasts.success(t('propsPro.yamlCopied'));
  copiedYaml.value = true;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedYaml.value = false;
    copiedTimer = null;
  }, 1600);
}

const activeName = computed(() => tabs.activeTab?.fileName ?? null);
</script>

<template>
  <div class="inspector">
    <header class="inspector__head">
      <div
        class="rs-pane-title-group inspector__title-group"
        :title="collapsed ? t('knowledge.expandPane') : t('knowledge.collapsePane')"
      >
        <span class="rs-pane-chevron" :class="{ 'is-collapsed': collapsed }">
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <polyline points="4 6 8 10 12 6" />
          </svg>
        </span>
        <span class="inspector__title">{{ t('inspector.heading') }}</span>
        <span v-if="canEdit && rows.length" class="inspector__count">{{ rows.length }}</span>
        <span
          v-if="isSingleNoteMode"
          class="inspector__mode-badge"
          :title="t('propsPro.singleNoteMode')"
        >{{ t('propsPro.singleNoteMode') }}</span>
      </div>

      <div class="inspector__head-right">
        <button
          v-if="!collapsed && canEdit"
          type="button"
          class="inspector__copy-btn"
          :class="{ 'is-copied': copiedYaml }"
          :disabled="rows.length === 0"
          :title="t('propsPro.copyYaml')"
          :aria-label="t('propsPro.copyYaml')"
          @pointerdown.stop
          @click.stop="copyYaml"
        >
          <svg
            v-if="!copiedYaml"
            width="11"
            height="11"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
            <path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2H3.5A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" />
          </svg>
          <svg
            v-else
            width="11"
            height="11"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polyline points="3.5 8.5 6.8 11.8 12.8 4.8" />
          </svg>
          <span class="inspector__copy-label">{{ t('propsPro.copyYaml') }}</span>
        </button>

        <button
          class="rs-pane-close"
          type="button"
          :title="t('rightSidebar.hidePane')"
          @click.stop="emit('close')"
        >
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <line x1="3" y1="3" x2="13" y2="13" />
            <line x1="13" y1="3" x2="3" y2="13" />
          </svg>
        </button>
      </div>
    </header>

    <div v-show="!collapsed" class="inspector__main">
      <div v-if="!activeTab && !workspace.currentFolder" class="inspector__empty">
        {{ t('inspector.openFolder') }}
      </div>
      <div v-else-if="!activeTab" class="inspector__empty">
        {{ t('inspector.noActive') }}
      </div>
      <div v-else-if="!canEdit" class="inspector__empty">
        {{ t('inspector.notMarkdown') }}
      </div>

      <div v-else class="inspector__body">
        <div v-if="activeName" class="inspector__file-bar">
          <span class="inspector__file" :title="activeName">{{ activeName }}</span>
        </div>

        <div class="inspector__rows">
          <PropertyRow
            v-for="row in rows"
            :key="row.key"
            :prop-key="row.key"
            :value="row.value"
            :mode="row.mode"
            :pinned="row.pinned"
            @update="onUpdate(row.key, $event)"
            @remove="onRemove(row.key)"
            @recast="onRecast(row.key, row.value, $event)"
            @toggle-pin="onTogglePin(row.key)"
          />
          <div v-if="!rows.length" class="inspector__empty-card">
            <p class="inspector__none">{{ t('inspector.noProps') }}</p>
            <p class="inspector__hint">{{ t('propsPro.addFrontmatterHint') }}</p>
          </div>
        </div>

        <div v-if="suggested.length" class="inspector__suggested">
          <span class="inspector__suggested-label">{{ t('propsPro.quickAdd') }}</span>
          <div class="inspector__suggested-chips">
            <button
              v-for="s in suggested"
              :key="s.key"
              type="button"
              class="inspector__suggested-chip"
              :title="s.key"
              @click="addSuggested(s)"
            >+ {{ s.key }}</button>
          </div>
        </div>

        <AddPropertyForm
          v-if="adding"
          @confirm="onAddConfirm"
          @cancel="adding = false"
        />
        <button v-else type="button" class="inspector__add" @click="adding = true">
          + {{ t('inspector.addProperty') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.inspector {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  border-left: 1px solid var(--border);
  overflow: hidden;
}
.inspector__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-soft) 56%, var(--bg-elev));
  min-width: 0;
}
.inspector__title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
  overflow: hidden;
}
.inspector__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  flex-shrink: 0;
}
.inspector__count {
  background: color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, transparent);
  border-radius: 999px;
  padding: 0 7px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.inspector__mode-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  line-height: 16px;
  color: var(--accent, #ff9f40);
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 14%, transparent),
    color-mix(in srgb, #a855f7 12%, transparent)
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 26%, transparent);
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 1;
}
.inspector__head-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.inspector__copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, var(--border));
  background: color-mix(in srgb, var(--bg-elev) 82%, transparent);
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.inspector__copy-btn:hover:not(:disabled) {
  border-color: var(--accent, #ff9f40);
  color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg-elev));
}
.inspector__copy-btn.is-copied {
  border-color: color-mix(in srgb, #10b981 55%, var(--border));
  color: #10b981;
  background: color-mix(in srgb, #10b981 12%, transparent);
}
.inspector__copy-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.inspector__copy-label {
  line-height: 1;
}
.inspector__main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.inspector__empty {
  padding: 14px 16px;
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}
.inspector__body {
  flex: 1;
  overflow-y: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inspector__file-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.inspector__file {
  display: block;
  max-width: 100%;
  min-width: 0;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--bg-soft);
  border: 1px solid var(--border);
  font-size: 11px;
  font-weight: 500;
  line-height: 20px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inspector__rows {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.inspector__empty-card {
  padding: 10px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg-soft) 68%, var(--bg-elev));
  border: 1px dashed color-mix(in srgb, var(--accent, #ff9f40) 24%, var(--border));
}
.inspector__none {
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}
.inspector__hint {
  margin: 4px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-faint, var(--text-muted));
}
.inspector__suggested {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding-top: var(--sp-2);
  border-top: 1px solid var(--border);
}
.inspector__suggested-label {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.inspector__suggested-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.inspector__suggested-chip {
  background: transparent;
  border: 1px dashed var(--border);
  border-radius: 999px;
  color: var(--text-muted);
  font-size: 11.5px;
  padding: 2px 9px;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.15s ease;
}
.inspector__suggested-chip:hover {
  border-style: solid;
  border-color: var(--accent, #ff9f40);
  color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
}
.inspector__copy-btn:focus-visible,
.inspector__suggested-chip:focus-visible,
.inspector__add:focus-visible,
.rs-pane-close:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.inspector__add {
  align-self: flex-start;
  background: transparent;
  border: 1px dashed color-mix(in srgb, var(--accent, #ff9f40) 42%, var(--border));
  border-radius: 999px;
  color: var(--accent, #ff9f40);
  font-size: 11.5px;
  font-weight: 600;
  padding: 5px 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.inspector__add:hover {
  border-style: solid;
  border-color: var(--accent, #ff9f40);
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .inspector__copy-btn,
  .inspector__suggested-chip,
  .inspector__add {
    transition-duration: 0.01ms !important;
  }
}
</style>

<style>
/* Shared (non-scoped) click-to-edit trigger used by the value cells. Defined
 * once here so each cell component stays free of duplicated trigger CSS. */
.prop-value-trigger {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 26px;
  line-height: 22px;
  text-align: left;
  background: transparent;
  border: none;
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  padding: 2px var(--sp-1);
  border-radius: var(--r-sm);
  cursor: text;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prop-value-trigger:hover {
  background: var(--bg-hover);
}
.prop-value-trigger:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.prop-value-trigger--empty {
  color: var(--text-muted);
}

/* Narrow-viewport / touch adaptations (kept outside scoped CSS). */
:root.narrow-viewport .inspector .inspector__head {
  height: 42px;
  padding: 0 10px 0 12px;
}
:root.narrow-viewport .inspector .inspector__copy-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 11.5px;
}
:root.narrow-viewport .inspector .inspector__suggested-chip {
  min-height: 32px;
  padding: 4px 12px;
  font-size: 12.5px;
}
:root.narrow-viewport .inspector .inspector__add {
  min-height: 36px;
  padding: 6px 14px;
  font-size: 12.5px;
}
:root.narrow-viewport .inspector .prop-value-trigger {
  min-height: 32px;
  font-size: 14px;
  padding: 4px 6px;
}
</style>
