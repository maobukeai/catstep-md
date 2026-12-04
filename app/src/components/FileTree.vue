<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  createDir,
  createFile,
  deletePath,
  dirExists,
  listDir,
  pathExists,
  readNote,
  renamePath,
} from '../lib/commands';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { useWorkspaceStore } from '../stores/workspace';
import { useRecentEditsStore } from '../stores/recentEdits';
import { useFiles } from '../composables/useFiles';
import { useDailyNotes } from '../composables/useDailyNotes';
import { useInbox } from '../composables/useInbox';
import { NOTE_TEMPLATES, type NoteTemplate } from '../lib/note-templates';
import { useInboxView } from '../composables/useInboxView';
import { useSettingsStore } from '../stores/settings';
import { useToastsStore } from '../stores/toasts';
import { useGithubSyncStore } from '../stores/githubSync';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { useTabsStore } from '../stores/tabs';
import { useTilesStore } from '../stores/tiles';
import { useGlobalSearch, type SearchHit } from '../composables/useGlobalSearch';
import { useDebouncedSearch } from '../composables/useDebouncedSearch';
import { literalFindPattern } from '../lib/plain-find';
import SearchSnippet from './SearchSnippet.vue';
import { useI18n } from '../i18n';
import { useViewport } from '../composables/useViewport';
import { isMobile, isMacOS } from '../lib/platform';
import { usePendingDeletes, isDeletePending, UNDO_WINDOW_MS } from '../composables/usePendingDeletes';
import { isSafPath, fromSafPath, toSafPath, safList, safCreate, safDelete, safRename, safMove } from '../lib/saf-fs';
import { pickFolder } from '../lib/user-pick';
import { applyNoteRead, migratedNotePath, notePathKey, noteVersion } from '../lib/note-document';
import { queueNotePaths } from '../lib/note-write-queue';
import { purgeRecoverySnapshot } from '../composables/useRecovery';
import { waitForNoteEditors } from '../lib/editor-flush';

interface Entry {
  name: string;
  path: string;
  is_dir: boolean;
}
interface Node extends Entry {
  expanded?: boolean;
  children?: Node[];
  loading?: boolean;
  /** True when the directory had more children than we serialized — surface
   *  a "+N more" hint instead of silently hiding files. */
  truncated?: boolean;
}

const workspace = useWorkspaceStore();
const recentEdits = useRecentEditsStore();
const files = useFiles();
const daily = useDailyNotes();
const inbox = useInbox();
const inboxView = useInboxView();
const settings = useSettingsStore();
const toasts = useToastsStore();
const ghSync = useGithubSyncStore();

/** v4.6.1 — Tolaria-parity "Copy Git URL": repository-backed blob URL for a
 *  file node, built from the linked remote + relative path (branch=main). */
async function copyGitUrl(node: Node) {
  const folder = workspace.currentFolder;
  const remote = ghSync.status?.remote_url ?? '';
  const m = remote.match(/(?:@|:\/\/)([^/:]+)[:/]([^/]+)\/(.+?)(?:\.git)?$/i);
  if (!folder || !m) {
    toasts.warning(t('explorer.copyGitUrlNoRepo'));
    return;
  }
  const [, host, owner, repo] = m;
  const sep = node.path.includes('\\') ? '\\' : '/';
  const folderNorm = folder.endsWith(sep) ? folder : folder + sep;
  const rel = node.path.slice(folderNorm.length).split('\\').join('/').split('/').map(encodeURIComponent).join('/');
  const blobSeg = /gitlab/i.test(host) ? '/-/blob/' : '/blob/';
  await writeText(`https://${host}/${owner}/${repo}${blobSeg}main/${rel}`);
  toasts.success(t('explorer.copyGitUrlDone'));
  closeCtx();
}

/** #120 — copy the node's absolute filesystem path (file OR folder). */
async function copyNodePath(node: Node) {
  await writeText(node.path);
  toasts.success(t('explorer.copyPathDone'));
  closeCtx();
}

/** #120 — copy the node's path relative to the workspace root, slash-normalised. */
async function copyNodeRelativePath(node: Node) {
  const folder = workspace.currentFolder;
  const sep = node.path.includes('\\') ? '\\' : '/';
  let rel = node.path;
  if (folder) {
    const folderNorm = folder.endsWith(sep) ? folder : folder + sep;
    if (node.path.startsWith(folderNorm)) rel = node.path.slice(folderNorm.length);
  }
  await writeText(rel.split('\\').join('/'));
  toasts.success(t('explorer.copyRelPathDone'));
  closeCtx();
}
const tabs = useTabsStore();
const { t } = useI18n();
const { isNarrow } = useViewport();
const pendingDeletes = usePendingDeletes();

function closeDrawer() {
  window.dispatchEvent(new CustomEvent('solomd:close-drawer'));
}

const templateMenuOpen = ref(false);
const starredExpanded = ref(true);

function closeTemplateMenu() {
  templateMenuOpen.value = false;
}

function toggleTemplateMenu() {
  closeSwitcher();
  closeCtx();
  templateMenuOpen.value = !templateMenuOpen.value;
}

async function onOpenDailyToday() {
  closeTemplateMenu();
  if (isNarrow.value) closeDrawer();
  await daily.openTodayNote();
}

function onPickTemplate(tpl: NoteTemplate) {
  closeTemplateMenu();
  window.dispatchEvent(
    new CustomEvent('solomd:menu-action', { detail: `note.fromTemplate:${tpl.id}` }),
  );
  if (isNarrow.value) closeDrawer();
}

function starredFileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function isStarredPathActive(path: string): boolean {
  const active = tabs.activeTab?.filePath;
  return !!active && notePathKey(active) === notePathKey(path);
}

async function onOpenStarredFile(path: string) {
  if (isNarrow.value) closeDrawer();
  await files.openPath(path);
}

function toggleStarPath(path: string) {
  const added = workspace.toggleStar(path);
  toasts.success(t(added ? 'explorer.starredToast' : 'explorer.unstarredToast'));
}

function toggleNodeStar(node: Node) {
  closeCtx();
  toggleStarPath(node.path);
}

const root = ref<Node | null>(null);
/** Root <aside> element — scoping DOM queries (reveal scroll) to this tree. */
const treeEl = ref<HTMLElement | null>(null);
const search = useGlobalSearch();
const tiles = useTilesStore();

const searchQuery = ref('');
const searchMode = ref<'name' | 'content'>('name');
const filterInputRef = ref<HTMLInputElement | null>(null);
const { result, loading: searchLoading } = useDebouncedSearch(() => {
  const q = searchQuery.value.trim();
  const folder = workspace.currentFolder;
  return searchMode.value === 'content' && folder && q ? () => search.search(q, folder) : null;
});
const hits = computed(() => result.value?.hits ?? []);
const snippetPattern = computed(() => literalFindPattern(searchQuery.value.trim(), false));
const selectedHitIdx = ref(0);
watch(result, () => { selectedHitIdx.value = 0; });
const preSearchExpanded = ref<Set<string> | null>(null);

function saveCurrentExpanded() {
  const set = new Set<string>();
  function walk(n: Node | null | undefined) {
    if (!n) return;
    if (n.is_dir && n.expanded) set.add(n.path);
    n.children?.forEach(walk);
  }
  walk(root.value);
  preSearchExpanded.value = set;
}

function restoreSavedExpanded() {
  if (!preSearchExpanded.value) return;
  const saved = preSearchExpanded.value;
  function walk(n: Node | null | undefined) {
    if (!n) return;
    if (n.is_dir) {
      n.expanded = saved.has(n.path);
    }
    n.children?.forEach(walk);
  }
  walk(root.value);
  preSearchExpanded.value = null;
}

const matchingInfo = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q || searchMode.value !== 'name') {
    return { matchingPaths: null as Set<string> | null, matchCount: 0 };
  }
  const matchingSet = new Set<string>();
  let count = 0;

  function checkNode(n: Node): boolean {
    const isSelfMatch = n.name.toLowerCase().includes(q);
    let hasChildMatch = false;

    if (n.is_dir && n.children) {
      for (const child of n.children) {
        if (checkNode(child)) {
          hasChildMatch = true;
        }
      }
    }

    if (isSelfMatch || hasChildMatch) {
      matchingSet.add(n.path);
      if (!n.is_dir && isSelfMatch) {
        count++;
      }
      return true;
    }
    return false;
  }

  if (root.value && root.value.children) {
    for (const c of root.value.children) {
      checkNode(c);
    }
  }

  return { matchingPaths: matchingSet, matchCount: count };
});

const matchingPaths = computed(() => matchingInfo.value.matchingPaths);
const matchCount = computed(() => matchingInfo.value.matchCount);

watch(
  [searchQuery, searchMode],
  ([q, mode], [oldQ]) => {
    if (mode === 'name') {
      const query = q.trim();
      if (query) {
        if (!preSearchExpanded.value) {
          saveCurrentExpanded();
        }
        const set = matchingPaths.value;
        if (set && root.value) {
          function expandMatches(n: Node) {
            if (n.is_dir && set?.has(n.path)) {
              n.expanded = true;
            }
            n.children?.forEach(expandMatches);
          }
          expandMatches(root.value);
        }
      } else if (oldQ && oldQ.trim()) {
        restoreSavedExpanded();
      }
    }
  },
);

const groupedContentHits = computed(() => {
  const map = new Map<string, SearchHit[]>();
  for (const h of hits.value) {
    if (!map.has(h.file)) map.set(h.file, []);
    map.get(h.file)!.push(h);
  }
  return Array.from(map.entries());
});

async function openSearchHit(hit: SearchHit) {
  try {
    window.dispatchEvent(new CustomEvent('solomd:close-drawer'));
    await files.openPath(hit.file, { bypassNewWindow: true });
    await nextTick();
    if (tabs.activeTab?.filePath && notePathKey(tabs.activeTab.filePath) === notePathKey(hit.file)) {
      window.dispatchEvent(
        new CustomEvent('solomd:outline-goto', {
          detail: { line: hit.line, paneId: tiles.focusedPaneId },
        }),
      );
    }
  } catch (e) {
    console.error('FileTree: openSearchHit failed', e);
  }
}

async function onOpenFileFromTree(file: string) {
  window.dispatchEvent(new CustomEvent('solomd:close-drawer'));
  await files.openPath(file);
}

function shortFilePath(p: string) {
  const folder = workspace.currentFolder;
  if (folder && p.startsWith(folder)) {
    return p.slice(folder.length).replace(/^[\\/]/, '');
  }
  return p.split(/[\\/]/).slice(-2).join('/');
}

function clearSearch() {
  searchQuery.value = '';
  restoreSavedExpanded();
}

function setSearchMode(mode: 'name' | 'content') {
  if (searchMode.value === mode) return;
  searchMode.value = mode;
}

function onSearchInputKeydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    clearSearch();
    filterInputRef.value?.blur();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (searchMode.value === 'name') {
      if (matchCount.value === 0 && searchQuery.value.trim()) {
        setSearchMode('content');
      } else if (matchingPaths.value && root.value) {
        let firstFile: Node | null = null;
        function findFirst(n: Node) {
          if (firstFile) return;
          if (!n.is_dir && matchingPaths.value?.has(n.path)) {
            firstFile = n;
            return;
          }
          n.children?.forEach(findFirst);
        }
        findFirst(root.value);
        if (firstFile) {
          window.dispatchEvent(new CustomEvent('solomd:close-drawer'));
          void files.openPath((firstFile as Node).path);
        }
      }
    } else if (searchMode.value === 'content') {
      if (hits.value.length > 0) {
        const hit = hits.value[selectedHitIdx.value] || hits.value[0];
        if (hit) void openSearchHit(hit);
      }
    }
  } else if (searchMode.value === 'content') {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedHitIdx.value = Math.min(selectedHitIdx.value + 1, hits.value.length - 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedHitIdx.value = Math.max(selectedHitIdx.value - 1, 0);
    }
  }
}

function onFocusFileSearch() {
  nextTick(() => {
    filterInputRef.value?.focus();
    filterInputRef.value?.select();
  });
}

onMounted(() => {
  window.addEventListener('solomd:focus-file-search', onFocusFileSearch);
  window.addEventListener('solomd:reveal-in-file-tree', onRevealRequest);
});

onBeforeUnmount(() => {
  window.removeEventListener('solomd:focus-file-search', onFocusFileSearch);
  window.removeEventListener('solomd:reveal-in-file-tree', onRevealRequest);
  if (revealFlashTimer) clearTimeout(revealFlashTimer);
});

// v2.4 inbox filter — when on, the FileTreeNode subtree below prunes
// non-inbox files (and dirs whose subtree contains no inbox docs).
const showInboxOnly = computed(() => inbox.filterMode.value);

/** Sentinel emitted by the Rust backend when it truncated a huge dir
 * past the 10,000-entry hard cap. We surface it as a dedicated UI
 * row instead of rendering it as a fake file. */
const TRUNCATED_SENTINEL = '__solomd_truncated__';

/** True when the workspace folder itself is gone (moved, deleted, unmounted
 *  drive). Distinct from "empty": an empty tree under the folder's own name is
 *  indistinguishable from data loss, which is how it read before. */
const rootMissing = ref(false);

async function loadDir(path: string): Promise<{ children: Node[]; truncated: boolean }> {
  try {
    // #148 — SAF vault: list children via ContentResolver, not std::fs.
    if (isSafPath(path) && workspace.safTreeUri) {
      const safChildren = await safList(workspace.safTreeUri, fromSafPath(path));
      // A delete still inside its undo window is presented as done — the file
      // is on disk for a few more seconds but the user has been told it is gone.
      return {
        children: (safChildren as Node[]).filter((c) => !isDeletePending(c.path)),
        truncated: false,
      };
    }
    const entries = await listDir(path);
    let truncated = false;
    const filtered: Node[] = [];
    for (const e of entries) {
      if (e.name === TRUNCATED_SENTINEL && !e.is_dir && e.path === '') {
        truncated = true;
        continue;
      }
      if (isDeletePending(e.path)) continue;
      filtered.push({ ...e });
    }
    // A successful listing clears the "folder is gone" state, so putting the
    // folder back (or reconnecting the drive) recovers on the next refresh
    // rather than needing the workspace re-picked.
    if (path === workspace.currentFolder) rootMissing.value = false;
    return { children: filtered, truncated };
  } catch (e) {
    console.error('list_dir failed', e);
    if (import.meta.env.DEV && typeof window !== 'undefined' && !(window as any).__TAURI_INTERNALS__) {
      const demoChildren: Node[] = [
        {
          name: '3D建模',
          path: `${path}/3D建模`,
          is_dir: true,
          expanded: true,
          children: [
            { name: 'Blender 进阶与实战技巧.md', path: `${path}/3D建模/Blender 进阶与实战技巧.md`, is_dir: false },
            { name: 'LowPoly 场景建模.md', path: `${path}/3D建模/LowPoly 场景建模.md`, is_dir: false },
          ],
        },
        { name: '_assets', path: `${path}/_assets`, is_dir: true, expanded: false },
        { name: 'inbox', path: `${path}/inbox`, is_dir: true, expanded: false },
        { name: '待整理速记.md', path: `${path}/待整理速记.md`, is_dir: false },
        { name: 'Blender 进阶与实战技巧.md', path: `${path}/Blender 进阶与实战技巧.md`, is_dir: false },
        { name: 'Vue3 与 Vite 性能调优指南.md', path: `${path}/Vue3 与 Vite 性能调优指南.md`, is_dir: false },
      ];
      return { children: demoChildren, truncated: false };
    }
    // Only the root's disappearance is worth a special state; a subfolder that
    // vanished mid-expand just lists as empty.
    if (path === workspace.currentFolder) {
      try {
        rootMissing.value = !(await dirExists(path));
      } catch {
        rootMissing.value = false;
      }
    }
    return { children: [], truncated: false };
  }
}

async function refreshRoot() {
  if (!workspace.currentFolder) {
    root.value = null;
    return;
  }
  const path = workspace.currentFolder;
  rootMissing.value = false;
  root.value = {
    name: isSafPath(path) ? workspace.safName ?? 'Vault' : path.split(/[\\/]/).pop() ?? path,
    path,
    is_dir: true,
    expanded: true,
    loading: true,
  };
  const { children, truncated } = await loadDir(path);
  // If a newer setFolder fired during the await, root.value now points at a
  // different node — discarding our stale result is correct. Same v2.3.1
  // pattern that fixed FileTree-stuck-on-Loading.
  if (root.value && root.value.path === path) {
    root.value.children = children;
    root.value.truncated = truncated;
    root.value.loading = false;
  }
}

async function toggle(node: Node) {
  if (!node.is_dir) {
    window.dispatchEvent(new CustomEvent('solomd:close-drawer'));
    await files.openPath(node.path);
    return;
  }
  if (node.expanded) {
    node.expanded = false;
    return;
  }
  if (!node.children) {
    node.loading = true;
    const { children, truncated } = await loadDir(node.path);
    node.children = children;
    node.truncated = truncated;
    node.loading = false;
  }
  node.expanded = true;
}

watch(
  () => workspace.currentFolder,
  () => {
    // Leaving the folder ends the undo offer — the toast is about to be out of
    // sight, and a timer that fires against another workspace is a trap.
    void pendingDeletes.flushAll();
    void refreshRoot();
  },
  { immediate: true },
);

// ---------------------------------------------------------------------------
// v3.0: auto-refresh on save / pull / external-change
// ---------------------------------------------------------------------------

let refreshDebounce: ReturnType<typeof setTimeout> | null = null;
function scheduleRefresh() {
  if (refreshDebounce) clearTimeout(refreshDebounce);
  refreshDebounce = setTimeout(() => {
    refreshDebounce = null;
    void refreshTreePreservingExpansion();
  }, 250);
}

async function refreshTreePreservingExpansion() {
  if (!workspace.currentFolder) return;
  const expanded = new Set<string>();
  function walk(n: Node | null | undefined) {
    if (!n) return;
    if (n.is_dir && n.expanded) expanded.add(n.path);
    n.children?.forEach(walk);
  }
  walk(root.value);
  const path = workspace.currentFolder;
  const { children, truncated } = await loadDir(path);
  async function rehydrate(nodes: Node[]) {
    for (const n of nodes) {
      if (n.is_dir && expanded.has(n.path)) {
        const sub = await loadDir(n.path);
        n.children = sub.children;
        n.truncated = sub.truncated;
        n.expanded = true;
        await rehydrate(sub.children);
      }
    }
  }
  await rehydrate(children);
  if (root.value) {
    root.value.children = children;
    root.value.truncated = truncated;
    root.value.loading = false;
  }
}

function onSaved() { scheduleRefresh(); }
function onRemotePulled() { scheduleRefresh(); }

let unlistenIndex: UnlistenFn | null = null;
let unlistenCapture: UnlistenFn | null = null;
/** Closing the window while a delete is pending: run it. The user asked for
 *  the delete and saw it happen; having the file reappear on next launch would
 *  be the surprise, not the safety. Best-effort — the IPC may not land. */
function onBeforeUnload() {
  void pendingDeletes.flushAll();
}

onMounted(async () => {
  window.addEventListener('solomd:saved', onSaved as EventListener);
  window.addEventListener('solomd:remote-pulled', onRemotePulled as EventListener);
  window.addEventListener('beforeunload', onBeforeUnload);
  try {
    unlistenIndex = await listen('solomd://index-updated', () => scheduleRefresh());
  } catch {}
  try {
    // A quick capture writes straight to disk from Rust; without this the new
    // Inbox note is invisible until something else happens to refresh.
    unlistenCapture = await listen('solomd://capture-written', () => scheduleRefresh());
  } catch {}
});
onBeforeUnmount(() => {
  window.removeEventListener('solomd:saved', onSaved as EventListener);
  window.removeEventListener('solomd:remote-pulled', onRemotePulled as EventListener);
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (unlistenIndex) unlistenIndex();
  if (unlistenCapture) unlistenCapture();
  if (refreshDebounce) clearTimeout(refreshDebounce);
});

// ---------------------------------------------------------------------------
// v3.0: right-click context menu + inline new / rename
// ---------------------------------------------------------------------------

interface CtxMenu {
  x: number;
  y: number;
  /** null = clicked the workspace root (no node) */
  node: Node | null;
}
const ctx = ref<CtxMenu | null>(null);
const ctxMenuRef = ref<HTMLDivElement | null>(null);
const ctxFocusedIndex = ref(-1);
const isMac = isMacOS();

interface InlineEdit {
  /** 'new-file' / 'new-dir' / 'rename' */
  kind: 'new-file' | 'new-dir' | 'rename';
  /** For "new", this is the parent dir; for rename, the target's parent. */
  parent: string;
  /** For rename only — the original full path. */
  original?: string;
  /** Editable name (defaults to a sensible placeholder). */
  name: string;
}
const editing = ref<InlineEdit | null>(null);
const editInput = ref<HTMLInputElement | null>(null);

function clampCtxPosition(rawX: number, rawY: number, menuWidth: number, menuHeight: number) {
  const pad = 10;
  const maxX = Math.max(pad, window.innerWidth - menuWidth - pad);
  const maxY = Math.max(pad, window.innerHeight - menuHeight - pad);
  return {
    x: Math.min(Math.max(pad, rawX), maxX),
    y: Math.min(Math.max(pad, rawY), maxY),
  };
}

function openCtxAt(clientX: number, clientY: number, node: Node | null) {
  ctxFocusedIndex.value = -1;
  const coarse = isNarrow.value || (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches);
  const estWidth = coarse ? 220 : 205;
  const estHeight = coarse ? 340 : 290;
  const pos = clampCtxPosition(clientX, clientY, estWidth, estHeight);
  ctx.value = { x: pos.x, y: pos.y, node };
  void nextTick(() => {
    const el = ctxMenuRef.value;
    if (el && ctx.value) {
      const rect = el.getBoundingClientRect();
      const refined = clampCtxPosition(clientX, clientY, rect.width || estWidth, rect.height || estHeight);
      ctx.value = { ...ctx.value, x: refined.x, y: refined.y };
      el.focus();
    }
  });
}

function openCtx(e: MouseEvent, node: Node | null) {
  e.preventDefault();
  e.stopPropagation();
  let x = e.clientX;
  let y = e.clientY;
  // When opened via row action button or keyboard, anchor neatly to the trigger element
  const target = e.currentTarget as HTMLElement | null;
  if (target?.classList?.contains('ftree__row-more')) {
    if (ctx.value && node && ctx.value.node?.path === node.path) {
      closeCtx();
      return;
    }
    const rect = target.getBoundingClientRect();
    x = rect.right - 205;
    y = rect.bottom + 4;
  } else if (x === 0 && y === 0 && target) {
    const rect = target.getBoundingClientRect();
    x = rect.left + 12;
    y = rect.bottom + 4;
  }
  openCtxAt(x, y, node);
}
function closeCtx() {
  ctx.value = null;
  ctxFocusedIndex.value = -1;
}

async function startNewFile(parent: string) {
  closeCtx();
  editing.value = { kind: 'new-file', parent, name: 'untitled.md' };
  await nextTick();
  // Select just the basename (not the .md) so a single keystroke replaces
  // the placeholder, Finder-style.
  const el = editInput.value;
  if (el) {
    el.focus();
    const dot = el.value.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
  }
}

async function startNewFolder(parent: string) {
  closeCtx();
  editing.value = { kind: 'new-dir', parent, name: 'New Folder' };
  await nextTick();
  const el = editInput.value;
  if (el) {
    el.focus();
    el.select();
  }
}

async function startRename(node: Node) {
  closeCtx();
  const parent = node.path.replace(/[\\/][^\\/]+$/, '');
  editing.value = {
    kind: 'rename',
    parent,
    original: node.path,
    name: node.name,
  };
  await nextTick();
  const el = editInput.value;
  if (el) {
    el.focus();
    const dot = el.value.lastIndexOf('.');
    el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
  }
}

function joinPath(parent: string, name: string): string {
  const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  return parent.endsWith(sep) ? parent + name : parent + sep + name;
}

async function commitEdit() {
  const e = editing.value;
  if (!e) return;
  const name = e.name.trim();
  if (!name) {
    editing.value = null;
    return;
  }
  try {
    if (e.kind === 'new-file') {
      // Default to .md when the user didn't type an extension — we only
      // edit md/txt anyway, so this is the right bias.
      const finalName = /\.[a-z0-9]+$/i.test(name) ? name : `${name}.md`;
      // #148 — SAF vault: create the file via ContentResolver and open its
      // content-URI, not a std::fs path.
      if (isSafPath(e.parent) && workspace.safTreeUri) {
        const { toSafPath } = await import('../lib/saf-fs');
        const newDocId = await safCreate(workspace.safTreeUri, fromSafPath(e.parent), finalName);
        editing.value = null;
        scheduleRefresh();
        await files.openPath(toSafPath(newDocId), { bypassNewWindow: true });
        return;
      }
      const target = joinPath(e.parent, finalName);
      // A pending delete on this exact path would fire later and take the new
      // file with it. Commit it now so the two never race.
      await pendingDeletes.flushUnder(target);
      await createFile(target);
      scheduleRefresh();
      await files.openPath(target, { bypassNewWindow: true });
    } else if (e.kind === 'new-dir') {
      await pendingDeletes.flushUnder(joinPath(e.parent, name));
      await createDir(joinPath(e.parent, name));
      scheduleRefresh();
    } else if (e.kind === 'rename' && e.original) {
      const target = joinPath(e.parent, name);
      if (target === e.original) {
        return;
      }
      await pendingDeletes.flushUnder(target);
      // #148 / C03 — SAF vault: rename via ContentResolver. fs_rename would
      // answer "source missing" (a `saf:` id is not a filesystem path), and
      // providers may REISSUE the documentId on rename — repoint tabs to the
      // RETURNED id, not a re-joined path.
      if (isSafPath(e.original) && workspace.safTreeUri) {
        const original = e.original;
        const treeUri = workspace.safTreeUri;
        const newPath = await moveSafPath(original, target, async () =>
          toSafPath(await safRename(treeUri, fromSafPath(original), name)));
        scheduleRefresh();
        migrateRecentPaths(original, newPath);
        return;
      }
      // C19 — same localized clash guard as performMove: an inline rename
      // onto an existing sibling name used to surface as the raw
      // "target already exists: ..." error. (A rename that only changes the
      // letter case keeps today's behavior: the exists() probe and
      // fs_rename's own guard agree on case-insensitive filesystems.)
      if (await pathExists(target)) {
        toasts.warning(t('explorer.moveNameConflict', { name }));
        return;
      }
      await moveLocalPath(e.original, target);
      scheduleRefresh();
      migrateRecentPaths(e.original, target);
    }
  } catch (err) {
    toasts.error(String(err));
  } finally {
    editing.value = null;
  }
}

function cancelEdit() {
  editing.value = null;
}

// CJK / IME guard for the rename / new-file inline input. Mirrors the pattern
// used by AgentPanel.vue::onKeydown — while the user is mid-composition (e.g.
// typing pinyin and pressing Enter to commit an IME candidate), `isComposing`
// is true (or `keyCode === 229` on older engines) and the Enter belongs to
// the IME, not to us. Treating it as "commit" would rename/create the file
// before the candidate is inserted.
function onRenameKey(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    void commitEdit();
  }
}

/** C20 — drop a deleted path (and, for folders, every tracked entry under
 *  it) from both ⌘P indexes — the workspace MRU (recentFiles) and the MFU
 *  counts (recentEdits). Without this the quick switcher keeps offering dead
 *  paths; picking one errors with "Failed to open file". Only call after the
 *  delete actually took effect. */
function forgetRecentPaths(path: string, isDir: boolean) {
  workspace.removeRecent(path);
  workspace.removeStarred(path);
  recentEdits.forget(path);
  if (!isDir) return;
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  const prefix = path.endsWith(sep) ? path : path + sep;
  // Copy before mutating: removeRecent rewrites the array each call.
  for (const p of [...workspace.recentFiles]) {
    if (p.startsWith(prefix)) workspace.removeRecent(p);
  }
  for (const p of Object.keys(recentEdits.counts)) {
    if (p.startsWith(prefix)) recentEdits.forget(p);
  }
}

async function deleteNode(node: Node) {
  closeCtx();
  // #112 — desktop deletes now go to the OS trash (recoverable); mobile has
  // no user-visible trash, so keep the permanent-delete wording there.
  const suffix = isMobile()
    ? t('explorer.deleteIrreversible')
    : t('explorer.deleteTrashSuffix');
  const ok = window.confirm(
    node.is_dir
      ? t('explorer.deleteFolderConfirm', { name: node.name, suffix })
      : t('explorer.deleteFileConfirm', { name: node.name, suffix }),
  );
  if (!ok) return;

  // The delete is held for a few seconds so the toast can offer Undo. The
  // file is untouched until then; the tree hides it in the meantime.
  const path = node.path;
  const name = node.name;
  await pendingDeletes.schedule({
    path,
    name,
    isDir: !!node.is_dir,
    delayMs: UNDO_WINDOW_MS,
    commit: async () => {
      try {
        // #148 / C03 — SAF vault: delete through ContentResolver. std::fs can
        // never see a `saf:` document id (Path::exists() is always false), so
        // deletePath() would resolve idempotently WITHOUT deleting anything
        // while the toast claims success — and the file "revived" on refresh.
        if (isSafPath(path) && workspace.safTreeUri) {
          await safDelete(workspace.safTreeUri, fromSafPath(path));
        } else {
          // C15 — fs_delete reports whether the trash actually took the file.
          // A `false` means it fell back to a PERMANENT delete (no trash
          // support on that filesystem): the confirm dialog above promised
          // the Trash / Recycle Bin, so own up instead of letting the promise
          // stand. (Mobile has no trash and its confirm already said
          // "cannot be undone" — no broken promise there. The success toast's
          // undo offer has expired by the time this deferred commit runs, so
          // the warning replaces it; there is no undo button left to hide.)
          const movedToTrash = await deletePath(path);
          if (!movedToTrash && !isMobile()) {
            toasts.warning(t('explorer.deleteNotInTrash', { name }));
          }
        }
        // C20 — only once the delete took effect (a throw above leaves the
        // file on disk, so its recent entries must survive).
        forgetRecentPaths(path, !!node.is_dir);
      } catch (e) {
        toasts.error(t('explorer.deleteFailed', { error: String(e) }));
      }
      scheduleRefresh();
    },
  });
  scheduleRefresh();
  toasts.push(t('explorer.deleted', { name }), 'success', UNDO_WINDOW_MS, () => {
    if (!pendingDeletes.undo(path)) return;
    scheduleRefresh();
    toasts.info(t('explorer.deleteUndone', { name }));
  }, { actionLabel: t('explorer.undo') });
}

// ---------------------------------------------------------------------------
// S13 — move a node into another folder (context menu "Move to…" + drag)
// ---------------------------------------------------------------------------

/** v4.3.5 — if the moved/renamed file is open in a tab, point the tab at the
 *  new path and (when content might have changed on disk via the per-file
 *  `.assets/` link rewrite) reload from disk for clean tabs. Dirty tabs keep
 *  their in-memory content; user resolves on save.
 *
 *  #91 fix: the dirty check has to run BEFORE we call markSaved — markSaved
 *  sets savedContent = content as part of its bookkeeping, so the comparison
 *  was always true and dirty tabs lost their in-memory edits to whatever was
 *  on disk. Snapshot first, reload only if it was already clean. */
/** C20 — a move/rename must not orphan its ⌘P entries: carry the recent-file
 *  MRU slot and the MFU edit count from the old path onto the new one, so the
 *  quick switcher keeps tracking the file instead of offering a dead path. */
function migrateRecentPaths(from: string, to: string) {
  workspace.migrateStarred(from, to);
  const paths = new Set([...workspace.recentFiles, ...Object.keys(recentEdits.counts)]);
  for (const path of paths) {
    const target = migratedNotePath(path, from, to);
    if (!target) continue;
    workspace.migrateRecent(path, target);
    recentEdits.migratePath(path, target);
  }
}

async function repointOpenTabs(original: string, target: string) {
  await waitForNoteEditors();
  for (const tab of [...tabs.tabs]) {
    const oldPath = tab.filePath;
    const nextPath = oldPath && migratedNotePath(oldPath, original, target);
    if (!oldPath || !nextPath) continue;
    const wasClean = tab.content === tab.savedContent;
    void purgeRecoverySnapshot(oldPath);
    tabs.renamePath(tab.id, nextPath);
    if (wasClean) {
      const version = noteVersion(tab);
      try {
        const read = isSafPath(nextPath) && workspace.safTreeUri
          ? await import('../lib/saf-fs').then(({ safRead }) => safRead(workspace.safTreeUri!, fromSafPath(nextPath)))
          : await readNote(nextPath);
        await waitForNoteEditors(tab.id);
        applyNoteRead(tabs.tabs.find((item) => item.id === tab.id), version, read);
      } catch (error) { console.warn('[FileTree.move] tab refresh failed', error); }
    }
  }
}

async function moveLocalPath(original: string, target: string) {
  await waitForNoteEditors();
  const affected = tabs.tabs.flatMap((tab) => {
    const next = tab.filePath && migratedNotePath(tab.filePath, original, target);
    return next ? [tab.filePath!, next] : [];
  });
  await queueNotePaths([original, target, ...affected], async () => {
    await renamePath(original, target);
    await repointOpenTabs(original, target);
  });
}

async function moveSafPath(original: string, target: string, move: () => Promise<string>): Promise<string> {
  await waitForNoteEditors();
  const affected = tabs.tabs.flatMap((tab) => {
    const next = tab.filePath && migratedNotePath(tab.filePath, original, target);
    return next ? [tab.filePath!, next] : [];
  });
  return queueNotePaths([original, target, ...affected], async () => {
    const nextPath = await move();
    await repointOpenTabs(original, nextPath);
    return nextPath;
  });
}

/** Would moving `node` into `targetDir` be a no-op or an illegal self-move?
 *  Kept in front-end so the user gets a precise hint instead of a raw
 *  "rename failed" from the backend (which only knows "target exists"). */
function checkMoveTarget(node: Node, targetDir: string): 'ok' | 'same' | 'self' | 'descendant' {
  const sep = node.path.includes('\\') && !node.path.includes('/') ? '\\' : '/';
  const dir = targetDir.endsWith(sep) ? targetDir.slice(0, -sep.length) : targetDir;
  if (dir === node.path) return 'self';
  if (node.is_dir && dir.startsWith(node.path + sep)) return 'descendant';
  const parent = node.path.replace(/[\\/][^\\/]+$/, '');
  if (dir === parent) return 'same';
  return 'ok';
}

/** Shared tail of both move entries (menu + drag): validate, fs_rename
 *  (which also follows along the per-file `.assets/` folder and rewrites
 *  body links — commands.rs), keep expansion on refresh, repoint open tabs. */
async function performMove(node: Node, targetDir: string) {
  const check = checkMoveTarget(node, targetDir);
  if (check === 'same') {
    toasts.info(t('explorer.moveSamePlace', { name: node.name }));
    return;
  }
  if (check === 'self' || check === 'descendant') {
    toasts.warning(t('explorer.moveIntoSelf'));
    return;
  }
  const target = joinPath(targetDir, node.name);
  try {
    // A pending delete under the destination would fire later and take the
    // freshly moved file with it — same race the inline new-file guards.
    await pendingDeletes.flushUnder(target);
    // #148 / C03 — SAF vault: move through ContentResolver's moveDocument
    // (API 24+). Both endpoints must be `saf:` documents of the SAME tree;
    // a real path can never name a SAF document, so fail it with the truth
    // instead of fs_rename's misleading "source missing".
    if (isSafPath(node.path) && workspace.safTreeUri) {
      if (!isSafPath(targetDir)) {
        toasts.error(t('explorer.moveNotSaf'));
        return;
      }
      const parent = node.path.replace(/[\\/][^\\/]+$/, '');
      const treeUri = workspace.safTreeUri;
      const newPath = await moveSafPath(node.path, target, async () => toSafPath(await safMove(
        treeUri, fromSafPath(node.path), fromSafPath(parent), fromSafPath(targetDir),
      )));
      scheduleRefresh();
      migrateRecentPaths(node.path, newPath);
      toasts.success(t('explorer.moved', { name: node.name }));
      return;
    }
    // C19 — pre-check the destination so a name clash surfaces as a
    // localized, actionable message instead of fs_rename's raw
    // "target already exists: C:\...". checkMoveTarget above only rules out
    // no-op / self / descendant moves; it can't see what's already in the
    // destination. (Race-safe: fs_rename still guards on its side.)
    if (await pathExists(target)) {
      toasts.warning(t('explorer.moveNameConflict', { name: node.name }));
      return;
    }
    await moveLocalPath(node.path, target);
    scheduleRefresh();
    migrateRecentPaths(node.path, target);
    toasts.success(t('explorer.moved', { name: node.name }));
  } catch (err) {
    toasts.error(String(err));
  }
}

/** Context-menu entry: pick a destination folder in the system dialog
 *  (user-pick wrapper so the backend path guard registers the choice),
 *  then move via fs_rename. */
async function startMoveTo(node: Node) {
  closeCtx();
  // #148 / C03 — SAF vault: the system folder dialog hands back REAL
  // filesystem paths, which a `saf:` document can never be moved into
  // (moveDocument only works between documents of the same tree). The menu
  // item is hidden for SAF nodes; this guard is the belt to that braces.
  if (isSafPath(node.path)) {
    toasts.error(t('explorer.moveInsideSaf'));
    return;
  }
  const parent = node.path.replace(/[\\/][^\\/]+$/, '');
  let dir: string | null = null;
  try {
    dir = await pickFolder({
      title: t('explorer.moveToTitle'),
      defaultPath: parent || undefined,
    });
  } catch (err) {
    toasts.error(String(err));
    return;
  }
  if (!dir) return;
  await performMove(node, dir);
}

// Pointer-based drag-to-move, mirroring PaneTabBar's #86 pattern: we must NOT
// use the HTML5 Drag and Drop API — Tauri's native drag-drop handler
// (`dragDropEnabled`, needed for "drop a file from Explorer to open it")
// makes WebView2 swallow every in-page `draggable` drag on Windows. Pointer
// events bypass that interception. Touch pointers are ignored so mobile
// scrolling is never hijacked (touch drag simply isn't offered).
const DRAG_THRESHOLD = 6; // px of movement before a press counts as a drag

let dragPress: { x: number; y: number; node: Node } | null = null;
let dragActive = false;
// Set after a real drag so the trailing synthetic `click` doesn't toggle /
// open the node the user just dropped (same trick as PaneTabBar). Timestamped
// so a click that never follows (drag released outside the window) can't
// leave the suppressor latched and eat an unrelated later click.
let suppressClickUntil = 0;
const SUPPRESS_CLICK_MS = 400;

const dragNodePath = ref('');
const dropDirPath = ref('');

// Touch long-press context menu (never blocks vertical scroll)
const LONG_PRESS_MS = 520;
const LONG_PRESS_MOVE_PX = 8;
let longPressTimer: ReturnType<typeof setTimeout> | null = null;
let longPressStart: { x: number; y: number; node: Node } | null = null;

function cancelLongPress() {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
  longPressStart = null;
  window.removeEventListener('pointermove', onLongPressMove);
  window.removeEventListener('pointerup', cancelLongPress);
  window.removeEventListener('pointercancel', cancelLongPress);
  window.removeEventListener('scroll', cancelLongPress, true);
}

function onLongPressMove(e: PointerEvent) {
  if (!longPressStart) return;
  const dx = e.clientX - longPressStart.x;
  const dy = e.clientY - longPressStart.y;
  if (dx * dx + dy * dy > LONG_PRESS_MOVE_PX * LONG_PRESS_MOVE_PX) {
    cancelLongPress();
  }
}

function onNodeDragDown(e: PointerEvent, node: Node) {
  const target = e.target as HTMLElement | null;
  if (target?.closest('.ftree__row-more')) return;

  if (e.pointerType === 'touch' || e.pointerType === 'pen') {
    cancelLongPress();
    longPressStart = { x: e.clientX, y: e.clientY, node };
    window.addEventListener('pointermove', onLongPressMove, { passive: true });
    window.addEventListener('pointerup', cancelLongPress, { passive: true });
    window.addEventListener('pointercancel', cancelLongPress, { passive: true });
    window.addEventListener('scroll', cancelLongPress, true);
    longPressTimer = setTimeout(() => {
      const start = longPressStart;
      cancelLongPress();
      if (!start) return;
      suppressClickUntil = Date.now() + SUPPRESS_CLICK_MS;
      try {
        navigator.vibrate?.(12);
      } catch {}
      openCtxAt(start.x, start.y, start.node);
    }, LONG_PRESS_MS);
    return;
  }

  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  dragPress = { x: e.clientX, y: e.clientY, node };
  dragActive = false;
  window.addEventListener('pointermove', onDragPointerMove);
  window.addEventListener('pointerup', onDragPointerUp);
  window.addEventListener('pointercancel', onDragPointerCancel);
}

function onDragPointerMove(e: PointerEvent) {
  if (!dragPress) return;
  if (!dragActive) {
    const dx = e.clientX - dragPress.x;
    const dy = e.clientY - dragPress.y;
    if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
    dragActive = true;
    dragNodePath.value = dragPress.node.path;
  }
  // Hit-test whatever directory row (or the workspace root button) sits
  // under the cursor; rows advertise themselves via [data-drop-dir].
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const dirEl = el?.closest('[data-drop-dir]');
  dropDirPath.value = dirEl?.getAttribute('data-drop-dir') ?? '';
}

function onDragPointerUp() {
  const press = dragPress;
  const wasActive = dragActive;
  const target = dropDirPath.value;
  cleanupDragState();
  if (!press || !wasActive) return;
  // Swallow the click that follows pointerup so the drop doesn't also
  // open the file / collapse the folder / pop the workspace switcher.
  suppressClickUntil = Date.now() + SUPPRESS_CLICK_MS;
  if (target) void performMove(press.node, target);
}

function onDragPointerCancel() {
  cleanupDragState();
}

function cleanupDragState() {
  dragPress = null;
  dragActive = false;
  dragNodePath.value = '';
  dropDirPath.value = '';
  window.removeEventListener('pointermove', onDragPointerMove);
  window.removeEventListener('pointerup', onDragPointerUp);
  window.removeEventListener('pointercancel', onDragPointerCancel);
}

function onCaptureClick(e: MouseEvent) {
  if (Date.now() >= suppressClickUntil) return;
  suppressClickUntil = 0;
  e.stopPropagation();
  e.preventDefault();
}

async function revealNode(node: Node) {
  closeCtx();
  try {
    await revealItemInDir(node.path);
  } catch (e) {
    console.warn('reveal failed', e);
  }
}

// ---------------------------------------------------------------------------
// C20 — reveal a path INSIDE the current tree (tab context menu "Reveal in
// File Tree" via PaneTabBar, and the revealInFileTreeOnOpen setting via
// useFiles.openPath; both arrive as `solomd:reveal-in-file-tree`). Expands
// the ancestor chain within the open root, scrolls the row into view and
// flashes a transient highlight. Deliberately never touches
// workspace.currentFolder: the old `setFolder(parent)` approach silently
// swapped the whole workspace whenever the file lived in a subfolder (tab
// session reset + recentFolders churn) and never actually located anything.
// ---------------------------------------------------------------------------

/** Transient highlight target; cleared by the flash timer below. */
const revealedPath = ref('');
let revealFlashTimer: ReturnType<typeof setTimeout> | null = null;

/** True when `path` lives inside the open root (separator-tolerant, same
 *  heuristic as joinPath/checkMoveTarget). */
function isInsideRoot(path: string): boolean {
  const r = root.value?.path;
  if (!r) return false;
  if (path === r) return true;
  const sep = r.includes('\\') && !r.includes('/') ? '\\' : '/';
  return path.startsWith(r.endsWith(sep) ? r : r + sep);
}

async function revealInTree(path: string): Promise<boolean> {
  const rootNode = root.value;
  if (!rootNode || !isInsideRoot(path)) return false;
  const rootPath = rootNode.path;
  const rel = path.slice(rootPath.length).replace(/^[\\/]+/, '');
  const parts = rel.split(/[\\/]/).filter(Boolean);
  if (parts.length === 0) return false;
  // Walk down the chain, lazily loading each level; every ancestor along the
  // way is expanded so the target row actually renders (the target itself is
  // only highlighted, like VSCode's reveal). root.value is swapped wholesale
  // by refreshRoot on a workspace switch — bail out if that happened
  // mid-await (same stale-guard as refreshRoot).
  let node = rootNode;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (node.is_dir && !node.children) {
      const { children, truncated } = await loadDir(node.path);
      if (root.value !== rootNode) return false;
      node.children = children;
      node.truncated = truncated;
    }
    const next = node.children?.find((c) => c.name === part);
    if (!next) return false;
    if (i < parts.length - 1) next.expanded = true;
    node = next;
  }
  // Flash + scroll into view once the newly expanded rows have rendered.
  if (revealFlashTimer) clearTimeout(revealFlashTimer);
  revealedPath.value = node.path;
  await nextTick();
  if (root.value !== rootNode || revealedPath.value !== node.path) return false;
  treeEl.value
    ?.querySelector<HTMLElement>(`[data-node-path="${CSS.escape(node.path)}"]`)
    ?.scrollIntoView({ block: 'nearest' });
  revealFlashTimer = setTimeout(() => {
    revealFlashTimer = null;
    revealedPath.value = '';
  }, 2400);
  return true;
}

function onRevealRequest(e: Event) {
  const path = (e as CustomEvent<{ path?: string }>).detail?.path;
  if (typeof path === 'string' && path) void revealInTree(path);
}

// v4.3.5 — workspace switcher dropdown state.
const switcherOpen = ref(false);

/** Recent folders rendered into the dropdown. Splits each path into the
 *  basename (display) and the parent dir (subtitle), so two folders named
 *  `notes/` from different drives are distinguishable. The current folder
 *  always appears at the top, even if it isn't yet in `recentFolders` —
 *  defends against the (rare) case where session restore set
 *  `currentFolder` without going through `setFolder`. */
const switcherList = computed(() => {
  const seen = new Set<string>();
  const out: Array<{ path: string; name: string; parent: string }> = [];
  const push = (p: string) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    const parts = p.split(/[\\/]/).filter(Boolean);
    const name = parts.length > 0 ? parts[parts.length - 1] : p;
    const parent = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
    out.push({ path: p, name, parent });
  };
  if (workspace.currentFolder) push(workspace.currentFolder);
  for (const p of workspace.recentFolders) push(p);
  return out;
});

function toggleSwitcher() {
  switcherOpen.value = !switcherOpen.value;
}
function closeSwitcher() {
  switcherOpen.value = false;
}
async function pickRecentFolder(path: string) {
  closeSwitcher();
  if (path === workspace.currentFolder) return;
  workspace.setFolder(path);
}
async function openFolderAndClose() {
  closeSwitcher();
  await files.openFolder();
}
/** #118 — close the current workspace folder (return to the no-folder state).
 *  `setFolder(null)` is already a supported "closed workspace" state; this just
 *  exposes it, since previously a folder once opened could never be closed. */
function closeFolder() {
  closeSwitcher();
  workspace.setFolder(null);
}

function getCtxActionButtons(): HTMLButtonElement[] {
  if (!ctxMenuRef.value) return [];
  return Array.from(ctxMenuRef.value.querySelectorAll<HTMLButtonElement>('.ftree__ctx-item:not([disabled])'));
}

// Close the context menu on any outside click / escape.
function onWindowPointerDown(e: PointerEvent) {
  if (templateMenuOpen.value) {
    const target = e.target as HTMLElement | null;
    if (!target?.closest('.ftree__tpl-popover') && !target?.closest('.ftree__quick-btn--tpl')) {
      closeTemplateMenu();
    }
  }
  if (switcherOpen.value) {
    const target = e.target as HTMLElement | null;
    if (!target?.closest('.ftree__switcher-menu') && !target?.closest('.ftree__switcher-btn')) {
      closeSwitcher();
    }
  }
  if (ctx.value) {
    const target = e.target as HTMLElement | null;
    if (!target?.closest('.ftree__ctx')) {
      closeCtx();
    }
  }
}

function onWindowKey(e: KeyboardEvent) {
  if (ctx.value) {
    const items = getCtxActionButtons();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeCtx();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length > 0) {
        ctxFocusedIndex.value = (ctxFocusedIndex.value + 1) % items.length;
        items[ctxFocusedIndex.value]?.focus();
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length > 0) {
        ctxFocusedIndex.value = (ctxFocusedIndex.value - 1 + items.length) % items.length;
        items[ctxFocusedIndex.value]?.focus();
      }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      if (ctxFocusedIndex.value >= 0 && items[ctxFocusedIndex.value]) {
        e.preventDefault();
        items[ctxFocusedIndex.value].click();
        return;
      }
    }
  }

  if (e.key === 'Escape') {
    closeCtx();
    closeSwitcher();
    closeTemplateMenu();
    if (editing.value) editing.value = null;
  }
}

onMounted(() => {
  window.addEventListener('pointerdown', onWindowPointerDown);
  window.addEventListener('keydown', onWindowKey);
  window.addEventListener('click', onCaptureClick, true);
  nextTick(() => {
    syncModePill(false);
    lastActiveFilePath = tabs.activeTab?.filePath || '';
    syncFileSlider(false);
  });
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onWindowPointerDown);
  window.removeEventListener('keydown', onWindowKey);
  window.removeEventListener('click', onCaptureClick, true);
  cleanupDragState();
  cancelLongPress();
  if (modePillTimer) clearTimeout(modePillTimer);
  if (fileDotTimer) clearTimeout(fileDotTimer);
  if (fileSyncRaf) cancelAnimationFrame(fileSyncRaf);
  modeResizeObserver?.disconnect();
  fileResizeObserver?.disconnect();
  fileMutationObserver?.disconnect();
});

// ---------------------------------------------------------------------------
// Scheme 1 — Jelly Droplet Sliding Motion for Mode Toggle + Active File Row
// ---------------------------------------------------------------------------
const modeToggleRef = ref<HTMLElement | null>(null);
const modeBtnNameRef = ref<HTMLButtonElement | null>(null);
const modeBtnContentRef = ref<HTMLButtonElement | null>(null);
const modePill = ref({ left: 0, width: 0, visible: false, ready: false });
const modePillStretching = ref(false);
let modePillTimer: ReturnType<typeof setTimeout> | null = null;
let modeResizeObserver: ResizeObserver | null = null;

const modePillStyle = computed(() => ({
  transform: `translateX(${modePill.value.left}px)`,
  width: `${modePill.value.width}px`,
}));

function syncModePill(animate: boolean) {
  const btn = searchMode.value === 'content' ? modeBtnContentRef.value : modeBtnNameRef.value;
  if (!btn || btn.offsetWidth <= 0) {
    modePill.value.visible = false;
    modePill.value.ready = false;
    return;
  }
  const wasReady = modePill.value.ready;
  modePill.value.left = btn.offsetLeft;
  modePill.value.width = btn.offsetWidth;
  modePill.value.visible = true;
  if (!wasReady) {
    requestAnimationFrame(() => {
      modePill.value.ready = true;
    });
    return;
  }
  if (animate) {
    modePillStretching.value = false;
    if (modePillTimer) clearTimeout(modePillTimer);
    requestAnimationFrame(() => {
      modePillStretching.value = true;
      modePillTimer = setTimeout(() => {
        modePillStretching.value = false;
        modePillTimer = null;
      }, 380);
    });
  }
}

watch(searchMode, () => {
  void nextTick(() => syncModePill(true));
});

watch(modeToggleRef, (el) => {
  modeResizeObserver?.disconnect();
  modeResizeObserver = null;
  if (el && typeof ResizeObserver !== 'undefined') {
    modeResizeObserver = new ResizeObserver(() => syncModePill(false));
    modeResizeObserver.observe(el);
  }
  void nextTick(() => syncModePill(false));
});

const fileListWrapRef = ref<HTMLElement | null>(null);
const fileListRef = ref<HTMLUListElement | null>(null);
const fileSlider = ref({
  top: 0,
  left: 0,
  width: 0,
  height: 0,
  dotX: 0,
  dotY: 0,
  visible: false,
  ready: false,
});
const fileDotStretching = ref(false);
let fileDotTimer: ReturnType<typeof setTimeout> | null = null;
let fileSyncRaf = 0;
let lastActiveFilePath = '';
let fileResizeObserver: ResizeObserver | null = null;
let fileMutationObserver: MutationObserver | null = null;

const fileSliderStyle = computed(() => ({
  transform: `translate3d(${fileSlider.value.left}px, ${fileSlider.value.top}px, 0)`,
  width: `${fileSlider.value.width}px`,
  height: `${fileSlider.value.height}px`,
}));

const fileDotStyle = computed(() => ({
  transform: `translate3d(${fileSlider.value.dotX}px, ${fileSlider.value.dotY}px, 0)`,
}));

function syncFileSlider(triggerDroplet = false) {
  const wrap = fileListWrapRef.value;
  const list = fileListRef.value;
  const activeEl = list?.querySelector('.ftree__item--active') as HTMLElement | null;
  if (!wrap || !list || !activeEl || activeEl.offsetHeight <= 0) {
    fileSlider.value.visible = false;
    fileSlider.value.ready = false;
    return;
  }
  const wrapRect = wrap.getBoundingClientRect();
  const elRect = activeEl.getBoundingClientRect();
  if (elRect.height <= 0 || elRect.width <= 0) {
    fileSlider.value.visible = false;
    fileSlider.value.ready = false;
    return;
  }
  const wasReady = fileSlider.value.ready;
  const top = elRect.top - wrapRect.top;
  const left = elRect.left - wrapRect.left;
  const width = elRect.width;
  const height = elRect.height;

  fileSlider.value.top = top;
  fileSlider.value.left = left;
  fileSlider.value.width = width;
  fileSlider.value.height = height;
  fileSlider.value.dotX = left + 3;
  fileSlider.value.dotY = top + (height - 5) / 2;
  fileSlider.value.visible = true;

  if (!wasReady) {
    requestAnimationFrame(() => {
      fileSlider.value.ready = true;
    });
    return;
  }

  if (triggerDroplet) {
    fileDotStretching.value = false;
    if (fileDotTimer) clearTimeout(fileDotTimer);
    requestAnimationFrame(() => {
      fileDotStretching.value = true;
      fileDotTimer = setTimeout(() => {
        fileDotStretching.value = false;
        fileDotTimer = null;
      }, 400);
    });
  }
}

function scheduleFileSync(triggerDroplet = false) {
  if (fileSyncRaf) cancelAnimationFrame(fileSyncRaf);
  fileSyncRaf = requestAnimationFrame(() => {
    fileSyncRaf = 0;
    syncFileSlider(triggerDroplet);
  });
}

watch(
  () => tabs.activeTab?.filePath,
  (nextPath) => {
    const p = nextPath || '';
    const changed = !!p && !!lastActiveFilePath && p !== lastActiveFilePath;
    lastActiveFilePath = p;
    void nextTick(() => syncFileSlider(changed));
  },
);

watch(
  [root, searchQuery, searchMode, () => settings.explorerFullNames, () => settings.fileTreeWidth],
  () => {
    void nextTick(() => {
      syncModePill(false);
      syncFileSlider(false);
    });
  },
);

watch(fileListRef, (el) => {
  fileResizeObserver?.disconnect();
  fileResizeObserver = null;
  fileMutationObserver?.disconnect();
  fileMutationObserver = null;
  if (el) {
    if (typeof ResizeObserver !== 'undefined') {
      fileResizeObserver = new ResizeObserver(() => scheduleFileSync(false));
      fileResizeObserver.observe(el);
    }
    if (typeof MutationObserver !== 'undefined') {
      fileMutationObserver = new MutationObserver(() => {
        const p = tabs.activeTab?.filePath || '';
        const changed = !!p && !!lastActiveFilePath && p !== lastActiveFilePath;
        if (changed) lastActiveFilePath = p;
        scheduleFileSync(changed);
      });
      fileMutationObserver.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
      });
    }
  }
  void nextTick(() => syncFileSlider(false));
});
</script>

<template>
  <aside
    ref="treeEl"
    class="ftree"
    :class="{ 'ftree--fullnames': settings.explorerFullNames, 'ftree--dragging': !!dragNodePath }"
    :style="{ '--file-tree-width': settings.fileTreeWidth + 'px' }"
    @contextmenu.prevent="openCtx($event, null)"
  >
    <div class="ftree__header">
      <span class="ftree__title">{{ t('explorer.heading') }}</span>
      <div class="ftree__header-btns">
        <button
          class="ftree__hbtn"
          :title="t('explorer.newFile')"
          @click="root && startNewFile(root.path)"
          :disabled="!root"
        >
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <line x1="8" y1="3" x2="8" y2="13" />
            <line x1="3" y1="8" x2="13" y2="8" />
          </svg>
        </button>
        <button
          class="ftree__hbtn"
          :title="t('explorer.refresh')"
          @click="scheduleRefresh"
          :disabled="!root"
        >
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9L14 6" />
            <path d="M14 2.5v3.5h-3.5" />
          </svg>
        </button>
        <button
          class="ftree__hbtn"
          :title="t('explorer.openFolder')"
          @click="files.openFolder"
        >
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5 13.5v-9a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
          </svg>
        </button>
        <button
          v-if="workspace.currentFolder"
          class="ftree__hbtn"
          :title="t('explorer.closeFolder')"
          @click="closeFolder"
        >
          <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
            <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Quick Create Bar: Daily Note + Note Templates -->
    <div class="ftree__quickbar-wrap">
      <div class="ftree__quickbar">
        <button
          type="button"
          class="ftree__quick-btn ftree__quick-btn--daily"
          :title="t('explorer.dailyTodayTooltip')"
          @click="onOpenDailyToday"
        >
          <span class="ftree__quick-label">{{ t('explorer.dailyToday') }}</span>
        </button>
        <button
          type="button"
          class="ftree__quick-btn ftree__quick-btn--tpl"
          :class="{ 'is-open': templateMenuOpen }"
          :title="t('explorer.newFromTemplateTooltip')"
          :aria-expanded="templateMenuOpen"
          @click.stop="toggleTemplateMenu"
        >
          <span class="ftree__quick-label">{{ t('explorer.newFromTemplate') }}</span>
          <span class="ftree__quick-caret" aria-hidden="true">▾</span>
        </button>
      </div>
      <Transition name="ftree-ctx">
        <div
          v-if="templateMenuOpen"
          class="ftree__tpl-popover"
          role="menu"
          @click.stop
        >
          <button
            v-for="tpl in NOTE_TEMPLATES"
            :key="tpl.id"
            type="button"
            class="ftree__tpl-item"
            role="menuitem"
            :title="t(tpl.descKey)"
            @click="onPickTemplate(tpl)"
          >
            <span class="ftree__tpl-text">
              <span class="ftree__tpl-title">{{ t(tpl.labelKey) }}</span>
              <span class="ftree__tpl-desc">{{ t(tpl.descKey) }}</span>
            </span>
          </button>
        </div>
      </Transition>
    </div>

    <!-- Instant Filter & Search Bar -->
    <div v-if="root" class="ftree__filter-box">
      <div class="ftree__filter-input-wrap">
        <svg class="ftree__filter-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="7" cy="7" r="4.5" />
          <line x1="10.5" y1="10.5" x2="14" y2="14" />
        </svg>
        <input
          ref="filterInputRef"
          v-model="searchQuery"
          class="ftree__filter-input"
          :placeholder="searchMode === 'content' ? (t('explorer.searchContentPlaceholder') || '全文搜索…') : (t('explorer.filterPlaceholder') || '过滤文件… (Esc 清空)')"
          @keydown="onSearchInputKeydown"
        />
        <span v-if="searchQuery && (searchMode === 'name' ? matchCount >= 0 : hits.length >= 0)" class="ftree__filter-badge">
          {{ searchMode === 'name' ? matchCount : hits.length }}
        </span>
        <button
          v-if="searchQuery"
          class="ftree__filter-clear"
          type="button"
          :title="'Esc'"
          @click="clearSearch"
        >
          <svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
            <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
          </svg>
        </button>
      </div>
      <div
        ref="modeToggleRef"
        class="ftree__mode-toggle"
        :class="{ 'ftree__mode-toggle--sliding': modePill.visible }"
      >
        <div
          v-show="modePill.visible"
          class="ftree__mode-pill"
          :class="{ 'is-ready': modePill.ready, 'is-stretching-x': modePillStretching }"
          :style="modePillStyle"
          aria-hidden="true"
        >
          <span class="ftree__mode-pill-inner" />
        </div>
        <button
          ref="modeBtnNameRef"
          type="button"
          class="ftree__mode-btn"
          :class="{ active: searchMode === 'name' }"
          :title="t('explorer.modeNameTooltip') || '文件名实时过滤'"
          @click="setSearchMode('name')"
        >
          {{ t('explorer.modeName') || '名称' }}
        </button>
        <button
          ref="modeBtnContentRef"
          type="button"
          class="ftree__mode-btn"
          :class="{ active: searchMode === 'content' }"
          :title="t('explorer.modeContentTooltip') || '全文内容搜索'"
          @click="setSearchMode('content')"
        >
          {{ t('explorer.modeContent') || '全文' }}
        </button>
      </div>
    </div>

    <!-- Pinned Starred Favorites Section -->
    <section
      v-if="workspace.starredFiles.length > 0 && !(root && searchMode === 'content' && searchQuery.trim())"
      class="ftree__starred"
      :aria-label="t('explorer.starredSection')"
    >
      <button
        type="button"
        class="ftree__starred-head"
        :aria-expanded="starredExpanded"
        @click="starredExpanded = !starredExpanded"
      >
        <svg
          class="ftree__starred-caret"
          :class="{ 'is-open': starredExpanded }"
          viewBox="0 0 16 16"
          width="10"
          height="10"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M5.5 3.5l4.5 4.5L5.5 12.5" />
        </svg>
        <svg
          class="ftree__starred-star"
          viewBox="0 0 16 16"
          width="11"
          height="11"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M8 1.6l1.95 3.95 4.35.63-3.15 3.07.74 4.33L8 11.53 4.11 13.58l.74-4.33L1.7 6.18l4.35-.63L8 1.6z" />
        </svg>
        <span class="ftree__starred-title">{{ t('explorer.starredSection') }}</span>
        <span class="ftree__starred-count">{{ workspace.starredFiles.length }}</span>
      </button>
      <ul v-if="starredExpanded" class="ftree__starred-list">
        <li
          v-for="starPath in workspace.starredFiles"
          :key="starPath"
          class="ftree__starred-item"
          :class="{ 'is-active': isStarredPathActive(starPath) }"
          :title="starPath"
          @click="onOpenStarredFile(starPath)"
        >
          <span class="ftree__starred-name">{{ starredFileName(starPath) }}</span>
          <button
            type="button"
            class="ftree__starred-unstar"
            :title="t('explorer.unstar')"
            :aria-label="t('explorer.unstar')"
            @click.stop="toggleStarPath(starPath)"
          >
            <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true">
              <path d="M8 1.6l1.95 3.95 4.35.63-3.15 3.07.74 4.33L8 11.53 4.11 13.58l.74-4.33L1.7 6.18l4.35-.63L8 1.6z" />
            </svg>
          </button>
        </li>
      </ul>
    </section>

    <div v-if="!root" class="ftree__empty">
      <div class="ftree__empty-orb" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 19V7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      </div>
      <button class="ftree__open-btn" @click="files.openFolder">{{ t('explorer.openFolder') }}</button>
    </div>
    <div v-else class="ftree__body">
      <!-- Content Full-Text Search Hits List View -->
      <template v-if="searchMode === 'content' && searchQuery.trim()">
        <div v-if="searchLoading" class="ftree__loading">
          <span class="ftree__spinner" aria-hidden="true"></span>
          <span>{{ t('explorer.loading') }}</span>
        </div>
        <div v-else-if="hits.length === 0" class="ftree__empty-search">
          <p class="ftree__empty-msg">{{ t('explorer.noMatchingFiles') || '未找到匹配内容' }}</p>
          <button type="button" class="ftree__empty-action" @click="setSearchMode('name')">
            {{ t('explorer.backToFileTree') || '返回文件树' }}
          </button>
        </div>
        <div v-else class="ftree__search-results">
          <div
            v-for="[file, fileHits] in groupedContentHits"
            :key="file"
            class="ftree__search-group"
          >
            <div class="ftree__search-group-head" :title="file" @click="onOpenFileFromTree(file)">
              <svg class="ftree__type-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 1.5h6.5L13 5v9.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z" />
                <path d="M9.5 1.5V5H13" />
              </svg>
              <span class="ftree__search-file-name">{{ shortFilePath(file) }}</span>
              <span class="ftree__search-badge">{{ fileHits.length }}</span>
            </div>
            <ul class="ftree__search-hit-list">
              <li
                v-for="h in fileHits"
                :key="`${h.file}:${h.line}`"
                class="ftree__search-hit"
                @click="openSearchHit(h)"
              >
                <span class="ftree__search-line">行 {{ h.line }}</span>
                <SearchSnippet class="ftree__search-snippet" :text="h.snippet" :pattern="snippetPattern" mark-class="ftree__mark" />
              </li>
            </ul>
          </div>
        </div>
      </template>

      <!-- Normal Tree or Name-Filtered Tree View -->
      <template v-else>
        <!-- v4.3.5: root display doubles as the workspace switcher. Click
             opens a dropdown listing recent folders + "Open folder…". -->
        <div class="ftree__root-wrap">
          <button
            class="ftree__root ftree__root--btn"
            :class="{ 'ftree__root--open': switcherOpen, 'ftree__root--drop': dropDirPath === root.path }"
            :title="t('explorer.switchWorkspace') + ' · ' + root.path"
            :data-drop-dir="root.path"
            @click.stop="toggleSwitcher"
            @contextmenu.prevent="openCtx($event, root)"
          >
            <svg class="ftree__root-vicon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M1.5 13.5v-9a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
            </svg>
            <span class="ftree__root-name">{{ root.name }}</span>
            <svg class="ftree__root-caret" viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
          <Transition name="ftree-ctx">
            <div v-if="switcherOpen" class="ftree__switcher" @click.stop>
            <div class="ftree__switcher-label">{{ t('explorer.recentFolders') }}</div>
            <button
              v-for="folder in switcherList"
              :key="folder.path"
              class="ftree__switcher-item"
              :class="{ 'ftree__switcher-item--active': folder.path === root.path }"
              :title="folder.path"
              @click="pickRecentFolder(folder.path)"
            >
              <span class="ftree__switcher-name">{{ folder.name }}</span>
              <span class="ftree__switcher-path">{{ folder.parent }}</span>
            </button>
            <div v-if="switcherList.length === 0" class="ftree__switcher-empty">
              {{ t('explorer.noRecentFolders') }}
            </div>
            <div class="ftree__switcher-sep"></div>
            <button class="ftree__switcher-item ftree__switcher-item--cta" @click="openFolderAndClose">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px;">
                <path d="M1.5 13.5v-9a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
              </svg>
              {{ t('explorer.openFolder') }}
            </button>
            </div>
          </Transition>
        </div>

        <!-- The folder itself is gone (moved in Finder, deleted, drive
             unmounted). Saying so beats an empty tree under its own name,
             which reads as "my notes are gone". -->
        <div v-if="rootMissing" class="ftree__missing">
          <p class="ftree__missing-title">{{ t('explorer.folderMissing') }}</p>
          <p class="ftree__missing-path">{{ root.path }}</p>
          <div class="ftree__missing-actions">
            <button class="ftree__open-btn" @click="files.openFolder">
              {{ t('explorer.folderMissingLocate') }}
            </button>
            <button class="ftree__missing-secondary" @click="closeFolder">
              {{ t('explorer.closeFolder') }}
            </button>
          </div>
        </div>

        <!-- Inline new/rename input — appears at the top of the tree. -->
        <div v-if="editing" class="ftree__edit">
          <span class="ftree__chevron-wrap ftree__chevron-wrap--leaf"></span>
          <svg class="ftree__type-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path v-if="editing.kind === 'new-dir'" d="M1.5 13.5v-9a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
            <path v-else d="M3 1.5h6.5L13 5v9.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z M9.5 1.5V5H13" />
          </svg>
          <input
            ref="editInput"
            v-model="editing.name"
            class="ftree__edit-input"
            spellcheck="false"
            @keydown="onRenameKey"
            @keydown.escape.prevent="cancelEdit"
            @blur="commitEdit"
          />
        </div>

        <!-- v2.4 / v4.6 F6: Inbox row. The chevron toggles the inbox-only tree
             filter (so the tree below shows only `inbox: true` docs); clicking
             the name opens the dedicated InboxView workflow. Gated on the
             v4.6 inbox-workflow opt-out. -->
        <div
          v-if="settings.inboxWorkflowEnabled"
          class="ftree__inbox"
          :class="{ 'ftree__inbox--active': showInboxOnly }"
        >
          <button
            class="ftree__inbox-toggle"
            :title="showInboxOnly ? t('inbox.filterOff') : t('inbox.filterOn')"
            @click="inbox.toggleFilter()"
          >
            <span class="ftree__chevron-wrap">
              <svg
                class="ftree__chevron"
                viewBox="0 0 16 16"
                width="10"
                height="10"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                :style="{
                  transition: 'transform 0.15s ease',
                  transform: showInboxOnly ? 'rotate(90deg)' : 'none',
                }"
              >
                <path d="M5.5 3.5l4.5 4.5L5.5 12.5" />
              </svg>
            </span>
          </button>
          <button
            class="ftree__inbox-open"
            :title="t('inbox.openView')"
            @click="inboxView.openInbox()"
          >
            <svg class="ftree__type-icon ftree__type-icon--inbox" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="14.5 9 11 9 9.5 11 6.5 11 5 9 1.5 9" />
              <path d="M2.5 4.5h11l1 4.5v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5l1-4.5z" />
            </svg>
            <span class="ftree__name">{{ t('inbox.heading') }}</span>
            <svg class="ftree__inbox-popout" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
              <polyline points="15 3 21 3 21 9" />
              <line x1="10" y1="14" x2="21" y2="3" />
            </svg>
          </button>
          <span class="ftree__badge" v-if="inbox.inboxCount.value > 0">
            {{ inbox.inboxCount.value }}
          </span>
        </div>

        <div v-if="searchMode === 'name' && searchQuery.trim() && matchCount === 0" class="ftree__empty-search">
          <p class="ftree__empty-msg">{{ t('explorer.noMatchingFiles') || '未找到匹配文件' }}</p>
          <button type="button" class="ftree__empty-action" @click="setSearchMode('content')">
            {{ (t('explorer.searchInContentAction') || '在全文内容中检索 “{query}” (Enter)').replace('{query}', searchQuery) }}
          </button>
        </div>

        <div v-else-if="root.loading" class="ftree__loading">
          <span class="ftree__spinner" aria-hidden="true"></span>
          <span>{{ t('explorer.loading') }}</span>
        </div>
        <div
          v-else
          ref="fileListWrapRef"
          class="ftree__list-wrap"
          :class="{ 'ftree__list-wrap--sliding': fileSlider.visible }"
        >
          <div
            v-show="fileSlider.visible"
            class="ftree__active-slider"
            :class="{ 'is-ready': fileSlider.ready }"
            :style="fileSliderStyle"
            aria-hidden="true"
          />
          <div
            v-show="fileSlider.visible"
            class="ftree__dot-slider"
            :class="{ 'is-ready': fileSlider.ready, 'is-stretching-y': fileDotStretching }"
            :style="fileDotStyle"
            aria-hidden="true"
          >
            <span class="ftree__dot-slider-inner" />
          </div>
          <ul ref="fileListRef" class="ftree__list">
            <FileTreeNode
              v-for="child in root.children"
              :key="child.path"
              :node="child"
              :depth="0"
              :inbox-only="showInboxOnly"
              :inbox-paths="inbox.inboxPaths.value"
              :ctx-path="ctx?.node?.path || ''"
              :reveal-path="revealedPath"
              :search-query="searchQuery"
              :matching-paths="matchingPaths"
              :drag-path="dragNodePath"
              :drop-path="dropDirPath"
              @toggle="toggle"
              @contextmenu="openCtx"
              @nodedrag="onNodeDragDown"
              @toggle-star="toggleStarPath"
            />
            <li v-if="root.truncated" class="ftree__truncated" :title="t('explorer.folderTruncatedHint')">
              {{ t('explorer.folderTruncated') }}
            </li>
          </ul>
        </div>
      </template>
    </div>

    <!-- Context menu — Teleported to body for global overlay z-index and no clipping -->
    <Teleport to="body">
      <Transition name="ftree-ctx">
        <div
          v-if="ctx"
          ref="ctxMenuRef"
          class="ftree__ctx"
          :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }"
          tabindex="-1"
          @click.stop
        >
          <template v-if="!ctx.node || ctx.node.is_dir">
            <button class="ftree__ctx-item" @click="startNewFile((ctx.node ?? root!).path)">
              <span class="ftree__ctx-label">{{ t('explorer.newFile') }}</span>
            </button>
            <button class="ftree__ctx-item" @click="startNewFolder((ctx.node ?? root!).path)">
              <span class="ftree__ctx-label">{{ t('explorer.newFolder') }}</span>
            </button>
          </template>
          <button
            v-if="ctx.node && !ctx.node.is_dir"
            class="ftree__ctx-item ftree__ctx-item--star"
            @click="toggleNodeStar(ctx.node)"
          >
            <span class="ftree__ctx-label">
              {{ workspace.isStarred(ctx.node.path) ? t('explorer.unstar') : t('explorer.star') }}
            </span>
          </button>
          <div v-if="ctx.node" class="ftree__ctx-sep"></div>
          <button v-if="ctx.node" class="ftree__ctx-item" @click="startRename(ctx.node)">
            <span class="ftree__ctx-label">{{ t('explorer.rename') }}</span>
            <span class="ftree__ctx-kbd">{{ isMac ? 'Enter' : 'F2' }}</span>
          </button>
          <!-- S13 — move via fs_rename: the backend already follows along the
               per-file `.assets/` folder and rewrites body links on rename.
               #148/C03 — hidden on SAF nodes: the system folder dialog can
               only pick real paths, never a `saf:` document; move inside the
               vault with drag & drop instead. -->
          <button v-if="ctx.node && !isSafPath(ctx.node.path)" class="ftree__ctx-item" :title="t('explorer.moveToDragHint')" @click="startMoveTo(ctx.node)">
            <span class="ftree__ctx-label">{{ t('explorer.moveTo') }}</span>
          </button>
          <button v-if="ctx.node" class="ftree__ctx-item ftree__ctx-item--danger" @click="deleteNode(ctx.node)">
            <span class="ftree__ctx-label">{{ t('explorer.delete') }}</span>
            <span class="ftree__ctx-kbd">{{ isMac ? '⌘⌫' : 'Del' }}</span>
          </button>
          <button v-if="ctx.node" class="ftree__ctx-item" @click="copyNodePath(ctx.node)">
            <span class="ftree__ctx-label">{{ t('explorer.copyPath') }}</span>
            <span class="ftree__ctx-kbd">{{ isMac ? '⌥⇧⌘C' : 'Shift+Alt+C' }}</span>
          </button>
          <button v-if="ctx.node" class="ftree__ctx-item" @click="copyNodeRelativePath(ctx.node)">
            <span class="ftree__ctx-label">{{ t('explorer.copyRelPath') }}</span>
          </button>
          <button v-if="ctx.node && !ctx.node.is_dir" class="ftree__ctx-item" @click="copyGitUrl(ctx.node)">
            <span class="ftree__ctx-label">{{ t('explorer.copyGitUrl') }}</span>
          </button>
          <!-- #148 follow-up — hidden on mobile: revealItemInDir silently no-ops
               there (no user-reachable file manager can browse the app sandbox
               on Android, and iOS has no Finder), so the item just looked broken. -->
          <template v-if="!isMobile()">
            <div class="ftree__ctx-sep"></div>
            <button class="ftree__ctx-item" @click="revealNode(ctx.node ?? root!)">
              <span class="ftree__ctx-label">{{ t('explorer.reveal') }}</span>
            </button>
          </template>
        </div>
      </Transition>
    </Teleport>
  </aside>
</template>

<script lang="ts">
import { defineComponent, h } from 'vue';

export const FileTreeNode = defineComponent({
  name: 'FileTreeNode',
  props: {
    node: { type: Object as () => any, required: true },
    depth: { type: Number, default: 0 },
    inboxOnly: { type: Boolean, default: false },
    inboxPaths: { type: Object as () => Set<string>, default: () => new Set() },
    ctxPath: { type: String, default: '' },
    // C20 — transient highlight for the row revealed from outside the tree
    // (tab context menu / reveal-on-open). Empty when no reveal is active.
    revealPath: { type: String, default: '' },
    searchQuery: { type: String, default: '' },
    matchingPaths: { type: Object as () => Set<string> | null, default: null },
    // S13 drag-to-move: path of the node being dragged / the directory row
    // currently hovered as drop target (empty strings = not dragging).
    dragPath: { type: String, default: '' },
    dropPath: { type: String, default: '' },
  },
  emits: ['toggle', 'contextmenu', 'nodedrag', 'toggle-star'],
  setup(props, { emit }) {
    // #182 — the full-names toggle lives in settings; this inner component is
    // module-scoped so it can't close over <script setup>'s store instance.
    const nodeSettings = useSettingsStore();
    const nodeTabs = useTabsStore();
    const nodeWorkspace = useWorkspaceStore();
    const { t: nodeT } = useI18n();
    const subtreeHasInbox = (node: any): boolean => {
      if (!node.is_dir) return props.inboxPaths.has(node.path);
      if (!node.children) return false;
      return node.children.some(subtreeHasInbox);
    };

    // Render clean SVG type icon based on extension or directory
    const renderTypeIcon = (n: any) => {
      if (n.is_dir) {
        return h(
          'svg',
          {
            class: ['ftree__type-icon', 'ftree__type-icon--dir', { 'ftree__type-icon--open': n.expanded }],
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '1.5',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          [
            n.expanded
              ? h('path', {
                  d: 'M1.5 4.5a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v1.5M1.5 7.5h13l-1.5 6h-10l-1.5-6z',
                })
              : h('path', {
                  d: 'M1.5 13.5v-9a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z',
                }),
          ]
        );
      }

      const ext = n.name.split('.').pop()?.toLowerCase() || '';

      // Markdown & Notes
      if (['md', 'markdown', 'mdx', 'org'].includes(ext)) {
        return h(
          'svg',
          {
            class: 'ftree__type-icon ftree__type-icon--doc',
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '1.4',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          [
            h('path', { d: 'M3 1.5h6.5L13 5v9.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z' }),
            h('path', { d: 'M9.5 1.5V5H13' }),
            h('path', { d: 'M5.5 8.5h5' }),
            h('path', { d: 'M5.5 11h3.5' }),
          ]
        );
      }

      // Plain Text
      if (['txt', 'text', 'rtf', 'tex', 'log'].includes(ext)) {
        return h(
          'svg',
          {
            class: 'ftree__type-icon ftree__type-icon--txt',
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '1.4',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          [
            h('path', { d: 'M3 1.5h6.5L13 5v9.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z' }),
            h('path', { d: 'M9.5 1.5V5H13' }),
            h('path', { d: 'M5.5 8.5h5' }),
            h('path', { d: 'M5.5 11h5' }),
          ]
        );
      }

      // Images & Visual
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) {
        return h(
          'svg',
          {
            class: 'ftree__type-icon ftree__type-icon--img',
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '1.4',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          [
            h('rect', { x: 2, y: 2, width: 12, height: 12, rx: 1.5 }),
            h('circle', { cx: 5.5, cy: 5.5, r: 1 }),
            h('path', { d: 'm14 10.5-3.5-3.5L3 14' }),
          ]
        );
      }

      // Code & Structured Data
      if (['js', 'ts', 'jsx', 'tsx', 'vue', 'py', 'html', 'css', 'scss', 'json', 'yaml', 'yml', 'toml', 'xml', 'sh', 'bash', 'zsh', 'rs', 'go', 'c', 'cpp', 'h', 'hpp', 'sql'].includes(ext)) {
        return h(
          'svg',
          {
            class: 'ftree__type-icon ftree__type-icon--code',
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '1.4',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          [
            h('path', { d: 'm5 5-3 3 3 3' }),
            h('path', { d: 'm11 5 3 3-3 3' }),
            h('path', { d: 'm9.5 3.5-3 9' }),
          ]
        );
      }

      // PDF & Documents
      if (['pdf', 'epub', 'doc', 'docx'].includes(ext)) {
        return h(
          'svg',
          {
            class: 'ftree__type-icon ftree__type-icon--pdf',
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '1.4',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          [
            h('path', { d: 'M3 1.5h6.5L13 5v9.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z' }),
            h('path', { d: 'M9.5 1.5V5H13' }),
            h('circle', { cx: 8, cy: 9.5, r: 1.5 }),
          ]
        );
      }

      // Audio & Video
      if (['mp4', 'mov', 'webm', 'mkv', 'mp3', 'wav', 'm4a', 'ogg', 'flac'].includes(ext)) {
        return h(
          'svg',
          {
            class: 'ftree__type-icon ftree__type-icon--media',
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: '1.4',
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          [
            h('circle', { cx: 8, cy: 8, r: 6 }),
            h('path', { d: 'm7 5.5 3.5 2.5-3.5 2.5z', fill: 'currentColor', stroke: 'none' }),
          ]
        );
      }

      // Default Generic File
      return h(
        'svg',
        {
          class: 'ftree__type-icon ftree__type-icon--file',
          viewBox: '0 0 16 16',
          width: 14,
          height: 14,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: '1.4',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        [
          h('path', { d: 'M3 1.5h6.5L13 5v9.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z' }),
          h('path', { d: 'M9.5 1.5V5H13' }),
        ]
      );
    };

    // Truncate filename in the middle: keep start and extension, ellipsis in middle
    const truncateFileName = (name: string, maxLength: number = 30): string => {
      if (name.length <= maxLength) return name;

      const lastDotIndex = name.lastIndexOf('.');
      if (lastDotIndex === -1) {
        // No extension: simple truncation
        const half = Math.floor((maxLength - 3) / 2);
        return name.slice(0, half) + '...' + name.slice(-half);
      }

      const ext = name.slice(lastDotIndex); // includes the dot
      const baseName = name.slice(0, lastDotIndex);
      const extLength = ext.length;

      // Reserve space for extension and ellipsis
      const availableForBase = maxLength - extLength - 3;
      if (availableForBase < 4) {
        // Extension is too long, truncate extension instead
        const half = Math.floor((maxLength - 3) / 2);
        return name.slice(0, half) + '...' + name.slice(-half);
      }

      const half = Math.floor(availableForBase / 2);
      return baseName.slice(0, half) + '...' + baseName.slice(-half) + ext;
    };

    return () => {
      const n = props.node as any;
      const inboxOnly = props.inboxOnly;
      if (inboxOnly) {
        if (!n.is_dir && !props.inboxPaths.has(n.path)) return [];
        if (n.is_dir && n.children && !subtreeHasInbox(n)) return [];
      }
      if (props.matchingPaths && !props.matchingPaths.has(n.path)) {
        return [];
      }
      const indent = 6 + props.depth * 14;

      // Use truncated name for display, full name in tooltip. #182 — the
      // full-names setting skips JS mid-ellipsis; CSS wraps instead.
      const displayName =
        !n.is_dir && !nodeSettings.explorerFullNames ? truncateFileName(n.name) : n.name;
      const isActive = !n.is_dir && nodeTabs.activeTab?.filePath === n.path;

      const renderDisplayName = () => {
        const q = props.searchQuery ? props.searchQuery.trim() : '';
        if (!q) return displayName;
        const lower = displayName.toLowerCase();
        const lowerQ = q.toLowerCase();
        const idx = lower.indexOf(lowerQ);
        if (idx === -1) return displayName;
        return [
          displayName.slice(0, idx),
          h('mark', { class: 'ftree__mark' }, displayName.slice(idx, idx + q.length)),
          displayName.slice(idx + q.length),
        ];
      };

      const items: any[] = [
        h(
          'li',
          {
            class: [
              'ftree__item',
              n.is_dir ? 'ftree__item--dir' : 'ftree__item--file',
              { 'ftree__item--active': isActive },
              { 'ftree__item--context-target': props.ctxPath && props.ctxPath === n.path },
              { 'ftree__item--revealed': props.revealPath && props.revealPath === n.path },
              { 'ftree__item--drag-source': props.dragPath && props.dragPath === n.path },
              { 'ftree__item--drop-target': props.dropPath && props.dropPath === n.path },
            ],
            style: { paddingLeft: `${indent}px` },
            onClick: () => emit('toggle', n),
            onContextmenu: (e: MouseEvent) => {
              e.preventDefault();
              e.stopPropagation();
              emit('contextmenu', e, n);
            },
            // S13 drag-to-move — every row can start a drag; only directories
            // (and the workspace root button) advertise a drop target.
            onPointerdown: (e: PointerEvent) => emit('nodedrag', e, n),
            'data-drop-dir': n.is_dir ? n.path : null,
            // C20 — stable hook for the reveal scroll-into-view query.
            'data-node-path': n.path,
            title: n.path,
          },
          [
            h(
              'span',
              { class: ['ftree__chevron-wrap', { 'ftree__chevron-wrap--leaf': !n.is_dir }] },
              n.is_dir
                ? [
                    h(
                      'svg',
                      {
                        class: 'ftree__chevron',
                        viewBox: '0 0 16 16',
                        width: '10',
                        height: '10',
                        fill: 'none',
                        stroke: 'currentColor',
                        strokeWidth: '2',
                        strokeLinecap: 'round',
                        strokeLinejoin: 'round',
                        style: {
                          transition: 'transform 0.22s var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1))',
                          transform: n.expanded ? 'rotate(90deg)' : 'none',
                        },
                      },
                      [h('path', { d: 'M5.5 3.5l4.5 4.5L5.5 12.5' })]
                    ),
                  ]
                : []
            ),
            renderTypeIcon(n),
            h('span', { class: 'ftree__name' }, renderDisplayName()),
            !n.is_dir && props.inboxPaths.has(n.path)
              ? h('span', { class: 'ftree__inbox-dot', title: 'inbox' }, '●')
              : null,
            !n.is_dir
              ? h(
                  'button',
                  {
                    class: ['ftree__row-star', { 'is-starred': nodeWorkspace.isStarred(n.path) }],
                    type: 'button',
                    title: nodeWorkspace.isStarred(n.path) ? nodeT('explorer.unstar') : nodeT('explorer.star'),
                    'aria-label': nodeWorkspace.isStarred(n.path) ? nodeT('explorer.unstar') : nodeT('explorer.star'),
                    'aria-pressed': nodeWorkspace.isStarred(n.path),
                    onPointerdown: (e: PointerEvent) => {
                      e.stopPropagation();
                    },
                    onClick: (e: MouseEvent) => {
                      e.preventDefault();
                      e.stopPropagation();
                      emit('toggle-star', n.path);
                    },
                  },
                  [
                    h(
                      'svg',
                      {
                        viewBox: '0 0 16 16',
                        width: 11,
                        height: 11,
                        fill: nodeWorkspace.isStarred(n.path) ? 'currentColor' : 'none',
                        stroke: 'currentColor',
                        strokeWidth: '1.5',
                        strokeLinecap: 'round',
                        strokeLinejoin: 'round',
                        'aria-hidden': 'true',
                      },
                      [
                        h('path', {
                          d: 'M8 1.6l1.95 3.95 4.35.63-3.15 3.07.74 4.33L8 11.53 4.11 13.58l.74-4.33L1.7 6.18l4.35-.63L8 1.6z',
                        }),
                      ],
                    ),
                  ],
                )
              : null,
            h(
              'button',
              {
                class: 'ftree__row-more',
                type: 'button',
                title: nodeT('mobileUi.moreRowActions'),
                'aria-label': nodeT('mobileUi.moreRowActions'),
                onPointerdown: (e: PointerEvent) => {
                  e.stopPropagation();
                },
                onClick: (e: MouseEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  emit('contextmenu', e, n);
                },
              },
              '⋯'
            ),
          ]
        ),
      ];
      if (n.is_dir && n.expanded && n.children) {
        for (const c of n.children) {
          items.push(
            h(FileTreeNode, {
              node: c,
              depth: props.depth + 1,
              inboxOnly: props.inboxOnly,
              inboxPaths: props.inboxPaths,
              ctxPath: props.ctxPath,
              revealPath: props.revealPath,
              searchQuery: props.searchQuery,
              matchingPaths: props.matchingPaths,
              dragPath: props.dragPath,
              dropPath: props.dropPath,
              onToggle: (target: any) => emit('toggle', target),
              onContextmenu: (event: MouseEvent, target: any) => emit('contextmenu', event, target),
              onNodedrag: (event: PointerEvent, target: any) => emit('nodedrag', event, target),
              onToggleStar: (path: string) => emit('toggle-star', path),
            })
          );
        }
      }
      return items;
    };
  },
});
</script>

<style scoped>
.ftree {
  width: var(--file-tree-width, 240px);
  height: 100%;
  background: transparent;
  border-right: none;
  display: flex;
  flex-direction: column;
  user-select: none;
  position: relative;
}
.ftree__header {
  height: 34px;
  min-height: 34px;
  box-sizing: border-box;
  padding: 0 10px 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: none;
  background: transparent;
}
.ftree__title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  line-height: 1;
}
.ftree__header-btns {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0.45;
  transition: opacity 0.2s ease;
}
.ftree:hover .ftree__header-btns,
.ftree:focus-within .ftree__header-btns {
  opacity: 1;
}
.ftree__hbtn {
  width: 22px;
  height: 22px;
  padding: 0;
  color: var(--text-muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: all 0.14s ease;
}
.ftree__hbtn:hover:not(:disabled) {
  color: var(--text);
  background: var(--bg-hover);
}
.ftree__hbtn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

/* Quick Create Bar (Daily Note + Note Templates) */
.ftree__quickbar-wrap {
  position: relative;
  padding: 2px 10px 6px;
  flex-shrink: 0;
}
.ftree__quickbar {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-hover) 40%, transparent);
  overflow: hidden;
}
.ftree__quick-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  height: 100%;
  padding: 0 8px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.ftree__quick-btn + .ftree__quick-btn {
  border-left: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
}
.ftree__quick-btn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.ftree__quick-btn:active {
  background: color-mix(in srgb, var(--bg-active, var(--bg-hover)) 85%, transparent);
}
.ftree__quick-btn:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 55%, transparent);
  color: var(--text);
}
.ftree__quick-btn.is-open {
  background: color-mix(in srgb, var(--accent) 10%, var(--bg-hover));
  color: var(--accent);
}
.ftree__quick-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ftree__quick-caret {
  font-size: 9px;
  line-height: 1;
  opacity: 0.65;
  flex-shrink: 0;
  transition: transform 0.15s ease, opacity 0.15s ease;
}
.ftree__quick-btn.is-open .ftree__quick-caret {
  transform: rotate(180deg);
  opacity: 1;
}

/* Compact text-only template picker popover */
.ftree__tpl-popover {
  position: absolute;
  top: calc(100% - 2px);
  left: 10px;
  right: 10px;
  z-index: 45;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 4px;
  border-radius: 8px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(180%);
  -webkit-backdrop-filter: blur(22px) saturate(180%);
  border: 1px solid var(--glass-border, var(--border));
  box-shadow: var(--glass-shadow-pop, 0 10px 28px rgba(0, 0, 0, 0.18)), var(--glass-highlight);
  max-height: min(280px, 50vh);
  overflow-y: auto;
}
.ftree__tpl-item {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 30px;
  padding: 3px 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  color: var(--text);
  transition: background-color 0.12s ease, color 0.12s ease;
}
.ftree__tpl-item:hover,
.ftree__tpl-item:focus-visible {
  background: var(--bg-hover);
  outline: none;
}
.ftree__tpl-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.ftree__tpl-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ftree__tpl-desc {
  font-size: 10.5px;
  color: var(--text-faint);
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Starred Favorites Section */
.ftree__starred {
  margin: 0 8px 6px;
  padding: 3px 4px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg-hover) 45%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  flex-shrink: 0;
}
.ftree__starred-head {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  height: 24px;
  padding: 0 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.ftree__starred-head:hover {
  background: color-mix(in srgb, var(--bg-hover) 72%, transparent);
  color: var(--text);
}
.ftree__starred-caret {
  flex-shrink: 0;
  color: var(--text-faint);
  transition: transform 0.18s ease;
}
.ftree__starred-caret.is-open {
  transform: rotate(90deg);
}
.ftree__starred-star {
  width: 11px;
  height: 11px;
  color: var(--accent);
  flex-shrink: 0;
}
.ftree__starred-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ftree__starred-count {
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  color: var(--text-faint);
  flex-shrink: 0;
}
.ftree__starred-list {
  list-style: none;
  margin: 2px 0 0;
  padding: 0;
  max-height: 168px;
  overflow-y: auto;
}
.ftree__starred-item {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  min-width: 0;
  padding: 0 4px 0 10px;
  margin: 1px 0;
  border-radius: 6px;
  font-size: 12px;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.ftree__starred-item:hover {
  background: color-mix(in srgb, var(--bg-hover) 75%, transparent);
  color: var(--text);
}
.ftree__starred-item.is-active {
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  color: var(--text);
  font-weight: 600;
}
.ftree__starred-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ftree__starred-unstar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
  flex-shrink: 0;
  opacity: 0.78;
  transition: opacity 0.14s ease, transform 0.14s ease, background-color 0.14s ease;
}
.ftree__starred-unstar:hover {
  opacity: 1;
  background: var(--accent-soft);
  transform: scale(1.06);
}

/* Inline star toggle button inside file tree rows */
:deep(.ftree__row-star) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 0;
  height: 20px;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-faint);
  cursor: pointer;
  overflow: hidden;
  opacity: 0;
  transition: width 0.14s ease, opacity 0.14s ease, color 0.14s ease, background-color 0.14s ease;
}
:deep(.ftree__item:hover .ftree__row-star),
:deep(.ftree__item:focus-within .ftree__row-star),
:deep(.ftree__item--context-target .ftree__row-star) {
  width: 20px;
  opacity: 0.72;
}
:deep(.ftree__row-star.is-starred) {
  width: 20px;
  opacity: 1;
  color: var(--accent);
}
:deep(.ftree__row-star:hover),
:deep(.ftree__row-star:focus-visible) {
  opacity: 1;
  color: var(--accent);
  background: var(--accent-soft);
  outline: none;
}

/* Filter & Search Bar */
.ftree__filter-box {
  padding: 4px 10px 8px;
  background: transparent;
  border-bottom: none;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ftree__filter-input-wrap {
  flex: 1;
  position: relative;
  display: flex;
  align-items: center;
  background: var(--bg);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 9px;
  height: 28px;
  padding: 0 8px;
  transition: all 0.16s ease;
  min-width: 0;
}

.ftree__filter-input-wrap:focus-within {
  border-color: var(--accent, #0366d6);
  box-shadow: 0 0 0 2.5px var(--accent-soft, rgba(3, 102, 214, 0.15));
}

.ftree__filter-icon {
  color: var(--text-muted);
  flex-shrink: 0;
  margin-right: 5px;
}

.ftree__filter-input {
  flex: 1;
  width: 100%;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 11.5px;
  outline: none;
  padding: 0;
  line-height: 1;
}

.ftree__filter-input::placeholder {
  color: var(--text-faint, #888);
}

.ftree__filter-badge {
  font-size: 10px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent, #0366d6) 15%, transparent);
  color: var(--accent, #0366d6);
  font-weight: 600;
  margin-right: 3px;
  flex-shrink: 0;
}

.ftree__filter-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0;
  width: 14px;
  height: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  flex-shrink: 0;
  transition: all 0.1s ease;
}

.ftree__filter-clear:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.ftree__mode-toggle {
  position: relative;
  display: flex;
  background: color-mix(in srgb, var(--bg-hover) 75%, transparent);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 8px;
  padding: 2px;
  gap: 1px;
  flex-shrink: 0;
  height: 28px;
  align-items: center;
}

.ftree__mode-pill {
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 0;
  pointer-events: none;
  z-index: 0;
}

.ftree__mode-pill.is-ready {
  transition:
    transform 0.34s cubic-bezier(0.34, 1.56, 0.64, 1),
    width 0.34s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.ftree__mode-pill-inner {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 6px;
  background: var(--bg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
  transform-origin: center center;
}

@keyframes ftreeJellyX {
  0% { transform: scaleX(1) scaleY(1); }
  38% { transform: scaleX(1.14) scaleY(0.86); }
  72% { transform: scaleX(0.95) scaleY(1.04); }
  100% { transform: scaleX(1) scaleY(1); }
}

.ftree__mode-pill.is-stretching-x .ftree__mode-pill-inner {
  animation: ftreeJellyX 0.36s ease-out;
}

.ftree__mode-btn {
  position: relative;
  z-index: 1;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 10.5px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  cursor: pointer;
  line-height: 1;
  transition: color 0.18s ease;
  white-space: nowrap;
}

.ftree__mode-btn:hover {
  color: var(--text);
}

.ftree__mode-btn.active {
  background: var(--bg);
  color: var(--accent, #0366d6);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.ftree__mode-toggle--sliding .ftree__mode-btn.active {
  background: transparent;
  box-shadow: none;
}

/* Highlight matching keyword in tree */
:deep(.ftree__mark) {
  background: color-mix(in srgb, var(--accent, #0366d6) 28%, transparent);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
  font-weight: 600;
}

/* Empty search state */
.ftree__empty-search {
  padding: 20px 14px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.ftree__empty-msg {
  font-size: 12px;
  color: var(--text-muted);
  margin: 0;
}

.ftree__empty-action {
  font-size: 11.5px;
  color: var(--accent, #0366d6);
  background: color-mix(in srgb, var(--accent, #0366d6) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent, #0366d6) 25%, transparent);
  border-radius: 6px;
  padding: 5px 10px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.ftree__empty-action:hover {
  background: color-mix(in srgb, var(--accent, #0366d6) 20%, transparent);
}

/* Full-text search hits */
.ftree__search-results {
  padding: 6px 0;
}

.ftree__search-group {
  margin-bottom: 8px;
}

.ftree__search-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text);
  cursor: pointer;
}

.ftree__search-group-head:hover {
  background: var(--bg-hover);
}

.ftree__search-file-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ftree__search-hit-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ftree__search-hit {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 4px 10px 4px 24px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  border-radius: 4px;
  margin: 1px 4px;
}

.ftree__search-hit:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.ftree__search-line {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.ftree__search-snippet {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.ftree__missing {
  padding: 16px 14px;
  text-align: center;
}
.ftree__missing-title {
  margin: 0 0 4px;
  font-size: 12px;
  color: var(--danger, #d64545);
  font-weight: 600;
}
.ftree__missing-path {
  margin: 0 0 10px;
  font-size: 10px;
  color: var(--text-faint);
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
}
.ftree__missing-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
}
.ftree__missing-secondary {
  background: transparent;
  border: 0;
  color: var(--text-muted);
  font-size: 11px;
  text-decoration: underline;
  cursor: pointer;
}
.ftree__empty {
  padding: 36px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  text-align: center;
}
.ftree__empty-orb {
  width: 46px;
  height: 46px;
  border-radius: 999px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-soft);
  color: var(--accent);
  animation: ftreeBreathRing 2.6s ease-in-out infinite;
}
@keyframes ftreeBreathRing {
  0%, 100% { box-shadow: 0 0 0 0 var(--accent-soft); }
  50% { box-shadow: 0 0 0 8px transparent; }
}
.ftree__open-btn {
  border: 1px solid var(--glass-border, var(--border));
  padding: 7px 16px;
  font-size: 12px;
  font-weight: 500;
  color: var(--accent);
  background: transparent;
  border-radius: 9px;
  cursor: pointer;
  transition: all 0.2s var(--ease-spring, ease);
}
.ftree__open-btn:hover {
  background: var(--accent-soft);
  border-color: var(--accent-ring);
  transform: translateY(-1px);
}
.ftree__open-btn:active {
  transform: scale(0.96);
}
.ftree__body {
  flex: 1;
  overflow-y: auto;
  padding-bottom: 12px;
}
.ftree__root-wrap {
  position: relative;
}
.ftree__root {
  padding: 8px 14px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
/* v4.6 — workspace switcher reads as an obviously-clickable control
   (distinct pill + folder glyph + caret), not a static section label. */
.ftree__root--btn {
  display: flex;
  align-items: center;
  gap: 7px;
  width: calc(100% - 16px);
  margin: 4px 8px 4px;
  padding: 6px 9px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: var(--text);
  text-transform: none;
  letter-spacing: normal;
  font-size: 12.5px;
  font-weight: 600;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.ftree__root--btn:hover {
  background: color-mix(in srgb, var(--bg-hover) 70%, transparent);
  border-color: var(--glass-border, var(--border));
}
.ftree__root--btn:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.ftree__root--open {
  background: var(--accent-soft, rgba(255, 159, 64, 0.1));
  border-color: var(--accent);
}
.ftree__root-vicon {
  flex: 0 0 auto;
  font-size: 13px;
  line-height: 1;
}
.ftree__root-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
}
.ftree__root-caret {
  font-size: 11px;
  color: var(--text-muted);
  flex: 0 0 auto;
  transition: transform var(--dur-fast, 120ms) var(--ease),
    color var(--dur-fast, 120ms) var(--ease);
}
.ftree__root--btn:hover .ftree__root-caret,
.ftree__root--open .ftree__root-caret {
  color: var(--accent);
}
.ftree__root--open .ftree__root-caret {
  transform: rotate(180deg);
}
.ftree__switcher {
  position: absolute;
  top: 100%;
  left: 8px;
  right: 8px;
  z-index: 30;
  margin-top: 2px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(175%);
  -webkit-backdrop-filter: blur(22px) saturate(175%);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 10px;
  box-shadow: var(--glass-shadow-pop, 0 6px 18px rgba(0, 0, 0, 0.18)), var(--glass-highlight);
  padding: 5px;
  max-height: 60vh;
  overflow-y: auto;
}
.ftree__switcher-label {
  padding: 6px 8px 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-faint);
}
.ftree__switcher-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  padding: 6px 8px;
  background: transparent;
  border: 0;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: var(--text);
  border-radius: 4px;
}
.ftree__switcher-item:hover {
  background: var(--bg-hover);
}
.ftree__switcher-item--active {
  background: var(--bg-hover);
  font-weight: 600;
}
.ftree__switcher-item--cta {
  color: var(--accent, #ff9f40);
  font-weight: 600;
}
.ftree__switcher-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.ftree__switcher-path {
  font-size: 11px;
  color: var(--text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
  direction: rtl;
  text-align: left;
}
.ftree__switcher-empty {
  padding: 6px 8px;
  font-size: 12px;
  color: var(--text-faint);
}
.ftree__switcher-sep {
  height: 1px;
  background: var(--border);
  margin: 4px 0;
}
.ftree__list-wrap {
  position: relative;
}
.ftree__active-slider {
  position: absolute;
  top: 0;
  left: 0;
  border-radius: 9px;
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  pointer-events: none;
  z-index: 0;
}
.ftree__active-slider.is-ready {
  transition:
    transform 0.36s cubic-bezier(0.34, 1.48, 0.64, 1),
    height 0.36s cubic-bezier(0.34, 1.48, 0.64, 1),
    width 0.36s cubic-bezier(0.34, 1.48, 0.64, 1);
}
.ftree__dot-slider {
  position: absolute;
  top: 0;
  left: 0;
  width: 5px;
  height: 5px;
  pointer-events: none;
  z-index: 2;
}
.ftree__dot-slider.is-ready {
  transition: transform 0.38s cubic-bezier(0.34, 1.62, 0.64, 1);
}
.ftree__dot-slider-inner {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
  transform-origin: center center;
}
@keyframes ftreeDropletY {
  0% { transform: scaleY(1) scaleX(1); }
  35% { transform: scaleY(2.1) scaleX(0.68); }
  74% { transform: scaleY(0.82) scaleX(1.14); }
  100% { transform: scaleY(1) scaleX(1); }
}
.ftree__dot-slider.is-stretching-y .ftree__dot-slider-inner {
  animation: ftreeDropletY 0.38s ease-out;
}
.ftree__list {
  list-style: none;
  margin: 0;
  padding: 2px 8px;
}
:deep(.ftree__item) {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding-right: 10px;
  margin: 1px 0;
  font-size: 12.5px;
  /* C17 — every row can start a drag-to-move (S13 pointer drag), so the
     hover cursor should say so instead of the generic pointer. */
  cursor: grab;
  color: var(--text-muted);
  border-radius: 9px;
  transition: all 0.18s var(--ease-liquid, cubic-bezier(0.22, 1, 0.36, 1));
  box-sizing: border-box;
  animation: ftreeItemIn 0.18s var(--ease-liquid, ease) both;
}
@keyframes ftreeItemIn {
  from {
    opacity: 0;
    transform: translateY(-3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
:deep(.ftree__item:active) {
  transform: scale(0.988);
}
:deep(.ftree__item:hover) {
  color: var(--text);
  background: color-mix(in srgb, var(--bg-hover) 68%, transparent);
}
:deep(.ftree__item--active) {
  background: linear-gradient(90deg, var(--accent-soft), transparent);
  color: var(--text);
}
:deep(.ftree__item--active)::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 50%;
  width: 5px;
  height: 5px;
  margin-top: -2.5px;
  border-radius: 99px;
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
  animation: ftreeDotPop 0.24s var(--ease-spring, ease) both;
  pointer-events: none;
}
.ftree__list-wrap--sliding :deep(.ftree__item--active),
.ftree__list-wrap--sliding :deep(.ftree__item--active:hover) {
  background: transparent;
}
.ftree__list-wrap--sliding :deep(.ftree__item--active)::before {
  opacity: 0;
  animation: none;
}
@media (prefers-reduced-motion: reduce) {
  .ftree__mode-pill.is-ready,
  .ftree__active-slider.is-ready,
  .ftree__dot-slider.is-ready {
    transition: none;
  }
  .ftree__mode-pill.is-stretching-x .ftree__mode-pill-inner,
  .ftree__dot-slider.is-stretching-y .ftree__dot-slider-inner {
    animation: none;
  }
}
@keyframes ftreeDotPop {
  from { transform: scale(0); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}
:deep(.ftree__item--active .ftree__name) {
  font-weight: 600;
  color: var(--text);
}
:deep(.ftree__item--active .ftree__type-icon) {
  color: var(--accent);
}
:deep(.ftree__chevron-wrap) {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--text-faint);
}
:deep(.ftree__chevron-wrap--leaf) {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}
:deep(.ftree__chevron) {
  display: block;
}
:deep(.ftree__type-icon) {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
}
:deep(.ftree__type-icon--dir) {
  color: var(--accent-subtle, var(--text-muted));
}
:deep(.ftree__name) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
  line-height: 1.3;
}
:deep(.ftree__item--dir .ftree__name) {
  font-weight: 500;
  color: inherit;
}
:deep(.ftree__item--file .ftree__name) {
  font-weight: 400;
  color: inherit;
}
/* #182 — full-filename mode: wrap long names across lines instead of the
 * JS mid-ellipsis, so large doc sets with long shared prefixes stay
 * scannable. */
.ftree--fullnames :deep(.ftree__name) {
  white-space: normal;
  overflow-wrap: break-word;
  word-break: break-word;
  -webkit-line-clamp: unset;
  line-height: 1.3;
}
:deep(.ftree__inbox-dot) {
  color: var(--accent);
  font-size: 7px;
  margin-left: auto;
}
.ftree__inbox {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  margin: 2px 6px;
  padding: 0 8px 0 6px;
  font-size: 13px;
  color: var(--text-muted);
  background: transparent;
  border: none;
  text-align: left;
  border-radius: 6px;
  transition: background 0.12s ease, color 0.12s ease;
  box-sizing: border-box;
}
.ftree__inbox:hover {
  background: var(--bg-hover, rgba(0, 0, 0, 0.045));
  color: var(--text);
}
:root[data-theme="dark"] .ftree__inbox:hover,
body.dark .ftree__inbox:hover {
  background: rgba(255, 255, 255, 0.05);
}
.ftree__inbox--active {
  background: color-mix(in srgb, var(--accent) 12%, var(--bg-hover, rgba(0, 0, 0, 0.05)));
  color: var(--text);
}
.ftree__inbox--active .ftree__name {
  font-weight: 550;
}
.ftree__inbox--active .ftree__type-icon {
  color: var(--accent);
}
.ftree__inbox-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  color: inherit;
  cursor: pointer;
  padding: 0;
}
.ftree__inbox-open {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding: 0;
  text-align: left;
}
.ftree__badge {
  margin-left: auto;
  background: var(--accent);
  color: #000;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
}
.ftree__loading {
  padding: 16px 14px;
  font-size: 12px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 8px;
}
.ftree__spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: ftree-spin 0.7s linear infinite;
}
@keyframes ftree-spin { to { transform: rotate(360deg); } }
.ftree__truncated {
  padding: 6px 14px 6px 22px;
  font-size: 11px;
  color: var(--text-faint);
  font-style: italic;
}
.ftree__edit {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  margin: 1px 6px;
  padding: 0 6px;
  box-sizing: border-box;
}
.ftree__edit-input {
  flex: 1;
  font-size: 13px;
  font-family: inherit;
  padding: 2px 6px;
  height: 22px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  outline: none;
  min-width: 0;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 20%, transparent);
}
.ftree__ctx {
  position: fixed;
  z-index: 10000;
  min-width: 180px;
  max-width: calc(100vw - 20px);
  max-height: calc(100dvh - 20px);
  overflow-y: auto;
  padding: 4px;
  background: var(--glass-popover, var(--bg-elev));
  backdrop-filter: blur(22px) saturate(175%);
  -webkit-backdrop-filter: blur(22px) saturate(175%);
  border: 1px solid var(--glass-border, var(--border));
  border-radius: 8px;
  box-shadow: var(--glass-shadow-pop, 0 16px 36px rgba(0, 0, 0, 0.12)), var(--glass-highlight);
  user-select: none;
  outline: none;
  font-family: var(--font-ui);
}

.ftree__ctx-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  height: 26px;
  min-height: 26px;
  padding: 0 8px;
  border-radius: 5px;
  border: none;
  background: transparent;
  color: var(--text);
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  font-weight: 450;
  line-height: 1;
  text-align: left;
  transition: background-color 0.12s ease, color 0.12s ease;
  user-select: none;
  outline: none;
}

.ftree__ctx-item:hover,
.ftree__ctx-item:focus-visible {
  background: var(--accent-soft, var(--bg-hover));
  color: var(--accent);
}

.ftree__ctx-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ftree__ctx-kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 400;
  color: var(--text-faint);
  letter-spacing: 0.2px;
  margin-left: auto;
  flex-shrink: 0;
  opacity: 0.75;
}

.ftree__ctx-item:hover .ftree__ctx-kbd,
.ftree__ctx-item:focus-visible .ftree__ctx-kbd {
  color: var(--accent);
  opacity: 1;
}

.ftree__ctx-item--danger {
  color: #ef4444;
}

.ftree__ctx-item--danger:hover,
.ftree__ctx-item--danger:focus-visible {
  background: rgba(239, 68, 68, 0.14) !important;
  color: #ef4444 !important;
}

.ftree__ctx-sep {
  height: 1px;
  background: var(--glass-border, var(--border));
  margin: 3px 6px;
}

/* Context menu animation */
.ftree-ctx-enter-active,
.ftree-ctx-leave-active {
  transition: opacity 0.15s ease, transform 0.17s var(--ease-spring, cubic-bezier(0.34, 1.38, 0.64, 1));
}

.ftree-ctx-enter-from,
.ftree-ctx-leave-to {
  opacity: 0;
  transform: scale(0.95) translateY(-4px);
}

/* Row context target highlight */
.ftree__item--context-target {
  background: color-mix(in srgb, var(--accent) 15%, var(--bg-hover, transparent)) !important;
}

/* C20 — transient highlight for a row revealed from outside the tree
   (tab context menu, reveal-on-open). FileTreeNode renders its rows from a
   render function, so the scoped selector needs :deep() to reach them
   (same as the drag-source / drop-target rules below). */
:deep(.ftree__item--revealed) {
  background: color-mix(in srgb, var(--accent) 15%, var(--bg-hover, transparent)) !important;
  box-shadow: inset 0 0 0 1.5px var(--accent, #0366d6);
}

/* S13 drag-to-move: source row dims, hovered directory row (or the workspace
   root button) lights up as the drop target. */
:deep(.ftree__item--drag-source) {
  opacity: 0.45;
}
:deep(.ftree__item--drop-target) {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  box-shadow: inset 0 0 0 1.5px var(--accent, #0366d6);
}
/* C17 — while a row is being carried around, the whole tree switches to
   grabbing so the pointer never flips back to grab/hover affordances on the
   rows it passes over. dragNodePath is non-empty exactly while dragActive. */
.ftree--dragging :deep(*) {
  cursor: grabbing !important;
}
.ftree__root--drop {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent, #0366d6);
}

/* Better filename display with middle ellipsis for very long names */
:deep(.ftree__name) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}

/* Row context menu trigger button */
:deep(.ftree__row-more) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  margin-left: 0;
  margin-right: -4px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text-faint);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.14s ease, background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

:deep(.ftree__item:hover .ftree__row-more),
:deep(.ftree__item:focus-within .ftree__row-more),
:deep(.ftree__item--context-target .ftree__row-more) {
  opacity: 0.9;
}

:deep(.ftree__row-more:hover),
:deep(.ftree__row-more:focus-visible) {
  opacity: 1;
  background: var(--bg-active, var(--bg-hover));
  border-color: var(--glass-border, var(--border));
  color: var(--text);
  outline: none;
}

/* Mobile & touch ergonomics (<640px, coarse pointer, or narrow-viewport) */
@media (max-width: 640px) {
  :deep(.ftree__item) {
    min-height: 38px;
    height: 38px;
    font-size: 14px;
    gap: 8px;
    padding-right: 8px;
    margin: 2px 0;
  }
  :deep(.ftree__chevron-wrap) {
    width: 28px;
    height: 28px;
    margin-left: -4px;
  }
  :deep(.ftree__type-icon) {
    width: 16px;
    height: 16px;
  }
  :deep(.ftree__row-star) {
    width: 28px;
    height: 28px;
    opacity: 0.65;
  }
  :deep(.ftree__row-star.is-starred) {
    opacity: 1;
  }
  :deep(.ftree__row-more) {
    opacity: 0.72;
    width: 32px;
    height: 32px;
    font-size: 16px;
    margin-right: -2px;
    border-radius: 8px;
  }
  .ftree__hbtn {
    width: 32px;
    height: 32px;
  }
  .ftree__ctx-item {
    min-height: 36px;
    height: 36px;
    padding: 0 12px;
    font-size: 13px;
  }
  .ftree__ctx-kbd {
    display: none;
  }
  .ftree__filter-box {
    padding: 8px 10px;
  }
  .ftree__filter-input-wrap {
    height: 32px;
  }
  .ftree__filter-input {
    font-size: 13px;
  }
  .ftree__mode-btn {
    height: 26px;
    font-size: 12px;
    padding: 0 8px;
  }
  .ftree__quickbar {
    height: 32px;
  }
  .ftree__quick-btn {
    font-size: 12.5px;
  }
  .ftree__tpl-item {
    min-height: 38px;
    padding: 5px 10px;
  }
  .ftree__starred-item {
    height: 34px;
    font-size: 13px;
  }
  .ftree__starred-unstar {
    width: 28px;
    height: 28px;
    opacity: 0.92;
  }
}

@media (pointer: coarse) {
  :deep(.ftree__row-star) {
    width: 28px;
    height: 28px;
    opacity: 0.65;
  }
  :deep(.ftree__row-star.is-starred) {
    opacity: 1;
  }
  :deep(.ftree__row-more) {
    opacity: 0.72;
    width: 32px;
    height: 32px;
    font-size: 16px;
    margin-right: -2px;
    border-radius: 8px;
  }
  .ftree__hbtn {
    width: 32px;
    height: 32px;
  }
  .ftree__ctx-item {
    min-height: 36px;
    height: 36px;
    padding: 0 12px;
    font-size: 13px;
  }
  .ftree__ctx-kbd {
    display: none;
  }
}
</style>

<style>
:root.narrow-viewport .ftree .ftree__hbtn {
  width: 32px;
  height: 32px;
}
:root.narrow-viewport .ftree .ftree__item {
  min-height: 38px;
  height: 38px;
  font-size: 14px;
  gap: 8px;
  padding-right: 8px;
  margin: 2px 0;
}
:root.narrow-viewport .ftree .ftree__row-star {
  width: 28px;
  height: 28px;
  opacity: 0.65;
}
:root.narrow-viewport .ftree .ftree__row-star.is-starred {
  opacity: 1;
}
:root.narrow-viewport .ftree .ftree__row-more {
  opacity: 0.72;
  width: 32px;
  height: 32px;
  font-size: 16px;
  margin-right: -2px;
  border-radius: 8px;
}
:root.narrow-viewport .ftree__ctx .ftree__ctx-item {
  min-height: 36px;
  height: 36px;
  padding: 0 12px;
  font-size: 13px;
}
:root.narrow-viewport .ftree__ctx .ftree__ctx-kbd {
  display: none;
}
:root.narrow-viewport .ftree .ftree__quickbar {
  height: 32px;
}
:root.narrow-viewport .ftree .ftree__quick-btn {
  font-size: 12.5px;
}
:root.narrow-viewport .ftree .ftree__tpl-item {
  min-height: 38px;
  padding: 5px 10px;
}
:root.narrow-viewport .ftree .ftree__starred-item {
  height: 34px;
  font-size: 13px;
}
:root.narrow-viewport .ftree .ftree__starred-unstar {
  width: 28px;
  height: 28px;
  opacity: 0.92;
}
</style>
