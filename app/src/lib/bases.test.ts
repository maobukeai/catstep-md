import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { IndexEntry } from '../stores/workspaceIndex';
import {
  applyFilters,
  applySort,
  filterEntriesByQuery,
  inferColumns,
  serializeBasesToCsv,
  serializeBasesToMarkdown,
  type ColumnDef,
} from './bases';

function makeEntry(overrides: Partial<IndexEntry> & { name: string }): IndexEntry {
  const stem = overrides.stem ?? overrides.name.replace(/\.md$/i, '');
  return {
    path: overrides.path ?? `/vault/${overrides.name}`,
    name: overrides.name,
    stem,
    mtime: overrides.mtime ?? 1733300000000,
    size: overrides.size ?? 128,
    frontmatter: overrides.frontmatter ?? null,
    wikilinks: overrides.wikilinks ?? [],
    tags: overrides.tags ?? [],
    headings: overrides.headings ?? [],
    summary: overrides.summary ?? '',
    title: overrides.title ?? null,
  };
}

const SAMPLE_ENTRIES: IndexEntry[] = [
  makeEntry({
    name: 'Alpha Plan.md',
    path: '/vault/projects/Alpha Plan.md',
    mtime: Date.UTC(2026, 11, 4, 10, 0),
    tags: ['project', 'design'],
    frontmatter: {
      status: 'active',
      priority: 1,
      due: '2026-12-10',
      published: true,
      author: 'Ada Lovelace',
      rareOnlyOnce: 'secret-token',
    },
  }),
  makeEntry({
    name: 'Beta Notes.md',
    path: '/vault/notes/Beta Notes.md',
    mtime: Date.UTC(2026, 11, 2, 8, 30),
    tags: ['reading'],
    frontmatter: {
      status: 'draft',
      priority: 3,
      due: '2026-12-01',
      published: false,
      notes: 'Pipe | and\nmultiline text',
    },
  }),
  makeEntry({
    name: 'Gamma Report.md',
    path: '/vault/archive/Gamma Report.md',
    mtime: Date.UTC(2026, 11, 3, 15, 45),
    tags: ['project', 'finance'],
    frontmatter: {
      status: 'done',
      priority: 2,
      due: '2026-12-05',
      published: true,
      notes: 'Contains "quotes", commas, and\nbreaks',
    },
  }),
  makeEntry({
    name: 'Delta Scratch.md',
    path: '/vault/inbox/Delta Scratch.md',
    mtime: Date.UTC(2026, 11, 1, 9, 0),
    tags: [],
    frontmatter: null,
  }),
];

describe('inferColumns', () => {
  test('always includes builtin columns and promotes keys present in >= 2 entries', () => {
    const cols = inferColumns(SAMPLE_ENTRIES);
    const ids = cols.map((c) => c.id);

    assert.deepEqual(ids.slice(0, 3), ['name', 'mtime', 'tags']);
    assert.ok(ids.includes('fm:status'));
    assert.ok(ids.includes('fm:priority'));
    assert.ok(ids.includes('fm:due'));
    assert.ok(ids.includes('fm:published'));
    assert.ok(ids.includes('fm:notes'));
    // Keys seen only once should not be promoted to columns.
    assert.ok(!ids.includes('fm:author'));
    assert.ok(!ids.includes('fm:rareOnlyOnce'));

    // User columns are alphabetically ordered after builtins.
    const userIds = ids.slice(3);
    assert.deepEqual(userIds, ['fm:due', 'fm:notes', 'fm:priority', 'fm:published', 'fm:status']);
  });

  test('infers column kinds accurately', () => {
    const cols = inferColumns(SAMPLE_ENTRIES);
    const byId = new Map(cols.map((c) => [c.id, c.kind]));

    assert.equal(byId.get('name'), 'text');
    assert.equal(byId.get('mtime'), 'date');
    assert.equal(byId.get('tags'), 'array');
    assert.equal(byId.get('fm:due'), 'date');
    assert.equal(byId.get('fm:priority'), 'number');
    assert.equal(byId.get('fm:published'), 'boolean');
    assert.equal(byId.get('fm:status'), 'text');
  });
});

describe('applyFilters', () => {
  const cols = inferColumns(SAMPLE_ENTRIES);

  test('returns all entries when filter list is empty', () => {
    assert.equal(applyFilters(SAMPLE_ENTRIES, [], cols).length, SAMPLE_ENTRIES.length);
  });

  test('filters by substring, equality, tags, numeric comparisons, and emptiness', () => {
    const byContains = applyFilters(
      SAMPLE_ENTRIES,
      [{ column: 'name', op: 'contains', value: 'beta' }],
      cols,
    );
    assert.deepEqual(
      byContains.map((e) => e.name),
      ['Beta Notes.md'],
    );

    const byTag = applyFilters(
      SAMPLE_ENTRIES,
      [{ column: 'tags', op: 'has-tag', value: ['design', 'finance'] }],
      cols,
    );
    assert.deepEqual(
      byTag.map((e) => e.name),
      ['Alpha Plan.md', 'Gamma Report.md'],
    );

    const byNumberAndBool = applyFilters(
      SAMPLE_ENTRIES,
      [
        { column: 'fm:priority', op: '>', value: 1 },
        { column: 'fm:published', op: 'equals', value: true },
      ],
      cols,
    );
    assert.deepEqual(
      byNumberAndBool.map((e) => e.name),
      ['Gamma Report.md'],
    );

    const byEmpty = applyFilters(
      SAMPLE_ENTRIES,
      [{ column: 'fm:status', op: 'is-empty' }],
      cols,
    );
    assert.deepEqual(
      byEmpty.map((e) => e.name),
      ['Delta Scratch.md'],
    );
  });

  test('handles date comparisons and invalid regex gracefully', () => {
    const afterDue = applyFilters(
      SAMPLE_ENTRIES,
      [{ column: 'fm:due', op: '>', value: '2026-12-03' }],
      cols,
    );
    assert.deepEqual(
      afterDue.map((e) => e.name),
      ['Alpha Plan.md', 'Gamma Report.md'],
    );

    const badRegex = applyFilters(
      SAMPLE_ENTRIES,
      [{ column: 'name', op: 'matches', value: '[unterminated' }],
      cols,
    );
    assert.deepEqual(badRegex, []);
  });
});

describe('applySort', () => {
  const cols = inferColumns(SAMPLE_ENTRIES);

  test('sorts ascending and descending while sinking empty values to the bottom', () => {
    const asc = applySort(SAMPLE_ENTRIES, { column: 'fm:priority', dir: 'asc' }, cols);
    assert.deepEqual(
      asc.map((e) => e.name),
      ['Alpha Plan.md', 'Gamma Report.md', 'Beta Notes.md', 'Delta Scratch.md'],
    );

    const desc = applySort(SAMPLE_ENTRIES, { column: 'fm:priority', dir: 'desc' }, cols);
    assert.deepEqual(
      desc.map((e) => e.name),
      ['Beta Notes.md', 'Gamma Report.md', 'Alpha Plan.md', 'Delta Scratch.md'],
    );

    // Original array is untouched.
    assert.equal(SAMPLE_ENTRIES[0].name, 'Alpha Plan.md');
    assert.equal(SAMPLE_ENTRIES[1].name, 'Beta Notes.md');
  });

  test('sorts by builtin mtime and returns input when sort is null', () => {
    const newestFirst = applySort(SAMPLE_ENTRIES, { column: 'mtime', dir: 'desc' }, cols);
    assert.deepEqual(
      newestFirst.map((e) => e.name),
      ['Alpha Plan.md', 'Gamma Report.md', 'Beta Notes.md', 'Delta Scratch.md'],
    );

    assert.equal(applySort(SAMPLE_ENTRIES, null, cols), SAMPLE_ENTRIES);
  });
});

describe('filterEntriesByQuery', () => {
  const cols = inferColumns(SAMPLE_ENTRIES);

  test('returns all entries for empty or whitespace query', () => {
    assert.equal(filterEntriesByQuery(SAMPLE_ENTRIES, cols, '').length, 4);
    assert.equal(filterEntriesByQuery(SAMPLE_ENTRIES, cols, '   \t  ').length, 4);
  });

  test('matches case-insensitively across name, path, tags, and all frontmatter values', () => {
    // Matches file path segment
    assert.deepEqual(
      filterEntriesByQuery(SAMPLE_ENTRIES, cols, 'ARCHIVE').map((e) => e.name),
      ['Gamma Report.md'],
    );
    // Matches tag
    assert.deepEqual(
      filterEntriesByQuery(SAMPLE_ENTRIES, cols, 'READING').map((e) => e.name),
      ['Beta Notes.md'],
    );
    // Matches frontmatter value that is NOT even an inferred column
    assert.deepEqual(
      filterEntriesByQuery(SAMPLE_ENTRIES, cols, 'Ada Lovelace').map((e) => e.name),
      ['Alpha Plan.md'],
    );
    assert.deepEqual(
      filterEntriesByQuery(SAMPLE_ENTRIES, cols, 'SECRET-TOKEN').map((e) => e.name),
      ['Alpha Plan.md'],
    );
  });

  test('supports multi-token AND queries across different fields', () => {
    const matched = filterEntriesByQuery(SAMPLE_ENTRIES, cols, 'project done finance');
    assert.deepEqual(
      matched.map((e) => e.name),
      ['Gamma Report.md'],
    );

    assert.deepEqual(filterEntriesByQuery(SAMPLE_ENTRIES, cols, 'project reading'), []);
  });
});

describe('serializeBasesToMarkdown', () => {
  const customCols: ColumnDef[] = [
    { id: 'name', label: 'Name', kind: 'text', source: 'builtin' },
    { id: 'fm:priority', label: 'priority', kind: 'number', source: 'frontmatter', fmKey: 'priority' },
    { id: 'fm:notes', label: 'Notes | Raw', kind: 'text', source: 'frontmatter', fmKey: 'notes' },
  ];

  test('serializes GFM table with escaped pipes, flattened newlines, and numeric alignment', () => {
    const md = serializeBasesToMarkdown(SAMPLE_ENTRIES.slice(0, 2), customCols);
    const lines = md.split('\n');
    assert.equal(lines.length, 4);
    assert.equal(lines[0], '| Name | priority | Notes \\| Raw |');
    assert.equal(lines[1], '| --- | ---: | --- |');
    assert.equal(lines[2], '| Alpha Plan.md | 1 |  |');
    assert.equal(lines[3], '| Beta Notes.md | 3 | Pipe \\| and multiline text |');
  });

  test('handles empty rows and empty columns cleanly', () => {
    const emptyRows = serializeBasesToMarkdown([], customCols);
    assert.equal(emptyRows, '| Name | priority | Notes \\| Raw |\n| --- | ---: | --- |');
    assert.equal(serializeBasesToMarkdown(SAMPLE_ENTRIES, []), '');
  });
});

describe('serializeBasesToCsv', () => {
  const customCols: ColumnDef[] = [
    { id: 'name', label: 'Name', kind: 'text', source: 'builtin' },
    { id: 'tags', label: 'Tags', kind: 'array', source: 'builtin' },
    { id: 'fm:notes', label: 'Notes', kind: 'text', source: 'frontmatter', fmKey: 'notes' },
  ];

  test('produces RFC-4180 CSV with CRLF line endings and proper quote escaping', () => {
    const csv = serializeBasesToCsv([SAMPLE_ENTRIES[0], SAMPLE_ENTRIES[2]], customCols);
    const expected = [
      'Name,Tags,Notes',
      'Alpha Plan.md,"project, design",',
      'Gamma Report.md,"project, finance","Contains ""quotes"", commas, and\nbreaks"',
    ].join('\r\n');
    assert.equal(csv, expected);
  });

  test('handles empty rows and empty columns cleanly', () => {
    assert.equal(serializeBasesToCsv([], customCols), 'Name,Tags,Notes');
    assert.equal(serializeBasesToCsv(SAMPLE_ENTRIES, []), '');
  });
});
