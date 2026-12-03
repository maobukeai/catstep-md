/**
 * CodeMirror 6 extension for `[[wikilink]]` syntax (F1 of v2.0).
 *
 * Provides:
 *   - Decoration: `[[X]]` rendered as a styled span (resolved → green, unresolved → red dashed).
 *   - Click handling: Cmd/Ctrl+click on a wikilink resolves the target via the
 *     workspace index store and emits `solomd:wiki-open` (App.vue listens and
 *     opens the file).
 *   - Autocomplete: typing `[[` opens a dropdown of matching workspace files.
 *
 * Resolution is fuzzy: stem (case-insensitive) → title (H1 / front-matter
 * title) → substring of stem. Misses are still rendered (red dashed) so the
 * user can act.
 */
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { frozenDuringComposition, isImeSafeFlushTransaction } from './cm-ime-guard';
import { syntaxTree } from '@codemirror/language';
import type { DecorationSet } from '@codemirror/view';
import type {
  CompletionContext,
  CompletionResult,
  Completion,
} from '@codemirror/autocomplete';
import type { EditorState, Extension } from '@codemirror/state';
import { useWorkspaceIndexStore } from '../stores/workspaceIndex';

const WIKILINK_RE = /\[\[([^\[\]\n]+?)\]\]/g;

function parseInner(inner: string): { target: string; alias?: string; heading?: string } {
  let target = inner.trim();
  let alias: string | undefined;
  let heading: string | undefined;
  const pipeIdx = target.indexOf('|');
  if (pipeIdx >= 0) {
    alias = target.slice(pipeIdx + 1).trim() || undefined;
    target = target.slice(0, pipeIdx).trim();
  }
  const hashIdx = target.indexOf('#');
  if (hashIdx >= 0) {
    heading = target.slice(hashIdx + 1).trim() || undefined;
    target = target.slice(0, hashIdx).trim();
  }
  return { target, alias, heading };
}

let cachedEntriesRef: unknown = null;
let cachedResolvedKeys = new Set<string>();

function getResolvedKeySet(idx: ReturnType<typeof useWorkspaceIndexStore>): Set<string> {
  if (cachedEntriesRef === idx.entries) return cachedResolvedKeys;
  const next = new Set<string>();
  for (const e of idx.entries) {
    if (e.stem) next.add(e.stem.toLowerCase());
    if (e.title) next.add(e.title.toLowerCase());
    const fm = e.frontmatter as Record<string, unknown> | null;
    if (fm) {
      const raw = fm['aliases'] ?? fm['alias'];
      if (typeof raw === 'string' && raw.trim()) next.add(raw.trim().toLowerCase());
      else if (Array.isArray(raw)) {
        for (const v of raw) {
          if (typeof v === 'string' && v.trim()) next.add(v.trim().toLowerCase());
        }
      }
    }
    const p = e.path.replace(/\\/g, '/').toLowerCase();
    next.add(p);
  }
  cachedEntriesRef = idx.entries;
  cachedResolvedKeys = next;
  return next;
}

function isResolved(target: string): boolean {
  const t = target.trim().toLowerCase();
  if (!t) return false;
  try {
    const idx = useWorkspaceIndexStore();
    if (!idx.ready || idx.entries.length === 0) return true; // assume valid until index ready
    if (idx.byStem.has(t)) return true;
    const keys = getResolvedKeySet(idx);
    if (keys.has(t)) return true;
    const norm = t.replace(/\\/g, '/');
    const noExt = norm.endsWith('.md') ? norm.slice(0, -3) : norm;
    for (const e of idx.entries) {
      const p = e.path.replace(/\\/g, '/').toLowerCase();
      if (p.endsWith(`/${norm}`) || p.endsWith(`/${noExt}`) || p.endsWith(`/${noExt}.md`)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

function isWikilinkSuppressedAt(state: EditorState, pos: number): boolean {
  const doc = state.doc;
  if (doc.lines >= 2 && doc.line(1).text.trim() === '---') {
    const lineNo = doc.lineAt(pos).number;
    const limit = Math.min(doc.lines, 120);
    for (let i = 2; i <= limit; i += 1) {
      const trimmed = doc.line(i).text.trim();
      if (trimmed === '---' || trimmed === '...') {
        if (lineNo <= i) return true;
        break;
      }
    }
  }
  const node = syntaxTree(state).resolveInner(pos, 1);
  for (let n: typeof node | null = node; n; n = n.parent) {
    if (
      n.name === 'FencedCode' ||
      n.name === 'CodeBlock' ||
      n.name === 'InlineCode' ||
      n.name === 'CodeText' ||
      n.name === 'CodeMark'
    ) {
      return true;
    }
  }
  return false;
}

class WikilinkWidget extends WidgetType {
  // 显式字段赋值（等价于构造器参数属性）：node --test 的 strip-only 模式
  // 不支持参数属性语法，lib 模块需要能被单测直接加载。
  inner: string;
  resolved: boolean;
  display: string;
  constructor(inner: string, resolved: boolean, display: string) {
    super();
    this.inner = inner;
    this.resolved = resolved;
    this.display = display;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = `cm-wikilink ${this.resolved ? 'cm-wikilink--ok' : 'cm-wikilink--missing'}`;
    span.textContent = this.display;
    span.title = this.resolved
      ? `Open ${this.inner} (Cmd/Ctrl+click)`
      : `${this.inner} not found in workspace — Cmd/Ctrl+click to create`;
    span.setAttribute('data-wikilink', this.inner);
    return span;
  }
  ignoreEvent(): boolean {
    return false;
  }
  eq(other: WidgetType): boolean {
    return (
      other instanceof WikilinkWidget &&
      other.inner === this.inner &&
      other.resolved === this.resolved &&
      other.display === this.display
    );
  }
}

const wikilinkMatcher = new MatchDecorator({
  regexp: WIKILINK_RE,
  decoration: (m, view, pos) => {
    if (isWikilinkSuppressedAt(view.state, pos)) return null;
    const inner = m[1] || '';
    const parsed = parseInner(inner);
    const display = parsed.alias || (parsed.heading ? `${parsed.target}#${parsed.heading}` : parsed.target);
    const resolved = isResolved(parsed.target);
    return Decoration.replace({
      widget: new WikilinkWidget(parsed.target, resolved, display),
    });
  },
});

class WikilinkPluginValue {
  decorations: DecorationSet;
  lastEntriesRef: unknown = null;
  constructor(view: EditorView) {
    try {
      this.lastEntriesRef = useWorkspaceIndexStore().entries;
    } catch {}
    this.decorations = wikilinkMatcher.createDeco(view);
  }
  update(update: ViewUpdate) {
    // IME composition guard (#108) — see cm-ime-guard.ts.
    const frozen = frozenDuringComposition(update, this.decorations);
    if (frozen) {
      this.decorations = frozen;
      return;
    }
    let currentEntries: unknown = this.lastEntriesRef;
    try {
      currentEntries = useWorkspaceIndexStore().entries;
    } catch {}
    if (
      currentEntries !== this.lastEntriesRef ||
      update.transactions.some(isImeSafeFlushTransaction)
    ) {
      this.lastEntriesRef = currentEntries;
      this.decorations = wikilinkMatcher.createDeco(update.view);
      return;
    }
    this.decorations = wikilinkMatcher.updateDeco(update, this.decorations);
  }
}

const wikilinkPlugin = ViewPlugin.fromClass(WikilinkPluginValue, {
  decorations: (v) => v.decorations,
  eventHandlers: {
    mousedown(e: MouseEvent) {
      const target = e.target as HTMLElement | null;
      if (!target) return false;
      const link = target.closest('.cm-wikilink');
      if (!link) return false;
      if (!(e.metaKey || e.ctrlKey)) return false;
      const inner = link.getAttribute('data-wikilink') || '';
      if (!inner) return false;
      e.preventDefault();
      // Defer resolution to App.vue (it has access to the files composable).
      window.dispatchEvent(new CustomEvent('solomd:wiki-open', { detail: { target: inner } }));
      return true;
    },
  },
});

const wikilinkTheme = EditorView.theme({
  '.cm-wikilink': {
    cursor: 'pointer',
    padding: '0 2px',
    borderRadius: '3px',
    transition: 'background 0.12s',
  },
  '.cm-wikilink--ok': {
    color: 'var(--accent, #ff9f40)',
    backgroundColor: 'color-mix(in srgb, var(--accent, #ff9f40) 12%, transparent)',
  },
  '.cm-wikilink--ok:hover': {
    backgroundColor: 'color-mix(in srgb, var(--accent, #ff9f40) 22%, transparent)',
    textDecoration: 'underline',
  },
  '.cm-wikilink--missing': {
    color: 'var(--text-muted, #888)',
    backgroundColor: 'transparent',
    border: '1px dashed color-mix(in srgb, currentColor 60%, transparent)',
    padding: '0 4px',
  },
  '.cm-wikilink--missing:hover': {
    color: '#d63939',
    borderColor: '#d63939',
  },
});

// ---- Autocomplete ---------------------------------------------------------

function wikilinkComplete(context: CompletionContext): CompletionResult | null {
  // #108: never run completion while an IME composition is active. With
  // autocompletion's activateOnTyping, every pinyin keystroke would start a
  // query whose accept() dispatches a transaction mid-composition, which
  // aborts the Sogou IME on Windows/WebView2 (intermittent "吃字"). Verified
  // via live trace: guarding the sources here eliminates the dropped chars.
  if (context.view?.composing) return null;
  // Match `[[query` up to cursor.
  const match = context.matchBefore(/\[\[([^\[\]\n]*)$/);
  if (!match) return null;
  const query = match.text.slice(2);
  if (!context.explicit && query.length === 0) {
    // Don't autoshow on empty `[[`; user can press Ctrl+Space if they want to.
    return null;
  }
  let entries: { stem: string; name: string; title: string | null }[] = [];
  try {
    const idx = useWorkspaceIndexStore();
    entries = idx.entries.map((e) => ({
      stem: e.stem,
      name: e.name,
      title: e.title || null,
    }));
  } catch {
    return null;
  }
  const q = query.toLowerCase();
  const ranked = entries
    .map((e) => {
      const stemLc = e.stem.toLowerCase();
      const titleLc = (e.title || '').toLowerCase();
      let score = 0;
      if (stemLc === q) score = 100;
      else if (stemLc.startsWith(q)) score = 90;
      else if (titleLc === q) score = 80;
      else if (titleLc.startsWith(q)) score = 70;
      else if (stemLc.includes(q)) score = 50;
      else if (titleLc.includes(q)) score = 40;
      return { e, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.e.stem.localeCompare(b.e.stem))
    .slice(0, 30);

  const options: Completion[] = ranked.map(({ e }) => ({
    label: e.stem,
    detail: e.title && e.title !== e.stem ? e.title : undefined,
    apply: (view: EditorView, _completion: Completion, from: number, to: number) => {
      // Avoid duplicate `]]]]` if auto-closing brackets already placed `]]` after cursor.
      const after = view.state.doc.sliceString(to, Math.min(to + 2, view.state.doc.length));
      const insertText = after === ']]' ? e.stem : `${e.stem}]]`;
      const cursorTarget = from + e.stem.length + 2;
      view.dispatch({
        changes: { from, to, insert: insertText },
        selection: { anchor: Math.min(cursorTarget, from + insertText.length + (after === ']]' ? 2 : 0)) },
      });
    },
  }));
  return {
    from: match.from + 2, // after the `[[`
    options,
    validFor: /^[^\[\]\n]*$/,
  };
}

/** Decoration + click + theme only (no autocompletion). The matching
 * `wikilinkComplete` source is exported separately and combined in
 * Editor.vue with the other markdown autocompletion sources, since CM6
 * doesn't allow multiple `autocompletion({ override })` extensions to
 * coexist. */
export function wikilinkExtension(): Extension {
  return [wikilinkPlugin, wikilinkTheme];
}

export { wikilinkComplete };
