// Swapping the editor's text without mixing up undo history between notes.
// Works on anything with a state and dispatch, so it's testable without a DOM.

import { history, isolateHistory } from "@codemirror/commands";
import {
  Compartment,
  type EditorState,
  type StateEffect,
  type TransactionSpec,
} from "@codemirror/state";

interface EditorLike {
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

/** Replace the text of the note that's already open, as one undoable step. */
export function replaceDoc(view: EditorLike, content: string): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: content },
    selection: { anchor: 0 },
    annotations: isolateHistory.of("full"),
  });
}
