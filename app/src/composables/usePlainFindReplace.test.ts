import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, ref } from 'vue';
import { usePlainFindReplace } from './usePlainFindReplace.ts';

test('replace-all uses the current document after text changes with find open', () => {
  const plainText = ref('match after match');
  const scope = effectScope();
  const find = scope.run(() => usePlainFindReplace({
    plainText, plainSelectionText: () => '', plainCaret: () => 0,
    recordPlainHistory() {}, selectPlainRange() {}, emitMobileFindStats() {},
    applyPlainContent(value) { plainText.value = value; },
  }))!;
  find.plainFindOpen.value = true;
  find.plainFindQuery.value = 'match';
  find.plainReplaceValue.value = 'X';
  find.runPlainSearch();
  plainText.value = 'prefix match';
  find.replacePlainAll();
  assert.equal(plainText.value, 'prefix X');
  scope.stop();
});

test('replacePlainCurrent advances past overlapping replacement without looping', async () => {
  const plainText = ref('a b a');
  const scope = effectScope();
  const find = scope.run(() => usePlainFindReplace({
    plainText, plainSelectionText: () => '', plainCaret: () => 0,
    recordPlainHistory() {}, selectPlainRange() {}, emitMobileFindStats() {},
    applyPlainContent(value) { plainText.value = value; },
  }))!;
  find.plainFindOpen.value = true;
  find.plainFindQuery.value = 'a';
  find.plainReplaceValue.value = 'aa';
  find.runPlainSearch();
  find.plainMatchIndex.value = 0;
  find.replacePlainCurrent();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(plainText.value, 'aa b a');
  assert.equal(find.plainMatches.value[find.plainMatchIndex.value].start, 5);
  scope.stop();
});

test('mobile find search respects caseSensitive flag and emits accurate stats', () => {
  const plainText = ref('Alpha alpha ALPHA beta');
  const statsLog: Array<{ total: number; index: number; query: string }> = [];
  const scope = effectScope();
  const find = scope.run(() => usePlainFindReplace({
    plainText,
    plainSelectionText: () => '',
    plainCaret: () => 0,
    recordPlainHistory() {},
    selectPlainRange() {},
    emitMobileFindStats(total, zeroBasedIndex, query) {
      statsLog.push({ total, index: zeroBasedIndex, query });
    },
    applyPlainContent(value) { plainText.value = value; },
  }))!;

  find.handleMobileFindActionPlain('search', 'alpha', { caseSensitive: false });
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 3, index: 0, query: 'alpha' });

  find.handleMobileFindActionPlain('search', 'alpha', { caseSensitive: true });
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 1, index: 0, query: 'alpha' });
  assert.equal(find.plainMatches.value[0].start, 6);

  find.handleMobileFindActionPlain('search', 'ALPHA', { caseSensitive: true });
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 1, index: 0, query: 'ALPHA' });
  assert.equal(find.plainMatches.value[0].start, 12);

  find.handleMobileFindActionPlain('close');
  scope.stop();
});

test('mobile find replace updates current match, records history, and advances stats immediately', () => {
  const plainText = ref('cat dog cat bird cat');
  const statsLog: Array<{ total: number; index: number; query: string }> = [];
  const selectedRanges: Array<[number, number]> = [];
  let historyCount = 0;
  const scope = effectScope();
  const find = scope.run(() => usePlainFindReplace({
    plainText,
    plainSelectionText: () => '',
    plainCaret: () => 0,
    recordPlainHistory() { historyCount++; },
    selectPlainRange(start, end) { selectedRanges.push([start, end]); },
    emitMobileFindStats(total, zeroBasedIndex, query) {
      statsLog.push({ total, index: zeroBasedIndex, query });
    },
    applyPlainContent(value) { plainText.value = value; },
  }))!;

  find.handleMobileFindActionPlain('search', 'cat', { caseSensitive: false });
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 3, index: 0, query: 'cat' });

  // Move to second match and replace it with overlapping text ("catfish")
  find.handleMobileFindActionPlain('next');
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 3, index: 1, query: 'cat' });

  find.handleMobileFindActionPlain('replace', 'cat', { replace: 'catfish', caseSensitive: false });
  assert.equal(plainText.value, 'cat dog catfish bird cat');
  assert.equal(historyCount, 1);
  // Still 3 occurrences of "cat", and active index advances past the replaced "catfish" to the 3rd match
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 3, index: 2, query: 'cat' });
  assert.deepEqual(selectedRanges[selectedRanges.length - 1], [21, 24]);

  // Replace with non-matching string removes it from remaining matches
  find.handleMobileFindActionPlain('replace', 'cat', { replace: 'fox', caseSensitive: false });
  assert.equal(plainText.value, 'cat dog catfish bird fox');
  assert.equal(historyCount, 2);
  // Wraps to first remaining match (index 0)
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 2, index: 0, query: 'cat' });

  scope.stop();
});

test('mobile find replaceAll respects case sensitivity, records history once, and emits updated stats', () => {
  const plainText = ref('Note note NOTE note');
  const statsLog: Array<{ total: number; index: number; query: string }> = [];
  let historyCount = 0;
  let lastCaret = 0;
  const scope = effectScope();
  const find = scope.run(() => usePlainFindReplace({
    plainText,
    plainSelectionText: () => '',
    plainCaret: () => 10,
    recordPlainHistory() { historyCount++; },
    selectPlainRange() {},
    emitMobileFindStats(total, zeroBasedIndex, query) {
      statsLog.push({ total, index: zeroBasedIndex, query });
    },
    applyPlainContent(value, caret) {
      plainText.value = value;
      lastCaret = caret;
    },
  }))!;

  find.handleMobileFindActionPlain('search', 'note', { caseSensitive: true });
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 2, index: 1, query: 'note' });

  find.handleMobileFindActionPlain('replaceAll', 'note', { replace: 'memo', caseSensitive: true });
  assert.equal(plainText.value, 'Note memo NOTE memo');
  assert.equal(historyCount, 1);
  assert.equal(lastCaret, 10);
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 0, index: 0, query: 'note' });

  // Case-insensitive replaceAll replaces remaining "Note" and "NOTE"
  find.handleMobileFindActionPlain('replaceAll', 'note', { replace: 'doc', caseSensitive: false });
  assert.equal(plainText.value, 'doc memo doc memo');
  assert.equal(historyCount, 2);
  assert.deepEqual(statsLog[statsLog.length - 1], { total: 0, index: 0, query: 'note' });

  scope.stop();
});
