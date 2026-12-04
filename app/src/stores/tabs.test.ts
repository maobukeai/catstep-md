import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';

/**
 * stores/tabs.ts — persistence + window-scope contract.
 *
 * Why these tests exist: the #103 regression was a *label contract* failure
 * between three files, and the harness only ever ran \`src/lib/*.test.ts\`, so
 * nothing in \`stores/\` was exercised at all. The bucket-key logic below is
 * where a wrong window label silently turns into "two windows share one tab
 * blob and clobber each other", so it is pinned here directly.
 */

const LS_TABS = 'solomd.tabs.v1';
const LS_BUCKET = 'solomd.tabs.v1::';
const LS_SETTINGS = 'catstep.settings.v1';
const LS_WORKSPACE = 'solomd.workspace.v1';

let backing: Map<string, string>;

function installStorage() {
  backing = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (backing.has(k) ? (backing.get(k) as string) : null),
    setItem: (k: string, v: string) => void backing.set(k, String(v)),
    removeItem: (k: string) => void backing.delete(k),
    clear: () => backing.clear(),
    key: (i: number) => [...backing.keys()][i] ?? null,
    get length() {
      return backing.size;
    },
  };
}

/** Pretend this window has \`label\`. tabs.ts reads it off
 *  __TAURI_INTERNALS__.metadata.currentWindow.label at call time. */
function setWindowLabel(label: string) {
  if (label === 'main') {
    delete (globalThis as any).window?.__TAURI_INTERNALS__;
    return;
  }
  (globalThis as any).window = {
    __TAURI_INTERNALS__: { metadata: { currentWindow: { label } } },
  };
}

function setWorkspace(folder: string | null) {
  if (folder === null) backing.delete(LS_WORKSPACE);
  else backing.set(LS_WORKSPACE, JSON.stringify({ currentFolder: folder }));
}

/** Force per-workspace tab scoping on/off via the pre-hydration reader. */
function setPerWorkspaceTabs(on: boolean) {
  const cur = backing.get(LS_SETTINGS);
  const parsed = cur ? JSON.parse(cur) : {};
  parsed.perWorkspaceTabs = on;
  backing.set(LS_SETTINGS, JSON.stringify(parsed));
}

async function freshStore() {
  // Reset the module registry so tabs.ts re-runs loadPersisted() per test.
  const mod = await import('./tabs.ts');
  setActivePinia(createPinia());
  return mod.useTabsStore;
}

beforeEach(() => {
  installStorage();
  setWindowLabel('main');
  // Default: per-workspace tabs ON (matches the shipping default).
  setPerWorkspaceTabs(true);
});

test('main window with a workspace uses the per-workspace bucket key', async () => {
  setWindowLabel('main');
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  s.newTab({ content: 'hello' });
  s.persist();
  // The write must land in the workspace-scoped bucket, not the legacy key.
  assert.ok(backing.has(LS_BUCKET + 'C:/notes'), 'expected workspace bucket key');
  assert.ok(!backing.has(LS_TABS), 'must not write the legacy global key');
});

test('main window with no workspace uses the __none__ bucket', async () => {
  setWindowLabel('main');
  setWorkspace(null);
  const useTabs = await freshStore();
  const s = useTabs();
  s.newTab({ content: 'x' });
  s.persist();
  assert.ok(backing.has(LS_BUCKET + '__none__'), 'expected __none__ bucket');
});

test('aux windows get their own bucket, so they cannot clobber the main window', async () => {
  setWindowLabel('main');
  setWorkspace('C:/notes');
  let useTabs = await freshStore();
  const mainStore = useTabs();
  mainStore.newTab({ content: 'main-window-tab' });
  mainStore.persist();
  const mainKey = LS_BUCKET + 'C:/notes';
  const mainBlob = backing.get(mainKey);
  assert.ok(mainBlob, 'main window wrote its bucket');

  // Now simulate the aux window on the SAME folder.
  setWindowLabel('solomd-window-7');
  useTabs = await freshStore();
  const aux = useTabs();
  aux.newTab({ content: 'aux-window-tab' });
  aux.persist();

  assert.equal(
    backing.get(mainKey),
    mainBlob,
    'aux window must not overwrite the main window bucket',
  );
  assert.ok(
    backing.has(LS_BUCKET + 'C:/notes::win::solomd-window-7'),
    'aux window must write its own scoped bucket',
  );
});

test('two aux windows on one folder write distinct buckets', async () => {
  setWorkspace('C:/notes');
  setWindowLabel('solomd-window-1');
  let useTabs = await freshStore();
  const w1 = useTabs();
  w1.newTab({ content: 'one' });
  w1.persist();

  setWindowLabel('solomd-window-2');
  useTabs = await freshStore();
  const w2 = useTabs();
  w2.newTab({ content: 'two' });
  w2.persist();

  assert.ok(backing.has(LS_BUCKET + 'C:/notes::win::solomd-window-1'));
  assert.ok(backing.has(LS_BUCKET + 'C:/notes::win::solomd-window-2'));
});

test('an aux window never inherits the legacy global blob', async () => {
  // Seed the pre-upgrade global list.
  backing.set(
    LS_TABS,
    JSON.stringify({
      tabs: [
        {
          id: 'legacy-1',
          fileName: 'old.md',
          filePath: 'C:/notes/old.md',
          content: 'old',
          savedContent: 'old',
          language: 'markdown',
        },
      ],
      activeId: 'legacy-1',
    }),
  );
  setWorkspace('C:/notes');
  setWindowLabel('solomd-window-9');
  const useTabs = await freshStore();
  const s = useTabs();
  assert.equal(s.tabs.length, 0, 'aux window must start empty, not inherit legacy tabs');
});

test('per-workspace OFF keeps a single global key (legacy behaviour)', async () => {
  setPerWorkspaceTabs(false);
  setWorkspace('C:/notes');
  setWindowLabel('main');
  const useTabs = await freshStore();
  const s = useTabs();
  s.newTab({ content: 'y' });
  s.persist();
  assert.ok(backing.has(LS_TABS), 'expected the legacy global key');
  assert.ok(!backing.has(LS_BUCKET + 'C:/notes'), 'must not use a bucket when scoping is off');
});

test('togglePinTab pins into contiguous left zone, unpins right after it, and persists', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  s.newTab({ fileName: 'a.md' });
  s.newTab({ fileName: 'b.md' });
  const c = s.newTab({ fileName: 'c.md' });
  const d = s.newTab({ fileName: 'd.md' });

  // Pin c -> moves to index 0
  assert.equal(s.togglePinTab(c.id), true);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['c.md', 'a.md', 'b.md', 'd.md'],
  );
  assert.equal(s.tabs[0].pinned, true);

  // Pin d -> moves to index 1 (end of pinned zone)
  assert.equal(s.togglePinTab(d.id), true);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['c.md', 'd.md', 'a.md', 'b.md'],
  );

  // Verify persisted pinned state
  const persisted = JSON.parse(backing.get(LS_BUCKET + 'C:/notes') ?? '{}');
  assert.equal(persisted.tabs[0].pinned, true);
  assert.equal(persisted.tabs[1].pinned, true);
  assert.ok(!persisted.tabs[2].pinned);

  // Unpin c -> moves right after remaining pinned tab d (index 1)
  assert.equal(s.togglePinTab(c.id), false);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['d.md', 'c.md', 'a.md', 'b.md'],
  );
  assert.equal(s.tabs[1].pinned, false);

  // Unknown id returns false
  assert.equal(s.togglePinTab('does-not-exist'), false);
});

test('closeTab protects pinned tabs unless force: true is passed', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  const a = s.newTab({ fileName: 'a.md' });
  const b = s.newTab({ fileName: 'b.md' });
  s.togglePinTab(a.id);

  // Default closeTab must not close pinned tab
  s.closeTab(a.id);
  assert.equal(s.tabs.length, 2);
  assert.ok(s.tabs.some((t) => t.id === a.id));
  assert.equal(s.recentlyClosedTabs?.length ?? 0, 0);

  // Force close closes pinned tab and records it in recentlyClosedTabs
  s.closeTab(a.id, { force: true });
  assert.deepEqual(
    s.tabs.map((t) => t.id),
    [b.id],
  );
  assert.equal(s.recentlyClosedTabs?.length, 1);
  assert.equal(s.recentlyClosedTabs?.[0].id, a.id);
});

test('closeOtherTabs keeps target tab and all pinned tabs, recording closed ones', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  const p = s.newTab({ fileName: 'pinned.md' });
  const k = s.newTab({ fileName: 'keep.md' });
  const x = s.newTab({ fileName: 'drop1.md' });
  const y = s.newTab({ fileName: 'drop2.md' });
  s.togglePinTab(p.id);
  s.activate(x.id);

  s.closeOtherTabs(k.id);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['pinned.md', 'keep.md'],
  );
  assert.equal(s.activeId, k.id);
  assert.deepEqual(
    (s.recentlyClosedTabs ?? []).map((t) => t.fileName),
    ['drop1.md', 'drop2.md'],
  );
  assert.equal(y.fileName, 'drop2.md');
});

test('closeTabsToRight closes only non-pinned tabs strictly to the right', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  const p = s.newTab({ fileName: 'p.md' });
  const a = s.newTab({ fileName: 'a.md' });
  const b = s.newTab({ fileName: 'b.md' });
  const c = s.newTab({ fileName: 'c.md' });
  s.togglePinTab(p.id);
  s.activate(c.id);

  s.closeTabsToRight(a.id);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['p.md', 'a.md'],
  );
  assert.equal(s.activeId, a.id);
  assert.deepEqual(
    (s.recentlyClosedTabs ?? []).map((t) => t.fileName),
    ['b.md', 'c.md'],
  );
  assert.equal(b.fileName, 'b.md');
});

test('closeSavedTabs keeps dirty & pinned tabs', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  const p = s.newTab({ fileName: 'pinned.md', content: 'saved' });
  const clean = s.newTab({ fileName: 'clean.md', content: 'saved' });
  const dirty = s.newTab({ fileName: 'dirty.md', content: 'saved' });
  s.togglePinTab(p.id);
  s.setContent(dirty.id, 'modified');

  s.closeSavedTabs();
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['pinned.md', 'dirty.md'],
  );
  assert.deepEqual(
    (s.recentlyClosedTabs ?? []).map((t) => t.fileName),
    ['clean.md'],
  );
  assert.equal(clean.fileName, 'clean.md');
});

test('closeSavedTabs keeps at least one tab when all tabs are clean and unpinned', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  s.newTab({ fileName: 'one.md', content: 'x' });
  s.newTab({ fileName: 'two.md', content: 'y' });
  s.closeSavedTabs();
  assert.equal(s.tabs.length, 1);
  assert.equal(s.tabs[0].fileName, 'Untitled.md');
  assert.equal(s.activeId, s.tabs[0].id);
});

test('reorder respects the pinned zone boundary for both pinned and unpinned tabs', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  const p1 = s.newTab({ fileName: 'p1.md' });
  const p2 = s.newTab({ fileName: 'p2.md' });
  s.newTab({ fileName: 'n1.md' });
  const n2 = s.newTab({ fileName: 'n2.md' });
  s.togglePinTab(p1.id);
  s.togglePinTab(p2.id);
  // Order: [p1, p2, n1, n2]

  // Drag pinned p1 past unpinned n2 -> clamped to end of pinned zone (index 1)
  s.reorder(p1.id, 4);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['p2.md', 'p1.md', 'n1.md', 'n2.md'],
  );

  // Drag unpinned n2 before pinned p2 -> clamped to first unpinned slot (index 2)
  s.reorder(n2.id, 0);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['p2.md', 'p1.md', 'n2.md', 'n1.md'],
  );

  // Reorder within pinned zone
  s.reorder(p1.id, 0);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['p1.md', 'p2.md', 'n2.md', 'n1.md'],
  );
});

test('reopenLastClosedTab restores closed tabs and respects pinned zone', async () => {
  setWorkspace('C:/notes');
  const useTabs = await freshStore();
  const s = useTabs();
  assert.equal(s.reopenLastClosedTab(), null);

  const p = s.newTab({ fileName: 'p.md' });
  const a = s.newTab({ fileName: 'a.md' });
  const b = s.newTab({ fileName: 'b.md' });
  s.togglePinTab(p.id);

  s.closeTab(b.id);
  s.closeTab(p.id, { force: true });
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['a.md'],
  );

  // Reopen force-closed pinned tab -> lands in pinned zone at index 0
  const reopenedPinned = s.reopenLastClosedTab();
  assert.equal(reopenedPinned?.fileName, 'p.md');
  assert.equal(s.activeId, p.id);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['p.md', 'a.md'],
  );

  // Reopen normal tab -> lands at end
  const reopenedNormal = s.reopenLastClosedTab();
  assert.equal(reopenedNormal?.fileName, 'b.md');
  assert.equal(s.activeId, b.id);
  assert.deepEqual(
    s.tabs.map((t) => t.fileName),
    ['p.md', 'a.md', 'b.md'],
  );
  assert.equal(a.fileName, 'a.md');
});
