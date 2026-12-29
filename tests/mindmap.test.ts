// Changing a mind map in its code. Mermaid itself says whether each change did what it was
// meant to, and nothing else.

import assert from "node:assert/strict";
import { test } from "node:test";

import { KINDS } from "../src/ui/diagramKinds.ts";
import { change, isAsMeant, isUnderstood, type MindEdit, readMindmap, topicAt, topicSpan, topicText } from "../src/ui/mindmap.ts";
import { readDb } from "./mermaidModel.ts";

/** `source` after `edit`, checked as the app does. */
async function after(source: string, edit: MindEdit): Promise<string> {
  const changed = change(source, edit);
  if ("problem" in changed) return changed.problem;
  if (changed.code === source) return source;
  const [before, now] = [await readDb(source), await readDb(changed.code)];
  assert.ok(isUnderstood(readMindmap(source)!, before), source);
  assert.ok(isAsMeant(edit, before, now), `${JSON.stringify(edit)}\n${source}\n---\n${changed.code}`);
  assert.ok(isUnderstood(readMindmap(changed.code)!, now), changed.code);
  return changed.code;
}

const START = `mindmap
  root((Topic))
    One idea
      %% mine
      Detail
      box["A (box)"]
        ::icon(fa fa-book)
    Another
`;

test("changes only what it has to", async () => {
  const cases: [MindEdit, string][] = [
    [{ type: "add", to: "topic:0", text: "New" }, START.replace("Another\n", "Another\n    New\n")],
    [{ type: "add", to: "topic:3", text: "New" }, START.replace("fa-book)\n", "fa-book)\n        New\n")],
    [{ type: "follow", after: "topic:1", text: "New" }, START.replace("    Another", "    New\n    Another")],
    [{ type: "follow", after: "topic:0", text: "New" }, START.replace("Another\n", "Another\n    New\n")],
    [{ type: "text", of: "topic:2", text: "Two\nlines (x)" }, START.replace("Detail", "Two<br/>lines #40;x#41;")],
    [{ type: "text", of: "topic:3", text: "A (tin)" }, START.replace("(box)", "(tin)")],
    [{ type: "text", of: "topic:0", text: "It's [this]" }, START.replace("((Topic))", '(("It\'s [this]"))')],
    [{ type: "text", of: "topic:1", text: "  " }, START],
    [{ type: "shape", of: ["topic:1", "topic:2"], shape: "hexagon" }, START.replace("One idea", "{{One idea}}").replace("Detail", "{{Detail}}")],
    [{ type: "shape", of: ["topic:3"], shape: "plain" }, START.replace('box["A (box)"]', "A #40;box#41;")],
    [{ type: "move", of: ["topic:3"], to: "topic:4" }, START.replace(/ {6}box.*\n.*\n/, "") + '      box["A (box)"]\n        ::icon(fa fa-book)\n'],
    [{ type: "move", of: ["topic:4"], to: "topic:2" }, START.replace("    Another\n", "").replace("Detail\n", "Detail\n        Another\n")],
    [{ type: "delete", of: ["topic:1", "topic:2"] }, "mindmap\n  root((Topic))\n    Another\n"],
  ];
  for (const [edit, wanted] of cases) assert.equal(await after(START, edit), wanted, JSON.stringify(edit));
});

test("says why something can't be done", async () => {
  assert.match(await after(START, { type: "delete", of: ["topic:0"] }), /has to stay/);
  assert.match(await after(START, { type: "move", of: ["topic:1"], to: "topic:3" }), /one of its own/);
  for (const source of ["flowchart TD\n  A", "mindmap", "mindmap\n  a\n  b", "mindmap\n  a[b] c", "mindmap\n  a(-b-)"]) {
    const map = readMindmap(source);
    assert.ok(!map || !isUnderstood(map, await readDb(source)), source);
  }
});

test("any text can be written in any shape", async () => {
  const texts = ["1. First", "- a", "a (b) [c] {d}", '"quoted" text', "%% no comment", ":::x", "mindmap of it", "#35; & &amp; <b>", "a\nb", "50% `x`", "čaj 🫖", "::icon(x)", ")("];
  const shapes = ["plain", "square", "round", "circle", "cloud", "bang", "hexagon"] as const;
  for (const shape of shapes) {
    const shaped = await after("mindmap\n  Root\n    a\n      b", { type: "shape", of: ["topic:1"], shape });
    for (const text of texts) {
      const written = await after(shaped, { type: "text", of: "topic:1", text });
      assert.equal(topicText(readMindmap(written)!, "topic:1"), text, `${shape}: ${written}`);
      const plain = await after(written, { type: "shape", of: ["topic:1"], shape: "plain" });
      assert.equal(topicText(readMindmap(plain)!, "topic:1"), text, `${shape} to plain: ${plain}`);
    }
  }
});

test("reads what others have written", async () => {
  const source = 'mindmap\n\tid["`**Root** with\n\t  a second line`"]\n\t\ta\n\n\t\t\tb %% not a comment\n\t\tc[d] %% a comment\n\t\t:::urgent large\n   \n\t\t(e)';
  const map = readMindmap(source)!;
  assert.ok(isUnderstood(map, await readDb(source)));
  assert.equal(topicText(map, "topic:0"), "**Root** with\na second line");
  assert.equal(topicText(map, "topic:2"), "b %% not a comment");
  assert.equal(topicAt(map, source.indexOf("urgent")), "topic:3");
  const { start, end } = topicSpan(map, "topic:3");
  assert.equal(source.slice(start, end), "c[d] %% a comment\n\t\t:::urgent large");
  const added = await after(source, { type: "add", to: "topic:3", text: "x" });
  assert.equal(added, source.replace("large\n", "large\n\t\t\tx\n"));
  const renamed = await after(source, { type: "text", of: "topic:3", text: "z" });
  assert.equal(renamed, source.replace("[d]", "[z]"));
});

test("many changes, one after the other", async () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let source = KINDS.find(({ name }) => name === "Mind map")!.source;
  for (let i = 0; i < 150; i++) {
    const { topics } = readMindmap(source)!;
    const any = () => `topic:${random(topics.length)}`;
    const shapes = ["plain", "square", "round", "circle", "cloud", "bang", "hexagon"] as const;
    const edits: MindEdit[] = [
      { type: "add", to: any(), text: `New ${i}` },
      { type: "follow", after: any(), text: `Next ${i}` },
      { type: "move", of: [any()], to: any() },
      { type: "move", of: [any(), any(), any()], to: any() },
      { type: "shape", of: [any(), any()], shape: shapes[random(shapes.length)] },
      ...(topics.length > 12 ? [{ type: "delete" as const, of: [any(), any()] }] : []),
    ];
    const edit = edits[random(edits.length)];
    const changed = await after(source, edit);
    if (changed.startsWith("mindmap")) source = changed;
  }
  assert.ok(readMindmap(source)!.topics.length > 5, source);
});
