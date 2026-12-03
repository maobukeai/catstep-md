/**
 * Equation numbering and cross-references.
 *
 * LaTeX has had `\label` / `\eqref` forever and KaTeX does not implement them:
 * a labelled equation renders as an error, and a cross-reference renders as
 * the literal text `\eqref{maxwell}`. So anyone writing a document with
 * numbered equations has been numbering them by hand and hoping nobody
 * inserts one in the middle.
 *
 * This is a source-to-source pass, run before markdown-it (`preprocessMarkdown`)
 * so every consumer gets it at once — preview, PDF, Word, image export:
 *
 *   - Each display block containing `\label{x}` gets the next number, written
 *     as `\tag{n}` (which KaTeX *does* support) and an `<a id="eq-x">` anchor.
 *   - `\eqref{x}` in the prose becomes a link `[(n)](#eq-x)`; `\ref{x}` the
 *     same without the parentheses.
 *   - A block that already carries an explicit `\tag{...}` keeps it and does
 *     not consume a number — the author overrode it on purpose.
 *
 * A reference to a label that does not exist is left exactly as written. A
 * silent `(?)` would hide the typo; the raw text is a visible one.
 */

import { markdownCodeLines } from './markdown-structure';

export interface EquationRef {
  label: string;
  /** What a reference renders as — usually a number, or the author's `\tag`. */
  display: string;
}

const LABEL_RE = /\\label\s*\{([^}]+)\}/;
const LABEL_RE_G = /\\label\s*\{([^}]+)\}/g;
const TAG_RE = /\\tag\s*\{([^}]*)\}/;

/** Display-math spans (`$$ … $$`), skipping fenced code. */
interface MathBlock {
  start: number;
  end: number;
}

function findMathBlocks(lines: string[]): MathBlock[] {
  const out: MathBlock[] = [];
  const codeLines = markdownCodeLines(lines.join('\n'));
  let mathStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (codeLines.has(i)) continue;

    if (mathStart < 0) {
      if (!t.startsWith('$$')) continue;
      // `$$x$$` on one line is a complete block.
      if (t.length > 2 && t.endsWith('$$')) {
        out.push({ start: i, end: i });
        continue;
      }
      mathStart = i;
      continue;
    }
    if (t.endsWith('$$')) {
      out.push({ start: mathStart, end: i });
      mathStart = -1;
    }
  }
  return out;
}

/**
 * Number the labelled equations and resolve the references to them.
 *
 * Returns the rewritten source plus the label → display map, which the editor
 * uses for autocomplete.
 */
export function numberEquations(source: string): {
  text: string;
  refs: EquationRef[];
  lineMap?: number[];
} {
  if (!source.includes('\\label') && !source.includes('\\eqref') && !source.includes('\\ref')) {
    return { text: source, refs: [] };
  }
  const lines = source.split('\n');
  const blocks = findMathBlocks(lines);
  const refs: EquationRef[] = [];
  const byLabel = new Map<string, string>();

  let counter = 0;
  // Anchors are inserted before their block, so collect and apply afterwards
  // rather than shifting line indices mid-scan.
  const anchors = new Map<number, string[]>();
  const droppedContinuation = new Set<number>();
  const rewrittenBlocks = new Map<number, number>();

  for (const block of blocks) {
    const body = lines.slice(block.start, block.end + 1).join('\n');
    if (!LABEL_RE.test(body)) continue;
    const existingTag = TAG_RE.exec(body);
    const blockAnchors: string[] = [];

    let rewritten: string;
    if (existingTag) {
      const explicitDisplay = existingTag[1].trim();
      rewritten = body.replace(LABEL_RE_G, (_m, rawName: string) => {
        const name = rawName.trim();
        blockAnchors.push(name);
        if (!byLabel.has(name)) {
          byLabel.set(name, explicitDisplay);
          refs.push({ label: name, display: explicitDisplay });
        }
        return '';
      });
    } else {
      rewritten = body.replace(LABEL_RE_G, (_m, rawName: string) => {
        const name = rawName.trim();
        const display = String(++counter);
        blockAnchors.push(name);
        if (!byLabel.has(name)) {
          byLabel.set(name, display);
          refs.push({ label: name, display });
        }
        return `\\tag{${display}}`;
      });
    }

    // `\label` sat on its own line often enough that removing it can leave a
    // blank line inside the math, which KaTeX renders as extra height.
    rewritten = rewritten
      .split('\n')
      .filter((l, idx, arr) => !(l.trim() === '' && idx > 0 && idx < arr.length - 1))
      .join('\n');

    for (let i = block.start + 1; i <= block.end; i++) {
      lines[i] = '';
      droppedContinuation.add(i);
    }
    lines[block.start] = rewritten;
    rewrittenBlocks.set(block.start, block.end);
    anchors.set(block.start, blockAnchors);
  }

  const withAnchors: string[] = [];
  const lineMap: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (droppedContinuation.has(i)) continue;
    const anchorNames = anchors.get(i);
    if (anchorNames && anchorNames.length > 0) {
      withAnchors.push(anchorNames.map((n) => `<a id="eq-${n}"></a>`).join(''));
      lineMap.push(i);
    }
    const blockEnd = rewrittenBlocks.get(i);
    if (blockEnd !== undefined) {
      const partLines = lines[i].split('\n');
      for (let k = 0; k < partLines.length; k++) {
        withAnchors.push(partLines[k]);
        lineMap.push(Math.min(blockEnd, i + k));
      }
    } else {
      withAnchors.push(lines[i]);
      lineMap.push(i);
    }
  }

  let text = withAnchors.join('\n');
  text = replaceReferences(text, byLabel);
  return { text, refs, lineMap };
}

/** Replace `\eqref{x}` / `\ref{x}` in a single prose line, skipping inline code & inline math. */
function replaceRefsInProseLine(line: string, byLabel: Map<string, string>): string {
  if (!line.includes('\\eqref') && !line.includes('\\ref')) return line;
  const replaceSegment = (seg: string) =>
    seg.replace(/\\(eqref|ref)\s*\{([^}]+)\}/g, (whole, kind: string, name: string) => {
      const trimmed = name.trim();
      const display = byLabel.get(trimmed);
      if (!display) return whole;
      return kind === 'eqref' ? `[(${display})](#eq-${trimmed})` : `[${display}](#eq-${trimmed})`;
    });

  let out = '';
  let segStart = 0;
  let i = 0;
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line[i] === '`') {
      let ticks = 0;
      while (i + ticks < line.length && line[i + ticks] === '`') ticks++;
      const close = findClosingBackticks(line, i + ticks, ticks);
      if (close !== -1) {
        out += replaceSegment(line.slice(segStart, i)) + line.slice(i, close + ticks);
        i = close + ticks;
        segStart = i;
        continue;
      }
      i += ticks;
      continue;
    }
    if (line[i] === '$' && line[i + 1] !== '$' && line[i + 1] && !/\s/.test(line[i + 1])) {
      let j = i + 1;
      let close = -1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === '$' && !/\s/.test(line[j - 1]) && line[j + 1] !== '$') {
          close = j;
          break;
        }
        j++;
      }
      if (close > i + 1) {
        out += replaceSegment(line.slice(segStart, i)) + line.slice(i, close + 1);
        i = close + 1;
        segStart = i;
        continue;
      }
    }
    i++;
  }
  return out + replaceSegment(line.slice(segStart));
}

function findClosingBackticks(text: string, start: number, count: number, stopAtBlankLine = false): number {
  let i = start;
  while (i < text.length) {
    if (stopAtBlankLine && text[i] === '\n' && text[i + 1] === '\n') return -1;
    if (text[i] === '`') {
      let run = 0;
      while (i + run < text.length && text[i + run] === '`') run++;
      if (run === count) return i;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

/** `\eqref{x}` → `[(n)](#eq-x)`, `\ref{x}` → `[n](#eq-x)`, outside code & inline math. */
function replaceReferences(text: string, byLabel: Map<string, string>): string {
  if (byLabel.size === 0) return text;
  const lines = text.split('\n');
  const codeLines = markdownCodeLines(text);
  return lines
    .map((line, index) => (codeLines.has(index) ? line : replaceRefsInProseLine(line, byLabel)))
    .join('\n');
}

/** Labels defined in a document, for `\eqref{` autocomplete. */
export function collectLabels(source: string): EquationRef[] {
  return numberEquations(source).refs;
}

// ---------------------------------------------------------------------------
// Locating the formula under the caret (for the formula editor).
// ---------------------------------------------------------------------------

export interface MathSpan {
  /** Character offsets of the whole span, delimiters included. */
  from: number;
  to: number;
  /** The LaTeX between the delimiters, trimmed. */
  body: string;
  /** `$$…$$` (block) vs `$…$` (inline). */
  display: boolean;
}

/**
 * The math span containing `offset`, or null.
 *
 * Scans delimiters rather than parsing: the editor needs an answer for a
 * half-typed formula too, and a parser would refuse those. `$$` is checked
 * before `$` so a block is never mistaken for two empty inline spans, and a
 * `\$` escape is skipped so prices in prose do not open a formula.
 */
export function findMathSpanAt(text: string, offset: number): MathSpan | null {
  const spans: MathSpan[] = [];
  let i = 0;
  let inFencedCode = false;
  let fenceChar = '';
  let fenceLen = 0;

  while (i < text.length) {
    // Track fenced code blocks (``` or ~~~ at start of line) BEFORE escape skipping,
    // so a trailing `\` inside a code block never eats the closing fence's `\n`.
    const isLineStart = i === 0 || text[i - 1] === '\n';
    if (isLineStart) {
      let k = i;
      while (k < text.length && text[k] === ' ' && k - i < 3) k++;
      const char = text[k];
      if (char === '`' || char === '~') {
        let count = 0;
        while (k + count < text.length && text[k + count] === char) count++;
        if (count >= 3) {
          if (!inFencedCode) {
            inFencedCode = true;
            fenceChar = char;
            fenceLen = count;
            i = k + count;
            continue;
          } else if (char === fenceChar && count >= fenceLen) {
            inFencedCode = false;
            fenceChar = '';
            fenceLen = 0;
            i = k + count;
            continue;
          }
        }
      }
    }

    if (inFencedCode) {
      i++;
      continue;
    }

    if (text[i] === '\\') {
      i += text[i + 1] === '\n' ? 1 : 2;
      continue;
    }

    // Track inline code (`...`) outside fenced blocks using exact backtick-run length
    if (text[i] === '`') {
      let count = 0;
      while (i + count < text.length && text[i + count] === '`') count++;
      const closeTicks = findClosingBackticks(text, i + count, count, true);
      if (closeTicks !== -1) {
        i = closeTicks + count;
        continue;
      }
      i += count;
      continue;
    }

    if (text[i] !== '$') {
      i++;
      continue;
    }

    const isBlock = text[i + 1] === '$';
    if (isBlock) {
      const start = i;
      let j = i + 2;
      let close = -1;
      while (j < text.length) {
        if (text[j] === '\\') {
          j += text[j + 1] === '\n' ? 1 : 2;
          continue;
        }
        if (text.startsWith('$$', j)) {
          close = j;
          break;
        }
        j++;
      }
      if (close < 0) {
        // Unclosed `$$` must not blind all formulas below it.
        i += 2;
        continue;
      }
      const end = close + 2;
      spans.push({
        from: start,
        to: end,
        body: text.slice(start + 2, close).trim(),
        display: true,
      });
      i = end;
    } else {
      // Inline math: $ ... $
      // Pandoc/Typora/GFM rules: opening $ must NOT be followed by whitespace or newline
      const nextChar = text[i + 1];
      if (!nextChar || /\s/.test(nextChar) || nextChar === '$') {
        i++;
        continue;
      }

      const start = i;
      let j = i + 1;
      let close = -1;
      // Inline math cannot cross a newline
      while (j < text.length && text[j] !== '\n') {
        if (text[j] === '\\') {
          if (text[j + 1] === '\n') break;
          j += 2;
          continue;
        }
        if (text[j] === '$') {
          const prevChar = text[j - 1];
          if (!/\s/.test(prevChar) && text[j + 1] !== '$') {
            close = j;
            break;
          }
        }
        j++;
      }

      if (close > start + 1) {
        const end = close + 1;
        spans.push({
          from: start,
          to: end,
          body: text.slice(start + 1, close).trim(),
          display: false,
        });
        i = end;
      } else {
        i++;
      }
    }
  }

  return spans.find((s) => offset >= s.from && offset <= s.to) ?? null;
}
