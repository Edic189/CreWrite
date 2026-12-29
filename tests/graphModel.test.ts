import assert from "node:assert/strict";
import test from "node:test";

import type { GraphData } from "../src/types.ts";
import { around, fit, graphNotes, linksAmong, TakenPlaces } from "../src/ui/graphModel.ts";

/** Notes named by single letters; "ab" is a link from a to b. */
function data(names: string, links: string[]): GraphData {
  return {
    nodes: [...names].map((name) => ({ id: `dir/${name}.md`, label: "A title", tags: [], degree: 0 })),
    edges: links.map(([a, b]) => ({ source: `dir/${a}.md`, target: `dir/${b}.md` })),
  };
}
const names = (notes: { name: string }[]) => notes.map(({ name }) => name).sort().join("");

test("notes are called as their files, and know what they are linked with", () => {
  const [a, b, c] = graphNotes(data("abc", ["ab", "ca"]));
  assert.equal(a.name, "a");
  assert.equal(names([...a.linked]), "bc");
  assert.equal(names([...b.linked]), "a");
  assert.equal(names([...c.linked]), "a");
});

test("two notes that link to each other have one link", () => {
  const notes = graphNotes(data("abc", ["ab", "ba", "bc", "aa", "ax"]));
  assert.deepEqual(linksAmong(notes).map(({ source, target }) => source.name + target.name), ["ab", "bc"]);
});

test("links to notes that aren't shown are left out", () => {
  const [a, , c] = graphNotes(data("abc", ["ab", "bc", "ac"]));
  assert.deepEqual(linksAmong([a, c]).map(({ source, target }) => source.name + target.name), ["ac"]);
});

test("finds the notes around one, step by step", () => {
  const [a] = graphNotes(data("abcdexy", ["ab", "cb", "cd", "da", "de", "xy"]));
  assert.equal(names(around(a, 0)), "a");
  assert.equal(names(around(a, 1)), "abd");
  assert.equal(names(around(a, 2)), "abcde");
  assert.equal(names(around(a, 9)), "abcde");
});

test("a label takes only a free place", () => {
  const box = (left: number, top: number) => ({ left, top, right: left + 100, bottom: top + 16 });
  const places = new TakenPlaces();
  assert.ok(places.take(box(0, 0)));
  assert.ok(!places.take(box(99, 15)));
  assert.ok(!places.take(box(-99, -15)));
  assert.ok(places.take(box(100, 0)), "side by side");
  assert.ok(places.take(box(0, 16)), "one below the other");
  places.add(box(500, 500));
  assert.ok(!places.take(box(450, 490)));
  assert.ok(places.take(box(450, 470)), "what didn't fit takes no place");
});

test("everything fits into the window", () => {
  const notes = graphNotes(data("abc", []));
  [[-3000, 50], [1000, 900], [0, -700]].forEach(([x, y], i) => Object.assign(notes[i], { x, y }));
  const { scale, left, top } = fit(notes, 800, 600, 70, 1.3);
  for (const { x, y } of notes) {
    assert.ok(x * scale + left >= 69.9 && x * scale + left <= 730.1);
    assert.ok(y * scale + top >= 69.9 && y * scale + top <= 530.1);
  }
  const single = fit(notes.slice(0, 1), 800, 600, 70, 1.3);
  assert.deepEqual([single.scale, notes[0].x * 1.3 + single.left, notes[0].y * 1.3 + single.top], [1.3, 400, 300]);
  assert.deepEqual(fit([], 800, 600, 70, 1.3), { scale: 1, left: 400, top: 300 });
});
