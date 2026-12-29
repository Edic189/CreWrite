import assert from "node:assert/strict";
import { test } from "node:test";

import { followHeadings, newNames, type PlacedHeading, renamedHeadings } from "../src/ui/headingNames.ts";
import { headingText } from "../src/ui/headings.ts";

/** The headings of a note, as the editor gives them. */
function read(note: string): PlacedHeading[] {
  let from = 0;
  return note.split("\n").flatMap((line) => {
    const at = from;
    from += line.length + 1;
    const level = /^(#+) /.exec(line)?.[1].length;
    return level ? [{ level, text: headingText(line), from: at, to: at + line.length }] : [];
  });
}

/** The new names of `names` when each heading of `before` that is named in `renamed` gets
 * the name that it has there, in its place. */
function rename(before: string, after: string, names: string[]): Record<string, string> {
  const [old, now] = [read(before), read(after)];
  // Its line is the same one; the places before it have moved.
  const lines = (note: string, at: number) => note.slice(0, at).split("\n").length;
  const moved = old.map((heading) => {
    const there = now.find(({ from }) => lines(after, from) === lines(before, heading.from));
    return { ...heading, from: there?.from ?? -1 };
  });
  const renaming = { before: old, after: now, now: followHeadings(moved, now) };
  return Object.fromEntries(newNames(names, renaming));
}

test("reads the text of a heading", () => {
  for (const [line, text] of [
    ["## Kako se kuha?", "Kako se kuha?"],
    ["# C# i F# ##", "C# i F#"],
    ["> - ## **Važno**: `kod`", "Važno: kod"],
    ["### [[Čaj|Zeleni]] i [x](a.md)", "Zeleni i x"],
    ["Naslov", "Naslov"],
    ["#", ""],
  ]) {
    assert.equal(headingText(line), text, line);
  }
});

test("links get the new name the way the old one was written", () => {
  const names = ["Kako se kuha?", "kako-se-kuha", "Kraj", "nema", "^blok"];
  assert.deepEqual(rename("# Čaj\n## Kako se kuha?\n## Kraj", "# Čaj\n## Priprema: [nova] #1\n## Kraj", names), {
    "Kako se kuha?": "Priprema: nova 1",
    "kako-se-kuha": "priprema-nova-1",
  });
});

test("links that still lead there stay as they are", () => {
  assert.deepEqual(rename("## Kako se kuha", "## Kako se kuha?", ["Kako se kuha", "kako-se-kuha"]), {});
  assert.deepEqual(rename("## A\n## B", "## A\n\n## B", ["A", "B"]), {});
});

test("tells apart headings with the same name", () => {
  const before = "# A\n## Uvod\n# B\n## Početak";
  const after = "# A\n## Uvod\n# B\n## Uvod";
  assert.deepEqual(rename(before, after, ["Početak", "početak", "B#Početak", "Uvod"]), {
    Početak: "B#Uvod",
    početak: "uvod-1",
    "B#Početak": "B#Uvod",
  });
  // Links through a heading above it.
  assert.deepEqual(rename("# A\n## Uvod\n# B\n## Uvod", "# A\n## Uvod\n# C\n## Uvod", ["B#Uvod", "A#Uvod", "B"]), {
    "B#Uvod": "C#Uvod",
    B: "C",
  });
});

test("follows a heading that was moved", () => {
  const before = read("## A\na\n## B\nb\n## C");
  // "A" was cut and put at the end: what was at its place is "B" now.
  const after = read("## B\nb\n## C\n## A\na");
  const moved = [{ ...before[0], from: 0 }, { ...before[1], from: 0 }, { ...before[2], from: after[1].from }];
  const now = followHeadings(moved, after);
  assert.deepEqual(now, [2, 0, 1]);
  assert.deepEqual(renamedHeadings({ before, after, now }), []);
});

test("a heading that was deleted wasn't renamed", () => {
  const before = read("## A\n## B");
  const after = read("## B");
  // Both are where "B" is now.
  const now = followHeadings(before.map((heading) => ({ ...heading, from: 0 })), after);
  assert.deepEqual(now, [-1, 0]);
  assert.deepEqual(newNames(["A", "B"], { before, after, now }), new Map());
});
