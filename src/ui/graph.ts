// The graph: every note is a dot, and a line joins two notes if one links to the other.
// It is drawn on a canvas; `graphLayout.ts` finds the places, `graphModel.ts` says what
// to show. On the left are the folders and tags, to light up their notes, and a field to
// find a note.
//
// Drag a note to move it, or the background to move everything; the wheel zooms.

import { folderCounts, isInView, parentDir, type View as Filter } from "../notesView.ts";
import type { GraphData } from "../types";
import { make, segments, settingRow, switchControl } from "./controls.ts";
import { arrange, COLD, COOLING, step } from "./graphLayout.ts";
import { around, type Camera, fit, type GraphNote, graphNotes, type Link, linksAmong, TakenPlaces } from "./graphModel.ts";
import { iconSvg } from "./icons.ts";
import { openMenu } from "./menu.ts";
import { noteMatcher } from "./noteMatch.ts";
import { isTouch } from "./phone.ts";
import { isMenuClick } from "./platform.ts";
import { sideRow } from "./tree.ts";
import { View } from "./view.ts";

interface Point {
  x: number;
  y: number;
}

/** How long a big layout is worked out before it is first shown (ms). */
const HEAD_START = 120;
/** How long the notes take to get to their new places (ms). */
const MOVE_TIME = 500;
const MIN_SCALE = 0.05;
const MAX_SCALE = 4;
/** A few notes aren't blown up to fill the window. */
const FIT_SCALE = 1.6;
/** Lines drawn in one go: fewer calls, but short enough paths to stay fast. */
const LINE_BATCH = 100;
/** Labels tried at once. With more notes than this, they go over the dots, and the faint
 * ones are left out. */
const MAX_LABELS = 400;
const MANY_NOTES = 1500;
const LABEL_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
/** How strong a note is drawn that isn't among those lit up. */
const FAINT = 0.3;
/** Rows of tags, and of found notes. */
const FEW_TAGS = 12;
const MAX_FOUND = 50;

type Place = { x: number; y: number };

export interface GraphCallbacks {
  onOpenNote: (path: string) => void;
  /** Show only what is around this note. */
  onShowNear: (path: string) => void;
}

export class GraphView {
  private view = new View("Graph", "graph", () => this.stop(), "main");
  private canvas = make("canvas", "graph-canvas");
  private ctx = this.canvas.getContext("2d")!;
  private status = make("div", "graph-status");
  private scope = make("div", "graph-scope");
  private search = make("input", "search-field");
  private lists = make("div", "view-list");
  private lone: HTMLElement;

  private all: GraphNote[] = [];
  private find: (query: string) => GraphNote[] = () => [];
  private notes: GraphNote[] = [];
  private links: Link[] = [];
  /** The note that is open in the editor. */
  private open_: GraphNote | null = null;
  /** Only the notes near the open one, up to this many links away; 0 = all. */
  private steps = 0;
  private withLone = true;

  /** Whose notes are lit up. */
  private filter: Filter = { kind: "all" };
  private lit: Set<GraphNote> | null = null;
  private hover: GraphNote | null = null;
  /** How strong each note is drawn now: it goes to where it should be little by little. */
  private strength = new Map<GraphNote, number>();
  /** The notes on their way to where the layout has put them. */
  private move: { start: number; paths: { note: GraphNote; from: Place; to: Place }[] } | null = null;

  private camera: Camera = { scale: 1, left: 0, top: 0 };
  /** Keep everything in the window, until the user moves or zooms it. */
  private isFitting = true;
  private width = 0;
  private height = 0;
  private heat = 0;
  private frame: number | null = null;
  private colors = { accent: "", text: "", dim: "", bg: "" };
  private widths = new Map<string, number>();

  constructor(private cb: GraphCallbacks) {
    this.search.type = "search";
    this.search.placeholder = "Find a note";
    this.search.spellcheck = false;
    this.search.addEventListener("input", () => this.renderLists());
    this.search.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.lists.querySelector<HTMLElement>(".side-row")?.click();
      if (e.key !== "Escape" || !this.search.value) return;
      e.preventDefault(); // only the search ends, the graph stays open
      this.search.value = "";
      this.renderLists();
    });
    const lone = switchControl((on) => {
      this.withLone = on;
      this.choose();
    });
    lone.set(true);
    this.lone = settingRow("Notes without links", lone);
    this.view.side.append(this.scope, this.search, this.lists, this.lone);

    const zoom = (factor: number) => this.zoomAt(this.width / 2, this.height / 2, factor);
    const button = (icon: "plus" | "minus" | "fit", title: string, run: () => void) => {
      const el = make("button", "icon-btn");
      el.innerHTML = iconSvg(icon);
      el.title = title;
      el.addEventListener("click", run);
      return el;
    };
    const controls = make(
      "div",
      "graph-controls",
      button("minus", "Zoom out", () => zoom(1 / 1.3)),
      button("fit", "Show everything", () => this.showAll()),
      button("plus", "Zoom in", () => zoom(1.3)),
    );
    this.view.main.append(this.canvas, this.status, controls);
    this.bindPointer();
    new ResizeObserver(() => {
      if (!this.view.isOpen) return;
      this.measure();
      this.draw(); // at once, or the canvas would be empty until the next frame
      this.start();
    }).observe(this.view.main);
  }

  /** Show the graph. `path` is the open note; with `near`, only the notes around it. */
  open(data: GraphData, path: string | null, near = false): void {
    this.all = graphNotes(data);
    const byPath = new Map(this.all.map((note) => [note.path, note]));
    const match = noteMatcher(this.all, path ? [path] : []);
    this.find = (query) => match(query).map(({ note }) => byPath.get(note.path)!);
    this.open_ = this.all.find((note) => note.path === path) ?? null;
    this.steps = near && this.open_ ? 1 : 0;
    this.filter = { kind: "all" };
    this.lit = this.hover = null;
    this.search.value = "";
    this.strength.clear();
    const css = getComputedStyle(document.documentElement);
    const color = (name: string) => css.getPropertyValue(name).trim();
    this.colors = { accent: color("--accent"), text: color("--text"), dim: color("--text-dim"), bg: color("--bg") };

    this.view.open();
    this.measure(); // not before: what is hidden has no size
    this.renderScope();
    this.renderLists();
    this.choose(true);
  }

  private openMenu(note: GraphNote | null, at: { x: number; y: number }): void {
    if (!note) {
      openMenu(at, [{ label: "Show everything", run: () => this.showAll() }]);
      return;
    }
    const isNear = this.steps > 0 && note === this.open_;
    openMenu(at, [
      { label: "Open", run: () => this.openNote(note) },
      ...(isNear || !note.linked.size ? [] : [{ label: "Show what is around it", run: () => this.cb.onShowNear(note.path) }]),
    ]);
  }

  /** Have all of it in the window. */
  private showAll(): void {
    this.isFitting = true;
    this.start();
  }

  private stop(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.hover = null;
  }

  // --- What is shown --------------------------------------------------------

  /** Take the notes that belong to what is chosen, and lay them out. The first time they
   * are simply there, later they move to their new places. */
  private choose(isFirst = false): void {
    const { open_: open, steps } = this;
    const shown = this.notes;
    this.lone.hidden = steps > 0; // those near a note all have links
    this.notes = steps && open ? around(open, steps) : this.all.filter((n) => this.withLone || n.linked.size || n === open);
    this.links = linksAmong(this.notes);
    this.hover = null;
    this.isFitting = true;

    const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const before = new Map(shown.map((note) => [note, { x: note.x, y: note.y }]));
    this.move = null;
    this.heat = arrange(this.notes, this.links) ? 0 : 1;
    // A big one would start as a tangle that takes seconds to come apart.
    const end = performance.now() + (isStill ? 800 : HEAD_START);
    while (this.heat > COLD && performance.now() < end) this.cool();
    if (isStill) this.heat = 0;
    if (isFirst || isStill) {
      this.camera = this.fitted();
    } else {
      for (const note of this.notes) if (!before.has(note)) this.strength.set(note, 0); // they appear
      if (!this.heat) {
        const paths = this.notes.map((note) => {
          const to = { x: note.x, y: note.y };
          return { note, from: before.get(note) ?? to, to };
        });
        this.move = { start: performance.now(), paths };
      }
    }
    this.showStatus();
    this.start();
  }

  private renderScope(): void {
    const { open_: open } = this;
    this.scope.replaceChildren();
    if (!open) return;
    const near = segments<number>([[1, "1"], [2, "2"], [3, "3"]], (steps) => {
      this.steps = steps;
      this.choose();
    });
    const distance = settingRow("Links away", near);
    const scope = segments<boolean>([[true, "This note"], [false, "All notes"]], (isNear) => {
      this.steps = isNear ? 1 : 0;
      near.set(1);
      distance.hidden = !isNear;
      this.choose();
    });
    scope.set(this.steps > 0);
    near.set(this.steps || 1);
    distance.hidden = this.steps === 0;
    scope.el.title = open.name;
    this.scope.append(scope.el, distance);
  }

  /** The folders and tags, or the notes that match what is typed. */
  private renderLists(): void {
    const query = this.search.value.trim();
    if (query) {
      const found = this.find(query);
      this.light(new Set(found));
      const rows = found.slice(0, MAX_FOUND).map((note) => {
        const row = sideRow("link", note.name, note.linked.size, false);
        row.title = note.path;
        row.addEventListener("click", () => this.openNote(note));
        for (const event of ["pointerenter", "focus"]) row.addEventListener(event, () => this.point(note));
        for (const event of ["pointerleave", "blur"]) row.addEventListener(event, () => this.point(null));
        return row;
      });
      this.lists.replaceChildren(...(rows.length ? rows : [make("div", "list-empty", "No note has that name.")]));
      return;
    }

    const isChosen = (filter: Filter) => JSON.stringify(filter) === JSON.stringify(this.filter);
    const row = (icon: "folder" | "tag", name: string, count: number, filter: Filter) => {
      const el = sideRow(icon, name, count, isChosen(filter));
      el.setAttribute("aria-pressed", String(isChosen(filter)));
      el.addEventListener("click", () => {
        this.filter = isChosen(filter) ? { kind: "all" } : filter;
        this.renderLists();
      });
      return el;
    };
    const folders = [...folderCounts(this.all)]
      .filter(([path]) => !parentDir(path))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, count]) => row("folder", path, count, { kind: "folder", path }));
    const tags = tagCounts(this.all)
      .slice(0, FEW_TAGS)
      .map(([tag, count]) => row("tag", tag, count, { kind: "tag", tag }));
    const heading = (text: string) => make("div", "side-heading", text);
    this.lists.replaceChildren(
      ...(folders.length ? [heading("Folders"), ...folders] : []),
      ...(tags.length ? [heading("Tags"), ...tags] : []),
    );
    const { filter } = this;
    const isLit = ({ path, tags }: GraphNote) => isInView({ path, tags, modified: 0 }, filter, 0);
    this.light(filter.kind === "all" ? null : new Set(this.all.filter(isLit)));
  }

  private light(notes: Set<GraphNote> | null): void {
    this.lit = notes;
    this.start();
  }

  private point(note: GraphNote | null): void {
    if (note === this.hover) return;
    this.hover = note;
    this.showStatus();
    this.start();
  }

  private showStatus(): void {
    const { hover, notes, links } = this;
    const count = (number: number, noun: string) => `${number} ${noun}${number === 1 ? "" : "s"}`;
    this.status.textContent = hover
      ? [hover.name, parentDir(hover.path), count(hover.linked.size, "link")].filter(Boolean).join(" · ")
      : !this.all.length
        ? "No notes yet."
        : links.length || this.steps
          ? `${count(notes.length, "note")} · ${count(links.length, "link")}`
          : "No note links to another one yet. Type [[ in a note to link it.";
  }

  private openNote({ path }: GraphNote): void {
    this.view.close();
    this.cb.onOpenNote(path);
  }

  // --- Moving ---------------------------------------------------------------

  private cool(): void {
    step(this.notes, this.links, this.heat);
    this.heat *= COOLING;
  }

  private fitted(): Camera {
    return fit(this.notes, this.width, this.height, 70, FIT_SCALE);
  }

  private start(): void {
    if (this.view.isOpen && this.frame === null) this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (): void => {
    this.frame = null;
    let isMoving = false;
    if (this.move) {
      const { start, paths } = this.move;
      const left = Math.max(0, 1 - (performance.now() - start) / MOVE_TIME) ** 3;
      for (const { note, from, to } of paths) {
        note.x = to.x + (from.x - to.x) * left;
        note.y = to.y + (from.y - to.y) * left;
      }
      if (!left) this.move = null;
      isMoving = true;
    } else if (this.heat > COLD) {
      this.cool();
      isMoving = true;
    }
    if (this.isFitting) {
      const to = this.fitted();
      const { camera } = this;
      const isNear = Math.abs(to.left - camera.left) + Math.abs(to.top - camera.top) < 0.5 && Math.abs(to.scale - camera.scale) < 0.001;
      const part = isNear ? 1 : 0.15;
      camera.scale += (to.scale - camera.scale) * part;
      camera.left += (to.left - camera.left) * part;
      camera.top += (to.top - camera.top) * part;
      isMoving ||= !isNear;
    }
    for (const note of this.notes) {
      const to = this.isStrong(note) ? 1 : FAINT;
      const now = this.strength.get(note) ?? to;
      const next = Math.abs(to - now) < 0.02 ? to : now + (to - now) * 0.25;
      this.strength.set(note, next);
      isMoving ||= next !== to;
    }
    this.draw();
    if (isMoving) this.start();
  };

  /** Whether a note isn't faint: it is lit up, or near the one under the pointer. */
  private isStrong(note: GraphNote): boolean {
    const { hover, lit } = this;
    if (hover) return note === hover || hover.linked.has(note);
    return !lit || lit.has(note);
  }

  // --- Drawing --------------------------------------------------------------

  private measure(): void {
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = this.view.main.getBoundingClientRect();
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** On the screen, a dot gets bigger with its links, and a little with the zoom. */
  private radius(note: GraphNote): number {
    const { scale } = this.camera;
    const zoom = Math.min(1.7, Math.max(0.2, scale ** (scale < 1 ? 0.8 : 0.5)));
    return (4 + Math.min(9, Math.sqrt(note.linked.size) * 2.2 - (note.linked.size ? 1 : 0))) * zoom;
  }

  private at({ x, y }: { x: number; y: number }): [x: number, y: number] {
    const { scale, left, top } = this.camera;
    return [x * scale + left, y * scale + top];
  }

  private draw(): void {
    const { ctx, colors, width, height, hover, lit, open_: open } = this;
    const strength = (note: GraphNote) => this.strength.get(note) ?? 1;
    ctx.clearRect(0, 0, width, height);

    // Lines of the same strength together: thousands of single ones would be slow.
    const faint: Link[] = [];
    const strong: Link[] = [];
    const near: Link[] = [];
    for (const link of this.links) {
      const { source, target } = link;
      if (hover && (source === hover || target === hover)) near.push(link);
      else (Math.min(strength(source), strength(target)) < 0.6 ? faint : strong).push(link);
    }
    const isFocused = hover !== null || lit !== null;
    // Thousands of lines would cover everything else.
    const many = Math.min(1, Math.max(0.35, Math.sqrt(600 / this.links.length)));
    this.lines(faint, colors.dim, (isFocused ? 0.15 : 0.45) * many, 1);
    this.lines(strong, lit ? colors.accent : colors.dim, 0.45 * many, 1);
    this.lines(near, colors.accent, 0.9, 1.5);

    const seen: { note: GraphNote; x: number; y: number; r: number }[] = [];
    for (const note of this.notes) {
      const [x, y] = this.at(note);
      const r = this.radius(note);
      if (x < -r || y < -r || x > width + r || y > height + r) continue;
      seen.push({ note, x, y, r });
      // A ring in the colour of the page keeps the lines off the dot.
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.bg;
      this.dot(x, y, r + Math.min(2, r / 3));
      ctx.globalAlpha = strength(note);
      const isAccent = note === open || note === hover || (lit?.has(note) ?? false);
      ctx.fillStyle = isAccent ? colors.accent : colors.dim;
      this.dot(x, y, r);
      if (note === open) {
        ctx.strokeStyle = colors.accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Labels where there is room for them, first those of the notes that matter most.
    const places = new TakenPlaces();
    if (seen.length <= MANY_NOTES) {
      for (const { x, y, r } of seen) places.add({ left: x - r, top: y - r, right: x + r, bottom: y + r });
    }
    const rank = (note: GraphNote) =>
      (note === hover ? 4e6 : 0) + (note === open ? 2e6 : 0) + (this.isStrong(note) ? 1e6 : 0) + note.linked.size;
    seen.sort((a, b) => rank(b.note) - rank(a.note));
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const { note, x, y, r } of seen.slice(0, MAX_LABELS)) {
      const isMain = note === hover || note === open;
      if (seen.length > MANY_NOTES && !isMain && !this.isStrong(note)) continue;
      const text = note.name.length > 32 ? `${note.name.slice(0, 31)}…` : note.name;
      const font = `${isMain ? 600 : 400} 12.5px ${LABEL_FONT}`;
      const half = this.textWidth(text, font) / 2;
      const top = y + r + (note === open ? 8 : 5);
      const box = { left: x - half - 4, top, right: x + half + 4, bottom: top + 16 };
      if (note === hover) places.add(box);
      else if (!places.take(box)) continue;
      ctx.font = font;
      ctx.globalAlpha = strength(note);
      // Lines behind a label make it hard to read.
      ctx.strokeStyle = colors.bg;
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.strokeText(text, x, top);
      ctx.fillStyle = isMain || (isFocused && this.isStrong(note)) ? colors.text : colors.dim;
      ctx.fillText(text, x, top);
    }
    ctx.globalAlpha = 1;
  }

  private lines(links: Link[], color: string, alpha: number, thickness: number): void {
    const { ctx, width, height } = this;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.beginPath();
    let count = 0;
    for (const { source, target } of links) {
      const [x1, y1] = this.at(source);
      const [x2, y2] = this.at(target);
      if (Math.max(x1, x2) < 0 || Math.min(x1, x2) > width || Math.max(y1, y2) < 0 || Math.min(y1, y2) > height) continue;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      if (++count % LINE_BATCH === 0) {
        ctx.stroke();
        ctx.beginPath();
      }
    }
    ctx.stroke();
  }

  private dot(x: number, y: number, r: number): void {
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, 0, Math.PI * 2);
    this.ctx.fill();
  }

  private textWidth(text: string, font: string): number {
    const key = font + text;
    let width = this.widths.get(key);
    if (width === undefined) {
      this.ctx.font = font;
      width = this.ctx.measureText(text).width;
      this.widths.set(key, width);
    }
    return width;
  }

  // --- The pointer ----------------------------------------------------------

  /** The note there, or as near as `reach`. */
  private noteAt({ x, y }: Point, reach = 5): GraphNote | null {
    let nearest: GraphNote | null = null;
    let least = Infinity;
    for (const note of this.notes) {
      const [nx, ny] = this.at(note);
      const distance = Math.hypot(nx - x, ny - y) - this.radius(note);
      if (distance < Math.min(least, reach)) {
        least = distance;
        nearest = note;
      }
    }
    return nearest;
  }

  private zoomAt(x: number, y: number, factor: number): void {
    const { camera } = this;
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, camera.scale * factor));
    // What is under the pointer stays there.
    camera.left = x - ((x - camera.left) / camera.scale) * scale;
    camera.top = y - ((y - camera.top) / camera.scale) * scale;
    camera.scale = scale;
    this.isFitting = false;
    this.start();
  }

  private bindPointer(): void {
    const { canvas } = this;
    let held: (Point & { note: GraphNote | null; hasMoved: boolean }) | null = null;
    /** Where the buttons or fingers that are down are. */
    const down = new Map<number, Point>();
    const place = (e: MouseEvent): Point => {
      const { left, top } = canvas.getBoundingClientRect();
      return { x: e.clientX - left, y: e.clientY - top };
    };
    // A finger isn't as exact as a pointer.
    const noteUnder = (e: MouseEvent) => this.noteAt(place(e), isTouch(e) ? 16 : 5);
    const showCursor = () => {
      canvas.style.cursor = held?.hasMoved ? "grabbing" : this.hover ? "pointer" : "grab";
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || isMenuClick(e)) return;
      canvas.setPointerCapture(e.pointerId);
      down.set(e.pointerId, place(e));
      if (down.size === 1) {
        held = { note: noteUnder(e), ...place(e), hasMoved: false };
      } else if (held) {
        if (held.note) held.note.fixed = false;
        held = null; // from now on, two fingers move and zoom
      }
    });
    canvas.addEventListener("pointermove", (e) => {
      const { camera } = this;
      const { x, y } = place(e);
      if (down.size > 1) {
        if (!down.has(e.pointerId)) return;
        const before = spanOf(down);
        down.set(e.pointerId, { x, y });
        const now = spanOf(down);
        camera.left += now.x - before.x;
        camera.top += now.y - before.y;
        this.zoomAt(now.x, now.y, now.length / Math.max(before.length, 1));
        return;
      }
      if (!held) {
        this.point(noteUnder(e));
        showCursor();
        return;
      }
      if (!held.hasMoved && Math.hypot(x - held.x, y - held.y) < (isTouch(e) ? 10 : 4)) return; // still a click
      this.isFitting = false;
      if (held.note) {
        this.move = null; // the layout takes over from where they are
        held.note.fixed = true;
        held.note.x = (x - camera.left) / camera.scale;
        held.note.y = (y - camera.top) / camera.scale;
        this.heat = Math.max(this.heat, 0.3);
      } else {
        camera.left += x - held.x;
        camera.top += y - held.y;
      }
      held = { note: held.note, x, y, hasMoved: true };
      showCursor();
      this.start();
    });
    const release = (e: PointerEvent, isClick: boolean) => {
      down.delete(e.pointerId);
      const [left] = down.values();
      if (left) {
        if (down.size === 1) held = { note: null, ...left, hasMoved: true }; // it goes on moving the graph
        return;
      }
      const { note, hasMoved } = held ?? {};
      if (note) note.fixed = false;
      held = null;
      showCursor();
      if (isClick && note && !hasMoved) this.openNote(note);
    };
    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.openMenu(noteUnder(e), { x: e.clientX, y: e.clientY });
    });
    canvas.addEventListener("pointerup", (e) => release(e, true));
    canvas.addEventListener("pointercancel", (e) => release(e, false));
    canvas.addEventListener("pointerleave", () => {
      if (!held) this.point(null);
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const { x, y } = place(e);
        // A wheel gives a few big steps, a trackpad many small ones; pinching gives
        // even smaller ones, with ctrlKey.
        const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
        const delta = Math.max(-60, Math.min(60, e.deltaY * lines));
        this.zoomAt(x, y, Math.exp(-delta * (e.ctrlKey ? 0.012 : 0.003)));
      },
      { passive: false },
    );
  }
}

/** The middle between the first two of these, and how far apart they are. */
function spanOf(points: Map<number, Point>): Point & { length: number } {
  const [a, b] = points.values();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, length: Math.hypot(a.x - b.x, a.y - b.y) };
}

/** The tags of the notes, the most used first. */
function tagCounts(notes: GraphNote[]): [tag: string, count: number][] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const { tags } of notes) {
    for (const tag of tags) {
      const known = counts.get(tag.toLowerCase());
      if (known) known.count++;
      else counts.set(tag.toLowerCase(), { tag, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).map(({ tag, count }) => [tag, count]);
}
