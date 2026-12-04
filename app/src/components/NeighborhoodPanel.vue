<script setup lang="ts">
/**
 * v4.6.1 F4 — "Neighborhood" relationship explorer pane (production),
 * upgraded in Wave 5 with lightweight real-time neighbor filtering,
 * aurora breadcrumb capsules, enhanced empty-state guidance, and
 * narrow-viewport touch ergonomics.
 */
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useTabsStore } from '../stores/tabs';
import {
  useWorkspaceIndexStore,
  type BacklinkRef,
  type ReferencedByRef,
} from '../stores/workspaceIndex';
import { useFiles } from '../composables/useFiles';
import { useI18n } from '../i18n';
import { DsPanel, DsListRow, DsChip, DsButton, DsTooltip } from '../ui';
import {
  outgoingFor,
  groupReferencedBy,
  createHistory,
  pushHistory,
  popHistory,
  historyTop,
  canGoBack,
  type NeighborGroup,
  type NeighborRef,
  type NeighborhoodHistory,
} from '../composables/useNeighborhood';
import NeighborhoodGroupSection from './NeighborhoodGroupSection.vue';

const tabs = useTabsStore();
const idx = useWorkspaceIndexStore();
const files = useFiles();
const { t } = useI18n();

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ close: []; 'toggle-collapse': [] }>();

/** Active tab's file path — the default focal note when no pivot is active. */
const activeTabPath = computed<string | null>(() => tabs.activeTab?.filePath ?? null);

// Pivot history is panel-local. Top of stack = current focal note path.
const history = ref<NeighborhoodHistory>(createHistory(activeTabPath.value));

/** The note the panel is currently focused on (active tab, or a pivot). */
const focalPath = computed<string | null>(() => historyTop(history.value));

/** Lightweight filter query across linked titles and relationship names. */
const filterQuery = ref('');

watch(focalPath, () => {
  filterQuery.value = '';
});

/** Resolved focal IndexEntry, or null. */
const focalEntry = computed(() => {
  if (!focalPath.value) return null;
  return idx.byPath.get(focalPath.value) ?? null;
});

/** Title for an arbitrary path — index title/stem, else basename. */
function titleForPath(fp: string | null): string {
  if (!fp) return '';
  const e = idx.byPath.get(fp);
  if (e) return (e.title && e.title.trim()) || e.stem;
  const base = fp.split('/').pop() ?? fp;
  return base.replace(/\.[^.]+$/, '');
}

const focalTitle = computed(() => titleForPath(focalPath.value));

/** Breadcrumb trail (root -> ... -> focal); each step is a clickable jump-back. */
const crumbs = computed(() =>
  history.value.stack.map((p, i) => ({
    path: p,
    title: titleForPath(p),
    depth: i,
    isCurrent: i === history.value.stack.length - 1,
  })),
);

// When the active tab changes (and we're not mid-pivot), reset the focal note
// to the new active tab so the panel tracks the editor like Backlinks does.
watch(activeTabPath, (p) => {
  history.value = createHistory(p);
});

// --- Outgoing groups (memoized, pure over focal + entries identity) --------
const outgoing = computed<NeighborGroup[]>(() => {
  const focal = focalEntry.value;
  if (!focal) return [];
  return outgoingFor(focal, idx.byStem, idx.entries);
});

// --- Inverse groups (server-resolved reverse scan) -------------------------
const inverseRaw = ref<ReferencedByRef[]>([]);
const loadingInverse = ref(false);

/** Stem used to look up inverse refs / body backlinks for the focal note. */
const focalStem = computed<string | null>(() => {
  const e = focalEntry.value;
  if (e) return e.stem;
  const fp = focalPath.value;
  if (!fp) return null;
  const base = fp.split('/').pop() ?? fp;
  return base.replace(/\.[^.]+$/, '');
});

async function reloadInverse() {
  if (!focalStem.value) {
    inverseRaw.value = [];
    return;
  }
  loadingInverse.value = true;
  const stem = focalStem.value;
  try {
    const refs = await idx.referencedBy(stem);
    if (focalStem.value === stem) inverseRaw.value = refs;
  } finally {
    if (focalStem.value === stem) loadingInverse.value = false;
  }
}

const inverse = computed<NeighborGroup[]>(() =>
  groupReferencedBy(inverseRaw.value, idx.byPath),
);

// --- Backlinks (body links) via the existing Rust command ------------------
const backlinks = ref<BacklinkRef[]>([]);
const loadingBacklinks = ref(false);

async function reloadBacklinks() {
  if (!focalStem.value) {
    backlinks.value = [];
    return;
  }
  loadingBacklinks.value = true;
  const stem = focalStem.value;
  try {
    const all = await idx.backlinksFor(stem);
    const seen = new Set<string>();
    const filtered = all.filter((b) => {
      if (b.from_path === focalPath.value) return false;
      if (seen.has(b.from_path)) return false;
      seen.add(b.from_path);
      return true;
    });
    if (focalStem.value === stem) backlinks.value = filtered;
  } finally {
    if (focalStem.value === stem) loadingBacklinks.value = false;
  }
}

function reloadAll() {
  void reloadInverse();
  void reloadBacklinks();
}

watch(focalStem, reloadAll);
watch(() => idx.entries, reloadAll);
onMounted(reloadAll);

const loading = computed(() => loadingInverse.value || loadingBacklinks.value);

const isEmpty = computed(
  () =>
    outgoing.value.length === 0 &&
    inverse.value.length === 0 &&
    backlinks.value.length === 0,
);

const totalCount = computed(
  () =>
    outgoing.value.reduce((n, g) => n + g.refs.length, 0) +
    inverse.value.reduce((n, g) => n + g.refs.length, 0) +
    backlinks.value.length,
);

// --- Real-time filtering across groups & backlinks -------------------------
const normalizedFilter = computed(() => filterQuery.value.trim().toLowerCase());

function filterGroups(groups: NeighborGroup[], q: string): NeighborGroup[] {
  if (!q) return groups;
  const out: NeighborGroup[] = [];
  for (const g of groups) {
    const labelMatch =
      g.label.toLowerCase().includes(q) || g.key.toLowerCase().includes(q);
    if (labelMatch) {
      out.push(g);
      continue;
    }
    const matchedRefs = g.refs.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.path.toLowerCase().includes(q),
    );
    if (matchedRefs.length > 0) {
      out.push({ ...g, refs: matchedRefs });
    }
  }
  return out;
}

const filteredOutgoing = computed<NeighborGroup[]>(() =>
  filterGroups(outgoing.value, normalizedFilter.value),
);

const filteredInverse = computed<NeighborGroup[]>(() =>
  filterGroups(inverse.value, normalizedFilter.value),
);

const filteredBacklinks = computed<BacklinkRef[]>(() => {
  const q = normalizedFilter.value;
  if (!q) return backlinks.value;
  if (t('neighborhood.backlinks').toLowerCase().includes(q)) return backlinks.value;
  return backlinks.value.filter(
    (b) =>
      b.from_name.toLowerCase().includes(q) ||
      b.from_path.toLowerCase().includes(q),
  );
});

const filteredCount = computed(
  () =>
    filteredOutgoing.value.reduce((n, g) => n + g.refs.length, 0) +
    filteredInverse.value.reduce((n, g) => n + g.refs.length, 0) +
    filteredBacklinks.value.length,
);

const hasFilterNoMatch = computed(
  () => !!normalizedFilter.value && filteredCount.value === 0,
);

// --- Navigation + pivot ----------------------------------------------------
async function navigate(r: NeighborRef) {
  await files.openPath(r.path, { bypassNewWindow: true });
}

function pivot(r: NeighborRef) {
  history.value = pushHistory(history.value, r.path);
}

function goBack() {
  const { history: h } = popHistory(history.value);
  history.value = h;
}

function jumpTo(depth: number) {
  if (depth >= history.value.stack.length - 1) return;
  history.value = { stack: history.value.stack.slice(0, depth + 1) };
}

async function openBacklink(e: MouseEvent, b: BacklinkRef) {
  if (e.metaKey || e.ctrlKey) {
    history.value = pushHistory(history.value, b.from_path);
    return;
  }
  await files.openPath(b.from_path, { bypassNewWindow: true });
  setTimeout(() => {
    window.dispatchEvent(
      new CustomEvent('solomd:outline-goto', {
        detail: { line: b.line, paneId: undefined },
      }),
    );
  }, 200);
}

// --- Escape-to-back (guarded so it doesn't steal Escape from editor/inputs) -
function onKeydown(ev: KeyboardEvent) {
  if (ev.key !== 'Escape') return;
  if (!canGoBack(history.value)) return;
  const el = document.activeElement as HTMLElement | null;
  if (el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || el.isContentEditable) return;
    if (el.closest('.cm-editor')) return;
  }
  ev.preventDefault();
  ev.stopPropagation();
  goBack();
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <DsPanel
    class="nbhd"
    grip
    :collapsed="collapsed"
    @close="emit('close')"
    @toggle-collapse="emit('toggle-collapse')"
  >
    <template #title>{{ t('neighborhood.heading') }}</template>
    <template #actions>
      <DsChip v-if="focalPath && !isEmpty" size="sm" class="nbhd__count-chip">
        {{ normalizedFilter ? `${filteredCount}/${totalCount}` : totalCount }}
      </DsChip>
    </template>

    <div v-if="!idx.ready" class="nbhd__empty">
      <div class="nbhd__empty-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="2.5" />
          <circle cx="5" cy="6" r="2" />
          <circle cx="19" cy="6" r="2" />
          <circle cx="5" cy="18" r="2" />
          <circle cx="19" cy="18" r="2" />
          <line x1="6.7" y1="7.3" x2="10" y2="10.3" />
          <line x1="17.3" y1="7.3" x2="14" y2="10.3" />
          <line x1="6.7" y1="16.7" x2="10" y2="13.7" />
          <line x1="17.3" y1="16.7" x2="14" y2="13.7" />
        </svg>
      </div>
      <p class="nbhd__empty-title">{{ t('neighborhood.openFolder') }}</p>
    </div>
    <div v-else-if="!focalPath" class="nbhd__empty">
      <div class="nbhd__empty-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      </div>
      <p class="nbhd__empty-title">{{ t('neighborhood.noActive') }}</p>
    </div>

    <template v-else>
      <!-- Aurora breadcrumb capsule (when pivoted) or focal pill bar -->
      <div v-if="canGoBack(history)" class="nbhd__crumb">
        <DsTooltip :label="t('neighborhood.back')" placement="bottom">
          <DsButton variant="ghost" size="sm" class="nbhd__back" @click="goBack">‹</DsButton>
        </DsTooltip>
        <nav class="nbhd__trail" :aria-label="t('neighborhood.heading')">
          <template v-for="(c, i) in crumbs" :key="c.path">
            <span v-if="i > 0" class="nbhd__trail-sep" aria-hidden="true">›</span>
            <button
              class="nbhd__trail-item"
              :class="{ 'nbhd__trail-item--current': c.isCurrent }"
              type="button"
              :disabled="c.isCurrent"
              :title="c.path"
              @click="jumpTo(c.depth)"
            >{{ c.title }}</button>
          </template>
        </nav>
      </div>
      <div v-else class="nbhd__focalbar">
        <span class="nbhd__focal-pill" :title="focalPath">
          <span class="nbhd__focal-dot" aria-hidden="true"></span>
          <span class="nbhd__focal">{{ focalTitle }}</span>
        </span>
      </div>

      <!-- Lightweight real-time neighbor filter input -->
      <div v-if="!isEmpty" class="nbhd__filter-bar">
        <div class="nbhd__filter-wrap">
          <span class="nbhd__filter-icon" aria-hidden="true">⌕</span>
          <input
            v-model="filterQuery"
            type="search"
            class="nbhd__filter-input"
            :placeholder="t('ragPro.filterNeighbors')"
            :aria-label="t('ragPro.filterNeighbors')"
            spellcheck="false"
          />
          <button
            v-if="filterQuery"
            type="button"
            class="nbhd__filter-clear"
            :aria-label="t('relationships.cancel')"
            @click="filterQuery = ''"
          >×</button>
        </div>
      </div>

      <!-- Empty state with aurora guidance card -->
      <div v-if="isEmpty && !loading" class="nbhd__empty nbhd__empty--card">
        <div class="nbhd__empty-icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
        </div>
        <p class="nbhd__empty-title">{{ t('neighborhood.empty') }}</p>
        <p class="nbhd__empty-guide">{{ t('ragPro.addRelationHint') }}</p>
        <p class="nbhd__empty-hint">{{ t('neighborhood.pivotHint') }}</p>
        <code class="nbhd__empty-code">belongs_to: "[[Parent]]"</code>
      </div>

      <!-- Filter yielded no matches -->
      <div v-else-if="hasFilterNoMatch" class="nbhd__empty">
        <p class="nbhd__empty-title">{{ t('relationships.noMatches') }}</p>
      </div>

      <div v-else class="nbhd__body">
        <!-- OUTGOING -->
        <div v-if="filteredOutgoing.length" class="nbhd__region">
          <div class="nbhd__region-label">{{ t('neighborhood.outgoing') }}</div>
          <NeighborhoodGroupSection
            v-for="g in filteredOutgoing"
            :key="`out-${g.key}`"
            :group="g"
            :focal-path="focalPath"
            @navigate="navigate"
            @pivot="pivot"
          />
        </div>

        <!-- INVERSE -->
        <div v-if="filteredInverse.length" class="nbhd__region">
          <div class="nbhd__region-label">{{ t('neighborhood.inverse') }}</div>
          <NeighborhoodGroupSection
            v-for="g in filteredInverse"
            :key="`inv-${g.key}`"
            :group="g"
            :focal-path="focalPath"
            @navigate="navigate"
            @pivot="pivot"
          />
        </div>

        <!-- BACKLINKS (body links) -->
        <div v-if="filteredBacklinks.length" class="nbhd__region">
          <div class="nbhd__region-label">
            {{ t('neighborhood.backlinks') }}
            <DsChip size="sm">{{ filteredBacklinks.length }}</DsChip>
          </div>
          <div class="nbhd__bl-list" role="list">
            <DsListRow
              v-for="(b, i) in filteredBacklinks"
              :key="`${b.from_path}-${i}`"
              class="nbhd__bl-row"
              :title="b.from_path"
              @click="openBacklink($event, b)"
            >
              <span class="nbhd__bl-title" :title="b.from_path || b.from_name">{{ b.from_name }}</span>
              <template #trailing>
                <span class="nbhd__bl-loc">L{{ b.line }}</span>
              </template>
            </DsListRow>
          </div>
        </div>
      </div>
    </template>
  </DsPanel>
</template>

<style scoped>
.nbhd__empty {
  padding: var(--sp-6) var(--sp-4);
  text-align: center;
  color: var(--text-faint);
}

.nbhd__empty--card {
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

.nbhd__empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  opacity: 0.7;
  margin-bottom: var(--sp-2);
}

.nbhd__empty-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.5;
}

.nbhd__empty-guide {
  margin: var(--sp-2) 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.55;
}

.nbhd__empty-hint {
  margin: var(--sp-2) 0 0;
  font-size: 11px;
  color: var(--text-faint);
  line-height: 1.5;
}

.nbhd__empty-code {
  display: inline-block;
  margin-top: var(--sp-3);
  padding: 4px 10px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 28%, var(--border));
  border-radius: 999px;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--accent, #ff9f40);
}

/* Aurora breadcrumb & focal capsule */
.nbhd__crumb {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--border));
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #ff9f40) 8%, var(--bg-elev)),
    color-mix(in srgb, #7c3aed 6%, var(--bg-elev))
  );
}

.nbhd__back {
  font-size: 15px;
  line-height: 1;
  min-width: 0;
  padding: 0 var(--sp-2);
}

.nbhd__trail {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
  flex: 1;
  min-width: 0;
}

.nbhd__trail::-webkit-scrollbar {
  display: none;
}

.nbhd__trail-sep {
  color: var(--text-faint);
  font-size: 11px;
  flex-shrink: 0;
}

.nbhd__trail-item {
  background: color-mix(in srgb, var(--bg-elev) 82%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 82%, transparent);
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11.5px;
  color: var(--text-muted);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 132px;
  transition: color 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}

.nbhd__trail-item:hover:not(:disabled) {
  color: var(--text);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 42%, var(--border));
  background: color-mix(in srgb, var(--accent, #ff9f40) 10%, var(--bg-elev));
}

.nbhd__trail-item--current {
  color: var(--accent, #ff9f40);
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 38%, var(--border));
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--bg-elev)),
    color-mix(in srgb, #7c3aed 10%, var(--bg-elev))
  );
  font-weight: 600;
  cursor: default;
  flex-shrink: 0;
}

.nbhd__focalbar {
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 14%, var(--border));
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--accent, #ff9f40) 6%, var(--bg-elev)),
    var(--bg-elev)
  );
}

.nbhd__focal-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  padding: 2px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 11%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 24%, var(--border));
}

.nbhd__focal-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(135deg, var(--accent, #ff9f40), #a855f7);
  flex-shrink: 0;
}

.nbhd__focal {
  display: block;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Lightweight filter search input */
.nbhd__filter-bar {
  padding: var(--sp-2) var(--sp-3) 0;
}

.nbhd__filter-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg-soft, var(--bg-elev)) 80%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 16%, var(--border));
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

.nbhd__filter-wrap:focus-within {
  border-color: color-mix(in srgb, var(--accent, #ff9f40) 56%, var(--border));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #ff9f40) 16%, transparent);
}

.nbhd__filter-icon {
  font-size: 12px;
  color: var(--accent, #ff9f40);
  opacity: 0.85;
  flex-shrink: 0;
}

.nbhd__filter-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font: 12px var(--font-ui);
  color: var(--text);
  padding: 2px 0;
}

.nbhd__filter-input::placeholder {
  color: var(--text-faint);
}

.nbhd__filter-clear {
  border: none;
  background: color-mix(in srgb, var(--border) 65%, transparent);
  color: var(--text-muted);
  width: 18px;
  height: 18px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}

.nbhd__filter-clear:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--accent, #ff9f40) 22%, var(--border));
}

.nbhd__body {
  padding: var(--sp-2);
}

.nbhd__region {
  padding: var(--sp-2);
  border-radius: 12px;
  background: linear-gradient(
    155deg,
    color-mix(in srgb, var(--bg-elev) 88%, transparent),
    color-mix(in srgb, var(--accent, #ff9f40) 3.5%, var(--bg-elev))
  );
  border: 1px solid color-mix(in srgb, var(--accent, #ff9f40) 12%, var(--border));
}

.nbhd__region + .nbhd__region {
  margin-top: var(--sp-2);
}

.nbhd__region-label {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 2px var(--sp-2) var(--sp-1);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-faint);
}

.nbhd__bl-list {
  padding-left: var(--sp-1);
}

.nbhd__bl-row {
  font-size: 12px;
  min-height: 26px;
  padding-block: 2px;
}

.nbhd__bl-title {
  display: block;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.nbhd__bl-loc {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent);
  color: var(--accent, #ff9f40);
  font-variant-numeric: tabular-nums;
}
</style>

<style>
:root.narrow-viewport .nbhd .nbhd__filter-wrap {
  min-height: 38px;
  padding: 5px 12px;
}

:root.narrow-viewport .nbhd .nbhd__filter-input {
  font-size: 14px;
}

:root.narrow-viewport .nbhd .nbhd__filter-clear {
  width: 24px;
  height: 24px;
  font-size: 14px;
}

:root.narrow-viewport .nbhd .nbhd__trail-item {
  min-height: 30px;
  padding: 4px 11px;
  font-size: 12.5px;
}

:root.narrow-viewport .nbhd .nbhd__bl-row {
  min-height: 40px;
}
</style>
