/**
 * Chinese power-user text utilities.
 *
 * Pure functions: no stores, no DOM, no I/O. Safe to import from anywhere.
 *
 * - Simplified <-> Traditional conversion via opencc-js (synchronous
 *   Converter factory, lazily constructed and cached on first use).
 * - Hanzi -> Pinyin via pinyin-pro.
 * - CJK-aware word counting that handles mixed Chinese/Japanese/Korean +
 *   ASCII content sensibly.
 */

type OpenCCConverter = (s: string) => string;

let s2tConverter: OpenCCConverter | null = null;
let t2sConverter: OpenCCConverter | null = null;
let openCCModule: any = null;

async function getOpenCC(): Promise<any> {
  if (!openCCModule) {
    const mod = await import('opencc-js');
    openCCModule = mod.default || mod;
  }
  return openCCModule;
}

/** Convert Simplified Chinese text to Traditional. Non-Chinese passes through. */
export async function simplifiedToTraditional(text: string): Promise<string> {
  if (!text) return '';
  if (!s2tConverter) {
    const OpenCC = await getOpenCC();
    // cn -> tw gives a fuller Traditional conversion (incl. phrase-level
    // substitutions) than hk or plain `t`.
    s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' }) as OpenCCConverter;
  }
  return s2tConverter(text);
}

/** Convert Traditional Chinese text to Simplified. Non-Chinese passes through. */
export async function traditionalToSimplified(text: string): Promise<string> {
  if (!text) return '';
  if (!t2sConverter) {
    const OpenCC = await getOpenCC();
    t2sConverter = OpenCC.Converter({ from: 'tw', to: 'cn' }) as OpenCCConverter;
  }
  return t2sConverter(text);
}

let pinyinProModule: typeof import('pinyin-pro') | null = null;

async function getPinyinFn() {
  if (!pinyinProModule) {
    pinyinProModule = await import('pinyin-pro');
  }
  return pinyinProModule.pinyin;
}

/**
 * Convert Hanzi in `text` to pinyin. Non-Chinese characters pass through.
 *
 * Defaults: no tone marks, lowercase, space-separated.
 */
export async function pinyin(
  text: string,
  opts: { tone?: boolean; separator?: string } = {}
): Promise<string> {
  if (!text) return '';
  const { tone = false, separator = ' ' } = opts;
  const pinyinFn = await getPinyinFn();
  const result = pinyinFn(text, {
    toneType: tone ? 'symbol' : 'none',
    type: 'string',
    separator,
  });
  return typeof result === 'string' ? result.toLowerCase() : String(result).toLowerCase();
}

/**
 * Count CJK + ASCII words in `text`.
 *
 * `cjk` counts individual ideographs / kana / hangul syllables (each
 * "character" is one word in CJK writing systems). `asciiWords` runs a
 * whitespace split on whatever is left after stripping CJK. `total` is a
 * sane mixed-content word count that usually matches what people expect
 * to see in a status-bar "word count" indicator.
 */
export function cjkWordCount(text: string): {
  cjk: number;
  asciiWords: number;
  total: number;
  chars: number;
  withSpaces: number;
} {
  if (!text) {
    return { cjk: 0, asciiWords: 0, total: 0, chars: 0, withSpaces: 0 };
  }

  // CJK Unified Ideographs (incl. Ext A) + Japanese kana + Korean Hangul syllables.
  const cjkRe = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g;
  const cjkMatches = text.match(cjkRe);
  const cjk = cjkMatches ? cjkMatches.length : 0;

  // Strip the CJK characters, then whitespace-split the remainder for ASCII
  // "word" counting. Tokens that are nothing but punctuation/symbols are
  // filtered out — a real word needs at least one letter or digit.
  const nonCjk = text.replace(cjkRe, ' ');
  const asciiWords = nonCjk
    .split(/\s+/)
    .filter((w) => w.length > 0 && /[\p{L}\p{N}]/u.test(w)).length;

  const withSpaces = text.length;
  const chars = text.replace(/\s+/g, '').length;

  return {
    cjk,
    asciiWords,
    total: cjk + asciiWords,
    chars,
    withSpaces,
  };
}

// ---------------------------------------------------------------------------
// Pangu-style CJK <-> Latin/Digit spacing (Markdown-structure safe)
// ---------------------------------------------------------------------------

// CJK Unified Ideographs (incl. Ext A + Compatibility) + Hiragana + Katakana + Hangul
// Excludes CJK punctuation (\u3000-\u303f) and fullwidth forms (\uff00-\uffef).
const CJK_BEFORE_ALNUM_RE =
  /([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3041-\u3096\u30a1-\u30fa\uac00-\ud7af])([A-Za-z0-9])/g;
const ALNUM_BEFORE_CJK_RE =
  /([A-Za-z0-9])([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3041-\u3096\u30a1-\u30fa\uac00-\ud7af])/g;

const HTML_OR_AUTOLINK_RE =
  /^(?:<!--[\s\S]*?-->|<https?:\/\/[^>\s]+>|<mailto:[^>\s]+>|<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^>\n]*)?\/?>)/;
const BARE_URL_RE =
  /^(?:https?:\/\/|ftp:\/\/|mailto:)[^\s<>"'[\]{}\u3000-\u303f\uff00-\uffef]+/;

function spacePlainSegment(seg: string): string {
  if (!seg) return seg;
  return seg
    .replace(CJK_BEFORE_ALNUM_RE, '$1 $2')
    .replace(ALNUM_BEFORE_CJK_RE, '$1 $2');
}

function findClosingInlineCode(line: string, openEnd: number, tickCount: number): number {
  const len = line.length;
  let j = openEnd;
  while (j < len) {
    if (line[j] === '`') {
      let run = 0;
      while (j + run < len && line[j + run] === '`') run++;
      if (run === tickCount) return j + run;
      j += run;
      continue;
    }
    j++;
  }
  return -1;
}

function findClosingDoubleDollar(line: string, start: number): number {
  const len = line.length;
  for (let j = start; j < len - 1; j++) {
    if (line[j] === '\\') {
      j++;
      continue;
    }
    if (line[j] === '$' && line[j + 1] === '$') {
      return j + 2;
    }
  }
  return -1;
}

function findClosingInlineMath(line: string, start: number): number {
  const len = line.length;
  if (start >= len || /\s/.test(line[start])) return -1;
  for (let j = start; j < len; j++) {
    if (line[j] === '\\') {
      j++;
      continue;
    }
    if (line[j] === '$') {
      if (j > start && !/\s/.test(line[j - 1])) {
        return j + 1;
      }
      return -1;
    }
  }
  return -1;
}

/**
 * Parse a Markdown link or image `[label](dest)` or `![alt](dest)` starting at `start`.
 * Returns the parsed segments and end index, or null if not a valid inline link/image.
 */
function parseMarkdownLink(
  line: string,
  start: number,
): { prefix: string; label: string; suffix: string; end: number } | null {
  const len = line.length;
  const isImage = line[start] === '!' && line[start + 1] === '[';
  const bracketOpen = isImage ? start + 1 : start;
  if (line[bracketOpen] !== '[') return null;

  // Find matching `]` respecting escapes, inline code, and nested brackets.
  let depth = 0;
  let bracketClose = -1;
  let j = bracketOpen;
  while (j < len) {
    if (line[j] === '\\' && j + 1 < len) {
      j += 2;
      continue;
    }
    if (line[j] === '`') {
      let ticks = 0;
      while (j + ticks < len && line[j + ticks] === '`') ticks++;
      const closeTick = findClosingInlineCode(line, j + ticks, ticks);
      if (closeTick !== -1) {
        j = closeTick;
        continue;
      }
      j += ticks;
      continue;
    }
    if (line[j] === '[') {
      depth++;
    } else if (line[j] === ']') {
      depth--;
      if (depth === 0) {
        bracketClose = j;
        break;
      }
    }
    j++;
  }

  if (bracketClose === -1 || line[bracketClose + 1] !== '(') return null;

  // Find matching `)` respecting escapes and balanced parentheses in URLs.
  let pDepth = 0;
  let parenClose = -1;
  let k = bracketClose + 1;
  while (k < len) {
    if (line[k] === '\\' && k + 1 < len) {
      k += 2;
      continue;
    }
    if (line[k] === '(') {
      pDepth++;
    } else if (line[k] === ')') {
      pDepth--;
      if (pDepth === 0) {
        parenClose = k;
        break;
      }
    }
    k++;
  }

  if (parenClose === -1) return null;

  return {
    prefix: isImage ? '![' : '[',
    label: line.slice(bracketOpen + 1, bracketClose),
    suffix: line.slice(bracketClose, parenClose + 1), // `](url)`
    end: parenClose + 1,
  };
}

function formatMarkdownInline(line: string): string {
  if (!line) return line;
  const len = line.length;
  let out = '';
  let plain = '';
  let i = 0;

  const flushPlain = () => {
    if (plain) {
      out += spacePlainSegment(plain);
      plain = '';
    }
  };

  while (i < len) {
    const ch = line[i];

    // 1. Backslash escape
    if (ch === '\\' && i + 1 < len && '\\`*_{}[]()#+-.!$|~'.includes(line[i + 1])) {
      flushPlain();
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }

    // 2. Inline code span (`...` / ``...``)
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < len && line[i + ticks] === '`') ticks++;
      const closeEnd = findClosingInlineCode(line, i + ticks, ticks);
      if (closeEnd !== -1) {
        flushPlain();
        out += line.slice(i, closeEnd);
        i = closeEnd;
        continue;
      }
      plain += line.slice(i, i + ticks);
      i += ticks;
      continue;
    }

    // 3. Inline / single-line display LaTeX math ($$...$$ or $...$)
    if (ch === '$') {
      if (line[i + 1] === '$') {
        const closeEnd = findClosingDoubleDollar(line, i + 2);
        if (closeEnd !== -1) {
          flushPlain();
          out += line.slice(i, closeEnd);
          i = closeEnd;
          continue;
        }
      } else {
        const closeEnd = findClosingInlineMath(line, i + 1);
        if (closeEnd !== -1) {
          flushPlain();
          out += line.slice(i, closeEnd);
          i = closeEnd;
          continue;
        }
      }
      plain += ch;
      i++;
      continue;
    }

    // 4. Wikilinks / embeds ([[...]] and ![[...]])
    if (
      (ch === '[' && line[i + 1] === '[') ||
      (ch === '!' && line[i + 1] === '[' && line[i + 2] === '[')
    ) {
      const openLen = ch === '!' ? 3 : 2;
      const closeIdx = line.indexOf(']]', i + openLen);
      if (closeIdx !== -1) {
        flushPlain();
        out += line.slice(i, closeIdx + 2);
        i = closeIdx + 2;
        continue;
      }
    }

    // 5. Markdown links / images: format label text only, never touch URL target
    if (ch === '[' || (ch === '!' && line[i + 1] === '[')) {
      const link = parseMarkdownLink(line, i);
      if (link) {
        flushPlain();
        out += link.prefix + formatMarkdownInline(link.label) + link.suffix;
        i = link.end;
        continue;
      }
    }

    // 6. HTML tags / autolinks (<https://...>, <u>, <!-- -->)
    if (ch === '<') {
      const m = HTML_OR_AUTOLINK_RE.exec(line.slice(i));
      if (m) {
        flushPlain();
        out += m[0];
        i += m[0].length;
        continue;
      }
    }

    // 7. Bare URLs (http://, https://, ftp://, mailto:)
    if (ch === 'h' || ch === 'f' || ch === 'm') {
      const m = BARE_URL_RE.exec(line.slice(i));
      if (m) {
        let url = m[0];
        // Trim unmatched trailing `)` so `(https://example.com)` preserves outer paren
        let openP = 0;
        let closeP = 0;
        for (const c of url) {
          if (c === '(') openP++;
          else if (c === ')') closeP++;
        }
        while (closeP > openP && url.endsWith(')')) {
          url = url.slice(0, -1);
          closeP--;
        }
        flushPlain();
        out += url;
        i += url.length;
        continue;
      }
    }

    plain += ch;
    i++;
  }

  flushPlain();
  return out;
}

/**
 * Insert a single space between CJK characters and ASCII letters/digits
 * (Pangu-style spacing), while strictly preserving Markdown syntax:
 * YAML frontmatter, fenced code blocks, inline code, link/image URL targets,
 * bare URLs, wikilinks (`[[...]]`), reference definitions, HTML tags, and
 * LaTeX math (`$...$` / `$$...$$`).
 *
 * Pure and idempotent.
 */
export function formatCjkSpacing(text: string): string {
  if (!text) return text;

  // Split into lines while preserving exact line endings (\r\n vs \n).
  const rawLines = text.match(/[^\r\n]*(?:\r?\n|$)/g);
  if (!rawLines) return text;
  // Regex with `$` produces a trailing empty string; drop it.
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const out: string[] = [];
  let idx = 0;

  // 1. Protect YAML frontmatter at top of document.
  if (rawLines.length > 0) {
    const firstBody = rawLines[0].replace(/\r?\n$/, '');
    if (/^---[ \t]*$/.test(firstBody)) {
      let closingIdx = -1;
      for (let j = 1; j < rawLines.length; j++) {
        const body = rawLines[j].replace(/\r?\n$/, '');
        if (/^(?:---|\.\.\.)[ \t]*$/.test(body)) {
          closingIdx = j;
          break;
        }
      }
      if (closingIdx !== -1) {
        for (let j = 0; j <= closingIdx; j++) {
          out.push(rawLines[j]);
        }
        idx = closingIdx + 1;
      }
    }
  }

  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let inMathBlock = false;

  for (; idx < rawLines.length; idx++) {
    const raw = rawLines[idx];
    const eolMatch = raw.match(/(\r?\n)$/);
    const eol = eolMatch ? eolMatch[1] : '';
    const line = eol ? raw.slice(0, -eol.length) : raw;

    // 2. Inside fenced code block
    if (fenceChar) {
      out.push(raw);
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    // 3. Inside multiline $$ math block
    if (inMathBlock) {
      out.push(raw);
      if (/^[ \t]*\$\$[ \t]*$/.test(line) || /(?:^|[^\\])\$\$[ \t]*$/.test(line)) {
        inMathBlock = false;
      }
      continue;
    }

    // Detect opening fenced code block (``` or ~~~)
    const backtickFence = line.match(/^[ \t]{0,3}(`{3,})[^`]*$/);
    if (backtickFence) {
      fenceChar = '`';
      fenceLen = backtickFence[1].length;
      out.push(raw);
      continue;
    }
    const tildeFence = line.match(/^[ \t]{0,3}(~{3,})/);
    if (tildeFence) {
      fenceChar = '~';
      fenceLen = tildeFence[1].length;
      out.push(raw);
      continue;
    }

    // Detect opening multiline $$ display math block
    if (/^[ \t]*\$\$/.test(line)) {
      const afterOpen = line.replace(/^[ \t]*\$\$/, '');
      if (findClosingDoubleDollar(afterOpen, 0) === -1) {
        inMathBlock = true;
        out.push(raw);
        continue;
      }
    }

    // 4. Protect Markdown reference-style link definitions: `[id]: https://...`
    if (/^[ \t]{0,3}\[[^\]]+\]:[ \t]*\S/.test(line)) {
      out.push(raw);
      continue;
    }

    out.push(formatMarkdownInline(line) + eol);
  }

  return out.join('');
}

// ---------------------------------------------------------------------------
// Single-pass O(N) CJK typography proofread (isomorphic with Rust backend)
// ---------------------------------------------------------------------------

export interface CjkProofreadIssue {
  /** 1-indexed line number for UI display. */
  line: number;
  /** 0-indexed UTF-8 byte offset of the issue start. */
  col_start: number;
  /** 0-indexed UTF-8 byte offset one past the issue end (exclusive). */
  col_end: number;
  severity: 'high' | 'medium' | 'low';
  category:
    | 'punct_halfwidth'
    | 'de_misuse'
    | 'latin_quotes'
    | 'cjk_latin_space'
    | 'repeat'
    | 'digit_unit_space';
  original: string;
  suggestion: string;
  explanation: string;
}

const PROOFREAD_ADVERB_STEMS = new Set<string>([
  '非常', '突然', '仔细', '认真', '慢慢', '渐渐', '悄悄', '默默',
  '轻轻', '重重', '深深', '静静', '缓缓', '匆匆', '急急', '渐次',
  '迅速', '迅猛', '猛烈', '剧烈', '热烈', '强烈', '顺利', '完美',
  '高兴', '愉快', '愤怒', '兴奋', '激动', '勇敢', '亲切',
]);

const PROOFREAD_REPEAT_CHARS = new Set<number>([
  '的'.charCodeAt(0),
  '了'.charCodeAt(0),
  '是'.charCodeAt(0),
  '在'.charCodeAt(0),
  '和'.charCodeAt(0),
  '与'.charCodeAt(0),
  '及'.charCodeAt(0),
]);

const PROOFREAD_UNITS = [
  'GB', 'MB', 'KB', 'TB', 'PB', 'kg', 'mg', 'cm', 'mm', 'km',
  'min', 'sec', 'ms', 'us', 'ns', 'Hz', 'kHz', 'MHz', 'GHz',
  'h', 's', 'm',
];

function isHanCodePoint(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b820 && cp <= 0x2ceaf)
  );
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiAlnum(code: number): boolean {
  return isAsciiDigit(code) || isAsciiLetter(code);
}

function isAsciiPunct(code: number): boolean {
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  );
}

function halfwidthToFullwidth(code: number): string | null {
  switch (code) {
    case 44: return '，'; // ,
    case 46: return '。'; // .
    case 63: return '？'; // ?
    case 33: return '！'; // !
    case 58: return '：'; // :
    case 59: return '；'; // ;
    default: return null;
  }
}

function utf8Len(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

function pushSkipRange(ranges: number[], start: number, end: number): void {
  if (start >= end) return;
  const n = ranges.length;
  if (n >= 2 && start <= ranges[n - 1]) {
    if (end > ranges[n - 1]) ranges[n - 1] = end;
    return;
  }
  ranges.push(start, end);
}

function isSpacesOrTabs(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    const c = text.charCodeAt(i);
    if (c !== 32 && c !== 9) return false;
  }
  return true;
}

function findLineEnd(text: string, start: number): number {
  const nl = text.indexOf('\n', start);
  return nl === -1 ? text.length : nl;
}

function buildProofreadSkipRanges(text: string): number[] {
  const len = text.length;
  const ranges: number[] = [];
  let pos = 0;

  // 1. Leading YAML frontmatter (`---` ... `---` or `...`)
  if (len >= 3) {
    const firstNl = findLineEnd(text, 0);
    const firstEnd = firstNl > 0 && text.charCodeAt(firstNl - 1) === 13 ? firstNl - 1 : firstNl;
    if (
      firstEnd >= 3 &&
      text.charCodeAt(0) === 45 &&
      text.charCodeAt(1) === 45 &&
      text.charCodeAt(2) === 45 &&
      isSpacesOrTabs(text, 3, firstEnd)
    ) {
      let scan = firstNl < len ? firstNl + 1 : len;
      while (scan < len) {
        const nl = findLineEnd(text, scan);
        const le = nl > scan && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
        const np = nl < len ? nl + 1 : len;
        if (
          le - scan >= 3 &&
          ((text.charCodeAt(scan) === 45 &&
            text.charCodeAt(scan + 1) === 45 &&
            text.charCodeAt(scan + 2) === 45) ||
            (text.charCodeAt(scan) === 46 &&
              text.charCodeAt(scan + 1) === 46 &&
              text.charCodeAt(scan + 2) === 46)) &&
          isSpacesOrTabs(text, scan + 3, le)
        ) {
          pushSkipRange(ranges, 0, np);
          pos = np;
          break;
        }
        scan = np;
      }
    }
  }

  let fenceChar = 0;
  let fenceLen = 0;
  let fenceStart = 0;
  let inMathBlock = false;
  let mathBlockStart = 0;

  while (pos < len) {
    const nl = findLineEnd(text, pos);
    const lineEnd = nl > pos && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    const nextPos = nl < len ? nl + 1 : len;

    // 2. Inside fenced code block
    if (fenceChar !== 0) {
      let k = pos;
      let indent = 0;
      while (k < lineEnd && indent < 3 && (text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9)) {
        k++;
        indent++;
      }
      const runStart = k;
      while (k < lineEnd && text.charCodeAt(k) === fenceChar) k++;
      if (k - runStart >= fenceLen && isSpacesOrTabs(text, k, lineEnd)) {
        pushSkipRange(ranges, fenceStart, nextPos);
        fenceChar = 0;
        fenceLen = 0;
      }
      pos = nextPos;
      continue;
    }

    // 3. Inside multiline $$ math block
    if (inMathBlock) {
      let end = lineEnd;
      while (end > pos && (text.charCodeAt(end - 1) === 32 || text.charCodeAt(end - 1) === 9)) {
        end--;
      }
      if (end - pos >= 2 && text.charCodeAt(end - 1) === 36 && text.charCodeAt(end - 2) === 36) {
        let bs = 0;
        let b = end - 2;
        while (b > pos && text.charCodeAt(b - 1) === 92) {
          bs++;
          b--;
        }
        if ((bs & 1) === 0) {
          pushSkipRange(ranges, mathBlockStart, nextPos);
          inMathBlock = false;
        }
      }
      pos = nextPos;
      continue;
    }

    // Detect opening fenced code block (``` or ~~~)
    let k = pos;
    let indent = 0;
    while (k < lineEnd && indent < 3 && (text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9)) {
      k++;
      indent++;
    }
    if (k < lineEnd) {
      const ch = text.charCodeAt(k);
      if (ch === 96 || ch === 126) {
        const runStart = k;
        while (k < lineEnd && text.charCodeAt(k) === ch) k++;
        const runLen = k - runStart;
        if (runLen >= 3) {
          let valid = true;
          if (ch === 96) {
            for (let m = k; m < lineEnd; m++) {
              if (text.charCodeAt(m) === 96) {
                valid = false;
                break;
              }
            }
          }
          if (valid) {
            fenceChar = ch;
            fenceLen = runLen;
            fenceStart = pos;
            pos = nextPos;
            continue;
          }
        }
      }
    }

    // Detect opening multiline $$ math block
    let m = pos;
    while (m < lineEnd && (text.charCodeAt(m) === 32 || text.charCodeAt(m) === 9)) m++;
    if (m + 1 < lineEnd && text.charCodeAt(m) === 36 && text.charCodeAt(m + 1) === 36) {
      let hasClose = false;
      for (let j = m + 2; j + 1 < lineEnd; j++) {
        if (text.charCodeAt(j) === 92) {
          j++;
          continue;
        }
        if (text.charCodeAt(j) === 36 && text.charCodeAt(j + 1) === 36) {
          hasClose = true;
          break;
        }
      }
      if (!hasClose) {
        inMathBlock = true;
        mathBlockStart = pos;
        pos = nextPos;
        continue;
      }
    }

    // 4. Reference-style link definition: `[id]: url`
    if (k < lineEnd && text.charCodeAt(k) === 91) {
      let r = k + 1;
      while (r < lineEnd && text.charCodeAt(r) !== 93) r++;
      if (r > k + 1 && r + 1 < lineEnd && text.charCodeAt(r + 1) === 58) {
        let s = r + 2;
        while (s < lineEnd && (text.charCodeAt(s) === 32 || text.charCodeAt(s) === 9)) s++;
        if (s < lineEnd) {
          pushSkipRange(ranges, pos, nextPos);
          pos = nextPos;
          continue;
        }
      }
    }

    // 5. Inline syntax exemptions (strict O(lineLen) with failure memoization)
    let i = pos;
    let failedTickMask = 0;
    let failedDoubleDollar = false;
    let failedSingleDollar = false;
    let failedLinkParen = false;

    while (i < lineEnd) {
      const c = text.charCodeAt(i);
      if (c === 92) {
        // Backslash escape
        if (i + 1 < lineEnd && isAsciiPunct(text.charCodeAt(i + 1))) {
          pushSkipRange(ranges, i, i + 2);
          i += 2;
          continue;
        }
        i++;
      } else if (c === 96) {
        // Inline code span
        const tickStart = i;
        while (i < lineEnd && text.charCodeAt(i) === 96) i++;
        const tickCount = i - tickStart;
        const mask = tickCount < 31 ? 1 << tickCount : 0;
        if (mask === 0 || (failedTickMask & mask) === 0) {
          let j = i;
          let found = -1;
          while (j < lineEnd) {
            if (text.charCodeAt(j) === 96) {
              const rs = j;
              while (j < lineEnd && text.charCodeAt(j) === 96) j++;
              if (j - rs === tickCount) {
                found = j;
                break;
              }
            } else {
              j++;
            }
          }
          if (found !== -1) {
            pushSkipRange(ranges, tickStart, found);
            i = found;
            continue;
          } else if (mask !== 0) {
            failedTickMask |= mask;
          }
        }
      } else if (c === 36) {
        // Inline $$...$$ or $...$
        if (i + 1 < lineEnd && text.charCodeAt(i + 1) === 36) {
          if (!failedDoubleDollar) {
            let found = -1;
            for (let j = i + 2; j + 1 < lineEnd; j++) {
              if (text.charCodeAt(j) === 92) {
                j++;
                continue;
              }
              if (text.charCodeAt(j) === 36 && text.charCodeAt(j + 1) === 36) {
                found = j + 2;
                break;
              }
            }
            if (found !== -1) {
              pushSkipRange(ranges, i, found);
              i = found;
              continue;
            }
            failedDoubleDollar = true;
          }
          i += 2;
          continue;
        }
        if (!failedSingleDollar && i + 1 < lineEnd) {
          const nextC = text.charCodeAt(i + 1);
          if (nextC !== 32 && nextC !== 9) {
            let found = -1;
            for (let j = i + 1; j < lineEnd; j++) {
              const jc = text.charCodeAt(j);
              if (jc === 92) {
                j++;
                continue;
              }
              if (jc === 36) {
                const prevC = text.charCodeAt(j - 1);
                if (j > i + 1 && prevC !== 32 && prevC !== 9) {
                  found = j + 1;
                }
                break;
              }
            }
            if (found !== -1) {
              pushSkipRange(ranges, i, found);
              i = found;
              continue;
            }
            failedSingleDollar = true;
          }
        }
        i++;
      } else if (c === 93 && i + 1 < lineEnd && text.charCodeAt(i + 1) === 40) {
        // Markdown link/image URL target `](...)`
        if (!failedLinkParen) {
          let depth = 0;
          let found = -1;
          for (let j = i + 1; j < lineEnd; j++) {
            const jc = text.charCodeAt(j);
            if (jc === 92 && j + 1 < lineEnd) {
              j++;
              continue;
            }
            if (jc === 40) depth++;
            else if (jc === 41) {
              depth--;
              if (depth === 0) {
                found = j + 1;
                break;
              }
            }
          }
          if (found !== -1) {
            pushSkipRange(ranges, i, found);
            i = found;
            continue;
          }
          failedLinkParen = true;
        }
        i += 2;
      } else if (c === 60) {
        // Autolink `<https://...>`, `<http://...>`, `<mailto:...>`, `<ftp://...>`
        if (
          text.startsWith('<https://', i) ||
          text.startsWith('<http://', i) ||
          text.startsWith('<mailto:', i) ||
          text.startsWith('<ftp://', i)
        ) {
          let j = i + 1;
          while (j < lineEnd) {
            const jc = text.charCodeAt(j);
            if (jc === 62 || jc === 32 || jc === 9) break;
            j++;
          }
          if (j < lineEnd && text.charCodeAt(j) === 62) {
            pushSkipRange(ranges, i, j + 1);
            i = j + 1;
            continue;
          }
        }
        i++;
      } else if (c === 104 || c === 102 || c === 109) {
        // Bare URL (`https://`, `http://`, `ftp://`, `mailto:`)
        if (
          text.startsWith('https://', i) ||
          text.startsWith('http://', i) ||
          text.startsWith('ftp://', i) ||
          text.startsWith('mailto:', i)
        ) {
          let j = i;
          let openP = 0;
          let closeP = 0;
          while (j < lineEnd) {
            const jc = text.charCodeAt(j);
            if (
              jc <= 32 ||
              jc === 60 || jc === 62 || jc === 34 || jc === 39 ||
              jc === 91 || jc === 93 || jc === 123 || jc === 125 ||
              (jc >= 0x3000 && jc <= 0x303f) ||
              (jc >= 0xff00 && jc <= 0xffef)
            ) {
              break;
            }
            if (jc === 40) openP++;
            else if (jc === 41) closeP++;
            j++;
          }
          while (closeP > openP && j > i && text.charCodeAt(j - 1) === 41) {
            j--;
            closeP--;
          }
          if (j > i) {
            pushSkipRange(ranges, i, j);
            i = j;
            continue;
          }
        }
        i++;
      } else {
        i++;
      }
    }

    pos = nextPos;
  }

  if (fenceChar !== 0) pushSkipRange(ranges, fenceStart, len);
  if (inMathBlock) pushSkipRange(ranges, mathBlockStart, len);
  return ranges;
}

/**
 * Single-pass O(N) CJK typography proofreader (browser/Web fallback isomorphic
 * with `app/src-tauri/src/cjk_proofread.rs`).
 *
 * Skips YAML frontmatter, fenced/inline code, Markdown URLs/autolinks, and
 * LaTeX math, while reporting exact 0-indexed UTF-8 byte offsets and 1-indexed
 * line numbers.
 */
export function proofreadCjkText(text: string): CjkProofreadIssue[] {
  if (!text) return [];

  const issues: CjkProofreadIssue[] = [];
  const skip = buildProofreadSkipRanges(text);
  const len = text.length;

  let line = 1;
  let byteOff = 0;
  let cursor = 0;

  const advanceRaw = (to: number) => {
    while (cursor < to) {
      const c = text.charCodeAt(cursor);
      if (c === 10) line++;
      if (c < 0x80) {
        byteOff += 1;
        cursor += 1;
      } else if (c < 0x800) {
        byteOff += 2;
        cursor += 1;
      } else if (c >= 0xd800 && c <= 0xdbff && cursor + 1 < to) {
        const low = text.charCodeAt(cursor + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          byteOff += 4;
          cursor += 2;
          continue;
        }
        byteOff += 3;
        cursor += 1;
      } else {
        byteOff += 3;
        cursor += 1;
      }
    }
  };

  const scanSegment = (segStart: number, segEnd: number) => {
    if (segStart >= segEnd) return;
    advanceRaw(segStart);

    let prevCp = -1;
    let prevByteOff = 0;
    let prevCharStr = '';

    // Repeat run tracking
    let repeatCode = -1;
    let repeatStartChar = 0;
    let repeatStartByte = 0;
    let repeatStartLine = 1;
    let repeatEndByte = 0;
    let repeatEndChar = 0;
    let repeatCount = 0;

    // Quote & digit-unit cursors
    let nextDQuotePos = segStart;
    let nextSQuotePos = segStart;
    let failedDQuoteLine = false;
    let failedSQuoteLine = false;
    let nextDigitPos = segStart;

    const flushRepeat = () => {
      if (repeatCount >= 2) {
        const ch = String.fromCharCode(repeatCode);
        issues.push({
          line: repeatStartLine,
          col_start: repeatStartByte,
          col_end: repeatEndByte,
          severity: 'low',
          category: 'repeat',
          original: text.slice(repeatStartChar, repeatEndChar),
          suggestion: ch,
          explanation: `疑似重复的 “${ch}”，请确认是否为笔误`,
        });
      }
      repeatCode = -1;
      repeatCount = 0;
    };

    const tryQuote = (quoteCode: number, openQ: string, closeQ: string, i: number, bOff: number, curLine: number) => {
      let j = i + 1;
      let qBytes = 1;
      let sawHan = false;
      while (j < segEnd) {
        const jc = text.charCodeAt(j);
        if (jc === 10) break;
        if (jc === quoteCode) {
          qBytes += 1;
          if (j > i + 1 && sawHan) {
            const inner = text.slice(i + 1, j);
            issues.push({
              line: curLine,
              col_start: bOff,
              col_end: bOff + qBytes,
              severity: 'high',
              category: 'latin_quotes',
              original: text.slice(i, j + 1),
              suggestion: `${openQ}${inner}${closeQ}`,
              explanation: `中文文本应使用全角引号 ${openQ}…${closeQ}`,
            });
          }
          return j + 1;
        }
        if (jc < 0x80) {
          qBytes += 1;
          j += 1;
        } else if (jc < 0x800) {
          qBytes += 2;
          j += 1;
        } else if (jc >= 0xd800 && jc <= 0xdbff && j + 1 < segEnd) {
          const low = text.charCodeAt(j + 1);
          if (low >= 0xdc00 && low <= 0xdfff) {
            const cp = ((jc - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
            if (!sawHan && isHanCodePoint(cp)) sawHan = true;
            qBytes += 4;
            j += 2;
            continue;
          }
          qBytes += 3;
          j += 1;
        } else {
          if (!sawHan && isHanCodePoint(jc)) sawHan = true;
          qBytes += 3;
          j += 1;
        }
      }
      return -1;
    };

    let i = segStart;
    while (i < segEnd) {
      const c = text.charCodeAt(i);
      let cp = c;
      let charUnits = 1;
      let bLen = 1;

      if (c < 0x80) {
        bLen = 1;
      } else if (c < 0x800) {
        bLen = 2;
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < segEnd) {
        const low = text.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          cp = ((c - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
          charUnits = 2;
          bLen = 4;
        } else {
          bLen = 3;
        }
      } else {
        bLen = 3;
      }

      const curByteOff = byteOff;
      const curLine = line;
      const curCharStr = charUnits === 1 ? text[i] : text.slice(i, i + 2);

      // 1. Half-width punctuation immediately after Han
      if (c < 128 && prevCp !== -1 && isHanCodePoint(prevCp)) {
        const full = halfwidthToFullwidth(c);
        if (full !== null) {
          issues.push({
            line: curLine,
            col_start: curByteOff,
            col_end: curByteOff + bLen,
            severity: 'high',
            category: 'punct_halfwidth',
            original: curCharStr,
            suggestion: full,
            explanation: `汉字之后应使用全角标点 ${full} 而非半角 ${curCharStr}`,
          });
        }
      }

      // 2. Latin quotes wrapping Han
      if (c === 34 && i >= nextDQuotePos && !failedDQuoteLine) {
        const nextPos = tryQuote(34, '“', '”', i, curByteOff, curLine);
        if (nextPos === -1) failedDQuoteLine = true;
        else nextDQuotePos = nextPos;
      } else if (c === 39 && i >= nextSQuotePos && !failedSQuoteLine) {
        const nextPos = tryQuote(39, '‘', '’', i, curByteOff, curLine);
        if (nextPos === -1) failedSQuoteLine = true;
        else nextSQuotePos = nextPos;
      }

      // 3. 的/地/得 misuse (`<2-char-adverb>的<Han>`)
      if (c === 0x7684 && i - segStart >= 2 && i + 1 < segEnd) {
        const stem = text.slice(i - 2, i);
        if (PROOFREAD_ADVERB_STEMS.has(stem)) {
          const nextCode = text.codePointAt(i + 1) ?? 0;
          if (isHanCodePoint(nextCode)) {
            issues.push({
              line: curLine,
              col_start: curByteOff,
              col_end: curByteOff + bLen,
              severity: 'medium',
              category: 'de_misuse',
              original: '的',
              suggestion: '地',
              explanation: `副词 “${stem}” 修饰动词时应用 “地” 而非 “的”`,
            });
          }
        }
      }

      // 4. Repeated CJK function chars
      if (charUnits === 1 && PROOFREAD_REPEAT_CHARS.has(c)) {
        if (repeatCode === c) {
          repeatEndByte = curByteOff + bLen;
          repeatEndChar = i + 1;
          repeatCount++;
        } else {
          flushRepeat();
          repeatCode = c;
          repeatStartChar = i;
          repeatStartByte = curByteOff;
          repeatStartLine = curLine;
          repeatEndByte = curByteOff + bLen;
          repeatEndChar = i + 1;
          repeatCount = 1;
        }
      } else if (repeatCode !== -1) {
        flushRepeat();
      }

      // 5. CJK <-> Latin/digit spacing
      if (prevCp !== -1) {
        const hanThenLatin = isHanCodePoint(prevCp) && c < 128 && isAsciiAlnum(c);
        const latinThenHan = prevCp < 128 && isAsciiAlnum(prevCp) && isHanCodePoint(cp);
        if (hanThenLatin || latinThenHan) {
          issues.push({
            line: curLine,
            col_start: prevByteOff,
            col_end: curByteOff + bLen,
            severity: 'low',
            category: 'cjk_latin_space',
            original: prevCharStr + curCharStr,
            suggestion: `${prevCharStr}\u202F${curCharStr}`,
            explanation: '汉字与西文/数字之间建议加窄空格',
          });
        }
      }

      // 6. Digit + unit + Han spacing
      if (c >= 48 && c <= 57 && i >= nextDigitPos) {
        let dEnd = i + 1;
        while (dEnd < segEnd && isAsciiDigit(text.charCodeAt(dEnd))) dEnd++;
        nextDigitPos = dEnd;
        let matchedUnit: string | null = null;
        for (let u = 0; u < PROOFREAD_UNITS.length; u++) {
          const unit = PROOFREAD_UNITS[u];
          if (dEnd + unit.length < segEnd && text.startsWith(unit, dEnd)) {
            const afterU = dEnd + unit.length;
            const afterCode = text.charCodeAt(afterU);
            if (!isAsciiLetter(afterCode)) {
              matchedUnit = unit;
              break;
            }
          }
        }
        if (matchedUnit !== null) {
          const afterUnit = dEnd + matchedUnit.length;
          const nextCp = text.codePointAt(afterUnit);
          if (nextCp !== undefined && isHanCodePoint(nextCp)) {
            const nextUnits = nextCp > 0xffff ? 2 : 1;
            const nextHanStr = text.slice(afterUnit, afterUnit + nextUnits);
            const digitsStr = text.slice(i, dEnd);
            const totalBytes = (afterUnit - i) + utf8Len(nextCp);
            issues.push({
              line: curLine,
              col_start: curByteOff,
              col_end: curByteOff + totalBytes,
              severity: 'low',
              category: 'digit_unit_space',
              original: text.slice(i, afterUnit + nextUnits),
              suggestion: `${digitsStr} ${matchedUnit} ${nextHanStr}`,
              explanation: '数字与单位之间、单位与汉字之间建议加空格',
            });
          }
        }
      }

      if (c === 10) {
        line++;
        failedDQuoteLine = false;
        failedSQuoteLine = false;
      }

      prevCp = cp;
      prevByteOff = curByteOff;
      prevCharStr = curCharStr;
      byteOff += bLen;
      i += charUnits;
      cursor = i;
    }

    flushRepeat();
  };

  let segStart = 0;
  for (let r = 0; r < skip.length; r += 2) {
    const s = skip[r];
    const e = skip[r + 1];
    if (s > segStart) {
      scanSegment(segStart, s);
    }
    if (e > segStart) {
      segStart = e;
    }
  }
  if (segStart < len) {
    scanSegment(segStart, len);
  }

  issues.sort((a, b) => (a.col_start - b.col_start) || (a.col_end - b.col_end));
  return issues;
}
