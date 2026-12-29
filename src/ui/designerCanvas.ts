// The drawing of a diagram that is being designed: what is clicked, dragged and written on
// it. Mermaid draws it and finds the places; here is only what lies over that. What a
// gesture does to the diagram is up to `designer.ts`.

import { make } from "./controls.ts";
import type { Entity, Flowchart } from "./flowchart.ts";
import { groupEntity, groupId, nodeEntity, nodeId, textOf } from "./flowchart.ts";
import type { FlowModel } from "./flowModel.ts";
import { iconSvg } from "./icons.ts";

export interface CanvasCallbacks {
  /** Something was clicked: only it is chosen now, or, with `more`, it too. */
  onSelect: (entity: Entity | null, more: boolean) => void;
  onConnect: (from: string, to: string) => void;
  /** An arrow was drawn to where there is nothing, or the + was clicked. */
  onAdd: (from: string, group: string | null) => void;
  onRename: (entity: Entity, text: string) => void;
}

/** What is at a place in the window. */
export interface Spot {
  node: string | null;
  group: string | null;
}

/** Clicks and drags are told apart by how far the pointer went (px). */
export const CLICK = 4;
const MIN_SCALE = 0.1;
const MAX_SCALE = 3;
/** A small diagram isn't blown up to fill the window. */
const FIT_SCALE = 1.25;
const MARGIN = 56;
const MOVE_TIME = 260;
const SVG = "http://www.w3.org/2000/svg";

const svgElement = <K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string>) => {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
};

export class DesignerCanvas {
  readonly el = make("div", "designer-canvas");
  private stage = make("div", "designer-stage");
  /** What is chosen is marked here, over the drawing. */
  private marks = make("div", "designer-marks");
  private plus = make("button", "designer-plus");
  private wire = svgElement("path", { class: "designer-wire" });
  private svg: SVGSVGElement | null = null;
  /** The size of the drawing, and where it starts, in its own units. */
  private box = { left: 0, top: 0, width: 1, height: 1 };
  private camera = { scale: 1, left: 0, top: 0 };
  /** Keep everything in sight, until the user moves or zooms it. */
  private isFitting = true;

  private parts = new Map<Entity, SVGGraphicsElement[]>();
  /** Where they are in the drawing at its own size, once they have come to rest. */
  private places = new Map<Entity, DOMRect>();
  private selection: Entity[] = [];
  private flow: Flowchart | null = null;
  private isRight = false;
  private field: { box: HTMLTextAreaElement; done: (keep: boolean) => void; entity: Entity } | null = null;
  /** Where an arrow is to come from that is waiting for the click on its end. */
  private linking: string | null = null;

  constructor(private cb: CanvasCallbacks) {
    this.el.tabIndex = 0;
    this.el.setAttribute("role", "application");
    this.el.setAttribute("aria-label", "Drawing of the diagram");
    this.plus.innerHTML = iconSvg("plus");
    this.plus.title = "Add the next one (Tab), or drag to connect";
    this.plus.tabIndex = -1;
    const wires = svgElement("svg", { class: "designer-wires" });
    const head = svgElement("marker", {
      id: "designer-head",
      viewBox: "0 0 10 10",
      refX: "8",
      refY: "5",
      markerWidth: "7",
      markerHeight: "7",
      orient: "auto-start-reverse",
    });
    head.append(svgElement("path", { d: "M0 0L10 5L0 10z" }));
    this.wire.setAttribute("marker-end", "url(#designer-head)");
    this.wire.style.display = "none";
    wires.append(head, this.wire);
    this.el.append(this.stage, this.marks, this.plus, wires);
    this.bindPointer();
    new ResizeObserver(() => this.svg && this.place()).observe(this.el);
  }

  // --- The drawing ----------------------------------------------------------

  /** Show a drawing. `flow` and `model` are what is in it, if that can be changed here. */
  show(markup: string, flow: Flowchart | null, model: FlowModel | null): void {
    const before = this.nodeCentres();
    const anchor = this.selection.find((entity) => this.parts.has(entity)) ?? [...this.parts.keys()][0];
    const anchorBefore = anchor && this.rectOf(anchor);
    this.stage.innerHTML = markup;
    this.svg = this.stage.querySelector("svg");
    if (!this.svg) return;
    const [left, top, width, height] = (this.svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
    const isKnown = width > 0 && height > 0;
    const size = this.svg.getBoundingClientRect();
    this.box = isKnown ? { left, top, width, height } : { left: 0, top: 0, width: size.width || 1, height: size.height || 1 };
    this.svg.style.maxWidth = "none";
    this.svg.removeAttribute("height");
    this.flow = flow;
    this.isRight = /^(LR|RL)$/.test(flow?.graph.direction ?? "");
    this.parts = flow && model ? this.partsOf(this.svg, flow, model) : new Map();
    this.places = this.measure();
    this.el.classList.toggle("fixed", !flow);
    const now = anchor && this.rectOf(anchor);
    if (!this.isFitting && now && anchorBefore) {
      // What one looks at stays where it was.
      this.camera.left += anchorBefore.left + anchorBefore.width / 2 - now.left - now.width / 2;
      this.camera.top += anchorBefore.top + anchorBefore.height / 2 - now.top - now.height / 2;
    }
    this.place();
    this.moveFrom(before);
  }

  clear(): void {
    this.stage.replaceChildren();
    this.svg = null;
    this.flow = null;
    this.parts.clear();
    this.places.clear();
    this.isFitting = true;
    this.stopLinking();
    this.endRename(false);
    this.select([]);
  }

  /** Mermaid gives each part a name that tells what it is. */
  private partsOf(svg: SVGSVGElement, flow: Flowchart, model: FlowModel): Map<Entity, SVGGraphicsElement[]> {
    const parts = new Map<Entity, SVGGraphicsElement[]>();
    const add = (entity: Entity, element: SVGGraphicsElement) => {
      element.dataset.entity = entity;
      parts.set(entity, [...(parts.get(entity) ?? []), element]);
    };
    const nameOf = (element: Element) => (element.id.startsWith(`${svg.id}-`) ? element.id.slice(svg.id.length + 1) : "");
    const groups = new Set(flow.graph.subgraphs.map(({ id }) => id));
    for (const element of svg.querySelectorAll<SVGGElement>("g.cluster")) {
      if (groups.has(nameOf(element))) add(groupEntity(nameOf(element)), element);
    }
    for (const element of svg.querySelectorAll<SVGGElement>("g.node")) {
      const id = /^flowchart-(.*)-\d+$/s.exec(nameOf(element))?.[1];
      if (id !== undefined && flow.graph.nodeById.has(id)) add(nodeEntity(id), element);
      else if (groups.has(nameOf(element))) add(groupEntity(nameOf(element)), element); // an empty one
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
      for (const element of names.flatMap((name) => drawn.get(name) ?? [])) {
        const label = element.closest<SVGGElement>("g.edgeLabel");
        if (label) add(entityId, label);
        else {
          // A line is too thin to be hit.
          const wide = element.cloneNode() as SVGPathElement;
          for (const name of ["id", "style", "marker-end", "marker-start"]) wide.removeAttribute(name);
          wide.setAttribute("class", "designer-hit");
          element.after(wide);
          add(entityId, element);
          wide.dataset.entity = entityId;
        }
      }
    });
    return parts;
  }

  /** Have the nodes glide to where they are now from where they were. */
  private moveFrom(before: Map<Entity, { x: number; y: number }>): void {
    if (before.size === 0 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timing = { duration: MOVE_TIME, easing: "ease-out" };
    const now = this.nodeCentres();
    let hasMoved = false;
    for (const [entity, { x, y }] of now) {
      const [element] = this.parts.get(entity)!;
      const old = before.get(entity);
      if (!old) {
        element.animate([{ opacity: 0 }, { opacity: 1 }], timing);
        continue;
      }
      const [dx, dy] = [(old.x - x) / this.camera.scale, (old.y - y) / this.camera.scale];
      if (Math.hypot(dx, dy) < 1) continue;
      hasMoved = true;
      const at = element.transform.baseVal.consolidate()?.matrix;
      const place = (dx: number, dy: number) => ({ transform: `translate(${(at?.e ?? 0) + dx}px, ${(at?.f ?? 0) + dy}px)` });
      element.animate([place(dx, dy), place(0, 0)], timing);
    }
    if (!hasMoved) return;
    for (const lines of this.svg!.querySelectorAll("g.edgePaths, g.edgeLabels, g.clusters")) {
      lines.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], timing);
    }
    for (const mark of [this.marks, this.plus]) mark.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], timing);
  }

  private nodeCentres(): Map<Entity, { x: number; y: number }> {
    const centres = new Map<Entity, { x: number; y: number }>();
    for (const entity of this.places.keys()) {
      if (nodeId(entity) === null) continue;
      const { left, top, width, height } = this.rectOf(entity)!;
      centres.set(entity, { x: left + width / 2, y: top + height / 2 });
    }
    return centres;
  }

  // --- Moving and zooming ---------------------------------------------------

  /** Put the drawing where the camera has it, and what lies over it too. */
  private place(): void {
    if (!this.svg) return;
    const { clientWidth, clientHeight } = this.el;
    const { width, height } = this.box;
    if (this.isFitting && clientWidth > 0) {
      const room = Math.min((clientWidth - 2 * MARGIN) / width, (clientHeight - 2 * MARGIN) / height);
      const scale = Math.max(MIN_SCALE, Math.min(FIT_SCALE, room));
      this.camera = { scale, left: (clientWidth - width * scale) / 2, top: (clientHeight - height * scale) / 2 };
    }
    const { scale, left, top } = this.camera;
    // By its size and not by a transform, which WebKit gets wrong for texts in it.
    this.svg.style.width = `${width * scale}px`;
    this.svg.style.height = `${height * scale}px`;
    this.stage.style.transform = `translate(${left}px, ${top}px)`;
    this.el.style.backgroundPosition = `${left}px ${top}px`;
    this.showMarks();
    this.placeField();
  }

  zoom(factor: number, at?: { x: number; y: number }): void {
    const { scale, left, top } = this.camera;
    const { x, y } = at ?? { x: this.el.clientWidth / 2, y: this.el.clientHeight / 2 };
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
    this.isFitting = false;
    this.camera = { scale: next, left: x - ((x - left) * next) / scale, top: y - ((y - top) * next) / scale };
    this.place();
  }

  fit(): void {
    this.isFitting = true;
    this.place();
  }

  /** Bring a part into sight if it isn't. */
  private reveal(entity: Entity): void {
    const rect = this.rectOf(entity);
    if (!rect || this.isFitting) return;
    const { clientWidth, clientHeight } = this.el;
    const shift = (start: number, size: number, room: number) =>
      start < MARGIN / 2 || size > room ? MARGIN / 2 - start : Math.min(0, room - MARGIN / 2 - size - start);
    const [dx, dy] = [shift(rect.left, rect.width, clientWidth), shift(rect.top, rect.height, clientHeight)];
    if (!dx && !dy) return;
    this.camera.left += dx;
    this.camera.top += dy;
    this.place();
  }

  // --- What is chosen -------------------------------------------------------

  has(entity: Entity): boolean {
    return this.parts.has(entity);
  }

  select(entities: Entity[]): void {
    this.selection = entities;
    this.showMarks();
    if (entities.length === 1) this.reveal(entities[0]);
  }

  private measure(): Map<Entity, DOMRect> {
    const svg = this.svg!;
    svg.style.width = `${this.box.width}px`;
    svg.style.height = `${this.box.height}px`;
    const corner = svg.getBoundingClientRect();
    const places = new Map<Entity, DOMRect>();
    for (const [entity, elements] of this.parts) {
      let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const element of elements) {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue; // an arrow without a text has an empty one
        left = Math.min(left, rect.left);
        top = Math.min(top, rect.top);
        right = Math.max(right, rect.right);
        bottom = Math.max(bottom, rect.bottom);
      }
      if (left <= right) places.set(entity, new DOMRect(left - corner.left, top - corner.top, right - left, bottom - top));
    }
    return places;
  }

  /** Where a part is, from the corner of the canvas. */
  private rectOf(entity: Entity): DOMRect | null {
    const place = this.places.get(entity);
    if (!place) return null;
    const { scale, left, top } = this.camera;
    return new DOMRect(left + place.x * scale, top + place.y * scale, place.width * scale, place.height * scale);
  }

  private showMarks(): void {
    for (const element of this.stage.querySelectorAll(".chosen")) element.classList.remove("chosen");
    const boxes: HTMLElement[] = [];
    for (const entity of this.selection) {
      const elements = this.parts.get(entity);
      if (!elements) continue;
      if (nodeId(entity) === null && groupId(entity) === null) {
        for (const element of elements) element.classList.add("chosen");
        continue;
      }
      const rect = this.rectOf(entity);
      if (!rect || this.field?.entity === entity) continue; // that has a frame of its own
      const { left, top, width, height } = rect;
      const box = make("div", "designer-mark");
      Object.assign(box.style, { left: `${left - 5}px`, top: `${top - 5}px`, width: `${width + 10}px`, height: `${height + 10}px` });
      boxes.push(box);
    }
    this.marks.replaceChildren(...boxes);

    const [entity] = this.selection;
    const id = this.selection.length === 1 ? nodeId(entity) : null;
    const rect = id !== null && !this.linking && !this.field ? this.rectOf(entity) : null;
    this.plus.hidden = !rect;
    if (!rect) return;
    // Beside it: on the way of the diagram are its arrows.
    const x = this.isRight ? rect.left + rect.width / 2 : rect.left + rect.width + 24;
    const y = this.isRight ? rect.top + rect.height + 24 : rect.top + rect.height / 2;
    Object.assign(this.plus.style, { left: `${x}px`, top: `${y}px` });
  }

  /** The node that is next to `entity` in a direction. */
  neighbour(entity: Entity | undefined, key: string): Entity | null {
    const centres = this.nodeCentres();
    const from = entity && this.rectOf(entity);
    if (!from) return centres.keys().next().value ?? null;
    const [x, y] = [from.left + from.width / 2, from.top + from.height / 2];
    let best: Entity | null = null;
    let least = Infinity;
    for (const [other, centre] of centres) {
      if (other === entity) continue;
      const [dx, dy] = [centre.x - x, centre.y - y];
      const isAcross = key === "ArrowLeft" || key === "ArrowRight";
      const along = isAcross ? (key === "ArrowRight" ? dx : -dx) : key === "ArrowDown" ? dy : -dy;
      const aside = Math.abs(isAcross ? dy : dx);
      if (along < 8 || along + 2 * aside >= least) continue;
      best = other;
      least = along + 2 * aside;
    }
    return best;
  }

  // --- Writing --------------------------------------------------------------

  /** Write the text of a part in its place. With `start`, that takes the place of what is
   * there. */
  rename(entity: Entity, start?: string): void {
    this.endRename(true);
    if (!this.flow || !this.parts.has(entity)) return;
    const text = textOf(this.flow, entity);
    const box = make("textarea", "designer-field");
    box.rows = 1;
    box.value = start ?? text;
    box.spellcheck = false;
    box.setAttribute("aria-label", "Text");
    const done = (keep: boolean) => {
      if (this.field?.box !== box) return;
      this.field = null;
      box.remove();
      this.showMarks();
      if (keep && box.value.trim() !== text.trim()) this.cb.onRename(entity, box.value);
    };
    this.field = { box, done, entity };
    box.addEventListener("input", () => this.placeField());
    box.addEventListener("blur", () => done(true));
    box.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      const isDone = (e.key === "Enter" && !e.shiftKey) || e.key === "Tab" || e.key === "Escape";
      if (!isDone) return;
      e.preventDefault();
      done(e.key !== "Escape");
      this.el.focus({ preventScroll: true });
    });
    this.el.append(box);
    this.showMarks();
    this.placeField();
    box.focus({ preventScroll: true });
    if (start === undefined) box.select();
  }

  /** Take what is being written, or leave it. */
  endRename(keep: boolean): void {
    this.field?.done(keep);
  }

  private placeField(): void {
    if (!this.field) return;
    const { box, entity } = this.field;
    const isGroup = groupId(entity) !== null;
    const label = this.parts.get(entity)?.find((element) => element.matches(".edgeLabel") && element.getBoundingClientRect().width > 0);
    const corner = this.el.getBoundingClientRect();
    const rect = label?.getBoundingClientRect();
    const place = rect ? new DOMRect(rect.left - corner.left, rect.top - corner.top, rect.width, rect.height) : this.rectOf(entity);
    if (!place) return;
    const size = Math.max(13, Math.min(22, 16 * this.camera.scale));
    box.style.fontSize = `${size}px`;
    // As big as what is written.
    box.style.width = "0";
    box.style.height = "0";
    const width = Math.min(360, Math.max(110, isGroup || label ? 0 : place.width, box.scrollWidth + 4));
    box.style.width = `${width}px`;
    const height = box.scrollHeight + 2;
    box.style.height = `${height}px`;
    box.style.left = `${place.left + place.width / 2 - width / 2}px`;
    box.style.top = `${isGroup ? place.top : place.top + place.height / 2 - height / 2}px`;
  }

  // --- Drawing arrows -------------------------------------------------------

  /** Let the next click on a node be the end of an arrow from this one. */
  link(from: string): void {
    this.linking = from;
    this.el.classList.add("linking");
    this.showMarks();
  }

  get isLinking(): boolean {
    return this.linking !== null;
  }

  stopLinking(): void {
    this.linking = null;
    this.el.classList.remove("linking");
    this.showWire(null);
    this.light(null);
    this.showMarks();
  }

  /** What is at a place in the window. */
  spotAt(x: number, y: number): Spot | null {
    if (!this.el.contains(document.elementFromPoint(x, y))) return null;
    const entity = this.entityAt(x, y) ?? "";
    return { node: nodeId(entity), group: groupId(entity) };
  }

  private entityAt(x: number, y: number): Entity | null {
    return document.elementFromPoint(x, y)?.closest<SVGElement>("[data-entity]")?.dataset.entity ?? null;
  }

  /** Show where something would be dropped. */
  light(spot: Spot | null): void {
    for (const element of this.stage.querySelectorAll(".aimed")) element.classList.remove("aimed");
    if (!spot) return;
    const entity = spot.node !== null ? nodeEntity(spot.node) : spot.group !== null ? groupEntity(spot.group) : "";
    for (const element of this.parts.get(entity) ?? []) element.classList.add("aimed");
  }

  /** The arrow that is being drawn, from a node to a place in the window. */
  private showWire(from: string | null, x = 0, y = 0): void {
    const rect = from === null ? null : this.rectOf(nodeEntity(from));
    this.wire.style.display = rect ? "" : "none";
    if (!rect) return;
    const corner = this.el.getBoundingClientRect();
    const [cx, cy] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
    const [dx, dy] = [x - corner.left - cx, y - corner.top - cy];
    // From its edge.
    const part = Math.min(1, 1 / Math.max(Math.abs(dx) / (rect.width / 2 + 4), Math.abs(dy) / (rect.height / 2 + 4), 1e-6));
    this.wire.setAttribute("d", `M${cx + dx * part} ${cy + dy * part}L${cx + dx} ${cy + dy}`);
  }

  // --- The pointer ----------------------------------------------------------

  private bindPointer(): void {
    const { el } = this;
    let held: { from: string | null; entity: Entity | null; x: number; y: number; isDrag: boolean; isPlus: boolean } | null = null;

    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this.field?.box.contains(e.target as Node)) return;
      e.preventDefault(); // or texts in the drawing would get selected
      el.focus({ preventScroll: true });
      this.endRename(true);
      const target = e.target as Element;
      const isPlus = this.plus.contains(target);
      const entity = isPlus ? this.selection[0] : this.entityAt(e.clientX, e.clientY);
      held = { from: entity && nodeId(entity), entity, x: e.clientX, y: e.clientY, isDrag: false, isPlus };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      const { clientX: x, clientY: y } = e;
      if (!held) {
        if (this.linking === null) return;
        const spot = this.spotAt(x, y);
        this.light(spot?.node ? spot : null);
        this.showWire(this.linking, x, y);
        return;
      }
      if (!held.isDrag && Math.hypot(x - held.x, y - held.y) < CLICK) return;
      held.isDrag = true;
      if (held.from !== null && this.linking === null) {
        const spot = this.spotAt(x, y);
        this.light(spot?.node === held.from ? null : spot);
        this.showWire(held.from, x, y);
        this.plus.hidden = true;
        return;
      }
      this.isFitting = false;
      this.camera.left += x - held.x;
      this.camera.top += y - held.y;
      Object.assign(held, { x, y });
      el.classList.add("moving");
      this.place();
    });
    const release = (e: PointerEvent, isDone: boolean) => {
      if (!held) return;
      const { from, entity, isDrag, isPlus } = held;
      held = null;
      el.classList.remove("moving");
      const { linking } = this;
      if (!isDrag) {
        if (!isDone) return;
        if (linking !== null) {
          this.stopLinking();
          if (from !== null) this.cb.onConnect(linking, from);
        } else if (isPlus) this.cb.onAdd(from!, null);
        else this.cb.onSelect(entity, e.shiftKey || e.metaKey || e.ctrlKey);
        return;
      }
      if (from === null || linking !== null) return;
      const spot = this.spotAt(e.clientX, e.clientY);
      this.showWire(null);
      this.light(null);
      this.showMarks();
      if (!isDone || !spot || spot.node === from) return;
      if (spot.node !== null) this.cb.onConnect(from, spot.node);
      else this.cb.onAdd(from, spot.group);
    };
    el.addEventListener("pointerup", (e) => release(e, true));
    el.addEventListener("pointercancel", (e) => release(e, false));
    el.addEventListener("dblclick", (e) => {
      const entity = this.entityAt(e.clientX, e.clientY);
      if (entity && !this.plus.contains(e.target as Node)) this.rename(entity);
    });
    el.addEventListener(
      "wheel",
      (e) => {
        if (this.field?.box.contains(e.target as Node)) return;
        e.preventDefault();
        const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
        if (e.ctrlKey || e.metaKey) {
          const corner = el.getBoundingClientRect();
          const delta = Math.max(-60, Math.min(60, e.deltaY * lines));
          this.zoom(Math.exp(-delta * 0.012), { x: e.clientX - corner.left, y: e.clientY - corner.top });
          return;
        }
        this.isFitting = false;
        this.camera.left -= e.deltaX * lines;
        this.camera.top -= e.deltaY * lines;
        this.place();
      },
      { passive: false },
    );
  }
}
