import assert from "node:assert/strict";
import { test } from "node:test";

import { findHeading } from "../src/ui/headings.ts";

const headings = (...lines: string[]) =>
  lines.map((line) => ({ level: line.indexOf(" "), text: line.slice(line.indexOf(" ") + 1) }));

test("finds a heading the ways links name it", () => {
  const list = headings("# Čaj", "## Kako se kuha?", "## C++ & Rust (2026.)", "## 🎉", "## Naslov 1");
  for (const [name, index] of [
    ["Čaj", 0],
    ["C\u030Caj", 0],
    ["Kako se kuha?", 1],
    ["kako-se-kuha", 1],
    ["c--rust-2026", 2],
    ["🎉", 3],
    ["naslov-1", 4],
    ["Kako", -1],
    ["", -1],
    ["🎈", -1],
  ] as const) {
    assert.equal(findHeading(list, name), index, name);
  }
  assert.equal(findHeading([], "Čaj"), -1);
});

test("tells apart headings with the same text", () => {
  const list = headings("# A", "## Uvod", "### Detalji", "# B", "## Uvod", "### Detalji", "## Kraj");
  assert.equal(findHeading(list, "Uvod"), 1);
  assert.equal(findHeading(list, "uvod-1"), 4);
  assert.equal(findHeading(list, "uvod-2"), -1);
  assert.equal(findHeading(list, "B#Uvod"), 4);
  assert.equal(findHeading(list, "B#Uvod#Detalji"), 5);
  assert.equal(findHeading(list, "B#Detalji"), 5); // levels can be left out
  assert.equal(findHeading(list, "A#Kraj"), -1);
  assert.equal(findHeading(list, "Uvod#B"), -1);
});
