import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';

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

async function freshSettings() {
  const mod = await import('./settings.ts');
  setActivePinia(createPinia());
  return mod.useSettingsStore();
}

beforeEach(() => {
  installStorage();
});

test('setTripleMode(edit) sets liveEdit and updates non-reading history', async () => {
  const s = await freshSettings();
  s.setTripleMode('edit');
  assert.equal(s.viewMode, 'liveEdit');
  assert.equal(s.livePreview, true);
  assert.equal(s.lastNonReadingViewMode, 'liveEdit');
  assert.equal(s.lastNonReadingLivePreview, true);
});

test('setTripleMode(source) sets raw edit mode and updates non-reading history', async () => {
  const s = await freshSettings();
  s.setTripleMode('source');
  assert.equal(s.viewMode, 'edit');
  assert.equal(s.livePreview, false);
  assert.equal(s.lastNonReadingViewMode, 'edit');
  assert.equal(s.lastNonReadingLivePreview, false);
});

test('enter reading from liveEdit and exitReadingMode restores liveEdit + livePreview', async () => {
  const s = await freshSettings();
  s.setTripleMode('edit');
  s.setTripleMode('reading');
  assert.equal(s.viewMode, 'reading');
  assert.equal(s.lastNonReadingViewMode, 'liveEdit');
  assert.equal(s.lastNonReadingLivePreview, true);

  s.exitReadingMode();
  assert.equal(s.viewMode, 'liveEdit');
  assert.equal(s.livePreview, true);
});

test('enter reading from source and exitReadingMode restores raw edit (livePreview=false)', async () => {
  const s = await freshSettings();
  s.setTripleMode('source');
  s.setTripleMode('reading');
  assert.equal(s.viewMode, 'reading');
  assert.equal(s.lastNonReadingViewMode, 'edit');
  assert.equal(s.lastNonReadingLivePreview, false);

  s.exitReadingMode();
  assert.equal(s.viewMode, 'edit');
  assert.equal(s.livePreview, false);
});

test('enter reading from split and exitReadingMode restores split', async () => {
  const s = await freshSettings();
  s.setTripleMode('edit');
  s.toggleSplitView();
  assert.equal(s.viewMode, 'split');

  s.setTripleMode('reading');
  assert.equal(s.viewMode, 'reading');
  assert.equal(s.lastNonReadingViewMode, 'split');
  assert.equal(s.lastNonReadingLivePreview, true);

  s.exitReadingMode();
  assert.equal(s.viewMode, 'split');
  assert.equal(s.livePreview, true);
});

test('calling setTripleMode(reading) repeatedly does not clobber saved non-reading state', async () => {
  const s = await freshSettings();
  s.setTripleMode('edit');
  s.setTripleMode('reading');
  s.setTripleMode('reading');
  s.setViewMode('reading');
  assert.equal(s.lastNonReadingViewMode, 'liveEdit');
  assert.equal(s.lastNonReadingLivePreview, true);

  s.exitReadingMode();
  assert.equal(s.viewMode, 'liveEdit');
  assert.equal(s.livePreview, true);
});

test('cycleTripleMode cycles visually: liveEdit -> reading -> source -> liveEdit', async () => {
  const s = await freshSettings();
  s.setTripleMode('edit');
  assert.equal(s.viewMode, 'liveEdit');

  s.cycleTripleMode();
  assert.equal(s.viewMode, 'reading');
  assert.equal(s.lastNonReadingViewMode, 'liveEdit');
  assert.equal(s.lastNonReadingLivePreview, true);

  s.cycleTripleMode();
  assert.equal(s.viewMode, 'edit');
  assert.equal(s.livePreview, false);
  assert.equal(s.lastNonReadingViewMode, 'edit');
  assert.equal(s.lastNonReadingLivePreview, false);

  s.cycleTripleMode();
  assert.equal(s.viewMode, 'liveEdit');
  assert.equal(s.livePreview, true);
});

test('toggleSplitView toggles between split and previous single-pane edit/source mode', async () => {
  const s = await freshSettings();

  // From liveEdit -> split -> liveEdit
  s.setTripleMode('edit');
  s.toggleSplitView();
  assert.equal(s.viewMode, 'split');
  assert.equal(s.livePreview, true);

  s.toggleSplitView();
  assert.equal(s.viewMode, 'liveEdit');
  assert.equal(s.livePreview, true);

  // From source -> split -> source (edit with livePreview=false)
  s.setTripleMode('source');
  s.toggleSplitView();
  assert.equal(s.viewMode, 'split');
  assert.equal(s.livePreview, false);

  s.toggleSplitView();
  assert.equal(s.viewMode, 'edit');
  assert.equal(s.livePreview, false);
});

test('toggleReadingMode saves and restores source mode symmetrically', async () => {
  const s = await freshSettings();
  s.setTripleMode('source');
  s.toggleReadingMode();
  assert.equal(s.viewMode, 'reading');
  assert.equal(s.lastNonReadingViewMode, 'edit');
  assert.equal(s.lastNonReadingLivePreview, false);

  s.toggleReadingMode();
  assert.equal(s.viewMode, 'edit');
  assert.equal(s.livePreview, false);
});

test('exitReadingMode never loops if lastNonReadingViewMode sentinel is corrupted', async () => {
  const s = await freshSettings();
  s.viewMode = 'reading';
  s.lastNonReadingViewMode = 'reading';
  s.lastNonReadingLivePreview = true;

  s.exitReadingMode();
  assert.equal(s.viewMode, 'liveEdit');
  assert.equal(s.livePreview, true);
});

test('lastNonReadingViewMode and lastNonReadingLivePreview survive persistence', async () => {
  const s1 = await freshSettings();
  s1.setTripleMode('edit');
  s1.setTripleMode('reading');

  // Re-instantiate store from persisted localStorage blob
  const s2 = await freshSettings();
  assert.equal(s2.viewMode, 'reading');
  assert.equal(s2.lastNonReadingViewMode, 'liveEdit');
  assert.equal(s2.lastNonReadingLivePreview, true);

  s2.exitReadingMode();
  assert.equal(s2.viewMode, 'liveEdit');
  assert.equal(s2.livePreview, true);
});
