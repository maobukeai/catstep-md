import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  applyCmCallout,
  applyCmCjkSpacing,
  applyCmHeading,
  applyCmHighlight,
  applyCmInlineFormat,
  applyPlainCallout,
  applyPlainCjkSpacing,
  applyPlainHeading,
  applyPlainHighlight,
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

test('applyCmHighlight and applyPlainHighlight wrap and toggle ==highlight==', () => {
  const view = makeFakeCmView('important text', 0, 9);
  applyCmHighlight(view);
  assert.equal(view.state.doc.toString(), '==important== text');
  assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), 'important');

  applyCmHighlight(view);
  assert.equal(view.state.doc.toString(), 'important text');

  const el = makeFakeTextarea('hello world', 6, 11);
  applyPlainHighlight(el);
  assert.equal(el.value, 'hello ==world==');
  applyPlainHighlight(el);
  assert.equal(el.value, 'hello world');
});

test('applyCmCallout and applyPlainCallout wrap current or selected lines in > [!NOTE]', () => {
  const single = makeFakeCmView('first\nRemember this\nlast', 8);
  applyCmCallout(single);
  assert.equal(single.state.doc.toString(), 'first\n> [!NOTE]\n> Remember this\nlast');

  const multi = makeFakeCmView('Line A\nLine B', 0, 13);
  applyCmCallout(multi);
  assert.equal(multi.state.doc.toString(), '> [!NOTE]\n> Line A\n> Line B');

  const blank = makeFakeCmView('', 0);
  applyCmCallout(blank);
  assert.equal(blank.state.doc.toString(), '> [!NOTE]\n> ');
  assert.equal(blank.state.selection.main.head, '> [!NOTE]\n> '.length);

  const el = makeFakeTextarea('alpha\nbeta', 0, 10);
  applyPlainCallout(el);
  assert.equal(el.value, '> [!NOTE]\n> alpha\n> beta');
});

test('applyCmCjkSpacing formats selection only when selected, or full doc preserving caret', () => {
  // 使用Markdown写100篇笔记
  const mixed = '\u4f7f\u7528Markdown\u5199100\u7bc7\u7b14\u8bb0';
  // 使用 Markdown 写 100 篇笔记
  const formatted = '\u4f7f\u7528 Markdown \u5199 100 \u7bc7\u7b14\u8bb0';

  // Selection mode: only selected line is formatted
  const doc = `${mixed}\n${mixed}`;
  const viewSel = makeFakeCmView(doc, 0, mixed.length);
  assert.equal(applyCmCjkSpacing(viewSel), true);
  assert.equal(viewSel.state.doc.toString(), `${formatted}\n${mixed}`);
  assert.equal(viewSel.state.selection.main.from, 0);
  assert.equal(viewSel.state.selection.main.to, formatted.length);

  // Empty selection mode: formats whole doc and preserves logical caret right after "Markdown"
  const caretAfterMarkdown = 2 + 'Markdown'.length;
  const viewFull = makeFakeCmView(mixed, caretAfterMarkdown);
  assert.equal(applyCmCjkSpacing(viewFull), true);
  assert.equal(viewFull.state.doc.toString(), formatted);
  assert.equal(viewFull.state.selection.main.head, 2 + 1 + 'Markdown'.length);

  // Plain textarea: selection mode and full-doc caret preservation
  const elSel = makeFakeTextarea(doc, 0, mixed.length);
  assert.equal(applyPlainCjkSpacing(elSel), true);
  assert.equal(elSel.value, `${formatted}\n${mixed}`);

  const elFull = makeFakeTextarea(mixed, caretAfterMarkdown, caretAfterMarkdown);
  assert.equal(applyPlainCjkSpacing(elFull), true);
  assert.equal(elFull.value, formatted);
  assert.equal(elFull.selectionStart, 2 + 1 + 'Markdown'.length);
});
