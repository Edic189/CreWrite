// What can be done with a flowchart on its drawing. The changes themselves are in
// `flowchart.ts`.

import { entityAtOffset, entitySpans } from "@visimer/core";

import { type Control, make, segments } from "./controls.ts";
import type { Changed, Craft, Desk, Entity, Part, Preview, Problem, Span, Spot, Tool } from "./craft.ts";
import {
  change,
  colorOf,
  type Edit,
  edgeOf,
  type EdgeArrow,
  type EdgeLine,
  type Flowchart,
  groupEntity,
  groupId,
  nodeEntity,
  nodeId,
  readFlowchart,
  type ShapeId,
  textOf,
} from "./flowchart.ts";
import { flowModel, type FlowModel, isAsMeant, isUnderstood } from "./flowModel.ts";
import { type MenuItem, openMenu, openPanel } from "./menu.ts";
import { choices, type Choice } from "./shapes.ts";

const SHAPES: Choice<ShapeId>[] = [
  { id: "rect", name: "Step", drawing: '<path d="M5 5h34v18H5z"/>' },
  { id: "diamond", name: "Decision", drawing: '<path d="M22 2l18 12-18 12L4 14z"/>' },
  { id: "round", name: "Rounded", drawing: '<rect x="5" y="5" width="34" height="18" rx="5"/>' },
  { id: "stadium", name: "Start or end", drawing: '<rect x="4" y="5" width="36" height="18" rx="9"/>' },
  { id: "cylinder", name: "Data", drawing: '<path d="M9 7c0-5 26-5 26 0v14c0 5-26 5-26 0zM9 7c0 5 26 5 26 0"/>' },
  { id: "circle", name: "Circle", drawing: '<circle cx="22" cy="14" r="11"/>' },
  { id: "lean_r", name: "Input", drawing: '<path d="M12 5h28l-8 18H4z"/>' },
  { id: "hexagon", name: "Preparation", drawing: '<path d="M11 4h22l7 10-7 10H11L4 14z"/>' },
];
const MORE_SHAPES: Choice<ShapeId>[] = [
  { id: "subroutine", name: "Procedure", drawing: '<path d="M4 5h36v18H4zM9 5v18M35 5v18"/>' },
  { id: "lean_l", name: "Output", drawing: '<path d="M4 5h28l8 18H12z"/>' },
  { id: "trap_b", name: "Manual step", drawing: '<path d="M11 5h22l7 18H4z"/>' },
  { id: "trap_t", name: "Manual input", drawing: '<path d="M4 5h36l-7 18H11z"/>' },
  { id: "doublecircle", name: "Double circle", drawing: '<circle cx="22" cy="14" r="12"/><circle cx="22" cy="14" r="9"/>' },
  { id: "odd", name: "Flag", drawing: '<path d="M4 5h36v18H4l8-9z"/>' },
];
const GROUP = '<rect x="4" y="3" width="36" height="22" rx="3" stroke-dasharray="4 3"/>';

const COLORS: [color: string, name: string][] = [
  ["#ffe08a", "Yellow"],
  ["#ffcf9f", "Orange"],
  ["#ffbdbd", "Red"],
  ["#f5c2e7", "Pink"],
  ["#d5c4f7", "Purple"],
  ["#b9d7fb", "Blue"],
  ["#b7e4c7", "Green"],
  ["#d8dae0", "Grey"],
];
const LINES: [EdgeLine, string][] = [["solid", "Solid"], ["dotted", "Dotted"], ["thick", "Thick"]];
const HEADS: [start: EdgeArrow, end: EdgeArrow, name: string][] = [
  ["open", "arrow", "Arrow →"],
  ["open", "open", "No arrow —"],
  ["arrow", "arrow", "Both ways ↔"],
  ["open", "circle", "Circle —○"],
  ["open", "cross", "Cross —×"],
];
const NEW_TEXT = "New step";

/** The node or the group at a place. */
const at = ({ entity }: Spot) => ({ node: entity && nodeId(entity), group: entity && groupId(entity) });

export class FlowCraft implements Craft<Edit> {
  readonly palette = make("div", "designer-palette");
  readonly hint = "Click a shape to change it, double-click to write in it, drag from one to another to connect them.";
  readonly plusTitle = "Add the next one (Tab), or drag to connect";
  readonly isNumbered = false;
  private direction: Control<string>;
  private source = "";
  private flow!: Flowchart;
  private model!: FlowModel;

  constructor(private desk: Desk<Edit>) {
    this.direction = segments<string>([["TD", "↓"], ["LR", "→"], ["BT", "↑"], ["RL", "←"]], (direction) => {
      desk.apply({ type: "direction", direction });
    });
    this.direction.el.setAttribute("aria-label", "Direction");
    const supply = (name: string, drawing: string, put: (from: string | null, group: string | null) => void) =>
      desk.supply({
        name,
        drawing,
        preview: (spot) => ({ aimed: spot.entity }),
        put: (spot) => {
          const { node, group } = at(spot ?? { entity: desk.selection.length === 1 ? desk.selection[0] : null, x: 0, y: 0 });
          put(node, group);
        },
      });
    const shapes = SHAPES.map(({ id, name, drawing }) => supply(name, drawing, (from, group) => this.add(id, from, group)));
    this.palette.append(
      make("div", "side-heading", "Add"),
      make("div", "designer-shapes", ...shapes, supply("Group", GROUP, (from) => this.addGroup(from))),
      make("div", "side-heading", "Direction"),
      this.direction.el,
    );
  }

  fits(type: string): boolean {
    return type.startsWith("flowchart");
  }

  read(source: string, db: unknown): boolean {
    const flow = readFlowchart(source);
    const model = flow && flowModel(db);
    if (!flow || !model || !isUnderstood(flow, model)) return false;
    Object.assign(this, { source, flow, model });
    this.direction.set((flow.graph.direction ?? "TD").replace("TB", "TD"));
    return true;
  }

  /** Mermaid gives each part a name that tells what it is. */
  partsOf(svg: SVGSVGElement): Map<Entity, Part> {
    const { flow, model } = this;
    const parts = new Map<Entity, Part>();
    const nameOf = (element: Element) => (element.id.startsWith(`${svg.id}-`) ? element.id.slice(svg.id.length + 1) : "");
    const groups = new Set(flow.graph.subgraphs.map(({ id }) => id));
    const addGroup = (id: string, element: SVGGElement) =>
      parts.set(groupEntity(id), { elements: [element], isBox: true, isTitled: true });
    for (const element of svg.querySelectorAll<SVGGElement>("g.cluster")) {
      if (groups.has(nameOf(element))) addGroup(nameOf(element), element);
    }
    for (const element of svg.querySelectorAll<SVGGElement>("g.node")) {
      const id = /^flowchart-(.*)-\d+$/s.exec(nameOf(element))?.[1];
      if (id !== undefined && flow.graph.nodeById.has(id)) parts.set(nodeEntity(id), { elements: [element], isBox: true, isNode: true });
      else if (groups.has(nameOf(element))) addGroup(nameOf(element), element); // an empty one
    }
    const drawn = new Map<string, SVGGraphicsElement[]>();
    for (const element of svg.querySelectorAll<SVGGraphicsElement>("g.edgePaths path[data-id], g.edgeLabels [data-id]")) {
      const name = element.dataset.id!;
      drawn.set(name, [...(drawn.get(name) ?? []), element]);
    }
    flow.graph.edges.forEach(({ entityId, source, target }, i) => {
      // One that goes back to where it comes from is drawn in three pieces.
      const loop = ["1", "mid", "2"].map((piece) => `${source}-cyclic-special-${piece}`);
      const names = source === target && drawn.has(loop[0]) ? loop : [model.edges[i].id];
      const elements: SVGGraphicsElement[] = [];
      let label: SVGGElement | undefined;
      for (const element of names.flatMap((name) => drawn.get(name) ?? [])) {
        const text = element.closest<SVGGElement>("g.edgeLabel");
        if (text) {
          elements.push(text);
          label = label && label.getBoundingClientRect().width > 0 ? label : text;
        } else elements.push(element, widen(element as SVGPathElement));
      }
      if (elements.length > 0) parts.set(entityId, { elements, isBox: false, label });
    });
    return parts;
  }

  textOf(entity: Entity): string {
    return textOf(this.flow, entity);
  }

  spansOf(entity: Entity): Span[] {
    const { flow, source } = this;
    // The same places, unless its statements had to be put apart.
    return flow.code === source ? entitySpans(flow.graph, flow.lines, entity) : [];
  }

  entityAt(offset: number): Entity | null {
    const { flow, source } = this;
    if (flow.code !== source) return null;
    const line = flow.lines.findIndex(({ start, end }) => offset >= start && offset <= end);
    const group = flow.graph.subgraphs.find(({ openLine }) => openLine === line);
    return group ? groupEntity(group.id) : entityAtOffset(flow.graph, offset);
  }

  everything(): Entity[] {
    return this.flow.graph.nodes.map(({ id }) => nodeEntity(id));
  }

  // --- Changing -------------------------------------------------------------

  change(source: string, edit: Edit): Changed | Problem {
    return change(source, edit);
  }

  isAsMeant(source: string, edit: Edit, before: unknown, after: unknown, created: Entity[]): boolean {
    const flow = readFlowchart(source);
    return flow !== null && isAsMeant(edit, flow, flowModel(before), flowModel(after), created);
  }

  write(of: Entity, text: string): void {
    this.desk.apply({ type: "text", of, text });
  }

  remove(entities: Entity[]): void {
    this.desk.apply({ type: "delete", entities });
  }

  /** Add a shape, and have it named. */
  private add(shape: ShapeId, from: string | null, group: string | null): void {
    const text = shape === "diamond" ? "Yes or no?" : NEW_TEXT;
    const edit: Edit = { type: "add", shape, text, ...(from !== null && { from }), ...(group !== null && { group }) };
    this.desk.apply(edit, ([created]) => this.desk.rename(created));
  }

  /** Make a group of what is chosen, or of a new step. */
  private addGroup(from: string | null = null): void {
    const { desk } = this;
    const chosen = desk.selection.map(nodeId).filter((id) => id !== null);
    const nodes = from !== null && !chosen.includes(from) ? [from] : chosen;
    const make = (nodes: string[]) => desk.apply({ type: "group", nodes, title: "New group" }, ([created]) => desk.rename(created));
    if (nodes.length > 0) make(nodes);
    else desk.apply({ type: "add", shape: "rect", text: NEW_TEXT }, ([created]) => make([nodeId(created)!]));
  }

  // --- On the drawing -------------------------------------------------------

  plusAt(entity: Entity): "right" | "below" | null {
    if (nodeId(entity) === null) return null;
    // Beside it: on the way of the diagram are its arrows.
    return /^(LR|RL)$/.test(this.flow.graph.direction ?? "") ? "below" : "right";
  }

  addTo(entity: Entity): void {
    this.add("rect", nodeId(entity), null);
  }

  drag(entity: Entity, spot: Spot): Preview | null {
    if (nodeId(entity) === null) return null;
    return { aimed: spot.entity === entity ? null : spot.entity, wire: { hasHead: true } };
  }

  drop(entity: Entity, spot: Spot): void {
    if (spot.entity === entity) return;
    const { node, group } = at(spot);
    if (node !== null) this.join(entity, spot);
    else this.add("rect", nodeId(entity), group);
  }

  join(from: Entity, spot: Spot): void {
    const { node } = at(spot);
    if (node !== null) this.desk.apply({ type: "connect", from: nodeId(from)!, to: node });
  }

  onKey(e: KeyboardEvent, selection: Entity[]): boolean {
    if (e.key !== "Tab" || e.shiftKey || selection.length !== 1 || nodeId(selection[0]) === null) return false;
    this.addTo(selection[0]);
    return true;
  }

  tools(selection: Entity[]): Tool[] {
    const { desk } = this;
    const nodes = selection.map(nodeId).filter((id) => id !== null);
    const [entity] = selection;
    const isOne = selection.length === 1;
    if (nodes.length === selection.length) {
      return [
        { label: "Shape", title: "Change the shape", opens: true, run: (el) => this.openShapes(el, nodes) },
        { label: "Color", title: "Change the color", color: colorOf(this.flow, nodes[0]), run: (el) => this.openColors(el, nodes) },
        ...(isOne
          ? [{ label: "Connect", title: "Then click what it leads to", icon: "arrow", isExtra: true, run: () => desk.link(entity) } as const]
          : []),
        { label: "Group", title: "Put in a group, or take out of one", opens: true, run: (el) => this.openGroups(el, nodes) },
      ];
    }
    if (!isOne) return [];
    const group = groupId(entity);
    if (group !== null) {
      const run = () => desk.apply({ type: "ungroup", group });
      return [{ label: "Ungroup", title: "Take the group away, but not what is in it", run }];
    }
    return [
      { label: "Line", title: "Change the line", opens: true, run: (el) => this.openLines(el, entity) },
      { label: "Turn around", title: "Have it lead the other way", run: () => desk.apply({ type: "reverse", edge: entity }) },
    ];
  }

  private openShapes(anchor: HTMLElement, nodes: string[]): void {
    const { nodeById } = this.flow.graph;
    choices(anchor, [...SHAPES, ...MORE_SHAPES], (shape) => nodes.every((node) => nodeById.get(node)?.shape === shape), (shape) => {
      this.desk.focus();
      this.desk.apply({ type: "shape", nodes, shape });
    });
  }

  private openColors(anchor: HTMLElement, nodes: string[]): void {
    const current = colorOf(this.flow, nodes[0]);
    const colors: [string | null, string][] = [[null, "No color"], ...COLORS];
    openPanel(anchor, "designer-colors", (close) =>
      colors.map(([color, name]) => {
        const el = make("button", color ? "designer-color" : "designer-color none");
        if (color) el.style.background = color;
        el.title = name;
        el.setAttribute("aria-label", name);
        el.setAttribute("aria-pressed", String(current === color));
        el.addEventListener("click", () => {
          close();
          this.desk.focus();
          this.desk.apply({ type: "color", nodes, color });
        });
        return el;
      }),
    );
  }

  private openGroups(anchor: HTMLElement, nodes: string[]): void {
    const { flow, desk } = this;
    const homes = new Set(nodes.map((id) => flow.groupOf.get(id) ?? null));
    const others = flow.graph.subgraphs.filter(({ id }) => homes.size > 1 || !homes.has(id));
    const items: MenuItem[] = [{ label: "New group", run: () => this.addGroup() }];
    if (others.length > 0) items.push("line");
    for (const { id } of others) {
      items.push({ label: `Move to “${textOf(flow, groupEntity(id))}”`, run: () => desk.apply({ type: "move", nodes, group: id }) });
    }
    if ([...homes].some((home) => home !== null)) {
      items.push("line", { label: "Take out of the group", run: () => desk.apply({ type: "move", nodes, group: null }) });
    }
    openMenu(anchor, items);
  }

  private openLines(anchor: HTMLElement, edge: Entity): void {
    const { desk } = this;
    const seg = edgeOf(this.flow.graph, edge)?.seg;
    if (!seg) return;
    const mark = (isChosen: boolean) => (isChosen ? { hint: "✓" } : {});
    openMenu(anchor, [
      ...LINES.map(([line, label]) => ({ label, ...mark(seg.line === line), run: () => desk.apply({ type: "arrow", edge, line }) })),
      "line",
      ...HEADS.map(([start, end, label]) => ({
        label,
        ...mark(seg.arrowStart === start && seg.arrowEnd === end),
        run: () => desk.apply({ type: "arrow", edge, start, end }),
      })),
    ]);
  }
}

/** A line is too thin to be hit: lay a wide one over it that can't be seen. */
export function widen<T extends SVGGeometryElement>(line: T): T {
  const wide = line.cloneNode() as T;
  for (const name of ["id", "style", "marker-end", "marker-start", "stroke", "stroke-width"]) wide.removeAttribute(name);
  wide.setAttribute("class", "designer-hit");
  line.after(wide);
  return wide;
}
