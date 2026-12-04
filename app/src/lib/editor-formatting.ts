import { EditorView } from '@codemirror/view';
import { EditorSelection, type SelectionRange } from '@codemirror/state';
import { formatCjkSpacing } from './chinese';

/**
 * Editor markdown formatting engine for Typora shortcut parity.
 * Handles both CodeMirror 6 and plain textarea fallback.
 */

function countRunBackward(text: string, endIdx: number, ch: string): number {
  let n = 0;
  for (let i = endIdx - 1; i >= 0 && text[i] === ch; i--) n++;
  return n;
}

function countRunForward(text: string, startIdx: number, ch: string): number {
  let n = 0;
  for (let i = startIdx; i < text.length && text[i] === ch; i++) n++;
  return n;
}

function hasInnerDelimiter(inner: string, marker: string): boolean {
  if (!marker) return false;
  if (marker === '**' || marker === '__') {
    const ch = marker[0];
    for (let i = 0; i < inner.length - 1; i++) {
      if (inner[i] === '\\') { i++; continue; }
      if (inner[i] === ch && inner[i + 1] === ch) return true;
    }
    return false;
  }
  if (marker === '*' || marker === '_') {
    const ch = marker[0];
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '\\') { i++; continue; }
      if (inner[i] === ch) {
        const run = countRunForward(inner, i, ch);
        if (run % 2 === 1) return true;
        i += run - 1;
      }
    }
    return false;
  }
  for (let i = 0; i <= inner.length - marker.length; i++) {
    if (inner[i] === '\\') { i++; continue; }
    if (inner.startsWith(marker, i)) return true;
  }
  return false;
}

function canUnwrapSurroundingStar(
  docText: string,
  from: number,
  to: number,
  markerLen: 1 | 2,
  starChar: string,
): boolean {
  const before = countRunBackward(docText, from, starChar);
  const after = countRunForward(docText, to, starChar);
  if (markerLen === 2) return before >= 2 && after >= 2;
  return before >= 1 && after >= 1 && before % 2 === 1 && after % 2 === 1;
}

function computeInlineEdit(
  docText: string,
  from: number,
  to: number,
  markerStart: string,
  markerEnd: string,
): { from: number; to: number; insert: string; selFrom: number; selTo: number } {
  if (from === to) {
    return {
      from,
      to,
      insert: `${markerStart}${markerEnd}`,
      selFrom: from + markerStart.length,
      selTo: from + markerStart.length,
    };
  }

  const selectedText = docText.slice(from, to);
  const isCriticComment = markerStart === '{>> ' && markerEnd === ' <<}';

  if (isCriticComment && selectedText.startsWith('{>>') && selectedText.endsWith('<<}') && selectedText.length >= 6) {
    let unwrapped = selectedText.slice(3, -3);
    if (unwrapped.startsWith(' ') && unwrapped.endsWith(' ') && unwrapped.length >= 2) {
      unwrapped = unwrapped.slice(1, -1);
    }
    return { from, to, insert: unwrapped, selFrom: from, selTo: from + unwrapped.length };
  }

  // Self-wrapped single span toggle-off
  if (
    selectedText.startsWith(markerStart) &&
    selectedText.endsWith(markerEnd) &&
    selectedText.length >= markerStart.length + markerEnd.length
  ) {
    const inner = selectedText.slice(markerStart.length, -markerEnd.length);
    const sameDelim = markerStart === markerEnd;
    if (!sameDelim || !hasInnerDelimiter(inner, markerStart)) {
      const starChar = markerStart[0];
      const isStarDelim = (markerStart === '*' || markerStart === '**') && markerEnd === markerStart;
      if (!isStarDelim || markerStart.length !== 1 || !inner.startsWith(starChar) && !inner.endsWith(starChar)) {
        return { from, to, insert: inner, selFrom: from, selTo: from + inner.length };
      }
    }
  }

  if (isCriticComment) {
    const before3 = docText.slice(Math.max(0, from - 3), from);
    const after3 = docText.slice(to, Math.min(docText.length, to + 3));
    if (before3 === '{>>' && after3 === '<<}') {
      return {
        from: from - 3,
        to: to + 3,
        insert: selectedText,
        selFrom: from - 3,
        selTo: from - 3 + selectedText.length,
      };
    }
  }

  // Check if markers immediately surround the selection
  const beforePos = Math.max(0, from - markerStart.length);
  const afterPos = Math.min(docText.length, to + markerEnd.length);
  const before = docText.slice(beforePos, from);
  const after = docText.slice(to, afterPos);

  if (before === markerStart && after === markerEnd) {
    const isStarOrUnder = markerStart === markerEnd && (markerStart === '*' || markerStart === '**' || markerStart === '_' || markerStart === '__');
    const canUnwrap = !isStarOrUnder || canUnwrapSurroundingStar(
      docText,
      from,
      to,
      markerStart.length as 1 | 2,
      markerStart[0],
    );
    if (canUnwrap) {
      return {
        from: beforePos,
        to: afterPos,
        insert: selectedText,
        selFrom: beforePos,
        selTo: beforePos + selectedText.length,
      };
    }
  }

  const wrapped = `${markerStart}${selectedText}${markerEnd}`;
  return {
    from,
    to,
    insert: wrapped,
    selFrom: from + markerStart.length,
    selTo: from + markerStart.length + selectedText.length,
  };
}

export function applyCmInlineFormat(
  view: EditorView,
  markerStart: string,
  markerEnd = markerStart,
): boolean {
  const docText = view.state.doc.toString();
  const tr = view.state.changeByRange((range: SelectionRange) => {
    const edit = computeInlineEdit(docText, range.from, range.to, markerStart, markerEnd);
    return {
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      range: EditorSelection.range(edit.selFrom, edit.selTo),
    };
  });
  view.dispatch(tr);
  view.focus();
  return true;
}

export function applyCmHeading(view: EditorView, level: number): boolean {
  const sel = view.state.selection.main;
  const startLine = view.state.doc.lineAt(sel.from);
  const endLine = view.state.doc.lineAt(sel.to);

  const changes: { from: number; to: number; insert: string }[] = [];

  for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
    const line = view.state.doc.line(lineNum);
    const text = line.text;
    const match = text.match(/^(\s*)(#{1,6})(?:\s+(.*)|$)/);

    let newText: string;
    if (level === 0) {
      // Paragraph / Normal text: remove heading prefix
      newText = match ? (match[1] + (match[3] ?? '')).trimEnd() : text;
    } else if (match) {
      const indent = match[1];
      const curLevel = match[2].length;
      const content = match[3] ?? '';
      if (curLevel === level) {
        // Toggle off if already the same level
        newText = (indent + content).trimEnd();
      } else {
        // Keep trailing space when heading has no title yet
        newText = content ? `${indent}${'#'.repeat(level)} ${content}`.trimEnd() : `${indent}${'#'.repeat(level)} `;
      }
    } else {
      // Add heading prefix, preserving leading indentation if any
      const indentMatch = text.match(/^(\s*)(.*)$/);
      const indent = indentMatch ? indentMatch[1] : '';
      const content = indentMatch ? indentMatch[2] : text;
      newText = content ? `${indent}${'#'.repeat(level)} ${content}`.trimEnd() : `${indent}${'#'.repeat(level)} `;
    }

    if (newText !== text) {
      changes.push({ from: line.from, to: line.to, insert: newText });
    }
  }

  if (changes.length > 0) {
    const singleBlankHeading =
      changes.length === 1 &&
      sel.empty &&
      startLine.number === endLine.number &&
      level > 0 &&
      changes[0].insert.endsWith('# ');
    view.dispatch({
      changes,
      ...(singleBlankHeading ? { selection: { anchor: changes[0].from + changes[0].insert.length } } : {}),
    });
    view.focus();
    return true;
  }
  return false;
}

export function applyCmLink(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (sel.empty) {
    const snippet = '[link](url)';
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor: sel.from + 7, head: sel.from + 10 }, // select "url"
    });
  } else {
    const text = view.state.sliceDoc(sel.from, sel.to);
    if (/^https?:\/\/\S+$/i.test(text.trim())) {
      const url = text.trim();
      const snippet = `[](${url})`;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: snippet },
        selection: { anchor: sel.from + 1 }, // cursor inside []
      });
    } else {
      const snippet = `[${text}](url)`;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: snippet },
        selection: { anchor: sel.from + text.length + 3, head: sel.from + text.length + 6 }, // select "url"
      });
    }
  }
  view.focus();
  return true;
}

export function applyCmImage(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (sel.empty) {
    const snippet = '![alt](url)';
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor: sel.from + 7, head: sel.from + 10 }, // select "url"
    });
  } else {
    const text = view.state.sliceDoc(sel.from, sel.to);
    const snippet = `![${text}](url)`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor: sel.from + text.length + 4, head: sel.from + text.length + 7 }, // select "url"
    });
  }
  view.focus();
  return true;
}

export function applyCmTable(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const needsNewline = sel.from > 0 && view.state.doc.sliceString(sel.from - 1, sel.from) !== '\n';
  const table = `${needsNewline ? '\n' : ''}| Column 1 | Column 2 |\n| --- | --- |\n| Item 1 | Item 2 |\n`;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: table },
    selection: { anchor: sel.from + (needsNewline ? 1 : 0) + 2 }, // after "| "
  });
  view.focus();
  return true;
}

export function applyCmCodeBlock(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const needsNewline = sel.from > 0 && view.state.doc.sliceString(sel.from - 1, sel.from) !== '\n';
  if (sel.empty) {
    const snippet = `${needsNewline ? '\n' : ''}\`\`\`\n\n\`\`\`\n`;
    const cursor = sel.from + (needsNewline ? 1 : 0) + 4; // cursor on empty line inside fence
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor: cursor },
    });
  } else {
    const text = view.state.sliceDoc(sel.from, sel.to);
    const snippet = `${needsNewline ? '\n' : ''}\`\`\`\n${text}\n\`\`\`\n`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor: sel.from + (needsNewline ? 1 : 0) + 4, head: sel.from + (needsNewline ? 1 : 0) + 4 + text.length },
    });
  }
  view.focus();
  return true;
}

export function applyCmMathBlock(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const needsNewline = sel.from > 0 && view.state.doc.sliceString(sel.from - 1, sel.from) !== '\n';
  if (sel.empty) {
    const snippet = `${needsNewline ? '\n' : ''}$$\n\n$$\n`;
    const cursor = sel.from + (needsNewline ? 1 : 0) + 3;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor: cursor },
    });
  } else {
    const text = view.state.sliceDoc(sel.from, sel.to);
    const snippet = `${needsNewline ? '\n' : ''}$$\n${text}\n$$\n`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: snippet },
      selection: { anchor: sel.from + (needsNewline ? 1 : 0) + 3, head: sel.from + (needsNewline ? 1 : 0) + 3 + text.length },
    });
  }
  view.focus();
  return true;
}

// ---------------------------------------------------------------------------
// Plain textarea fallbacks (for Windows plain editor mode)
// ---------------------------------------------------------------------------

export function applyPlainInlineFormat(
  el: HTMLTextAreaElement,
  markerStart: string,
  markerEnd = markerStart,
): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? 0;
  const val = el.value;
  const edit = computeInlineEdit(val, start, end, markerStart, markerEnd);
  el.value = val.slice(0, edit.from) + edit.insert + val.slice(edit.to);
  el.setSelectionRange(edit.selFrom, edit.selTo);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function applyPlainHeading(el: HTMLTextAreaElement, level: number): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;
  const blockStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = val.indexOf('\n', end);
  const blockEnd = nextNewline === -1 ? val.length : nextNewline;
  const blockText = val.slice(blockStart, blockEnd);

  const lines = blockText.split('\n');
  const newLines = lines.map((lineText) => {
    const match = lineText.match(/^(\s*)(#{1,6})(?:\s+(.*)|$)/);
    if (level === 0) {
      return match ? (match[1] + (match[3] ?? '')).trimEnd() : lineText;
    }
    if (match) {
      const indent = match[1];
      const curLevel = match[2].length;
      const content = match[3] ?? '';
      if (curLevel === level) {
        return (indent + content).trimEnd();
      }
      return content ? `${indent}${'#'.repeat(level)} ${content}`.trimEnd() : `${indent}${'#'.repeat(level)} `;
    }
    const indentMatch = lineText.match(/^(\s*)(.*)$/);
    const indent = indentMatch ? indentMatch[1] : '';
    const content = indentMatch ? indentMatch[2] : lineText;
    return content ? `${indent}${'#'.repeat(level)} ${content}`.trimEnd() : `${indent}${'#'.repeat(level)} `;
  });

  const newBlockText = newLines.join('\n');
  el.value = val.slice(0, blockStart) + newBlockText + val.slice(blockEnd);
  if (lines.length === 1 && start === end && level > 0 && newBlockText.endsWith('# ')) {
    el.setSelectionRange(blockStart + newBlockText.length, blockStart + newBlockText.length);
  } else {
    el.setSelectionRange(blockStart, blockStart + newBlockText.length);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function applyCmList(view: EditorView, type: 'ul' | 'ol' | 'task'): boolean {
  const sel = view.state.selection.main;
  const startLine = view.state.doc.lineAt(sel.from);
  const endLine = view.state.doc.lineAt(sel.to);
  const changes: { from: number; to: number; insert: string }[] = [];
  const multiLine = startLine.number < endLine.number;
  let olSeq = 1;

  for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
    const line = view.state.doc.line(lineNum);
    const text = line.text;
    if (multiLine && text.trim() === '') continue;
    const taskMatch = text.match(/^(\s*)[-*+]\s+\[[ xX]\](?:\s+(.*)|\s*)$/);
    const ulMatch = text.match(/^(\s*)[-*+](?:\s+(.*)|\s*)$/);
    const olMatch = text.match(/^(\s*)\d+[.)](?:\s+(.*)|\s*)$/);

    let newText = text;
    if (type === 'task') {
      if (taskMatch) {
        newText = `${taskMatch[1]}${taskMatch[2] ?? ''}`;
      } else if (ulMatch) {
        newText = `${ulMatch[1]}- [ ] ${ulMatch[2] ?? ''}`;
      } else if (olMatch) {
        newText = `${olMatch[1]}- [ ] ${olMatch[2] ?? ''}`;
      } else {
        const indentMatch = text.match(/^(\s*)(.*)$/);
        const indent = indentMatch ? indentMatch[1] : '';
        const content = indentMatch ? indentMatch[2] : text;
        newText = `${indent}- [ ] ${content}`;
      }
    } else if (type === 'ul') {
      if (taskMatch) {
        newText = `${taskMatch[1]}- ${taskMatch[2] ?? ''}`;
      } else if (ulMatch) {
        newText = `${ulMatch[1]}${ulMatch[2] ?? ''}`;
      } else if (olMatch) {
        newText = `${olMatch[1]}- ${olMatch[2] ?? ''}`;
      } else {
        const indentMatch = text.match(/^(\s*)(.*)$/);
        const indent = indentMatch ? indentMatch[1] : '';
        const content = indentMatch ? indentMatch[2] : text;
        newText = `${indent}- ${content}`;
      }
    } else if (type === 'ol') {
      const idx = olSeq++;
      if (olMatch) {
        newText = `${olMatch[1]}${olMatch[2] ?? ''}`;
      } else if (taskMatch) {
        newText = `${taskMatch[1]}${idx}. ${taskMatch[2] ?? ''}`;
      } else if (ulMatch) {
        newText = `${ulMatch[1]}${idx}. ${ulMatch[2] ?? ''}`;
      } else {
        const indentMatch = text.match(/^(\s*)(.*)$/);
        const indent = indentMatch ? indentMatch[1] : '';
        const content = indentMatch ? indentMatch[2] : text;
        newText = `${indent}${idx}. ${content}`;
      }
    }

    if (newText !== text) {
      changes.push({ from: line.from, to: line.to, insert: newText });
    }
  }

  if (changes.length > 0) {
    view.dispatch({ changes });
    view.focus();
    return true;
  }
  return false;
}

export function applyCmQuote(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const startLine = view.state.doc.lineAt(sel.from);
  const endLine = view.state.doc.lineAt(sel.to);
  const changes: { from: number; to: number; insert: string }[] = [];

  for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
    const line = view.state.doc.line(lineNum);
    const text = line.text;
    const match = text.match(/^(\s*)>\s?(.*)$/);
    let newText = text;
    if (match) {
      newText = `${match[1]}${match[2]}`;
    } else {
      const indentMatch = text.match(/^(\s*)(.*)$/);
      const indent = indentMatch ? indentMatch[1] : '';
      const content = indentMatch ? indentMatch[2] : text;
      newText = `${indent}> ${content}`;
    }
    if (newText !== text) {
      changes.push({ from: line.from, to: line.to, insert: newText });
    }
  }

  if (changes.length > 0) {
    view.dispatch({ changes });
    view.focus();
    return true;
  }
  return false;
}

export function applyCmInlineMath(view: EditorView): boolean {
  return applyCmInlineFormat(view, '$');
}

export function applyPlainList(el: HTMLTextAreaElement, type: 'ul' | 'ol' | 'task'): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;
  const blockStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = val.indexOf('\n', end);
  const blockEnd = nextNewline === -1 ? val.length : nextNewline;
  const blockText = val.slice(blockStart, blockEnd);

  const lines = blockText.split('\n');
  const multiLine = lines.length > 1;
  let olSeq = 1;
  const newLines = lines.map((text) => {
    if (multiLine && text.trim() === '') return text;
    const taskMatch = text.match(/^(\s*)[-*+]\s+\[[ xX]\](?:\s+(.*)|\s*)$/);
    const ulMatch = text.match(/^(\s*)[-*+](?:\s+(.*)|\s*)$/);
    const olMatch = text.match(/^(\s*)\d+[.)](?:\s+(.*)|\s*)$/);
    if (type === 'task') {
      if (taskMatch) return `${taskMatch[1]}${taskMatch[2] ?? ''}`;
      if (ulMatch) return `${ulMatch[1]}- [ ] ${ulMatch[2] ?? ''}`;
      if (olMatch) return `${olMatch[1]}- [ ] ${olMatch[2] ?? ''}`;
      const im = text.match(/^(\s*)(.*)$/);
      return `${im ? im[1] : ''}- [ ] ${im ? im[2] : text}`;
    }
    if (type === 'ul') {
      if (taskMatch) return `${taskMatch[1]}- ${taskMatch[2] ?? ''}`;
      if (ulMatch) return `${ulMatch[1]}${ulMatch[2] ?? ''}`;
      if (olMatch) return `${olMatch[1]}- ${olMatch[2] ?? ''}`;
      const im = text.match(/^(\s*)(.*)$/);
      return `${im ? im[1] : ''}- ${im ? im[2] : text}`;
    }
    if (type === 'ol') {
      const idx = olSeq++;
      if (olMatch) return `${olMatch[1]}${olMatch[2] ?? ''}`;
      if (taskMatch) return `${taskMatch[1]}${idx}. ${taskMatch[2] ?? ''}`;
      if (ulMatch) return `${ulMatch[1]}${idx}. ${ulMatch[2] ?? ''}`;
      const im = text.match(/^(\s*)(.*)$/);
      return `${im ? im[1] : ''}${idx}. ${im ? im[2] : text}`;
    }
    return text;
  });

  const newBlockText = newLines.join('\n');
  el.value = val.slice(0, blockStart) + newBlockText + val.slice(blockEnd);
  el.setSelectionRange(blockStart, blockStart + newBlockText.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function applyPlainQuote(el: HTMLTextAreaElement): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;
  const blockStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = val.indexOf('\n', end);
  const blockEnd = nextNewline === -1 ? val.length : nextNewline;
  const blockText = val.slice(blockStart, blockEnd);

  const lines = blockText.split('\n');
  const newLines = lines.map((text) => {
    const match = text.match(/^(\s*)>\s?(.*)$/);
    if (match) return `${match[1]}${match[2]}`;
    const im = text.match(/^(\s*)(.*)$/);
    return `${im ? im[1] : ''}> ${im ? im[2] : text}`;
  });

  const newBlockText = newLines.join('\n');
  el.value = val.slice(0, blockStart) + newBlockText + val.slice(blockEnd);
  el.setSelectionRange(blockStart, blockStart + newBlockText.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function stripMarkdownFormatting(text: string): string {
  let prev = '';
  let cur = text;
  while (prev !== cur) {
    prev = cur;
    cur = cur
      .replace(/^(\s*)#{1,6}\s+/gm, '$1')
      .replace(/^(\s*)>\s?/gm, '$1')
      .replace(/!\[([^\]]*)\]\([^)\n\r]+\)/g, '$1')
      .replace(/\[([^\]\n\r]+)\]\([^)\n\r]+\)/g, '$1')
      .replace(/([*_]{1,3})((?:[^\n\r]+?))\1/g, '$2')
      .replace(/~~((?:[^\n\r]+?))~~/g, '$1')
      .replace(/==((?:[^\n\r]+?))==/g, '$1')
      .replace(/<\/?(?:u|mark|sub|sup|kbd)>/gi, '')
      .replace(/`([^`\n\r]+)`/g, '$1')
      .replace(/\$([^$\n\r]+)\$/g, '$1');
  }
  return cur;
}

export function applyCmClearFormat(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (sel.empty) return false;
  const original = view.state.sliceDoc(sel.from, sel.to);
  const cleared = stripMarkdownFormatting(original);
  if (cleared !== original) {
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: cleared },
      selection: { anchor: sel.from, head: sel.from + cleared.length },
    });
    view.focus();
    return true;
  }
  return false;
}

export function applyPlainClearFormat(el: HTMLTextAreaElement): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  if (start === end) return;
  const val = el.value;
  const original = val.slice(start, end);
  const cleared = stripMarkdownFormatting(original);
  if (cleared !== original) {
    el.value = val.slice(0, start) + cleared + val.slice(end);
    el.setSelectionRange(start, start + cleared.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

export function applyCmHeadingStep(view: EditorView, step: 1 | -1): boolean {
  const sel = view.state.selection.main;
  const startLine = view.state.doc.lineAt(sel.from);
  const endLine = view.state.doc.lineAt(sel.to);
  const changes: { from: number; to: number; insert: string }[] = [];

  for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
    const line = view.state.doc.line(lineNum);
    const text = line.text;
    const match = text.match(/^(\s*)(#{1,6})(?:\s+(.*)|$)/);
    let newText = text;

    if (step === 1) {
      if (match) {
        const indent = match[1];
        const curLevel = match[2].length;
        const content = match[3] ?? '';
        if (curLevel > 1) {
          newText = `${indent}${'#'.repeat(curLevel - 1)} ${content}`.trimEnd();
        }
      } else {
        const indentMatch = text.match(/^(\s*)(.*)$/);
        const indent = indentMatch ? indentMatch[1] : '';
        const content = indentMatch ? indentMatch[2] : text;
        newText = `${indent}###### ${content}`.trimEnd();
      }
    } else {
      if (match) {
        const indent = match[1];
        const curLevel = match[2].length;
        const content = match[3] ?? '';
        if (curLevel < 6) {
          newText = `${indent}${'#'.repeat(curLevel + 1)} ${content}`.trimEnd();
        } else {
          newText = (indent + content).trimEnd();
        }
      }
    }

    if (newText !== text) {
      changes.push({ from: line.from, to: line.to, insert: newText });
    }
  }

  if (changes.length > 0) {
    view.dispatch({ changes });
    view.focus();
    return true;
  }
  return false;
}

export function applyPlainHeadingStep(el: HTMLTextAreaElement, step: 1 | -1): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;
  const blockStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = val.indexOf('\n', end);
  const blockEnd = nextNewline === -1 ? val.length : nextNewline;
  const blockText = val.slice(blockStart, blockEnd);

  const lines = blockText.split('\n');
  const newLines = lines.map((text) => {
    const match = text.match(/^(\s*)(#{1,6})(?:\s+(.*)|$)/);
    if (step === 1) {
      if (match) {
        const indent = match[1];
        const curLevel = match[2].length;
        const content = match[3] ?? '';
        if (curLevel > 1) {
          return `${indent}${'#'.repeat(curLevel - 1)} ${content}`.trimEnd();
        }
        return text;
      }
      const im = text.match(/^(\s*)(.*)$/);
      const indent = im ? im[1] : '';
      const content = im ? im[2] : text;
      return `${indent}###### ${content}`.trimEnd();
    } else {
      if (match) {
        const indent = match[1];
        const curLevel = match[2].length;
        const content = match[3] ?? '';
        if (curLevel < 6) {
          return `${indent}${'#'.repeat(curLevel + 1)} ${content}`.trimEnd();
        }
        return (indent + content).trimEnd();
      }
      return text;
    }
  });

  const newBlockText = newLines.join('\n');
  el.value = val.slice(0, blockStart) + newBlockText + val.slice(blockEnd);
  el.setSelectionRange(blockStart, blockStart + newBlockText.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function applyCmSelectLine(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  view.dispatch({
    selection: { anchor: line.from, head: line.to },
  });
  view.focus();
  return true;
}

interface WordSegment {
  segment: string;
  index: number;
  isWordLike?: boolean;
}
interface WordSegmenter {
  segment(input: string): Iterable<WordSegment>;
}
const IntlSegmenterCtor = (Intl as unknown as {
  Segmenter?: new (locale?: string, opts?: { granularity: string }) => WordSegmenter;
}).Segmenter;
const wordSegmenter: WordSegmenter | null =
  typeof IntlSegmenterCtor === 'function'
    ? new IntlSegmenterCtor(undefined, { granularity: 'word' })
    : null;

function findWordRangeInLine(lineText: string, col: number): { from: number; to: number } | null {
  if (wordSegmenter && /[^\x00-\x7F]/.test(lineText)) {
    const segments: WordSegment[] = Array.from(wordSegmenter.segment(lineText));
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg.isWordLike) continue;
      const from = seg.index;
      const to = seg.index + seg.segment.length;
      if (col >= from && col <= to) {
        return { from, to };
      }
    }
  }
  const isWordChar = (c: string) => /[\p{L}\p{N}_]/u.test(c);
  let ws = col;
  let we = col;
  while (ws > 0 && isWordChar(lineText[ws - 1])) ws--;
  while (we < lineText.length && isWordChar(lineText[we])) we++;
  return ws < we ? { from: ws, to: we } : null;
}

export function applyPlainSelectLine(el: HTMLTextAreaElement): void {
  const start = el.selectionStart ?? 0;
  const val = el.value;
  const lineStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = val.indexOf('\n', start);
  const lineEnd = nextNewline === -1 ? val.length : nextNewline;
  el.setSelectionRange(lineStart, lineEnd);
}

export function applyCmSelectWord(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  const segmented = /[^\x00-\x7F]/.test(line.text)
    ? findWordRangeInLine(line.text, sel.head - line.from)
    : null;
  if (segmented) {
    view.dispatch({
      selection: { anchor: line.from + segmented.from, head: line.from + segmented.to },
    });
    view.focus();
    return true;
  }
  const word = view.state.wordAt(sel.head);
  if (word) {
    view.dispatch({
      selection: { anchor: word.from, head: word.to },
    });
    view.focus();
    return true;
  }
  return false;
}

export function applyPlainSelectWord(el: HTMLTextAreaElement): void {
  const start = el.selectionStart ?? 0;
  const val = el.value;
  const lineStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nl = val.indexOf('\n', start);
  const lineEnd = nl < 0 ? val.length : nl;
  const range = findWordRangeInLine(val.slice(lineStart, lineEnd), start - lineStart);
  if (range) {
    el.setSelectionRange(lineStart + range.from, lineStart + range.to);
  }
}

export function applyCmDeleteWord(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  const segmented = /[^\x00-\x7F]/.test(line.text)
    ? findWordRangeInLine(line.text, sel.head - line.from)
    : null;
  if (segmented) {
    const from = line.from + segmented.from;
    const to = line.from + segmented.to;
    view.dispatch({
      changes: { from, to, insert: '' },
      selection: { anchor: from },
    });
    view.focus();
    return true;
  }
  const word = view.state.wordAt(sel.head);
  if (word) {
    view.dispatch({
      changes: { from: word.from, to: word.to, insert: '' },
      selection: { anchor: word.from },
    });
    view.focus();
    return true;
  }
  return false;
}

export function applyPlainDeleteWord(el: HTMLTextAreaElement): void {
  const start = el.selectionStart ?? 0;
  const val = el.value;
  const lineStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nl = val.indexOf('\n', start);
  const lineEnd = nl < 0 ? val.length : nl;
  const range = findWordRangeInLine(val.slice(lineStart, lineEnd), start - lineStart);
  if (range) {
    const wordStart = lineStart + range.from;
    const wordEnd = lineStart + range.to;
    el.value = val.slice(0, wordStart) + val.slice(wordEnd);
    el.setSelectionRange(wordStart, wordStart);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

export function applyCmDeleteLine(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const startLine = view.state.doc.lineAt(sel.from);
  const endLine = view.state.doc.lineAt(sel.to);
  const from = startLine.from;
  let to = endLine.to;
  if (endLine.number < view.state.doc.lines) {
    to = view.state.doc.line(endLine.number + 1).from;
  } else if (startLine.number > 1) {
    const prevLine = view.state.doc.line(startLine.number - 1);
    view.dispatch({
      changes: { from: prevLine.to, to },
      selection: { anchor: prevLine.to },
    });
    view.focus();
    return true;
  }
  view.dispatch({
    changes: { from, to },
    selection: { anchor: from },
  });
  view.focus();
  return true;
}

export function applyPlainDeleteLine(el: HTMLTextAreaElement): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;
  const lineStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = val.indexOf('\n', end);
  let deleteEnd: number;
  let deleteStart = lineStart;
  if (nextNewline !== -1) {
    deleteEnd = nextNewline + 1;
  } else if (lineStart > 0) {
    deleteStart = lineStart - 1;
    deleteEnd = val.length;
  } else {
    deleteEnd = val.length;
  }
  el.value = val.slice(0, deleteStart) + val.slice(deleteEnd);
  el.setSelectionRange(deleteStart, deleteStart);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

// ---------------------------------------------------------------------------
// Highlight (==...==), Callout (> [!NOTE]), and CJK spacing
// ---------------------------------------------------------------------------

export function applyCmHighlight(view: EditorView): boolean {
  return applyCmInlineFormat(view, '==');
}

export function applyPlainHighlight(el: HTMLTextAreaElement): void {
  applyPlainInlineFormat(el, '==');
}

function formatCalloutLines(lines: string[], type: string): { text: string; isBlankSingle: boolean } {
  const tag = (type || 'NOTE').trim().toUpperCase();
  const isBlankSingle = lines.length === 1 && lines[0].trim() === '';
  if (isBlankSingle) {
    return { text: `> [!${tag}]\n> `, isBlankSingle: true };
  }
  const body = lines.map((line) => {
    const stripped = line.replace(/^\s*>\s?/, '');
    return stripped.length > 0 ? `> ${stripped}` : '>';
  });
  return { text: `> [!${tag}]\n${body.join('\n')}`, isBlankSingle: false };
}

export function applyCmCallout(view: EditorView, type = 'NOTE'): boolean {
  const sel = view.state.selection.main;
  const startLine = view.state.doc.lineAt(sel.from);
  const endLine = view.state.doc.lineAt(sel.to);
  const lines: string[] = [];
  for (let lineNum = startLine.number; lineNum <= endLine.number; lineNum++) {
    lines.push(view.state.doc.line(lineNum).text);
  }
  const { text: inserted, isBlankSingle } = formatCalloutLines(lines, type);
  const endPos = startLine.from + inserted.length;
  view.dispatch({
    changes: { from: startLine.from, to: endLine.to, insert: inserted },
    selection: isBlankSingle || sel.empty
      ? { anchor: endPos }
      : { anchor: startLine.from, head: endPos },
  });
  view.focus();
  return true;
}

export function applyPlainCallout(el: HTMLTextAreaElement, type = 'NOTE'): void {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;
  const blockStart = start === 0 ? 0 : val.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = val.indexOf('\n', end);
  const blockEnd = nextNewline === -1 ? val.length : nextNewline;
  const lines = val.slice(blockStart, blockEnd).split('\n');
  const { text: inserted, isBlankSingle } = formatCalloutLines(lines, type);
  el.value = val.slice(0, blockStart) + inserted + val.slice(blockEnd);
  const endPos = blockStart + inserted.length;
  if (isBlankSingle || start === end) {
    el.setSelectionRange(endPos, endPos);
  } else {
    el.setSelectionRange(blockStart, endPos);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

export function mapOffsetAfterSpacing(original: string, formatted: string, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, original.length));
  let oi = 0;
  let fi = 0;
  while (oi < clamped && fi < formatted.length) {
    if (original[oi] === formatted[fi]) {
      oi++;
      fi++;
    } else if (formatted[fi] === ' ') {
      fi++;
    } else {
      oi++;
      fi++;
    }
  }
  return Math.min(fi, formatted.length);
}

export function applyCmCjkSpacing(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) {
    const original = view.state.sliceDoc(sel.from, sel.to);
    const formatted = formatCjkSpacing(original);
    if (formatted !== original) {
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: formatted },
        selection: { anchor: sel.from, head: sel.from + formatted.length },
      });
      view.focus();
      return true;
    }
    view.focus();
    return false;
  }

  const docText = view.state.doc.toString();
  const formatted = formatCjkSpacing(docText);
  if (formatted !== docText) {
    const nextCaret = mapOffsetAfterSpacing(docText, formatted, sel.head);
    view.dispatch({
      changes: { from: 0, to: docText.length, insert: formatted },
      selection: { anchor: nextCaret },
    });
    view.focus();
    return true;
  }
  view.focus();
  return false;
}

export function applyPlainCjkSpacing(el: HTMLTextAreaElement): boolean {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const val = el.value;

  if (start !== end) {
    const original = val.slice(start, end);
    const formatted = formatCjkSpacing(original);
    if (formatted !== original) {
      el.value = val.slice(0, start) + formatted + val.slice(end);
      el.setSelectionRange(start, start + formatted.length);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    return false;
  }

  const formatted = formatCjkSpacing(val);
  if (formatted !== val) {
    const nextCaret = mapOffsetAfterSpacing(val, formatted, start);
    el.value = formatted;
    el.setSelectionRange(nextCaret, nextCaret);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return false;
}


