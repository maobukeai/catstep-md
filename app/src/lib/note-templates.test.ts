import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTE_TEMPLATES,
  formatTemplateDate,
  getNoteTemplate,
  type NoteTemplateId,
} from './note-templates';

const EXPECTED_IDS: NoteTemplateId[] = ['meeting', 'spec', 'reading', 'weekly', 'article'];
const FIXED_DATE = new Date(2026, 11, 4, 9, 30, 0); // 2026-12-04 (ISO week 2026-W49)

test('exports all 5 built-in templates with i18n keys and lookup helper', () => {
  assert.deepEqual(
    NOTE_TEMPLATES.map((t) => t.id),
    EXPECTED_IDS,
  );
  for (const id of EXPECTED_IDS) {
    const tpl = getNoteTemplate(id);
    assert.ok(tpl, `expected template ${id}`);
    assert.equal(tpl.icon, '');
    assert.equal(tpl.labelKey, `templates.${id}`);
    assert.equal(tpl.descKey, `templates.${id}Desc`);
    assert.equal(tpl.buildFileName(FIXED_DATE), `${tpl.fileStem}-2026-12-04.md`);
  }
  assert.equal(getNoteTemplate('unknown-template'), undefined);
});

test('formatTemplateDate zero-pads single-digit months and days', () => {
  assert.equal(formatTemplateDate(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(formatTemplateDate(FIXED_DATE), '2026-12-04');
});

test('every template generates structured Markdown in both zh and en with date substitution', () => {
  for (const tpl of NOTE_TEMPLATES) {
    for (const lang of ['zh', 'en'] as const) {
      const content = tpl.buildContent(lang, FIXED_DATE);
      assert.ok(content.startsWith('---\n'), `${tpl.id} (${lang}) should include YAML frontmatter`);
      assert.ok(content.includes('date: 2026-12-04'), `${tpl.id} (${lang}) should fill ISO date in frontmatter`);
      assert.ok(content.includes('2026-12-04'), `${tpl.id} (${lang}) should substitute date in body`);
      assert.match(content, /^# /m, `${tpl.id} (${lang}) should include an H1 heading`);
      assert.match(content, /^> \[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/m, `${tpl.id} (${lang}) should include a GitHub callout`);
      assert.match(content, /^- \[ \] /m, `${tpl.id} (${lang}) should include task checkboxes`);
      assert.match(content, /^\| --- \|/m, `${tpl.id} (${lang}) should include a Markdown table`);
    }

    const zh = tpl.buildContent('zh', FIXED_DATE);
    const en = tpl.buildContent('en', FIXED_DATE);
    assert.notEqual(zh, en, `${tpl.id} zh and en content should differ`);
    assert.match(zh, /[\u4e00-\u9fff]/, `${tpl.id} zh content should contain Chinese`);
    assert.doesNotMatch(en, /[\u4e00-\u9fff]/, `${tpl.id} en content should not contain CJK characters`);
  }
});

test('weekly template includes ISO week number for given date', () => {
  const weekly = getNoteTemplate('weekly');
  assert.ok(weekly);
  assert.ok(weekly.buildContent('zh', FIXED_DATE).includes('2026-W49'));
  assert.ok(weekly.buildContent('en', FIXED_DATE).includes('2026-W49'));
});
