import { StateEffect, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

/**
 * IME composition guard (#108).
 *
 * While the user is mid-composition — e.g. typing pinyin with Sogou or the
 * Microsoft IME on Windows — any ViewPlugin that rebuilds its decorations on
 * the composing line tears down and re-creates that line's DOM. Windows
 * WebView2 reacts to the mid-composition DOM swap by silently dropping the
 * active composition, which is the "一会能打上一会打不上 / 吃字" symptom users hit
 * with Sogou (issue #108).
 *
 * The fix mirrors the existing drag-freeze pattern in cm-drag-aware.ts: while
 * `view.composing` is true we don't rebuild decorations at all, we only map the
 * current set through the update's doc changes so its positions stay valid.
 * CodeMirror fires a normal `docChanged` update the moment composition commits
 * (compositionend), so the decorations rebuild correctly one tick later — the
 * frozen frame is never visible to the user because it only lasts while the IME
 * candidate window is open on that same line.
 *
 * Returns the mapped (frozen) decoration set to assign when composition is
 * active, or `null` when the caller should rebuild normally.
 */
export function frozenDuringComposition(
  update: ViewUpdate,
  current: DecorationSet,
): DecorationSet | null {
  if (!isImeComposing(update)) return null;
  return current.map(update.changes);
}

interface ImeViewState {
  composing: boolean;
  freezeActive: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const viewStates = new WeakMap<object, ImeViewState>();
const activeComposing = new Set<object>();
const activeFreeze = new Set<object>();
const isWindowsImeHost =
  typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);

function getOrCreateViewState(view: object): ImeViewState {
  let st = viewStates.get(view);
  if (!st) {
    st = { composing: false, freezeActive: false, idleTimer: null };
    viewStates.set(view, st);
  }
  return st;
}

function clearViewState(view: object): void {
  const st = viewStates.get(view);
  if (!st) return;
  st.composing = false;
  st.freezeActive = false;
  if (st.idleTimer) {
    clearTimeout(st.idleTimer);
    st.idleTimer = null;
  }
  activeComposing.delete(view);
  activeFreeze.delete(view);
}

export const imeSafeFlushEffect = StateEffect.define<void>();

/** An explicit click on a rendered read surface may end the input quiet
 * period, but must never tear down DOM owned by an active composition. The
 * caller dispatches this effect together with its reveal selection. */
export function prepareImeSafeReveal(view: Pick<EditorView, 'composing'>): StateEffect<void> | null {
  if (view.composing || activeComposing.size > 0) return null;
  const st = viewStates.get(view as object);
  if (st) {
    st.freezeActive = false;
    if (st.idleTimer) {
      clearTimeout(st.idleTimer);
      st.idleTimer = null;
    }
    activeFreeze.delete(view as object);
  } else {
    for (const v of activeFreeze) {
      const vst = viewStates.get(v);
      if (vst) {
        vst.freezeActive = false;
        if (vst.idleTimer) {
          clearTimeout(vst.idleTimer);
          vst.idleTimer = null;
        }
      }
    }
    activeFreeze.clear();
  }
  return imeSafeFlushEffect.of();
}

export function isImeComposingActive(): boolean {
  return activeComposing.size > 0 || activeFreeze.size > 0;
}

/**
 * Best-effort IME guard for ViewPlugins.
 *
 * CodeMirror's `view.composing` is the main signal, but the companion
 * state field can flip on the same event loop turn slightly earlier for
 * some update sequences. Checking both avoids a narrow "first keystroke"
 * window where a decoration rebuild can still sneak through.
 */
export function isImeComposing(update: ViewUpdate): boolean {
  const st = viewStates.get(update.view as object);
  if (st) {
    return update.view.composing || st.composing || st.freezeActive;
  }
  return update.view.composing || activeComposing.size > 0 || activeFreeze.size > 0;
}

export function isImeSafeFlushTransaction(tr: Transaction): boolean {
  return tr.effects.some((effect) => effect.is(imeSafeFlushEffect));
}

function holdImeFreeze(view: EditorView, composing: boolean) {
  const st = getOrCreateViewState(view);
  st.composing = composing;
  if (composing) activeComposing.add(view);
  else activeComposing.delete(view);
  if (!isWindowsImeHost) return;
  st.freezeActive = true;
  activeFreeze.add(view);
  if (st.idleTimer) clearTimeout(st.idleTimer);
  st.idleTimer = setTimeout(() => {
    st.idleTimer = null;
    if (st.composing) return;
    st.freezeActive = false;
    activeFreeze.delete(view);
    view.dispatch({ effects: imeSafeFlushEffect.of() });
  }, composing ? 240 : 180);
}

/**
 * Tracks native composition events in editor state so StateField-based
 * decoration producers can also freeze during IME input. CodeMirror exposes
 * `view.composing` to ViewPlugins, but block widgets must be provided from a
 * StateField, where there is no EditorView.
 */
export function imeCompositionGuard(): Extension {
  return [
    EditorView.domEventHandlers({
      compositionstart(_event, view) {
        holdImeFreeze(view, true);
        return false;
      },
      beforeinput(event: InputEvent, view) {
        if (
          event.isComposing ||
          event.inputType === 'insertCompositionText' ||
          event.inputType === 'deleteCompositionText'
        ) {
          holdImeFreeze(view, true);
        } else if (
          event.inputType === 'insertText' ||
          event.inputType === 'deleteContentBackward' ||
          event.inputType === 'deleteContentForward'
        ) {
          holdImeFreeze(view, false);
        }
        return false;
      },
      compositionend(_event, view) {
        const st = getOrCreateViewState(view);
        st.composing = false;
        activeComposing.delete(view);
        holdImeFreeze(view, false);
        return false;
      },
      compositioncancel(_event, view) {
        const st = getOrCreateViewState(view);
        st.composing = false;
        activeComposing.delete(view);
        holdImeFreeze(view, false);
        return false;
      },
      blur(_event, view) {
        const hadFreeze = activeComposing.has(view) || activeFreeze.has(view);
        clearViewState(view);
        if (hadFreeze) {
          view.dispatch({ effects: imeSafeFlushEffect.of() });
        }
        return false;
      },
      focusout(_event, view) {
        const hadFreeze = activeComposing.has(view) || activeFreeze.has(view);
        clearViewState(view);
        if (hadFreeze) {
          view.dispatch({ effects: imeSafeFlushEffect.of() });
        }
        return false;
      },
    }),
    ViewPlugin.fromClass(class {
      view: EditorView;
      constructor(view: EditorView) { this.view = view; }
      destroy() {
        clearViewState(this.view);
      }
    }),
  ];
}

/**
 * StateField companion to `frozenDuringComposition`. While composition is
 * active, keep the current DecorationSet and only map it through document
 * changes. When composition ends, return null so the caller can rebuild.
 */
export function frozenFieldDuringComposition(
  tr: Transaction,
  current: DecorationSet,
): DecorationSet | null {
  if (activeComposing.size === 0 && activeFreeze.size === 0) return null;
  return current.map(tr.changes);
}
