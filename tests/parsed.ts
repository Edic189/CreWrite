import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/** `state` with all of its text parsed. A new one has only what 20 ms were enough for, and
 * the rest comes later: on a busy computer that can be any part of it. */
export function parsed(state: EditorState): EditorState {
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state.update({}).state;
}
