import test from 'node:test';
import assert from 'node:assert/strict';
import { repositoryNoteUrl } from './repository-url';

test('repository links preserve branch, note casing and reserved characters', () => {
  assert.equal(
    repositoryNoteUrl('git@github.com:team/notes.git', 'draft/v2', 'C:\\Vault', 'c:/vault/\u4e2d #1.md'),
    'https://github.com/team/notes/blob/draft/v2/%E4%B8%AD%20%231.md',
  );
  assert.equal(
    repositoryNoteUrl('https://user:pass@gitlab.local:8443/group/sub/notes.git', 'main', '/', '/a.md'),
    'https://gitlab.local:8443/group/sub/notes/-/blob/main/a.md',
  );
  assert.equal(repositoryNoteUrl('https://github.com/team/repo', 'main', '/notes', '/notes-extra/a.md'), null);
});
