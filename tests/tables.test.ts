import assert from "node:assert/strict";
import { test } from "node:test";

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { type EditorView, type KeyBinding, keymap } from "@codemirror/view";

import { noteSyntax } from "../src/ui/noteSyntax.ts";
import { tableActions, tableCells } from "../src/ui/tables.ts";

const extensions = [markdown({ base: markdownLanguage, extensions: noteSyntax }), tableCells];

/** An editor with `text`, in which `¦` is the cursor, or `«` and `»` the selection. */
function editor(text: string) {
  const doc = text.replace(/[«»¦]/g, "");
  const anchor = Math.max(text.indexOf("¦"), text.indexOf("«"));
  const head = text.includes("»") ? text.indexOf("»") - 1 : anchor;
  let state = EditorState.create({ doc, selection: { anchor, head }, extensions });
  const dispatch = (spec: TransactionSpec) => {
    ensureSyntaxTree(state, state.doc.length, 5000);
    state = state.update(spec).state;
    ensureSyntaxTree(state, state.doc.length, 5000);
  };
  dispatch({});
  const view = {
    get state() {
      return state;
    },
    dispatch,
    focus() {},
  } as unknown as EditorView;
  const bindings = () => state.facet(keymap).flat() as KeyBinding[];
  return {
    view,
    press(name: string) {
      const [key, isShift] = [name.replace("Shift-", ""), name.startsWith("Shift-")];
      return bindings().some((own) => own.key === key && (isShift ? own.shift : own.run)?.(view));
    },
    type(insert: string) {
      dispatch({ ...state.replaceSelection(insert), userEvent: "input.type" });
    },
    remove(from: string, to = from) {
      const all = state.doc.toString();
      dispatch({ changes: { from: all.indexOf(from), to: all.indexOf(to) + to.length }, userEvent: "delete" });
    },
    go(by: number) {
      dispatch({ selection: { anchor: state.selection.main.head + by }, userEvent: "select" });
    },
    shown() {
      const { from, to } = state.selection.main;
      const all = state.doc.toString();
      return all.slice(0, from) + (from === to ? "¦" : `«${all.slice(from, to)}»`) + all.slice(to);
    },
  };
}

const head = "| a | bb |\n|---|---|\n";
/** The rows under the header after `keys`. */
function pressed(rows: string, ...keys: string[]): string {
  const { press, shown } = editor(head + rows);
  for (const key of keys) press(key);
  return shown().replace(head, "");
}

test("Tab and Enter go through the cells and add rows", () => {
  assert.equal(pressed("| ¦c | d |", "Tab"), "| c | «d» |");
  assert.equal(pressed("| ¦c | d |", "Shift-Tab"), "| a | «bb» |\n|---|---|\n| c | d |");
  assert.equal(pressed("| c | d¦ |", "Tab"), "| c | d |\n| ¦ |  |");
  assert.equal(pressed("| c | d¦ |", "Enter"), "| c | d |\n|  | ¦ |");
  assert.equal(pressed("| c | d¦ |", "Enter", "Enter"), "| c | d |\n\n¦");
  assert.equal(pressed("| c | d¦ |\n\nx", "Shift-Enter"), "| c | d<br>¦ |\n\nx");
  const { press, shown } = editor("| x | y |¦");
  press("Enter");
  assert.equal(shown(), "| x | y |\n| --- | --- |\n| ¦ |  |");
  assert.equal(editor("```\n| x | y |¦\n```").press("Enter"), false);
  assert.equal(editor("a¦").press("Tab"), false);
});

test("deleting stays within a cell", () => {
  assert.equal(pressed("| c | ¦d |", "Backspace"), "| c¦ | d |");
  assert.equal(pressed("| c | d |\n| ¦ |  |", "Backspace"), "| c | d¦ |");
  assert.equal(editor(`${head}| c¦ | d |`).press("Delete"), true);
  assert.equal(editor(`${head}| c¦c | d |`).press("Backspace"), false, "as anywhere");
  assert.equal(pressed("| c | d |\n¦", "Backspace"), "| c | d¦ |");
  assert.equal(pressed("| c | d |\n¦\nx", "Backspace"), "| c | d¦ |\n\nx", "or x would be a row");
  assert.equal(pressed("| c | d |\n\n¦x", "Backspace"), "| c | d¦ |\n\nx");
});

test("the cursor is never between the cells", () => {
  const { go, view } = editor(`¦\n${head}| c |  |\n\nx`);
  const at = () => view.state.selection.main.head;
  const places = [];
  while (at() < view.state.doc.length) {
    go(1);
    places.push(at());
  }
  // Before and after "a", "b", "b", "c", in the empty cell and under the table.
  assert.deepEqual(places, [3, 4, 7, 8, 9, 24, 25, 28, 31, 32, 33]);
  const back = [];
  while (at() > 0) {
    go(-1);
    back.push(at());
  }
  assert.deepEqual(back, [32, 31, 28, 25, 24, 9, 8, 7, 4, 3, 0]);
  const onlyHeader = editor("| a¦ |\n|---|\n\nx");
  onlyHeader.go(8);
  assert.equal(onlyHeader.shown(), "| a |\n|---|\n¦\nx", "over the line under the header");
});

test("what is written can't break the table", () => {
  const typed = (text: string, insert: string) => {
    const { type, shown } = editor(text);
    for (const part of insert.split("·")) type(part);
    return shown();
  };
  assert.equal(typed(`${head}| c | d¦ |`, "|"), `${head}| c | d\\|¦ |`);
  assert.equal(typed(`${head}| c | d¦ |`, "x\ny | z"), `${head}| c | dx<br>y \\| z¦ |`);
  assert.equal(typed(`${head}| c | d¦ |`, " ·e"), `${head}| c | d e¦ |`, "a space before a word");
  assert.equal(typed("| a | b«b |\n|---|---|\n| c | d» |", "x"), "| a | bx¦ |\n|---|---|\n|  |  |");
  assert.equal(typed(`${head}| c | d |\n¦\nx`, "č·a"), `${head}| c | d |\n\nča¦\nx`);
  assert.equal(typed("> | a |\n> |---|\n> | c |\n> ¦", "t"), "> | a |\n> |---|\n> | c |\n> \n> t¦");
  assert.equal(typed(`${head}| c | d |\n¦`, "| e"), `${head}| c | d |\n| e¦`, "a row written by hand");

  const cut = editor(`${head}| c | ¦d |`);
  cut.remove("c | ");
  assert.equal(cut.shown(), `${head}| c | ¦d |`, "⌥⌫ at the start of a cell");
  const whole = editor(`¦x\n\n${head}| c | d |`);
  whole.remove("| a", "| d |");
  assert.equal(whole.shown(), "¦x\n\n");
});

test("the header stays the header", () => {
  const move = (text: string, spec: (state: EditorState) => TransactionSpec) => {
    const { view, shown } = editor(text);
    view.dispatch(spec(view.state));
    return shown();
  };
  const up = ({ doc, selection }: EditorState): TransactionSpec => {
    const line = doc.lineAt(selection.main.head);
    const above = doc.line(line.number - 1);
    return {
      changes: { from: above.from, to: line.to, insert: `${line.text}\n${above.text}` },
      selection: { anchor: above.from },
      userEvent: "move.line",
    };
  };
  assert.equal(move(`${head}| ¦c | d |`, up), `${head}| ¦c | d |`);
  assert.equal(move(`${head}| c | d |\n| ¦e | f |`, up), `${head}¦| e | f |\n| c | d |`);
});

test("the menu of a table", () => {
  const after = (text: string, label: string) => {
    const { view, shown } = editor(text);
    const action = tableActions(view)
      .flat()
      .find((own) => own.label === label);
    assert.ok(action, label);
    action.run();
    return shown();
  };
  assert.equal(after(`${head}| ¦c | d |`, "Add row below"), `${head}| c | d |\n| ¦ |  |`);
  assert.equal(after(`${head}| c | ¦d |`, "Align right"), "| a | bb |\n|---|---:|\n| c | ¦d |");
  assert.equal(after(`${head}| ¦c | d |`, "Delete column"), "| bb |\n|---|\n| ¦d |");
  assert.equal(after(`x\n\n${head}| ¦c | d |`, "Delete table"), "x\n\n¦");
  const labels = (text: string) => tableActions(editor(text).view).flat().map(({ label }) => label);
  assert.ok(!labels(`| ¦a |\n|---|\n| b |`).some((label) => /Delete (row|column)|above/.test(label)));
  assert.deepEqual(labels("¦x"), []);
});
