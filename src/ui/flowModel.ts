// What Mermaid itself has read in a flowchart. It has the last word on a change that was
// made by hand on the drawing: that has to change what it is meant to, and nothing else.

import type { Edit, Flowchart } from "./flowchart.ts";
import { edgeOf, groupId, nodeId } from "./flowchart.ts";

interface ModelEdge {
  /** Its name in the drawing. */
  id: string;
  start: string;
  end: string;
  /** All that there is about it, but its name. */
  look: string;
}

export interface FlowModel {
  nodes: Map<string, string>;
  edges: ModelEdge[];
  groups: Map<string, { members: Set<string>; look: string }>;
  direction: string;
}

/** The parts of Mermaid's own model that are used here. */
interface FlowDb {
  getVertices(): Map<string, Record<string, unknown> & { id: string }>;
  getEdges(): (Record<string, unknown> & { id: string; start: string; end: string })[];
  getSubGraphs(): { id: string; title: string; nodes: string[]; classes?: string[]; dir?: string }[];
  getDirection(): string | undefined;
}

export function flowModel(db: unknown): FlowModel {
  const { getVertices, getEdges, getSubGraphs, getDirection } = db as FlowDb;
  const nodes = new Map<string, string>();
  for (const [id, node] of getVertices.call(db)) {
    const { text, type, classes, styles, link, img, icon } = node;
    nodes.set(id, JSON.stringify([text ?? id, type, classes, styles, link, img, icon]));
  }
  const edges = getEdges.call(db).map((edge) => {
    const { id, start, end, text, type, stroke, length, style, classes, animate, animation } = edge;
    return { id, start, end, look: JSON.stringify([start, end, text, type, stroke, length, style, classes, animate, animation]) };
  });
  const groups = new Map(
    getSubGraphs.call(db).map(({ id, title, nodes, classes, dir }) => {
      return [id, { members: new Set(nodes), look: JSON.stringify([title, classes, dir]) }] as const;
    }),
  );
  return { nodes, edges, groups, direction: getDirection.call(db) ?? "" };
}

/** Whether both have read the same nodes, arrows and groups. If not, there is something in
 * the code that only Mermaid knows, and what is clicked could be something else. */
export function isUnderstood({ graph, groupOf }: Flowchart, model: FlowModel): boolean {
  const groups = new Set(graph.subgraphs.map(({ id }) => id));
  return (
    graph.edges.length === model.edges.length &&
    graph.edges.every(({ source, target }, i) => source === model.edges[i].start && target === model.edges[i].end) &&
    [...model.nodes.keys()].every((id) => graph.nodeById.has(id) || groups.has(id)) &&
    graph.nodes.every(({ id }) => model.nodes.has(id) || groups.has(id)) &&
    groups.size === model.groups.size &&
    [...model.groups].every(([id, { members }]) => {
      return groups.has(id) && [...members].every((member) => groups.has(member) || groupOf.get(member) === id);
    })
  );
}

/** Whether `edit` of `flow` changed only what it says. */
export function isAsMeant(edit: Edit, flow: Flowchart, before: FlowModel, after: FlowModel, created: string[]): boolean {
  const { graph } = flow;
  const ids = (list: (string | null)[]) => new Set(list.filter((id) => id !== null));
  const chosen = "of" in edit ? [edit.of] : edit.type === "delete" ? edit.entities : [];
  const nodes = ids([...chosen, ...created].map(nodeId));
  const groups = ids([...chosen, ...created].map(groupId));
  if ("nodes" in edit) for (const id of edit.nodes) nodes.add(id);
  if ("group" in edit && edit.group) groups.add(edit.group);

  const isDelete = edit.type === "delete";
  if (isDelete) {
    for (const { id, parent } of graph.subgraphs) if (parent !== null && groups.has(parent)) groups.add(id);
    for (const [id, group] of flow.groupOf) if (groups.has(group)) nodes.add(id);
    for (const id of groups) nodes.add(id);
    // One that has lost its last node goes too.
    for (const { id } of graph.subgraphs) if (!after.groups.has(id)) groups.add(id);
  }
  const isGrouping = ["group", "move", "ungroup"].includes(edit.type);

  // Nodes: the others are as they were, and with groups all are.
  for (const [id, look] of before.nodes) {
    const now = after.nodes.get(id);
    if (now !== look && (isGrouping ? !groups.has(id) : !nodes.has(id) && !groups.has(id))) return false;
    if (isDelete && nodes.has(id) && now !== undefined) return false;
  }
  for (const id of after.nodes.keys()) if (!before.nodes.has(id) && !nodes.has(id) && !groups.has(id)) return false;

  // Arrows, in whatever order.
  const looks = ({ edges }: FlowModel) => edges.map(({ look }) => look).sort();
  const [gone, came] = [without(looks(before), looks(after)), without(looks(after), looks(before))];
  const edge = "edge" in edit ? edgeOf(graph, edit.edge) : "of" in edit ? edgeOf(graph, edit.of) : undefined;
  if (edge) {
    // `A --> B & C` has one arrow in the code for both.
    const together = graph.edges.filter(({ seg }) => seg === edge.seg).length;
    if (gone.length !== came.length || gone.length > together) return false;
  } else if (isDelete) {
    const isMeant = ({ source, target, entityId }: (typeof graph.edges)[number]) =>
      nodes.has(source) || nodes.has(target) || edit.entities.includes(entityId);
    if (came.length > 0 || gone.length !== graph.edges.filter(isMeant).length) return false;
  } else {
    const isNew = edit.type === "connect" || (edit.type === "add" && edit.from !== undefined);
    if (gone.length > 0 || came.length !== (isNew ? 1 : 0)) return false;
  }

  // Groups: what is in the others, and how they look.
  for (const [id, { members, look }] of before.groups) {
    if (groups.has(id) && (isGrouping || isDelete)) continue;
    const now = after.groups.get(id);
    if (!now || (now.look !== look && !groups.has(id))) return false;
    if (isGrouping) continue;
    if ([...members].some((member) => !now.members.has(member) && after.nodes.has(member))) return false;
    if ([...now.members].some((member) => !members.has(member) && !nodes.has(member))) return false;
  }
  if (isGrouping) {
    // Each of the others is where it was, or where its group was.
    const homeOf = ({ groups: all }: FlowModel, id: string) => [...all].find(([, { members }]) => members.has(id))?.[0];
    const parent = "group" in edit && edit.type === "ungroup" ? homeOf(before, edit.group) : undefined;
    const goal = edit.type === "group" ? nodeOrGroup(created) : edit.type === "move" ? (edit.group ?? undefined) : undefined;
    for (const id of after.nodes.keys()) {
      const was = homeOf(before, id);
      const wanted = edit.type === "ungroup" ? (was === edit.group ? parent : was) : nodes.has(id) ? goal : was;
      if (homeOf(after, id) !== wanted) return false;
    }
  }
  return edit.type === "direction" || before.direction === after.direction;
}

const nodeOrGroup = (created: string[]) => created.map(groupId).find((id) => id !== null) ?? undefined;

/** What is in `list` more often than in `other`. Both are sorted. */
function without(list: string[], other: string[]): string[] {
  const left: string[] = [];
  let i = 0;
  for (const item of list) {
    while (i < other.length && other[i] < item) i++;
    if (other[i] === item) i++;
    else left.push(item);
  }
  return left;
}
