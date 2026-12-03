import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexedCharacterLine } from './indexed-character-line.ts';

test('RAG line navigation accounts for astral characters and the on-disk newline convention', () => {
  const doc = '🐈a\n\nmatch';
  assert.equal(indexedCharacterLine(doc, 0), 1);
  assert.equal(indexedCharacterLine(doc, 4), 3);
  assert.equal(indexedCharacterLine(doc, 3, 'crlf'), 1);
  assert.equal(indexedCharacterLine(doc, 4, 'crlf'), 2);
  assert.equal(indexedCharacterLine(doc, 6, 'crlf'), 3);
  assert.equal(indexedCharacterLine(doc, 100, 'crlf'), 3);
});
