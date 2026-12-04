import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SLASH_BLOCKS,
  SLASH_CATEGORY_ORDER,
  SLASH_CATEGORY_I18N_KEYS,
  SLASH_CATEGORY_FALLBACK_LABELS,
  expandSnippet,
  filterBlocks,
  type SlashCategory,
} from './slash-blocks.ts';

const LEGACY_BLOCK_IDS = [
  'h1',
  'h2',
  'h3',
  'bullet',
  'numbered',
  'todo',
  'code',
  'quote',
  'divider',
  'table',
  'math_block',
  'math_inline',
  'mermaid',
  'whiteboard',
  'link',
  'image',
  'bold',
  'italic',
  'strikethrough',
  'inline_code',
  'frontmatter',
];

const NEW_BLOCK_IDS = [
  'callout_note',
  'callout_tip',
  'callout_important',
  'callout_warning',
  'callout_caution',
  'details',
  'highlight',
  'wikilink',
  'footnote',
  'date',
  'datetime',
  'meeting_block',
];

test('SLASH_BLOCKS preserves all legacy blocks, adds 12+ new blocks, and assigns valid categories', () => {
  assert.ok(SLASH_BLOCKS.length >= 31, `expected >= 31 blocks, got ${SLASH_BLOCKS.length}`);

  const ids = SLASH_BLOCKS.map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length, 'all block ids must be unique');

  const validCats = new Set<SlashCategory>(SLASH_CATEGORY_ORDER);
  const emojiPattern = /\p{Extended_Pictographic}/u;
  for (const block of SLASH_BLOCKS) {
    assert.ok(validCats.has(block.category), `invalid category on ${block.id}: ${block.category}`);
    assert.ok(block.icon.length > 0 && block.icon.length <= 3, `compact icon required on ${block.id}`);
    assert.ok(!emojiPattern.test(block.icon), `icon on ${block.id} must be monochrome glyph, got "${block.icon}"`);
    assert.ok(block.label.length > 0, `label required on ${block.id}`);
    assert.ok(block.snippet.length > 0, `snippet required on ${block.id}`);
  }

  const byId = new Map(SLASH_BLOCKS.map((b) => [b.id, b]));
  assert.equal(byId.get('callout_note')?.icon, 'i');
  assert.equal(byId.get('callout_tip')?.icon, '*');
  assert.equal(byId.get('callout_important')?.icon, '!');
  assert.equal(byId.get('callout_warning')?.icon, '?');
  assert.equal(byId.get('callout_caution')?.icon, '×');

  for (const id of [...LEGACY_BLOCK_IDS, ...NEW_BLOCK_IDS]) {
    assert.ok(ids.includes(id), `missing expected block id: ${id}`);
  }

  for (const cat of SLASH_CATEGORY_ORDER) {
    assert.ok(SLASH_CATEGORY_I18N_KEYS[cat], `missing i18n key for category ${cat}`);
    assert.ok(SLASH_CATEGORY_FALLBACK_LABELS[cat], `missing fallback label for category ${cat}`);
    assert.ok(
      SLASH_BLOCKS.some((b) => b.category === cat),
      `category ${cat} should have at least one block`,
    );
  }
});

test('expandSnippet stays backward-compatible with 2 args for selection and cursor', () => {
  const boldEmpty = expandSnippet('**${selection}**', '');
  assert.equal(boldEmpty.text, '****');
  assert.equal(boldEmpty.cursorOffset, 2);

  const boldSelected = expandSnippet('**${selection}**', 'hello');
  assert.equal(boldSelected.text, '**hello**');
  assert.equal(boldSelected.cursorOffset, 9);

  const hlEmpty = expandSnippet('==${selection}==', '');
  assert.equal(hlEmpty.text, '====');
  assert.equal(hlEmpty.cursorOffset, 2);

  const hlSelected = expandSnippet('==${selection}==', 'key');
  assert.equal(hlSelected.text, '==key==');
  assert.equal(hlSelected.cursorOffset, 7);

  const wikiEmpty = expandSnippet('[[${selection}]]', '');
  assert.equal(wikiEmpty.text, '[[]]');
  assert.equal(wikiEmpty.cursorOffset, 2);
});

test('expandSnippet expands ${date}, ${time}, and ${datetime} with local padding', () => {
  const fixed = new Date(2026, 3, 5, 8, 7, 42); // 2026-04-05 08:07

  const dateRes = expandSnippet('${date}${cursor}', '', fixed);
  assert.equal(dateRes.text, '2026-04-05');
  assert.equal(dateRes.cursorOffset, 10);

  const timeRes = expandSnippet('At ${time}: ${cursor}', '', fixed);
  assert.equal(timeRes.text, 'At 08:07: ');
  assert.equal(timeRes.cursorOffset, 10);

  const dtRes = expandSnippet('${datetime}${cursor}', '', fixed);
  assert.equal(dtRes.text, '2026-04-05 08:07');
  assert.equal(dtRes.cursorOffset, 16);

  const multiRes = expandSnippet('${date} / ${date} (${time})', '', fixed);
  assert.equal(multiRes.text, '2026-04-05 / 2026-04-05 (08:07)');
  assert.equal(multiRes.cursorOffset, multiRes.text.length);
});

test('expandSnippet expands callouts, details, footnote, and meeting_block cleanly', () => {
  const byId = new Map(SLASH_BLOCKS.map((b) => [b.id, b]));
  const fixed = new Date(2026, 11, 4, 14, 30); // 2026-12-04 14:30

  const calloutExpectations: Array<[string, string]> = [
    ['callout_note', '> [!NOTE]\n> '],
    ['callout_tip', '> [!TIP]\n> '],
    ['callout_important', '> [!IMPORTANT]\n> '],
    ['callout_warning', '> [!WARNING]\n> '],
    ['callout_caution', '> [!CAUTION]\n> '],
  ];
  for (const [id, expected] of calloutExpectations) {
    const block = byId.get(id)!;
    assert.equal(block.category, 'callouts');
    const expanded = expandSnippet(block.snippet, '', fixed);
    assert.equal(expanded.text, expected);
    assert.equal(expanded.cursorOffset, expected.length);
  }

  const details = expandSnippet(byId.get('details')!.snippet, '', fixed);
  assert.ok(details.text.startsWith('<details>\n<summary></summary>'));
  assert.equal(details.cursorOffset, '<details>\n<summary>'.length);

  const footnote = expandSnippet(byId.get('footnote')!.snippet, '', fixed);
  assert.equal(footnote.text, '[^1]\n\n[^1]: ');
  assert.equal(footnote.cursorOffset, footnote.text.length);

  const meeting = expandSnippet(byId.get('meeting_block')!.snippet, '', fixed);
  assert.ok(meeting.text.includes('2026-12-04'));
  assert.ok(meeting.text.includes('- [ ]'));
  assert.equal(meeting.text.slice(0, meeting.cursorOffset).endsWith('**Topic**: '), true);
});

test('filterBlocks supports empty query, English ids, and Pinyin keywords with deterministic ranking', () => {
  assert.deepEqual(
    filterBlocks(SLASH_BLOCKS, '').map((b) => b.id),
    SLASH_BLOCKS.map((b) => b.id),
  );
  assert.deepEqual(
    filterBlocks(SLASH_BLOCKS, '   ').map((b) => b.id),
    SLASH_BLOCKS.map((b) => b.id),
  );

  const pinyinExpectations: Array<[string, string]> = [
    ['tishi', 'callout_tip'],
    ['jiqiao', 'callout_tip'],
    ['zhongyao', 'callout_important'],
    ['jinggao', 'callout_warning'],
    ['weixian', 'callout_caution'],
    ['zhedie', 'details'],
    ['gaoliang', 'highlight'],
    ['shuanglian', 'wikilink'],
    ['jiaozhu', 'footnote'],
    ['riqi', 'date'],
    ['shijian', 'datetime'],
    ['huiyi', 'meeting_block'],
    ['biaoge', 'table'],
    ['daima', 'code'],
    ['daiban', 'todo'],
    ['liuchengtu', 'mermaid'],
  ];

  for (const [query, expectedTopId] of pinyinExpectations) {
    const res = filterBlocks(SLASH_BLOCKS, query);
    assert.ok(res.length > 0, `expected results for pinyin query "${query}"`);
    assert.equal(
      res[0].id,
      expectedTopId,
      `expected "${query}" to rank "${expectedTopId}" first, got "${res[0].id}"`,
    );
  }

  // Exact id beats prefix / keyword matches.
  assert.equal(filterBlocks(SLASH_BLOCKS, 'h1')[0].id, 'h1');
  assert.equal(filterBlocks(SLASH_BLOCKS, 'date')[0].id, 'date');
  assert.equal(filterBlocks(SLASH_BLOCKS, 'datetime')[0].id, 'datetime');
});

test('filterBlocks matches localized Chinese labels via labelFor callback', () => {
  // Use unicode escapes so test source stays ASCII-clean under the CJK literal gate.
  const ZH_NOTE = '\u63d0\u793a\u6846 (Note)';
  const ZH_TIP = '\u6280\u5de7\u6846 (Tip)';
  const ZH_HIGHLIGHT = '\u8367\u5149\u9ad8\u4eae';
  const ZH_MEETING = '\u4f1a\u8bae\u8bae\u7a0b\u6a21\u5757';
  const ZH_DATE = '\u4eca\u65e5\u65e5\u671f';

  const zhLabels: Record<string, string> = {
    callout_note: ZH_NOTE,
    callout_tip: ZH_TIP,
    highlight: ZH_HIGHLIGHT,
    meeting_block: ZH_MEETING,
    date: ZH_DATE,
  };
  const labelFor = (id: string) => zhLabels[id];

  // Query: "\u63d0\u793a" (ti shi) -> hits callout_note via localized label prefix
  const noteHits = filterBlocks(SLASH_BLOCKS, '\u63d0\u793a', labelFor);
  assert.equal(noteHits[0]?.id, 'callout_note');

  // Query: "\u6280\u5de7" (ji qiao) -> hits callout_tip
  const tipHits = filterBlocks(SLASH_BLOCKS, '\u6280\u5de7', labelFor);
  assert.equal(tipHits[0]?.id, 'callout_tip');

  // Query: "\u9ad8\u4eae" (gao liang) -> hits highlight
  const hlHits = filterBlocks(SLASH_BLOCKS, '\u9ad8\u4eae', labelFor);
  assert.equal(hlHits[0]?.id, 'highlight');

  // Query: "\u4f1a\u8bae" (hui yi) -> hits meeting_block
  const meetingHits = filterBlocks(SLASH_BLOCKS, '\u4f1a\u8bae', labelFor);
  assert.equal(meetingHits[0]?.id, 'meeting_block');

  // Query: "\u65e5\u671f" (ri qi) -> hits date
  const dateHits = filterBlocks(SLASH_BLOCKS, '\u65e5\u671f', labelFor);
  assert.equal(dateHits[0]?.id, 'date');
});
