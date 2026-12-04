<script setup lang="ts">
/**
 * F3 — Typed relationships panel (v4.6, design-system rebuild in v4.6.1,
 * Wave 5 aurora card hierarchy & narrow-viewport touch ergonomics upgrade).
 *
 * Two stacked sections in one right-sidebar pane, built on the `ui/`
 * design system (DsPanel / DsButton / DsInput / DsChip / DsListRow / DsTooltip):
 *   1. "Relationships" — editable FORWARD edges authored in the active doc's
 *      YAML front matter.
 *   2. "Referenced by" — read-only DERIVED inverse edges.
 */
import { computed, onMounted, ref, watch, nextTick } from 'vue';
import { useTabsStore } from '../stores/tabs';
import {
  useWorkspaceIndexStore,
  type IndexEntry,
  type ReferencedByRef,
} from '../stores/workspaceIndex';
import { useFiles } from '../composables/useFiles';
import { useRelationships } from '../composables/useRelationships';
import {
  humanizeKey,
  resolveInverseLabel,
  orderInverseLabels,
  parseWikilinkTarget,
} from '../lib/relationships';
import { useI18n } from '../i18n';
import { DsPanel, DsButton, DsInput, DsChip, DsListRow, DsTooltip } from '../ui';

const tabs = useTabsStore();
const idx = useWorkspaceIndexStore();
const files = useFiles();
const rel = useRelationships();
const { t } = useI18n();

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ close: []; 'toggle-collapse': [] }>();

const SUGGESTED_KEYS = ['belongs_to', 'related_to', 'has'];

const activePath = computed(() => tabs.activeTab?.filePath ?? null);
const activeStem = computed(() => {
  const tab = tabs.activeTab;
  if (!tab || !tab.fileName) return null;
  return tab.fileName.replace(/\.[^.]+$/, '');
});
const isMarkdown = computed(() => tabs.activeTab?.language === 'markdown');

const editability = rel.editability;
const canEdit = computed(() => editability.value.canEdit);

// --- Forward relationships (reactive off the index) -------------------------

const forward = computed<Record<string, string[]>>(() =>
  activePath.value ? rel.forwardFor(activePath.value) : {},
);
const forwardKeys = computed(() => Object.keys(forward.value));
const suggestedAbsent = computed(() =>
  SUGGESTED_KEYS.filter((k) => !forwardKeys.value.some((fk) => fk.toLowerCase() === k)),
);

function refTitle(ref: string): string {
  const target = parseWikilinkTarget(ref);
  const e = idx.byStem.get(target.toLowerCase());
  return e?.title || target;
}
function refTarget(ref: string): string {
  return parseWikilinkTarget(ref);
}

async function openRef(ref: string) {
  const target = parseWikilinkTarget(ref);
  const e = idx.byStem.get(target.toLowerCase());
  if (e) await files.openPath(e.path, { bypassNewWindow: true });
}

// --- Referenced-by (inverse, server-resolved) -------------------------------

const inverse = ref<ReferencedByRef[]>([]);
const loadingInverse = ref(false);

async function reloadInverse() {
  if (!activeStem.value) {
    inverse.value = [];
    return;
  }
  loadingInverse.value = true;
  try {
    inverse.value = await rel.referencedByFor(activeStem.value);
  } finally {
    loadingInverse.value = false;
  }
}

interface InverseGroup {
  label: string;
  items: ReferencedByRef[];
}
const inverseGroups = computed<InverseGroup[]>(() => {
  const byLabel = new Map<string, ReferencedByRef[]>();
  for (const r of inverse.value) {
    const label = resolveInverseLabel(r.via_key);
    const list = byLabel.get(label) ?? [];
    list.push(r);
    byLabel.set(label, list);
  }
  return orderInverseLabels([...byLabel.keys()]).map((label) => ({
    label,
    items: byLabel.get(label) ?? [],
  }));
});

async function openInverse(r: ReferencedByRef) {
  await files.openPath(r.from_path, { bypassNewWindow: true });
}

watch(activeStem, reloadInverse);
watch(() => idx.entries, reloadInverse);
onMounted(reloadInverse);

const forwardEmpty = computed(
  () => forwardKeys.value.length === 0 && suggestedAbsent.value.length === 0,
);

// --- Inline "add target" search per relationship key ------------------------

const addOpenKey = ref<string | null>(null);
const addQuery = ref('');
const addHighlight = ref(0);
const addInputEl = ref<InstanceType<typeof DsInput> | null>(null);

function openAdd(key: string) {
  if (!canEdit.value) return;
  addOpenKey.value = key;
  addQuery.value = '';
  addHighlight.value = 0;
  nextTick(() => focusAddInput());
}
function closeAdd() {
  addOpenKey.value = null;
  addQuery.value = '';
}
function focusAddInput() {
  const root = (addInputEl.value as unknown as { $el?: HTMLElement } | null)?.$el;
  root?.querySelector?.('input')?.focus();
}

const addCandidates = computed<IndexEntry[]>(() => {
  if (!addOpenKey.value) return [];
  const q = addQuery.value.trim().toLowerCase();
  const existing = new Set(
    (forward.value[addOpenKey.value] ?? []).map((r) => parseWikilinkTarget(r).toLowerCase()),
  );
  return idx.entries
    .filter((e) => e.path !== activePath.value)
    .filter((e) => !existing.has(e.stem.toLowerCase()))
    .filter((e) => {
      if (!q) return true;
      return (
        e.stem.toLowerCase().includes(q) ||
        (e.title ?? '').toLowerCase().includes(q)
      );
    })
    .slice(0, 8);
});

function onAddKeydown(ev: KeyboardEvent) {
  const n = addCandidates.value.length;
  if (ev.key === 'ArrowDown') {
    ev.preventDefault();
    addHighlight.value = n === 0 ? 0 : (addHighlight.value + 1) % n;
  } else if (ev.key === 'ArrowUp') {
    ev.preventDefault();
    addHighlight.value = n === 0 ? 0 : (addHighlight.value - 1 + n) % n;
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    const pick = addCandidates.value[addHighlight.value];
    if (pick) void commitAdd(pick.stem);
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    closeAdd();
  }
}

async function commitAdd(stem: string) {
  const key = addOpenKey.value;
  if (!key) return;
  closeAdd();
  await rel.addRef(key, stem);
}

async function onRemove(key: string, ref: string) {
  if (!canEdit.value) return;
  await rel.removeRef(key, ref);
}

// --- "Add relationship" key+target form -------------------------------------

const addRelOpen = ref(false);
const newKey = ref('');
const newTargetQuery = ref('');
const newTargetHighlight = ref(0);

function openAddRel() {
  if (!canEdit.value) return;
  addRelOpen.value = true;
  newKey.value = '';
  newTargetQuery.value = '';
  newTargetHighlight.value = 0;
}
function closeAddRel() {
  addRelOpen.value = false;
}

const newTargetCandidates = computed<IndexEntry[]>(() => {
  const q = newTargetQuery.value.trim().toLowerCase();
  return idx.entries
    .filter((e) => e.path !== activePath.value)
    .filter((e) => {
      if (!q) return true;
      return e.stem.toLowerCase().includes(q) || (e.title ?? '').toLowerCase().includes(q);
    })
    .slice(0, 8);
});

function onNewTargetKeydown(ev: KeyboardEvent) {
  const n = newTargetCandidates.value.length;
  if (ev.key === 'ArrowDown') {
    ev.preventDefault();
    newTargetHighlight.value = n === 0 ? 0 : (newTargetHighlight.value + 1) % n;
  } else if (ev.key === 'ArrowUp') {
    ev.preventDefault();
    newTargetHighlight.value = n === 0 ? 0 : (newTargetHighlight.value - 1 + n) % n;
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    const pick = newTargetCandidates.value[newTargetHighlight.value];
    if (pick) void commitAddRel(pick.stem);
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    closeAddRel();
  }
}

async function commitAddRel(stem: string) {
  const key = newKey.value.trim();
  if (!key) return;
  closeAddRel();
  await rel.addRelationshipKey(key, stem);
}
</script>

<template>
  <DsPanel
    class="rel"
    grip
    :collapsed="collapsed"
    @close="emit('close')"
    @toggle-collapse="emit('toggle-collapse')"
  >
    <template #title>{{ t('relationships.heading') }}</template>

    <div v-if="!idx.ready" class="rel__empty rel__empty--card">
      <div class="rel__empty-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
      </div>
      <p class="rel__empty-title">{{ t('relationships.openFolder') }}</p>
      <p class="rel__empty-hint">{{ t('ragPro.addRelationHint') }}</p>
    </div>
    <div v-else-if="!activePath || !isMarkdown" class="rel__empty rel__empty--card">
      <div class="rel__empty-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      </div>
      <p class="rel__empty-title">{{ t('relationships.noActive') }}</p>
      <p class="rel__empty-hint">{{ t('ragPro.addRelationHint') }}</p>
    </div>

    <div v-else class="rel__body">
      <!-- Dirty guard: visible "save first" banner; edits disabled while dirty -->
      <div v-if="!canEdit" class="rel__guard" role="status">
        {{ t('relationships.saveFirst') }}
      </div>

      <!-- SECTION 1 — Forward (editable) -->
      <section class="rel__region">
        <div class="rel__region-label">
          <span>{{ t('relationships.forward') }}</span>
          <DsChip v-if="forwardKeys.length" size="sm">{{ forwardKeys.length }}</DsChip>
        </div>

        <div v-if="forwardEmpty" class="rel__region-empty">
          <p class="rel__region-empty-title">{{ t('relationships.noForward') }}</p>
          <p class="rel__region-empty-hint">{{ t('ragPro.addRelationHint') }}</p>
        </div>

        <div v-for="key in forwardKeys" :key="key" class="rel__group">
          <div class="rel__group-label" :title="humanizeKey(key)">{{ humanizeKey(key) }}</div>
          <div class="rel__chips">
            <DsChip
              v-for="ref in forward[key]"
              :key="ref"
              size="sm"
              :removable="canEdit"
              :title="refTarget(ref)"
              class="rel__chip"
              @remove="onRemove(key, ref)"
            >
              <button class="rel__chip-link" type="button" :title="refTitle(ref)" @click="openRef(ref)">
                {{ refTitle(ref) }}
              </button>
            </DsChip>
          </div>
          <!-- inline add-target -->
          <div v-if="addOpenKey === key" class="rel__add">
            <DsInput
              ref="addInputEl"
              v-model="addQuery"
              size="sm"
              :placeholder="t('relationships.searchNote')"
              @keydown="onAddKeydown"
              @blur="closeAdd"
            />
            <ul v-if="addCandidates.length" class="rel__add-list" role="listbox">
              <DsListRow
                v-for="(c, i) in addCandidates"
                :key="c.path"
                as="div"
                :active="i === addHighlight"
                :title="c.title || c.stem"
                class="rel__add-option"
                @mousedown.prevent="commitAdd(c.stem)"
                @mouseenter="addHighlight = i"
              >
                <span class="rel__row-text">{{ c.title || c.stem }}</span>
              </DsListRow>
            </ul>
          </div>
          <DsButton
            v-else
            variant="ghost"
            size="sm"
            :disabled="!canEdit"
            class="rel__add-btn"
            @click="openAdd(key)"
          >
            + {{ t('relationships.addTarget') }}
          </DsButton>
        </div>

        <!-- Suggested placeholder slots -->
        <div
          v-for="key in suggestedAbsent"
          :key="`sug-${key}`"
          class="rel__group rel__group--ghost"
        >
          <div class="rel__group-label rel__group-label--ghost" :title="humanizeKey(key)">{{ humanizeKey(key) }}</div>
          <DsButton
            variant="ghost"
            size="sm"
            :disabled="!canEdit"
            class="rel__add-btn rel__add-btn--ghost"
            @click="openAdd(key)"
          >
            + {{ t('relationships.addTarget') }}
          </DsButton>
        </div>

        <!-- Add new relationship key -->
        <div class="rel__addrel">
          <DsButton
            v-if="!addRelOpen"
            variant="subtle"
            size="sm"
            block
            :disabled="!canEdit"
            class="rel__addrel-btn"
            @click="openAddRel"
          >
            + {{ t('relationships.addRelationship') }}
          </DsButton>
          <div v-else class="rel__addrel-form">
            <DsInput
              v-model="newKey"
              size="sm"
              :placeholder="t('relationships.keyPlaceholder')"
            />
            <DsInput
              v-model="newTargetQuery"
              size="sm"
              :placeholder="t('relationships.searchNote')"
              @keydown="onNewTargetKeydown"
            />
            <ul v-if="newTargetCandidates.length" class="rel__add-list" role="listbox">
              <DsListRow
                v-for="(c, i) in newTargetCandidates"
                :key="c.path"
                as="div"
                :active="i === newTargetHighlight"
                :title="c.title || c.stem"
                class="rel__add-option"
                @mousedown.prevent="commitAddRel(c.stem)"
                @mouseenter="newTargetHighlight = i"
              >
                <span class="rel__row-text">{{ c.title || c.stem }}</span>
              </DsListRow>
            </ul>
            <DsButton variant="ghost" size="sm" @click="closeAddRel">
              {{ t('relationships.cancel') }}
            </DsButton>
          </div>
        </div>
      </section>

      <!-- SECTION 2 — Referenced by (read-only, derived) -->
      <section class="rel__region">
        <div class="rel__region-label">
          <span>{{ t('relationships.referencedBy') }}</span>
          <DsChip v-if="inverse.length" size="sm">{{ inverse.length }}</DsChip>
        </div>
        <div v-if="loadingInverse" class="rel__region-empty">
          {{ t('relationships.loading') }}
        </div>
        <div v-else-if="inverseGroups.length === 0" class="rel__region-empty">
          {{ t('relationships.noReferencedBy') }}
        </div>
        <div v-for="g in inverseGroups" :key="g.label" class="rel__group">
          <div class="rel__group-label" :title="g.label">{{ g.label }}</div>
          <div class="rel__inv-list" role="list">
            <DsTooltip
              v-for="(r, i) in g.items"
              :key="`${r.from_path}-${i}`"
              :label="t('relationships.inverseOf', { key: humanizeKey(r.via_key) })"
              placement="bottom"
            >
              <DsListRow
                class="rel__inv-row"
                :title="r.from_path"
                @click="openInverse(r)"
              >
                <span class="rel__row-text" :title="r.from_path || r.from_name">{{ r.from_name }}</span>
              </DsListRow>
            </DsTooltip>
          </div>
        </div>
      </section>
    </div>
  </DsPanel>
</template>

<style scoped>
.rel__body {
  padding: var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

/* Empty / loading state ----------------------------------------------------*/
.rel__empty {
  padding: var(--sp-6) var(--sp-4);
  text-align: center;
  color: var(--text-faint);
}

.rel__empty--card {
  margin: var(--sp-3);
  padding: var(--sp-5) var(--sp-4);
  border-radius: 14px;
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--bg-elev) 90%, transparent),
    color-mix(in srgb, var(--accent, #ff9f40) 6%, var(--bg-elev))
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 20%, var(--border));
}

.rel__empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  opacity: 0.7;
  margin-bottom: var(--sp-2);
}

.rel__empty-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.5;
}

.rel__empty-hint {
  margin: var(--sp-2) 0 0;
  font-size: 11px;
  color: var(--text-faint);
  line-height: 1.5;
}

/* Dirty guard banner -------------------------------------------------------*/
.rel__guard {
  padding: 8px 11px;
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--bg-elev)),
    color-mix(in srgb, #7c3aed 8%, var(--bg-elev))
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 32%, var(--border));
  border-radius: 11px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text);
}

/* Aurora card regions ------------------------------------------------------*/
.rel__region {
  padding: var(--sp-2);
  border-radius: 13px;
  background: linear-gradient(
    155deg,
    color-mix(in srgb, var(--bg-elev) 90%, transparent),
    color-mix(in srgb, var(--accent, #ff9f40) 4%, var(--bg-elev))
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 15%, var(--border));
  box-shadow: 0 4px 16px -12px rgba(0, 0, 0, 0.2);
}

.rel__region-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  padding: 2px var(--sp-2) var(--sp-2);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-faint);
}

.rel__region-empty {
  padding: var(--sp-2);
  font-size: 12px;
  color: var(--text-faint);
  line-height: 1.5;
}

.rel__region-empty-title {
  margin: 0;
  color: var(--text-muted);
}

.rel__region-empty-hint {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--text-faint);
}

/* Groups -------------------------------------------------------------------*/
.rel__group {
  padding: 8px 9px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg) 52%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 74%, transparent);
  transition: border-color 0.16s ease, background 0.16s ease;
}

.rel__group:hover {
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 28%, var(--border));
}

.rel__group + .rel__group {
  margin-top: 6px;
}

.rel__group--ghost {
  opacity: 0.78;
  border-style: dashed;
  background: transparent;
}

.rel__group-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text);
  margin-bottom: var(--sp-1);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rel__group-label--ghost {
  color: var(--text-faint);
  font-weight: 500;
}

/* Forward chips ------------------------------------------------------------*/
.rel__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: var(--sp-1);
}

.rel__chip {
  max-width: 100%;
  min-width: 0;
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 24%, var(--border));
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg-elev)),
    color-mix(in srgb, #7c3aed 6%, var(--bg-elev))
  );
}

.rel__chip-link {
  display: inline-block;
  min-width: 0;
  background: transparent;
  border: none;
  padding: 0;
  font: inherit;
  color: var(--accent);
  cursor: pointer;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rel__chip-link:hover {
  text-decoration: underline;
}

.rel__chip-link:focus-visible {
  outline: none;
  box-shadow: var(--ring);
  border-radius: var(--r-sm);
}

/* Add-target / add-relationship --------------------------------------------*/
.rel__add {
  position: relative;
}

.rel__add-list {
  list-style: none;
  margin: var(--sp-1) 0 0;
  padding: var(--sp-1);
  background: var(--bg-elev);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, var(--border));
  border-radius: 10px;
  box-shadow: var(--sh-1);
}

.rel__add-btn {
  margin-left: calc(-1 * var(--sp-1));
}

.rel__add-btn--ghost {
  color: var(--text-faint);
}

.rel__addrel {
  padding-top: var(--sp-2);
}

.rel__addrel-form {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: 8px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg) 60%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 22%, var(--border));
}

/* Referenced-by list -------------------------------------------------------*/
.rel__inv-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rel__inv-row,
.rel__add-option {
  font-size: 12px;
  min-height: 26px;
  padding-block: 2px;
}

.rel__row-text {
  display: block;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

<style>
:root.narrow-viewport .rel .rel__body {
  padding: 10px;
  gap: 10px;
}

:root.narrow-viewport .rel .rel__group {
  padding: 10px 11px;
}

:root.narrow-viewport .rel .rel__chip {
  min-height: 32px;
  padding-inline: 10px;
}

:root.narrow-viewport .rel .rel__chip-link {
  font-size: 13px;
  max-width: 210px;
}

:root.narrow-viewport .rel .rel__add-btn,
:root.narrow-viewport .rel .rel__addrel-btn {
  min-height: 38px;
  font-size: 13px;
}

:root.narrow-viewport .rel .rel__inv-row,
:root.narrow-viewport .rel .rel__add-option {
  min-height: 40px;
  font-size: 13px;
}

:root.narrow-viewport .rel input {
  font-size: 14px;
  min-height: 38px;
}
</style>
