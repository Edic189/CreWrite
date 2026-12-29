// Swapping the editor's text without mixing up undo history between notes.
// Works on anything with a state and dispatch, so it's testable without a DOM.

import { history, isolateHistory } from "@codemirror/commands";
import {
  Compartment,
  type EditorState,
  type StateEffect,
  type TransactionSpec,
} from "@codemirror/state";

export interface EditorLike {
  readonly state: EditorState;
  dispatch(spec: TransactionSpec): void;
}

const historyConfig = new Compartment();

/** The undo history extension. Use this instead of a bare `history()`. */
export function resettableHistory() {
  return historyConfig.of(history());
}

/**
 * Show a different note. Undo history is dropped: otherwise ⌘Z would bring back
 * the previous note's text, and autosave would write it into this one.
 */
export function openDoc(
  view: EditorLike,
  content: string,
  effects: StateEffect<unknown>[] = [],
): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: content },
    selection: { anchor: 0 },
    // Removing the history extension discards its state…
    effects: [...effects, historyConfig.reconfigure([])],
  });
  // …and adding it back starts an empty one.
  view.dispatch({ effects: historyConfig.reconfigure(history()) });
}

/** Replace the text of the note that's already open, as one undoable step. Only
 * the part that differs is changed, so the cursor stays where it was. */
export function replaceDoc(view: EditorLike, content: string): void {
  const after = content.replace(/\r\n?/g, "\n"); // as the document stores it
  view.dispatch({
    changes: difference(view.state.doc.toString(), after),
    annotations: isolateHistory.of("full"),
  });
}

/** The one part to change, to have `after` in place of `before`. */
export function difference(before: string, after: string): { from: number; to: number; insert: string } {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end++;
  }
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

/** Does this text end its lines the way Windows does? The editor itself doesn't
 * keep track, and would quietly change every line of such a note. */
export function usesCrlf(content: string): boolean {
  return /^[^\n]*\r\n/.test(content);
}
