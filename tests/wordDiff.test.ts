import assert from "node:assert/strict";
import { test } from "node:test";

import { type DiffLine, diffPieces, diffWords } from "../src/ui/wordDiff.ts";

const marked = (pieces: [string, boolean][]) => pieces.map(([text, differs]) => (differs ? `[${text}]` : text)).join("");
const words = (before: string, after: string) => diffWords(before, after).map(marked);

test("only the words that differ are marked", () => {
  assert.deepEqual(words("We stay in Split for a week.", "We stay in Komiža for a week."), [
    "We stay in [Split] for a week.",
    "We stay in [Komiža] for a week.",
  ]);
  assert.deepEqual(words("Bring a book.", "Bring a very long book."), ["Bring a book.", "Bring a [very long ]book."]);
  assert.deepEqual(words("kašalj, čaj", "kašalj i čaj"), ["kašalj[,] čaj", "kašalj[ i] čaj"]);
  assert.deepEqual(words("same", "same"), ["same", "same"]);
});

test("lines with little in common are not compared", () => {
  assert.deepEqual(words("The ferry leaves at noon.", "Milk, eggs, flour"), [
    "The ferry leaves at noon.",
    "Milk, eggs, flour",
  ]);
  const long = "a b ".repeat(2000);
  assert.deepEqual(words(`x${long}y`, `z${long.replaceAll("a", "c")}w`)[0], `x${long}y`);
});

test("a removed line is compared with the one in its place", () => {
  const lines: DiffLine[] = [
    [" ", "# Trip"],
    ["-", "Room for six nights"],
    ["-", "Gone for good"],
    ["+", "Room for seven nights"],
    [" ", "end"],
    ["+", "new"],
  ];
  assert.deepEqual(diffPieces(lines).map(marked), [
    "# Trip",
    "Room for [six] nights",
    "Gone for good",
    "Room for [seven] nights",
    "end",
    "new",
  ]);
});
