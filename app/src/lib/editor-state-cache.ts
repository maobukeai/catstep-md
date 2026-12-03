import type { EditorState } from '@codemirror/state';

export interface CachedTabEditorState {
  state: EditorState;
  scrollTop: number;
}

const MAX_CACHED_TABS = 20;
const cache = new Map<string, CachedTabEditorState>();

export function getTabEditorState(tabId: string): CachedTabEditorState | undefined {
  const entry = cache.get(tabId);
  if (!entry) return undefined;
  // Touch LRU order
  cache.delete(tabId);
  cache.set(tabId, entry);
  return entry;
}

export function setTabEditorState(tabId: string, state: EditorState, scrollTop: number): void {
  if (!tabId) return;
  if (cache.has(tabId)) cache.delete(tabId);
  cache.set(tabId, { state, scrollTop });
  if (cache.size > MAX_CACHED_TABS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

export function evictTabEditorState(tabId: string): void {
  cache.delete(tabId);
}
