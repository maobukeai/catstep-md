/**
 * CodeMirror 6 block-level live-preview decorations for Markdown.
 *
 * Two block widgets, both gated on the cursor NOT being in the matched
 * block (move cursor in → source comes back):
 *
 *   1. **Image lines.** A line whose content is only `![alt](url)` (whitespace
 *      around it is fine, no other text) renders as an `<img>` element.
 *      Falls back to the source line if the image can't load.
 *
 *   2. **Tables.** A contiguous block of pipe-delimited lines with a
 *      separator row (the standard GFM table shape) renders as a real
 *      `<table>`. Tables don't need `extractImageRoot`, just markdown-it
 *      run on the source slice.
 *
 * This is the v3.6 implementation of issue #44 — "live edit should support
 * image / table live render". Companion to `cm-live-preview.ts` which
 * handles inline marker hiding.
 */

import { RangeSetBuilder, StateField, StateEffect, Prec, EditorSelection, Transaction, EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { CodeBlockWidget, renderedCodeBlocks } from './cm-code-block';
import { isDragging, isDragEndTransaction } from './cm-drag-aware';
import { frozenFieldDuringComposition, isImeSafeFlushTransaction, prepareImeSafeReveal } from './cm-ime-guard';
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  WidgetType,
} from '@codemirror/view';

// Block decorations (Decoration.replace with `block: true`) MUST come from a
// StateField — CM6 throws "Block decorations may not be specified via plugins"
// if a ViewPlugin emits them. So this whole module is a state field, not a
// view plugin. `relayoutEffect` lets the async Mermaid render (and any other
// out-of-band trigger) ask the field to recompute.
const relayoutEffect = StateEffect.define<null>();
import {
  installSvgImageFallbacks,
  isLocalSvgPath,
  resolveImagePath,
  resolveImageSrc,
  rewriteImageUrls,
} from './image-resolve';
import { renderMarkdown, renderInlineMarkdown, extractImageRoot } from './markdown';
import { markdownCodeBlocks } from './markdown-structure';
import { openExternalUrl } from './open-external';
import { findHtmlBlockEnd } from './html-live-render';
import { attachTableScrollFrame } from './table-scroll';
import { wrapScrollableTables, cleanupScrollableTables } from './markdown-layout';
import { caretTouchesInline } from './cm-live-render';
import {
  parseTable,
  findMarkdownTables,
  serializeTable,
  insertRow,
  setCell,
  type TableModel,
} from './markdown-table';
import { plantumlSvgUrl } from './plantuml';
import { getMermaid } from './mermaid-lazy';
import 'katex/contrib/mhchem';
import katex from 'katex';
import {
  parseTldrawFence,
  TLDRAW_DEFAULT_HEIGHT,
  type BoardThemeTokens,
} from './tldraw-board';

// v4.3.0 issue #57a — live-render math + Mermaid blocks in the editor.
// Mermaid is async; we render lazily into a counter-keyed cache so the
// widget toDOM() can pull a ready SVG without re-rendering. The cache is
// keyed on source text → SVG so the same diagram across multiple panes
// renders once.
//
// Both caches below are treated as LRU (recency refreshed on read, oldest
// entry evicted past the cap) — a long session can accumulate hundreds of
// distinct diagrams/images and the maps used to grow without bound.
const MERMAID_CACHE_MAX = 60;
const IMAGE_SIZE_CACHE_MAX = 400;

function lruTouch<T>(map: Map<string, T>, key: string, max: number): void {
  const hit = map.get(key);
  if (hit !== undefined) {
    map.delete(key);
    map.set(key, hit);
  }
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

const mermaidSvgCache = new Map<string, { svg: string | null; error: string | null }>();
let mermaidIdSeq = 0;
const liveBoardSnapshots = new Map<string, string>();
let activeToolbarTableEl: HTMLElement | null = null;

function mermaidCacheKey(source: string, theme: 'dark' | 'light'): string {
  return `${theme}\0${source}`;
}

async function ensureMermaidRendered(source: string, theme: 'dark' | 'light'): Promise<void> {
  const key = mermaidCacheKey(source, theme);
  if (mermaidSvgCache.has(key)) {
    lruTouch(mermaidSvgCache, key, MERMAID_CACHE_MAX);
    return;
  }
  // Reserve the slot first so concurrent calls don't double-render.
  mermaidSvgCache.set(key, { svg: null, error: null });
  lruTouch(mermaidSvgCache, key, MERMAID_CACHE_MAX);
  try {
    const mermaid = await getMermaid();
    const id = `cm-mmd-${++mermaidIdSeq}`;
    const { svg } = await mermaid.render(id, source);
    mermaidSvgCache.set(key, { svg, error: null });
    lruTouch(mermaidSvgCache, key, MERMAID_CACHE_MAX);
  } catch (e) {
    mermaidSvgCache.set(key, { svg: null, error: (e as Error).message });
  }
}

// Whole-line image with optional title, bracketed path, spaces, and balanced parentheses in filename.
export const IMAGE_LINE_RE = /^\s*!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+["'][^"']*["'])?\s*\)\s*$/;

// Images report their real height only after they load, and CM6 does not
// re-measure widget heights on its own — until something else triggers a
// measure, the height map (gutter numbers, scroll anchoring, click→pos
// mapping) is off by the full image height. Nudge the relayout plugin once
// per load burst, and remember natural sizes so re-rendered widgets reserve
// the right box up front (no layout shift at all on subsequent renders —
// `.cm-live-block img { max-width:100%; height:auto }` keeps the attribute
// pair behaving as an aspect-ratio hint, not a fixed size).
const imageNaturalSizes = new Map<string, { w: number; h: number }>();
let relayoutTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleImageRelayout(): void {
  if (relayoutTimer) return;
  relayoutTimer = setTimeout(() => {
    relayoutTimer = null;
    try {
      window.dispatchEvent(new CustomEvent('solomd:cm-relayout'));
    } catch {}
  }, 50);
}

export function trackImageHeights(root: HTMLElement): void {
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const cached = imageNaturalSizes.get(img.src);
    if (cached) lruTouch(imageNaturalSizes, img.src, IMAGE_SIZE_CACHE_MAX);
    if (cached && !img.hasAttribute('width') && !img.hasAttribute('height')) {
      img.width = cached.w;
      img.height = cached.h;
    }
    const done = () => {
      if (img.naturalWidth && img.naturalHeight) {
        imageNaturalSizes.set(img.src, { w: img.naturalWidth, h: img.naturalHeight });
        lruTouch(imageNaturalSizes, img.src, IMAGE_SIZE_CACHE_MAX);
      }
      scheduleImageRelayout();
    };
    if (img.complete && img.naturalWidth > 0) {
      // Cache hit with valid size already loaded: record natural size without extra relayout churn.
      imageNaturalSizes.set(img.src, { w: img.naturalWidth, h: img.naturalHeight });
      lruTouch(imageNaturalSizes, img.src, IMAGE_SIZE_CACHE_MAX);
      continue;
    }
    if (img.complete) {
      done();
      continue;
    }
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  }
}

class ImageWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
    private readonly localPath: string | null = null,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.localPath === this.localPath;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-block cm-live-block--image';
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.loading = 'lazy';
    img.draggable = false;
    if (this.localPath) img.dataset.solomdLocalSrc = this.localPath;
    const showBroken = () => {
      wrap.classList.add('cm-live-block--broken');
      wrap.textContent = `🖼 ${this.alt || this.src}`;
    };
    img.onerror = () => {
      if (this.localPath) return;
      showBroken();
    };
    wrap.appendChild(img);
    installSvgImageFallbacks(wrap, showBroken);
    trackImageHeights(wrap);
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

const tableScrollDisposers = new WeakMap<HTMLElement, () => void>();

interface TableController {
  model: TableModel;
  from: number;
  to: number;
  source: string;
  activeCell: { cell: HTMLTableCellElement; row: number; col: number } | null;
  announce: () => void;
}

class TableWidget extends WidgetType {
  readonly parsedModel: TableModel | null;

  constructor(
    readonly source: string,
    readonly blockFrom: number,
    readonly blockTo: number,
    private readonly opts?: BlockOptions,
  ) {
    super();
    this.parsedModel = parseTable(source);
  }

  eq(other: TableWidget): boolean {
    return (
      other.source === this.source &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo
    );
  }

  ignoreEvent(): boolean {
    // When editing inside the table, let all pointer, keyboard, and input events
    // pass through directly to the cell contenteditable so IME, typing, selection,
    // and Tab navigation work smoothly without CodeMirror intercepting them.
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-block cm-live-block--table cm-live-table-interactive';
    (wrap as any).__tableWidget = this;
    (wrap as any).__cmView = view;

    const model = this.parsedModel;
    if (!model) {
      const html = renderMarkdown(this.source);
      wrap.innerHTML = html;
      wrapScrollableTables(wrap, this.opts?.getTableLabel?.() || '');
      tableScrollDisposers.set(wrap, () => cleanupScrollableTables(wrap));
      trackImageHeights(wrap);
      return wrap;
    }

    const table = document.createElement('table');
    table.className = 'cm-interactive-table';
    this.renderTableContent(table, model, view, wrap);
    const frame = document.createElement('div');
    frame.className = 'md-table-frame';
    wrap.appendChild(frame);
    tableScrollDisposers.set(wrap, attachTableScrollFrame(
      frame, table, this.opts?.getTableLabel?.() || '', () => view.requestMeasure?.(),
      undefined, () => window.dispatchEvent(new CustomEvent('solomd:table-toolbar-hide')),
    ));
    trackImageHeights(wrap);
    return wrap;
  }

  private renderTableContent(
    table: HTMLTableElement,
    model: TableModel,
    view: EditorView,
    wrap: HTMLElement,
  ) {
    table.innerHTML = '';

    const current: TableController = {
      model, from: this.blockFrom, to: this.blockTo, source: this.source,
      activeCell: null, announce: () => {},
    };
    (wrap as any).__tableController = current;
    const resolveCurrent = () => {
      // During the IME/input quiet period the StateField maps its ranges
      // without creating new widget values. CM may also reuse an equal value
      // without calling updateDOM. Read the live decoration range, rather
      // than relying on either widget's stored offsets in those cases.
      const widget = (wrap as any).__tableWidget as TableWidget;
      let range: { from: number; to: number } | null = null;
      for (const decorations of view.state.facet(EditorView.decorations)) {
        if (typeof decorations === 'function') continue;
        decorations.between(0, view.state.doc.length, (from, to, decoration) => {
          const candidate = decoration.spec.widget;
          if (candidate === widget || (candidate instanceof TableWidget && widget.eq(candidate))) {
            range = { from, to };
            return false;
          }
        });
        if (range) break;
      }
      if (!range) return null;
      const { from, to } = range as { from: number; to: number };
      const source = view.state.doc.sliceString(from, to);
      if (source !== current.source) {
        // A toolbar operation/undo may also land during the quiet period.
        // Preserve its latest values when the unchanged cell grid is reused.
        const model = parseTable(source);
        if (!model || model.header.length !== current.model.header.length ||
            model.rows.length !== current.model.rows.length) return null;
        current.model = model;
        current.source = source;
      }
      current.from = from;
      current.to = to;
      return { blockFrom: from, blockTo: to, source: current.source };
    };
    // All handlers and updateDOM share this object. A document edit before the
    // table changes its offsets without replacing its cell DOM.
    const commit = (update: (model: TableModel) => TableModel): boolean => {
      if (!resolveCurrent()) return false;
      const next = update(current.model);
      const source = serializeTable(next);
      if (source === current.source) return true;
      const structural = next.header.length !== current.model.header.length ||
        next.rows.length !== current.model.rows.length;
      // A changed grid must be mounted in this transaction so navigation can
      // target its new cells. Only end the quiet period, never a composition.
      const reveal = structural ? prepareImeSafeReveal(view) : undefined;
      if (reveal === null) return false;
      const { from, to } = current;
      current.model = next;
      current.source = source;
      current.to = from + source.length;
      view.dispatch({
        changes: { from, to, insert: source }, effects: reveal ? [reveal] : [],
        userEvent: 'input.table', annotations: structural ? [isolateHistory.of('full')] : [],
      });
      current.announce();
      return true;
    };
    current.announce = () => {
      const active = current.activeCell;
      if (!active || !resolveCurrent()) return;
      activeToolbarTableEl = wrap;
      const rect = wrap.getBoundingClientRect();
      window.dispatchEvent(new CustomEvent('solomd:table-toolbar-show', {
        detail: {
          view,
          top: rect.top - 42 > 45 ? rect.top - 42 : rect.bottom + 8,
          left: Math.max(12, Math.min(window.innerWidth - 440, rect.left + 16)),
          align: current.model.aligns[active.col] ?? null,
          canDeleteRow: active.row >= 0 && current.model.rows.length > 0,
          canDeleteCol: current.model.header.length > 1,
          blockFrom: current.from, blockTo: current.to,
          row: active.row, col: active.col, source: current.source,
          resolve: resolveCurrent,
        },
      }));
    };

    const colCount = current.model.header.length;
    const rowCount = current.model.rows.length;

    const focusCell = (targetRow: number, targetCol: number, blockFrom = current.from, allowOldWrap = true) => {
      const mounted = Array.from(view.dom?.querySelectorAll('.cm-live-block--table') ?? [])
        .find((el) => (el as any).__tableWidget?.blockFrom === blockFrom) ?? (allowOldWrap ? wrap : null);
      const el = mounted?.querySelector(
        `[data-row="${targetRow}"][data-col="${targetCol}"]`
      ) as HTMLElement | null;
      if (el) {
        el.focus();
        try {
          const sel = window.getSelection();
          if (sel) {
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } catch {}
        return true;
      }
      return false;
    };

    const appendRowAndFocus = (atRow: number, targetCol = 0) => {
      if (!commit((model) => insertRow(model, atRow))) return;
      focusCell(atRow, targetCol);
    };

    const decorateCellLinks = (el: HTMLElement) => {
      const links = el.querySelectorAll('a');
      links.forEach((a) => {
        const href = a.getAttribute('href') || '';
        if (href) {
          a.setAttribute('title', `Ctrl + 单击以访问链接: ${href}`);
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noopener noreferrer');
        }
      });
    };

    const setupCell = (cell: HTMLTableCellElement, r: number, c: number, rawVal: string) => {
      cell.setAttribute('contenteditable', 'true');
      cell.setAttribute('spellcheck', 'false');
      cell.dataset.row = String(r);
      cell.dataset.col = String(c);
      cell.dataset.raw = rawVal;
      cell.style.textAlign = current.model.aligns[c] || 'left';
      cell.innerHTML = renderInlineMarkdown(rawVal) || '<br>';
      decorateCellLinks(cell);

      cell.addEventListener('mousedown', (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        const link = target?.closest('a');
        if (link && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
        }
      });

      cell.addEventListener('click', (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        const link = target?.closest('a');
        if (link && (e.ctrlKey || e.metaKey)) {
          const href = link.getAttribute('href');
          if (href) {
            e.preventDefault();
            e.stopPropagation();
            void openExternalUrl(href);
          }
        }
      });

      let isComposing = false;

      cell.addEventListener('compositionstart', () => {
        isComposing = true;
      });

      cell.addEventListener('compositionend', () => {
        isComposing = false;
        onCellInput();
      });

      const onCellInput = () => {
        const val = cell.textContent || '';
        cell.dataset.raw = val;
        commit((model) => setCell(model, r, c, val));
      };

      cell.addEventListener('input', () => {
        if (isComposing) return;
        onCellInput();
      });

      cell.addEventListener('paste', (e: ClipboardEvent) => {
        e.preventDefault();
        const text = e.clipboardData?.getData('text/plain') || '';
        const clean = text.replace(/\r?\n/g, ' ');
        document.execCommand('insertText', false, clean);
      });

      cell.addEventListener('focus', () => {
        cell.classList.add('is-editing');
        const raw = cell.dataset.raw ?? '';
        if (cell.textContent !== raw) {
          cell.textContent = raw;
        }
        current.activeCell = { cell, row: r, col: c };
        current.announce();
      });

      cell.addEventListener('blur', () => {
        cell.classList.remove('is-editing');
        if (current.activeCell?.cell === cell) current.activeCell = null;
        const text = cell.textContent || '';
        cell.dataset.raw = text;
        cell.innerHTML = renderInlineMarkdown(text) || '<br>';
        decorateCellLinks(cell);
        window.dispatchEvent(new CustomEvent('solomd:table-toolbar-hide'));
      });

      cell.addEventListener('keydown', (e: KeyboardEvent) => {
        if (isComposing || e.isComposing || e.keyCode === 229) return;
        const key = e.key.toLowerCase();
        const historyShortcut = !e.altKey && (
          ((e.ctrlKey || e.metaKey) && key === 'z') ||
          (e.ctrlKey && !e.metaKey && !e.shiftKey && key === 'y')
        );
        if (historyShortcut) {
          const reveal = prepareImeSafeReveal(view);
          if (!reveal) return;
          // The nested contenteditable has a separate native history, which
          // cannot restore recreated grids. Always consume and use CM's stack.
          e.preventDefault();
          e.stopPropagation();
          const range = resolveCurrent();
          if (!range) { view.focus(); return; }
          view.dispatch({ effects: reveal });
          let from = range.blockFrom, to = range.blockTo;
          const command = key === 'y' || e.shiftKey ? redo : undo;
          const applied = command({ state: view.state, dispatch: (tr) => {
            from = tr.changes.mapPos(from, -1);
            to = tr.changes.mapPos(to, 1);
            view.dispatch(tr);
          } });
          if (!applied) return;
          const mounted = to > from && Array.from(view.dom.querySelectorAll('.cm-live-block--table'))
            .find((el) => (el as any).__tableWidget?.blockFrom === from);
          const model = mounted && ((mounted as any).__tableWidget as TableWidget).parsedModel;
          if (model && focusCell(Math.min(r, model.rows.length - 1), Math.min(c, model.header.length - 1), from, false)) return;
          window.dispatchEvent(new CustomEvent('solomd:table-toolbar-hide'));
          view.focus();
        } else if (e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) {
            if (r === -1) {
              if (c > 0) focusCell(-1, c - 1);
            } else if (r === 0) {
              if (c > 0) focusCell(0, c - 1);
              else focusCell(-1, colCount - 1);
            } else {
              if (c > 0) focusCell(r, c - 1);
              else focusCell(r - 1, colCount - 1);
            }
          } else {
            if (r === -1) {
              if (c < colCount - 1) focusCell(-1, c + 1);
              else {
                if (rowCount > 0) focusCell(0, 0);
                else appendRowAndFocus(0, 0);
              }
            } else if (r < rowCount - 1) {
              if (c < colCount - 1) focusCell(r, c + 1);
              else focusCell(r + 1, 0);
            } else {
              if (c < colCount - 1) focusCell(r, c + 1);
              else appendRowAndFocus(rowCount, 0);
            }
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (r === -1) {
            if (rowCount > 0) focusCell(0, c);
            else appendRowAndFocus(0, c);
          } else if (r < rowCount - 1) {
            focusCell(r + 1, c);
          } else {
            appendRowAndFocus(rowCount, c);
          }
        } else if (e.key === 'ArrowUp') {
          if (r > 0) {
            e.preventDefault();
            focusCell(r - 1, c);
          } else if (r === 0) {
            e.preventDefault();
            focusCell(-1, c);
          }
        } else if (e.key === 'ArrowDown') {
          if (r === -1 && rowCount > 0) {
            e.preventDefault();
            focusCell(0, c);
          } else if (r >= 0 && r < rowCount - 1) {
            e.preventDefault();
            focusCell(r + 1, c);
          }
        } else if (e.key === 'Escape') {
          cell.blur();
          view.focus();
        }
      });
    };

    // Header
    const thead = document.createElement('thead');
    const trHead = document.createElement('tr');
    for (let c = 0; c < colCount; c++) {
      const th = document.createElement('th');
      setupCell(th, -1, c, current.model.header[c] || '');
      trHead.appendChild(th);
    }
    thead.appendChild(trHead);
    table.appendChild(thead);

    // Body
    const tbody = document.createElement('tbody');
    for (let r = 0; r < rowCount; r++) {
      const tr = document.createElement('tr');
      for (let c = 0; c < colCount; c++) {
        const td = document.createElement('td');
        setupCell(td, r, c, current.model.rows[r]?.[c] || '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const wrap = dom;
    const oldWidget = (wrap as any).__tableWidget as TableWidget | undefined;

    if (!this.parsedModel || !oldWidget || !oldWidget.parsedModel) {
      return false;
    }

    const oldModel = oldWidget.parsedModel;
    const newModel = this.parsedModel;

    // If structure changed (different number of rows/cols), recreate via toDOM
    if (
      oldModel.header.length !== newModel.header.length ||
      oldModel.rows.length !== newModel.rows.length
    ) {
      return false;
    }

    const table = wrap.querySelector('table');
    if (!table) return false;

    const current = (wrap as any).__tableController as TableController | undefined;
    if (!current) return false;
    // TileCache may retry a rejected candidate. Publish identity only after
    // all compatibility checks so a failed grid probe cannot poison a retry.
    (wrap as any).__tableWidget = this;
    (wrap as any).__cmView = view;
    current.model = newModel;
    current.from = this.blockFrom;
    current.to = this.blockTo;
    current.source = this.source;

    const activeEl = document.activeElement;

    // Header
    const ths = table.querySelectorAll('thead th');
    ths.forEach((thEl, c) => {
      const el = thEl as HTMLElement;
      el.style.textAlign = newModel.aligns[c] || 'left';
      const val = newModel.header[c] || '';
      el.dataset.raw = val;
      if (el !== activeEl) {
        el.innerHTML = renderInlineMarkdown(val) || '<br>';
        el.querySelectorAll('a').forEach((a) => {
          const href = a.getAttribute('href') || '';
          if (href) {
            a.setAttribute('target', '_blank');
            a.setAttribute('rel', 'noopener noreferrer');
          }
        });
      } else if (el.textContent !== val) {
        el.textContent = val;
      }
    });

    // Body
    const trs = table.querySelectorAll('tbody tr');
    trs.forEach((trEl, r) => {
      const tds = trEl.querySelectorAll('td');
      tds.forEach((tdEl, c) => {
        const el = tdEl as HTMLElement;
        el.style.textAlign = newModel.aligns[c] || 'left';
        const val = newModel.rows[r]?.[c] || '';
        el.dataset.raw = val;
        if (el !== activeEl) {
          el.innerHTML = renderInlineMarkdown(val) || '<br>';
          el.querySelectorAll('a').forEach((a) => {
            const href = a.getAttribute('href') || '';
            if (href) {
              a.setAttribute('target', '_blank');
              a.setAttribute('rel', 'noopener noreferrer');
            }
          });
        } else if (el.textContent !== val) {
          el.textContent = val;
        }
      });
    });

    installSvgImageFallbacks(wrap);
    current.announce();
    return true;
  }

  destroy(dom: HTMLElement): void {
    tableScrollDisposers.get(dom)?.();
    tableScrollDisposers.delete(dom);
    if (activeToolbarTableEl === dom) {
      activeToolbarTableEl = null;
      window.dispatchEvent(new CustomEvent('solomd:table-toolbar-hide'));
    }
  }
}

/** Raw block HTML rendered with the same markdown-it pipeline as Preview.vue. */
class HtmlBlockWidget extends WidgetType {
  constructor(
    private readonly source: string,
    private readonly imageRoot: string | null,
    private readonly filePath?: string,
  ) {
    super();
  }

  eq(other: HtmlBlockWidget): boolean {
    return (
      other.source === this.source &&
      other.imageRoot === this.imageRoot &&
      other.filePath === this.filePath
    );
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-block cm-live-block--html';
    wrap.innerHTML = rewriteImageUrls(
      renderMarkdown(this.source),
      this.imageRoot,
      this.filePath,
    );
    installSvgImageFallbacks(wrap);
    trackImageHeights(wrap);
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

// v4.3.0 issue #57a — block math (`$$...$$`). Goes through markdown-it so
// it picks up the same KaTeX renderer used in the preview pane. We render
// the wrapping `$$\n…\n$$` literal so markdown-it-katex sees it as block
// math and emits `<span class="katex-display">`.
class MathWidget extends WidgetType {
  constructor(private readonly source: string) {
    super();
  }

  eq(other: MathWidget): boolean {
    return other.source === this.source;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-block cm-live-block--math';
    try {
      wrap.innerHTML = renderMarkdown(this.source);
    } catch (e) {
      wrap.classList.add('cm-live-block--broken');
      wrap.textContent = `∑ ${(e as Error).message}`;
    }
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

// v4.5.5 — inline math (`$…$`). Standard markdown parsers don't emit
// inline-math nodes, so cm-live-render's syntax-tree pass can't see them.
// We detect spans with inlineMathSpans() below and replace each with a
// KaTeX render while the caret is off the line (click in → source returns).
class InlineMathWidget extends WidgetType {
  constructor(private readonly tex: string) {
    super();
  }

  eq(other: InlineMathWidget): boolean {
    return other.tex === this.tex;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-live-inline-math';
    try {
      span.innerHTML = katex.renderToString(this.tex, {
        throwOnError: false,
        displayMode: false,
      });
    } catch {
      span.classList.add('cm-live-inline-math--broken');
      span.textContent = `$${this.tex}$`;
    }
    return span;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

// Detect inline math `$…$` spans within a single line. Offsets are relative
// to the line start. Guards against the common false positives so prose isn't
// mangled:
//   - `$$` block-math delimiters are skipped (handled as block widgets).
//   - `$` inside inline code spans (`` `…$…` ``) is ignored.
//   - escaped `\$` neither opens nor closes.
//   - currency like `$5` / `$5 and $10`: an opening `$` can't be followed by
//     whitespace, and a closing `$` followed by a digit is rejected.
//   - empty or space-padded content (`$ $`, `$x $`) is rejected.
function isEscapedDollar(text: string, idx: number): boolean {
  let bs = 0;
  for (let k = idx - 1; k >= 0 && text[k] === '\\'; k--) bs++;
  return bs % 2 === 1;
}

function inlineMathSpans(text: string): Array<{ start: number; end: number; tex: string }> {
  const spans: Array<{ start: number; end: number; tex: string }> = [];
  const n = text.length;
  // Mask out inline-code spans (matched backtick runs of equal length).
  const code = new Array<boolean>(n).fill(false);
  for (let p = 0; p < n; ) {
    if (text[p] === '`') {
      let len = 1;
      while (p + len < n && text[p + len] === '`') len++;
      let q = p + len;
      let closed = -1;
      while (q < n) {
        if (text[q] === '`') {
          let len2 = 1;
          while (q + len2 < n && text[q + len2] === '`') len2++;
          if (len2 === len) { closed = q + len2; break; }
          q += len2;
        } else q++;
      }
      if (closed >= 0) { for (let k = p; k < closed; k++) code[k] = true; p = closed; }
      else p += len;
    } else p++;
  }
  let i = 0;
  while (i < n) {
    if (text[i] !== '$' || code[i]) { i++; continue; }
    if (isEscapedDollar(text, i)) { i++; continue; }          // escaped \$
    if (text[i + 1] === '$') {
      // Mid-line `$$...$$` inline display math
      let j = i + 2;
      let close = -1;
      while (j < n - 1) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '$' && text[j + 1] === '$' && !code[j]) { close = j; break; }
        j++;
      }
      if (close > i + 2) {
        const content = text.slice(i + 2, close).trim();
        if (content) {
          spans.push({ start: i, end: close + 2, tex: content });
          i = close + 2;
          continue;
        }
      }
      i += 2;
      continue;
    }
    if (i + 1 >= n || /\s/.test(text[i + 1])) { i++; continue; }    // opening must hug content
    let j = i + 1;
    let close = -1;
    while (j < n) {
      if (text[j] === '\\') { j += 2; continue; }
      if (text[j] === '$' && !code[j] && text[j + 1] !== '$') { close = j; break; }
      j++;
    }
    if (close < 0) { i++; continue; }
    const content = text.slice(i + 1, close);
    // Advance from i + 1 on rejection so `$5 and $x$` still finds `$x$`.
    if (!content.trim() || /\s$/.test(content)) { i += 1; continue; }
    if (close + 1 < n && /\d/.test(text[close + 1])) { i += 1; continue; }
    spans.push({ start: i, end: close + 1, tex: content });
    i = close + 1;
  }
  return spans;
}

class MermaidWidget extends WidgetType {
  constructor(
    private readonly source: string,
    private readonly theme: 'dark' | 'light',
    private readonly cacheState: string,
  ) {
    super();
  }

  eq(other: MermaidWidget): boolean {
    return (
      other.source === this.source &&
      other.theme === this.theme &&
      other.cacheState === this.cacheState
    );
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-block cm-live-block--mermaid';
    const key = mermaidCacheKey(this.source, this.theme);
    const cached = mermaidSvgCache.get(key);
    if (cached) lruTouch(mermaidSvgCache, key, MERMAID_CACHE_MAX);
    if (cached?.svg) {
      wrap.innerHTML = cached.svg;
    } else if (cached?.error) {
      wrap.classList.add('cm-live-block--broken');
      wrap.textContent = `Mermaid: ${cached.error}`;
    } else {
      wrap.textContent = '⌛ Rendering Mermaid…';
      ensureMermaidRendered(this.source, this.theme).then(() => {
        try {
          window.dispatchEvent(new CustomEvent('solomd:cm-relayout'));
        } catch {}
      });
    }
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

// v4.10 issue #163 — ```plantuml fence rendered via the configured PlantUML
// server (opt-in; see lib/plantuml.ts for the privacy story). Same reveal
// model as mermaid/tables: cursor inside → source. The <img> reports its
// final size only after load, so onload nudges the relayout plugin to make
// CM re-measure the block height.
let plantumlRelayoutTimer: ReturnType<typeof setTimeout> | null = null;
function nudgePlantumlRelayout() {
  if (plantumlRelayoutTimer) return;
  plantumlRelayoutTimer = setTimeout(() => {
    plantumlRelayoutTimer = null;
    try {
      window.dispatchEvent(new CustomEvent('solomd:cm-relayout'));
    } catch {}
  }, 50);
}

class PlantumlWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly url: string,
  ) {
    super();
  }

  eq(other: PlantumlWidget): boolean {
    return other.source === this.source && other.url === this.url;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-block cm-live-block--plantuml';
    const img = document.createElement('img');
    img.alt = 'PlantUML diagram';
    img.src = this.url;
    img.addEventListener('load', () => nudgePlantumlRelayout(), { once: true });
    img.addEventListener('error', () => {
      wrap.classList.add('cm-live-block--broken');
      wrap.textContent = 'PlantUML render failed — check the server setting';
      nudgePlantumlRelayout();
    }, { once: true });
    wrap.appendChild(img);
    return wrap;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

// v4.6 F7 — ```tldraw fenced whiteboard. Unlike mermaid (which collapses only
// when the cursor leaves), the board ALWAYS replaces the fence: the JSON is
// never meant to be hand-edited. The widget mounts a LIVE tldraw editor via the
// dynamic-import adapter (tldraw-runtime.ts) so the rest of the app compiles
// without the dep. Edits debounce 350ms inside the adapter, then splice ONLY
// the fence body back through the writeback callback (→ tabs.setContent),
// exactly like Tolaria's onSnapshotChange → tldrawMarkdown round-trip.
class TldrawWidget extends WidgetType {
  constructor(
    private readonly boardId: string,
    private readonly height: string,
    private readonly width: string,
    private readonly snapshot: string,
    private readonly opts: BlockOptions,
  ) {
    super();
  }

  // Re-mount only when the board IDENTITY or stored snapshot changes — NOT on
  // every keystroke elsewhere in the doc. This is what makes the always-render
  // model viable: a relayout that doesn't touch this fence reuses the same
  // widget DOM (eq → true) so the tldraw instance is never torn down (avoids
  // the canvas remounting on every keystroke near it, per the plan's risks).
  eq(other: TldrawWidget): boolean {
    return (
      other.boardId === this.boardId &&
      other.height === this.height &&
      other.width === this.width &&
      other.snapshot === this.snapshot
    );
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-block cm-live-block--tldraw';
    wrap.setAttribute('data-board-id', this.boardId);
    // Bordered card lives one level down so the wrap's padding (the old
    // inter-block margin, see #155) stays outside the border.
    const card = document.createElement('div');
    card.className = 'cm-tldraw-card';
    const h = parseInt(this.height, 10);
    card.style.height = `${Number.isFinite(h) && h > 0 ? h : 520}px`;
    if (this.width) card.style.maxWidth = `${this.width}px`;
    wrap.appendChild(card);

    // Overflow toolbar: a fullscreen toggle that pops the board into the
    // WhiteboardOverlay (full-window editor). The board id + current snapshot
    // are handed off so the overlay edits the SAME fence.
    const toolbar = document.createElement('div');
    toolbar.className = 'cm-tldraw-toolbar';
    const strings = this.opts.getBoardStrings?.() ?? {
      loading: 'Loading whiteboard…',
      openFull: 'Open fullscreen',
      loadFailed: 'Whiteboard failed to load',
    };
    const fullBtn = document.createElement('button');
    fullBtn.className = 'cm-tldraw-fullscreen';
    fullBtn.type = 'button';
    fullBtn.title = strings.openFull;
    fullBtn.setAttribute('aria-label', strings.openFull);
    fullBtn.textContent = '⛶';
    fullBtn.addEventListener('mousedown', (ev) => ev.preventDefault());
    fullBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const handle = (wrap as unknown as { __boardHandle?: { getSnapshotString(): string } })
        .__boardHandle;
      const snap = handle?.getSnapshotString?.() ?? this.snapshot;
      window.dispatchEvent(
        new CustomEvent('solomd:whiteboard-open', {
          detail: {
            boardId: this.boardId,
            tabId: this.opts.getTabId?.() ?? '',
            snapshot: snap,
          },
        }),
      );
    });
    toolbar.appendChild(fullBtn);
    card.appendChild(toolbar);

    const surface = document.createElement('div');
    surface.className = 'cm-tldraw-surface';
    card.appendChild(surface);

    const placeholder = document.createElement('div');
    placeholder.className = 'cm-tldraw-loading';
    const spinner = document.createElement('span');
    spinner.className = 'cm-tldraw-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const loadingLabel = document.createElement('span');
    loadingLabel.textContent = strings.loading;
    placeholder.append(spinner, loadingLabel);
    surface.appendChild(placeholder);

    // Mount asynchronously — the adapter dynamic-imports tldraw on first use.
    const theme: BoardThemeTokens = this.opts.getBoardTheme?.() ?? {
      colorScheme: 'light',
      locale: 'en',
    };
    const boardId = this.boardId;
    let destroyed = false;
    let flushBoard: ((e: Event) => void) | undefined;
    void import('./tldraw-runtime')
      .then(({ mountBoard }) =>
        mountBoard(surface, {
          snapshot: this.snapshot,
          theme,
          onSnapshotChange: (snapshotJson) => {
            if (boardId) liveBoardSnapshots.set(boardId, snapshotJson);
            this.opts.onBoardEdit?.(boardId, snapshotJson);
          },
        }),
      )
      .then((handle) => {
        if (destroyed) {
          handle.destroy();
          return;
        }
        flushBoard = (event) => {
          const { tabId } = (event as CustomEvent<{ tabId?: string }>).detail;
          if (!tabId || tabId === this.opts.getTabId?.()) handle.flushPending();
        };
        window.addEventListener('solomd:flush-content-sync', flushBoard);
        placeholder.remove();
        (wrap as unknown as { __boardHandle?: unknown }).__boardHandle = handle;
        // Expose the live board instance for the dev-bridge self-test.
        try {
          const reg =
            ((window as any).__solomdBoards ||= new Map<string, unknown>());
          reg.set(boardId, handle);
        } catch {
          /* dev-only */
        }
      })
      .catch((e) => {
        placeholder.className = 'cm-tldraw-loading cm-live-block--broken';
        placeholder.textContent = `${strings.loadFailed}: ${(e as Error).message}`;
      });

    // Stash a teardown hook the widget's destroy() path can call.
    (wrap as unknown as { __destroyBoard?: () => void }).__destroyBoard = () => {
      destroyed = true;
      if (flushBoard) window.removeEventListener('solomd:flush-content-sync', flushBoard);
      const handle = (wrap as unknown as { __boardHandle?: { destroy(): void } })
        .__boardHandle;
      try {
        handle?.destroy();
      } catch {
        /* already gone */
      }
      try {
        (window as any).__solomdBoards?.delete(boardId);
      } catch {
        /* dev-only */
      }
    };

    return wrap;
  }

  updateDOM(dom: HTMLElement): boolean {
    if (
      this.boardId &&
      dom.getAttribute('data-board-id') === this.boardId &&
      liveBoardSnapshots.get(this.boardId) === this.snapshot
    ) {
      return true;
    }
    return false;
  }

  destroy(dom: HTMLElement): void {
    const bid = dom.getAttribute('data-board-id');
    if (bid && liveBoardSnapshots.get(bid) === this.snapshot) {
      liveBoardSnapshots.delete(bid);
    }
    (dom as unknown as { __destroyBoard?: () => void }).__destroyBoard?.();
  }

  // The board owns all pointer/keyboard interaction inside its canvas — let
  // those events through to tldraw rather than routing them to CodeMirror.
  ignoreEvent(): boolean {
    return true;
  }
}

interface BlockOptions {
  renderCodeBlocks?: boolean;
  getTableLabel?: () => string;
  getCodeLabel?: () => string;
  /** Workspace context for resolving relative image paths. */
  getImageRoot?: () => string | null;
  /** Active note's filesystem path so relative paths resolve to its dir. */
  getFilePath?: () => string | undefined;
  /** Theme/locale tokens handed to a mounted tldraw board (F7). */
  getBoardTheme?: () => BoardThemeTokens;
  /** Active tab id — the fullscreen overlay writes edits back to it (F7). */
  getTabId?: () => string;
  /**
   * F7 writeback: a whiteboard's snapshot changed. `snapshotJson` is the fresh
   * pretty-printed body to splice into the ```tldraw fence with `boardId`.
   */
  onBoardEdit?: (boardId: string, snapshotJson: string) => void;
  /**
   * F7 i18n: localized strings for the inline board chrome (loading text,
   * fullscreen button tooltip, load-failure prefix). Optional — sensible
   * English fallbacks are used when absent so the widget never shows a raw key.
   */
  getBoardStrings?: () => { loading: string; openFull: string; loadFailed: string };
  /** v4.10 #163 — PlantUML opt-in + server; absent/disabled → fences stay source. */
  getPlantuml?: () => { enabled: boolean; server: string };
}

const blockStructures = new WeakMap<EditorState['doc'], {
  lines: string[];
  fmEnd: number;
  code: Map<number, ReturnType<typeof markdownCodeBlocks>[number]>;
  tables: Map<number, ReturnType<typeof findMarkdownTables>[number]>;
  parsedTables: Map<number, TableModel | null>;
  htmlBlocks: Map<number, number>;
  inlineMath: Map<number, Array<{ start: number; end: number; tex: string }>>;
}>();

function docFrontmatterEndLine(doc: EditorState['doc']): number {
  if (doc.lines < 3 || doc.line(1).text.trim() !== '---') return 0;
  let hasKey = false;
  for (let ln = 2; ln <= doc.lines; ln++) {
    const t = doc.line(ln).text.trim();
    if (t === '---' || t === '...') return hasKey ? ln : 0;
    if (/^[\w.-]+\s*:/.test(t)) hasKey = true;
  }
  return 0;
}

function buildBlockDecorations(state: EditorState, opts: BlockOptions): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const sel = state.selection.main;
        const cursorLine = state.doc.lineAt(sel.from).number;
        const cursorLineEnd = state.doc.lineAt(sel.to).number;
        const isMultiLineSelection = !sel.empty && cursorLine !== cursorLineEnd;

        const doc = state.doc;
        const lastLine = doc.lines;
        let structure = blockStructures.get(doc);
        if (!structure) {
          const source = doc.toString();
          const lines = Array.from({ length: lastLine }, (_, index) => doc.line(index + 1).text);
          const fmEnd = docFrontmatterEndLine(doc);
          const code = new Map(markdownCodeBlocks(source).map((token) => [token.map![0] + 1, token]));
          const tables = new Map(findMarkdownTables(source).map((span) => [span.startLine + 1, span]));
          const parsedTables = new Map<number, TableModel | null>();
          for (const [startLn, span] of tables) {
            const slice = lines.slice(span.startLine, span.endLine + 1).join('\n');
            parsedTables.set(startLn, parseTable(slice));
          }
          const htmlBlocks = new Map<number, number>();
          const inlineMath = new Map<number, Array<{ start: number; end: number; tex: string }>>();
          for (let ln = fmEnd + 1; ln <= lastLine; ) {
            const c = code.get(ln);
            if (c) { ln = c.map![1] + 1; continue; }
            const t = tables.get(ln);
            if (t) { ln = t.endLine + 2; continue; }
            const htmlEnd = findHtmlBlockEnd(lines, ln - 1);
            if (htmlEnd !== null) {
              htmlBlocks.set(ln, htmlEnd + 1);
              ln = htmlEnd + 2;
              continue;
            }
            if (lines[ln - 1].indexOf('$') !== -1) {
              const spans = inlineMathSpans(lines[ln - 1]);
              if (spans.length) inlineMath.set(ln, spans);
            }
            ln++;
          }
          structure = { lines, fmEnd, code, tables, parsedTables, htmlBlocks, inlineMath };
          blockStructures.set(doc, structure);
        }
        const fmEnd = structure.fmEnd;
        const codeBlocks = structure.code;
        const tables = structure.tables;
        const parsedTables = structure.parsedTables;
        const htmlBlocks = structure.htmlBlocks;
        const inlineMath = structure.inlineMath;
        const themeKey = opts.getBoardTheme?.()?.colorScheme ?? 'light';
        let i = fmEnd + 1;
        while (i <= lastLine) {
          const line = doc.line(i);
          const code = codeBlocks.get(i);
          if (code) {
            const plantumlCfg = opts.getPlantuml?.();
            const specialized = code.type === 'fence' && (
              /^\s*(`{3,})\s*tldraw\b[^\n]*$/i.test(line.text) ||
              /^\s*(`{3,}|~{3,})\s*mermaid\s*$/i.test(line.text) ||
              (!!(plantumlCfg?.enabled && plantumlCfg.server) && /^\s*(`{3,}|~{3,})\s*(plantuml|puml)\s*$/i.test(line.text))
            );
            if (!specialized) {
              const endI = Math.min(lastLine, code.map![1]);
              const from = line.from;
              const to = doc.line(endI).to;
              const selectionInside = state.selection.ranges.some((range) => range.from <= to && range.to >= from);
              if (opts.renderCodeBlocks && !selectionInside) {
                const editLine = code.type === 'fence' ? Math.min(i + 1, endI) : i;
                builder.add(from, to, Decoration.replace({
                  widget: new CodeBlockWidget(
                    doc.sliceString(from, to), from, to, doc.line(editLine).from,
                    opts.getCodeLabel?.() ?? 'Copy',
                  ),
                  block: true,
                }));
              }
              i = code.map![1] + 1;
              continue;
            }
          }

          const endI = htmlBlocks.get(i);
          if (endI !== undefined) {
            const cursorInside =
              !isMultiLineSelection &&
              ((cursorLine >= i && cursorLine <= endI) ||
              (cursorLineEnd >= i && cursorLineEnd <= endI));
            if (!cursorInside) {
              const blockFrom = line.from;
              const blockTo = doc.line(endI).to;
              const source = doc.sliceString(blockFrom, blockTo);
              builder.add(
                blockFrom,
                blockTo,
                Decoration.replace({
                  widget: new HtmlBlockWidget(
                    source,
                    opts.getImageRoot?.() ?? null,
                    opts.getFilePath?.(),
                  ),
                  block: true,
                }),
              );
            }
            i = endI + 1;
            continue;
          }

          // Image line.
          const imgMatch = IMAGE_LINE_RE.exec(line.text);
          if (imgMatch) {
            const cursorInside = !isMultiLineSelection && (i >= cursorLine && i <= cursorLineEnd);
            if (!cursorInside) {
              const alt = imgMatch[1];
              const rawSrc = imgMatch[2] ?? imgMatch[3];
              const root = opts.getImageRoot?.() ?? null;
              const filePath = opts.getFilePath?.();
              const src = resolveImageSrc(rawSrc, root, filePath);
              const localPath = resolveImagePath(rawSrc, root, filePath);
              builder.add(
                line.from,
                line.to,
                Decoration.replace({
                  widget: new ImageWidget(src, alt, isLocalSvgPath(localPath) ? localPath : null),
                  block: true,
                }),
              );
            }
            i += 1;
            continue;
          }

          // v4.3.0 issue #57a — block math (`$$…$$`).
          // Recognise either inline `$$E=mc^2$$` on a single line OR a
          // multi-line block opened with a `$$` line and closed with a `$$`
          // line. We only collapse if the cursor is outside.
          const trimmedLine = line.text.trim();
          if (trimmedLine.startsWith('$$')) {
            // Single-line `$$ ... $$`?
            if (trimmedLine.endsWith('$$') && trimmedLine.length > 4) {
              const cursorInside = !isMultiLineSelection && (cursorLine === i || cursorLineEnd === i);
              if (!cursorInside) {
                builder.add(
                  line.from,
                  line.to,
                  Decoration.replace({
                    widget: new MathWidget(line.text),
                    block: true,
                  }),
                );
              }
              i += 1;
              continue;
            }
            // Multi-line block — scan forward for the closing `$$` line.
            let endI = i + 1;
            while (endI <= lastLine) {
              const next = doc.line(endI);
              if (next.text.trim().startsWith('$$')) break;
              endI += 1;
            }
            if (endI <= lastLine) {
              const cursorInside = !isMultiLineSelection && (cursorLine >= i && cursorLine <= endI);
              const cursorInsideEnd = !isMultiLineSelection && (cursorLineEnd >= i && cursorLineEnd <= endI);
              if (!cursorInside && !cursorInsideEnd) {
                const blockFrom = doc.line(i).from;
                const blockTo = doc.line(endI).to;
                const source = doc.sliceString(blockFrom, blockTo);
                builder.add(
                  blockFrom,
                  blockTo,
                  Decoration.replace({
                    widget: new MathWidget(source),
                    block: true,
                  }),
                );
              }
              i = endI + 1;
              continue;
            }
          }

          // v4.6 F7 — ```tldraw fenced whiteboard. The fence carries
          // id/height/width attributes and a variable-length backtick run
          // (3+, grown past backticks inside the JSON). Unlike every other
          // block here there is NO cursor-inside gating: the board always
          // replaces the fence (the JSON is never hand-edited), so the canvas
          // stays mounted while you type around it.
          const tldrawOpen = /^\s*(`{3,})\s*tldraw\b([^\n]*)$/i.exec(line.text);
          if (tldrawOpen) {
            const ticks = tldrawOpen[1].length;
            const closeRe = new RegExp(`^\\s*\`{${ticks},}\\s*$`);
            let endI = i + 1;
            while (endI <= lastLine && !closeRe.test(doc.line(endI).text)) {
              endI += 1;
            }
            if (endI <= lastLine) {
              const info = `tldraw${tldrawOpen[2]}`;
              let body = '';
              for (let k = i + 1; k < endI; k++) {
                body += (k > i + 1 ? '\n' : '') + doc.line(k).text;
              }
              const fence = parseTldrawFence(info, body) ?? {
                boardId: '',
                height: TLDRAW_DEFAULT_HEIGHT,
                width: '',
                snapshot: body.trim(),
              };
              const blockFrom = doc.line(i).from;
              const blockTo = doc.line(endI).to;
              builder.add(
                blockFrom,
                blockTo,
                Decoration.replace({
                  widget: new TldrawWidget(
                    fence.boardId,
                    fence.height,
                    fence.width,
                    fence.snapshot,
                    opts,
                  ),
                  block: true,
                }),
              );
              i = endI + 1;
              continue;
            }
          }

          const mmdOpen = /^\s*(`{3,}|~{3,})\s*mermaid\s*$/i.exec(line.text);
          if (mmdOpen) {
            const fenceCh = mmdOpen[1][0];
            const fenceLen = mmdOpen[1].length;
            const closeRe = new RegExp(`^\\s*${fenceCh}{${fenceLen},}\\s*$`);
            let endI = i + 1;
            while (endI <= lastLine && !closeRe.test(doc.line(endI).text)) {
              endI += 1;
            }
            if (endI <= lastLine) {
              const cursorInside = !isMultiLineSelection && (cursorLine >= i && cursorLine <= endI);
              const cursorInsideEnd = !isMultiLineSelection && (cursorLineEnd >= i && cursorLineEnd <= endI);
              if (!cursorInside && !cursorInsideEnd) {
                let body = '';
                for (let k = i + 1; k < endI; k++) {
                  body += (k > i + 1 ? '\n' : '') + doc.line(k).text;
                }
                const blockFrom = doc.line(i).from;
                const blockTo = doc.line(endI).to;
                ensureMermaidRendered(body, themeKey);
                const cached = mermaidSvgCache.get(mermaidCacheKey(body, themeKey));
                const cacheState = cached?.svg ? 'svg' : cached?.error ? 'err' : 'pending';
                builder.add(
                  blockFrom,
                  blockTo,
                  Decoration.replace({
                    widget: new MermaidWidget(body, themeKey, cacheState),
                    block: true,
                  }),
                );
              }
              i = endI + 1;
              continue;
            }
          }

          // v4.10 issue #163 — ```plantuml / ```puml fence (opt-in).
          const plantumlCfg = opts.getPlantuml?.();
          const pumlOpen = plantumlCfg?.enabled && plantumlCfg.server
            ? /^\s*(`{3,}|~{3,})\s*(plantuml|puml)\s*$/i.exec(line.text)
            : null;
          if (pumlOpen && plantumlCfg?.server) {
            const fenceCh = pumlOpen[1][0];
            const fenceLen = pumlOpen[1].length;
            const closeRe = new RegExp(`^\\s*${fenceCh}{${fenceLen},}\\s*$`);
            let endI = i + 1;
            while (endI <= lastLine && !closeRe.test(doc.line(endI).text)) {
              endI += 1;
            }
            if (endI <= lastLine) {
              const cursorInside = !isMultiLineSelection && (cursorLine >= i && cursorLine <= endI);
              const cursorInsideEnd = !isMultiLineSelection && (cursorLineEnd >= i && cursorLineEnd <= endI);
              if (!cursorInside && !cursorInsideEnd) {
                let body = '';
                for (let k = i + 1; k < endI; k++) {
                  body += (k > i + 1 ? '\n' : '') + doc.line(k).text;
                }
                const blockFrom = doc.line(i).from;
                const blockTo = doc.line(endI).to;
                builder.add(
                  blockFrom,
                  blockTo,
                  Decoration.replace({
                    widget: new PlantumlWidget(body, plantumlSvgUrl(plantumlCfg.server, body)),
                    block: true,
                  }),
                );
              }
              i = endI + 1;
              continue;
            }
          }

          // An incomplete/unsupported diagram remains code too. Do not fall
          // through and reinterpret its body as images, math or tables.
          if (code) {
            i = code.map![1] + 1;
            continue;
          }

          // Tables inside list items cannot be edited as standalone widgets (parseTable returns null);
          // skip collapsing them so they remain directly editable as Markdown source.
          const tableSpan = tables.get(i);
          if (tableSpan && parsedTables.get(i)) {
            const blockFrom = line.from;
            const blockTo = doc.line(tableSpan.endLine + 1).to;
            const source = doc.sliceString(blockFrom, blockTo);
            builder.add(blockFrom, blockTo, Decoration.replace({
              widget: new TableWidget(source, blockFrom, blockTo, opts), block: true,
            }));
            i = tableSpan.endLine + 2;
            continue;
          }

          const lineMathSpans = inlineMath.get(i);
          if (lineMathSpans) {
            for (const span of lineMathSpans) {
              const spanFrom = line.from + span.start;
              const spanTo = line.from + span.end;
              const caretInSpan = caretTouchesInline(
                spanFrom,
                spanTo,
                sel.from,
                sel.to,
                line.from,
                line.to,
              );
              if (!caretInSpan) {
                builder.add(
                  spanFrom,
                  spanTo,
                  Decoration.replace({ widget: new InlineMathWidget(span.tex) }),
                );
              }
            }
          }

          i += 1;
        }

        return builder.finish();
}

/**
 * Live-render of standalone images / tables / block-math / Mermaid in the
 * WYSIWYG "live edit" mode. Returns a StateField (block decorations are not
 * allowed from view plugins) plus a companion view plugin that turns the
 * async-Mermaid `solomd:cm-relayout` window event into a field recompute.
 */
export function liveBlocksExtension(opts: BlockOptions = {}) {
  const field = StateField.define<DecorationSet>({
    create: (state) => buildBlockDecorations(state, opts),
    update(deco, tr) {
      // Rebuild on edits, on a relayout signal (Mermaid SVG ready), and on
      // the drag-end flush. Selection moves rebuild too (cursor entering a
      // block reveals its source), but not mid-drag — see cm-drag-aware.ts.
      const frozen = frozenFieldDuringComposition(tr, deco);
      if (frozen) return frozen;
      if (isImeSafeFlushTransaction(tr)) return buildBlockDecorations(tr.state, opts);
      if (tr.docChanged) return buildBlockDecorations(tr.state, opts);
      if (tr.effects.some((e) => e.is(relayoutEffect))) {
        return buildBlockDecorations(tr.state, opts);
      }
      if (isDragEndTransaction(tr)) return buildBlockDecorations(tr.state, opts);
      if (tr.selection && !isDragging(tr.state)) {
        return buildBlockDecorations(tr.state, opts);
      }
      return deco.map(tr.changes);
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  // Mermaid renders asynchronously; when its SVG cache fills, the widget
  // fires `solomd:cm-relayout`. Translate that into a `relayoutEffect` so the
  // field rebuilds and the widget remounts with the finished SVG.
  const relayout = ViewPlugin.fromClass(
    class {
      private readonly onRelayout: () => void;
      constructor(view: EditorView) {
        this.onRelayout = () => {
          view.dispatch({ effects: relayoutEffect.of(null) });
        };
        window.addEventListener('solomd:cm-relayout', this.onRelayout);
      }
      destroy() {
        window.removeEventListener('solomd:cm-relayout', this.onRelayout);
      }
    },
  );

  // #155 — ↑/↓ across a collapsed block widget. CM's default vertical motion
  // has no valid cursor position inside a replaced range, so from the line
  // next to a table/math/mermaid widget it hops clear over the block. Reveal
  // model says the caret should land ON the block's edge line instead, which
  // expands it to source. We compute the default target first and only step
  // in when that target would jump past a collapsed range.
  const arrowIntoBlock = (forward: boolean) => (view: EditorView) => {
    const sel = view.state.selection.main;
    if (!sel.empty || view.state.selection.ranges.length > 1) return false;
    const deco = view.state.field(field, false);
    if (!deco) return false;
    const doc = view.state.doc;
    const fromLine = doc.lineAt(sel.head);
    const def = view.moveVertically(sel, forward);
    const toLineNo = doc.lineAt(def.head).number;
    let handled = false;
    deco.between(0, doc.length, (from, to, d) => {
      if (!(d.spec as { block?: boolean }).block) return;
      const widget = (d.spec as { widget?: unknown }).widget;
      if (widget instanceof TldrawWidget) return;
      const a = doc.lineAt(from).number;
      const b = doc.lineAt(to).number;
      const jumpedOver = forward
        ? fromLine.number < a && toLineNo > b
        : fromLine.number > b && toLineNo < a;
      if (!jumpedOver) return;
      if (widget instanceof TableWidget) {
        const mounted = Array.from(view.dom?.querySelectorAll('.cm-live-block--table') ?? [])
          .find((el) => (el as any).__tableWidget === widget || (el as any).__tableWidget?.blockFrom === from);
        const rows = widget.parsedModel?.rows.length ?? 0;
        const targetRow = forward ? -1 : (rows > 0 ? rows - 1 : -1);
        const cell = mounted?.querySelector(`[data-row="${targetRow}"][data-col="0"]`) as HTMLElement | null;
        if (cell) {
          cell.focus();
          handled = true;
          return false;
        }
        return;
      }
      const edge = doc.line(forward ? a : b);
      const col = Math.min(sel.head - fromLine.from, edge.length);
      view.dispatch({
        selection: { anchor: edge.from + col },
        scrollIntoView: true,
        userEvent: 'select',
      });
      handled = true;
      return false;
    });
    return handled;
  };
  const blockArrowKeymap = Prec.high(
    keymap.of([
      { key: 'ArrowUp', run: arrowIntoBlock(false) },
      { key: 'ArrowDown', run: arrowIntoBlock(true) },
    ]),
  );

  // #155 (vim) — the arrow keymap above never sees vim's `j`/`k`, which run
  // through @replit/codemirror-vim's own key handling, so vim motions still
  // hopped clear over collapsed blocks. Instead of chasing vim's dispatch
  // path, catch the *signature* of that hop at the transaction level: an
  // empty-cursor selection moving in one step from the line directly above a
  // collapsed block to the line directly below it (or the reverse). Only a
  // single-line vertical motion produces that pair, so counted jumps (`5j`),
  // searches and `G` stay untouched; pointer selections are excluded
  // explicitly. Retarget to the block's edge line — same reveal model as the
  // arrow fix.
  const vimBlockHop = EditorState.transactionFilter.of((tr) => {
    if (tr.docChanged || !tr.selection) return tr;
    const userEvent = tr.annotation(Transaction.userEvent);
    if (userEvent && userEvent.includes('pointer')) return tr;
    const prev = tr.startState.selection.main;
    const next = tr.newSelection.main;
    if (!prev.empty || !next.empty || tr.newSelection.ranges.length > 1) return tr;
    const doc = tr.startState.doc;
    const fromNo = doc.lineAt(prev.head).number;
    const toNo = doc.lineAt(next.head).number;
    if (Math.abs(toNo - fromNo) < 2) return tr;
    const deco = tr.startState.field(field, false);
    if (!deco) return tr;
    let retarget: number | null = null;
    deco.between(0, doc.length, (from, to, d) => {
      if (!(d.spec as { block?: boolean }).block) return;
      const widget = (d.spec as { widget?: unknown }).widget;
      if (widget instanceof TldrawWidget || widget instanceof TableWidget) return;
      const a = doc.lineAt(from).number;
      const b = doc.lineAt(to).number;
      const forwardHop = fromNo === a - 1 && toNo === b + 1;
      const backwardHop = fromNo === b + 1 && toNo === a - 1;
      if (!forwardHop && !backwardHop) return;
      const edge = doc.line(forwardHop ? a : b);
      const col = Math.min(prev.head - doc.lineAt(prev.head).from, edge.length);
      retarget = edge.from + col;
      return false;
    });
    if (retarget === null) return tr;
    return [tr, { selection: EditorSelection.cursor(retarget), scrollIntoView: true, sequential: true }];
  });

  return [field, relayout, blockArrowKeymap, vimBlockHop, renderedCodeBlocks.of(opts.renderCodeBlocks ?? false)];
}

/** Suggested CSS — pulled out so the editor's theme owns the rule set. */
export const liveBlocksTheme = EditorView.theme({
  // #155 — block widgets must NOT carry vertical margins: CodeMirror measures
  // widget height via the border box, so margin space is invisible to its
  // height map. The resulting drift between the height map and the real DOM
  // below a table/image/math widget made ↑/↓ teleport across whole screens
  // (moveVertically scans with height-map coordinates). Spacing lives in
  // padding instead, which IS measured.
  '.cm-live-block': {
    margin: '0',
    padding: '0.6em 0',
    cursor: 'text',
  },
  '.cm-live-block--image img': {
    maxWidth: '100%',
    height: 'auto',
    borderRadius: '6px',
    display: 'block',
  },
  '.cm-live-block--html': {
    maxWidth: '100%',
    overflowX: 'auto',
  },
  '.cm-live-block--html img': {
    maxWidth: '100%',
    height: 'auto',
    borderRadius: '6px',
  },
  '.cm-live-block--html table': {
    borderCollapse: 'collapse',
  },
  '.cm-live-block--html th, .cm-live-block--html td': {
    border: '1px solid var(--border)',
    padding: '6px 12px',
  },
  '.cm-live-block--broken': {
    color: 'var(--text-faint)',
    fontStyle: 'italic',
  },
  '.cm-live-block--table table, .cm-interactive-table': {
    borderCollapse: 'collapse',
    margin: '0.6em 0',
    fontSize: '0.96em',
    width: '100%',
    maxWidth: 'none',
    tableLayout: 'auto',
    borderRadius: '6px',
    boxShadow: '0 0 0 1px var(--border)',
    overflow: 'hidden',
  },
  '.cm-live-block--table th, .cm-live-block--table td, .cm-interactive-table th, .cm-interactive-table td': {
    border: '1px solid var(--border)',
    padding: '7px 13px',
    textAlign: 'left',
    minWidth: '64px',
    outline: 'none',
    transition: 'box-shadow 0.15s ease, background 0.15s ease',
  },
  '.cm-live-block--table a, .cm-interactive-table a': {
    color: 'var(--accent) !important',
    textDecoration: 'underline !important',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
    transition: 'opacity 0.15s ease, color 0.15s ease',
  },
  '.cm-live-block--table a:hover, .cm-interactive-table a:hover': {
    opacity: '0.82',
  },
  '.cm-live-block--table thead th, .cm-interactive-table thead th': {
    background: 'var(--bg-elev)',
    fontWeight: '600',
    color: 'var(--text)',
  },
  '.cm-live-block--table tbody tr:nth-child(even), .cm-interactive-table tbody tr:nth-child(even)': {
    background: 'color-mix(in srgb, var(--bg-hover) 35%, transparent)',
  },
  '.cm-live-block--table code, .cm-interactive-table code': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.9em',
    background: 'var(--bg-hover)',
    padding: '0.15em 0.4em',
    borderRadius: '4px',
  },
  '.cm-live-block--table th:hover, .cm-live-block--table td:hover, .cm-interactive-table th:hover, .cm-interactive-table td:hover': {
    background: 'color-mix(in srgb, var(--accent, #0366d6) 8%, var(--bg-elev, #ffffff))',
    outline: '1px solid color-mix(in srgb, var(--accent, #0366d6) 45%, transparent)',
    outlineOffset: '-1px',
    cursor: 'text',
  },
  '.cm-live-block--table th[contenteditable="true"]:focus, .cm-live-block--table td[contenteditable="true"]:focus, .cm-interactive-table th[contenteditable="true"]:focus, .cm-interactive-table td[contenteditable="true"]:focus, .cm-interactive-table .is-editing': {
    outline: '1.5px solid var(--accent, #0366d6)',
    outlineOffset: '-1px',
    background: 'color-mix(in srgb, var(--accent, #0366d6) 12%, var(--bg-elev, #ffffff)) !important',
    zIndex: '2',
    position: 'relative',
  },
  '.cm-content :focus::selection, .cm-content :focus ::selection': {
    backgroundColor: 'var(--selection-bg, rgba(56, 139, 253, 0.24)) !important',
    color: 'inherit !important',
  },
  '.cm-interactive-table [contenteditable="true"]:focus::selection, .cm-interactive-table [contenteditable="true"]:focus ::selection': {
    backgroundColor: 'var(--selection-bg, rgba(56, 139, 253, 0.24)) !important',
    color: 'inherit !important',
  },
  '.cm-live-block--table ::selection, .cm-interactive-table ::selection, .cm-interactive-table *::selection': {
    backgroundColor: 'var(--selection-bg, rgba(56, 139, 253, 0.24)) !important',
    color: 'inherit !important',
  },
  // v4.3.0 issue #57a — paddings fold in the 0.6em that used to come from the
  // shared margin (see #155 note above) so the visual rhythm is unchanged.
  '.cm-live-block--math': {
    padding: '1em 0',
    overflowX: 'auto',
    textAlign: 'center',
  },
  '.cm-live-block--mermaid': {
    padding: '1.2em 0',
    textAlign: 'center',
  },
  '.cm-live-block--mermaid svg': {
    maxWidth: '100%',
    height: 'auto',
  },
  // v4.10 #163
  '.cm-live-block--plantuml': {
    padding: '1.2em 0',
    textAlign: 'center',
  },
  '.cm-live-block--plantuml img': {
    maxWidth: '100%',
    height: 'auto',
  },
  // v4.6 F7 — tldraw whiteboard card. A bordered surface hosting the live
  // canvas; the inner `.cm-tldraw-surface` fills it so tldraw can measure.
  // The bordered card is an inner element (`.cm-tldraw-card`) so the outer
  // block can keep its measurable padding (#155) without the border growing
  // around it.
  '.cm-live-block--tldraw': {
    width: '100%',
  },
  '.cm-tldraw-card': {
    position: 'relative',
    width: '100%',
    border: '1px solid var(--border)',
    borderRadius: '8px',
    overflow: 'hidden',
    background: 'var(--bg)',
  },
  '.cm-tldraw-surface': {
    position: 'absolute',
    inset: '0',
  },
  '.cm-tldraw-loading': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '8px',
    height: '100%',
    color: 'var(--text-faint)',
    fontStyle: 'italic',
    fontSize: '13px',
  },
  '.cm-tldraw-spinner': {
    width: '14px',
    height: '14px',
    border: '2px solid var(--border)',
    borderTopColor: 'var(--accent, var(--text-faint))',
    borderRadius: '50%',
    animation: 'cm-tldraw-spin 0.7s linear infinite',
    flex: '0 0 auto',
  },
  '@keyframes cm-tldraw-spin': {
    to: { transform: 'rotate(360deg)' },
  },
  '.cm-tldraw-toolbar': {
    position: 'absolute',
    top: '6px',
    right: '6px',
    zIndex: '5',
    display: 'flex',
    gap: '4px',
  },
  '.cm-tldraw-fullscreen': {
    appearance: 'none',
    border: '1px solid var(--border)',
    background: 'var(--bg)',
    color: 'var(--text)',
    borderRadius: '6px',
    width: '26px',
    height: '26px',
    lineHeight: '1',
    cursor: 'pointer',
    fontSize: '14px',
    opacity: '0.85',
  },
  '.cm-tldraw-fullscreen:hover': {
    opacity: '1',
  },
});

// Re-exported helpers in case the editor wants to wire up the imageRoot
// extractor from outside.
export { extractImageRoot };
