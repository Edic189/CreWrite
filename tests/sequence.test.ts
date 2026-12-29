// Changing a sequence diagram in its code. Mermaid itself says whether each change did what
// it was meant to, and nothing else.

import assert from "node:assert/strict";
import { test } from "node:test";

import { KINDS } from "../src/ui/diagramKinds.ts";
import { type BlockWord, change, isAsMeant, isUnderstood, partAt, partSpan, partText, readSequence, type SeqEdit } from "../src/ui/sequence.ts";
import { readDb } from "./mermaidModel.ts";

/** `source` after `edit`, checked as the app does. */
async function after(source: string, edit: SeqEdit): Promise<string> {
  const changed = change(source, edit);
  if ("problem" in changed) return changed.problem;
  if (changed.code === source) return source;
  const [before, now] = [await readDb(source), await readDb(changed.code)];
  assert.ok(isUnderstood(readSequence(source)!, before), source);
  const about = `${JSON.stringify(edit)}\n${source}\n---\n${changed.code}`;
  assert.ok(isAsMeant(source, edit, before, now, changed.created), about);
  assert.ok(isUnderstood(readSequence(changed.code)!, now), changed.code);
  return changed.code;
}

const START = `sequenceDiagram
  %% mine
  participant A as Ana
  participant B
  A->>B: One
  loop Every day
    B-->>A: Two
    Note over A,B: Three
  end
  A->>B: Four
`;

test("changes only what it has to", async () => {
  const cases: [SeqEdit, string][] = [
    [{ type: "participant", as: "participant", text: "New" }, START.replace("B\n", "B\n  participant C as New\n")],
    [{ type: "participant", as: "database", text: "Data", after: "A" }, START.replace("Ana\n", 'Ana\n  participant C@{ "type" : "database" } as Data\n')],
    [{ type: "message", from: "A", to: "A", text: "Hm" }, `${START}  A->>A: Hm\n`.replace("Four\n  A->>A: Hm\n", "Four\n  A->>A: Hm\n")],
    [{ type: "message", from: "B", to: "A", text: "Hi", op: "-->>", after: 0 }, START.replace("One\n", "One\n  B-->>A: Hi\n")],
    [{ type: "message", from: "B", to: "A", text: "Hi", after: 1 }, START.replace("day\n", "day\n    B->>A: Hi\n")],
    [{ type: "message", from: "B", to: "A", text: "Hi", after: 4 }, START.replace("end\n", "end\n  B->>A: Hi\n")],
    [{ type: "message", from: "B", to: "A", text: "Hi", after: -1 }, START.replace("  A->>B: One", "  B->>A: Hi\n  A->>B: One")],
    [{ type: "message", from: "B", to: null, text: "Hi", after: 0 }, START.replace("B\n", "B\n  participant C as New participant\n").replace("One\n", "One\n  B->>C: Hi\n")],
    [{ type: "note", on: "B", text: "Look", after: 2 }, START.replace("Two\n", "Two\n    Note over B: Look\n")],
    [{ type: "text", of: "event:0", text: "a: b; #1\nc" }, START.replace("One", "a: b#59; #35;1<br/>c")],
    [{ type: "text", of: "event:0", text: "" }, START.replace(" One", " ")],
    [{ type: "text", of: "block:0", text: "Twice; or more" }, START.replace("Every day", "Twice#59; or more")],
    [{ type: "text", of: "participant:A", text: "Ana Marija" }, START.replace("Ana", "Ana Marija")],
    [{ type: "text", of: "participant:B", text: "Bruno" }, START.replaceAll("B", "Bruno")],
    [{ type: "text", of: "participant:B", text: "The server" }, START.replace("participant B", "participant B as The server")],
    [{ type: "kind", id: "B", as: "actor" }, START.replace("participant B", "actor B")],
    [{ type: "arrow", of: "event:1", op: "<<->>" }, START.replace("B-->>A", "B<<->>A")],
    [{ type: "reverse", of: "event:0" }, START.replace("A->>B: One", "B->>A: One")],
    [{ type: "side", of: "event:2", placement: "right of" }, START.replace("Note over A,B", "Note right of B")],
    [{ type: "delete", of: ["event:1"] }, START.replace("    B-->>A: Two\n", "")],
    [{ type: "delete", of: ["event:1", "event:2"] }, START.replace(/ {2}loop[^]*end\n/, "")],
    [{ type: "delete", of: ["block:0"] }, START.replace(/ {2}loop[^]*end\n/, "")],
    [{ type: "move", of: "event:0", after: 2 }, START.replace("  A->>B: One\n", "").replace("Two\n", "Two\n    A->>B: One\n")],
    [{ type: "move", of: "event:1", after: 5 }, START.replace("    B-->>A: Two\n", "").replace("Four\n", "Four\n  B-->>A: Two\n")],
    [{ type: "move", of: "block:0", after: -1 }, START.replace("  A->>B: One\n", "").replace("end\n", "end\n  A->>B: One\n")],
    [{ type: "move", of: "event:0", after: 0 }, START],
    [{ type: "shift", id: "A", by: 1 }, START.replace("participant A as Ana\n  participant B", "participant B\n  participant A as Ana")],
    [{ type: "wrap", of: ["event:0"], word: "opt" }, START.replace("  A->>B: One\n", "  opt If needed\n    A->>B: One\n  end\n")],
    [{ type: "wrap", of: ["block:0", "event:3"], word: "alt" }, START.replace(/ {2}loop[^]*$/, "  alt If so\n    loop Every day\n      B-->>A: Two\n      Note over A,B: Three\n    end\n    A->>B: Four\n  else If not\n    A->>B: New message\n  end\n")],
    [{ type: "wrap", of: [], word: "loop", after: 0 }, START.replace("One\n", "One\n  loop Again and again\n    A->>B: New message\n  end\n")],
    [{ type: "unwrap", of: "block:0" }, START.replace("  loop Every day\n", "").replace("  end\n", "").replace("    B", "  B").replace("    N", "  N")],
    [{ type: "numbers" }, START.replace("Diagram\n", "Diagram\n  autonumber\n")],
  ];
  for (const [edit, wanted] of cases) assert.equal(await after(START, edit), wanted, JSON.stringify(edit));
});

test("parts of a block", async () => {
  const start = "sequenceDiagram\n  A->>B: x\n  alt a\n    A->>B: one\n  else b\n    B->>A: two\n  end";
  const more = await after(start, { type: "part", of: "block:0" });
  assert.equal(more, start.replace("  end", "  else Otherwise\n    B->>A: New message\n  end"));
  assert.equal(await after(start, { type: "text", of: "part:0", text: "c" }), start.replace("else b", "else c"));
  assert.equal(await after(start, { type: "delete", of: ["part:0"] }), start.replace("  else b\n    B->>A: two\n", ""));
  assert.equal(await after(start, { type: "delete", of: ["event:2"] }), start.replace("  else b\n    B->>A: two\n", ""));
  // Without its first part the next one is the first.
  assert.equal(await after(start, { type: "delete", of: ["event:1"] }), start.replace("alt a\n    A->>B: one\n  else b", "alt b"));
  assert.equal(await after(start, { type: "move", of: "event:1", after: 5 }), "sequenceDiagram\n  A->>B: x\n  alt b\n    B->>A: two\n  end\n  A->>B: one");
  assert.match(await after(start, { type: "wrap", of: ["event:0", "event:1"], word: "loop" }), /same block/);
  assert.match(await after(start, { type: "wrap", of: ["event:1", "event:2"], word: "loop" }), /same block/);
});

test("participants that nothing introduces keep their places", async () => {
  const start = "sequenceDiagram\n  A->>B: x\n  B->>C: y";
  const declared = "sequenceDiagram\n  participant A\n  participant B\n  participant C\n  A->>B: x\n  B->>C: y";
  assert.equal(await after(start, { type: "message", from: "C", to: "A", text: "z", after: -1 }), declared.replace("  A->>B", "  C->>A: z\n  A->>B"));
  assert.equal(await after(start, { type: "message", from: "C", to: "A", text: "z" }), `${start}\n  C->>A: z`);
  assert.equal(await after(start, { type: "delete", of: ["event:1"] }), declared.replace("\n  B->>C: y", ""));
  assert.equal(await after(start, { type: "delete", of: ["participant:C"] }), "sequenceDiagram\n  A->>B: x");
  assert.equal(await after(start, { type: "participant", as: "actor", text: "New" }), declared.replace("C\n", "C\n  actor D as New\n"));
  assert.equal(await after(start, { type: "participant", as: "actor", text: "New", after: "A" }), declared.replace("A\n", "A\n  actor D as New\n"));
  assert.equal(await after(start, { type: "shift", id: "C", by: -1 }), declared.replace("B\n  participant C", "C\n  participant B"));
  assert.equal(await after(start, { type: "text", of: "participant:B", text: "Mr. B" }), declared.replace("participant B", "participant B as Mr. B"));
});

test("activities stay whole", async () => {
  const start = "sequenceDiagram\n  A->>+B: x\n  B-->>-A: y\n  A->>B: z\n  activate B\n  B->>A: w\n  deactivate B";
  assert.equal(await after(start, { type: "delete", of: ["event:0"] }), start.replace("  A->>+B: x\n", "").replace("-A", "A").replace("Diagram\n", "Diagram\n  participant A\n  participant B\n"));
  assert.equal(await after(start, { type: "delete", of: ["event:1"] }), start.replace("  B-->>-A: y\n", "").replace("+", ""));
  assert.equal(await after(start, { type: "message", from: "A", to: "B", text: "n", after: 2 }), start.replace("activate B\n", "activate B\n  A->>B: n\n"));
  assert.match(await after(start, { type: "reverse", of: "event:0" }), /activity/);
  assert.equal(await after(start, { type: "delete", of: ["participant:B"] }), "sequenceDiagram\n  participant A");
});

test("boxes, and what isn't known here", async () => {
  // Mermaid asks the browser whether the word after "box" is a color.
  Object.assign(globalThis, { window: { CSS: { supports: (_: string, value: string) => value === "Aqua" } } });
  const start = "sequenceDiagram\n  box Aqua Ours\n    participant A\n    participant B\n  end\n  participant C\n  A->>C: x";
  assert.equal(await after(start, { type: "participant", as: "participant", text: "New" }), start.replace("C\n", "C\n  participant D as New\n"));
  assert.equal(await after(start, { type: "shift", id: "A", by: 1 }), start.replace("A\n    participant B", "B\n    participant A"));
  assert.match(await after(start, { type: "shift", id: "C", by: -1 }), /same box/);
  for (const source of ["sequenceDiagram\n  A->>B: x; B->>A: y", "sequenceDiagram\n  Loop x\n  A->>B: y\n  End", "flowchart TD\n  A"]) {
    const seq = readSequence(source);
    assert.ok(!seq || !isUnderstood(seq, await readDb(source)), source);
  }
});

test("texts and places", async () => {
  const seq = readSequence(START)!;
  const parts = ["participant:A", "participant:B", "event:0", "block:0", "event:1", "event:2", "event:3"];
  assert.deepEqual(parts.map((part) => partText(seq, part)), ["Ana", "B", "One", "Every day", "Two", "Three", "Four"]);
  for (const part of parts) assert.equal(partAt(seq, partSpan(seq, part)!.start + 1), part);
  for (const text of ["end", "a -> b", "x: y", "50%% off", "#hash", '"q" & <b>', "; ;", "wrap: x", "čaj 🫖", "[x]", "{y}", "+1", "-"]) {
    for (const part of ["event:0", "event:2", "block:0", "participant:A"]) {
      const written = await after(START, { type: "text", of: part, text });
      assert.equal(partText(readSequence(written)!, part), text, written);
    }
  }
});

test("many changes, one after the other", async () => {
  let seed = 11;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let source = KINDS.find(({ name }) => name === "Sequence")!.source;
  let refused = 0;
  for (let i = 0; i < 300; i++) {
    const seq = readSequence(source)!;
    const events = seq.rows.filter(({ kind }) => kind === "event").length;
    const ids = seq.graph.participants.map(({ id }) => id);
    const row = () => random(seq.rows.length + 1) - 1;
    const id = () => ids[random(ids.length)];
    const event = () => `event:${random(events)}`;
    const words: BlockWord[] = ["loop", "alt", "opt", "par", "critical", "break"];
    const edits: SeqEdit[] = [
      { type: "message", from: id(), to: id(), text: `Message ${i}`, after: row() },
      { type: "note", on: id(), text: `Note ${i}`, after: row() },
      { type: "move", of: event(), after: row() },
      { type: "move", of: event(), after: row() },
      { type: "wrap", of: [event(), ...(random(2) ? [event()] : [])], word: words[random(6)] },
      ...(seq.blocks.length > 0
        ? ([
            { type: "unwrap", of: `block:${random(seq.blocks.length)}` },
            { type: "move", of: `block:${random(seq.blocks.length)}`, after: row() },
            { type: "part", of: `block:${random(seq.blocks.length)}` },
          ] as SeqEdit[])
        : []),
      ...(ids.length < 5 ? ([{ type: "participant", as: "actor", text: `New ${i}`, after: id() }, { type: "message", from: id(), to: null, text: "x", after: row() }] as SeqEdit[]) : []),
      ...(ids.length > 3 ? ([{ type: "delete", of: [`participant:${id()}`] }, { type: "shift", id: id(), by: random(2) ? 1 : -1 }] as SeqEdit[]) : []),
      ...(events > 8 ? ([{ type: "delete", of: [event(), event()] }] as SeqEdit[]) : []),
      ...(events > 14 && seq.blocks.length > 0 ? ([{ type: "delete", of: [`block:${random(seq.blocks.length)}`] }] as SeqEdit[]) : []),
    ];
    const changed = await after(source, edits[random(edits.length)]);
    if (changed.startsWith("sequenceDiagram")) source = readSequence(changed)!.rows.some(({ kind }) => kind === "event") ? changed : source;
    else refused++;
  }
  assert.ok(refused < 60, `${refused} refused`);
});
