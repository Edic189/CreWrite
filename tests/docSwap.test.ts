import assert from "node:assert/strict";
import { test } from "node:test";

import { redo, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";

import { openDoc, replaceDoc, resettableHistory, usesCrlf } from "../src/ui/docSwap.ts";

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

test("replacing the text keeps the cursor where it was", () => {
  const replaceAt = (before: string, cursor: number, after: string) => {
    const view = makeView();
    openDoc(view, before);
    view.dispatch({ selection: { anchor: cursor } });
    replaceDoc(view, after);
    assert.equal(view.text(), after.replace(/\r\n/g, "\n"));
    return view.state.selection.main.head;
  };
  assert.equal(replaceAt("see [[Old]] here", 16, "see [[Newer]] here"), 18);
  assert.equal(replaceAt("a\nsee [[Old]]", 1, "a\nsee [[N]]"), 1);
  assert.equal(replaceAt("a\r\nb", 3, "a\r\nXb"), 4);
  assert.equal(replaceAt("aaa", 3, "aa"), 2);
  assert.equal(replaceAt("🎉", 2, "🎊"), 2);
  assert.equal(replaceAt("same", 2, "same"), 2);
  assert.equal(replaceAt("text", 4, ""), 0);
});

test("recognizes Windows line breaks", () => {
  assert.equal(usesCrlf("a\r\nb"), true);
  assert.equal(usesCrlf("a\nb\r\n"), false);
  assert.equal(usesCrlf("one line"), false);
});
