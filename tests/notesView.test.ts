import assert from "node:assert/strict";
import { test } from "node:test";

import { dateLabel, deletionName, folderCounts, linkKey, linkKeys, newNotePath, noteName, notesIn, parentDir, type View } from "../src/notesView.ts";
import type { NoteInfo } from "../src/types.ts";

const now = new Date(2026, 11, 29, 15, 0).getTime();
const at = (...date: [number, number, number, number?, number?]) => new Date(...date).getTime();
const note = (path: string, modified: number, ...tags: string[]): NoteInfo => ({ path, excerpt: "", modified, tags });

const notes = [
  note("Dnevnik.md", at(2026, 11, 29, 0, 0)),
  note("posao/Plan.md", at(2026, 11, 29, 11, 52), "posao", "Plan"),
  note("posao/2027/Ponude.md", at(2026, 11, 28, 23, 59), "posao"),
  note("posao 2/Staro.md", at(2025, 5, 1)),
];

test("a view has its notes, the last changed first", () => {
  const paths = (view: View) => notesIn(notes, view, now).map((n) => noteName(n.path));
  assert.deepEqual(paths({ kind: "all" }), ["Plan", "Dnevnik", "Ponude", "Staro"]);
  assert.deepEqual(paths({ kind: "today" }), ["Plan", "Dnevnik"]);
  assert.deepEqual(paths({ kind: "folder", path: "posao" }), ["Plan", "Ponude"]);
  assert.deepEqual(paths({ kind: "tag", tag: "plan" }), ["Plan"]);
  assert.deepEqual(paths({ kind: "tag", tag: "nema" }), []);
});

test("a folder counts the notes in its subfolders too", () => {
  assert.deepEqual(Object.fromEntries(folderCounts(notes)), { posao: 2, "posao 2": 1, "posao/2027": 1 });
  assert.equal(parentDir("posao/2027/Ponude.md"), "posao/2027");
  assert.equal(parentDir("Dnevnik.md"), "");
});

test("dates are as short as they can be", () => {
  assert.match(dateLabel(at(2026, 11, 29, 11, 52), now), /^Today, 11[:.]52/);
  assert.equal(dateLabel(at(2026, 11, 28, 0, 0), now), "Yesterday");
  assert.equal(dateLabel(at(2026, 11, 22), now), "22 December");
  assert.equal(dateLabel(at(2025, 11, 31), at(2026, 0, 1)), "Yesterday");
  assert.equal(dateLabel(at(2025, 5, 1), now), "1 June 2025");
  assert.equal(dateLabel(at(2025, 5, 1, 9, 5), now, true), "1 June 2025, 09:05");
  assert.equal(dateLabel(at(2026, 11, 28, 14, 31), now, true), "Yesterday, 14:31");
});

test("a new note gets a name that is free", () => {
  assert.equal(newNotePath("", []), "Untitled.md");
  assert.equal(newNotePath("Škola", ["Untitled.md"]), "Škola/Untitled.md");
  assert.equal(newNotePath("Škola", ["S\u030ckola/untitled.md", "Škola/Untitled 2.md"]), "Škola/Untitled 3.md");
});

test("links find notes by name or path, however they are written", () => {
  const known = linkKeys(notes);
  for (const target of ["Ponude", "ponude", "posao/2027/Ponude", "Posao/2027/ponude.md", "posao\\2027\\Ponude", "Dnevnik.markdown"])
    assert.ok(known.has(linkKey(target)), target);
  for (const target of ["2027/Ponude", "Ponuda", ""]) assert.ok(!known.has(linkKey(target)), target);
  assert.equal(linkKey("S\u030ckola"), linkKey("\u0160kola"));
});

test("what was deleted at once is called by its note or folder", () => {
  assert.deepEqual(deletionName(["Projects/a.md"]), { name: "a", details: "Projects" });
  assert.deepEqual(deletionName(["a.md"]), { name: "a", details: "" });
  assert.deepEqual(deletionName(["Projects/Old/a.md", "Projects/Old/pic.png"]), { name: "Old", details: "1 note" });
  assert.deepEqual(deletionName(["Projects/Old/a.md", "Projects/New/b.md"]), { name: "Projects", details: "2 notes" });
  assert.deepEqual(deletionName(["Projects/a.md", "Projects 2/b.md"]), { name: "2 notes", details: "" });
});
