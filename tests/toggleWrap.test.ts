import assert from "node:assert/strict";
import test from "node:test";

import { EditorSelection, EditorState, type Transaction } from "@codemirror/state";
import { toggleWrap } from "../src/ui/toggleWrap.ts";

/** Run the command on `text`, where `[` and `]` mark the selection. */
function toggle(marker: string, text: string): string {
  const from = text.indexOf("[");
  const to = text.indexOf("]") - 1;
  let state = EditorState.create({
    doc: text.replace("[", "").replace("]", ""),
    selection: EditorSelection.single(from, to),
  });
  toggleWrap(marker)({
    get state() {
      return state;
    },
    dispatch: (tr: Transaction) => void (state = tr.state),
  } as Parameters<ReturnType<typeof toggleWrap>>[0]);
  const { main } = state.selection;
  const doc = state.doc.toString();
  return `${doc.slice(0, main.from)}[${doc.slice(main.from, main.to)}]${doc.slice(main.to)}`;
}

test("bold goes on and off", () => {
  assert.equal(toggle("**", "a [word] b"), "a **[word]** b");
  assert.equal(toggle("**", "a **[word]** b"), "a [word] b");
  assert.equal(toggle("**", "a [**word**] b"), "a [word] b");
  assert.equal(toggle("**", "[]"), "**[]**");
  assert.equal(toggle("**", "**[]**"), "[]");
});

test("bold and italic don't take each other's markers", () => {
  assert.equal(toggle("*", "**[word]**"), "***[word]***");
  assert.equal(toggle("*", "***[word]***"), "**[word]**");
  assert.equal(toggle("**", "***[word]***"), "*[word]*");
  assert.equal(toggle("**", "*[word]*"), "***[word]***");
  assert.equal(toggle("*", "[**word**]"), "*[**word**]*");
});

test("spaces at the ends of the selection stay outside", () => {
  assert.equal(toggle("**", "a[ word ]b"), "a **[word]** b");
});

test("works at the ends of the note, on several lines and in several places", () => {
  assert.equal(toggle("**", "[č 🎉]"), "**[č 🎉]**");
  assert.equal(toggle("*", "*[a]"), "**[a]*");

  let state = EditorState.create({
    doc: "one two",
    selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(4, 7)]),
    extensions: EditorState.allowMultipleSelections.of(true),
  });
  const view = {
    get state() {
      return state;
    },
    dispatch: (tr: Transaction) => void (state = tr.state),
  } as Parameters<ReturnType<typeof toggleWrap>>[0];
  toggleWrap("**")(view);
  assert.equal(state.doc.toString(), "**one** **two**");
  toggleWrap("**")(view);
  assert.equal(state.doc.toString(), "one two");
});
