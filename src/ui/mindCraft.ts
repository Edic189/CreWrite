// What can be done with a mind map on its drawing. The changes themselves are in
// `mindmap.ts`.

import { make } from "./controls.ts";
import type { Changed, Craft, Desk, Entity, Part, Preview, Problem, Span, Spot, Tool } from "./craft.ts";
import {
  change,
  isAsMeant,
  isUnderstood,
  type MindEdit,
  type Mindmap,
  readMindmap,
  topicAt,
  topicEntity,
  topicIndex,
  type TopicShape,
  topicSpan,
  topicText,
} from "./mindmap.ts";
import { choices, type Choice } from "./shapes.ts";

const SHAPES: Choice<TopicShape>[] = [
  { id: "plain", name: "Plain", drawing: '<path d="M8 6h28a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3zM5 24h34" />' },
  { id: "square", name: "Square", drawing: '<path d="M5 5h34v18H5z"/>' },
  { id: "round", name: "Rounded", drawing: '<rect x="5" y="5" width="34" height="18" rx="7"/>' },
  { id: "circle", name: "Circle", drawing: '<circle cx="22" cy="14" r="11"/>' },
  { id: "cloud", name: "Cloud", drawing: '<path d="M13 23a6 6 0 0 1-3-11 7 7 0 0 1 11-6 7 7 0 0 1 12 5 6 6 0 0 1-2 12z"/>' },
  { id: "bang", name: "Bang", drawing: '<path d="M22 3l4 4 6-3 1 6 7 1-4 5 3 5-7 1-2 5-5-3-5 3-3-5-7 0 2-6-5-4 6-2 1-6 6 2z"/>' },
  { id: "hexagon", name: "Hexagon", drawing: '<path d="M11 4h22l7 10-7 10H11L4 14z"/>' },
];
const NEW_TEXT = "New idea";

export class MindCraft implements Craft<MindEdit> {
  readonly palette = make("div", "designer-palette");
  readonly hint = "Double-click an idea to write in it. Drag it onto another one to move it there.";
  readonly plusTitle = "Add one under it (Tab)";
  readonly isNumbered = true;
  private map!: Mindmap;

  constructor(private desk: Desk<MindEdit>) {
    // Dropped on an idea it goes under that one.
    const supply = (name: string, drawing: string, put: (to: Entity) => void) =>
      desk.supply({
        name,
        drawing,
        needsPart: true,
        preview: (spot) => ({ aimed: spot.entity }),
        put: (spot) => {
          const [chosen] = desk.selection.length === 1 ? desk.selection : [];
          put((spot ? spot.entity : chosen) ?? topicEntity(0));
        },
      });
    this.palette.append(
      make("div", "side-heading", "Add"),
      make(
        "div",
        "designer-shapes",
        supply("Under it", '<path d="M4 4h16v8H4zM24 16h16v8H24zM12 12v8h12"/>', (to) => this.addTo(to)),
        supply("Next to it", '<path d="M14 2h22v9H14zM14 17h22v9H14zM14 6.500H7v15h7M7 14H3"/>', (after) => this.follow(after)),
      ),
      make("div", "side-heading", "Keys"),
      keys([["Tab", "Add under it"], ["Enter", "Add next to it"], ["F2", "Change the text"], ["⌫", "Delete with all under it"]]),
    );
  }

  fits(type: string): boolean {
    return type === "mindmap";
  }

  read(source: string, db: unknown): boolean {
    const map = readMindmap(source);
    if (!map || !isUnderstood(map, db)) return false;
    this.map = map;
    return true;
  }

  partsOf(svg: SVGSVGElement): Map<Entity, Part> {
    const parts = new Map<Entity, Part>();
    for (const element of svg.querySelectorAll<SVGGElement>("g.mindmap-node")) {
      const index = /node_(\d+)$/.exec(element.id)?.[1];
      if (index) parts.set(topicEntity(Number(index)), { elements: [element], isBox: true, isNode: true });
    }
    return parts;
  }

  textOf(entity: Entity): string {
    return topicText(this.map, entity);
  }

  spansOf(entity: Entity): Span[] {
    return this.map.topics[topicIndex(entity)] ? [topicSpan(this.map, entity)] : [];
  }

  entityAt(offset: number): Entity | null {
    return topicAt(this.map, offset);
  }

  everything(): Entity[] {
    return this.map.topics.map((_, i) => topicEntity(i));
  }

  // --- Changing -------------------------------------------------------------

  change(source: string, edit: MindEdit): Changed | Problem {
    return change(source, edit);
  }

  isAsMeant(_source: string, edit: MindEdit, before: unknown, after: unknown): boolean {
    return isAsMeant(edit, before, after);
  }

  write(of: Entity, text: string): void {
    this.desk.apply({ type: "text", of, text });
  }

  remove(of: Entity[]): void {
    this.desk.apply({ type: "delete", of });
  }

  addTo(to: Entity): void {
    this.desk.apply({ type: "add", to, text: NEW_TEXT }, ([created]) => this.desk.rename(created));
  }

  private follow(after: Entity): void {
    this.desk.apply({ type: "follow", after, text: NEW_TEXT }, ([created]) => this.desk.rename(created));
  }

  // --- On the drawing -------------------------------------------------------

  /** On the side that is turned away from what it belongs to. */
  plusAt(entity: Entity): "left" | "right" {
    const { parent } = this.map.topics[topicIndex(entity)] ?? {};
    const [own, home] = [entity, topicEntity(parent ?? -1)].map((entity) => this.desk.placeOf(entity));
    return own && home && own.x + own.width / 2 < home.x + home.width / 2 ? "left" : "right";
  }

  drag(entity: Entity, spot: Spot, isPlus: boolean): Preview | null {
    if (isPlus) return { wire: { hasHead: false } };
    if (topicIndex(entity) === 0) return null; // with the one in the middle goes everything
    return { aimed: this.isGoal(entity, spot.entity) ? spot.entity : null, wire: { hasHead: true } };
  }

  drop(entity: Entity, spot: Spot, isPlus: boolean): void {
    if (isPlus) this.addTo(entity);
    else if (this.isGoal(entity, spot.entity)) this.join(entity, spot);
  }

  join(from: Entity, { entity: to }: Spot): void {
    const { selection } = this.desk;
    if (to !== null) this.desk.apply({ type: "move", of: selection.includes(from) ? selection : [from], to });
  }

  /** Whether an idea can be put under another one, which isn't one of its own. */
  private isGoal(entity: Entity, to: Entity | null): boolean {
    for (let index = to === null ? null : topicIndex(to); index !== null; index = this.map.topics[index].parent) {
      if (index === topicIndex(entity)) return false;
    }
    return to !== null;
  }

  onKey(e: KeyboardEvent, selection: Entity[]): boolean {
    const isPlain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (!isPlain || selection.length !== 1) return false;
    if (e.key === "Tab") this.addTo(selection[0]);
    else if (e.key === "Enter") this.follow(selection[0]);
    else return false;
    return true;
  }

  tools(selection: Entity[]): Tool[] {
    const { desk } = this;
    const [entity] = selection;
    const isOne = selection.length === 1;
    const isMiddle = selection.includes(topicEntity(0));
    const tools: Tool[] = [{ label: "Shape", title: "Change the shape", opens: true, run: (el) => this.openShapes(el, selection) }];
    if (isOne) tools.push({ label: "Add under it", title: "Add an idea (Tab)", isExtra: true, run: () => this.addTo(entity) });
    if (isOne && !isMiddle) {
      tools.push(
        { label: "Add next to it", title: "Add an idea (Enter)", isExtra: true, run: () => this.follow(entity) },
        { label: "Move", title: "Then click what it is to go under", icon: "arrow", run: () => desk.link(entity) },
      );
    }
    return tools;
  }

  private openShapes(anchor: HTMLElement, of: Entity[]): void {
    const { topics } = this.map;
    choices(anchor, SHAPES, (shape) => of.every((entity) => topics[topicIndex(entity)]?.shape === shape), (shape) => {
      this.desk.focus();
      this.desk.apply({ type: "shape", of, shape });
    });
  }
}

/** A short list of keys and what they do. */
export function keys(list: [key: string, what: string][]): HTMLElement {
  return make("dl", "designer-keys", ...list.flatMap(([key, what]) => [make("dt", "", make("kbd", "", key)), make("dd", "", what)]));
}
