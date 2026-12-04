import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cjkWordCount, formatCjkSpacing, proofreadCjkText } from './chinese';

// Helper strings built with Unicode escapes so check-cjk.mjs stays clean without allowlist edits.
// 使用Markdown写100篇笔记
const MIXED_IN = '\u4f7f\u7528Markdown\u5199100\u7bc7\u7b14\u8bb0';
// 使用 Markdown 写 100 篇笔记
const MIXED_OUT = '\u4f7f\u7528 Markdown \u5199 100 \u7bc7\u7b14\u8bb0';
// 中文
const ZH_WORD = '\u4e2d\u6587';
// 笔记
const ZH_NOTE = '\u7b14\u8bb0';
// 文档
const ZH_DOC = '\u6587\u6863';
// 查看
const ZH_VIEW = '\u67e5\u770b';
// 图片
const ZH_IMG = '\u56fe\u7247';
// 正文
const ZH_BODY = '\u6b63\u6587';
// 参见
const ZH_SEE = '\u53c2\u89c1';
// 别名
const ZH_ALIAS = '\u522b\u540d';
// 公式
const ZH_MATH = '\u516c\u5f0f';
// 参考
const ZH_REF = '\u53c2\u8003';
// 你好世界
const ZH_HELLO = '\u4f60\u597d\u4e16\u754c';
// 日本語テスト (Japanese Kanji + Katakana)
const JA_WORD = '\u65e5\u672c\u8a9e\u30c6\u30b9\u30c8';
// 한글 (Korean Hangul)
const KO_WORD = '\ud55c\uae00';
// 全角标点：，。！？
const ZH_COMMA = '\uff0c';
const ZH_PERIOD = '\u3002';

test('formatCjkSpacing inserts single spaces between CJK and ASCII letters/digits', () => {
  assert.equal(formatCjkSpacing(MIXED_IN), MIXED_OUT);
  assert.equal(formatCjkSpacing(`Hello${ZH_WORD}123${ZH_NOTE}`), `Hello ${ZH_WORD} 123 ${ZH_NOTE}`);
  assert.equal(formatCjkSpacing(`${JA_WORD}2026${KO_WORD}v2`), `${JA_WORD} 2026 ${KO_WORD} v2`);
  // CJK punctuation should not get spaces around ASCII
  assert.equal(
    formatCjkSpacing(`${ZH_WORD}${ZH_COMMA}Markdown${ZH_PERIOD}`),
    `${ZH_WORD}${ZH_COMMA}Markdown${ZH_PERIOD}`,
  );
});

test('formatCjkSpacing is idempotent and handles empty strings', () => {
  assert.equal(formatCjkSpacing(''), '');
  const once = formatCjkSpacing(MIXED_IN);
  const twice = formatCjkSpacing(once);
  assert.equal(twice, once);
  assert.equal(formatCjkSpacing(MIXED_OUT), MIXED_OUT);
});

test('formatCjkSpacing skips YAML frontmatter at top of document', () => {
  const input = [
    '---',
    `title: ${MIXED_IN}`,
    `tags: [${ZH_NOTE}1, test2]`,
    '---',
    `${ZH_BODY}${MIXED_IN}`,
  ].join('\n');
  const expected = [
    '---',
    `title: ${MIXED_IN}`,
    `tags: [${ZH_NOTE}1, test2]`,
    '---',
    `${ZH_BODY}${MIXED_OUT}`,
  ].join('\n');
  assert.equal(formatCjkSpacing(input), expected);

  // A lone horizontal rule without a closing delimiter is not frontmatter
  const hrDoc = `---\n${MIXED_IN}`;
  assert.equal(formatCjkSpacing(hrDoc), `---\n${MIXED_OUT}`);
});

test('formatCjkSpacing preserves fenced code blocks (backticks and tildes)', () => {
  const input = [
    MIXED_IN,
    '```ts',
    `const msg = "${MIXED_IN}";`,
    '```',
    '~~~python',
    `x = "${ZH_WORD}123"`,
    '~~~',
    MIXED_IN,
  ].join('\n');
  const expected = [
    MIXED_OUT,
    '```ts',
    `const msg = "${MIXED_IN}";`,
    '```',
    '~~~python',
    `x = "${ZH_WORD}123"`,
    '~~~',
    MIXED_OUT,
  ].join('\n');
  assert.equal(formatCjkSpacing(input), expected);
});

test('formatCjkSpacing preserves inline code spans while formatting surrounding text', () => {
  const input = `${MIXED_IN} \`const x = "${ZH_WORD}123"\` ${ZH_DOC}v2 \`\`a \` ${ZH_NOTE}9\`\``;
  const expected = `${MIXED_OUT} \`const x = "${ZH_WORD}123"\` ${ZH_DOC} v2 \`\`a \` ${ZH_NOTE}9\`\``;
  assert.equal(formatCjkSpacing(input), expected);
});

test('formatCjkSpacing formats Markdown link/image labels without touching URLs', () => {
  const linkUrl = `https://example.com/${ZH_WORD}1/doc2_(${ZH_NOTE}3)`;
  const imgUrl = `assets/${ZH_IMG}123.png`;
  const input = `${ZH_VIEW}[${MIXED_IN}](${linkUrl}) ![${ZH_IMG}A1](${imgUrl})`;
  const expected = `${ZH_VIEW}[${MIXED_OUT}](${linkUrl}) ![${ZH_IMG} A1](${imgUrl})`;
  assert.equal(formatCjkSpacing(input), expected);

  // Reference link definitions remain untouched
  const refDef = `[ref1]: https://example.com/${ZH_WORD}123`;
  assert.equal(formatCjkSpacing(refDef), refDef);
});

test('formatCjkSpacing preserves bare URLs, autolinks, and wikilinks', () => {
  const bareUrl = `https://zh.wikipedia.org/wiki/${ZH_WORD}123`;
  const input = `${ZH_REF} ${bareUrl} <https://a.b/${ZH_NOTE}1> ${ZH_SEE}[[${ZH_NOTE}1Name|${ZH_ALIAS}2]] ![[${ZH_IMG}9.png]]`;
  assert.equal(formatCjkSpacing(input), input);
});

test('formatCjkSpacing preserves inline and display LaTeX math', () => {
  const inline = `${ZH_MATH}1: $x_1 + ${ZH_WORD}2 = 3$ ${ZH_DOC}v1`;
  const inlineExpected = `${ZH_MATH} 1: $x_1 + ${ZH_WORD}2 = 3$ ${ZH_DOC} v1`;
  assert.equal(formatCjkSpacing(inline), inlineExpected);

  const block = [
    MIXED_IN,
    '$$',
    `\\text{${ZH_WORD}123} + x^2`,
    '$$',
    `$$\\text{${ZH_NOTE}9}$$ ${MIXED_IN}`,
  ].join('\n');
  const blockExpected = [
    MIXED_OUT,
    '$$',
    `\\text{${ZH_WORD}123} + x^2`,
    '$$',
    `$$\\text{${ZH_NOTE}9}$$ ${MIXED_OUT}`,
  ].join('\n');
  assert.equal(formatCjkSpacing(block), blockExpected);
});

test('formatCjkSpacing preserves CRLF line endings and HTML tags', () => {
  const input = `<u>${MIXED_IN}</u>\r\n<a href="${ZH_DOC}1.html">${ZH_VIEW}v2</a>`;
  const expected = `<u>${MIXED_OUT}</u>\r\n<a href="${ZH_DOC}1.html">${ZH_VIEW} v2</a>`;
  assert.equal(formatCjkSpacing(input), expected);
});

test('cjkWordCount counts CJK characters, ASCII words, and totals accurately', () => {
  assert.deepEqual(cjkWordCount(''), {
    cjk: 0,
    asciiWords: 0,
    total: 0,
    chars: 0,
    withSpaces: 0,
  });

  const mixed = cjkWordCount(`${ZH_HELLO} hello world 2026!`);
  assert.equal(mixed.cjk, 4);
  assert.equal(mixed.asciiWords, 3);
  assert.equal(mixed.total, 7);

  const multiScript = cjkWordCount(`${JA_WORD} ${KO_WORD} test`);
  assert.equal(multiScript.cjk, 8);
  assert.equal(multiScript.asciiWords, 1);
  assert.equal(multiScript.total, 9);
});

// ---------------------------------------------------------------------------
// proofreadCjkText accuracy & performance tests
// ---------------------------------------------------------------------------

test('proofreadCjkText detects all 6 categories with exact UTF-8 byte offsets', () => {
  assert.deepEqual(proofreadCjkText(''), []);
  assert.deepEqual(proofreadCjkText('Hello, world. How are you? It\'s fine.'), []);

  // 1. Half-width punctuation after Han
  const pIssues = proofreadCjkText(`${ZH_WORD},1`).filter((i) => i.category === 'punct_halfwidth');
  assert.equal(pIssues.length, 1);
  assert.equal(pIssues[0].severity, 'high');
  assert.equal(pIssues[0].col_start, 6); // 2 Han chars = 6 UTF-8 bytes
  assert.equal(pIssues[0].col_end, 7);
  assert.equal(pIssues[0].original, ',');
  assert.equal(pIssues[0].suggestion, ZH_COMMA);

  // 2. Latin quotes wrapping Han
  const qIssues = proofreadCjkText(`"${ZH_WORD}"`).filter((i) => i.category === 'latin_quotes');
  assert.equal(qIssues.length, 1);
  assert.equal(qIssues[0].col_start, 0);
  assert.equal(qIssues[0].col_end, 8);
  assert.equal(qIssues[0].suggestion, `\u201c${ZH_WORD}\u201d`);

  // 3. 的/地/得 misuse (非常的精彩)
  const feichang = '\u975e\u5e38\u7684\u7cbe\u5f69';
  const deIssues = proofreadCjkText(feichang).filter((i) => i.category === 'de_misuse');
  assert.equal(deIssues.length, 1);
  assert.equal(deIssues[0].severity, 'medium');
  assert.equal(deIssues[0].original, '\u7684');
  assert.equal(deIssues[0].suggestion, '\u5730');
  assert.equal(deIssues[0].col_start, 6);
  assert.equal(deIssues[0].col_end, 9);

  // 4. Repeated CJK function chars (的的)
  const repIssues = proofreadCjkText('\u8fd9\u662f\u7684\u7684\u6d4b\u8bd5').filter((i) => i.category === 'repeat');
  assert.equal(repIssues.length, 1);
  assert.equal(repIssues[0].original, '\u7684\u7684');
  assert.equal(repIssues[0].suggestion, '\u7684');

  // 5. CJK <-> Latin/digit spacing
  const spIssues = proofreadCjkText(`${ZH_WORD}abc${ZH_NOTE}`).filter((i) => i.category === 'cjk_latin_space');
  assert.equal(spIssues.length, 2);
  assert.ok(spIssues[0].suggestion.includes('\u202f'));

  // 6. Digit + unit + Han (5GB硬盘)
  const unitIssues = proofreadCjkText('5GB\u786c\u76d8').filter((i) => i.category === 'digit_unit_space');
  assert.equal(unitIssues.length, 1);
  assert.equal(unitIssues[0].original, '5GB\u786c');
  assert.equal(unitIssues[0].suggestion, '5 GB \u786c');
  assert.equal(unitIssues[0].col_start, 0);
  assert.equal(unitIssues[0].col_end, 6); // 3 ASCII + 3 UTF-8 bytes
});

test('proofreadCjkText skips frontmatter, code blocks, inline code, URLs, and LaTeX math', () => {
  const doc = [
    '---',
    `title: "${ZH_WORD}",123`,
    '---',
    '```ts',
    `const s = "${ZH_WORD},abc 5GB\u786c\u76d8";`,
    '```',
    '~~~py',
    `x = "${ZH_NOTE},1"`,
    '~~~',
    `${ZH_VIEW}[${ZH_WORD},1](https://example.com/${ZH_WORD},2_(${ZH_NOTE})) <https://a.b/${ZH_WORD},3> https://x.y/${ZH_NOTE}4`,
    `\`${ZH_WORD},abc\` $${ZH_WORD},1 + x$`,
    '$$',
    `\\text{${ZH_WORD},123}`,
    '$$',
    `${ZH_BODY}\`code\`,${ZH_NOTE}`,
  ].join('\n');

  const issues = proofreadCjkText(doc);
  // Only the comma inside `[中文,1]` should be flagged (plus no cross-span bleed on last line).
  const punct = issues.filter((i) => i.category === 'punct_halfwidth');
  assert.equal(punct.length, 1);
  assert.equal(punct[0].line, 10);
  assert.equal(punct[0].original, ',');
});

test('proofreadCjkText processes 50,000+ CJK chars in under 80ms', () => {
  // ~50,000 chars mixed with Markdown prose, code blocks, URLs, and deliberate issues
  const block = [
    `## ${ZH_DOC}1`,
    `${ZH_HELLO},${ZH_BODY}\u975e\u5e38\u7684\u7cbe\u5f69 "${ZH_WORD}" 5GB\u786c\u76d8 ${ZH_NOTE}abc`,
    `\`\`\`js\nconst code = "${ZH_WORD},123";\n\`\`\``,
    `${ZH_VIEW}[${ZH_NOTE}](https://example.com/${ZH_WORD},9) \`inline${ZH_WORD},1\` $x+${ZH_WORD},2$`,
    '',
  ].join('\n');
  const repeats = Math.ceil(52000 / block.length);
  const bigDoc = block.repeat(repeats);
  assert.ok(bigDoc.length >= 50000);

  // Warmup once for JIT, then measure
  proofreadCjkText(block);
  const t0 = performance.now();
  const issues = proofreadCjkText(bigDoc);
  const elapsedMs = performance.now() - t0;

  assert.ok(issues.length > 0);
  assert.ok(
    elapsedMs < 80,
    `Expected proofreadCjkText on ${bigDoc.length} chars to finish < 80ms, took ${elapsedMs.toFixed(2)}ms`,
  );
});
