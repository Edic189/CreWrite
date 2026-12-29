import assert from "node:assert/strict";
import { test } from "node:test";

import { NoteHistory } from "../src/noteHistory.ts";

function visited(...paths: string[]): NoteHistory {
  const history = new NoteHistory();
  paths.forEach((path) => history.visit(path));
  return history;
}

test("goes back and forward like a browser", () => {
  const history = visited("A", "B", "B", "C");
  assert.deepEqual([history.peek(-1), history.peek(1)], ["B", undefined]);
  history.go(-1);
  history.go(-1);
  assert.deepEqual([history.peek(-1), history.peek(1)], [undefined, "B"]);
  history.go(-1); // there is nothing further back
  assert.equal(history.peek(1), "B");
  // Opening another note from here drops the way forward.
  history.visit("D");
  assert.deepEqual([history.peek(-1), history.peek(1)], ["A", undefined]);
});

test("follows notes that are moved, and forgets those that are gone", () => {
  const history = visited("x/A", "B", "x/A", "C");
  history.moved("x", "y");
  assert.equal(history.peek(-1), "y/A");
  history.keepOnly((path) => path !== "B");
  assert.equal(history.peek(-1), "y/A");
  history.go(-1);
  assert.deepEqual([history.peek(-1), history.peek(1)], [undefined, "C"]);
  // The open note itself is gone: back leads to the one before it.
  const gone = visited("A", "B");
  gone.keepOnly((path) => path !== "B");
  gone.visit("C");
  assert.equal(gone.peek(-1), "A");
  gone.keepOnly(() => false);
  assert.deepEqual([gone.peek(-1), gone.peek(1)], [undefined, undefined]);
});
