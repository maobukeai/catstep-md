/**
 * cm-slash-commands.ts — Aurora Categorized "/" Slash Command Popup 2.0.
 *
 * Triggered when the user types `/` at the start of a line or after
 * whitespace in a markdown buffer.
 *   - Empty query browse mode: grouped by `SlashCategory` with localized
 *     section headers.
 *   - Active query filter mode: flat relevance-ranked list supporting
 *     English ids, Pinyin keywords, and localized CJK labels.
 *   - Touch-safe tap-to-insert (without blurring the editor) + automatic
 *     viewport boundary clamping for desktop & mobile viewports.
 */

import {
  StateField,
  StateEffect,
  Prec,
  type Extension,
  type EditorState,
} from '@codemirror/state';
import {
  EditorView,
  keymap,
  showTooltip,
  type Tooltip,
  type TooltipView,
} from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';

import { useI18n } from '../i18n';
import {
  SLASH_BLOCKS,
  SLASH_CATEGORY_ORDER,
  SLASH_CATEGORY_I18N_KEYS,
  SLASH_CATEGORY_FALLBACK_LABELS,
  filterBlocks,
  expandSnippet,
  type SlashBlock,
  type SlashCategory,
} from './slash-blocks';

// ---------------------------------------------------------------------------
// Public types — keep label/hint overridable for i18n.
// ---------------------------------------------------------------------------

export interface SlashCommandsConfig {
  /** Reactive on/off. Returning false disables the trigger entirely. */
  enabled: () => boolean;
  /**
   * Per-id label overrides (also queried for category keys like `catHeadings`).
   * Optional — falls back to `slash.*` i18n keys and built-in English labels.
   */
  labelFor?: (id: string) => string | undefined;
  /** Per-id hint overrides. */
  hintFor?: (id: string) => string | undefined;
  /** Localized "no results" template — `{query}` is replaced. */
  emptyHint?: (query: string) => string;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface SlashState {
  /** Position of the leading `/` character. */
  triggerPos: number;
  /** End of the typed query (cursor position). */
  end: number;
  /** Substring after `/`, filter source. */
  query: string;
  /** Currently highlighted entry in the visible flat list. */
  selectedIndex: number;
}

const setSlashState = StateEffect.define<SlashState | null>();

const slashStateField = StateField.define<SlashState | null>({
  create: () => null,
  update(value, tr) {
    // Explicit set-effects win.
    for (const e of tr.effects) {
      if (e.is(setSlashState)) {
        value = e.value;
      }
    }
    if (!value) return null;

    // If the doc changed, walk the change set and remap our trigger /
    // end positions. A change that removes the leading `/` cancels.
    if (tr.docChanged) {
      const triggerPos = tr.changes.mapPos(value.triggerPos, -1);
      if (triggerPos >= tr.state.doc.length) return null;
      const ch = tr.state.doc.sliceString(triggerPos, triggerPos + 1);
      if (ch !== '/') return null;
      // Cursor must still be on the same line as the trigger.
      const triggerLine = tr.state.doc.lineAt(triggerPos);
      const sel = tr.state.selection.main.head;
      if (sel < triggerPos || sel > triggerLine.to) return null;
      const newQuery = tr.state.doc.sliceString(triggerPos + 1, sel);
      // Cancel on whitespace / newlines / common terminators in the query.
      if (/[\s,;\n]/.test(newQuery)) return null;
      value = { ...value, end: sel, query: newQuery, selectedIndex: 0 };
      return value;
    }

    // No doc change — selection may still have moved (Esc / arrow).
    if (tr.selection) {
      const sel = tr.state.selection.main.head;
      if (sel < value.triggerPos) return null;
      const triggerLine = tr.state.doc.lineAt(value.triggerPos);
      if (sel > triggerLine.to) return null;
      const newEnd = Math.max(value.triggerPos + 1, sel);
      const newQuery = tr.state.doc.sliceString(value.triggerPos + 1, newEnd);
      if (/[\s,;\n]/.test(newQuery)) return null;
      value = { ...value, end: newEnd, query: newQuery };
    }
    return value;
  },
  provide: (f) =>
    showTooltip.compute([f], (state) => {
      const v = state.field(f);
      if (!v) return null;
      return buildTooltip(v);
    }),
});

// ---------------------------------------------------------------------------
// Localized lookup + visible-order resolution
// ---------------------------------------------------------------------------

let activeConfig: SlashCommandsConfig | null = null;

function translateSlashKey(subKey: string): string | undefined {
  try {
    const { t } = useI18n();
    const fullKey = `slash.${subKey}`;
    const value = t(fullKey);
    return value && value !== fullKey ? value : undefined;
  } catch {
    return undefined;
  }
}

function localizedLabelForId(id: string): string | undefined {
  return activeConfig?.labelFor?.(id) ?? translateSlashKey(id);
}

function labelOf(b: SlashBlock): string {
  return localizedLabelForId(b.id) ?? b.label;
}

function categoryLabelOf(cat: SlashCategory): string {
  const key = SLASH_CATEGORY_I18N_KEYS[cat];
  return (
    activeConfig?.labelFor?.(key) ??
    translateSlashKey(key) ??
    SLASH_CATEGORY_FALLBACK_LABELS[cat]
  );
}

function hintOf(b: SlashBlock): string {
  return activeConfig?.hintFor?.(b.id) ?? b.hint;
}

function emptyHintFor(query: string): string {
  return (
    activeConfig?.emptyHint?.(query) ??
    `No commands match "${query}" · Esc to dismiss`
  );
}

function groupedBrowseBlocks(blocks: SlashBlock[]): SlashBlock[] {
  const buckets = new Map<SlashCategory, SlashBlock[]>();
  for (const cat of SLASH_CATEGORY_ORDER) buckets.set(cat, []);
  for (const b of blocks) {
    const list = buckets.get(b.category);
    if (list) list.push(b);
  }
  const ordered: SlashBlock[] = [];
  for (const cat of SLASH_CATEGORY_ORDER) {
    const list = buckets.get(cat);
    if (list && list.length > 0) ordered.push(...list);
  }
  return ordered;
}

function getVisibleBlocks(blocks: SlashBlock[], query: string): SlashBlock[] {
  const trimmed = query.trim();
  if (!trimmed) return groupedBrowseBlocks(blocks);

  const base = filterBlocks(blocks, trimmed, localizedLabelForId);
  const q = trimmed.toLowerCase();
  const seen = new Set(base.map((b) => b.id));
  const extra: SlashBlock[] = [];
  for (const b of blocks) {
    if (seen.has(b.id)) continue;
    if (hintOf(b).toLowerCase().includes(q)) {
      extra.push(b);
    }
  }
  return [...base, ...extra];
}

// ---------------------------------------------------------------------------
// Tooltip rendering (Aurora Glass Card + Categories + Touch & Viewport Guard)
// ---------------------------------------------------------------------------

function buildTooltip(state: SlashState): Tooltip {
  return {
    pos: state.triggerPos,
    above: false,
    strictSide: false,
    arrow: false,
    create: (view) => renderPopup(view, state),
  };
}

function renderPopup(view: EditorView, initial: SlashState): TooltipView {
  const root = document.createElement('div');
  root.className = 'cm-slash-popup';
  root.setAttribute('role', 'listbox');
  root.setAttribute('aria-label', 'Slash commands');

  // Keep editor focused when tapping/clicking anywhere inside the popup chrome
  // (e.g. category headers or scrollbar area) on desktop pointers.
  root.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
  });

  let lastQuery = '<NEVER>';
  let lastSelectedIndex = -1;
  let rowEls: HTMLDivElement[] = [];
  let rafId: number | null = null;

  const clampToViewport = () => {
    if (typeof window === 'undefined' || !root.isConnected) return;
    root.style.marginLeft = '';
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vh > 0) {
      const cap = Math.max(150, Math.min(264, Math.floor(vh - 24)));
      root.style.maxHeight = `${cap}px`;
    }
    const rect = root.getBoundingClientRect();
    if (rect.width <= 0 || vw <= 0) return;
    let shiftX = 0;
    if (rect.right > vw - margin) {
      shiftX = vw - margin - rect.right;
      if (rect.left + shiftX < margin) {
        shiftX = margin - rect.left;
      }
    } else if (rect.left < margin) {
      shiftX = margin - rect.left;
    }
    if (Math.abs(shiftX) > 0.5) {
      root.style.marginLeft = `${Math.round(shiftX)}px`;
    }
  };

  const scheduleClamp = () => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      clampToViewport();
    });
  };

  const createRowEl = (b: SlashBlock, flatIndex: number): HTMLDivElement => {
    const row = document.createElement('div');
    row.className = 'cm-slash-row';
    row.setAttribute('role', 'option');
    row.setAttribute('data-id', b.id);
    row.setAttribute('data-category', b.category);
    if (b.id.startsWith('callout_')) {
      row.setAttribute('data-callout', b.id.slice('callout_'.length));
    }

    const icon = document.createElement('span');
    icon.className = 'cm-slash-icon';
    icon.textContent = b.icon;
    row.appendChild(icon);

    const label = document.createElement('span');
    label.className = 'cm-slash-label';
    label.textContent = labelOf(b);
    row.appendChild(label);

    const hint = document.createElement('span');
    hint.className = 'cm-slash-hint';
    hint.textContent = hintOf(b);
    row.appendChild(hint);

    let touchTracking = false;
    let touchStartX = 0;
    let touchStartY = 0;

    row.addEventListener('mousedown', (ev) => {
      // Prevent the editor losing focus before click runs.
      ev.preventDefault();
    });

    row.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType !== 'touch') {
        ev.preventDefault();
      }
    });

    row.addEventListener(
      'touchstart',
      (ev) => {
        if (ev.touches.length !== 1) {
          touchTracking = false;
          return;
        }
        touchTracking = true;
        touchStartX = ev.touches[0].clientX;
        touchStartY = ev.touches[0].clientY;
      },
      { passive: true },
    );

    row.addEventListener('touchend', (ev) => {
      if (!touchTracking) return;
      touchTracking = false;
      const touch = ev.changedTouches[0];
      if (!touch) return;
      const dx = Math.abs(touch.clientX - touchStartX);
      const dy = Math.abs(touch.clientY - touchStartY);
      if (dx < 10 && dy < 10) {
        // Direct touch tap: prevent blur/delayed synthetic click and insert immediately.
        ev.preventDefault();
        ev.stopPropagation();
        const cur = view.state.field(slashStateField, false);
        if (!cur) return;
        insertBlock(view, cur, b);
      }
    });

    row.addEventListener('touchcancel', () => {
      touchTracking = false;
    });

    row.addEventListener('click', (ev) => {
      ev.preventDefault();
      const cur = view.state.field(slashStateField, false);
      if (!cur) return;
      insertBlock(view, cur, b);
    });

    row.addEventListener('mousemove', () => {
      // v4.5.x issue #93 — use mousemove (not mouseenter) so wheel-scrolling
      // the popup doesn't hijack the active selection under a stationary cursor.
      const cur = view.state.field(slashStateField, false);
      if (!cur || cur.selectedIndex === flatIndex) return;
      view.dispatch({
        effects: setSlashState.of({ ...cur, selectedIndex: flatIndex }),
      });
    });

    return row;
  };

  /**
   * Build the row DOM ONCE per filter-result change. Selected-index updates
   * (the keyboard hot path) just toggle the active class on the existing rows.
   */
  const rebuildRows = (filtered: SlashBlock[], isGrouped: boolean) => {
    root.replaceChildren();
    rowEls = [];

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cm-slash-empty';
      empty.textContent = emptyHintFor(lastQuery);
      root.appendChild(empty);
      scheduleClamp();
      return;
    }

    let lastCat: SlashCategory | null = null;
    filtered.forEach((b, i) => {
      if (isGrouped && b.category !== lastCat) {
        lastCat = b.category;
        const header = document.createElement('div');
        header.className = 'cm-slash-category';
        header.setAttribute('role', 'presentation');
        header.setAttribute('data-category', b.category);
        header.textContent = categoryLabelOf(b.category);
        root.appendChild(header);
      }
      const row = createRowEl(b, i);
      root.appendChild(row);
      rowEls.push(row);
    });

    scheduleClamp();
  };

  const setActive = (idx: number) => {
    for (let i = 0; i < rowEls.length; i++) {
      const active = i === idx;
      rowEls[i].classList.toggle('cm-slash-row--active', active);
      rowEls[i].setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) {
        rowEls[i].scrollIntoView({ block: 'nearest' });
      }
    }
  };

  const repaint = (s: SlashState) => {
    const filtered = getVisibleBlocks(SLASH_BLOCKS, s.query);
    const clamped = clampIndex(s.selectedIndex, filtered.length);
    const queryChanged = s.query !== lastQuery;
    const indexChanged = clamped !== lastSelectedIndex;
    if (!queryChanged && !indexChanged) return;
    if (queryChanged) {
      lastQuery = s.query;
      rebuildRows(filtered, s.query.trim().length === 0);
      setActive(clamped);
    } else {
      setActive(clamped);
    }
    lastSelectedIndex = clamped;
  };

  repaint(initial);

  return {
    dom: root,
    offset: { x: 0, y: 6 },
    update: (u) => {
      const s = u.state.field(slashStateField, false);
      if (!s) return;
      repaint(s);
    },
    mount: () => {
      scheduleClamp();
    },
    destroy: () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastQuery = '<NEVER>';
      lastSelectedIndex = -1;
      rowEls = [];
    },
  };
}

function clampIndex(i: number, len: number): number {
  if (len === 0) return 0;
  if (i < 0) return 0;
  if (i >= len) return len - 1;
  return i;
}

// ---------------------------------------------------------------------------
// Inserting
// ---------------------------------------------------------------------------

function insertBlock(view: EditorView, state: SlashState, block: SlashBlock): void {
  const sel = view.state.selection.main;
  const replaceFrom = state.triggerPos;
  const replaceTo = Math.max(state.end, sel.head);
  const expanded = expandSnippet(block.snippet, '', new Date());
  view.dispatch({
    changes: { from: replaceFrom, to: replaceTo, insert: expanded.text },
    selection: { anchor: replaceFrom + expanded.cursorOffset },
    effects: setSlashState.of(null),
    scrollIntoView: true,
  });
  view.focus();
}

// ---------------------------------------------------------------------------
// Trigger detection — runs on every doc change, opens the popup when
// the user types `/` at line start or after whitespace.
// ---------------------------------------------------------------------------

function isTriggerPosition(state: EditorState, pos: number): boolean {
  if (pos <= 0) return true;
  const line = state.doc.lineAt(pos);
  if (pos === line.from) return true;
  const prevCh = state.doc.sliceString(pos - 1, pos);
  return /\s/.test(prevCh);
}

function isInsideCodeContext(state: EditorState, pos: number): boolean {
  const node = syntaxTree(state).resolveInner(pos, -1);
  for (let n: typeof node | null = node; n; n = n.parent) {
    const name = n.name;
    if (
      name === 'FencedCode' ||
      name === 'CodeBlock' ||
      name === 'InlineCode' ||
      name === 'CodeMark' ||
      name === 'CodeText' ||
      name === 'CodeInfo'
    ) {
      return true;
    }
  }
  return false;
}

function makeUpdateListener(config: SlashCommandsConfig) {
  return EditorView.updateListener.of((u) => {
    if (!u.docChanged) return;
    if (!config.enabled()) return;
    if (u.view.composing) return;
    const isTypedInput = u.transactions.some(
      (tr) =>
        tr.isUserEvent('input.type') ||
        (tr.isUserEvent('input') &&
          !tr.isUserEvent('input.paste') &&
          !tr.isUserEvent('input.drop')),
    );
    if (!isTypedInput) return;

    const cur = u.state.field(slashStateField, false);
    if (cur) return; // already open — the StateField update path handles refinement

    // Was the most recent change a single `/` insertion?
    let inserted = '';
    let insertPos = -1;
    u.changes.iterChanges((_fA, _tA, fB, tB, ins) => {
      if (insertPos !== -1) return;
      if (ins.length === 0) return;
      inserted = ins.toString();
      insertPos = tB;
      void fB;
    });
    if (inserted !== '/') return;
    const triggerPos = insertPos - 1;

    if (!isTriggerPosition(u.state, triggerPos)) return;
    if (isInsideCodeContext(u.state, triggerPos)) return;

    u.view.dispatch({
      effects: setSlashState.of({
        triggerPos,
        end: insertPos,
        query: '',
        selectedIndex: 0,
      }),
    });
  });
}

// ---------------------------------------------------------------------------
// Keymap — only active when popup is open.
// ---------------------------------------------------------------------------

function navigate(view: EditorView, delta: number): boolean {
  const s = view.state.field(slashStateField, false);
  if (!s) return false;
  const filtered = getVisibleBlocks(SLASH_BLOCKS, s.query);
  if (filtered.length === 0) return true;
  const next = (s.selectedIndex + delta + filtered.length) % filtered.length;
  view.dispatch({ effects: setSlashState.of({ ...s, selectedIndex: next }) });
  return true;
}

function dismissPopup(view: EditorView): boolean {
  const s = view.state.field(slashStateField, false);
  if (!s) return false;
  view.dispatch({ effects: setSlashState.of(null) });
  return true;
}

function commitSelected(view: EditorView): boolean {
  const s = view.state.field(slashStateField, false);
  if (!s) return false;
  const filtered = getVisibleBlocks(SLASH_BLOCKS, s.query);
  if (filtered.length === 0) {
    view.dispatch({ effects: setSlashState.of(null) });
    return false;
  }
  const block = filtered[clampIndex(s.selectedIndex, filtered.length)];
  insertBlock(view, s, block);
  return true;
}

const popupKeymap = Prec.highest(
  keymap.of([
    { key: 'ArrowDown', run: (v) => navigate(v, 1) },
    { key: 'ArrowUp', run: (v) => navigate(v, -1) },
    { key: 'Tab', run: (v) => navigate(v, 1) },
    { key: 'Shift-Tab', run: (v) => navigate(v, -1) },
    { key: 'Enter', run: commitSelected },
    { key: 'Escape', run: dismissPopup },
  ]),
);

// ---------------------------------------------------------------------------
// Theme (Aurora glass baseline; extended in styles/markdown-layout.css)
// ---------------------------------------------------------------------------

const slashTheme = EditorView.theme({
  '.cm-tooltip.cm-slash-popup, .cm-slash-popup': {
    width: '224px',
    maxWidth: 'calc(100vw - 16px)',
    maxHeight: 'min(264px, calc(100vh - 24px))',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    background: 'color-mix(in srgb, var(--bg-elev, var(--bg, #fff)) 94%, transparent)',
    backdropFilter: 'blur(14px) saturate(140%)',
    WebkitBackdropFilter: 'blur(14px) saturate(140%)',
    border: '1px solid var(--border, rgba(0, 0, 0, 0.12))',
    borderRadius: '8px',
    boxShadow: '0 8px 24px rgba(15, 23, 42, 0.14), 0 1px 4px rgba(15, 23, 42, 0.08)',
    padding: '4px',
    fontSize: '12px',
    fontFamily: 'var(--font-ui, inherit)',
    color: 'var(--text, #222)',
    userSelect: 'none',
    zIndex: '40',
  },
  '.cm-slash-category': {
    padding: '4px 8px 2px',
    fontSize: '10px',
    fontWeight: '600',
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
    color: 'var(--text-faint, #888)',
    lineHeight: '1.2',
  },
  '.cm-slash-category:not(:first-child)': {
    marginTop: '3px',
    paddingTop: '5px',
    borderTop: '1px solid color-mix(in srgb, var(--border, rgba(0, 0, 0, 0.08)) 65%, transparent)',
  },
  '.cm-slash-row': {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    height: '26px',
    padding: '3px 8px',
    borderRadius: '5px',
    cursor: 'pointer',
    fontSize: '12px',
    lineHeight: '1.25',
    boxSizing: 'border-box',
    touchAction: 'manipulation',
    transition: 'background-color 0.1s ease, color 0.1s ease',
  },
  '.cm-slash-row--active': {
    background: 'color-mix(in srgb, var(--accent, #2563eb) 12%, var(--bg-hover, rgba(0, 0, 0, 0.05)))',
  },
  '.cm-slash-icon': {
    display: 'inline-flex',
    width: '18px',
    minWidth: '18px',
    height: '18px',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    color: 'var(--text-muted, #666)',
    borderRadius: '0',
    fontFamily: 'var(--font-mono, "JetBrains Mono", Menlo, monospace)',
    fontSize: '11px',
    fontWeight: '600',
  },
  '.cm-slash-label': {
    flex: '1 1 auto',
    fontWeight: '500',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '.cm-slash-hint': {
    flex: '0 0 auto',
    color: 'var(--text-faint, #999)',
    fontSize: '11px',
    opacity: '0.82',
    fontFamily: 'var(--font-mono, "JetBrains Mono", Menlo, monospace)',
  },
  '.cm-slash-empty': {
    padding: '8px 10px',
    color: 'var(--text-faint, #999)',
    fontSize: '11.5px',
    lineHeight: '1.4',
  },
});

// ---------------------------------------------------------------------------
// Public extension factory
// ---------------------------------------------------------------------------

/**
 * CodeMirror 6 extension that adds a categorized slash-command popup to a
 * markdown editor.
 */
export function slashCommandsExtension(config: SlashCommandsConfig): Extension {
  activeConfig = config;
  return [slashStateField, makeUpdateListener(config), popupKeymap, slashTheme];
}
