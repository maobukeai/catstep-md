import MarkdownIt from 'markdown-it';
import anchor from 'markdown-it-anchor';
import hljs from 'highlight.js/lib/common';
import 'katex/contrib/mhchem';
// @ts-ignore — types are loose
import katex from '@vscode/markdown-it-katex';
// @ts-ignore — no types shipped
import footnote from 'markdown-it-footnote';
// @ts-ignore — no types shipped
import frontMatter from 'markdown-it-front-matter';
// @ts-ignore — no types shipped
import mark from 'markdown-it-mark';
import cjkFriendly from 'markdown-it-cjk-friendly';
import yaml from 'js-yaml';
import { numberEquations } from './equations';
import { normalizeTableDelimiters } from './markdown-table';
import { markdownCodeBlocks, markdownCodeLines } from './markdown-structure';
import { sanitizeHtml } from './sanitize-html';

// NOTE: `@hedgedoc/markdown-it-task-lists` is installed but unusable here —
// its compiled ESM entry does `import Token from 'markdown-it/lib/token.js'`
// which markdown-it@14 no longer exposes as a subpath, so Rollup can't
// resolve it. We implement the same behaviour inline below as a core rule,
// which also lets us attach `data-line` in the same pass.

const katexPlugin: any = (katex as any).default ?? katex;

// CJK-friendly emphasis (#262 / Gitee IKA1A0). `**限制：**硬链接` renders as
// literal asterisks under stock CommonMark, and that shape is everywhere in
// Chinese writing: a bold run ending in a full-width colon, immediately
// followed by a Han character — no space, because CJK doesn't use one. The
// closing `**` is preceded by punctuation and followed by a letter, so it
// isn't right-flanking and can't close.
//
// `markdown-it-cjk-friendly` implements the CommonMark CJK amendment
// (commonmark/commonmark-spec#650), which reads those clauses as *non-CJK*
// punctuation. ASCII text keeps stock CommonMark behaviour — `**limit:**hard`
// stays literal — because nothing CJK is adjacent.


// Per-render front-matter capture. markdown-it is synchronous so a
// module-level variable is safe for sequential calls, but this is NOT
// concurrent-safe across interleaved renders.
let lastFrontMatterRaw: string | null = null;

// `html: true` lets users embed inline HTML like
// `<img src=… style="zoom:50%;">`, `<details>`, `<sub>`, or table HTML for
// edge cases markdown can't express. See issue #54.
//
// SECURITY: raw HTML is a script-injection surface. A `*.md` file from GitHub,
// a web clipper, or a chat message is untrusted input, and rendered HTML is
// injected with `v-html` in the WebView context that can call Tauri IPC — so
// `<script>` / `<img onerror=…>` used to escalate to arbitrary local file
// read/write. Every string this module hands back is therefore run through the
// allowlist sanitizer in `sanitize-html.ts` (see `renderMarkdown` /
// `renderInlineMarkdown` below). The sanitizer keeps the #54 feature set —
// inline `<img style>`, `<details>`, `<sub>`/`<sup>`, table HTML — and drops
// everything executable. Do NOT return `md.render*()` without it.
export const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
  // #141 — `breaks` is user-controlled (settings.markdownHardBreaks, default
  // ON = Typora-like: a single newline renders as a line break). This initial
  // value matches that default; the live value is synced from the settings
  // store via setMarkdownHardBreaks() (App.vue watchEffect) on hydration and
  // on toggle. Before 4.8.10 preview/exports used `false` while the Windows
  // live editor hardcoded `true` — the app disagreed with itself (#141).
  breaks: true,
  highlight: (code: string, lang: string): string => {
    // Diagram/whiteboard/plain fences are handled by post-processors or don't
    // need syntax highlighting. Returning '' lets markdown-it HTML-escape
    // directly without burning time on hljs.highlightAuto (~35 grammars).
    const l = (lang || '').trim().toLowerCase();
    if (!l || l === 'mermaid' || l === 'plantuml' || l === 'puml' || l === 'tldraw' || l === 'text' || l === 'plaintext' || l === 'txt') {
      return '';
    }
    if (hljs.getLanguage(l)) {
      try {
        return hljs.highlight(code, { language: l, ignoreIllegals: true }).value;
      } catch {}
    }
    return '';
  },
})
  // front-matter must run first so it's stripped from the body before
  // any other plugin/rule sees it.
  .use(frontMatter, (fm: string) => {
    lastFrontMatterRaw = fm;
  })
  .use(anchor, { permalink: false, slugify: (s: string) => slugify(s) })
  .use(katexPlugin, { throwOnError: false })
  .use(footnote)
  .use(mark)
  .use(cjkFriendly);

// ---- Wikilink rule (`[[X]]`, `[[X|alias]]`, `[[X#heading]]`) ---------------
// Used by F1 (v2.0). Renders into <a class="md-wikilink" data-wikilink-target="X">…</a>.
// Preview.vue intercepts clicks and resolves through the workspace index.
md.inline.ruler.before('link', 'wikilink', (state, silent) => {
  const start = state.pos;
  const src = state.src;
  if (src.charCodeAt(start) !== 0x5b /* [ */) return false;
  if (src.charCodeAt(start + 1) !== 0x5b) return false;
  // Find closing `]]` on the same line. Disallow nested `[`.
  const max = state.posMax;
  let i = start + 2;
  while (i < max - 1) {
    const ch = src.charCodeAt(i);
    if (ch === 0x0a) return false; // newline
    if (ch === 0x5b) return false; // nested [
    if (ch === 0x5d && src.charCodeAt(i + 1) === 0x5d) {
      // Found closing ]]
      const inner = src.slice(start + 2, i).trim();
      if (!inner) return false;
      if (silent) {
        state.pos = i + 2;
        return true;
      }
      // Parse target / heading / alias
      let target = inner;
      let alias: string | null = null;
      let heading: string | null = null;
      const pipe = target.indexOf('|');
      if (pipe >= 0) {
        alias = target.slice(pipe + 1).trim() || null;
        target = target.slice(0, pipe).trim();
      }
      const hash = target.indexOf('#');
      if (hash >= 0) {
        heading = target.slice(hash + 1).trim() || null;
        target = target.slice(0, hash).trim();
      }
      const display = alias || (heading ? `${target}#${heading}` : target);
      const tokOpen = state.push('wikilink_open', 'a', 1);
      tokOpen.attrSet('class', 'md-wikilink');
      tokOpen.attrSet('href', '#');
      tokOpen.attrSet('data-wikilink-target', target);
      if (heading) tokOpen.attrSet('data-wikilink-heading', heading);
      const tokText = state.push('text', '', 0);
      tokText.content = display;
      state.push('wikilink_close', 'a', -1);
      state.pos = i + 2;
      return true;
    }
    i++;
  }
  return false;
});

// ---- Source line mapping for split-pane scroll sync ----
// Annotate every block-level opening token with `data-source-line` set to
// the 1-indexed source line. App.vue's split-scroll uses these attributes
// to map editor viewport lines to preview elements for accurate alignment.
const BLOCK_OPEN_TYPES = new Set([
  'paragraph_open',
  'heading_open',
  'blockquote_open',
  'list_item_open',
  'bullet_list_open',
  'ordered_list_open',
  'table_open',
  'fence',
  'code_block',
  'hr',
  'html_block',
  'math_block',
]);
// v4.3.0 issue #65: wrap each line of a rendered fence in a <span
// class="cb-line"> so a CSS counter can display line numbers when the
// `codeBlockLineNumbers` setting is on. The CSS is gated by a
// `cb-numbered` class added to <pre> here and `cb-numbered-on` on the
// `.preview-content` root — so flipping the setting is a pure-CSS swap,
// no re-render needed.
const defaultFenceRenderer = md.renderer.rules.fence;
md.renderer.rules.fence = function (tokens, idx, options, env, self) {
  const html = defaultFenceRenderer
    ? defaultFenceRenderer(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
  // Skip mermaid — Preview.vue replaces these blocks with rendered SVGs.
  // Skip tldraw (F7) the same way — Preview.vue swaps the ```tldraw fence for
  // a static board SVG thumbnail (the language class survives so the
  // post-processor can find it).
  const tok = tokens[idx];
  const info = (tok.info || '').trim().toLowerCase();
  const lang = info.split(/\s+/)[0];
  if (lang === 'mermaid' || lang === 'tldraw') return html;
  // Inject .cb-line wrappers on each line. We do this on the rendered HTML
  // because the highlight has already produced <span class="hljs-..."> spans
  // that may straddle multiple lines (a few hljs grammars emit multi-line
  // comment/string spans). A naive split on '\n' leaves those spans
  // unbalanced, and the browser then NESTS every later line inside line 1
  // (#164 — the whole block collapsed into the first numbered row). So we
  // tokenize: at each newline, close the currently-open spans, emit the line,
  // and reopen them on the next one — every .cb-line is self-contained.
  return html.replace(/<code([^>]*)>([\s\S]*?)<\/code>/, (_m, codeAttrs, inner) => {
    // Strip the trailing newline if any so we don't render an empty
    // line-numbered row at the end.
    const trimmed = inner.endsWith('\n') ? inner.slice(0, -1) : inner;
    const openSpans: string[] = [];
    let out = '';
    let line = '';
    const flush = () => {
      // Empty code lines must stay empty: an inserted space changes copied
      // string literals and makes rendered/source copy paths disagree. Numbered
      // block rows reserve their height in CSS instead of changing text bytes.
      out += `<span class="cb-line">${line}</span>`;
      line = '';
    };
    for (const tok of trimmed.match(/<span\b[^>]*>|<\/span>|\n|[^<\n]+|</g) ?? []) {
      if (tok === '\n') {
        line += '</span>'.repeat(openSpans.length);
        flush();
        out += '\n';
        line = openSpans.join('');
      } else if (tok.startsWith('<span')) {
        openSpans.push(tok);
        line += tok;
      } else if (tok === '</span>') {
        openSpans.pop();
        line += tok;
      } else {
        line += tok;
      }
    }
    flush();
    return `<code${codeAttrs}>${out}</code>`;
  })
    // Add cb-numbered and md-fences classes on the <pre> for Typora theme compatibility.
    .replace(/<pre>/, '<pre class="md-fences cb-numbered">');
};

function mapSourceLine(rawLine0: number, env: unknown): number {
  const lineMap = (env as { __sourceLineMap?: number[] } | undefined)?.__sourceLineMap;
  const mapped = lineMap && rawLine0 >= 0 && rawLine0 < lineMap.length ? lineMap[rawLine0] : rawLine0;
  return mapped + 1;
}

const defaultMathInline = md.renderer.rules.math_inline;
md.renderer.rules.math_inline = function (tokens, idx, options, env, self) {
  const html = defaultMathInline
    ? defaultMathInline(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
  const k = env as { __katexSlots?: string[]; __katexNonce?: string } | undefined;
  if (k?.__katexSlots && k.__katexNonce) {
    const slotIdx = k.__katexSlots.length;
    k.__katexSlots.push(html);
    return `<span data-katex-slot="${k.__katexNonce}-${slotIdx}"></span>`;
  }
  return html;
};

// v4.6 — editable display math. Wrap every `$$…$$` block in a container that
// carries its 1-indexed source line, so Preview.vue can map a double-clicked
// formula back to its source range and open an inline LaTeX editor.
const defaultMathBlock = md.renderer.rules.math_block;
md.renderer.rules.math_block = function (tokens, idx, options, env, self) {
  const rawHtml = defaultMathBlock
    ? defaultMathBlock(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
  const k = env as { __katexSlots?: string[]; __katexNonce?: string } | undefined;
  let html = rawHtml;
  if (k?.__katexSlots && k.__katexNonce) {
    const slotIdx = k.__katexSlots.length;
    k.__katexSlots.push(rawHtml);
    html = `<span data-katex-slot="${k.__katexNonce}-${slotIdx}"></span>`;
  }
  const tok = tokens[idx];
  const line = tok.map && tok.map.length > 0 ? mapSourceLine(tok.map[0], env) : 0;
  if (!line) return html;
  return `<div class="md-math-block" data-source-line="${line}">${html}</div>`;
};

md.core.ruler.push('source_line_map', (state) => {
  for (const tok of state.tokens) {
    if (!BLOCK_OPEN_TYPES.has(tok.type)) continue;
    if (!tok.map || tok.map.length < 1) continue;
    const line = mapSourceLine(tok.map[0], state.env); // 1-indexed
    tok.attrJoin('data-source-line', String(line));
  }
});

// Closing HTML tags (`</details>`, `</div>`) and unclosed container openers
// (`<details><summary>...</summary>` followed by a Markdown body) must NOT be
// wrapped in `<div data-source-line>` — the wrapper closes the container early
// in the HTML5 parser and ejects its Markdown children.
const CONTAINER_TAGS = new Set([
  'details', 'div', 'figure', 'section', 'article', 'aside',
  'main', 'header', 'footer', 'nav', 'table', 'blockquote',
]);
function isSplitContainerHtmlBlock(html: string): boolean {
  const trimmed = html.trimStart();
  if (trimmed.startsWith('</')) return true;
  const open = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>])/.exec(trimmed);
  if (!open) return false;
  const tag = open[1].toLowerCase();
  if (!CONTAINER_TAGS.has(tag)) return false;
  const openRe = new RegExp(`<${tag}(?=[\\s>/])`, 'gi');
  const closeRe = new RegExp(`</${tag}\\s*>`, 'gi');
  const opens = (trimmed.match(openRe) || []).length;
  const closes = (trimmed.match(closeRe) || []).length;
  return opens > closes;
}

const defaultHtmlBlock = md.renderer.rules.html_block;
md.renderer.rules.html_block = function (tokens, idx, options, env, self) {
  const html = defaultHtmlBlock
    ? defaultHtmlBlock(tokens, idx, options, env, self)
    : tokens[idx].content;
  const tok = tokens[idx];
  const line = tok.map && tok.map.length > 0 ? mapSourceLine(tok.map[0], env) : 0;
  if (!line || isSplitContainerHtmlBlock(html)) return html;
  return `<div data-source-line="${line}">${html}</div>`;
};

// Custom core rule: detect GitHub-style task list items (a leading
// `[ ]` / `[x]` in the first inline child of a list item) and:
//   1. add a `task-list-item` class to the <li>
//   2. replace the `[ ] ` / `[x] ` text prefix with an <input type="checkbox">
//   3. attach `data-line="N"` (1-indexed source line) to the <li>
// We also tag the enclosing <ul>/<ol> with `contains-task-list` so
// integrators can strip bullet markers.
md.core.ruler.after('inline', 'task_lists', (state) => {
  const tokens = state.tokens;
  const TASK_RE = /^\[([ xX])\][ \u00A0]/;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== 'list_item_open') continue;

    // The first content of a list item is typically:
    //   list_item_open -> paragraph_open -> inline -> paragraph_close -> ...
    // We want the `inline` token's first child to be a text token
    // starting with `[ ] ` or `[x] `.
    const paragraphOpen = tokens[i + 1];
    const inlineTok = tokens[i + 2];
    if (
      !paragraphOpen ||
      paragraphOpen.type !== 'paragraph_open' ||
      !inlineTok ||
      inlineTok.type !== 'inline' ||
      !inlineTok.children ||
      inlineTok.children.length === 0
    ) {
      continue;
    }
    const firstChild = inlineTok.children[0];
    if (firstChild.type !== 'text') continue;
    const m = TASK_RE.exec(firstChild.content);
    if (!m) continue;

    const checked = m[1] !== ' ';
    // Strip the `[ ] ` / `[x] ` prefix from the text token.
    firstChild.content = firstChild.content.slice(m[0].length);

    // Insert an html_inline checkbox at the start of the inline children.
    const checkboxToken = new state.Token('html_inline', '', 0);
    checkboxToken.content = `<input class="task-list-item-checkbox md-task-list-item-checkbox" type="checkbox"${
      checked ? ' checked=""' : ''
    } disabled=""> `;
    inlineTok.children.unshift(checkboxToken);

    // Tag the <li>.
    const existingClass = tok.attrGet('class');
    tok.attrSet(
      'class',
      existingClass ? `${existingClass} task-list-item md-task-list-item` : 'task-list-item md-task-list-item',
    );
    const line = tok.map && tok.map.length > 0 ? mapSourceLine(tok.map[0], state.env) : 0;
    tok.attrSet('data-line', String(line));

    // Walk back to find the enclosing list token (tracking nested sublists) and tag it.
    let listDepth = 0;
    for (let k = i - 1; k >= 0; k--) {
      const p = tokens[k];
      if (p.type === 'bullet_list_close' || p.type === 'ordered_list_close') {
        listDepth++;
        continue;
      }
      if (p.type === 'bullet_list_open' || p.type === 'ordered_list_open') {
        if (listDepth > 0) {
          listDepth--;
          continue;
        }
        const cls = p.attrGet('class');
        if (!cls || !/\bcontains-task-list\b/.test(cls)) {
          p.attrSet(
            'class',
            cls ? `${cls} contains-task-list` : 'contains-task-list',
          );
        }
        break;
      }
    }
  }
  return false;
});

// GitHub-style callouts: a blockquote whose first line is `[!NOTE]` (or TIP /
// IMPORTANT / WARNING / CAUTION) renders as a tinted callout card with a
// label row — the syntax GitHub and Obsidian users expect to just work. The
// marker line is stripped; the label/icon comes from CSS (`.md-callout`) so
// every consumer of the rendered HTML (preview, live blocks, print overlay)
// styles it without extra plumbing. Unknown `[!TYPES]` are left as plain
// blockquote text on purpose.
md.core.ruler.after('inline', 'github_callouts', (state) => {
  const tokens = state.tokens;
  const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*/i;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'blockquote_open') continue;
    const pOpen = tokens[i + 1];
    const inline = tokens[i + 2];
    if (
      !pOpen ||
      pOpen.type !== 'paragraph_open' ||
      !inline ||
      inline.type !== 'inline' ||
      !inline.children ||
      inline.children.length === 0
    ) {
      continue;
    }
    const first = inline.children[0];
    if (first.type !== 'text') continue;
    const m = CALLOUT_RE.exec(first.content);
    if (!m) continue;
    const kind = m[1].toLowerCase();
    tokens[i].attrJoin('class', `md-callout md-callout--${kind} md-alert md-alert-${kind}`);
    first.content = first.content.slice(m[0].length);
    if (first.content === '') {
      // Marker sat alone on its line — drop the empty text node and the
      // line break that followed it so the body starts flush.
      const next = inline.children[1];
      inline.children.splice(0, next && (next.type === 'softbreak' || next.type === 'hardbreak') ? 2 : 1);
    }
  }
});

function slugify(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[\s\u3000]+/g, '-')
    .replace(/[^\w\-\u4e00-\u9fff]/g, '');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderFrontMatterHtml(raw: string): string {
  let parsed: unknown;
  try {
    parsed = yaml.load(raw);
  } catch {
    return `<pre class="md-frontmatter md-frontmatter--raw md-meta-block">${escapeHtml(
      raw,
    )}</pre>`;
  }
  if (
    parsed === null ||
    parsed === undefined ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed)
  ) {
    // Not a key/value map — fall back to raw display.
    return `<pre class="md-frontmatter md-frontmatter--raw md-meta-block">${escapeHtml(
      raw,
    )}</pre>`;
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    return `<pre class="md-frontmatter md-frontmatter--raw md-meta-block">${escapeHtml(
      raw,
    )}</pre>`;
  }
  const rows = entries
    .map(([k, v]) => {
      const valueText =
        v === null || v === undefined
          ? ''
          : typeof v === 'object'
            ? JSON.stringify(v)
            : String(v);
      return `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(valueText)}</dd>`;
    })
    .join('');
  return `<div class="md-frontmatter md-meta-block"><dl>${rows}</dl></div>`;
}

// Tags that markdown-it will treat as HTML blocks when they start at column 0
// AND are surrounded by blank lines. mineru / many AI-PDF-to-Markdown tools
// emit `<table>...</table>` indented 4 spaces or wedged between text lines
// without blank-line separators, which makes markdown-it treat the chunk as
// a code block (4-space indent) or escape it as inline HTML inside a
// paragraph. The preprocessor pulls these tags back to column 0 and inserts
// blank lines around them so the HTML-block rule fires. See issue #71.
const HTML_BLOCK_PASSTHROUGH_TAGS = [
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
];
const HTML_BLOCK_TAG_GROUP = HTML_BLOCK_PASSTHROUGH_TAGS.join('|');
const HTML_BLOCK_RE = new RegExp(
  `^([ \\t]*)(<(${HTML_BLOCK_TAG_GROUP})\\b[\\s\\S]*?</\\3>)[ \\t]*$`,
  'gmi',
);

/** Returns the 0-based exclusive end line index of leading YAML frontmatter, or 0 if none. */
export function frontmatterEndLine(lines: string[]): number {
  if (lines.length < 3 || lines[0].trim() !== '---') return 0;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === '---' || t === '...') return i + 1;
  }
  return 0;
}

function countNewlinesIn(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
}

function composeLineMap(a: number[] | null, b: number[] | undefined): number[] | null {
  if (!a && !b) return null;
  if (!a) return b!;
  if (!b) return a;
  return b.map((idx) => a[Math.min(idx, a.length - 1)]);
}

/** Preprocess: ensure block-level HTML elements (like `<table>` emitted by
 *  mineru) are at column 0 with blank lines around them so markdown-it parses
 *  them as HTML blocks rather than indented code or inline HTML inside a
 *  paragraph, while tracking exact 0-based source line mapping.
 */
function unwrapInlineHtmlBlocksWithMap(source: string): { text: string; lineMap: number[] | null } {
  HTML_BLOCK_RE.lastIndex = 0;
  if (!HTML_BLOCK_RE.test(source)) return { text: source, lineMap: null };

  const lines = source.split('\n');
  const starts = [0];
  for (let i = 0; i < lines.length; i++) starts.push(starts[i] + lines[i].length + 1);
  const codeRanges = markdownCodeBlocks(source).map((tok) => ({
    from: starts[tok.map![0]],
    to: Math.min(source.length, starts[tok.map![1]]),
    startLine: tok.map![0],
    endLine: tok.map![1],
  }));

  const outLines: string[] = [];
  const lineMap: number[] = [];

  const pushRawLines = (chunk: string, origStart: number) => {
    if (!chunk) return;
    const chunkLines = chunk.endsWith('\n') ? chunk.slice(0, -1).split('\n') : chunk.split('\n');
    for (let k = 0; k < chunkLines.length; k++) {
      outLines.push(chunkLines[k]);
      lineMap.push(origStart + k);
    }
  };

  const processProse = (prose: string, baseLine: number) => {
    if (!prose) return;
    const re = new RegExp(HTML_BLOCK_RE.source, 'gmi');
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(prose)) !== null) {
      const before = prose.slice(last, m.index);
      const beforeLines = countNewlinesIn(before);
      const preOrigStart = baseLine + countNewlinesIn(prose.slice(0, last));
      if (before) pushRawLines(before, preOrigStart);

      const matchStartOrig = baseLine + countNewlinesIn(prose.slice(0, m.index));
      const matchLines = m[0].split('\n').length;
      const html = m[2];
      const htmlLines = html.split('\n');

      if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
        outLines.push('');
        lineMap.push(matchStartOrig);
      }
      for (let k = 0; k < htmlLines.length; k++) {
        outLines.push(htmlLines[k]);
        lineMap.push(matchStartOrig + Math.min(k, matchLines - 1));
      }

      let nextIdx = m.index + m[0].length;
      if (prose[nextIdx] === '\n') nextIdx++;
      const nextNl = prose.indexOf('\n', nextIdx);
      const nextLineText = nextIdx < prose.length ? (nextNl >= 0 ? prose.slice(nextIdx, nextNl) : prose.slice(nextIdx)) : '';
      if (nextIdx < prose.length && nextLineText.trim() !== '') {
        outLines.push('');
        lineMap.push(matchStartOrig + matchLines - 1);
      }
      last = nextIdx;
      void beforeLines;
    }
    if (last < prose.length) {
      const tailOrig = baseLine + countNewlinesIn(prose.slice(0, last));
      pushRawLines(prose.slice(last), tailOrig);
    }
  };

  let cursor = 0;
  let origLine = 0;
  for (const cr of codeRanges) {
    if (cr.from > cursor) {
      processProse(source.slice(cursor, cr.from), origLine);
    }
    pushRawLines(source.slice(cr.from, cr.to), cr.startLine);
    cursor = cr.to;
    origLine = cr.endLine;
  }
  if (cursor < source.length) {
    processProse(source.slice(cursor), origLine);
  }
  if (source.endsWith('\n')) {
    outLines.push('');
    lineMap.push(lines.length - 1);
  }
  return { text: outLines.join('\n'), lineMap };
}

/**
 * #132 — re-indent nested list items to consistent 2-space steps.
 *
 * CommonMark turns content indented ≥4 spaces past its list item's content
 * column into an *indented code block*. So a sub-list a user typed with a Tab
 * (8 columns) under a 2-space parent silently renders as a code block with the
 * `*`/`**` markers shown literally. Typora / Obsidian re-indent instead of
 * punishing the typo; we do the same before parsing. We walk the document,
 * derive each marker's nesting depth from the sequence of indents seen so far,
 * and rewrite its leading whitespace to depth*2 spaces; continuation lines of
 * an item shift by the same delta. Fenced code and genuine top-level indented
 * code blocks (no enclosing list) are left untouched.
 */
function normalizeListIndent(source: string): string {
  const expand = (ws: string): number => {
    let n = 0;
    for (const c of ws) n += c === '\t' ? 4 - (n % 4) : 1;
    return n;
  };
  const lines = source.split('\n');
  const out: string[] = [];
  // #213 — track each level's `markerWidth` (marker glyph + trailing spaces)
  // so a nested item re-indents under its PARENT's content column instead of a
  // fixed 2-space step. Ordered markers are 3+ chars wide (`1. `, `10. `), and
  // CommonMark only nests a child when it's indented by at least the parent
  // marker width — the old flat +2 left ordered sublists under-indented, so
  // markdown-it flattened them into siblings.
  const stack: { orig: number; norm: number; markerWidth: number }[] = [];
  let curDelta = 0;
  let curOrig = -1;
  const markRe = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/;
  const codeLines = markdownCodeLines(source);
  const fmEnd = frontmatterEndLine(lines);
  for (const [lineIndex, line] of lines.entries()) {
    if (lineIndex < fmEnd || codeLines.has(lineIndex)) {
      out.push(line);
      continue;
    }
    const m = markRe.exec(line);
    if (m) {
      const orig = expand(m[1]);
      // Content column = marker glyph + its trailing spaces. A child list must
      // clear this to nest (CommonMark), so we re-indent children to exactly it.
      const markerWidth = m[2].length + m[3].length;
      while (stack.length && orig < stack[stack.length - 1].orig) stack.pop();
      const top = stack[stack.length - 1];
      let norm: number;
      if (top && orig === top.orig) {
        norm = top.norm;
        // Siblings can differ in marker width (`9.` → `10.`); keep this item's
        // width for ITS children.
        top.markerWidth = markerWidth;
      } else if (top && orig > top.orig) {
        norm = top.norm + top.markerWidth;
        stack.push({ orig, norm, markerWidth });
      } else {
        norm = 0;
        stack.length = 0;
        stack.push({ orig, norm, markerWidth });
      }
      curDelta = norm - orig;
      curOrig = orig;
      out.push(' '.repeat(norm) + m[2] + m[3] + m[4]);
    } else if (line.trim() === '') {
      out.push(line);
    } else {
      const leadWs = (line.match(/^\s*/) as RegExpMatchArray)[0];
      const lead = expand(leadWs);
      if (stack.length && curOrig >= 0 && lead >= curOrig) {
        out.push(' '.repeat(Math.max(0, lead + curDelta)) + line.slice(leadWs.length));
      } else {
        stack.length = 0;
        curDelta = 0;
        curOrig = -1;
        out.push(line);
      }
    }
  }
  return out.join('\n');
}

/** #141 — flip the global soft-newline behavior (preview, exports, live
 *  editor all share the `md` singleton). Called by the settings store sync. */
export function setMarkdownHardBreaks(on: boolean): void {
  md.set({ breaks: on });
}

// #216 — `typographer: true` also enables markdown-it's `smartquotes` rule,
// which rewrites straight quotes to curly ones (' → U+2019). Fonts that
// resolve U+2019 through a CJK fallback draw it fullwidth, so "test's"
// renders as "test'　s" — reported as "extra space after the apostrophe",
// and the preview stops matching the typed source. Curly quotes are opt-in
// now (settings.smartQuotes); the rest of typographer ((c) → ©, --- → —,
// ellipsis) is unaffected.
md.disable('smartquotes');

/** #216 — toggle curly-quote substitution; synced from the settings store. */
export function setMarkdownSmartQuotes(on: boolean): void {
  if (on) md.enable('smartquotes');
  else md.disable('smartquotes');
}

// ---- Numbered-section auto-headings (opt-in setting) ----------------------
// Chinese reports / 公文 often write section numbers as plain text —
// `6.2 出口许可证管理目录` — with no `#`, so neither markdown-it nor Typora
// treat them as headings (a heading needs `#` + space; a bare number is just
// text). When the `markdownAutoNumberHeadings` setting is on we promote such
// lines to headings whose level tracks the numbering depth (`6.2` → h2,
// `6.2.1` → h3). Default OFF because auto-promotion is inherently heuristic
// (a line like `3.14 是圆周率` starts with a decimal too), so the user opts in.
let autoNumberHeadings = false;

/** Sync the numbered-heading toggle from the settings store. */
export function setMarkdownAutoNumberHeadings(on: boolean): void {
  autoNumberHeadings = on;
}

// Require ≥2 dot-joined numeric segments (`6.2`, `6.2.1`) so single-number
// sentences ("6 个要点") and ordered-list markers (`1.`) are never touched.
const NUMBERED_HEADING_RE = /^(\d+(?:\.\d+)+)\.?[ \t]+(\S.*?)\s*$/;
// Lines whose text ends in sentence punctuation are prose that merely opens
// with a decimal, not a section title — leave them alone.
const SENTENCE_END_RE = /[。．.！？!?，,；;、]$/;

function numberedSectionHeadings(source: string): string {
  const lines = source.split('\n');
  const out: string[] = [];
  const codeLines = markdownCodeLines(source);
  const fmEnd = frontmatterEndLine(lines);
  let inMathBlock = false;
  for (const [lineIndex, line] of lines.entries()) {
    if (lineIndex < fmEnd || codeLines.has(lineIndex)) {
      out.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (!inMathBlock && trimmed.startsWith('$$')) {
      if (!(trimmed.length > 2 && trimmed.endsWith('$$'))) inMathBlock = true;
      out.push(line);
      continue;
    }
    if (inMathBlock) {
      if (trimmed.endsWith('$$')) inMathBlock = false;
      out.push(line);
      continue;
    }
    const m = NUMBERED_HEADING_RE.exec(line);
    if (m && !SENTENCE_END_RE.test(m[2])) {
      const depth = Math.min(6, m[1].split('.').length);
      out.push(`${'#'.repeat(depth)} ${m[1]} ${m[2]}`);
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function preprocessMarkdownWithMap(source: string): { text: string; lineMap: number[] | null } {
  const unwrapped = unwrapInlineHtmlBlocksWithMap(source || '');
  let s = normalizeTableDelimiters(unwrapped.text);
  if (autoNumberHeadings) s = numberedSectionHeadings(s);
  const eq = numberEquations(s);
  const lineMap = composeLineMap(unwrapped.lineMap, eq.lineMap);
  return { text: normalizeListIndent(eq.text), lineMap };
}

export function preprocessMarkdown(source: string): string {
  return preprocessMarkdownWithMap(source).text;
}

// ---- C11: shared reference env for fragment (per-block) rendering ----------
//
// The Windows live block editor renders each block in isolation
// (Editor.vue renderPlainBlock). Footnote definitions and reference-style
// link definitions live in their own blocks, so a fragment containing only a
// reference renders the marker literally (`[^1]`, `[text][ref]`) — the
// whole-document preview resolves them fine. The fix mirrors what
// markdown-it itself does for a full document: parse the definitions first
// into an env (`md.parse` fills `env.footnotes.refs` and `env.references`),
// then inject that env into every fragment render that needs it.

export interface MarkdownReferenceEnv {
  env: Record<string, unknown>;
  /**
   * Fingerprint of the collected definition mappings (footnote label → number,
   * link label → href/title). Exactly what a reference fragment's HTML depends
   * on — callers add it to their render cache key so fragments re-render when
   * definitions appear, disappear or reorder, and DON'T re-render on unrelated
   * edits elsewhere in the document. Definition *body* text is deliberately
   * excluded: it only shows up in the footnotes section, which reference
   * fragments never render.
   */
  key: string;
}

// Hint-only pre-scan (same shapes markdown-it-footnote's `footnote_def` and
// markdown-it's `reference` rule match at block level). A false positive just
// triggers a full-document parse; a false negative would leave a fragment
// literal, and the regexes below are supersets of the parsers' own matchers.
const FOOTNOTE_DEF_HINT_RE = /^ {0,3}\[\^[^\]\s]+\]:/m;
const LINK_REF_DEF_HINT_RE = /^ {0,3}\[[^\]\n]+\]:[ \t]/m;

/**
 * True when the fragment itself contains block-level definitions (footnote or
 * link-reference). Such blocks must render WITHOUT the shared env: parsing a
 * definition into it resets the footnote ref slot to -1 (skewing numbering of
 * later blocks) and they render their own section via the tail rule. Note
 * markdown-it already renders them empty today (a definition with no
 * reference in the fragment builds no footnote list → the tail rule bails),
 * which matches the whole-document preview, where the definition's position
 * also produces no visible output.
 */
export function blockOwnsDefinitions(src: string): boolean {
  return FOOTNOTE_DEF_HINT_RE.test(src) || LINK_REF_DEF_HINT_RE.test(src);
}

/**
 * Parse `source` and collect the definition mappings needed to render
 * reference fragments in isolation. Returns null for documents without any
 * definition lines — the overwhelming majority — so the live editor pays no
 * extra cost there.
 */
export function collectReferenceEnv(source: string): MarkdownReferenceEnv | null {
  if (!source) return null;
  if (!FOOTNOTE_DEF_HINT_RE.test(source) && !LINK_REF_DEF_HINT_RE.test(source)) return null;
  const env: Record<string, unknown> = {};
  md.parse(preprocessMarkdown(source), env);
  const footnotes = env.footnotes as
    | { refs?: Record<string, number>; list?: Array<{ count?: number; label?: string }> }
    | undefined;
  // The parse pass itself consumed each footnote's reference count (inline
  // stage increments as it walks the document). Fragment renders increment
  // again, so reset to zero — the first fragment reference must get subId 0
  // (`[1]`), matching the whole-document preview.
  if (footnotes && Array.isArray(footnotes.list)) {
    for (const item of footnotes.list) item.count = 0;
  }
  const references = (env.references as Record<string, { href: string; title?: string }>) || {};
  const refs = (footnotes && footnotes.refs) || {};
  const key = JSON.stringify([
    refs,
    Object.keys(references)
      .sort()
      .map((label) => [label, references[label].href, references[label].title ?? null]),
  ]);
  return { env, key };
}

export interface RenderMarkdownOptions {
  breaks?: boolean;
  /**
   * C11 — shared reference env for fragment rendering. The live block editor
   * renders one block at a time, so footnote references (`[^1]`) and
   * reference-style links (`[text][ref]`) resolve against an env that only
   * knows THIS block — markdown-it-footnote's `footnote_ref` rule returns
   * false when `env.footnotes.refs` lacks the label, and the text stays a
   * literal `[^1]`. Pass the env built by `collectReferenceEnv` (parsed from
   * the full document) so fragments resolve exactly like the whole-document
   * preview does.
   */
  env?: Record<string, unknown>;
  /**
   * C11 — skip markdown-it-footnote's document-tail rule. With a shared env
   * the footnote list is already populated from the full document, so the
   * tail rule would append a footnotes `<section>` to every fragment render.
   * Only set this for blocks that do NOT own footnote definitions (those need
   * the tail to render their section, and must NOT share the env — parsing a
   * definition into the shared env resets its ref slot to -1 and would skew
   * the numbering of later blocks).
   */
  skipFootnoteTail?: boolean;
}

let katexRenderSeq = 0;

function restoreKatexSlots(html: string, nonce: string, slots: string[]): string {
  if (!slots.length) return html;
  const re = new RegExp(`<span data-katex-slot="${nonce}-(\\d+)"></span>`, 'g');
  return html.replace(re, (_m, idxStr: string) => slots[Number(idxStr)] ?? '');
}

export function renderMarkdown(source: string, options?: RenderMarkdownOptions): string {
  lastFrontMatterRaw = null;
  const { text: normalized, lineMap } = preprocessMarkdownWithMap(source);
  const prevBreaks = md.options.breaks;
  if (options?.breaks !== undefined) md.set({ breaks: options.breaks });
  const tailDisabled = options?.skipFootnoteTail === true;
  if (tailDisabled) md.core.ruler.disable('footnote_tail');
  const katexSlots: string[] = [];
  const katexNonce = `${Math.random().toString(36).slice(2, 8)}${++katexRenderSeq}`;
  const env: Record<string, unknown> = options?.env !== undefined ? options.env : {};
  const prevSlots = env.__katexSlots;
  const prevNonce = env.__katexNonce;
  const prevLineMap = env.__sourceLineMap;
  env.__katexSlots = katexSlots;
  env.__katexNonce = katexNonce;
  if (lineMap) env.__sourceLineMap = lineMap;
  let body = '';
  try {
    body = md.render(normalized, env);
  } finally {
    if (prevSlots === undefined) delete env.__katexSlots;
    else env.__katexSlots = prevSlots;
    if (prevNonce === undefined) delete env.__katexNonce;
    else env.__katexNonce = prevNonce;
    if (prevLineMap === undefined) delete env.__sourceLineMap;
    else env.__sourceLineMap = prevLineMap;
    if (tailDisabled) md.core.ruler.enable('footnote_tail');
    if (options?.breaks !== undefined) md.set({ breaks: prevBreaks });
  }
  let html: string;
  if (lastFrontMatterRaw !== null) {
    const fmHtml = renderFrontMatterHtml(lastFrontMatterRaw);
    lastFrontMatterRaw = null;
    html = fmHtml + body;
  } else {
    html = body;
  }
  // Single choke point for every consumer; KaTeX HTML is slotted around
  // `sanitizeHtml` so its stretchy `<svg>` symbols and `<math>` survive while
  // user HTML still strips raw `<svg>`/`<math>`.
  return restoreKatexSlots(sanitizeHtml(html), katexNonce, katexSlots);
}

/**
 * Render an inline Markdown snippet (bold, italic, code, links, math) without
 * wrapping it in block-level <p> tags. Used by in-place table cells.
 */
export function renderInlineMarkdown(source: string): string {
  if (!source) return '';
  const katexSlots: string[] = [];
  const katexNonce = `${Math.random().toString(36).slice(2, 8)}${++katexRenderSeq}`;
  const env: Record<string, unknown> = { __katexSlots: katexSlots, __katexNonce: katexNonce };
  try {
    return restoreKatexSlots(sanitizeHtml(md.renderInline(source, env)), katexNonce, katexSlots);
  } catch {
    return sanitizeHtml(source);
  }
}

export function extractImageRoot(source: string): string | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!m) return null;
  try {
    const parsed = yaml.load(m[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const raw = obj.imageRoot ?? obj.image_root ?? obj['typora-root-url'];
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
    }
  } catch {}
  const im = /^(?:imageRoot|image_root|typora-root-url)\s*:\s*(.+?)\s*$/m.exec(m[1]);
  if (!im) return null;
  return im[1].replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '').trim() || null;
}

export interface OutlineItem {
  level: number;
  text: string;
  slug: string;
  line: number;
}

function stripInlineMarkdownForOutline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^|\]]+\|)?([^\]]+)\]\]/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|\*|_)(.*?)\1/g, '$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1')
    .trim();
}

export function extractOutline(source: string): OutlineItem[] {
  const lines = source.split('\n');
  const items: OutlineItem[] = [];
  const fmEnd = frontmatterEndLine(lines);
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = fmEnd; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = len;
        continue;
      } else if (ch === fenceChar && len >= fenceLen && fenceMatch[2].trim() === '') {
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar) continue;
    // Skip 4-space / tab indented code blocks (not inside list continuations)
    if (/^(?: {4}|\t)\S/.test(line)) continue;

    const atx = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*?)$/.exec(line);
    if (atx) {
      const rawText = atx[2].replace(/\s+#*\s*$/, '').trim();
      if (rawText) {
        const clean = stripInlineMarkdownForOutline(rawText);
        items.push({ level: atx[1].length, text: clean || rawText, slug: slugify(clean || rawText), line: i + 1 });
      }
      continue;
    }

    // Setext headings (`Title\n===` or `Sub\n---`)
    if (i + 1 < lines.length && trimmed.length > 0 && !/^ {0,3}>/.test(line) && !/^ {0,3}(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const nextTrimmed = lines[i + 1].trim();
      if (/^={2,}$/.test(nextTrimmed) || /^-{2,}$/.test(nextTrimmed)) {
        const level = nextTrimmed[0] === '=' ? 1 : 2;
        const clean = stripInlineMarkdownForOutline(trimmed);
        items.push({ level, text: clean || trimmed, slug: slugify(clean || trimmed), line: i + 1 });
        i++;
        continue;
      }
    }

    if (autoNumberHeadings) {
      const num = NUMBERED_HEADING_RE.exec(line);
      if (num && !SENTENCE_END_RE.test(num[2])) {
        const depth = Math.min(6, num[1].split('.').length);
        const text = `${num[1]} ${num[2]}`;
        items.push({ level: depth, text, slug: slugify(text), line: i + 1 });
      }
    }
  }
  return items;
}
