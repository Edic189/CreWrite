import assert from "node:assert/strict";
import { test } from "node:test";

import { ascending, lineAt, type LinePlace, topOf } from "../src/ui/lineMap.ts";

test("translates between lines and heights", () => {
  // A heading, then an image that takes one line but a lot of room, then text.
  const places = ascending([[0, 0], [2, 100], [3, 130], [4, 150], [5, 1150], [6, 1170], [7, 1210]]);
  assert.equal(topOf(places, 0), 0);
  assert.equal(topOf(places, 1), 50);
  assert.equal(topOf(places, 4.5), 650);
  assert.equal(topOf(places, 99), 1210);
  assert.equal(lineAt(places, 0), 0);
  assert.equal(lineAt(places, 650), 4.5);
  assert.equal(lineAt(places, 5000), 7);
  for (let top = 0; top <= 1210; top += 7) {
    assert.ok(Math.abs(topOf(places, lineAt(places, top)) - top) < 1e-6);
  }
});

test("the text can start below a title", () => {
  const places = ascending([[0, 60], [2, 100]]);
  assert.equal(topOf(places, 1), 80);
  assert.equal(lineAt(places, 80), 1);
  assert.equal(lineAt(places, 60), 0);
});

test("leaves out places that go back", () => {
  const found: LinePlace[] = [[0, 0], [1, 10], [900, 20], [2, 30], [NaN, 40], [901, 5], [950, 60]];
  assert.deepEqual(ascending(found), [[0, 0], [1, 10], [900, 20], [950, 60]]);
  // An empty note, and lines that take no room.
  assert.equal(topOf(ascending([[0, 0]]), 3), 0);
  assert.equal(lineAt(ascending([[0, 0], [5, 0]]), 0), 5);
  assert.equal(topOf(ascending([[0, 0], [3, 10], [3, 14], [4, 20]]), 3), 14);
});
