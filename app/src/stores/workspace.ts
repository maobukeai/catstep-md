import { defineStore } from 'pinia';
import { useTabsStore } from './tabs';
import { useAgentPanelStore } from './agentPanel';
import { flushNoteEditors, waitForNoteEditors } from '../lib/editor-flush';
import { migratedNotePath, notePathKey } from '../lib/note-document';

const LS_KEY = 'solomd.workspace.v1';
const MAX_RECENT = 12;
const MAX_RECENT_FOLDERS = 8;
let folderChangeRequest = 0;

function readyToChangeFolder(retry: () => void): boolean {
  const request = ++folderChangeRequest;
  if (flushNoteEditors()) return true;
  void waitForNoteEditors().then(() => {
    if (request === folderChangeRequest) retry();
  });
  return false;
}

interface WorkspaceState {
  recentFiles: string[];
  recentFolders: string[];
  starredFiles: string[];
  currentFolder: string | null;
  // #148 — when the current folder is a SAF (Android content-URI) vault,
  // `currentFolder` is the virtual `saf:<rootDocId>` path and these hold the
  // constant tree URI + display name the saf-fs layer needs. Null on ordinary
  // filesystem workspaces (desktop/iOS).
  safTreeUri: string | null;
  safName: string | null;
}

function dedupeStarred(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = notePathKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function load(): WorkspaceState {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkspaceState>;
      return {
        recentFiles: Array.isArray(parsed.recentFiles) ? parsed.recentFiles : [],
        recentFolders: Array.isArray(parsed.recentFolders) ? parsed.recentFolders : [],
        starredFiles: dedupeStarred(parsed.starredFiles),
        currentFolder: typeof parsed.currentFolder === 'string' ? parsed.currentFolder : null,
        safTreeUri: typeof parsed.safTreeUri === 'string' ? parsed.safTreeUri : null,
        safName: typeof parsed.safName === 'string' ? parsed.safName : null,
      };
    }
  } catch {}
  return {
    recentFiles: [],
    recentFolders: [],
    starredFiles: [],
    currentFolder: null,
    safTreeUri: null,
    safName: null,
  };
}

export const useWorkspaceStore = defineStore('workspace', {
  state: (): WorkspaceState => load(),
  actions: {
    persist() {
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(this.$state));
      } catch {}
    },
    pushRecent(path: string) {
      this.recentFiles = [path, ...this.recentFiles.filter((p) => p !== path)].slice(0, MAX_RECENT);
      this.persist();
    },
    removeRecent(path: string) {
      this.recentFiles = this.recentFiles.filter((p) => p !== path);
      this.persist();
    },
    /** C20 — a move/rename must not orphan its MRU slot: repoint the recent
     *  entry from `from` onto `to`, keeping its recency position. No-op when
     *  `from` isn't tracked; an already-tracked `to` is deduped (first
     *  occurrence wins). */
    migrateRecent(from: string, to: string) {
      if (!from || !to || from === to) return;
      if (!this.recentFiles.includes(from)) return;
      this.recentFiles = this.recentFiles
        .map((p) => (p === from ? to : p))
        .filter((p, i, arr) => arr.indexOf(p) === i);
      this.persist();
    },
    clearRecent() {
      this.recentFiles = [];
      this.persist();
    },
    isStarred(path?: string | null): boolean {
      if (!path) return false;
      const key = notePathKey(path);
      return this.starredFiles.some((p) => notePathKey(p) === key);
    },
    toggleStar(path: string): boolean {
      const trimmed = typeof path === 'string' ? path.trim() : '';
      if (!trimmed) return false;
      const key = notePathKey(trimmed);
      if (this.starredFiles.some((p) => notePathKey(p) === key)) {
        this.starredFiles = this.starredFiles.filter((p) => notePathKey(p) !== key);
        this.persist();
        return false;
      }
      this.starredFiles = [trimmed, ...this.starredFiles.filter((p) => notePathKey(p) !== key)];
      this.persist();
      return true;
    },
    removeStarred(path: string) {
      if (!path) return;
      const targetKey = notePathKey(path);
      const next = this.starredFiles.filter((p) => {
        const key = notePathKey(p);
        return key !== targetKey && !key.startsWith(targetKey + '/');
      });
      if (next.length !== this.starredFiles.length) {
        this.starredFiles = next;
        this.persist();
      }
    },
    migrateStarred(from: string, to: string) {
      if (!from || !to || from === to) return;
      let changed = false;
      const seen = new Set<string>();
      const next: string[] = [];
      for (const p of this.starredFiles) {
        const migrated = migratedNotePath(p, from, to);
        const candidate = migrated ?? p;
        if (migrated !== null && migrated !== p) changed = true;
        const key = notePathKey(candidate);
        if (!seen.has(key)) {
          seen.add(key);
          next.push(candidate);
        } else {
          changed = true;
        }
      }
      if (changed) {
        this.starredFiles = next;
        this.persist();
      }
    },
    /** v4.3.5 — workspace switcher. `setFolder` already runs every time the
     *  user opens a folder (picker or session restore), so threading the
     *  recent-folders MRU through it keeps both lists in sync without extra
     *  call sites. `null` (closed workspace) doesn't get pushed. */
    setFolder(folder: string | null) {
      if (!readyToChangeFolder(() => this.setFolder(folder))) return;
      const prev = this.currentFolder;
      // Leaving (or replacing) a SAF vault with an ordinary folder clears the
      // SAF context so the file layer stops routing through ContentResolver.
      if (!folder || !folder.startsWith('saf:')) {
        this.safTreeUri = null;
        this.safName = null;
      }
      this.currentFolder = folder;
      if (folder) {
        this.recentFolders = [
          folder,
          ...this.recentFolders.filter((p) => p !== folder),
        ].slice(0, MAX_RECENT_FOLDERS);
      }
      // Persist FIRST so the tabs store reads the new currentFolder when it
      // writes the destination bucket below.
      this.persist();
      // Per-workspace tab scoping: when the active folder actually changes,
      // swap the visible tabs to that workspace's remembered set (carrying
      // unsaved/untitled tabs across). No-op when scoping is disabled.
      if (folder !== prev) {
        try {
          useTabsStore().onWorkspaceSwitched(prev, folder);
        } catch {}
        try {
          useAgentPanelStore().loadForWorkspace(folder, prev);
        } catch {}
      }
    },
    /** #148 — open a SAF (content-URI) vault. `rootPath` is `saf:<rootDocId>`. */
    setSafVault(treeUri: string, rootPath: string, name: string) {
      if (!readyToChangeFolder(() => this.setSafVault(treeUri, rootPath, name))) return;
      this.safTreeUri = treeUri;
      this.safName = name;
      // Reuse setFolder for tab-scoping/recents, but it would null out the SAF
      // context (rootPath starts with "saf:" so it's preserved), so set after.
      this.setFolder(rootPath);
      this.safTreeUri = treeUri;
      this.safName = name;
      this.persist();
    },
    removeRecentFolder(path: string) {
      this.recentFolders = this.recentFolders.filter((p) => p !== path);
      this.persist();
    },
    clearRecentFolders() {
      this.recentFolders = [];
      this.persist();
    },
  },
});
