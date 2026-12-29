// The page on which a diagram is put together: shapes on the left, the drawing in the
// middle, its code on the right. The code is what counts, and it is what the undo history
// is of. What is done on the drawing changes the code, and Mermaid draws that anew.
//
// Flowcharts can be changed on the drawing (`flowchart.ts`), the other kinds in the code.

import { entityAtOffset, entitySpans } from "@visimer/core";
import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";

import { type Control, list, make, segments } from "./controls.ts";
import { CLICK, DesignerCanvas, type Spot } from "./designerCanvas.ts";
import { diagramError, drawDiagram, isLightTheme, readDiagram } from "./diagram.ts";
import { KINDS } from "./diagramKinds.ts";
import { openDoc, replaceDoc } from "./docSwap.ts";
import {
  change,
  colorOf,
  type Edit,
  edgeOf,
  type EdgeArrow,
  type EdgeLine,
  type Entity,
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
import { iconSvg, type IconName } from "./icons.ts";
import { type MenuItem, openMenu, openPanel } from "./menu.ts";
import { markCode, mermaidCode } from "./mermaidCode.ts";
import { copyMermaid } from "./mermaidImage.ts";
import { View } from "./view.ts";

/** Where a diagram comes from and goes to. */
export interface Design {
  source: string;
  /** It isn't in the note yet. */
  isNew: boolean;
  /** Put it in the note as it is now. False if there is no place for it any more. */
  write: (source: string) => boolean;
  /** Nothing more is to come. */
  done: () => void;
}

interface Shape {
  id: ShapeId;
  name: string;
  /** On 44 × 28. */
  drawing: string;
}

const SHAPES: Shape[] = [
  { id: "rect", name: "Step", drawing: '<path d="M5 5h34v18H5z"/>' },
  { id: "diamond", name: "Decision", drawing: '<path d="M22 2l18 12-18 12L4 14z"/>' },
  { id: "round", name: "Rounded", drawing: '<rect x="5" y="5" width="34" height="18" rx="5"/>' },
  { id: "stadium", name: "Start or end", drawing: '<rect x="4" y="5" width="36" height="18" rx="9"/>' },
  { id: "cylinder", name: "Data", drawing: '<path d="M9 7c0-5 26-5 26 0v14c0 5-26 5-26 0zM9 7c0 5 26 5 26 0"/>' },
  { id: "circle", name: "Circle", drawing: '<circle cx="22" cy="14" r="11"/>' },
  { id: "lean_r", name: "Input", drawing: '<path d="M12 5h28l-8 18H4z"/>' },
  { id: "hexagon", name: "Preparation", drawing: '<path d="M11 4h22l7 10-7 10H11L4 14z"/>' },
];
const MORE_SHAPES: Shape[] = [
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
/** How long to wait before the note gets what was changed (ms). */
const WRITE_PAUSE = 400;
/** How long to wait for more typing in the code before it is drawn (ms). */
const TYPING_PAUSE = 200;
/** How long a message stays (ms). */
const MESSAGE_TIME = 6000;

const drawingOf = (shape: string) => `<svg viewBox="0 0 44 28" aria-hidden="true">${shape}</svg>`;

export class Designer {
  private view = new View("Diagram", "designer", () => this.finish());
  private bar = make("div", "designer-bar");
  /** Those "by-hand" are for what the drawing also takes directly. */
  private tools = make("div", "designer-tools");
  private canvas: DesignerCanvas;
  private codePane = make("aside", "designer-code");
  private message = make("div", "designer-message");
  private code: EditorView;
  private kinds: HTMLElement;
  private kind: Control<string>;
  private palette = make("div", "designer-palette");
  private direction: Control<string>;
  private about = make("p", "designer-about");
  private undoButton: HTMLButtonElement;
  private redoButton: HTMLButtonElement;
  private codeButton: HTMLButtonElement;

  private design: Design | null = null;
  /** The last code that the note has. */
  private written = "";
  private writeTimer = 0;
  private drawTimer = 0;
  private messageTimer = 0;
  /** What is drawn now, if it can be changed there. */
  private flow: Flowchart | null = null;
  private selection: Entity[] = [];
  /** Counts the drawings, so that a late one doesn't come over a newer. */
  private drawing = 0;
  /** Changes made on the drawing, one after the other. */
  private changes: Promise<void> = Promise.resolve();
  private isSelecting = false;
  /** A new one is to be in the note even if it's as it came. */
  private isWanted = false;
  /** The user was told that the note doesn't have the last changes. */
  private isLossKnown = false;
  /** The user has hidden the code. */
  private isCodeHidden = false;
  /** Nothing of this diagram was drawn yet. */
  private isFirst = false;

  constructor() {
    this.canvas = new DesignerCanvas({
      onSelect: (entity, more) => {
        if (!entity) this.select([]);
        else if (!more) this.select([entity]);
        else this.select(this.selection.includes(entity) ? this.selection.filter((other) => other !== entity) : [...this.selection, entity]);
      },
      onConnect: (from, to) => this.apply({ type: "connect", from, to }),
      onAdd: (from, group) => this.add("rect", from, group),
      onRename: (of, text) => this.apply({ type: "text", of, text }),
    });

    const button = (icon: IconName, title: string, run: () => void) => {
      const el = make("button", "icon-btn");
      el.innerHTML = iconSvg(icon);
      el.title = title;
      el.addEventListener("click", run);
      return el;
    };
    this.undoButton = button("undo", "Undo (⌘Z)", () => this.travel(false));
    this.redoButton = button("redo", "Redo (⇧⌘Z)", () => this.travel(true));
    this.codeButton = button("code", "Show or hide the code", () => {
      this.isCodeHidden = !this.codePane.hidden;
      this.showCode(!this.isCodeHidden);
    });
    const done = make("button", "modal-btn primary", "Done");
    done.addEventListener("click", () => {
      this.isWanted = true;
      this.view.close();
    });
    // The keys go on being for the drawing.
    this.tools.addEventListener("mousedown", (e) => e.preventDefault());
    this.bar.append(this.tools, make("span", "designer-bar-end", this.undoButton, this.redoButton, this.codeButton, done));

    const controls = make(
      "div",
      "graph-controls",
      button("minus", "Zoom out", () => this.canvas.zoom(1 / 1.25)),
      button("fit", "Show everything", () => this.canvas.fit()),
      button("plus", "Zoom in", () => this.canvas.zoom(1.25)),
    );
    const board = make("div", "designer-board", this.canvas.el, controls, this.message);

    const mount = make("div", "designer-code-text");
    this.code = new EditorView({
      parent: mount,
      extensions: [
        mermaidCode,
        EditorView.updateListener.of(({ docChanged, selectionSet, view }) => {
          if (docChanged) this.onCode();
          else if (selectionSet && view.hasFocus) this.selectAtCursor();
        }),
      ],
    });
    const copy = make("button", "modal-btn", "Copy");
    copy.title = "Copy the code";
    copy.addEventListener("click", () => void this.copy(copy, () => navigator.clipboard.writeText(this.source.trimEnd())));
    const copyPicture = make("button", "modal-btn", "Copy picture");
    copyPicture.title = "Copy the drawing, to paste it into other programs";
    copyPicture.addEventListener("click", () => void this.copy(copyPicture, () => copyMermaid(this.source)));
    this.codePane.append(
      make("header", "", make("span", "", "Mermaid code"), copy),
      mount,
      make("footer", "", copyPicture),
    );
    this.view.main.append(this.bar, board, this.codePane);

    this.kind = list(KINDS.map(({ name, source }) => [source, name]), (source) => {
      this.isFirst = true;
      replaceDoc(this.code, source);
      this.select([]);
      this.canvas.fit();
    });
    this.kind.el.querySelector("select")!.setAttribute("aria-label", "Kind of diagram");
    this.kinds = make("div", "", make("div", "side-heading", "Kind"), this.kind.el);
    this.kinds.className = "designer-kinds";
    this.direction = segments<string>([["TD", "↓"], ["LR", "→"], ["BT", "↑"], ["RL", "←"]], (direction) => {
      this.apply({ type: "direction", direction });
    });
    this.direction.el.setAttribute("aria-label", "Direction");
    const shapes = SHAPES.map(({ id, name, drawing }) => this.paletteButton(name, drawing, (from, group) => this.add(id, from, group)));
    const group = this.paletteButton("Group", GROUP, (from) => this.addGroup(from));
    this.palette.append(
      make("div", "side-heading", "Add"),
      make("div", "designer-shapes", ...shapes, group),
      make("div", "side-heading", "Direction"),
      this.direction.el,
    );
    this.view.side.append(this.kinds, this.palette, this.about);

    // The page itself closes with Escape, if nothing here has a use for it.
    this.view.main.addEventListener("keydown", (e) => this.onKey(e));
    this.view.side.addEventListener("keydown", (e) => this.onUndoKey(e));
  }

  get isOpen(): boolean {
    return this.view.isOpen;
  }

  private get source(): string {
    return this.code.state.doc.toString();
  }

  open(design: Design): void {
    if (this.design) return; // the last one may still be on its way into its note
    this.design = design;
    this.isWanted = this.isLossKnown = false;
    this.written = design.isNew ? "" : design.source;
    this.flow = null;
    this.selection = [];
    this.canvas.clear();
    this.tell(null);
    this.kinds.hidden = !design.isNew;
    this.kind.set(design.source);
    this.view.open();
    this.showCode(!this.isCodeHidden && this.view.main.clientWidth >= 720);
    this.isFirst = true;
    openDoc(this.code, design.source); // draws it
    this.canvas.el.focus({ preventScroll: true });
  }

  /** Have the note as the diagram is now. */
  write(): void {
    clearTimeout(this.writeTimer);
    const { design, source } = this;
    if (!design || this.isKept) return;
    if (design.write(source)) this.written = source;
    else this.tell("The note was changed meanwhile, and this diagram isn't in it any more. Copy its code to keep it.", true);
  }

  /** Whether the note has all there is to keep. */
  private get isKept(): boolean {
    const { source } = this;
    // One of the kinds as it comes is nothing yet.
    const isNothing = this.written === "" && !this.isWanted && KINDS.some((kind) => kind.source === source);
    return isNothing || source === this.written;
  }

  /** The same, with what is still being written and done. */
  async flush(): Promise<void> {
    this.canvas.endRename(true);
    await this.changes;
    this.write();
  }

  /** The page was closed. */
  private finish(): void {
    const { design } = this;
    void this.flush().then(() => {
      if (this.design !== design || !design) return;
      if (!this.isKept && !this.isLossKnown) {
        this.isLossKnown = true; // the next time it closes
        this.view.open();
        return;
      }
      this.design = null;
      this.drawing++;
      clearTimeout(this.drawTimer);
      this.canvas.clear();
      design.done();
    });
  }

  // --- The code and its drawing ---------------------------------------------

  private onCode(): void {
    clearTimeout(this.writeTimer);
    this.writeTimer = window.setTimeout(() => this.write(), WRITE_PAUSE);
    this.undoButton.disabled = undoDepth(this.code.state) === 0;
    this.redoButton.disabled = redoDepth(this.code.state) === 0;
    this.drawing++; // what is being drawn now is old
    clearTimeout(this.drawTimer);
    if (this.code.hasFocus) this.drawTimer = window.setTimeout(() => void this.draw(), TYPING_PAUSE);
    else void this.draw();
  }

  private async draw(): Promise<void> {
    const { source } = this;
    const drawing = ++this.drawing;
    const isCurrent = () => drawing === this.drawing;
    try {
      const [markup, { type, db }] = await Promise.all([drawDiagram(source, isLightTheme()), readDiagram(source)]);
      if (!isCurrent()) return;
      const flow = type.startsWith("flowchart") ? readFlowchart(source) : null;
      const model = flow && flowModel(db);
      const canChange = flow && model && isUnderstood(flow, model);
      this.show(markup, canChange ? flow : null, canChange ? model : null, type);
      this.isFirst = false;
    } catch (error) {
      if (!isCurrent()) return;
      this.canvas.el.classList.add("broken"); // the last one that could be drawn
      this.flow = null;
      if (this.isFirst) this.showCode(true);
      this.renderTools();
      this.tell(source.trim() ? diagramError(error).textContent! : "Write the code on the right, or undo.", true);
    }
  }

  private show(markup: string, flow: Flowchart | null, model: FlowModel | null, type: string): void {
    this.flow = flow;
    if (this.isFirst && !flow) this.showCode(true); // there is no other way to change it
    this.canvas.el.classList.remove("broken");
    this.canvas.show(markup, flow, model);
    if (this.message.classList.contains("lasting")) this.tell(null);
    this.palette.hidden = !flow;
    this.about.hidden = flow !== null;
    this.about.textContent = type.startsWith("flowchart")
      ? "There is something in this flowchart that can only be changed in the code. The drawing follows it."
      : "Change this kind of diagram in the code on the right. The drawing follows it.";
    if (flow) this.direction.set((flow.graph.direction ?? "TD").replace("TB", "TD"));
    this.kinds.hidden = !this.design?.isNew || !KINDS.some(({ source }) => source === this.source);
    this.select(this.selection.filter((entity) => this.canvas.has(entity)));
  }

  /** Change the diagram by something done on the drawing. */
  private apply(edit: Edit, next?: (created: Entity[]) => void): void {
    this.changes = this.changes.then(async () => {
      try {
        await this.carryOut(edit, next);
      } catch (error) {
        console.error("[designer]", error);
        this.tell("This can only be changed in the code.");
      }
    });
  }

  private async carryOut(edit: Edit, next?: (created: Entity[]) => void): Promise<void> {
    const { source } = this;
    const flow = readFlowchart(source);
    const changed = change(source, edit);
    if ("problem" in changed || !flow) {
      this.tell("problem" in changed ? changed.problem : null);
      return;
    }
    if (changed.code === source) return;
    // Mermaid has the last word: whether it can read it, and whether nothing else changed.
    const before = flowModel((await readDiagram(source)).db);
    const after = flowModel((await readDiagram(changed.code)).db);
    if (!isAsMeant(edit, flow, before, after, changed.created)) throw new Error(`more would change: ${JSON.stringify(edit)}`);
    if (this.source !== source) return; // the code was changed meanwhile
    this.tell(null);
    const [created] = changed.created;
    if (created) this.selection = [created];
    replaceDoc(this.code, changed.code);
    clearTimeout(this.drawTimer);
    await this.draw();
    next?.(changed.created);
  }

  /** Add a shape, and have it named. */
  private add(shape: ShapeId, from: string | null, group: string | null): void {
    const text = shape === "diamond" ? "Yes or no?" : NEW_TEXT;
    const edit: Edit = { type: "add", shape, text, ...(from !== null && { from }), ...(group !== null && { group }) };
    this.apply(edit, ([created]) => this.canvas.rename(created));
  }

  /** Make a group of what is chosen, or of a new step. */
  private addGroup(from: string | null = null): void {
    const chosen = this.selection.map(nodeId).filter((id) => id !== null);
    const nodes = from !== null && !chosen.includes(from) ? [from] : chosen;
    const make = (nodes: string[]) =>
      this.apply({ type: "group", nodes, title: "New group" }, ([created]) => this.canvas.rename(created));
    if (nodes.length > 0) make(nodes);
    else this.apply({ type: "add", shape: "rect", text: NEW_TEXT }, ([created]) => make([nodeId(created)!]));
  }

  private travel(isForward: boolean): void {
    this.canvas.endRename(false);
    (isForward ? redo : undo)(this.code);
  }

  // --- What is chosen -------------------------------------------------------

  private select(entities: Entity[]): void {
    this.selection = entities;
    this.canvas.select(entities);
    this.renderTools();
    const { flow } = this;
    // The same places, unless its statements had to be put apart.
    const isSame = flow !== null && flow.code === this.source;
    const spans = isSame ? entities.flatMap((entity) => entitySpans(flow.graph, flow.lines, entity)) : [];
    this.isSelecting = true;
    this.code.dispatch({ effects: markCode.of(spans) });
    if (spans.length > 0 && !this.code.hasFocus) {
      this.code.dispatch({ effects: EditorView.scrollIntoView(spans[0].start, { y: "nearest", yMargin: 40 }) });
    }
    this.isSelecting = false;
  }

  /** Choose what the cursor in the code is at. */
  private selectAtCursor(): void {
    const { flow, code } = this;
    if (this.isSelecting || !flow || flow.code !== this.source) return;
    const { head } = code.state.selection.main;
    const line = code.state.doc.lineAt(head).number - 1;
    const group = flow.graph.subgraphs.find(({ openLine }) => openLine === line);
    const entity = group ? groupEntity(group.id) : entityAtOffset(flow.graph, head);
    this.select(entity && this.canvas.has(entity) ? [entity] : []);
  }

  /** The bar over the drawing: what can be done with what is chosen. */
  private renderTools(): void {
    const { flow, selection } = this;
    const hadFocus = this.tools.contains(document.activeElement);
    this.tools.replaceChildren();
    if (hadFocus) this.canvas.el.focus({ preventScroll: true });
    if (!flow || selection.length === 0) {
      const hint = "Click a shape to change it, double-click to write in it, drag from one to another to connect them.";
      if (flow) this.tools.append(make("span", "designer-hint", hint));
      return;
    }
    const nodes = selection.map(nodeId).filter((id) => id !== null);
    const [entity] = selection;
    const isOne = selection.length === 1;
    const tool = (label: string, title: string, run: (el: HTMLButtonElement) => void, className = "") => {
      const el = make("button", className, label);
      el.title = title;
      el.addEventListener("click", () => {
        this.canvas.endRename(true);
        run(el);
      });
      this.tools.append(el);
      return el;
    };
    const down = (el: HTMLElement) => {
      el.insertAdjacentHTML("beforeend", iconSvg("down"));
      el.setAttribute("aria-haspopup", "true");
    };

    const isArrow = isOne && nodes.length === 0 && groupId(entity) === null;
    if (isOne) tool(isArrow ? "Text" : "Rename", "Change the text (Enter)", () => this.canvas.rename(entity), "by-hand");
    if (nodes.length === selection.length) {
      down(tool("Shape", "Change the shape", (el) => this.openShapes(el, nodes)));
      const color = tool("Color", "Change the color", (el) => this.openColors(el, nodes));
      const dot = make("span", "designer-dot");
      dot.style.background = colorOf(flow, nodes[0]) ?? "transparent";
      color.prepend(dot);
      if (isOne) {
        const connect = tool("Connect", "Then click what it leads to", () => {
          this.canvas.link(nodes[0]);
          this.tell("Click what the arrow leads to. Esc cancels.");
        }, "by-hand");
        connect.insertAdjacentHTML("beforeend", iconSvg("arrow"));
      }
      down(tool("Group", "Put in a group, or take out of one", (el) => this.openGroups(el, nodes)));
    } else if (isOne && groupId(entity) !== null) {
      tool("Ungroup", "Take the group away, but not what is in it", () => this.apply({ type: "ungroup", group: groupId(entity)! }));
    } else if (isOne) {
      down(tool("Line", "Change the line", (el) => this.openLines(el, entity)));
      tool("Turn around", "Have it lead the other way", () => this.apply({ type: "reverse", edge: entity }));
    }
    tool("Delete", "Delete (⌫)", () => this.apply({ type: "delete", entities: selection }), "danger");
  }

  private openShapes(anchor: HTMLElement, nodes: string[]): void {
    const { flow } = this;
    openPanel(anchor, "designer-shapes designer-shape-panel", (close) =>
      [...SHAPES, ...MORE_SHAPES].map(({ id, name, drawing }) => {
        const el = make("button", "designer-shape");
        el.innerHTML = drawingOf(drawing);
        el.append(make("span", "", name));
        el.setAttribute("aria-pressed", String(nodes.every((node) => flow?.graph.nodeById.get(node)?.shape === id)));
        el.addEventListener("click", () => {
          close();
          this.canvas.el.focus({ preventScroll: true });
          this.apply({ type: "shape", nodes, shape: id });
        });
        return el;
      }),
    );
  }

  private openColors(anchor: HTMLElement, nodes: string[]): void {
    const current = this.flow && colorOf(this.flow, nodes[0]);
    const choices: [string | null, string][] = [[null, "No color"], ...COLORS];
    openPanel(anchor, "designer-colors", (close) =>
      choices.map(([color, name]) => {
        const el = make("button", color ? "designer-color" : "designer-color none");
        if (color) el.style.background = color;
        el.title = name;
        el.setAttribute("aria-label", name);
        el.setAttribute("aria-pressed", String(current === color));
        el.addEventListener("click", () => {
          close();
          this.canvas.el.focus({ preventScroll: true });
          this.apply({ type: "color", nodes, color });
        });
        return el;
      }),
    );
  }

  private openGroups(anchor: HTMLElement, nodes: string[]): void {
    const { flow } = this;
    if (!flow) return;
    const homes = new Set(nodes.map((id) => flow.groupOf.get(id) ?? null));
    const others = flow.graph.subgraphs.filter(({ id }) => homes.size > 1 || !homes.has(id));
    const items: MenuItem[] = [{ label: "New group", run: () => this.addGroup() }];
    if (others.length > 0) items.push("line");
    for (const { id } of others) {
      items.push({ label: `Move to “${textOf(flow, groupEntity(id))}”`, run: () => this.apply({ type: "move", nodes, group: id }) });
    }
    if ([...homes].some((home) => home !== null)) {
      items.push("line", { label: "Take out of the group", run: () => this.apply({ type: "move", nodes, group: null }) });
    }
    openMenu(anchor, items);
  }

  private openLines(anchor: HTMLElement, edge: Entity): void {
    const seg = this.flow && edgeOf(this.flow.graph, edge)?.seg;
    if (!seg) return;
    const mark = (isChosen: boolean) => (isChosen ? { hint: "✓" } : {});
    openMenu(anchor, [
      ...LINES.map(([line, label]) => ({ label, ...mark(seg.line === line), run: () => this.apply({ type: "arrow", edge, line }) })),
      "line",
      ...HEADS.map(([start, end, label]) => ({
        label,
        ...mark(seg.arrowStart === start && seg.arrowEnd === end),
        run: () => this.apply({ type: "arrow", edge, start, end }),
      })),
    ]);
  }

  // --- The shapes on the left -----------------------------------------------

  /** A shape to click or to drag to its place. */
  private paletteButton(name: string, drawing: string, put: (from: string | null, group: string | null) => void): HTMLElement {
    const el = make("button", "designer-shape");
    el.innerHTML = drawingOf(drawing);
    el.append(make("span", "", name));
    el.title = "Click, or drag to where it goes";
    let held: { x: number; y: number; ghost: HTMLElement | null } | null = null;
    let wasDragged = false;
    const drop = () => {
      held?.ghost?.remove();
      held = null;
      this.canvas.light(null);
    };
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      wasDragged = false;
      held = { x: e.clientX, y: e.clientY, ghost: null };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      if (!held || (!held.ghost && Math.hypot(e.clientX - held.x, e.clientY - held.y) < CLICK)) return;
      if (!held.ghost) {
        held.ghost = make("div", "designer-ghost");
        held.ghost.innerHTML = drawingOf(drawing);
        this.view.main.append(held.ghost);
        wasDragged = true;
      }
      Object.assign(held.ghost.style, { left: `${e.clientX}px`, top: `${e.clientY}px` });
      this.canvas.light(this.canvas.spotAt(e.clientX, e.clientY));
    });
    el.addEventListener("pointerup", (e) => {
      const spot: Spot | null = held?.ghost ? this.canvas.spotAt(e.clientX, e.clientY) : null;
      drop();
      if (spot) put(spot.node, spot.group);
    });
    el.addEventListener("pointercancel", drop);
    el.addEventListener("click", () => {
      if (wasDragged) return;
      const [entity] = this.selection.length === 1 ? this.selection : [];
      this.canvas.endRename(true);
      put(entity ? nodeId(entity) : null, entity ? groupId(entity) : null);
    });
    return el;
  }

  // --- Keys -----------------------------------------------------------------

  private onUndoKey(e: KeyboardEvent): boolean {
    const isMod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (!isMod || e.altKey || (key !== "z" && !(key === "y" && e.ctrlKey))) return false;
    e.preventDefault();
    this.travel(e.shiftKey || key === "y");
    return true;
  }

  private onKey(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing) return;
    const isInCode = this.code.dom.contains(e.target as Node);
    if (e.key === "Escape") {
      const isUsed = this.canvas.isLinking || isInCode || this.selection.length > 0;
      if (!isUsed) return; // the page closes
      e.preventDefault();
      if (this.canvas.isLinking) {
        this.canvas.stopLinking();
        this.tell(null);
      } else {
        if (!isInCode) this.select([]);
        this.canvas.el.focus({ preventScroll: true });
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      this.write();
      return;
    }
    if (isInCode || this.onUndoKey(e)) return;
    if (e.target !== this.canvas.el || !this.flow) return;

    const { selection } = this;
    const [entity] = selection;
    const id = selection.length === 1 ? nodeId(entity) : null;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      this.select(this.flow.graph.nodes.map(({ id }) => nodeEntity(id)).filter((entity) => this.canvas.has(entity)));
    } else if (e.metaKey || e.ctrlKey || e.altKey) return;
    else if (e.key.startsWith("Arrow")) {
      const next = this.canvas.neighbour(entity, e.key);
      if (next) this.select([next]);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (selection.length > 0) this.apply({ type: "delete", entities: selection });
    } else if ((e.key === "Enter" || e.key === "F2") && selection.length === 1) this.canvas.rename(entity);
    else if (e.key === "Tab" && !e.shiftKey && id !== null) this.add("rect", id, null);
    else if (e.key.length === 1 && e.key !== " " && id !== null) this.canvas.rename(entity, e.key); // write over it
    else return;
    e.preventDefault();
  }

  // --- The rest of the page -------------------------------------------------

  private showCode(isShown: boolean): void {
    this.codePane.hidden = !isShown;
    this.codeButton.classList.toggle("accent", isShown);
    if (isShown) this.code.requestMeasure();
  }

  /** Say something under the drawing: for a while, or as long as it is so. */
  private tell(text: string | null, isLasting = false): void {
    clearTimeout(this.messageTimer);
    this.message.textContent = text ?? "";
    this.message.hidden = !text;
    this.message.classList.toggle("lasting", isLasting);
    if (text && !isLasting) this.messageTimer = window.setTimeout(() => this.tell(null), MESSAGE_TIME);
  }

  private async copy(button: HTMLButtonElement, run: () => Promise<void>): Promise<void> {
    const label = button.dataset.label ?? (button.dataset.label = button.textContent!);
    try {
      await run();
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = label), 1500);
    } catch (error) {
      console.error("[designer] copy", error);
      this.tell("This couldn't be copied.");
    }
  }
}
