/**
 * Small HTML recognizers shared by the two live-edit renderers.
 *
 * The full preview delegates HTML parsing to markdown-it/the browser. Live
 * edit cannot do that for the whole document because CodeMirror must retain
 * editable source positions, so it only recognizes safe-to-collapse block
 * containers and paired, single-line formatting tags.
 */

export const LIVE_HTML_BLOCK_TAGS = [
  'table',
  'div',
  'details',
  'figure',
  'iframe',
  'blockquote',
  'pre',
  'section',
  'article',
  'aside',
] as const;

const BLOCK_START_RE = new RegExp(
  `^\\s*<(${LIVE_HTML_BLOCK_TAGS.join('|')})\\b[^>]*>`,
  'i',
);

/**
 * Return the zero-based line containing the matching close tag for a raw HTML
 * block, or null when `startIndex` is not a supported/complete block. Nested
 * containers of the same tag are counted.
 */
export function findHtmlBlockEnd(
  lines: readonly string[],
  startIndex: number,
): number | null {
  const first = lines[startIndex];
  if (first == null) return null;
  const start = BLOCK_START_RE.exec(first);
  if (!start) return null;

  const tag = start[1].toLowerCase();
  const tokenRe = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
  let depth = 0;
  for (let i = startIndex; i < lines.length; i += 1) {
    tokenRe.lastIndex = 0;
    for (const match of lines[i].matchAll(tokenRe)) {
      const token = match[0];
      if (/^<\//.test(token)) depth -= 1;
      else if (!/\/\s*>$/.test(token)) depth += 1;
    }
    if (depth === 0) return i;
  }
  return null;
}

/**
 * Replace inline-code spans with spaces (indices preserved) so the inline
 * scanners never match tags/marks inside `` `code` ``.
 */
export function maskInlineCode(line: string): string {
  const chars = line.split('');
  const n = chars.length;
  let i = 0;
  while (i < n) {
    if (chars[i] !== '`') {
      i++;
      continue;
    }
    let len = 1;
    while (i + len < n && chars[i + len] === '`') len++;
    let j = i + len;
    let close = -1;
    while (j < n) {
      if (chars[j] === '`') {
        let len2 = 1;
        while (j + len2 < n && chars[j + len2] === '`') len2++;
        if (len2 === len) {
          close = j + len2;
          break;
        }
        j += len2;
      } else {
        j++;
      }
    }
    if (close >= 0) {
      for (let k = i; k < close; k++) chars[k] = ' ';
      i = close;
    } else {
      i += len;
    }
  }
  return chars.join('');
}

export interface LiveMarkSpan {
  openFrom: number;
  openTo: number;
  contentFrom: number;
  contentTo: number;
  closeFrom: number;
  closeTo: number;
}

// markdown-it-mark's `==highlight==`: content must not start/end with
// whitespace or `=`. The preview has always rendered it via the plugin; live
// edit hides the markers and styles the span the same way (#199).
const MARK_SPAN_RE = /==([^\s=](?:[^=\n]*?[^\s=])?)==(?!=)/g;

function isEscapedAt(line: string, index: number): boolean {
  let bs = 0;
  for (let i = index - 1; i >= 0 && line[i] === '\\'; i--) bs++;
  return bs % 2 === 1;
}

/** Find `==highlight==` spans that begin and end on one line. */
export function findMarkSpans(line: string): LiveMarkSpan[] {
  const spans: LiveMarkSpan[] = [];
  MARK_SPAN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARK_SPAN_RE.exec(line)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (isEscapedAt(line, start) || isEscapedAt(line, end - 2)) continue;
    // Skip `==` inside URLs / query strings (e.g. `https://x.com?a==1&b==2`)
    const before = line.slice(Math.max(0, start - 64), start);
    if (/https?:\/\/\S*$/i.test(before)) continue;
    spans.push({
      openFrom: start,
      openTo: start + 2,
      contentFrom: start + 2,
      contentTo: end - 2,
      closeFrom: end - 2,
      closeTo: end,
    });
  }
  return spans;
}

export type LiveInlineHtmlKind =
  | 'strong'
  | 'em'
  | 'underline'
  | 'strike'
  | 'mark'
  | 'sub'
  | 'sup'
  | 'code'
  | 'kbd';

export interface LiveInlineHtmlSpan {
  kind: LiveInlineHtmlKind;
  openFrom: number;
  openTo: number;
  contentFrom: number;
  contentTo: number;
  closeFrom: number;
  closeTo: number;
}

const INLINE_TAG_KIND: Record<string, LiveInlineHtmlKind> = {
  strong: 'strong',
  b: 'strong',
  em: 'em',
  i: 'em',
  u: 'underline',
  s: 'strike',
  del: 'strike',
  mark: 'mark',
  sub: 'sub',
  sup: 'sup',
  code: 'code',
  kbd: 'kbd',
};

const INLINE_PAIR_RE =
  /<(strong|b|em|i|u|s|del|mark|sub|sup|code|kbd)\b[^>]*>(.*?)<\/\1\s*>/gi;

/** Find paired inline HTML formatting tags that begin and end on one line. */
export function findInlineHtmlSpans(line: string): LiveInlineHtmlSpan[] {
  const spans: LiveInlineHtmlSpan[] = [];
  INLINE_PAIR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_PAIR_RE.exec(line)) !== null) {
    const whole = match[0];
    const openToInMatch = whole.indexOf('>') + 1;
    const closeFromInMatch = whole.toLowerCase().lastIndexOf('</');
    const openFrom = match.index;
    const openTo = openFrom + openToInMatch;
    const closeFrom = openFrom + closeFromInMatch;
    spans.push({
      kind: INLINE_TAG_KIND[match[1].toLowerCase()],
      openFrom,
      openTo,
      contentFrom: openTo,
      contentTo: closeFrom,
      closeFrom,
      closeTo: openFrom + whole.length,
    });
  }
  return spans;
}
