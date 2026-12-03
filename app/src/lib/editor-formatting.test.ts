import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  applyCmHeading,
  applyCmInlineFormat,
  applyPlainHeading,
  stripMarkdownFormatting,
} from './editor-formatting';

function makeFakeCmView(doc: string, anchor: number, head = anchor) {
  let state = EditorState.create({
    doc,
    selection: { anchor, head },
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
    focus() {},
  };
  return view as unknown as EditorView & { state: EditorState };
}

function makeFakeTextarea(value: string, selectionStart: number, selectionEnd = selectionStart) {
  const el = {
    value,
    selectionStart,
    selectionEnd,
    setSelectionRange(start: number, end: number) {
      el.selectionStart = start;
      el.selectionEnd = end;
    },
    dispatchEvent() {
      return true;
    },
  };
  return el as unknown as HTMLTextAreaElement & { selectionStart: number; selectionEnd: number };
}

test('italic inside bold wraps to ***text*** and toggles back cleanly', () => {
  const doc = '**hello**';
  const view = makeFakeCmView(doc, 2, 7);
  applyCmInlineFormat(view, '*');
  assert.equal(view.state.doc.toString(), '***hello***');
  assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), 'hello');

  applyCmInlineFormat(view, '*');
  assert.equal(view.state.doc.toString(), '**hello**');
  assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), 'hello');
});

test('multi-span selection does not unwrap outer bold delimiters as a single span', () => {
  const doc = '**a** and **b**';
  const view = makeFakeCmView(doc, 0, doc.length);
  applyCmInlineFormat(view, '**');
  assert.notEqual(view.state.doc.toString(), 'a** and **b');
});

test('blank-line heading keeps trailing space and places caret ready to type', () => {
  const view = makeFakeCmView('first\n\nlast', 6);
  applyCmHeading(view, 2);
  assert.equal(view.state.doc.toString(), 'first\n## \nlast');
  assert.equal(view.state.selection.main.head, 9);
});

test('applyPlainHeading at offset 0 works when document begins with a newline', () => {
  const el = makeFakeTextarea('\nsecond', 0, 0);
  applyPlainHeading(el, 2);
  assert.equal(el.value, '## \nsecond');
});

test('stripMarkdownFormatting strips block prefixes, links, images, and emphasis', () => {
  assert.equal(
    stripMarkdownFormatting('> **Bold** [link](https://ex.com) ![alt](pic.png) `code`'),
    'Bold link alt code',
  );
  assert.equal(stripMarkdownFormatting('## Heading'), 'Heading');
});
