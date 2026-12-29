// The drawing of a diagram that is being designed: what is clicked, dragged and written on
// it. Mermaid draws it and finds the places; here is only what lies over that. What its
// parts are and what a gesture does to them is up to the craft of its kind (`craft.ts`).

import { make } from "./controls.ts";
import type { Craft, Entity, Part, Preview, Spot } from "./craft.ts";
import { iconSvg } from "./icons.ts";
import { isMenuClick } from "./platform.ts";

/** What the canvas asks of the kind of diagram that is on it. */
type Drawn = Pick<
  Craft<never>,
  "partsOf" | "textOf" | "plusAt" | "plusTitle" | "addTo" | "drag" | "drop" | "join" | "write" | "rename" | "neighbour"
>;

/** Something was clicked: only it is chosen now, or, with `more`, it too. */
type OnSelect = (entity: Entity | null, more: boolean) => void;

/** Something was right-clicked, at a place in the window. */
type OnMenu = (entity: Entity | null, at: { x: number; y: number }) => void;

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
  private slot = make("div", "designer-slot");
  private svg: SVGSVGElement | null = null;
  /** The size of the drawing, and where it starts, in its own units. */
  private box = { left: 0, top: 0, width: 1, height: 1 };
  private camera = { scale: 1, left: 0, top: 0 };
  /** Keep everything in sight, until the user moves or zooms it. */
  private isFitting = true;

  private parts = new Map<Entity, Part>();
  /** Where they are in the drawing at its own size, once they have come to rest. */
  private places = new Map<Entity, DOMRect>();
  private selection: Entity[] = [];
  private craft: Drawn | null = null;
  private field: { box: HTMLTextAreaElement; done: (keep: boolean) => void; entity: Entity } | null = null;
  /** What waits for the click on what it is to be joined with. */
  private linking: Entity | null = null;

  constructor(private onSelect: OnSelect, private onMenu: OnMenu) {
    this.el.tabIndex = 0;
    this.el.setAttribute("role", "application");
    this.el.setAttribute("aria-label", "Drawing of the diagram");
    this.plus.innerHTML = iconSvg("plus");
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
    this.wire.style.display = "none";
    wires.append(head, this.wire);
    this.slot.hidden = true;
    this.el.append(this.stage, this.slot, this.marks, this.plus, wires);
    this.bindPointer();
    new ResizeObserver(() => this.svg && this.place()).observe(this.el);
  }

  // --- The drawing ----------------------------------------------------------

  /** Show a drawing. With a craft it can be changed here. */
  show(markup: string, craft: Drawn | null): void {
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
    this.craft = craft;
    this.parts = craft?.partsOf(this.svg) ?? new Map();
    for (const [entity, { elements }] of this.parts) for (const element of elements) element.dataset.entity = entity;
    this.plus.title = craft?.plusTitle ?? "";
    this.places = this.measure();
    this.el.classList.toggle("fixed", !craft);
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
    this.craft = null;
    this.parts.clear();
    this.places.clear();
    this.isFitting = true;
    this.stopLinking();
    this.endRename(false);
    this.select([]);
  }

  /** Have the nodes glide to where they are now from where they were. */
  private moveFrom(before: Map<Entity, { x: number; y: number }>): void {
    if (before.size === 0 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timing = { duration: MOVE_TIME, easing: "ease-out" };
    const now = this.nodeCentres();
    let hasMoved = false;
    for (const [entity, { x, y }] of now) {
      const [element] = this.parts.get(entity)!.elements;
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
      if (!this.parts.get(entity)!.isNode) continue;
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
    for (const [entity, { elements, body }] of this.parts) {
      let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const element of body ? [body] : elements) {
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

  /** Where a part is on the drawing, in its own units. */
  placeOf(entity: Entity): DOMRect | null {
    return this.places.get(entity) ?? null;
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
      const part = this.parts.get(entity);
      if (!part) continue;
      if (!part.isBox) {
        for (const element of part.elements) element.classList.add("chosen");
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
    const isFree = this.selection.length === 1 && this.linking === null && !this.field;
    const rect = isFree ? this.rectOf(entity) : null;
    const side = rect && this.craft ? this.craft.plusAt(entity) : null;
    this.plus.hidden = !side;
    if (!rect || !side) return;
    const isBelow = side === "below";
    const x = isBelow ? rect.left + rect.width / 2 : side === "left" ? rect.left - 24 : rect.left + rect.width + 24;
    const y = isBelow ? rect.top + rect.height + 24 : rect.top + rect.height / 2;
    Object.assign(this.plus.style, { left: `${x}px`, top: `${y}px` });
  }

  /** The node that is next to `entity` in a direction. */
  neighbour(entity: Entity | undefined, key: string): Entity | null {
    if (this.craft?.neighbour) return this.craft.neighbour(entity, key);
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
    const { craft } = this;
    if (craft?.rename) {
      craft.rename(entity, start);
      return;
    }
    if (!craft || !this.parts.has(entity)) return;
    const text = craft.textOf(entity);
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
      if (keep && box.value.trim() !== text.trim()) craft.write(entity, box.value);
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
    const { label, isTitled } = this.parts.get(entity) ?? {};
    const corner = this.el.getBoundingClientRect();
    const rect = label?.getBoundingClientRect();
    const hasLabel = rect !== undefined && rect.width > 0;
    const place = hasLabel ? new DOMRect(rect.left - corner.left, rect.top - corner.top, rect.width, rect.height) : this.rectOf(entity);
    if (!place) return;
    const size = Math.max(13, Math.min(22, 16 * this.camera.scale));
    box.style.fontSize = `${size}px`;
    // As big as what is written.
    box.style.width = "0";
    box.style.height = "0";
    const width = Math.min(360, Math.max(110, isTitled || hasLabel ? 0 : place.width, box.scrollWidth + 4));
    box.style.width = `${width}px`;
    const height = box.scrollHeight + 2;
    box.style.height = `${height}px`;
    box.style.left = `${place.left + place.width / 2 - width / 2}px`;
    box.style.top = `${isTitled && !hasLabel ? place.top : place.top + place.height / 2 - height / 2}px`;
  }

  // --- Dragging -------------------------------------------------------------

  /** Let the next click say what this is to be joined with. */
  link(from: Entity): void {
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
    this.preview(null);
    this.showMarks();
  }

  /** What is at a place in the window. Null if that isn't on the drawing. */
  spotAt(x: number, y: number): Spot | null {
    if (!this.el.contains(document.elementFromPoint(x, y))) return null;
    const corner = this.el.getBoundingClientRect();
    const { scale, left, top } = this.camera;
    return { entity: this.entityAt(x, y), x: (x - corner.left - left) / scale, y: (y - corner.top - top) / scale };
  }

  private entityAt(x: number, y: number): Entity | null {
    return document.elementFromPoint(x, y)?.closest<SVGElement>("[data-entity]")?.dataset.entity ?? null;
  }

  /** Show what a drop would do. A wire goes from a part to a place in the window. */
  preview(preview: Preview | null, from: Entity | null = null, x = 0, y = 0): void {
    for (const element of this.stage.querySelectorAll(".aimed")) element.classList.remove("aimed");
    const { aimed, wire, slot } = preview ?? {};
    for (const element of (aimed && this.parts.get(aimed)?.elements) || []) element.classList.add("aimed");

    this.slot.hidden = slot === undefined;
    if (slot !== undefined) {
      const { scale, left, top } = this.camera;
      Object.assign(this.slot.style, { left: `${left}px`, top: `${top + slot * scale}px`, width: `${this.box.width * scale}px` });
    }

    const rect = wire && from !== null ? this.rectOf(from) : null;
    this.wire.style.display = rect ? "" : "none";
    if (!rect) return;
    const corner = this.el.getBoundingClientRect();
    const [toX, toY] = [x - corner.left, y - corner.top];
    const [cx, cy] = [rect.left + rect.width / 2, wire!.isLevel ? toY : rect.top + rect.height / 2];
    const [dx, dy] = [toX - cx, toY - cy];
    // From its edge.
    const edge = 1 / Math.max(Math.abs(dx) / (rect.width / 2 + 4), Math.abs(dy) / (rect.height / 2 + 4), 1e-6);
    const part = wire!.isLevel ? 0 : Math.min(1, edge);
    this.wire.setAttribute("d", `M${cx + dx * part} ${cy + dy * part}L${toX} ${toY}`);
    if (wire!.hasHead) this.wire.setAttribute("marker-end", "url(#designer-head)");
    else this.wire.removeAttribute("marker-end");
  }

  // --- The pointer ----------------------------------------------------------

  private bindPointer(): void {
    const { el } = this;
    interface Held {
      entity: Entity | null;
      x: number;
      y: number;
      isDrag: boolean;
      isPlus: boolean;
      /** The part goes with the pointer. If not, the whole drawing does. */
      isPart: boolean;
    }
    let held: Held | null = null;

    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || isMenuClick(e) || this.field?.box.contains(e.target as Node)) return;
      e.preventDefault(); // or texts in the drawing would get selected
      el.focus({ preventScroll: true });
      this.endRename(true);
      const isPlus = this.plus.contains(e.target as Element);
      const entity = isPlus ? this.selection[0] : this.entityAt(e.clientX, e.clientY);
      held = { entity, x: e.clientX, y: e.clientY, isDrag: false, isPlus, isPart: false };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      const { clientX: x, clientY: y } = e;
      const { craft, linking } = this;
      if (!held) {
        if (linking === null || !craft) return;
        const spot = this.spotAt(x, y);
        this.preview(spot && craft.drag(linking, spot, false), linking, x, y);
        return;
      }
      if (!held.isDrag && Math.hypot(x - held.x, y - held.y) < CLICK) return;
      const spot = this.spotAt(x, y);
      const canDrag = held.entity !== null && linking === null && craft !== null;
      if (!held.isDrag) {
        held.isDrag = true;
        held.isPart = canDrag && spot !== null && craft.drag(held.entity!, spot, held.isPlus) !== null;
      }
      if (held.isPart && canDrag) {
        this.preview(spot && craft.drag(held.entity!, spot, held.isPlus), held.entity, x, y);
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
      const { entity, isDrag, isPlus, isPart } = held;
      held = null;
      el.classList.remove("moving");
      const { craft, linking } = this;
      const spot = this.spotAt(e.clientX, e.clientY);
      if (!isDrag) {
        if (!isDone) return;
        if (linking !== null) {
          this.stopLinking();
          if (spot) craft?.join(linking, spot);
        } else if (isPlus) craft?.addTo(entity!);
        else this.onSelect(entity, e.shiftKey || e.metaKey || e.ctrlKey);
        return;
      }
      if (!isPart) return;
      this.preview(null);
      this.showMarks();
      if (isDone && spot) craft?.drop(entity!, spot, isPlus);
    };
    el.addEventListener("pointerup", (e) => release(e, true));
    el.addEventListener("pointercancel", (e) => release(e, false));
    el.addEventListener("contextmenu", (e) => {
      if (this.field?.box.contains(e.target as Node)) return; // that is text
      e.preventDefault();
      el.focus({ preventScroll: true });
      this.endRename(true);
      this.stopLinking();
      const isPlus = this.plus.contains(e.target as Element);
      this.onMenu(isPlus ? this.selection[0] : this.entityAt(e.clientX, e.clientY), { x: e.clientX, y: e.clientY });
    });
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
