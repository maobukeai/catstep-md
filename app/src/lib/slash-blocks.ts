/**
 * slash-blocks.ts — catalog of "/" slash-command insertable blocks.
 *
 * Each entry is a self-contained Markdown snippet the user can insert
 * by typing `/` in the editor and picking from the popup. Snippets
 * support dynamic placeholders:
 *
 *   ${cursor}    — final cursor position after insert (placeholder is
 *                  stripped from the inserted text)
 *   ${selection} — replaced with the current editor selection (or
 *                  with `${cursor}` semantics if there is no selection)
 *   ${date}      — current local date as `YYYY-MM-DD`
 *   ${time}      — current local time as `HH:mm`
 *   ${datetime}  — current local date & time as `YYYY-MM-DD HH:mm`
 *   ${uuid}      — fresh unique whiteboard id
 *
 * Labels and hints are localized at render time via the i18n catalog;
 * the strings here are English fallbacks used when a key is missing.
 * Pinyin keywords enable zero-hardcoded-CJK Chinese search alongside
 * localized label matching.
 *
 * Used by `cm-slash-commands.ts` (CodeMirror 6 extension) and rendered
 * by the matching popup. NOT used outside the editor.
 */

import { newBoardId } from './tldraw-markdown';

export type SlashCategory =
  | 'headings'
  | 'lists'
  | 'callouts'
  | 'blocks'
  | 'media'
  | 'templates'
  | 'inline';

export const SLASH_CATEGORY_ORDER: readonly SlashCategory[] = [
  'headings',
  'lists',
  'callouts',
  'blocks',
  'media',
  'templates',
  'inline',
] as const;

export const SLASH_CATEGORY_I18N_KEYS: Record<SlashCategory, string> = {
  headings: 'catHeadings',
  lists: 'catLists',
  callouts: 'catCallouts',
  blocks: 'catBlocks',
  media: 'catMedia',
  templates: 'catTemplates',
  inline: 'catInline',
};

export const SLASH_CATEGORY_FALLBACK_LABELS: Record<SlashCategory, string> = {
  headings: 'Headings',
  lists: 'Lists & Tasks',
  callouts: 'Callouts',
  blocks: 'Code, Table & Math',
  media: 'Links, Diagrams & Dates',
  templates: 'Quick Templates',
  inline: 'Inline Styles',
};

export interface SlashBlock {
  /** Stable id, e.g. `h1`, `code`, `table`, `callout_tip`. Used for i18n keys + tests. */
  id: string;
  /** Visual group in the categorized slash menu. */
  category: SlashCategory;
  /** Single-glyph icon. ASCII / unicode — no font lib. */
  icon: string;
  /** Default English label (i18n fallback). */
  label: string;
  /** Default English hint (i18n fallback). Shown muted to the right of the label. */
  hint: string;
  /**
   * Snippet to insert. May contain `${cursor}`, `${selection}`, `${date}`,
   * `${time}`, `${datetime}`, and / or `${uuid}`.
   * `${selection}` falls back to `${cursor}` when there is no selection.
   */
  snippet: string;
  /**
   * Lookup keywords (English synonyms + Pinyin) used by the fuzzy-filter
   * scoring layer.
   */
  keywords?: string[];
}

export const SLASH_BLOCKS: SlashBlock[] = [
  // -------- Headings --------
  {
    id: 'h1',
    category: 'headings',
    icon: 'H1',
    label: 'Heading 1',
    hint: '# Title',
    snippet: '# ${cursor}',
    keywords: ['h1', 'heading', 'title', 'header', 'biaoti', 'yijibiaoti', 'bt'],
  },
  {
    id: 'h2',
    category: 'headings',
    icon: 'H2',
    label: 'Heading 2',
    hint: '## Title',
    snippet: '## ${cursor}',
    keywords: ['h2', 'heading', 'subtitle', 'header', 'biaoti', 'erjibiaoti', 'bt'],
  },
  {
    id: 'h3',
    category: 'headings',
    icon: 'H3',
    label: 'Heading 3',
    hint: '### Title',
    snippet: '### ${cursor}',
    keywords: ['h3', 'heading', 'header', 'biaoti', 'sanjibiaoti', 'bt'],
  },

  // -------- Lists & Tasks --------
  {
    id: 'bullet',
    category: 'lists',
    icon: '•',
    label: 'Bullet list',
    hint: '- item',
    snippet: '- ${cursor}',
    keywords: ['bullet', 'list', 'unordered', 'ul', 'liebiao', 'wuxuliebiao', 'xiangmu'],
  },
  {
    id: 'numbered',
    category: 'lists',
    icon: '1.',
    label: 'Numbered list',
    hint: '1. item',
    snippet: '1. ${cursor}',
    keywords: ['numbered', 'ordered', 'list', 'ol', 'liebiao', 'youxuliebiao', 'bianhao'],
  },
  {
    id: 'todo',
    category: 'lists',
    icon: '☐',
    label: 'Todo',
    hint: '- [ ] task',
    snippet: '- [ ] ${cursor}',
    keywords: ['todo', 'task', 'checkbox', 'check', 'daiban', 'renwu', 'qingdan', 'db'],
  },

  // -------- Callouts --------
  {
    id: 'callout_note',
    category: 'callouts',
    icon: 'i',
    label: 'Note Callout',
    hint: '> [!NOTE]',
    snippet: '> [!NOTE]\n> ${cursor}',
    keywords: ['callout', 'note', 'info', 'admonition', 'alert', 'beizhu', 'zhushi', 'shuoming', 'tishikuang', 'biji'],
  },
  {
    id: 'callout_tip',
    category: 'callouts',
    icon: '*',
    label: 'Tip Callout',
    hint: '> [!TIP]',
    snippet: '> [!TIP]\n> ${cursor}',
    keywords: ['callout', 'tip', 'hint', 'advice', 'admonition', 'alert', 'tishi', 'jiqiao', 'jianyi', 'ts'],
  },
  {
    id: 'callout_important',
    category: 'callouts',
    icon: '!',
    label: 'Important Callout',
    hint: '> [!IMPORTANT]',
    snippet: '> [!IMPORTANT]\n> ${cursor}',
    keywords: ['callout', 'important', 'key', 'admonition', 'alert', 'zhongyao', 'guanjian', 'zy'],
  },
  {
    id: 'callout_warning',
    category: 'callouts',
    icon: '?',
    label: 'Warning Callout',
    hint: '> [!WARNING]',
    snippet: '> [!WARNING]\n> ${cursor}',
    keywords: ['callout', 'warning', 'warn', 'alert', 'admonition', 'jinggao', 'zhuyi', 'jg'],
  },
  {
    id: 'callout_caution',
    category: 'callouts',
    icon: '×',
    label: 'Caution Callout',
    hint: '> [!CAUTION]',
    snippet: '> [!CAUTION]\n> ${cursor}',
    keywords: ['callout', 'caution', 'danger', 'error', 'alert', 'admonition', 'weixian', 'jingshi', 'dangxin', 'wx'],
  },

  // -------- Blocks (Code, Table, Math, Toggle) --------
  {
    id: 'code',
    category: 'blocks',
    icon: '</>',
    label: 'Code block',
    hint: '```lang',
    snippet: '```\n${cursor}\n```',
    keywords: ['code', 'block', 'fence', 'pre', 'daima', 'daimakuai', 'dm'],
  },
  {
    id: 'quote',
    category: 'blocks',
    icon: '"',
    label: 'Quote',
    hint: '> text',
    snippet: '> ${cursor}',
    keywords: ['quote', 'blockquote', 'yinyong', 'yy'],
  },
  {
    id: 'divider',
    category: 'blocks',
    icon: '—',
    label: 'Divider',
    hint: '---',
    snippet: '---\n${cursor}',
    keywords: ['divider', 'hr', 'rule', 'separator', 'horizontal', 'fengexian', 'fgx'],
  },
  {
    id: 'table',
    category: 'blocks',
    icon: '⊞',
    label: 'Table 3×3',
    hint: '| | | |',
    snippet:
      '| ${cursor} | Header | Header |\n' +
      '| --- | --- | --- |\n' +
      '| Cell | Cell | Cell |\n' +
      '| Cell | Cell | Cell |',
    keywords: ['table', 'grid', 'rows', 'columns', 'biaoge', 'bg'],
  },
  {
    id: 'details',
    category: 'blocks',
    icon: '▸',
    label: 'Collapsible Toggle',
    hint: '<details>',
    snippet: '<details>\n<summary>${cursor}</summary>\n\nDetails...\n</details>',
    keywords: ['details', 'summary', 'collapse', 'collapsible', 'toggle', 'accordion', 'fold', 'zhedie', 'zhediekuai', 'shouqi', 'zd'],
  },
  {
    id: 'math_block',
    category: 'blocks',
    icon: '∑',
    label: 'Math block',
    hint: '$$ … $$',
    snippet: '$$\n${cursor}\n$$',
    keywords: ['math', 'latex', 'equation', 'tex', 'block', 'gongshi', 'shuxue', 'gs'],
  },

  // -------- Links, Diagrams & Dates --------
  {
    id: 'link',
    category: 'media',
    icon: '[]',
    label: 'Link',
    hint: '[text](url)',
    snippet: '[${selection}](url)',
    keywords: ['link', 'url', 'href', 'anchor', 'lianjie', 'lj'],
  },
  {
    id: 'image',
    category: 'media',
    icon: '▣',
    label: 'Image',
    hint: '![alt](src)',
    snippet: '![${selection}](src)',
    keywords: ['image', 'img', 'picture', 'media', 'tupian', 'tp'],
  },
  {
    id: 'wikilink',
    category: 'media',
    icon: '⟦⟧',
    label: 'Wiki Link',
    hint: '[[Note]]',
    snippet: '[[${selection}]]',
    keywords: ['wikilink', 'wiki', 'backlink', 'internal', 'link', 'shuanglian', 'neilian', 'sl'],
  },
  {
    id: 'footnote',
    category: 'media',
    icon: '¹',
    label: 'Footnote',
    hint: '[^1]',
    snippet: '[^1]\n\n[^1]: ${cursor}',
    keywords: ['footnote', 'reference', 'ref', 'jiaozhu', 'jz'],
  },
  {
    id: 'date',
    category: 'media',
    icon: 'D',
    label: "Today's Date",
    hint: 'YYYY-MM-DD',
    snippet: '${date}${cursor}',
    keywords: ['date', 'today', 'day', 'calendar', 'riqi', 'jintian', 'rq'],
  },
  {
    id: 'datetime',
    category: 'media',
    icon: 'T',
    label: 'Current Date & Time',
    hint: 'YYYY-MM-DD HH:mm',
    snippet: '${datetime}${cursor}',
    keywords: ['datetime', 'time', 'timestamp', 'now', 'clock', 'shijian', 'riqishijian', 'shijianchuo', 'sj'],
  },
  {
    id: 'mermaid',
    category: 'media',
    icon: '◇',
    label: 'Mermaid diagram',
    hint: 'flowchart',
    snippet:
      '```mermaid\nflowchart TD\n  A[${cursor}] --> B[End]\n```',
    keywords: ['mermaid', 'diagram', 'flowchart', 'graph', 'liuchengtu', 'tubiao', 'lct'],
  },
  {
    id: 'whiteboard',
    category: 'media',
    icon: '✎',
    label: 'Whiteboard',
    hint: 'tldraw board',
    snippet: '```tldraw id="${uuid}" height="520" width=""\n{}\n```\n${cursor}',
    keywords: ['whiteboard', 'tldraw', 'board', 'draw', 'canvas', 'sketch', 'diagram', 'baiban', 'huaban', 'bb'],
  },

  // -------- Quick Templates --------
  {
    id: 'meeting_block',
    category: 'templates',
    icon: '≡',
    label: 'Meeting Agenda Block',
    hint: 'Agenda & tasks',
    snippet:
      '## Meeting Notes (${date})\n\n' +
      '- **Topic**: ${cursor}\n' +
      '- **Attendees**: \n\n' +
      '### Agenda\n' +
      '- \n\n' +
      '### Action Items\n' +
      '- [ ] ',
    keywords: ['meeting', 'minutes', 'agenda', 'template', 'notes', 'huiyi', 'huiyijiyao', 'moban', 'hy'],
  },
  {
    id: 'frontmatter',
    category: 'templates',
    icon: '⊟',
    label: 'Front matter',
    hint: '--- yaml ---',
    snippet: '---\ntitle: ${cursor}\n---\n',
    keywords: ['frontmatter', 'yaml', 'meta', 'header', 'yuanshuju', 'shuxing'],
  },

  // -------- Inline Styles --------
  {
    id: 'highlight',
    category: 'inline',
    icon: '==',
    label: 'Highlight',
    hint: '==text==',
    snippet: '==${selection}==',
    keywords: ['highlight', 'mark', 'marker', 'yellow', 'gaoliang', 'yingguang', 'gl'],
  },
  {
    id: 'bold',
    category: 'inline',
    icon: 'B',
    label: 'Bold',
    hint: '**text**',
    snippet: '**${selection}**',
    keywords: ['bold', 'strong', 'emphasis', 'jiacu', 'cuti', 'jc'],
  },
  {
    id: 'italic',
    category: 'inline',
    icon: 'I',
    label: 'Italic',
    hint: '*text*',
    snippet: '*${selection}*',
    keywords: ['italic', 'em', 'emphasis', 'xieti', 'xt'],
  },
  {
    id: 'strikethrough',
    category: 'inline',
    icon: 'S',
    label: 'Strikethrough',
    hint: '~~text~~',
    snippet: '~~${selection}~~',
    keywords: ['strikethrough', 'strike', 'del', 'shanchuxian', 'scx'],
  },
  {
    id: 'inline_code',
    category: 'inline',
    icon: '`',
    label: 'Inline code',
    hint: '`code`',
    snippet: '`${selection}`',
    keywords: ['inline', 'code', 'mono', 'tt', 'hangneidaima', 'daima'],
  },
  {
    id: 'math_inline',
    category: 'inline',
    icon: '∫',
    label: 'Inline math',
    hint: '$x$',
    snippet: '$${cursor}$',
    keywords: ['math', 'latex', 'inline', 'equation', 'tex', 'gongshi', 'hangneigongshi'],
  },
];

// ---------------------------------------------------------------------------
// Snippet expansion
// ---------------------------------------------------------------------------

export interface ExpandedSnippet {
  /** Final text to insert. */
  text: string;
  /** Offset (within `text`) where the cursor should land after insert. */
  cursorOffset: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocalDate(now: Date): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function formatLocalTime(now: Date): string {
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

/**
 * Expand a snippet template against the current selection and timestamp.
 *
 *   - `${date}`      → `YYYY-MM-DD` (local date)
 *   - `${time}`      → `HH:mm` (local time)
 *   - `${datetime}`  → `YYYY-MM-DD HH:mm`
 *   - `${uuid}`      → fresh unique whiteboard board id
 *   - `${selection}` → the selection text (empty string if none).
 *   - `${cursor}`    → empty string; its index becomes the final cursor
 *                      position. If there's selection text and no
 *                      explicit `${cursor}`, the cursor lands at the
 *                      end of the inserted text.
 *
 * Selection-only snippets (`**${selection}**`, `==${selection}==`) get an
 * automatic `${cursor}` placeholder if no selection: the caret lands inside
 * the wrappers, ready for typing.
 */
export function expandSnippet(
  snippet: string,
  selection: string,
  now: Date = new Date(),
): ExpandedSnippet {
  const SELECTION_TOKEN = '${selection}';
  const CURSOR_TOKEN = '${cursor}';
  const UUID_TOKEN = '${uuid}';
  const DATE_TOKEN = '${date}';
  const TIME_TOKEN = '${time}';
  const DATETIME_TOKEN = '${datetime}';

  let template = snippet;

  // Expand dynamic date / time tokens first so cursor offset calculation
  // reflects the real expanded character length.
  if (
    template.includes(DATE_TOKEN) ||
    template.includes(TIME_TOKEN) ||
    template.includes(DATETIME_TOKEN)
  ) {
    const dateStr = formatLocalDate(now);
    const timeStr = formatLocalTime(now);
    const datetimeStr = `${dateStr} ${timeStr}`;
    if (template.includes(DATETIME_TOKEN)) {
      template = template.split(DATETIME_TOKEN).join(datetimeStr);
    }
    if (template.includes(DATE_TOKEN)) {
      template = template.split(DATE_TOKEN).join(dateStr);
    }
    if (template.includes(TIME_TOKEN)) {
      template = template.split(TIME_TOKEN).join(timeStr);
    }
  }

  // Expand every ${uuid} to a fresh board id (the whiteboard insert path).
  if (template.includes(UUID_TOKEN)) {
    while (template.includes(UUID_TOKEN)) {
      template = template.replace(UUID_TOKEN, newBoardId());
    }
  }

  // If the template uses ${selection} and we have no selection, treat
  // ${selection} like ${cursor} (caret lands where the wrapped text
  // would go).
  if (template.includes(SELECTION_TOKEN)) {
    if (selection.length > 0) {
      template = template.split(SELECTION_TOKEN).join(selection);
    } else {
      const idx = template.indexOf(SELECTION_TOKEN);
      template =
        template.slice(0, idx) +
        CURSOR_TOKEN +
        template.slice(idx + SELECTION_TOKEN.length).split(SELECTION_TOKEN).join('');
    }
  }

  const cursorIdx = template.indexOf(CURSOR_TOKEN);
  if (cursorIdx >= 0) {
    const text = template.slice(0, cursorIdx) + template.slice(cursorIdx + CURSOR_TOKEN.length);
    return { text, cursorOffset: cursorIdx };
  }

  return { text: template, cursorOffset: template.length };
}

// ---------------------------------------------------------------------------
// Filter / fuzzy-match scoring
// ---------------------------------------------------------------------------

interface ScoredBlock {
  block: SlashBlock;
  score: number;
}

/**
 * Filter the catalog against a user query (the substring after `/`).
 *
 * Scoring rules (highest first wins):
 *   - id exact match                    → 1500
 *   - id starts with query              → 1000
 *   - localized label exact match       → 900
 *   - default label exact match         → 800
 *   - localized label starts with query → 700
 *   - keyword exact match (incl pinyin) → 600
 *   - id contains query                 → 500
 *   - any keyword starts with query     → 400
 *   - localized label contains query    → 350
 *   - default label starts with query   → 300
 *   - any keyword contains query        → 200
 *   - default label contains query      → 100
 *   - subsequence match in id / label   → 50
 *
 * Empty query returns the catalog in original order.
 */
export function filterBlocks(
  blocks: SlashBlock[],
  query: string,
  labelFor?: (id: string) => string | undefined,
): SlashBlock[] {
  const q = query.trim().toLowerCase();
  if (!q) return blocks.slice();
  const scored: ScoredBlock[] = [];
  for (const b of blocks) {
    const id = b.id.toLowerCase();
    const label = b.label.toLowerCase();
    const localized = labelFor?.(b.id)?.trim().toLowerCase() ?? '';
    let score = 0;

    if (id === q) score = Math.max(score, 1500);
    else if (id.startsWith(q)) score = Math.max(score, 1000);
    else if (id.includes(q)) score = Math.max(score, 500);

    if (localized) {
      if (localized === q) score = Math.max(score, 900);
      else if (localized.startsWith(q)) score = Math.max(score, 700);
      else if (localized.includes(q)) score = Math.max(score, 350);
    }

    if (label === q) score = Math.max(score, 800);
    else if (label.startsWith(q)) score = Math.max(score, 300);
    else if (label.includes(q)) score = Math.max(score, 100);

    if (b.keywords) {
      for (const kw of b.keywords) {
        const k = kw.toLowerCase();
        if (k === q) score = Math.max(score, 600);
        else if (k.startsWith(q)) score = Math.max(score, 400);
        else if (k.includes(q)) score = Math.max(score, 200);
      }
    }

    if (score === 0 && (isSubsequence(q, id) || (localized !== '' && isSubsequence(q, localized)))) {
      score = 50;
    }

    if (score > 0) scored.push({ block: b, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.block);
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}
