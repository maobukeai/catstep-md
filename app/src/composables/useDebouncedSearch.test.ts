import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, ref } from 'vue';
import { useDebouncedSearch } from './useDebouncedSearch.ts';

test('changing a search invalidates its result immediately, even while the next request is debounced', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const query = ref('old');
  const replies = new Map<string, (value: string) => void>();
  const scope = effectScope();
  const search = scope.run(() => useDebouncedSearch(() => {
    const key = query.value;
    return key ? () => new Promise<string>((resolve) => replies.set(key, resolve)) : null;
  }))!;
  t.after(() => scope.stop());

  t.mock.timers.tick(220);
  query.value = 'new';
  replies.get('old')!('stale result');
  await Promise.resolve();
  assert.equal(search.result.value, null);
  assert.equal(search.loading.value, true);

  t.mock.timers.tick(220);
  replies.get('new')!('current result');
  await Promise.resolve();
  assert.equal(search.result.value, 'current result');
  assert.equal(search.loading.value, false);

  search.refresh();
  assert.equal(search.result.value, null);
  t.mock.timers.tick(220);
  query.value = '';
  replies.get('new')!('cleared result');
  await Promise.resolve();
  assert.equal(search.result.value, null);
  assert.equal(search.loading.value, false);

  query.value = 'closing';
  scope.stop();
  t.mock.timers.tick(220);
  assert.equal(replies.has('closing'), false);
});
