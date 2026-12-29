import assert from "node:assert/strict";
import { test } from "node:test";

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";

import { noteSyntax } from "../src/ui/noteSyntax.ts";
import {
  addColumn,
  addRow,
  alignColumn,
  alignments,
  cellAt,
  type Edit,
  readRow,
  removeColumn,
  removeRow,
  tableAt,
} from "../src/ui/tableText.ts";

function stateOf(doc: string): EditorState {
  const state = EditorState.create({ doc, extensions: markdown({ base: markdownLanguage, extensions: noteSyntax }) });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

/** What `text` is after `edit`, with "¦" where the cursor goes. */
function after(state: EditorState, { changes, anchor }: Edit): string {
  const text = state.update({ changes }).state.doc.toString();
  return `${text.slice(0, anchor)}¦${text.slice(anchor)}`;
}

test("a row is taken apart where its cells are", () => {
  const cells = (text: string) => readRow(text, 0).cells.map(({ from, to }) => [from, text.slice(from, to)]);
  assert.deepEqual(cells("| a | b c |"), [[2, "a"], [6, "b c"]]);
  assert.deepEqual(cells("a|b"), [[0, "a"], [2, "b"]]);
  assert.deepEqual(cells("|a|"), [[1, "a"]]);
  assert.deepEqual(cells("|  || x |  "), [[2, ""], [4, ""], [6, "x"]]);
  assert.deepEqual(cells("| a \\| b | [[c\\|d]]"), [[2, "a \\| b"], [11, "[[c\\|d]]"]]);
  assert.deepEqual(cells("| a | b"), [[2, "a"], [6, "b"]]);
  assert.deepEqual(cells("|"), [[1, ""]]);
  for (const text of ["| a | b |  ", "a | b", "|a", "||"]) {
    const { cells } = readRow(text, 5);
    assert.equal(cells[0].start, 5, text);
    assert.equal(cells[cells.length - 1].end, 5 + text.length, text);
    cells.forEach((cell, i) => assert.equal(cell.end, cells[i + 1]?.start ?? cell.end));
  }
});

const TABLE = "text\n\n| a | b |\n|:--|--:|\n| c | d |\n\nafter";

test("finds the cell at a place", () => {
  const state = stateOf(TABLE);
  const at = (text: string, offset = 0) => {
    const place = cellAt(state, TABLE.indexOf(text) + offset);
    return place && [place.row, place.column];
  };
  assert.deepEqual(at("| a"), [0, 0]);
  assert.deepEqual(at("a |", 1), [0, 0]);
  assert.deepEqual(at("b |", 3), [0, 1]);
  assert.deepEqual(at("--:|"), [-1, 1]);
  assert.deepEqual(at("d |", 3), [1, 1]);
  assert.equal(at("after"), null);
  assert.equal(cellAt(state, 5), null, "the empty line before");
  assert.deepEqual(alignments(tableAt(state, 10)!, state), ["left", "right"]);
  assert.equal(tableAt(stateOf("a | b\n"), 2), null);
});

test("adds and removes rows and columns", () => {
  const state = stateOf(TABLE);
  const table = tableAt(state, 10)!;
  const lines = (edit: Edit) => after(state, edit).split("\n").slice(2, -2);
  assert.deepEqual(lines(addRow(state, table, 0)), ["| a | b |", "|:--|--:|", "| ¦ |  |", "| c | d |"]);
  assert.deepEqual(lines(addRow(state, table, 1)), ["| a | b |", "|:--|--:|", "| c | d |", "| ¦ |  |"]);
  assert.deepEqual(lines(removeRow(state, table, 1)), ["| a¦ | b |", "|:--|--:|"]);
  assert.deepEqual(lines(addColumn(state, table, 0, 1)), ["|  | a | b |", "| --- |:--|--:|", "| ¦ | c | d |"]);
  assert.deepEqual(lines(addColumn(state, table, 2, 0)), ["| a | b | ¦ |", "|:--|--:| --- |", "| c | d |  |"]);
  assert.deepEqual(lines(removeColumn(state, table, 0, 1)), ["| b |", "|--:|", "| ¦d |"]);
  assert.deepEqual(lines(removeColumn(state, table, 1, 0)), ["| ¦a |", "|:--|", "| c |"]);
  const aligned = state.update({ changes: alignColumn(table, 1, "center") }).state.doc.line(4).text;
  assert.equal(aligned, "|:--|:---:|");
});

test("tables without outer lines, with short rows, and in a quote", () => {
  const plain = stateOf("a | b\n--- | ---\nc\n");
  const table = tableAt(plain, 0)!;
  assert.equal(after(plain, addColumn(plain, table, 1, 1)), "|a |  | b|\n|--- | --- | ---|\n|c| ¦ |\n");
  const quoted = stateOf("> | a |\n> |---|\n> | b |");
  assert.equal(after(quoted, addRow(quoted, tableAt(quoted, 4)!, 1)), "> | a |\n> |---|\n> | b |\n> | ¦ |");
  assert.equal(after(quoted, removeRow(quoted, tableAt(quoted, 4)!, 1)), "> | a¦ |\n> |---|");
});
