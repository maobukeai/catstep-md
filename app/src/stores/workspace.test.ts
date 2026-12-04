import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useWorkspaceStore } from './workspace';

const LS_KEY = 'solomd.workspace.v1';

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

function freshWorkspace() {
  setActivePinia(createPinia());
  return useWorkspaceStore();
}

beforeEach(() => {
  installStorage();
});

test('loads legacy solomd.workspace.v1 without starredFiles safely', () => {
  backing.set(
    LS_KEY,
    JSON.stringify({
      recentFiles: ['C:\\Notes\\a.md'],
      recentFolders: ['C:\\Notes'],
      currentFolder: 'C:\\Notes',
    }),
  );
  const ws = freshWorkspace();
  assert.deepEqual(ws.starredFiles, []);
  assert.equal(ws.currentFolder, 'C:\\Notes');
  assert.equal(ws.isStarred('C:\\Notes\\a.md'), false);
});

test('toggleStar and isStarred normalize Windows slashes and drive-letter casing', () => {
  const ws = freshWorkspace();
  assert.equal(ws.toggleStar(''), false);
  assert.equal(ws.isStarred(null), false);
  assert.equal(ws.isStarred(undefined), false);

  assert.equal(ws.toggleStar('C:\\Users\\Demo\\Notes\\Plan.md'), true);
  assert.equal(ws.isStarred('C:\\Users\\Demo\\Notes\\Plan.md'), true);
  assert.equal(ws.isStarred('c:/users/demo/notes/plan.md'), true);
  assert.equal(ws.isStarred('C:/Users/Demo/Notes/Plan.md'), true);
  assert.equal(ws.starredFiles.length, 1);

  // Toggling with equivalent normalized path unstars and persists
  assert.equal(ws.toggleStar('c:/users/demo/notes/plan.md'), false);
  assert.equal(ws.isStarred('C:\\Users\\Demo\\Notes\\Plan.md'), false);
  assert.deepEqual(ws.starredFiles, []);

  // Persisted state round-trip
  ws.toggleStar('C:\\Notes\\Alpha.md');
  ws.toggleStar('C:\\Notes\\Beta.md');
  const raw = backing.get(LS_KEY);
  assert.ok(raw);
  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed.starredFiles, ['C:\\Notes\\Beta.md', 'C:\\Notes\\Alpha.md']);

  // Reloading from localStorage restores deduplicated starredFiles
  const reloaded = freshWorkspace();
  assert.deepEqual(reloaded.starredFiles, ['C:\\Notes\\Beta.md', 'C:\\Notes\\Alpha.md']);
  assert.equal(reloaded.isStarred('c:/notes/alpha.md'), true);
});

test('deduplicates starredFiles loaded from persisted storage across slash/case variants', () => {
  backing.set(
    LS_KEY,
    JSON.stringify({
      recentFiles: [],
      recentFolders: [],
      currentFolder: null,
      starredFiles: ['C:\\Notes\\Doc.md', 'c:/notes/doc.md', '', 42, '/tmp/posix.md'],
    }),
  );
  const ws = freshWorkspace();
  assert.deepEqual(ws.starredFiles, ['C:\\Notes\\Doc.md', '/tmp/posix.md']);
});

test('migrateStarred updates renamed file and nested folder paths while preserving uniqueness', () => {
  const ws = freshWorkspace();
  ws.toggleStar('C:\\Vault\\Sub\\One.md');
  ws.toggleStar('C:\\Vault\\Sub\\Two.md');
  ws.toggleStar('C:\\Vault\\Other.md');

  // Single file rename with slash/case difference
  ws.migrateStarred('c:/vault/sub/one.md', 'C:\\Vault\\Sub\\Renamed.md');
  assert.equal(ws.isStarred('C:\\Vault\\Sub\\One.md'), false);
  assert.equal(ws.isStarred('C:\\Vault\\Sub\\Renamed.md'), true);

  // Folder rename migrates all starred children underneath
  ws.migrateStarred('C:\\Vault\\Sub', 'C:\\Vault\\Archive');
  assert.equal(ws.isStarred('C:\\Vault\\Archive\\Renamed.md'), true);
  assert.equal(ws.isStarred('C:\\Vault\\Archive\\Two.md'), true);
  assert.equal(ws.isStarred('C:\\Vault\\Sub\\Two.md'), false);
  assert.equal(ws.isStarred('C:\\Vault\\Other.md'), true);

  // Migrating onto an already-starred path deduplicates cleanly
  ws.migrateStarred('C:\\Vault\\Archive\\Two.md', 'C:\\Vault\\Other.md');
  assert.equal(ws.starredFiles.length, 2);
  assert.equal(ws.isStarred('C:\\Vault\\Other.md'), true);

  // Persisted after migration
  const reloaded = freshWorkspace();
  assert.equal(reloaded.isStarred('C:\\Vault\\Archive\\Renamed.md'), true);
  assert.equal(reloaded.isStarred('C:\\Vault\\Other.md'), true);
  assert.equal(reloaded.starredFiles.length, 2);
});

test('removeStarred removes exact file and any starred descendants of a deleted folder', () => {
  const ws = freshWorkspace();
  ws.toggleStar('C:\\Vault\\Keep.md');
  ws.toggleStar('C:\\Vault\\Docs\\A.md');
  ws.toggleStar('C:\\Vault\\Docs\\Nested\\B.md');
  ws.toggleStar('C:\\Vault\\Docs2\\C.md');

  // Exact file removal (cross-slash/case)
  ws.removeStarred('c:/vault/docs/a.md');
  assert.equal(ws.isStarred('C:\\Vault\\Docs\\A.md'), false);
  assert.equal(ws.isStarred('C:\\Vault\\Docs\\Nested\\B.md'), true);

  // Folder removal deletes nested children without touching sibling prefix Docs2
  ws.removeStarred('C:\\Vault\\Docs');
  assert.equal(ws.isStarred('C:\\Vault\\Docs\\Nested\\B.md'), false);
  assert.equal(ws.isStarred('C:\\Vault\\Docs2\\C.md'), true);
  assert.equal(ws.isStarred('C:\\Vault\\Keep.md'), true);

  // Persisted after removal
  const reloaded = freshWorkspace();
  assert.equal(reloaded.starredFiles.length, 2);
  assert.equal(reloaded.isStarred('C:\\Vault\\Keep.md'), true);
  assert.equal(reloaded.isStarred('C:\\Vault\\Docs2\\C.md'), true);
});
