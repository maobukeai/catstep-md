import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EditorState } from '@codemirror/state';
import { indentMore, indentLess, history, undo } from '@codemirror/commands';
import { SearchQuery } from '@codemirror/search';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const componentsDir = path.resolve(__dirname, '../components');

function readComponent(name: string): string {
  return fs.readFileSync(path.join(componentsDir, name), 'utf8');
}

test('PaneContent routes markdown and image events to focused pane when paneId is omitted and forwards replaceFrom/replaceTo', () => {
  const src = readComponent('PaneContent.vue');

  const insertBlock = src.slice(
    src.indexOf('function onInsertMarkdownEvent'),
    src.indexOf('function onInsertImagePathEvent'),
  );
  assert.match(insertBlock, /replaceFrom,\s*replaceTo/);
  assert.match(insertBlock, /if\s*\(paneId\s*&&\s*paneId\s*!==\s*props\.paneId\)\s*return;/);
  assert.match(insertBlock, /if\s*\(!paneId\s*&&\s*!isFocused\.value\)\s*return;/);
  assert.match(insertBlock, /insertMarkdown\?\.\(snippet,\s*replaceFrom,\s*replaceTo\)/);

  for (const fnName of [
    'onInsertImagePathEvent',
    'onInsertImageUrlEvent',
    'onUploadLocalImagesEvent',
  ]) {
    const start = src.indexOf(`function ${fnName}`);
    assert.ok(start >= 0, `${fnName} must exist`);
    const slice = src.slice(start, start + 380);
    assert.match(slice, /if\s*\(paneId\s*&&\s*paneId\s*!==\s*props\.paneId\)\s*return;/, `${fnName} paneId check`);
    assert.match(slice, /if\s*\(!paneId\s*&&\s*!isFocused\.value\)\s*return;/, `${fnName} focused fallback`);
  }
});

test('Editor.vue insertMarkdown supports explicit clamped range replace and applyFormat supports indent/outdent/codeBlock', () => {
  const src = readComponent('Editor.vue');

  assert.match(src, /function insertMarkdown\(snippet:\s*string,\s*replaceFrom\?:\s*number,\s*replaceTo\?:\s*number\)/);
  assert.match(src, /case 'indent':/);
  assert.match(src, /case 'outdent':/);
  assert.match(src, /indentMore\(view\)/);
  assert.match(src, /indentLess\(view\)/);
  assert.match(src, /applyPlainIndent\(el,\s*'indent'\)/);
  assert.match(src, /applyPlainIndent\(el,\s*'outdent'\)/);
  assert.match(src, /action === 'replace'/);
  assert.match(src, /action === 'replaceAll'/);
});

test('MobileAccessoryBar.vue wires focusedPaneId, App Store build gate, image menu, and contains zero hardcoded CJK', () => {
  const src = readComponent('MobileAccessoryBar.vue');

  assert.match(src, /useTilesStore/);
  assert.match(src, /IS_APP_STORE_BUILD/);
  assert.match(src, /pickFile/);
  assert.match(src, /paneId:\s*tiles\.focusedPaneId/);
  assert.match(src, /applyFormat\('indent'\)/);
  assert.match(src, /applyFormat\('outdent'\)/);
  assert.match(src, /applyFormat\('underline'\)/);
  assert.match(src, /applyFormat\('codeBlock'\)/);
  assert.match(src, /insertSnippet\('\[\[\$\|\$\]\]'\)/);
  assert.match(src, /solomd:insert-image-path/);
  assert.match(src, /solomd:open-image-url-dialog/);
  assert.match(src, /solomd:edit-table/);
  assert.match(src, /solomd:edit-formula/);
  assert.match(src, /max-height:\s*calc\(100dvh\s*-\s*16px\)/);
  assert.equal(/[\u4e00-\u9fff]/.test(src), false, 'MobileAccessoryBar.vue must have zero hardcoded CJK characters');
});

test('MobileFindBar.vue supports replace row, case sensitivity, vault search jump, and contains zero hardcoded CJK', () => {
  const src = readComponent('MobileFindBar.vue');

  assert.match(src, /caseSensitive:\s*caseSensitive\.value/);
  assert.match(src, /action:\s*'replace'/);
  assert.match(src, /action:\s*'replaceAll'/);
  assert.match(src, /solomd:open-right-pane/);
  assert.match(src, /t\('mobileUi\.findZero'\)/);
  assert.match(src, /t\('mobileUi\.replacePlaceholder'\)/);
  assert.match(src, /t\('mobileUi\.replaceOne'\)/);
  assert.match(src, /t\('mobileUi\.replaceAll'\)/);
  assert.match(src, /t\('mobileUi\.caseSensitive'\)/);
  assert.match(src, /t\('mobileUi\.searchInVault'\)/);
  assert.equal(/[\u4e00-\u9fff]/.test(src), false, 'MobileFindBar.vue must have zero hardcoded CJK characters');
});

test('CodeMirror indentMore/indentLess and atomic replaceAll preserve undo history', () => {
  let state = EditorState.create({
    doc: '- first\n- second\nfoo Foo foo',
    selection: { anchor: 0, head: 16 },
    extensions: [history()],
  });
  const target = {
    get state() { return state; },
    dispatch(tr: ReturnType<EditorState['update']>) { state = tr.state; },
  };

  assert.equal(indentMore(target), true);
  assert.equal(state.doc.toString(), '  - first\n  - second\nfoo Foo foo');

  assert.equal(indentLess(target), true);
  assert.equal(state.doc.toString(), '- first\n- second\nfoo Foo foo');

  // Case-sensitive SearchQuery replaceAll in a single atomic transaction
  const sq = new SearchQuery({ search: 'foo', caseSensitive: true, literal: true });
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  const cursor = sq.getCursor(state.doc);
  let item = cursor.next();
  while (!item.done) {
    changes.push({ from: item.value.from, to: item.value.to, insert: 'bar' });
    item = cursor.next();
  }
  assert.equal(changes.length, 2);
  state = state.update({ changes }).state;
  assert.equal(state.doc.toString(), '- first\n- second\nbar Foo bar');

  // Undo reverts entire replaceAll in one step
  assert.equal(undo(target), true);
  assert.equal(state.doc.toString(), '- first\n- second\nfoo Foo foo');
});
