/**
 * cm-live-render.ts — WYSIWYG "live edit" CM6 extension for Catstep MD v2.3
 *
 * Goes further than `cm-live-preview.ts`. The preview-style extension hides
 * a few marker characters and lets the HighlightStyle do the rest. This
 * extension is the editor-only "live edit" mode (Typora / Obsidian Live
 * Preview equivalent) — it RENDERS markdown formatting inline:
 *
 *   - `# Heading` → larger bold heading; the `#` is hidden when the caret
 *     is on a different line.
 *   - `**bold**` → bold text; `**` markers hidden when caret is outside.
 *   - `*italic*` / `_italic_` → italic; markers hidden when caret outside.
 *   - `` `code` `` → monospace + bg; backticks hidden when caret outside.
 *   - `[label](url)` → blue + underlined; raw form revealed when caret
 *     enters either the label or the URL part.
 *   - `- item`, `* item`, `1. item` → list bullet/number stays visible
 *     because that IS the visual rendering for a list — but we slim down
 *     the spacing and color it like the preview.
 *   - `> quote` → indented + left bar via a `Decoration.line` class; the
 *     `>` itself stays visible (Typora hides it; we keep it because hiding
 *     the `>` makes new-line-into-quote ergonomics worse).
 *   - Fenced code blocks (`` ``` ``) → grey background; existing syntax
 *     coloring from the markdown package handles the inner tokens.
 *   - `~~strike~~` → strikethrough; markers hidden when caret outside.
 *
 * Caret reveal model: a marker decoration is suppressed (raw markdown
 * shown) when the user's selection touches the same LINE as the marker.
 * Multi-line selections naturally reveal everything they cross.
 *
 * Performance: decoration recompute happens on `docChanged`,
 * `selectionSet`, or `viewportChanged` only, and only iterates the
 * syntax tree over `view.visibleRanges` — i.e. O(viewport) not O(doc).
 *
 * CJK note: the lezer-markdown parser emits `EmphasisMark` nodes
 * regardless of full-width punctuation around markers, so `**粗体**`
 * just works. We don't post-filter on character classes.
 */

import { syntaxTree, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Facet, type Range } from '@codemirror/state';
import { IMAGE_LINE_RE, trackImageHeights } from './cm-live-blocks';
import { renderedCodeBlocks } from './cm-code-block';
import {
  installSvgImageFallbacks,
  isLocalSvgPath,
  resolveImagePath,
  resolveImageSrc,
} from './image-resolve';

// Minimal structural view of a lezer `SyntaxNode`. `@lezer/common` is only a
// transitive dependency (not in our package.json), so we describe just the
// tree-walk fields we touch rather than importing the real type.
export interface MdSyntaxNode {
  name: string;
  parent: MdSyntaxNode | null;
  firstChild: MdSyntaxNode | null;
  nextSibling: MdSyntaxNode | null;
}
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { frozenDuringComposition, isImeSafeFlushTransaction } from './cm-ime-guard';
import { tags as t } from '@lezer/highlight';
import { isDragging, isDragEndTransaction } from './cm-drag-aware';
import {
  findInlineHtmlSpans,
  findMarkSpans,
  maskInlineCode,
  type LiveInlineHtmlKind,
} from './html-live-render';
import {
  copyPlainText,
  dedentFenced,
  dedentIndented,
  formatCopiedButtonText,
  getCodeCopiedLabel,
} from './code-copy';
import { openExternalUrl } from './open-external';

// ---------------------------------------------------------------------------
// Marker nodes that we hide off-line. Brackets/parens for links and
// backticks for inline code are included here so the rendered text reads
// like a real preview. When the caret is on the same line the marker is
// revealed so it stays editable.
// ---------------------------------------------------------------------------
const HIDDEN_MARK_NODES = new Set<string>([
  'HeaderMark',     // `#`, `##`, …
  'EmphasisMark',   // `*`, `_`
  'StrikethroughMark', // `~~`
  'CodeMark',       // backticks for inline code AND fenced code
  'LinkMark',       // `[`, `]`, `(`, `)` around links
  'LinkLabel',      // reference link `[ref]`
  'QuoteMark',      // `>` at start of blockquote lines
  'LinkTitle',      // optional title in `[label](url "title")`
  'CodeInfo',       // language tag after ``` — visually noisy off-line
]);

function findFrontmatterEndLine(doc: { lines: number; line(n: number): { text: string } }): number {
  if (doc.lines < 2) return 0;
  if (doc.line(1).text.trim() !== '---') return 0;
  const limit = Math.min(doc.lines, 120);
  for (let i = 2; i <= limit; i += 1) {
    const trimmed = doc.line(i).text.trim();
    if (trimmed === '---' || trimmed === '...') return i;
  }
  return 0;
}

export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';

export interface CalloutHeaderMatch {
  kind: CalloutKind;
  /** Start offset of `[!TYPE]` within the line. */
  markerFrom: number;
  /** End offset of `[!TYPE]` within the line. */
  markerTo: number;
}

const CALLOUT_KINDS: Record<string, CalloutKind> = {
  NOTE: 'note',
  TIP: 'tip',
  IMPORTANT: 'important',
  WARNING: 'warning',
  CAUTION: 'caution',
};

const CALLOUT_HEADER_RE = /^(\s*>\s*)(\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])(?:\s|$)/i;

export function parseCalloutHeader(lineText: string): CalloutHeaderMatch | null {
  const m = CALLOUT_HEADER_RE.exec(lineText);
  if (!m) return null;
  const kind = CALLOUT_KINDS[m[3].toUpperCase()];
  if (!kind) return null;
  const markerFrom = m[1].length;
  const markerTo = markerFrom + m[2].length;
  return { kind, markerFrom, markerTo };
}

const CALLOUT_META: Record<CalloutKind, { icon: string; label: string }> = {
  note: { icon: 'ℹ️', label: 'Note' },
  tip: { icon: '💡', label: 'Tip' },
  important: { icon: '❗', label: 'Important' },
  warning: { icon: '⚠️', label: 'Warning' },
  caution: { icon: '🛑', label: 'Caution' },
};

class CalloutBadgeWidget extends WidgetType {
  readonly kind: CalloutKind;

  constructor(kind: CalloutKind) {
    super();
    this.kind = kind;
  }

  eq(other: CalloutBadgeWidget): boolean {
    return other.kind === this.kind;
  }

  toDOM(): HTMLElement {
    const meta = CALLOUT_META[this.kind];
    const badge = document.createElement('span');
    badge.className = `cm-md-callout-badge cm-md-callout-badge--${this.kind}`;
    badge.setAttribute('data-callout', this.kind);
    const iconEl = document.createElement('span');
    iconEl.className = 'cm-md-callout-badge__icon';
    iconEl.textContent = meta.icon;
    iconEl.setAttribute('aria-hidden', 'true');
    const labelEl = document.createElement('span');
    labelEl.className = 'cm-md-callout-badge__label';
    labelEl.textContent = meta.label;
    badge.appendChild(iconEl);
    badge.appendChild(labelEl);
    return badge;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

const CALLOUT_BADGE_DECOS: Record<CalloutKind, Decoration> = {
  note: Decoration.replace({ widget: new CalloutBadgeWidget('note') }),
  tip: Decoration.replace({ widget: new CalloutBadgeWidget('tip') }),
  important: Decoration.replace({ widget: new CalloutBadgeWidget('important') }),
  warning: Decoration.replace({ widget: new CalloutBadgeWidget('warning') }),
  caution: Decoration.replace({ widget: new CalloutBadgeWidget('caution') }),
};

export function calloutBadgeDeco(kind: CalloutKind): Decoration {
  return CALLOUT_BADGE_DECOS[kind];
}

// `URL` nodes are special: inside `[label](url)` we want to hide them so
// only the label shows; inside an Autolink (`<https://x.com>`) the URL
// IS the visible text and hiding it would erase the link. We handle URL
// in the iterate callback by checking the parent.

// Inline mark decorations applied on top of the existing token highlight.
// Class names follow `cm-md-…` so theme overrides are easy.
const headingClass = (level: number) =>
  Decoration.mark({ class: `cm-md-h cm-md-h${level}`, inclusive: false });
const strongMark = Decoration.mark({ class: 'cm-md-strong' });
const emMark = Decoration.mark({ class: 'cm-md-em' });
const strikeMark = Decoration.mark({ class: 'cm-md-strike' });
const codeMark = Decoration.mark({ class: 'cm-md-code' });
const linkMark = Decoration.mark({ class: 'cm-md-link' });
const htmlUnderlineMark = Decoration.mark({ class: 'cm-md-html-u' });
const htmlMarkMark = Decoration.mark({ class: 'cm-md-html-mark cm-md-highlight' });
export const highlightMark = Decoration.mark({ class: 'cm-md-highlight' });
const htmlSubMark = Decoration.mark({ class: 'cm-md-html-sub' });
const htmlSupMark = Decoration.mark({ class: 'cm-md-html-sup' });
const htmlKbdMark = Decoration.mark({ class: 'cm-md-html-kbd' });

function inlineHtmlMark(kind: LiveInlineHtmlKind): Decoration {
  switch (kind) {
    case 'strong': return strongMark;
    case 'em': return emMark;
    case 'underline': return htmlUnderlineMark;
    case 'strike': return strikeMark;
    case 'mark': return htmlMarkMark;
    case 'sub': return htmlSubMark;
    case 'sup': return htmlSupMark;
    case 'code': return codeMark;
    case 'kbd': return htmlKbdMark;
  }
}

// Block-level line decorations.
const lineClass = (cls: string) => Decoration.line({ class: cls });
const quoteLine = lineClass('cm-md-quote-line');
const quoteStartLine = lineClass('cm-md-quote-line cm-md-quote-start');
const quoteEndLine = lineClass('cm-md-quote-line cm-md-quote-end');
const quoteSingleLine = lineClass('cm-md-quote-line cm-md-quote-start cm-md-quote-end');
export const calloutLine = (kind: string, edge = '') =>
  lineClass(`cm-md-quote-line cm-md-callout cm-md-callout--${kind}${edge}`);
const frontmatterLine = lineClass('cm-md-frontmatter-line');
const fencedLine = lineClass('cm-md-fenced-line');
const fencedStartLine = lineClass('cm-md-fenced-line cm-md-fenced-start');
const fencedEndLine = lineClass('cm-md-fenced-line cm-md-fenced-end');
const fencedSingleLine = lineClass('cm-md-fenced-line cm-md-fenced-start cm-md-fenced-end');
const headingLine = (level: number) => lineClass(`cm-md-heading-line cm-md-heading-line-${level}`);

const hideDeco = Decoration.replace({});

// ---------------------------------------------------------------------------
// List + horizontal-rule rendering (v4.7.1). Off the caret line we render
// the markdown the way a preview would; on the caret line the raw source is
// revealed so it stays editable — same model as the inline marks above.
//   - `- item` / `* item` / `+ item` → the marker becomes a • bullet glyph.
//   - `1. item`                       → number kept (it IS the visual), just
//                                       styled; not replaced.
//   - `- [ ] item`                    → the dash is hidden so the checkbox
//                                       (rendered by cm-task-list.ts) leads.
//   - `---` / `***` / `___`           → a real <hr> rule.
// ---------------------------------------------------------------------------
// Widgets carry their own inline styling so they render correctly under BOTH
// the liveEdit theme (here) and the edit-mode livePreview extension
// (cm-live-preview.ts), which reuses these via the exports below.
class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-md-bullet';
    span.textContent = '•';
    span.style.color = 'var(--md-list)';
    span.style.fontWeight = '700';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement('hr');
    hr.className = 'cm-md-hr';
    hr.style.display = 'inline-block';
    hr.style.width = '100%';
    hr.style.height = '0';
    hr.style.margin = '0.45em 0';
    hr.style.border = 'none';
    hr.style.borderTop = '1.5px solid var(--md-hr, var(--border))';
    hr.style.opacity = '0.85';
    hr.style.verticalAlign = 'middle';
    return hr;
  }
}

export const bulletDeco = Decoration.replace({ widget: new BulletWidget() });
export const hrDeco = Decoration.replace({ widget: new HrWidget() });

// Does the `ListMark`'s ListItem hold a GFM TaskMarker (`[ ]` / `[x]`)?
// Those are already rendered as a checkbox by cm-task-list.ts, so we hide the
// leading dash instead of swapping in a bullet.
export function listItemHasTask(listMark: MdSyntaxNode): boolean {
  const item = listMark.parent; // ListItem
  if (!item) return false;
  for (let child = item.firstChild; child; child = child.nextSibling) {
    if (child.name === 'TaskMarker' || child.name === 'Task') return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Code-block copy button (v4.11.18)
//
// Live-edit renders a fenced block like a preview would — the ``` lines are
// hidden — but a drag-select still yields the *source*: the fence lines and,
// for a block nested in a list, the container's leading indentation. Users
// copying a snippet into a terminal had to strip that by hand. So the block
// gets the same one-click copy button the preview pane has had since #195,
// and it copies the code the way a renderer would: fences dropped, the
// block's own indentation removed, code-relative indentation kept.
// ---------------------------------------------------------------------------

/** Label getter, installed by Editor.vue so the button follows the UI
 *  language without this module importing the i18n store. */
let copyLabelGetter: () => string = () => 'Copy';

export function setLiveEditCopyLabel(getter: () => string): void {
  copyLabelGetter = getter;
}

export interface LiveRenderOptions {
  getImageRoot?: () => string | null;
  getFilePath?: () => string | undefined;
}

export const liveRenderConfig = Facet.define<LiveRenderOptions, LiveRenderOptions>({
  combine: (values) => values[values.length - 1] || {},
});

class InlineImageWidget extends WidgetType {
  readonly src: string;
  readonly alt: string;
  readonly localPath: string | null;

  constructor(
    src: string,
    alt: string,
    localPath: string | null = null,
  ) {
    super();
    this.src = src;
    this.alt = alt;
    this.localPath = localPath;
  }

  eq(other: InlineImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.localPath === this.localPath;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-md-inline-image';
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.loading = 'lazy';
    img.draggable = false;
    if (this.localPath) img.dataset.solomdLocalSrc = this.localPath;
    img.onerror = () => {
      if (this.localPath) return;
      span.classList.add('cm-md-inline-image--broken');
      span.textContent = `🖼 ${this.alt || this.src}`;
    };
    span.appendChild(img);
    installSvgImageFallbacks(span, () => {
      span.classList.add('cm-md-inline-image--broken');
      span.textContent = `🖼 ${this.alt || this.src}`;
    });
    trackImageHeights(span);
    return span;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class CodeCopyWidget extends WidgetType {
  readonly code: string;
  readonly label: string;

  constructor(code: string) {
    super();
    this.code = code;
    this.label = copyLabelGetter();
  }

  eq(other: CodeCopyWidget) {
    return other.code === this.code && other.label === this.label;
  }

  toDOM() {
    const label = this.label;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-md-code-copy';
    btn.textContent = label;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-live', 'polite');
    // Inside `.cm-content` (contenteditable) a plain button still steals the
    // selection on mousedown/pointerdown — cancel that so clicking Copy never
    // moves the caret, scrolls the block, or pops the mobile soft keyboard.
    btn.contentEditable = 'false';
    const suppressSelection = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    btn.addEventListener('mousedown', suppressSelection);
    btn.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      if (ev.pointerType !== 'touch') ev.preventDefault();
    });
    let resetTimer: number | null = null;
    btn.addEventListener('click', async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      try {
        await copyPlainText(this.code);
        const copiedLabel = getCodeCopiedLabel().trim();
        btn.textContent = formatCopiedButtonText(copiedLabel);
        btn.title = copiedLabel || label;
        btn.setAttribute('aria-label', copiedLabel || label);
        btn.classList.add('is-copied');
        btn.dataset.copied = 'true';
        if (resetTimer !== null) window.clearTimeout(resetTimer);
        resetTimer = window.setTimeout(() => {
          resetTimer = null;
          if (!btn.isConnected) return;
          const nextLabel = copyLabelGetter();
          btn.textContent = nextLabel;
          btn.title = nextLabel;
          btn.setAttribute('aria-label', nextLabel);
          btn.classList.remove('is-copied');
          delete btn.dataset.copied;
        }, 1500);
      } catch {
        /* clipboard denied — leave the label alone rather than toast from
           inside a CM widget. */
      }
    });
    return btn;
  }

  ignoreEvent() {
    return true;
  }
}

/**
 * The text a copy button should put on the clipboard for the code block
 * spanning `startLine`..`endLine` (1-indexed, inclusive).
 *
 * Fenced blocks: drop the opening line and the closing fence (an
 * unterminated block at EOF has none), then strip at most the opening
 * fence's own indentation from each body line — CommonMark's rule, so a
 * fence nested in a list loses the list indent while a Python body keeps
 * its own. Indented (4-space) blocks: strip the whitespace prefix common
 * to every line, which is exactly the indentation that made it a block.
 *
 * Exported for the self-test harness.
 */
export function codeBlockClipboardText(
  doc: { line(n: number): { text: string } },
  isFenced: boolean,
  startLine: number,
  endLine: number,
): string {
  let bodyStart = startLine;
  let bodyEnd = endLine;
  if (isFenced) {
    bodyStart = startLine + 1;
    if (endLine > startLine && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(doc.line(endLine).text)) {
      bodyEnd = endLine - 1;
    }
  }
  if (bodyEnd < bodyStart) return '';
  const lines: string[] = [];
  for (let n = bodyStart; n <= bodyEnd; n += 1) lines.push(doc.line(n).text);
  const text = lines.join('\n');
  if (!isFenced) return dedentIndented(text);
  const fenceIndent = /^[ \t]*/.exec(doc.line(startLine).text)?.[0] ?? '';
  return dedentFenced(text, fenceIndent);
}

// Heading nodes 1..6 → level
const HEADING_LEVELS: Record<string, number> = {
  ATXHeading1: 1, ATXHeading2: 2, ATXHeading3: 3,
  ATXHeading4: 4, ATXHeading5: 5, ATXHeading6: 6,
  SetextHeading1: 1, SetextHeading2: 2,
};

/**
 * Check if the selection/caret intersects with an inline formatting element.
 * In Typora-style live editing, inline markers (**, *, ~~, `, [], ()) only
 * expand when the user moves the cursor directly onto or inside that specific
 * token, NOT just because the cursor is somewhere on the same line.
 */
export function caretTouchesInline(
  cFrom: number,
  cTo: number,
  selFrom: number,
  selTo: number,
  lineFrom?: number,
  lineTo?: number,
): boolean {
  if (selFrom !== selTo) {
    // Non-empty selection: only expand if the selection is strictly localized inside this container.
    // If the selection spans beyond this container (multi-word, multi-line, or Ctrl+A), keep it formatted!
    if (selFrom < cFrom || selTo > cTo) return false;
    return true;
  }
  // Collapsed cursor: strictly inside the container
  if (selFrom > cFrom && selFrom < cTo) return true;
  // If at the very boundary:
  // At the start of the line, allow caret at cFrom to touch
  if (lineFrom !== undefined && selFrom === cFrom && cFrom === lineFrom) return true;
  // At the very end of the line, allow caret at cTo to touch
  if (lineTo !== undefined && selFrom === cTo && cTo === lineTo) return true;
  return false;
}

/**
 * Find the enclosing inline syntax container for an inline marker.
 * Climbs up the Lezer syntax tree for StrongEmphasis, Emphasis, Strikethrough,
 * InlineCode, and Link.
 */
export function getInlineContainer(node: { name: string; node: { parent: any } }): { from: number; to: number } | null {
  let curr = node.node.parent;
  let inlineContainer: { from: number; to: number } | null = null;
  while (curr) {
    const pName = curr.name;
    if (
      pName === 'StrongEmphasis' ||
      pName === 'Emphasis' ||
      pName === 'Strikethrough' ||
      pName === 'InlineCode' ||
      pName === 'Link' ||
      pName === 'Image'
    ) {
      inlineContainer = { from: curr.from, to: curr.to };
      curr = curr.parent;
    } else {
      break;
    }
  }
  return inlineContainer;
}

function buildDecorations(view: EditorView): DecorationSet {
  const sel = view.state.selection.main;
  const fromLine = view.state.doc.lineAt(sel.from).number;
  const toLine = view.state.doc.lineAt(sel.to).number;
  const isMultiLineSelection = !sel.empty && fromLine !== toLine;
  const tree = syntaxTree(view.state);
  const opts = view.state.facet(liveRenderConfig);

  // We collect into a flat list of `Range<Decoration>` and then call
  // `Decoration.set(ranges, /* sort */ true)` — that's the documented
  // forgiving path for adding line + mark decorations together. The
  // `sort=true` arg lets CM6 sort by (from, startSide) for us, which is
  // necessary because line and mark decorations have different sides.
  const ranges: Range<Decoration>[] = [];

  const seenQuoteLines = new Set<number>();
  const seenCalloutHeaders = new Set<number>();
  const calloutMarkerRanges: Array<{ from: number; to: number }> = [];
  const isInsideCalloutMarker = (a: number, b: number) =>
    calloutMarkerRanges.some((r) => a >= r.from && b <= r.to);
  const seenFencedLines = new Set<number>();
  const seenCopyBlocks = new Set<number>();
  const seenHeadingLines = new Set<number>();
  const seenInlineHtmlLines = new Set<number>();
  const seenFrontmatterLines = new Set<number>();
  const fmEndLine = findFrontmatterEndLine(view.state.doc);

  for (const { from, to } of view.visibleRanges) {
    const firstVisLine = view.state.doc.lineAt(from).number;
    const lastVisLine = view.state.doc.lineAt(Math.min(to, view.state.doc.length)).number;
    if (fmEndLine > 0 && firstVisLine <= fmEndLine) {
      const endFm = Math.min(lastVisLine, fmEndLine);
      for (let ln = firstVisLine; ln <= endFm; ln += 1) {
        const lineObj = view.state.doc.line(ln);
        if (!seenFrontmatterLines.has(lineObj.from)) {
          seenFrontmatterLines.add(lineObj.from);
          ranges.push(frontmatterLine.range(lineObj.from));
        }
      }
    }

    tree.iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        const nFrom = node.from;
        const nTo = node.to;
        const lineObj = view.state.doc.lineAt(nFrom);
        const lineAtNode = lineObj.number;
        const lineEndAtNode = view.state.doc.lineAt(
          Math.min(nTo, view.state.doc.length),
        ).number;
        if (fmEndLine > 0 && lineEndAtNode <= fmEndLine) return false;
        const caretTouchesLine = !isMultiLineSelection && (lineEndAtNode >= fromLine && lineAtNode <= toLine);
        const caretTouches = caretTouchesLine;

        // ---- Inline Image rendering ----
        if (name === 'Image') {
          // If the line is a standalone block image, let cm-live-blocks handle it as a block widget.
          if (IMAGE_LINE_RE.test(lineObj.text)) {
            return false;
          }
          const touches = caretTouchesInline(nFrom, nTo, sel.from, sel.to, lineObj.from, lineObj.to);
          if (!touches) {
            const raw = view.state.sliceDoc(nFrom, nTo);
            const m = /!\[([^\]]*)\]\(\s*<?([^>)]+?)>?(?:\s+["'][^"']*["'])?\s*\)/.exec(raw);
            if (m) {
              const alt = m[1];
              const rawSrc = m[2];
              const root = opts?.getImageRoot?.() ?? null;
              const filePath = opts?.getFilePath?.();
              const src = resolveImageSrc(rawSrc, root, filePath);
              const localPath = resolveImagePath(rawSrc, root, filePath);
              ranges.push(
                Decoration.replace({
                  widget: new InlineImageWidget(
                    src,
                    alt,
                    isLocalSvgPath(localPath) ? localPath : null,
                  ),
                }).range(nFrom, nTo),
              );
              return false; // Skip children of this image node
            }
          }
        }

        // ---- Escape backslash (`\*` -> `*`) ----
        if (name === 'Escape' && nTo > nFrom) {
          const inlineContainer = getInlineContainer(node);
          const touches = inlineContainer
            ? caretTouchesInline(
                inlineContainer.from,
                inlineContainer.to,
                sel.from,
                sel.to,
                lineObj.from,
                lineObj.to,
              )
            : caretTouchesLine;
          if (!touches) {
            ranges.push(hideDeco.range(nFrom, Math.min(nFrom + 1, nTo)));
          }
          return;
        }

        // ---- Marker hiding (inline-specific off-caret, block-specific off-line) ----
        if (HIDDEN_MARK_NODES.has(name)) {
          if (name === 'LinkMark' && isInsideCalloutMarker(nFrom, nTo)) {
            return;
          }
          const inlineContainer = getInlineContainer(node);
          // For ATX heading markers (#, ##), only reveal the marker when the caret
          // is placed directly at or touching the marker prefix itself, not when
          // the user is editing the heading title text (matches Typora WYSIWYG behavior).
          const touches = name === 'HeaderMark'
            ? (!isMultiLineSelection && sel.from <= nTo + 1 && sel.to >= lineObj.from)
            : (inlineContainer
                ? caretTouchesInline(
                    inlineContainer.from,
                    inlineContainer.to,
                    sel.from,
                    sel.to,
                    lineObj.from,
                    lineObj.to,
                  )
                : caretTouchesLine);

          if (!touches && nTo > nFrom) {
            // v4.3.5 #83 — for ATX heading marks (`#`, `##`, …) also hide
            // the single trailing space that separates the marker from
            // the heading text. Without this, the space character remains
            // and renders at the heading line's font-size, so H1 (1.85em
            // space) visibly indents further than H4 (1.1em space) etc.
            // Headings end up looking left-staggered instead of aligned.
            let hideTo = nTo;
            if (name === 'HeaderMark') {
              // Setext headings put `HeaderMark` on the underline (---/===)
              // line, with no following space to eat. Only widen for ATX.
              if (lineObj.from === nFrom && nTo - nFrom <= 6) {
                const after = view.state.doc.sliceString(nTo, Math.min(nTo + 1, view.state.doc.length));
                if (after === ' ') hideTo = nTo + 1;
              }
            }
            ranges.push(hideDeco.range(nFrom, hideTo));
          }
          return;
        }

        // ---- URL: hide only when it's the destination part of a real
        //      `[label](url)` link. Autolinks (`<https://x.com>`) make
        //      the URL the visible text, so we leave it alone there. ----
        if (name === 'URL') {
          const parent = getInlineContainer(node);
          if (parent && nTo > nFrom) {
            const touches = caretTouchesInline(
              parent.from,
              parent.to,
              sel.from,
              sel.to,
              lineObj.from,
              lineObj.to,
            );
            if (!touches) {
              ranges.push(hideDeco.range(nFrom, nTo));
            }
          }
          return;
        }

        // ---- Headings: line class for sizing + heading mark on text ----
        if (HEADING_LEVELS[name]) {
          const level = HEADING_LEVELS[name];
          const lineObj = view.state.doc.lineAt(nFrom);
          if (!seenHeadingLines.has(lineObj.from)) {
            seenHeadingLines.add(lineObj.from);
            ranges.push(headingLine(level).range(lineObj.from));
          }
          if (nFrom < nTo) {
            ranges.push(
              headingClass(level).range(nFrom, Math.min(nTo, view.state.doc.length)),
            );
          }
          return;
        }

        // ---- Inline strong / emphasis / strike ----
        if (name === 'StrongEmphasis' && nFrom < nTo) {
          ranges.push(strongMark.range(nFrom, nTo));
          return;
        }
        if (name === 'Emphasis' && nFrom < nTo) {
          ranges.push(emMark.range(nFrom, nTo));
          return;
        }
        if (name === 'Strikethrough' && nFrom < nTo) {
          ranges.push(strikeMark.range(nFrom, nTo));
          return;
        }

        // ---- Inline code ----
        if (name === 'InlineCode' && nFrom < nTo) {
          ranges.push(codeMark.range(nFrom, nTo));
          return;
        }

        // ---- Links ----
        if (name === 'Link' && nFrom < nTo) {
          if (isInsideCalloutMarker(nFrom, nTo)) {
            return false;
          }
          ranges.push(linkMark.range(nFrom, nTo));
          return;
        }

        // ---- Blockquote + GitHub Callout line styling ----
        if (name === 'Blockquote') {
          const startLine = view.state.doc.lineAt(nFrom).number;
          const endLine = view.state.doc.lineAt(
            Math.min(nTo, view.state.doc.length),
          ).number;
          const firstLine = view.state.doc.line(startLine);
          const calloutHeader = parseCalloutHeader(firstLine.text);
          const calloutKind = calloutHeader?.kind;
          if (calloutHeader) {
            const mFrom = firstLine.from + calloutHeader.markerFrom;
            const mTo = firstLine.from + calloutHeader.markerTo;
            calloutMarkerRanges.push({ from: mFrom, to: mTo });
            const caretOnHeader =
              !isMultiLineSelection && startLine >= fromLine && startLine <= toLine;
            if (
              !caretOnHeader &&
              mFrom >= from &&
              mTo <= to &&
              !seenCalloutHeaders.has(firstLine.from)
            ) {
              seenCalloutHeaders.add(firstLine.from);
              ranges.push(calloutBadgeDeco(calloutHeader.kind).range(mFrom, mTo));
            }
          }
          const lo = Math.max(startLine, firstVisLine);
          const hi = Math.min(endLine, lastVisLine);
          for (let ln = lo; ln <= hi; ln++) {
            const lineObj = view.state.doc.line(ln);
            if (!seenQuoteLines.has(lineObj.from)) {
              seenQuoteLines.add(lineObj.from);
              const isStart = ln === startLine;
              const isEnd = ln === endLine;
              if (calloutKind) {
                const edge =
                  isStart && isEnd
                    ? ' cm-md-quote-start cm-md-quote-end cm-md-callout-head'
                    : isStart
                      ? ' cm-md-quote-start cm-md-callout-head'
                      : isEnd
                        ? ' cm-md-quote-end'
                        : '';
                ranges.push(calloutLine(calloutKind, edge).range(lineObj.from));
              } else {
                const deco =
                  isStart && isEnd
                    ? quoteSingleLine
                    : isStart
                      ? quoteStartLine
                      : isEnd
                        ? quoteEndLine
                        : quoteLine;
                ranges.push(deco.range(lineObj.from));
              }
            }
          }
          return;
        }

        // ---- Fenced code block background + copy button ----
        if (name === 'FencedCode' || name === 'CodeBlock') {
          const startLine = view.state.doc.lineAt(nFrom).number;
          const endLine = view.state.doc.lineAt(
            Math.min(nTo, view.state.doc.length),
          ).number;
          const lo = Math.max(startLine, firstVisLine);
          const hi = Math.min(endLine, lastVisLine);
          const collapsedByWidget = view.state.facet(renderedCodeBlocks) &&
            !view.state.selection.ranges.some((range) => range.from <= nTo && range.to >= nFrom);
          if (collapsedByWidget) {
            for (let ln = lo; ln <= hi; ln++) {
              seenFencedLines.add(view.state.doc.line(ln).from);
            }
            return false;
          }
          for (let ln = lo; ln <= hi; ln++) {
            const lineObj = view.state.doc.line(ln);
            if (!seenFencedLines.has(lineObj.from)) {
              seenFencedLines.add(lineObj.from);
              if (startLine === endLine) {
                ranges.push(fencedSingleLine.range(lineObj.from));
              } else if (ln === startLine) {
                ranges.push(fencedStartLine.range(lineObj.from));
              } else if (ln === endLine) {
                ranges.push(fencedEndLine.range(lineObj.from));
              } else {
                ranges.push(fencedLine.range(lineObj.from));
              }
            }
          }
          // v4.11.18 — the copy button rides the block's first line and is
          // positioned into its top-right corner by CSS. Only emit it when
          // that line is inside the range we're building decorations for
          // (ViewPlugin decorations must stay within the viewport), and only
          // once per block when a block straddles two visible ranges.
          const firstLine = view.state.doc.line(startLine);
          if (
            firstLine.from >= from
            && firstLine.from <= to
            && !seenCopyBlocks.has(firstLine.from)
          ) {
            seenCopyBlocks.add(firstLine.from);
            const code = codeBlockClipboardText(
              view.state.doc,
              name === 'FencedCode',
              startLine,
              endLine,
            );
            if (code.trim()) {
              ranges.push(
                Decoration.widget({
                  widget: new CodeCopyWidget(code),
                  side: -1,
                }).range(firstLine.from),
              );
            }
          }
          return;
        }

        // ---- List markers (v4.7.1) ----
        // Bullets (`-`/`*`/`+`) become a • glyph; ordered numbers stay; a
        // task item's dash is hidden so the checkbox widget leads. Revealed
        // (raw) on the caret line so the marker stays editable.
        if (name === 'ListMark') {
          if (caretTouches || nTo <= nFrom) return;
          const mark = view.state.doc.sliceString(nFrom, nTo);
          const isBullet = mark === '-' || mark === '*' || mark === '+';
          if (!isBullet) return; // ordered list ("1.", "2)") keeps its number
          if (listItemHasTask(node.node as unknown as MdSyntaxNode)) {
            // Hide "- " (dash + trailing space) — the checkbox renders the item.
            const after = view.state.doc.sliceString(
              nTo,
              Math.min(nTo + 1, view.state.doc.length),
            );
            ranges.push(hideDeco.range(nFrom, after === ' ' ? nTo + 1 : nTo));
          } else {
            ranges.push(bulletDeco.range(nFrom, nTo));
          }
          return;
        }

        // ---- Horizontal rule (v4.7.1): `---` / `***` / `___` → <hr> ----
        if (name === 'HorizontalRule') {
          if (caretTouches || nTo <= nFrom) return;
          ranges.push(hrDeco.range(nFrom, nTo));
          return;
        }
      },
    });

    // Paired inline HTML is valid Markdown, but CodeMirror's live editor used
    // to leave tags such as `<strong>` and `<sup>` visible; ditto the
    // markdown-it-mark `==highlight==` the preview renders (#199). Hide the
    // paired markers and style their contents while the caret is off the
    // line. Moving the caret onto the line reveals the exact source for
    // editing. Fenced-code lines and inline-code spans are skipped — they
    // must show their source verbatim.
    const firstVisibleLine = view.state.doc.lineAt(from).number;
    const lastVisibleLine = view.state.doc.lineAt(
      Math.min(to, view.state.doc.length),
    ).number;
    for (let lineNo = firstVisibleLine; lineNo <= lastVisibleLine; lineNo += 1) {
      if (fmEndLine > 0 && lineNo <= fmEndLine) continue;
      if (seenInlineHtmlLines.has(lineNo)) continue;
      seenInlineHtmlLines.add(lineNo);
      const line = view.state.doc.line(lineNo);
      if (seenFencedLines.has(line.from)) continue;
      const base = line.from;
      const scanText = maskInlineCode(line.text);
      for (const span of findInlineHtmlSpans(scanText)) {
        const spanFrom = base + span.openFrom;
        const spanTo = base + span.closeTo;
        if (caretTouchesInline(spanFrom, spanTo, sel.from, sel.to, line.from, line.to)) {
          continue;
        }
        ranges.push(hideDeco.range(base + span.openFrom, base + span.openTo));
        if (span.contentTo > span.contentFrom) {
          ranges.push(
            inlineHtmlMark(span.kind).range(
              base + span.contentFrom,
              base + span.contentTo,
            ),
          );
        }
        ranges.push(hideDeco.range(base + span.closeFrom, base + span.closeTo));
      }
      for (const span of findMarkSpans(scanText)) {
        const spanFrom = base + span.openFrom;
        const spanTo = base + span.closeTo;
        const touches = caretTouchesInline(spanFrom, spanTo, sel.from, sel.to, line.from, line.to);
        if (!touches) {
          ranges.push(hideDeco.range(base + span.openFrom, base + span.openTo));
        }
        ranges.push(
          htmlMarkMark.range(base + span.contentFrom, base + span.contentTo),
        );
        if (!touches) {
          ranges.push(hideDeco.range(base + span.closeFrom, base + span.closeTo));
        }
      }
    }
  }

  // sort = true so CM6 handles (from, side) ordering regardless of the
  // mixed line/mark/replace decorations we collected.
  return Decoration.set(ranges, true);
}

const liveRenderPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(u: ViewUpdate) {
      // IME composition guard (#108) — don't rebuild decorations on the
      // composing line while a Windows IME (Sogou) candidate window is open,
      // or the mid-composition DOM swap drops the composition ("吃字").
      const frozen = frozenDuringComposition(u, this.decorations);
      if (frozen) {
        this.decorations = frozen;
        return;
      }
      // See cm-drag-aware.ts — freeze marker toggles during pointer drag
      // so Windows WebView2 doesn't lose pointer capture mid-selection.
      const dragEnded = u.transactions.some(isDragEndTransaction);
      const imeFlush = u.transactions.some(isImeSafeFlushTransaction);
      const treeChanged = syntaxTree(u.startState) !== syntaxTree(u.state);
      if (u.docChanged || u.viewportChanged || dragEnded || imeFlush || treeChanged) {
        this.decorations = buildDecorations(u.view);
        return;
      }
      if (u.selectionSet && !isDragging(u.state)) {
        this.decorations = buildDecorations(u.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    eventHandlers: {
      mousedown(e: MouseEvent) {
        if ((e.ctrlKey || e.metaKey) && (e.target as HTMLElement)?.closest('.cm-md-link')) {
          e.preventDefault();
        }
        return false;
      },
      click(e: MouseEvent, view: EditorView) {
        if (!e.ctrlKey && !e.metaKey) return false;
        const target = e.target as HTMLElement | null;
        const linkEl = target?.closest('.cm-md-link');
        if (!linkEl) return false;

        const pos = view.posAtDOM(linkEl);
        if (pos == null) return false;

        const tree = syntaxTree(view.state);
        let node = tree.resolveInner(pos, 1);
        while (node && node.name !== 'Link' && node.parent) {
          node = node.parent;
        }
        if (node && node.name === 'Link') {
          let url = '';
          const urlNode = node.getChild('URL');
          if (urlNode) {
            url = view.state.doc.sliceString(urlNode.from, urlNode.to);
          } else {
            const raw = view.state.doc.sliceString(node.from, node.to);
            const m = raw.match(/\]\(([^)\s]+)/);
            if (m) url = m[1];
          }
          if (url) {
            url = url.trim().replace(/^<(.+)>$/, '$1');
            e.preventDefault();
            e.stopPropagation();
            if (url.startsWith('#')) {
              const targetAnchor = url.slice(1).trim().toLowerCase();
              if (targetAnchor) {
                const lines = view.state.doc.lines;
                for (let ln = 1; ln <= lines; ln++) {
                  const text = view.state.doc.line(ln).text;
                  const hm = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(text);
                  if (!hm) continue;
                  const slug = hm[1].trim().toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s+/g, '-');
                  if (slug === targetAnchor || hm[1].trim().toLowerCase() === targetAnchor) {
                    const lineStart = view.state.doc.line(ln).from;
                    view.dispatch({
                      selection: { anchor: lineStart },
                      effects: EditorView.scrollIntoView(lineStart, { y: 'start', yMargin: 48 }),
                    });
                    return true;
                  }
                }
              }
              return true;
            }
            if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(url)) {
              const target = url.replace(/^\.\//, '');
              window.dispatchEvent(new CustomEvent('solomd:wiki-open', { detail: { target } }));
              return true;
            }
            void openExternalUrl(url);
            return true;
          }
        }
        return false;
      },
    },
  }
);

// Rich syntax highlighting — same palette as cm-live-preview.ts but kept
// here so live-edit can be used independently of the live-preview toggle.
const liveEditHighlightStyle = HighlightStyle.define([
  { tag: t.heading1, fontWeight: '700', color: 'var(--md-h1)' },
  { tag: t.heading2, fontWeight: '700', color: 'var(--md-h2)' },
  { tag: t.heading3, fontWeight: '700', color: 'var(--md-h3)' },
  { tag: t.heading4, fontWeight: '700', color: 'var(--md-h4)' },
  { tag: t.heading5, fontWeight: '700', color: 'var(--md-h5)' },
  { tag: t.heading6, fontWeight: '700', color: 'var(--md-h6)' },
  { tag: t.strong, fontWeight: '700', color: 'var(--md-strong)' },
  { tag: t.emphasis, fontStyle: 'italic', color: 'var(--md-em)' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--text-muted)' },
  { tag: t.link, color: 'var(--md-link)' },
  { tag: t.url, color: 'var(--md-url)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)' },
  { tag: t.quote, color: 'var(--md-quote)', fontStyle: 'italic' },
  { tag: t.contentSeparator, color: 'var(--md-hr)' },
  { tag: t.processingInstruction, color: 'var(--text-faint)' },
  // Code-block syntax (nested languages)
  { tag: t.keyword, color: 'var(--syn-keyword)' },
  { tag: t.string, color: 'var(--syn-string)' },
  { tag: t.number, color: 'var(--syn-number)' },
  { tag: t.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: t.function(t.variableName), color: 'var(--syn-function)' },
  { tag: t.variableName, color: 'var(--syn-variable)' },
  { tag: t.typeName, color: 'var(--syn-type)' },
  { tag: t.className, color: 'var(--syn-type)' },
  { tag: t.propertyName, color: 'var(--syn-property)' },
  { tag: t.operator, color: 'var(--syn-operator)' },
  { tag: t.punctuation, color: 'var(--text-muted)' },
  { tag: t.bracket, color: 'var(--text-muted)' },
  { tag: t.bool, color: 'var(--syn-number)' },
  { tag: t.null, color: 'var(--syn-number)' },
  { tag: t.tagName, color: 'var(--syn-keyword)' },
  { tag: t.attributeName, color: 'var(--syn-property)' },
  { tag: t.attributeValue, color: 'var(--syn-string)' },
]);

// Theme: heading sizes match the Preview pane sizes (h1 2em, h2 1.5em,
// h3 1.2em) so toggling between liveEdit and preview feels seamless.
const liveEditTheme = EditorView.theme({
  '.cm-line': {
    fontVariantLigatures: 'none',
  },
  // Heading lines — use line-decoration to size whole line so layout
  // doesn't jump when markers are revealed/hidden.
  // Note: do NOT set a custom lineHeight here. Heading visual height is
  // achieved through fontSize + padding alone. Overriding lineHeight per
  // line breaks CodeMirror's posAtCoords math (it caches line-box metrics
  // measured against the base lineHeight), making click-to-position land
  // on the wrong line. Keep line-height uniform at the .cm-scroller base.
  '.cm-md-heading-line-1': {
    fontSize: '1.85em',
    fontWeight: '700',
    paddingTop: '0.4em',
    paddingBottom: '0.22em',
    borderBottom: '1px solid color-mix(in srgb, var(--border) 75%, transparent)',
  },
  '.cm-md-heading-line-2': {
    fontSize: '1.5em',
    fontWeight: '700',
    paddingTop: '0.32em',
    paddingBottom: '0.18em',
    borderBottom: '1px solid color-mix(in srgb, var(--border) 65%, transparent)',
  },
  '.cm-md-heading-line-3': {
    fontSize: '1.22em',
    fontWeight: '700',
    paddingTop: '0.18em',
  },
  '.cm-md-heading-line-4': { fontSize: '1.1em', fontWeight: '700' },
  '.cm-md-heading-line-5': { fontWeight: '700' },
  '.cm-md-heading-line-6': { fontSize: '0.95em', fontWeight: '700', color: 'var(--text-muted)' },

  // Heading text color (from the heading mark). The line decoration sets
  // Heading text color (from the heading mark). Inherits clean body text color
  // identical to reading mode.
  '.cm-md-h1, .cm-md-h2, .cm-md-h3, .cm-md-h4, .cm-md-h5, .cm-md-h6': {
    color: 'inherit',
  },

  '.cm-md-strong': { fontWeight: '700', color: 'inherit' },
  '.cm-md-em': { fontStyle: 'italic', color: 'inherit' },
  '.cm-md-strike': { textDecoration: 'line-through', color: 'var(--text-muted)' },
  '.cm-md-html-u': { textDecoration: 'underline' },
  '.cm-md-html-mark, .cm-md-highlight': {
    backgroundColor: 'var(--md-highlight-bg, rgba(251, 191, 36, 0.32))',
    color: 'inherit',
    padding: '0.04em 0.22em',
    borderRadius: '3px',
    boxDecorationBreak: 'clone',
  },
  '.cm-md-html-sub': { fontSize: '0.75em', verticalAlign: 'sub' },
  '.cm-md-html-sup': { fontSize: '0.75em', verticalAlign: 'super' },
  '.cm-md-html-kbd': {
    display: 'inline-block',
    fontFamily: 'var(--font-mono)',
    fontSize: '0.82em',
    lineHeight: '1.2',
    color: 'var(--text)',
    backgroundColor: 'var(--bg-hover, #f3f4f6)',
    border: '1px solid var(--border, #d1d5db)',
    borderRadius: '4px',
    boxShadow: '0 1px 0 1px rgba(0, 0, 0, 0.08), inset 0 -1px 0 rgba(0, 0, 0, 0.15)',
    padding: '0.15em 0.45em',
    verticalAlign: 'middle',
    whiteSpace: 'nowrap',
  },

  // Inline code: matches Preview.vue / Reading mode exactly — inherits prose text color,
  // uses subtle var(--bg-hover) backdrop, no red/pink tint.
  '.cm-md-code': {
    fontFamily: 'var(--font-mono)',
    color: 'inherit',
    backgroundColor: 'var(--bg-hover)',
    padding: '0.15em 0.4em',
    borderRadius: '4px',
    fontSize: '0.9em',
  },

  '.cm-md-link': {
    color: 'var(--accent)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
    transition: 'opacity 0.15s ease',
  },
  '.cm-md-link:hover': {
    opacity: '0.82',
  },

  // v4.7.1 — bullet glyph that replaces a `-`/`*`/`+` list marker off-line.
  // Matches reading mode default list bullet color (inherits body text color).
  '.cm-md-bullet': {
    color: 'inherit',
    fontWeight: '700',
  },

  // v4.7.1 — `---` / `***` / `___` rendered as a real rule off-line. The
  // widget replaces the whole marker run, so make it span the text column.
  '.cm-md-hr': {
    display: 'inline-block',
    width: '100%',
    height: '0',
    margin: '0.45em 0',
    border: 'none',
    borderTop: '1.5px solid var(--md-hr, var(--border))',
    opacity: '0.85',
    verticalAlign: 'middle',
  },

  '.cm-md-quote-line': {
    borderLeft: '3.5px solid var(--md-quote-border, var(--md-quote, var(--border)))',
    paddingLeft: '14px',
    paddingRight: '10px',
    color: 'var(--md-quote-text, var(--text-muted))',
    backgroundColor: 'color-mix(in srgb, var(--bg-hover) 42%, transparent)',
  },
  '.cm-md-quote-start': {
    borderTopRightRadius: '4px',
    paddingTop: '4px',
  },
  '.cm-md-quote-end': {
    borderBottomRightRadius: '4px',
    paddingBottom: '4px',
  },
  '.cm-md-frontmatter-line': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.88em',
    color: 'var(--text-faint, var(--text-muted))',
    backgroundColor: 'var(--bg-elev, rgba(127, 127, 127, 0.05))',
  },
  '.cm-md-callout--note': {
    borderLeftColor: 'var(--callout-note, #316dca)',
    backgroundColor: 'color-mix(in srgb, var(--callout-note, #316dca) 8%, transparent)',
  },
  '.cm-md-callout--tip': {
    borderLeftColor: 'var(--callout-tip, #347d39)',
    backgroundColor: 'color-mix(in srgb, var(--callout-tip, #347d39) 8%, transparent)',
  },
  '.cm-md-callout--important': {
    borderLeftColor: 'var(--callout-important, #8256d0)',
    backgroundColor: 'color-mix(in srgb, var(--callout-important, #8256d0) 8%, transparent)',
  },
  '.cm-md-callout--warning': {
    borderLeftColor: 'var(--callout-warning, #a8750a)',
    backgroundColor: 'color-mix(in srgb, var(--callout-warning, #a8750a) 8%, transparent)',
  },
  '.cm-md-callout--caution': {
    borderLeftColor: 'var(--callout-caution, #c93c37)',
    backgroundColor: 'color-mix(in srgb, var(--callout-caution, #c93c37) 8%, transparent)',
  },
  '.cm-md-callout-badge': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    fontWeight: '600',
    fontSize: '0.9em',
    fontStyle: 'normal',
    lineHeight: '1.35',
    padding: '1px 8px 1px 6px',
    borderRadius: '999px',
    verticalAlign: 'baseline',
    cursor: 'text',
  },

  '.cm-md-fenced-line': {
    backgroundColor: 'var(--md-code-bg)',
    fontFamily: 'var(--font-mono)',
    color: 'var(--text)',
    paddingLeft: '16px',
    paddingRight: '16px',
    borderLeft: '1px solid var(--border)',
    borderRight: '1px solid var(--border)',
    boxSizing: 'border-box',
    position: 'relative',
  },

  // v4.12.1 — macOS traffic-light window header on code block start line.
  // Perfectly mirrors Reading mode's `.code-block-shell::before`.
  '.cm-md-fenced-start': {
    borderTop: '1px solid var(--border)',
    borderTopLeftRadius: '8px',
    borderTopRightRadius: '8px',
    borderBottom: '1px solid var(--border)',
    backgroundColor: 'var(--bg-elev) !important',
    minHeight: '28px',
    paddingTop: '4px',
    paddingLeft: '54px !important',
    backgroundImage: 'radial-gradient(circle at 14px 14px, #ff5f56 0px, #ff5f56 4px, transparent 4px), radial-gradient(circle at 26px 14px, #ffbd2e 0px, #ffbd2e 4px, transparent 4px), radial-gradient(circle at 38px 14px, #27c93f 0px, #27c93f 4px, transparent 4px)',
    backgroundRepeat: 'no-repeat',
  },

  '.cm-md-fenced-end': {
    borderBottom: '1px solid var(--border)',
    borderBottomLeftRadius: '8px',
    borderBottomRightRadius: '8px',
    paddingBottom: '4px',
    minHeight: '12px',
    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.04)',
  },

  // v4.11.18 / v4.12.1 — code-block copy button. Rides in the window header bar
  // on the first line, matching Reading mode (.code-copy-button).
  '.cm-md-code-copy': {
    position: 'absolute',
    zIndex: '3',
    top: '3px',
    right: '8px',
    minWidth: '48px',
    height: '22px',
    padding: '0 8px',
    border: '1px solid var(--border)',
    borderRadius: '6px',
    background: 'var(--bg)',
    color: 'var(--text-muted)',
    font: '11px/1 var(--font-ui)',
    cursor: 'pointer',
    opacity: '0.85',
    userSelect: 'none',
    transition: 'opacity 0.16s ease, color 0.16s ease, border-color 0.16s ease, background-color 0.16s ease, transform 0.16s ease',
  },
  '.cm-md-code-copy:hover, .cm-md-code-copy:focus-visible': {
    opacity: '1',
    color: 'var(--accent)',
    background: 'var(--accent-soft, var(--bg))',
    borderColor: 'var(--accent-ring, var(--accent))',
    outline: 'none',
  },
  '.cm-md-code-copy.is-copied': {
    opacity: '1',
    color: 'var(--success, #16a34a)',
    borderColor: 'color-mix(in srgb, var(--success, #16a34a) 55%, var(--border))',
    background: 'color-mix(in srgb, var(--success, #16a34a) 10%, var(--bg))',
  },

  // #82 / #44 — selection highlight inside code was invisible in live-edit.
  // Inline `.cm-md-code` and `.cm-md-fenced-line` paint an opaque
  // `--md-code-bg`, and CM6's `layer` extension writes inline
  // `style="z-index: -2"` on `.cm-selectionLayer`, parking the selection
  // BENEATH those backgrounds. `!important` beats the inline style so the
  // selection layer sits above the code bg; 45% alpha keeps the code text
  // readable through the highlight. (The same fix already lives in
  // cm-live-preview.ts — the earlier patches only covered that mode, not
  // this one, which is the WYSIWYG "live edit" the reporters actually use.)
  '.cm-selectionLayer': { zIndex: '2 !important', pointerEvents: 'none !important' },
  '.cm-selectionBackground': {
    backgroundColor: 'var(--selection-bg, rgba(56, 139, 253, 0.24)) !important',
    pointerEvents: 'none !important',
  },

  // Inline images
  '.cm-md-inline-image': {
    display: 'inline-block',
    verticalAlign: 'middle',
    margin: '0 4px',
  },
  '.cm-md-inline-image img': {
    maxWidth: '100%',
    maxHeight: '400px',
    height: 'auto',
    borderRadius: '6px',
    verticalAlign: 'middle',
    cursor: 'pointer',
  },
  '.cm-md-inline-image--broken': {
    display: 'inline-block',
    padding: '2px 6px',
    fontSize: '12px',
    color: 'var(--text-faint)',
    fontStyle: 'italic',
  },
});

/**
 * Bundle for the v2.3 "live edit" view mode. Wire into Editor.vue as the
 * rich-extensions value when `viewMode === 'liveEdit'` and the tab is
 * markdown.
 *
 * v3.6 (issue #44): pass the optional `blocks` extensions in to add
 * image / table live-render widgets (cm-live-blocks). The caller is
 * responsible for building those with workspace + file-path context;
 * we just splice them into the bundle so they live in the same
 * compartment as the rest of the live-edit machinery.
 */
/**
 * Prevents tapping a live-rendered GFM task checkbox on touch screens from
 * focusing `.cm-content`, opening the mobile soft keyboard, or jumping the
 * caret onto that line (which would tear down the widget before `click`).
 * Drag gestures (>= 10px) pass through undisturbed so scrolling stays fluid.
 */
export function taskCheckboxTouchGuard() {
  let touchTarget: HTMLInputElement | null = null;
  let startX = 0;
  let startY = 0;
  return EditorView.domEventHandlers({
    mousedown(event) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.cm-task-checkbox')) {
        event.preventDefault();
        return true;
      }
      return false;
    },
    pointerdown(event) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.cm-task-checkbox')) {
        if (event.pointerType !== 'touch') {
          event.preventDefault();
        }
        return true;
      }
      return false;
    },
    touchstart(event) {
      const target = event.target as HTMLElement | null;
      const cb = target?.closest('.cm-task-checkbox') as HTMLInputElement | null;
      if (!cb || event.touches.length !== 1) {
        touchTarget = null;
        return false;
      }
      touchTarget = cb;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      return true;
    },
    touchend(event) {
      if (!touchTarget) return false;
      const cb = touchTarget;
      touchTarget = null;
      const touch = event.changedTouches[0];
      if (!touch) return false;
      const dx = Math.abs(touch.clientX - startX);
      const dy = Math.abs(touch.clientY - startY);
      if (dx < 10 && dy < 10) {
        // Cancel the synthetic mousedown/focus that would pop the soft keyboard,
        // and directly toggle the checkbox via its registered click handler.
        event.preventDefault();
        event.stopPropagation();
        cb.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
      }
      return false;
    },
    touchcancel() {
      touchTarget = null;
      return false;
    },
  });
}

export function liveEditExtension(blocks: any[] = [], opts?: LiveRenderOptions) {
  return [
    syntaxHighlighting(liveEditHighlightStyle),
    opts ? liveRenderConfig.of(opts) : [],
    liveRenderPlugin,
    taskCheckboxTouchGuard(),
    liveEditTheme,
    ...blocks,
  ];
}

// ---------------------------------------------------------------------------
// Self-test hook (used by dev-mcp `solomd_get_editor_decorations`).
//
// We expose a tiny window-level helper that, when the editor is mounted,
// reports the current visible-range decoration counts. The Tauri webview
// can't be poked directly from MCP, so this isn't called by the MCP
// server itself — instead the MCP tool returns "look at the DOM by
// querying `.cm-md-heading-line-1` etc.". We document the class names
// there as the contract.
// ---------------------------------------------------------------------------

/**
 * Stable list of class names this extension emits, exported so the dev-mcp
 * `solomd_get_editor_decorations` tool (and any future automated tests)
 * can assert on them.
 */
export const LIVE_EDIT_CLASSES = [
  'cm-md-heading-line-1',
  'cm-md-heading-line-2',
  'cm-md-heading-line-3',
  'cm-md-heading-line-4',
  'cm-md-heading-line-5',
  'cm-md-heading-line-6',
  'cm-md-strong',
  'cm-md-em',
  'cm-md-strike',
  'cm-md-html-u',
  'cm-md-html-mark',
  'cm-md-highlight',
  'cm-md-html-sub',
  'cm-md-html-sup',
  'cm-md-html-kbd',
  'cm-md-code',
  'cm-md-link',
  'cm-md-quote-line',
  'cm-md-callout',
  'cm-md-callout-badge',
  'cm-md-fenced-line',
  'cm-md-fenced-start',
  'cm-md-fenced-end',
  'cm-md-code-copy',
  'cm-md-bullet',
  'cm-md-hr',
] as const;
