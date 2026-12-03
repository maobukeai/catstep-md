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
