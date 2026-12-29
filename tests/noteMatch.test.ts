import assert from "node:assert/strict";
import { test } from "node:test";

import { noteMatcher } from "../src/ui/noteMatch.ts";

const notes = (...paths: string[]) =>
  paths.map((path) => ({ path, name: path.split("/").pop()!.replace(/\.md$/, "") }));

test("finds notes by a few letters", () => {
  const match = noteMatcher(
    notes("pića/Zeleni čaj.md", "pića/Crni c\u030Caj.md", "Čaj.md", "Caj.md", "posao/Plan 2026.md", "Đurđevac.md", "Recaj.md"),
    [],
  );
  const names = (query: string) => match(query).map((m) => m.note.name.normalize("NFC"));
  assert.deepEqual(names("čaj"), ["Čaj", "Caj", "Crni čaj", "Zeleni čaj", "Recaj"]);
  assert.deepEqual(names("caj").slice(2), ["Crni čaj", "Zeleni čaj", "Recaj"]);
  assert.deepEqual(names("ZELENI"), ["Zeleni čaj"]);
  assert.deepEqual(names("caj zel"), ["Zeleni čaj"]); // in any order
  assert.deepEqual(names("zc"), ["Zeleni čaj"]);
  assert.deepEqual(names("p26"), []); // "26" doesn't start a word
  assert.deepEqual(names("p20"), ["Plan 2026"]);
  assert.deepEqual(names("djurdj"), []);
  assert.deepEqual(names("durde"), ["Đurđevac"]);
  assert.deepEqual(names("posao plan"), ["Plan 2026"]);
  assert.deepEqual(names("pića/cr"), ["Crni čaj"]);
  assert.deepEqual(names("xyz"), []);
  assert.deepEqual(match("zca")[0].marks, [0, 7, 8]);
  assert.deepEqual(match("leni")[0].marks, [2, 3, 4, 5]);
});

test("offers recent notes first", () => {
  const match = noteMatcher(notes("a.md", "b.md", "x/plan a.md", "plan b.md"), ["plan b.md", "gone.md", "b.md"]);
  const paths = (query: string) => match(query).map((m) => m.note.path);
  assert.deepEqual(paths(""), ["plan b.md", "b.md", "a.md", "x/plan a.md"]);
  assert.deepEqual(paths("plan"), ["plan b.md", "x/plan a.md"]);
  assert.deepEqual(paths("a"), ["a.md", "x/plan a.md", "plan b.md"]); // a better match still wins
});

test("is quick, whatever is typed", () => {
  const many = Array.from({ length: 5000 }, (_, i) => `mapa ${i % 40}/a a a a a a a a a a a a a a Bilješka ${i}.md`);
  const match = noteMatcher(notes(...many), []);
  const start = performance.now();
  assert.equal(match("aaaaaaaaaaaaaaaaaaaaaaaaab").length, 0);
  assert.equal(match("bilj 4999").length, 1);
  assert.ok(performance.now() - start < 1000);
});
