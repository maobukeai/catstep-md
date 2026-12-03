/**
 * Task list checkbox interactivity for CodeMirror 6 + lezer-markdown GFM.
 *
 * Walks the syntax tree looking for `TaskMarker` nodes and replaces the
 * literal `[ ]` / `[x]` text with a real <input type="checkbox"> widget.
 * Clicking the checkbox toggles the marker in the underlying doc.
 *
 * Requires the markdown language to be configured with GFM (which is the
 * default when using `markdownLanguage` as the base from
 * `@codemirror/lang-markdown`).
 */

import { syntaxTree } from '@codemirror/language';
import type { Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
// DecorationSet/ViewUpdate 是纯类型导出，node --test 会真实解析具名导入，必须用 import type。
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { frozenDuringComposition, isImeSafeFlushTransaction } from './cm-ime-guard';

class TaskWidget extends WidgetType {
  // 显式字段赋值（等价于构造器参数属性）：node --test 的 strip-only 模式
  // 不支持参数属性语法，lib 模块需要能被单测直接加载。
  checked: boolean;
  constructor(checked: boolean) {
    super();
    this.checked = checked;
  }

  eq(other: TaskWidget): boolean {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = this.checked;
    cb.className = 'cm-task-checkbox task-list-item-checkbox md-task-list-item-checkbox';
    cb.style.cursor = 'pointer';
    cb.style.verticalAlign = 'middle';
    cb.style.margin = '0 4px 0 0';
    cb.addEventListener('mousedown', (e) => e.preventDefault());
    cb.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      let pos: number;
      try {
        pos = view.posAtDOM(cb);
      } catch {
        return;
      }
      const line = view.state.doc.lineAt(Math.min(pos, view.state.doc.length));
      const offsetInLine = Math.max(0, pos - line.from);
      const windowStart = Math.max(0, offsetInLine - 6);
      const slice = line.text.slice(windowStart);
      const m = /^([^[\]]{0,10})(\[[ xX]\])/.exec(slice) || /(\[[ xX]\])/.exec(line.text);
      if (!m) return;
      const markerText = m[2] ?? m[1];
      const matchIdx = line.text.indexOf(markerText, m[2] ? windowStart : 0);
      if (matchIdx < 0) return;
      const from = line.from + matchIdx;
      const to = from + 3;
      const current = view.state.doc.sliceString(from, to);
      if (!/^\[[ xX]\]$/.test(current)) return;
      const replacement = /\[[xX]\]/.test(current) ? '[ ]' : '[x]';
      view.dispatch({
        changes: { from, to, insert: replacement },
      });
    });
    return cb;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

function buildTaskDecorations(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const doc = view.state.doc;
  const sel = view.state.selection.main;
  const fromLine = doc.lineAt(sel.from).number;
  const toLine = doc.lineAt(sel.to).number;
  const isMultiLineSelection = !sel.empty && fromLine !== toLine;

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== 'TaskMarker') return;
        if (!isMultiLineSelection) {
          const line = doc.lineAt(node.from).number;
          if (line >= fromLine && line <= toLine) return;
        }
        // Text is either "[ ]" or "[x]"/"[X]".
        const text = doc.sliceString(node.from, node.to);
        const checked = /\[[xX]\]/.test(text);
        ranges.push(
          Decoration.replace({
            widget: new TaskWidget(checked),
          }).range(node.from, node.to),
        );
      },
    });
  }

  return Decoration.set(ranges, true);
}

export function taskListExtension() {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildTaskDecorations(view);
      }

      update(update: ViewUpdate) {
        // IME composition guard (#108) — see cm-ime-guard.ts.
        const frozen = frozenDuringComposition(update, this.decorations);
        if (frozen) {
          this.decorations = frozen;
          return;
        }
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.transactions.some(isImeSafeFlushTransaction) ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildTaskDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );

  return [plugin];
}
