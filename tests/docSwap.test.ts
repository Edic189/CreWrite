import assert from "node:assert/strict";
import { test } from "node:test";

import { redo, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";

import { openDoc, replaceDoc, resettableHistory } from "../src/ui/docSwap.ts";

function makeView() {
  const view = {
    state: EditorState.create({ extensions: [resettableHistory()] }),
    dispatch(spec: TransactionSpec) {
      view.state = view.state.update(spec).state;
    },
    text: () => view.state.doc.toString(),
    type: (insert: string) => view.dispatch({ changes: { from: 0, insert } }),
    undo: () => undo({ state: view.state, dispatch: (tr) => (view.state = tr.state) }),
    redo: () => redo({ state: view.state, dispatch: (tr) => (view.state = tr.state) }),
  };
  return view;
}

test("undo in a newly opened note can't bring back the previous note", () => {
  const view = makeView();
  openDoc(view, "note A");
  view.type("edited ");
  openDoc(view, "note B");

  assert.equal(view.undo(), false);
  assert.equal(view.redo(), false);
  assert.equal(view.text(), "note B");
});

test("undo stops at the text the note was opened with", () => {
  const view = makeView();
  openDoc(view, "note A");
  openDoc(view, "note B");
  view.type("typed ");
  assert.equal(view.text(), "typed note B");

  view.undo();
  assert.equal(view.text(), "note B");
  assert.equal(view.undo(), false);
});

test("replacing the open note's text is one undo step of its own", () => {
  const view = makeView();
  openDoc(view, "- [ ] task");
  view.type("intro ");
  replaceDoc(view, "intro - [x] task");

  view.undo();
  assert.equal(view.text(), "intro - [ ] task");
  view.undo();
  assert.equal(view.text(), "- [ ] task");
});
