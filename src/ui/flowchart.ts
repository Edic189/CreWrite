// The code of a Mermaid flowchart, and what can be done to it by hand on its drawing.
// Every change is made in the text, and only where it has to be: comments, spaces and
// what isn't known here stay as they are.
//
// Most of it is done by @visimer/core. Groups are done here, as is what belongs to them.

import {
  applyEdits,
  buildFlowGraph,
  classifyLines,
  compileFlowchartOp,
  detectDiagramType,
  type EdgeArrow,
  type EdgeLine,
  editLabelSource,
  type FlowchartOp,
  type FlowEdge,
  type FlowGraph,
  labelDisplayText,
  type LineInfo,
  type NodeRef,
  scanLines,
  type ShapeId,
} from "@visimer/core";

export type { EdgeArrow, EdgeLine, ShapeId };

/** What can be chosen in a diagram: `node:A`, `edge:A->B#0` or `subgraph:G`. */
export type Entity = string;

export interface Flowchart {
  /** Its code, with one statement in each line. */
  code: string;
  lines: LineInfo[];
  graph: FlowGraph;
  /** The group that each node is in. */
  groupOf: Map<string, string>;
}

export type Edit =
  | { type: "add"; shape: ShapeId; text: string; from?: string; group?: string }
  | { type: "connect"; from: string; to: string }
  | { type: "text"; of: Entity; text: string }
  | { type: "shape"; nodes: string[]; shape: ShapeId }
  | { type: "color"; nodes: string[]; color: string | null }
  | { type: "arrow"; edge: Entity; line?: EdgeLine; start?: EdgeArrow; end?: EdgeArrow }
  | { type: "reverse"; edge: Entity }
  | { type: "direction"; direction: string }
  | { type: "delete"; entities: Entity[] }
  | { type: "group"; nodes: string[]; title: string }
  | { type: "move"; nodes: string[]; group: string | null }
  | { type: "ungroup"; group: string };

export interface Changed {
  code: string;
  /** What is new in it, the node or group first. */
  created: Entity[];
}

/** Text that can be read on the colours nodes can have. */
const INK = "#1c1c1f";

export const nodeId = (entity: Entity) => (entity.startsWith("node:") ? entity.slice(5) : null);
export const groupId = (entity: Entity) => (entity.startsWith("subgraph:") ? entity.slice(9) : null);
export const nodeEntity = (id: string): Entity => `node:${id}`;
export const groupEntity = (id: string): Entity => `subgraph:${id}`;

// --- Reading -----------------------------------------------------------------

/** The flowchart that `source` is, or null if it's something else. */
export function readFlowchart(source: string): Flowchart | null {
  const code = spread(source);
  const lines = scanLines(code);
  const { headerIndex } = classifyLines(lines);
  if (headerIndex < 0 || detectDiagramType(lines[headerIndex].text)?.id !== "flowchart") return null;
  try {
    const graph = buildFlowGraph(lines, headerIndex);
    return { code, lines, graph, groupOf: groupsOf(graph) };
  } catch {
    return null; // too many arrows
  }
}

/** Put each statement in its own line: several can be in one, with ";" between them. */
function spread(source: string): string {
  if (!source.includes(";")) return source;
  const lines = scanLines(source);
  const { headerIndex } = classifyLines(lines);
  const cut = cutter();
  const apart = lines.map(({ kind, text, index, indent }) => {
    const isHeader = index === headerIndex;
    if (kind !== "statement" && !isHeader) return text;
    const [first, ...others] = cut(text);
    const last = others.pop();
    if (last === undefined) return text;
    const parts = [...others, last].map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) return text; // nothing comes after it
    return [first.trimEnd(), ...parts.map((part) => `${indent}${isHeader ? "  " : ""}${part}`)].join("\n");
  });
  return apart.join("\n");
}

/** What cuts lines at each ";" that isn't within a text, which can go over several. */
function cutter(): (line: string) => string[] {
  let depth = 0;
  let isQuoted = false;
  return (line) => {
    const parts: string[] = [];
    let start = 0;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') isQuoted = !isQuoted;
      else if (isQuoted) continue;
      else if ("[({".includes(char)) depth++;
      else if ("])}".includes(char)) depth = Math.max(0, depth - 1);
      else if (char === ";" && depth === 0 && !/#\w+$/.test(line.slice(start, i))) {
        parts.push(line.slice(start, i));
        start = i + 1;
      }
    }
    return [...parts, line.slice(start)];
  };
}

/** The innermost group that each line is in, without the lines that start and end it. */
function groupAt({ subgraphs }: FlowGraph, line: number): string | null {
  let found: (typeof subgraphs)[number] | null = null;
  for (const group of subgraphs) {
    const isIn = line > group.openLine && line < group.endLine;
    if (isIn && (!found || group.openLine > found.openLine)) found = group;
  }
  return found?.id ?? null;
}

const refsOf = (graph: FlowGraph, line: number): NodeRef[] => {
  const statement = graph.statements.get(line);
  return statement?.kind === "chain" ? statement.groups.flat() : [];
};

/** A node is in the group that mentions it, and if there are more, in the one that ends
 * first. That's how Mermaid has it. */
function groupsOf(graph: FlowGraph): Map<string, string> {
  const groups = new Map<string, string>();
  const byEnd = [...graph.subgraphs].filter(({ endLine }) => endLine >= 0).sort((a, b) => a.endLine - b.endLine);
  const isGroup = new Set(byEnd.map(({ id }) => id));
  for (const { id, openLine, endLine } of byEnd) {
    for (let line = openLine + 1; line < endLine; line++) {
      if (groupAt(graph, line) !== id) continue;
      for (const ref of refsOf(graph, line)) {
        if (!groups.has(ref.id) && !isGroup.has(ref.id)) groups.set(ref.id, id);
      }
    }
  }
  return groups;
}

const isMarkdown = (label: string) => label.length > 1 && label.startsWith("`") && label.endsWith("`");

/** What stands in a node, on an arrow or over a group. */
export function textOf({ graph }: Flowchart, entity: Entity): string {
  const id = nodeId(entity);
  const label = id !== null ? graph.nodeById.get(id)?.label : edgeOf(graph, entity)?.label;
  if (label) return isMarkdown(label) ? label.slice(1, -1) : labelDisplayText(label);
  const group = groupId(entity);
  const title = graph.subgraphs.find((other) => other.id === group)?.title;
  return title ?? group ?? "";
}

export const edgeOf = (graph: FlowGraph, entity: Entity): FlowEdge | undefined =>
  graph.edges.find(({ entityId }) => entityId === entity);

/** The colour that was given to a node. */
export function colorOf({ graph, lines }: Flowchart, id: string): string | null {
  for (const [line, statement] of graph.statements) {
    if (statement.kind !== "style" || statement.ids[0] !== id) continue;
    const color = /[\s,]fill\s*:\s*([^,;\s]+)/.exec(lines[line].text)?.[1];
    if (color) return color;
  }
  return null;
}

// --- Changing ----------------------------------------------------------------

/** `source` with the change made in it, or why it can't be. */
export function change(source: string, edit: Edit): Changed | { problem: string } {
  const flow = readFlowchart(source);
  if (!flow) return { problem: "This isn't a flowchart any more." };
  const changed = make(flow, edit);
  if (typeof changed === "string") return { problem: changed };
  return changed ?? { problem: "This can only be changed in the code." };
}

/** Null if it can't be done, or a text that says why. */
function make(flow: Flowchart, edit: Edit): Changed | string | null {
  const { graph } = flow;
  switch (edit.type) {
    case "add": {
      const { shape, from, group } = edit;
      const label = edit.text.trim();
      const added = run(flow, [from === undefined ? { type: "addNode", shape, label } : { type: "addNode", shape, label, from }]);
      const id = nodeId(added?.created[0] ?? "");
      if (!added || id === null || group === undefined) return added;
      return then(added, (flow) => move(flow, [id], group));
    }
    case "connect":
      return run(flow, [{ type: "connect", source: edit.from, target: edit.to }]);
    case "text":
      return write(flow, edit.of, edit.text.trim());
    case "shape":
      return run(flow, edit.nodes.map((id) => ({ type: "setNodeShape", id, shape: edit.shape })));
    case "color": {
      const { nodes, color } = edit;
      const set = (id: string, prop: "fill" | "color", value: string | null) =>
        ({ type: "setNodeColor", id, prop, value }) as const;
      return run(flow, nodes.flatMap((id) => [set(id, "fill", color), set(id, "color", color && INK)]));
    }
    case "arrow":
      return run(flow, [
        { type: "setEdgeStyle", edgeId: edit.edge, line: edit.line, arrowStart: edit.start, arrowEnd: edit.end },
      ]);
    case "reverse":
      return run(flow, [{ type: "reverseEdge", edgeId: edit.edge }]) ?? "This arrow shares its line with others. Turn it in the code.";
    case "direction":
      return run(flow, [{ type: "setDirection", direction: edit.direction }]);
    case "delete":
      return remove(flow, edit.entities);
    case "group":
      return group(flow, edit.nodes, edit.title.trim());
    case "move":
      return move(flow, edit.nodes, edit.group);
    case "ungroup": {
      const isUsed = graph.nodeById.has(edit.group);
      return isUsed ? "There are arrows at this group. Delete them first." : ungroup(flow, edit.group);
    }
  }
}

/** Go on with what a change has made. */
function then(changed: Changed | null, next: (flow: Flowchart) => Changed | null): Changed | null {
  const flow = changed && readFlowchart(changed.code);
  const after = flow && next(flow);
  return after && { code: after.code, created: [...changed.created, ...after.created] };
}

/** Do what the library can, one after the other. */
function run(flow: Flowchart, ops: FlowchartOp[]): Changed | null {
  let changed: Changed = { code: flow.code, created: [] };
  for (const op of ops) {
    const before = readFlowchart(changed.code)!;
    const compiled = compileFlowchartOp(before, op);
    if (!compiled) return null;
    const { text } = applyEdits(before.code, compiled.edits);
    changed = { code: keepGroups(before, text), created: [...changed.created, ...(compiled.created ?? [])] };
  }
  return changed;
}

/** The line of an arrow also says in which group its nodes are, so with a new or a deleted
 * one they could get into another. Put them back. */
function keepGroups(before: Flowchart, code: string): string {
  if (before.graph.subgraphs.length === 0) return code;
  let after = readFlowchart(code);
  for (const { id } of before.graph.nodes) {
    if (!after?.graph.nodeById.has(id)) continue;
    const home = before.groupOf.get(id) ?? null;
    if ((after.groupOf.get(id) ?? null) === home) continue;
    if (home !== null && !after.graph.subgraphs.some((group) => group.id === home)) continue;
    const moved = move(after, [id], home);
    if (moved) after = readFlowchart(moved.code);
  }
  return after?.code ?? code;
}

type Group = FlowGraph["subgraphs"][number];

/** How far in the lines of a group are. */
function indentIn({ lines }: Flowchart, { openLine, endLine }: Group): string {
  const first = lines.slice(openLine + 1, endLine).find(({ kind }) => kind === "statement");
  return first?.indent ?? `${lines[openLine].indent}  `;
}

function write(flow: Flowchart, entity: Entity, text: string): Changed | null {
  const { graph } = flow;
  const id = nodeId(entity);
  const group = groupId(entity);
  if (!text && (id !== null || group !== null)) return { code: flow.code, created: [] }; // it has to have one
  if (text === textOf(flow, entity)) return { code: flow.code, created: [] };
  if (group !== null) return rename(flow, group, text);
  const label = (id !== null ? graph.nodeById.get(id)?.label : edgeOf(graph, entity)?.label) ?? "";
  const written = isMarkdown(label) ? `\`${text.replaceAll("`", "'")}\`` : editLabelSource(label, labelDisplayText(label), text);
  if (id !== null) return run(flow, [{ type: "renameNode", id, label: written }]);
  return run(flow, [{ type: "setEdgeLabel", edgeId: entity, label: written }]);
}

/** Name a group. With a slash at its bracket the name would be a shape, so they are written
 * as signs for now, which the library leaves alone. */
function rename(flow: Flowchart, id: string, title: string): Changed | null {
  const plain = title.replace(/\s*\n\s*/g, " ").replaceAll("\\", "\ue05c").replace(/^\/|\/$/g, "\ue02f");
  const renamed = run(flow, [{ type: "renameSubgraph", id, title: plain }]);
  return renamed && { ...renamed, code: renamed.code.replaceAll("\ue05c", "#92;").replaceAll("\ue02f", "#47;") };
}

function remove(flow: Flowchart, entities: Entity[]): Changed | null {
  const { graph, groupOf } = flow;
  const groups = new Set(entities.map(groupId).filter((id) => id !== null));
  // With what is in them, also in those within them.
  for (const { id, parent } of graph.subgraphs) if (parent !== null && groups.has(parent)) groups.add(id);
  const nodes = new Set(entities.map(nodeId).filter((id) => id !== null));
  for (const [id, group] of groupOf) if (groups.has(group)) nodes.add(id);
  for (const id of groups) if (graph.nodeById.has(id)) nodes.add(id); // the arrows at it

  // The last ones first, so that the names of the others stay: "A->B#1" is the second.
  const edges = graph.edges.filter(({ entityId, source, target }) => {
    return entities.includes(entityId) && !nodes.has(source) && !nodes.has(target);
  });
  let changed = run(flow, edges.reverse().map(({ entityId }) => ({ type: "deleteEdge", edgeId: entityId })));
  for (const id of nodes) {
    // It may have gone with the group that it was.
    changed = then(changed, (flow) => (flow.graph.nodeById.has(id) ? run(flow, [{ type: "deleteNode", id }]) : same(flow)));
  }
  for (const id of groups) {
    changed = then(changed, (flow) => (flow.graph.subgraphs.some((group) => group.id === id) ? ungroup(flow, id) : same(flow)));
  }
  return changed;
}

const same = ({ code }: Flowchart): Changed => ({ code, created: [] });

// --- Groups ------------------------------------------------------------------

/** A statement, with the line it was in, or null for a new one. */
interface Row {
  text: string;
  from: number | null;
}

/** The lines, but a statement over several of them in one row. */
function rowsOf({ lines, graph }: Flowchart): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < lines.length; i++) {
    const last = graph.statements.get(i)?.endLine ?? i;
    rows.push({ text: lines.slice(i, last + 1).map(({ text }) => text).join("\n"), from: i });
    i = last;
  }
  return rows;
}

/** Put the rows together. Arrows are counted for `linkStyle`, and some have changed
 * places. */
function join(flow: Flowchart, rows: Row[], created: Entity[] = []): Changed | null {
  const code = rows.map(({ text }) => text).join("\n");
  if (!rows.some(({ text }) => /^\s*linkStyle\s+\d/.test(text))) return { code, created };
  const after = readFlowchart(code);
  if (!after) return null;
  const starts: number[] = [];
  rows.reduce((line, { text }, i) => ((starts[i] = line), line + text.split("\n").length), 0);
  const places = new Map<number, number>();
  rows.forEach(({ from }, i) => {
    const old = flow.graph.edges.filter(({ lineIndex }) => lineIndex === from);
    const now = after.graph.edges.filter(({ lineIndex }) => lineIndex === starts[i]);
    old.forEach(({ order }, k) => now[k] && places.set(order, now[k].order));
  });
  // A style has to come after its arrows.
  const late: string[] = [];
  const renumbered = rows.flatMap(({ text }, i) => {
    const [start, before, numbers] = /^(\s*linkStyle\s+)([\d\s,]*\d)/.exec(text) ?? [];
    if (start === undefined) return [text];
    const now = numbers.split(",").map((number) => places.get(Number(number)) ?? Number(number));
    const written = before + now.join(",") + text.slice(start.length);
    const known = after.graph.edges.filter(({ lineIndex }) => lineIndex < starts[i]).length;
    if (Math.max(...now) < known) return [written];
    late.push(written);
    return [];
  });
  while (late.length > 0 && !renumbered[renumbered.length - 1]?.trim()) renumbered.pop();
  return { code: [...renumbered, ...late].join("\n"), created };
}

/** Put nodes in a group, or in none. */
function move(flow: Flowchart, nodes: string[], to: string | null): Changed | null {
  const { graph, lines, groupOf } = flow;
  const groups = new Map(graph.subgraphs.map((group) => [group.id, group]));
  const target = to === null ? null : groups.get(to);
  if (target === undefined || (target && target.endLine < 0)) return null;
  const moved = new Set(nodes);

  // Only a group that ends before the new one would keep them.
  const isKept = (line: number) => {
    const at = groups.get(groupAt(graph, line) ?? "");
    return at !== undefined && at !== target && (!target || at.endLine < target.endLine);
  };
  const leaves = (line: number) => isKept(line) && refsOf(graph, line).some(({ id }) => moved.has(id));

  /** Where what leaves a group goes: after the end of the outermost one. */
  const outermost = (line: number): Group => {
    let group = groups.get(groupAt(graph, line)!)!;
    while (group.parent !== null) group = groups.get(group.parent)!;
    return group;
  };
  const out: Row[] = [];
  const afterEnd = new Map<number, Row[]>();
  const inTarget: Row[] = [];
  const targetIndent = target ? indentIn(flow, target) : "";
  const mentioned = new Set<string>(); // by a group that stays, or that they are put in
  for (const [line] of graph.statements) {
    if (!leaves(line)) for (const { id } of refsOf(graph, line)) mentioned.add(`${groupAt(graph, line)} ${id}`);
  }

  for (const row of rowsOf(flow)) {
    const line = row.from!;
    if (target && line === target.endLine) out.push({ text: "", from: -1 });
    if (!leaves(line)) {
      out.push(row);
      if (afterEnd.has(line)) out.push(...afterEnd.get(line)!);
      continue;
    }
    const refs = refsOf(graph, line);
    const text = row.text.trimStart();
    if (target && refs.every(({ id }) => moved.has(id))) {
      inTarget.push({ text: targetIndent + text, from: line });
      for (const { id } of refs) mentioned.add(`${to} ${id}`);
      continue;
    }
    const { endLine, openLine } = outermost(line);
    const after = afterEnd.get(endLine) ?? [];
    afterEnd.set(endLine, [...after, { text: lines[openLine].indent + text, from: line }]);
    // The others stay in the group.
    const here = groupAt(graph, line)!;
    for (const { id } of refs) {
      if (moved.has(id) || groupOf.get(id) !== here || mentioned.has(`${here} ${id}`)) continue;
      mentioned.add(`${here} ${id}`);
      out.push({ text: lines[line].indent + id, from: null });
    }
  }
  for (const id of target ? nodes : []) {
    if (!mentioned.has(`${to} ${id}`)) inTarget.push({ text: targetIndent + id, from: null });
  }
  const rows = out.flatMap((row) => (row.from === -1 ? inTarget : [row]));
  return join(flow, rows);
}

/** Make a group of nodes. */
function group(flow: Flowchart, nodes: string[], title: string): Changed | null {
  const { graph, lines, groupOf } = flow;
  const homes = new Set(nodes.map((id) => groupOf.get(id) ?? null));
  const home = homes.size === 1 ? graph.subgraphs.find(({ id }) => homes.has(id)) : undefined;
  let number = 1;
  while (graph.nodeById.has(`G${number}`) || graph.subgraphs.some(({ id }) => id === `G${number}`)) number++;
  const id = `G${number}`;

  let after = graph.headerLine;
  for (const [line, { kind, endLine }] of graph.statements) {
    if (kind === "chain" || kind === "end") after = Math.max(after, endLine ?? line);
  }
  const at = home ? home.endLine : after + 1;
  const body = [...graph.statements.keys()].map((line) => lines[line]).find(({ index }) => groupAt(graph, index) === null);
  const indent = home ? indentIn(flow, home) : (body?.indent ?? "  ");
  const texts = lines.map(({ text }) => text);
  texts.splice(at, 0, `${indent}subgraph ${id} [New]`, `${indent}end`);
  const named = then({ code: texts.join("\n"), created: [groupEntity(id)] }, (flow) => rename(flow, id, title));
  return then(named, (flow) => move(flow, nodes, id));
}

/** Take a group away, but not what is in it. */
function ungroup(flow: Flowchart, id: string): Changed | null {
  const { graph, lines } = flow;
  const own = graph.subgraphs.find((group) => group.id === id);
  if (!own || own.endLine < 0) return null;
  const { openLine, endLine, metadata } = own;
  const gone = new Set([openLine, endLine, ...metadata.map(({ lineIndex }) => lineIndex)]);
  for (const [line, { kind, ...statement }] of graph.statements) {
    if (kind === "direction" && groupAt(graph, line) === id) gone.add(line);
    const ids = "ids" in statement ? statement.ids : [];
    if ((kind === "style" || kind === "click") && ids[0] === id) gone.add(line);
    if (kind === "classAssign" && ids.includes(id)) {
      if (ids.length > 1) return null;
      gone.add(line);
    }
  }
  const { indent } = lines[openLine];
  const step = indentIn(flow, own).slice(indent.length);
  const rows = rowsOf(flow).filter(({ from }) => !gone.has(from!));
  let changed = join(
    flow,
    rows.map(({ text, from }) => {
      const isInside = from! > openLine && from! < endLine;
      return { text: isInside && step && text.startsWith(indent + step) ? indent + text.slice((indent + step).length) : text, from };
    }),
  );
  // Another group that also mentions one of them would get it now.
  for (const [node, home] of flow.groupOf) {
    if (home !== id) continue;
    changed = then(changed, (flow) => ((flow.groupOf.get(node) ?? null) === own.parent ? same(flow) : move(flow, [node], own.parent)));
  }
  return changed;
}
