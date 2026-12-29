// Changing a flowchart in its code. Mermaid itself says whether each change did what it was
// meant to, and nothing else.

import assert from "node:assert/strict";
import { test } from "node:test";

import { KINDS } from "../src/ui/diagramKinds.ts";
import { change, colorOf, type Edit, readFlowchart, textOf } from "../src/ui/flowchart.ts";
import { flowModel, isAsMeant, isUnderstood } from "../src/ui/flowModel.ts";
import { readDb } from "./mermaidModel.ts";

/** `source` after `edit`, checked as the app does. */
async function after(source: string, edit: Edit): Promise<string> {
  const flow = readFlowchart(source)!;
  const changed = change(source, edit);
  if ("problem" in changed) return changed.problem;
  const [before, now] = [flowModel(await readDb(source)), flowModel(await readDb(changed.code))];
  assert.ok(isUnderstood(flow, before), source);
  assert.ok(isAsMeant(edit, flow, before, now, changed.created), `${JSON.stringify(edit)}\n${source}\n---\n${changed.code}`);
  assert.ok(isUnderstood(readFlowchart(changed.code)!, now), changed.code);
  return changed.code;
}

test("changes only what it has to", async () => {
  const start = "flowchart TD\n  %% mine\n  A[One] -->  B{Two}\n\n  B -- yes --> C\n";
  const cases: [Edit, string][] = [
    [{ type: "add", shape: "round", text: "New", from: "A" }, start.replace("{Two}\n", "{Two}\n  A --> D(New)\n")],
    [{ type: "connect", from: "C", to: "A" }, start + "  C --> A\n"],
    [{ type: "text", of: "node:A", text: 'a "b"\nc' }, start.replace("A[One]", 'A["a #quot;b#quot;<br/>c"]')],
    [{ type: "text", of: "node:C", text: "Three" }, start.replace("> C", "> C[Three]")],
    [{ type: "text", of: "node:A", text: " " }, start],
    [{ type: "text", of: "edge:B->C#0", text: "no" }, start.replace("yes", "no")],
    [{ type: "text", of: "edge:B->C#0", text: "" }, start.replace("-- yes -->", "-->")],
    [{ type: "shape", nodes: ["A", "B"], shape: "circle" }, start.replace("[One]", "((One))").replace("{Two}", "((Two))")],
    [{ type: "arrow", edge: "edge:A->B#0", line: "dotted", end: "open" }, start.replace("-->  B", "-.-  B")],
    [{ type: "reverse", edge: "edge:A->B#0" }, start.replace("A[One] -->  B{Two}", "B{Two} -->  A[One]")],
    [{ type: "direction", direction: "LR" }, start.replace("TD", "LR")],
    [{ type: "delete", entities: ["node:B"] }, "flowchart TD\n  %% mine\n  A[One]\n\n  C\n"],
    [{ type: "delete", entities: ["edge:B->C#0", "edge:A->B#0"] }, start.replace(" -->  B{Two}", "\n  B{Two}").replace("B -- yes --> ", "")],
  ];
  for (const [edit, wanted] of cases) assert.equal(await after(start, edit), wanted, JSON.stringify(edit));
});

test("nodes go into groups and out of them, with their arrows", async () => {
  const start = "flowchart TD\n  A[One] --> B\n  B --> C\n  linkStyle 1 stroke:red";
  const grouped = await after(start, { type: "group", nodes: ["B", "C"], title: "My \\ (group)" });
  assert.equal(textOf(readFlowchart(grouped)!, "subgraph:G1"), "My \\ (group)");
  assert.deepEqual([...readFlowchart(grouped)!.groupOf], [["B", "G1"], ["C", "G1"]]);
  assert.match(grouped, /linkStyle 1 stroke:red/);

  const inner = await after(grouped, { type: "group", nodes: ["C"], title: "Inner" });
  assert.deepEqual([...readFlowchart(inner)!.groupOf], [["C", "G2"], ["B", "G1"]]);
  assert.equal(readFlowchart(inner)!.graph.subgraphs.find(({ id }) => id === "G2")!.parent, "G1");
  const flat = readFlowchart(await after(inner, { type: "ungroup", group: "G2" }))!;
  assert.deepEqual(new Set(flat.groupOf), new Set([["B", "G1"], ["C", "G1"]]));

  const out = readFlowchart(await after(inner, { type: "move", nodes: ["C"], group: null }))!;
  assert.deepEqual([...out.groupOf], [["B", "G1"]]);
  // An arrow in a group keeps what it joins there, also when it is deleted.
  const added = await after(grouped, { type: "add", shape: "rect", text: "In it", group: "G1" });
  assert.equal(readFlowchart(added)!.groupOf.get("n1") ?? readFlowchart(added)!.groupOf.get("D"), "G1");
  assert.deepEqual([...readFlowchart(await after(grouped, { type: "delete", entities: ["edge:B->C#0"] }))!.groupOf.keys()].sort(), ["B", "C"]);
  const joined = await after("graph TD\n subgraph X\n  D\n end\n B", { type: "connect", from: "D", to: "B" });
  assert.deepEqual([...readFlowchart(joined)!.groupOf], [["D", "X"]]);

  assert.equal(await after(inner, { type: "delete", entities: ["subgraph:G1"] }), "flowchart TD\n  A[One]");
  assert.match(await after("graph TD\n subgraph X\n  A\n end\n X --> B", { type: "ungroup", group: "X" }), /^There are arrows/);
});

test("nodes get a colour that their text can be read on, and lose it", async () => {
  const start = "flowchart TD\n  A --> B\n  style A stroke:#333,stroke-width:4px";
  const colored = await after(start, { type: "color", nodes: ["A", "B"], color: "#ffd8a8" });
  assert.equal(colorOf(readFlowchart(colored)!, "B"), "#ffd8a8");
  assert.match(colored, /style B fill:#ffd8a8,color:#1c1c1f/);
  assert.equal(await after(colored, { type: "color", nodes: ["A", "B"], color: null }), start);
});

test("statements in one line are put apart, but not texts", async () => {
  const code = await after('graph LR; A[a; b]-->B["#38;amp;\n x; y"]; B-->C;', { type: "connect", from: "C", to: "A" });
  assert.equal(code, 'graph LR\n  A[a; b]-->B["#38;amp;\n x; y"]\n B-->C\n C --> A');
});

test("other diagrams aren't flowcharts", () => {
  for (const source of ["", "pie\n \"a\" : 1", "sequenceDiagram\n A->>B: x", "flow"]) assert.equal(readFlowchart(source), null);
  assert.ok(readFlowchart("%%{init: {}}%%\nflowchart-elk TD\n A"));
});

test("what only Mermaid knows is noticed", async () => {
  const source = "flowchart TD\n A --> B";
  const model = flowModel(await readDb(source));
  assert.ok(isUnderstood(readFlowchart(source)!, model));
  assert.ok(!isUnderstood(readFlowchart("flowchart TD\n A --> C")!, model));
  assert.ok(!isUnderstood(readFlowchart("flowchart TD\n A --> B\n D")!, model));
});

test("many changes in a row do what they should", async () => {
  let seed = 20261229;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)];
  const texts = ["Step", "a (b) [c]", 'x "y" | z', "end", "50% < 60%", "čćž 🎉", "a; b", "\\x/", "one\ntwo", "&amp;"];
  const start = `flowchart TB
  subgraph G1 [Outer]
    A[One] --> B
    subgraph G2 [Inner]
      direction LR
      B --> C{Yes?}
      D
    end
    E -- text --> A & D
  end
  subgraph G3
    C ==> F
    G
  end
  F -.-> A
  linkStyle 1 stroke:red
  linkStyle 4,5 stroke:blue
  classDef x fill:#fff
  class A,G x`;
  for (let round = 0; round < 12; round++) {
    let code = start;
    for (let step = 0; step < 10; step++) {
      const { graph } = readFlowchart(code)!;
      const nodes = graph.nodes.map(({ id }) => id);
      const some = nodes.filter(() => random() < 0.3);
      const node = pick(nodes);
      if (!node) break;
      const edge = pick(graph.edges)?.entityId;
      const group = pick(graph.subgraphs)?.id;
      const edits: Edit[] = [
        { type: "add", shape: "diamond", text: pick(texts), from: node },
        { type: "connect", from: node, to: pick(nodes) },
        { type: "text", of: `node:${node}`, text: pick(texts) },
        { type: "delete", entities: [`node:${node}`] },
        { type: "group", nodes: [node, ...some], title: pick(texts) },
        { type: "move", nodes: [node, ...some], group: null },
        ...(edge ? ([{ type: "delete", entities: [edge] }, { type: "text", of: edge, text: pick(texts) }] satisfies Edit[]) : []),
        ...(group
          ? ([
              { type: "move", nodes: [node, ...some], group },
              { type: "ungroup", group },
              { type: "text", of: `subgraph:${group}`, text: pick(texts) },
              { type: "delete", entities: [`subgraph:${group}`] },
            ] satisfies Edit[])
          : []),
      ];
      const next = await after(code, pick(edits));
      if (readFlowchart(next)) code = next;
    }
  }
});

test("what a new diagram can start as is read by Mermaid, and the flowchart can be changed", async () => {
  for (const { source } of KINDS) await readDb(source);
  const flow = readFlowchart(KINDS[0].source)!;
  assert.ok(isUnderstood(flow, flowModel(await readDb(KINDS[0].source))));
});
