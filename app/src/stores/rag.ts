/**
 * Vue/Pinia store wrapping the Rust `rag` Tauri commands.
 *
 * Tracks index status (X of Y notes indexed) and exposes `search()` for
 * the panel. The settings toggle is the single source of truth — when
 * `settings.ragEnabled` flips on, we call `rag_set_enabled` (which
 * triggers a background scan); when it flips off, we just stop calling
 * search. We don't tear the DB down — re-enabling is then instant.
 */
import { defineStore } from 'pinia';
import {
  ragIndexStatus,
  ragReindex,
  ragReindexFile,
  ragSearch,
  ragSetEnabled,
} from '../lib/commands';

export interface RagStatus {
  enabled: boolean;
  ready: boolean;
  total_files: number;
  indexed_files: number;
  total_chunks: number;
  backend: string;
  index_version: number;
}

export interface RagHit {
  path: string;
  name: string;
  chunk_idx: number;
  char_start: number;
  char_end: number;
  score: number;
  snippet: string;
}

interface State {
  status: RagStatus | null;
  indexing: boolean;
  statusFolder: string | null;
  statusRevision: number;
  lastError: string | null;
}

export const useRagStore = defineStore('rag', {
  state: (): State => ({
    status: null,
    indexing: false,
    statusFolder: null,
    statusRevision: 0,
    lastError: null,
  }),
  actions: {
    async updateStatus(folder: string | null, indexing: boolean, request: (folder: string) => Promise<RagStatus>) {
      const revision = ++this.statusRevision;
      if (folder !== this.statusFolder) this.status = null;
      this.statusFolder = folder;
      this.indexing = !!folder && indexing;
      this.lastError = null;
      if (!folder) return;
      try {
        const status = await request(folder);
        if (this.statusRevision === revision) this.status = status;
      } catch (e) {
        if (this.statusRevision === revision) this.lastError = String(e);
      } finally {
        if (this.statusRevision === revision) this.indexing = false;
      }
    },

    async refreshStatus(folder: string | null) {
      if (this.indexing && folder === this.statusFolder) return;
      await this.updateStatus(folder, false, ragIndexStatus<RagStatus>);
    },

    async setEnabled(folder: string | null, enabled: boolean) {
      await this.updateStatus(folder, true, (root) => ragSetEnabled<RagStatus>(root, enabled));
    },

    async reindex(folder: string | null) {
      await this.updateStatus(folder, true, ragReindex<RagStatus>);
    },

    async search(folder: string | null, query: string, limit = 20): Promise<RagHit[]> {
      if (!folder || !query.trim()) return [];
      return ragSearch<RagHit[]>({ folder, query, limit });
    },

    /** Called by the workspace_index file watcher (single-file rescan). */
    async reindexFile(folder: string | null, filePath: string): Promise<void> {
      if (!folder) return;
      try {
        await ragReindexFile(folder, filePath);
      } catch {
        // best-effort; full reindex will catch up if this misses.
      }
    },
  },
});
