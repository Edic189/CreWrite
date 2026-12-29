// The page on which a diagram is put together: shapes on the left, the drawing in the
// middle, its code on the right. The code is what counts, and it is what the undo history
// is of. What is done on the drawing changes the code, and Mermaid draws that anew.
//
// What can be done on the drawing depends on the kind of diagram, and is in the craft of
// each (`craft.ts`). Some have a table under it to write in. A kind without a craft is
// changed in the code.

import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";

import { type Control, list, make } from "./controls.ts";
import type { Craft, Desk, Entity, Spot, Supply, Table, Tool } from "./craft.ts";
import { CLICK, DesignerCanvas } from "./designerCanvas.ts";
import { diagramError, drawDiagram, isLightTheme, readDiagram } from "./diagram.ts";
import { KINDS } from "./diagramKinds.ts";
import { openDoc, replaceDoc } from "./docSwap.ts";
import { FlowCraft } from "./flowCraft.ts";
import { iconSvg, type IconName } from "./icons.ts";
import { inGroups, type MenuItem, openMenu } from "./menu.ts";
import { MindCraft } from "./mindCraft.ts";
import { markCode, mermaidCode } from "./mermaidCode.ts";
import { copyMermaid } from "./mermaidImage.ts";
import { SequenceCraft } from "./sequenceCraft.ts";
import { drawingOf, shapeButton } from "./shapes.ts";
import { SheetCraft, SHEETS } from "./sheetCraft.ts";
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

/** How long to wait before the note gets what was changed (ms). */
const WRITE_PAUSE = 400;
/** How long to wait for more typing in the code before it is drawn (ms). */
const TYPING_PAUSE = 200;
/** How long a message stays (ms). */
const MESSAGE_TIME = 6000;

export class Designer {
  private view = new View("Diagram", "designer", () => this.finish());
  private bar = make("div", "designer-bar");
  /** Those "by-hand" are for what the drawing also takes directly. */
  private tools = make("div", "designer-tools");
  private canvas: DesignerCanvas;
  /** Where the table is, for those that have one. */
  private tableSpot = make("div", "designer-table");
  private codePane = make("aside", "designer-code");
  private message = make("div", "designer-message");
  /** Has no size. Lists that a menu leads to open here, where the menu was. */
  private menuSpot = make("button", "designer-menu-spot");
  private code: EditorView;
  private kinds: HTMLElement;
  private kind: Control<string>;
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
  /** What each button on the left adds. */
  private supplies = new Map<Element, Supply>();
  private crafts: Craft<unknown>[];
  /** What can be done with what is drawn now, if it can be changed there. */
  private craft: Craft<unknown> | null = null;
  private selection: Entity[] = [];
  /** The code that is drawn now. */
  private drawn = "";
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
    this.canvas = new DesignerCanvas((entity, more) => {
      if (!entity) this.select([]);
      else if (!more) this.select([entity]);
      else this.select(this.selection.includes(entity) ? this.selection.filter((other) => other !== entity) : [...this.selection, entity]);
    }, (entity, at) => this.openMenu(entity, at));
    this.crafts = [new FlowCraft(this.deskFor()), new MindCraft(this.deskFor()), new SequenceCraft(this.deskFor()), ...SHEETS.map((look) => new SheetCraft(this.deskFor(), look))];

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
    copy.addEventListener("click", () => void this.copy(copy, () => this.copyCode()));
    const copyPicture = make("button", "modal-btn", "Copy picture");
    copyPicture.title = "Copy the drawing, to paste it into other programs";
    copyPicture.addEventListener("click", () => void this.copy(copyPicture, () => copyMermaid(this.source)));
    this.codePane.append(
      make("header", "", make("span", "", "Mermaid code"), copy),
      mount,
      make("footer", "", copyPicture),
    );
    this.menuSpot.tabIndex = -1;
    this.menuSpot.addEventListener("focus", () => this.canvas.el.focus({ preventScroll: true }));
    this.view.main.append(this.bar, make("div", "designer-middle", board, this.tableSpot), this.codePane, this.menuSpot);

    this.kind = list(KINDS.map(({ name, source }) => [source, name]), (source) => {
      this.isFirst = true;
      replaceDoc(this.code, source);
      this.select([]);
      this.canvas.fit();
    });
    this.kind.el.querySelector("select")!.setAttribute("aria-label", "Kind of diagram");
    this.kinds = make("div", "", make("div", "side-heading", "Kind"), this.kind.el);
    this.kinds.className = "designer-kinds";
    for (const { palette } of this.crafts) palette.hidden = true;
    this.view.side.append(this.kinds, ...this.crafts.map(({ palette }) => palette), this.about);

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

  /** What a craft can use of this page. */
  private deskFor<Edit>(): Desk<Edit> {
    const page = this;
    return {
      get selection() {
        return page.selection;
      },
      apply: (edit, next, left) => this.apply(edit, next, left),
      select: (entities) => this.select(entities),
      rename: (entity) => this.canvas.rename(entity),
      link: (from) => {
        this.canvas.link(from);
        this.tell("Click what it leads to. Esc cancels.");
      },
      placeOf: (entity) => this.canvas.placeOf(entity),
      supply: (supply) => this.supplyButton(supply),
      focus: () => this.canvas.el.focus({ preventScroll: true }),
    };
  }

  open(design: Design): void {
    if (this.design) return; // the last one may still be on its way into its note
    this.design = design;
    this.isWanted = this.isLossKnown = false;
    this.written = design.isNew ? "" : design.source;
    this.craft = null;
    this.selection = [];
    this.canvas.clear();
    this.tableSpot.hidden = true;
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
    this.settle();
    await this.changes;
    this.write();
  }

  /** Take what is being written on the drawing or in the table. */
  private settle(): void {
    this.canvas.endRename(true);
    this.craft?.flush?.();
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
      this.drawn = source;
      const craft = this.crafts.find((craft) => craft.fits(type));
      this.show(markup, craft?.read(source, db) ? craft : null, craft !== undefined);
      this.isFirst = false;
    } catch (error) {
      if (!isCurrent()) return;
      this.canvas.el.classList.add("broken"); // the last one that could be drawn
      this.tableSpot.inert = true;
      this.craft = null;
      if (this.isFirst) this.showCode(true);
      this.renderTools();
      this.tell(source.trim() ? diagramError(error).textContent! : "Write the code on the right, or undo.", true);
    }
  }

  private show(markup: string, craft: Craft<unknown> | null, isKnown: boolean): void {
    this.craft = craft;
    if (this.isFirst && !craft) this.showCode(true); // there is no other way to change it
    this.canvas.el.classList.remove("broken");
    this.showTable(craft?.table);
    this.canvas.show(markup, craft);
    if (this.message.classList.contains("lasting")) this.tell(null);
    for (const other of this.crafts) other.palette.hidden = other !== craft;
    this.about.hidden = craft !== null;
    this.about.textContent = isKnown
      ? "There is something in this diagram that can only be changed in the code. The drawing follows it."
      : "Change this kind of diagram in the code on the right. The drawing follows it.";
    this.kinds.hidden = !this.design?.isNew || !KINDS.some(({ source }) => source === this.source);
    const { current } = craft?.table ?? {};
    const chosen = this.selection.filter((entity) => this.isThere(entity));
    this.select(chosen.length === 0 && current ? [current] : chosen);
    if (craft?.isNumbered && this.code.hasFocus) this.selectAtCursor(); // the numbers may be others now
  }

  private showTable(table: Table | undefined): void {
    this.tableSpot.hidden = !table;
    this.tableSpot.inert = false;
    if (table && this.tableSpot.firstChild !== table.el) this.tableSpot.replaceChildren(table.el);
  }

  /** Whether a part is on the drawing or in the table. */
  private isThere(entity: Entity): boolean {
    return this.canvas.has(entity) || this.craft?.table?.has(entity) === true;
  }

  /** Change the diagram by something done on the drawing or in the table. */
  private apply(edit: unknown, next?: (created: Entity[]) => void, left?: (isRefused: boolean) => void): void {
    this.changes = this.changes.then(async () => {
      try {
        await this.carryOut(edit, next, left);
      } catch (error) {
        console.error("[designer]", error);
        this.tell("This can only be changed in the code.");
        left?.(true);
      }
    });
  }

  private async carryOut(edit: unknown, next?: (created: Entity[]) => void, left?: (isRefused: boolean) => void): Promise<void> {
    const { source, craft } = this;
    if (!craft) return;
    const changed = craft.change(source, edit);
    if ("problem" in changed) {
      this.tell(changed.problem);
      left?.(true);
      return;
    }
    if (changed.code === source) {
      left?.(false);
      return;
    }
    // Mermaid has the last word: whether it can read it, and whether nothing else changed.
    const [before, after] = [(await readDiagram(source)).db, (await readDiagram(changed.code)).db];
    if (!craft.isAsMeant(source, edit, before, after, changed.created)) throw new Error(`more would change: ${JSON.stringify(edit)}`);
    if (this.source !== source) return; // the code was changed meanwhile
    this.tell(null);
    const [created] = changed.created;
    if (changed.chosen) this.selection = changed.chosen;
    else if (created) this.selection = [created];
    replaceDoc(this.code, changed.code);
    clearTimeout(this.drawTimer);
    await this.draw();
    next?.(changed.created);
  }

  private travel(isForward: boolean): void {
    this.canvas.endRename(false);
    // What was written last may still be on its way into the code.
    void this.changes.then(() => {
      if (this.craft?.isNumbered) this.selection = [];
      (isForward ? redo : undo)(this.code);
    });
  }

  // --- What is chosen -------------------------------------------------------

  private select(entities: Entity[]): void {
    this.selection = entities;
    this.canvas.select(entities);
    this.craft?.table?.select(entities);
    this.renderTools();
    const spans = entities.flatMap((entity) => this.craft?.spansOf(entity) ?? []);
    this.isSelecting = true;
    this.code.dispatch({ effects: markCode.of(spans) });
    if (spans.length > 0 && !this.code.hasFocus) {
      this.code.dispatch({ effects: EditorView.scrollIntoView(spans[0].start, { y: "nearest", yMargin: 40 }) });
    }
    this.isSelecting = false;
  }

  /** Choose what the cursor in the code is at. */
  private selectAtCursor(): void {
    const { craft, code } = this;
    if (this.isSelecting || !craft || code.state.doc.toString() !== this.drawn) return;
    const entity = craft.entityAt(code.state.selection.main.head);
    this.select(entity && this.isThere(entity) ? [entity] : []);
  }

  /** The bar over the drawing: what can be done with what is chosen. */
  private renderTools(): void {
    const { craft, selection } = this;
    const hadFocus = this.tools.contains(document.activeElement);
    this.tools.replaceChildren();
    if (hadFocus) this.canvas.el.focus({ preventScroll: true });
    if (!craft) return;
    if (selection.length === 0) {
      this.tools.append(make("span", "designer-hint", craft.hint));
      return;
    }
    for (const { label, title, run, opens, color, icon, isExtra, isDanger } of this.toolsFor(craft)) {
      const el = make("button", "", label);
      el.title = title;
      el.classList.toggle("by-hand", isExtra === true);
      el.classList.toggle("danger", isDanger === true);
      if (color !== undefined) {
        const dot = make("span", "designer-dot");
        dot.style.background = color ?? "transparent";
        el.prepend(dot);
      }
      if (opens || icon) el.insertAdjacentHTML("beforeend", iconSvg(icon ?? "down"));
      if (opens) el.setAttribute("aria-haspopup", "true");
      el.addEventListener("click", () => {
        this.settle();
        run(el);
      });
      this.tools.append(el);
    }
  }

  /** What can be done with what is chosen. */
  private toolsFor(craft: Craft<unknown>): Tool[] {
    const { selection } = this;
    const rename = () => this.canvas.rename(selection[0]);
    return [
      ...(selection.length === 1 ? [{ label: "Text", title: "Change the text (double-click)", isExtra: true, run: rename }] : []),
      ...craft.tools(selection),
      { label: "Delete", title: "Delete (⌫)", isDanger: true, run: () => craft.remove(selection) },
    ];
  }

  /** The menu of a right click on the drawing: the same as in the bar, and what can be
   * added there. */
  private openMenu(entity: Entity | null, at: { x: number; y: number }): void {
    const { craft } = this;
    const spot = this.canvas.spotAt(at.x, at.y);
    if (entity === null) this.select([]);
    else if (!this.selection.includes(entity)) this.select([entity]);

    const supplies = craft && spot ? [...craft.palette.querySelectorAll(".designer-shape")].map((el) => this.supplies.get(el)!) : [];
    const added = [
      ...supplies.filter(({ needsPart }) => !needsPart).map(({ name, put }): MenuItem => ({ label: name, run: () => put(spot) })),
      ...(craft?.table?.adding(entity) ?? []),
    ];
    const tools = craft && entity !== null ? this.toolsFor(craft) : [];
    const item = ({ label, title, opens, color, isDanger, run }: Tool): MenuItem => ({
      label: opens || color !== undefined ? `${label}…` : label,
      hint: /\((.+)\)$/.exec(title)?.[1],
      danger: isDanger,
      run: () => {
        Object.assign(this.menuSpot.style, { left: `${at.x}px`, top: `${at.y}px` });
        run(this.menuSpot);
      },
    });
    const copy = (label: string, run: () => Promise<void>): MenuItem => ({
      label,
      run: () => void run().then(() => this.tell("Copied."), (error) => this.sayNotCopied(error)),
    });
    openMenu(at, inGroups([
      added.length > 0 ? [{ label: "Add", items: added }] : [],
      tools.filter(({ isDanger }) => !isDanger).map(item),
      tools.filter(({ isDanger }) => isDanger).map(item),
      entity !== null
        ? []
        : [
            { label: "Show everything", run: () => this.canvas.fit() },
            copy("Copy code", () => this.copyCode()),
            copy("Copy picture", () => copyMermaid(this.source)),
          ],
    ]));
  }

  // --- The shapes on the left -----------------------------------------------

  /** Something to click or to drag to its place. */
  private supplyButton(supply: Supply): HTMLElement {
    const { name, drawing, preview, put } = supply;
    const el = shapeButton(name, drawing);
    this.supplies.set(el, supply);
    el.title = "Click, or drag to where it goes";
    let held: { x: number; y: number; ghost: HTMLElement | null } | null = null;
    let wasDragged = false;
    const drop = () => {
      held?.ghost?.remove();
      held = null;
      this.canvas.preview(null);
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
      const spot = this.canvas.spotAt(e.clientX, e.clientY);
      this.canvas.preview(spot && preview(spot));
    });
    el.addEventListener("pointerup", (e) => {
      const spot: Spot | null = held?.ghost ? this.canvas.spotAt(e.clientX, e.clientY) : null;
      drop();
      if (spot) put(spot);
    });
    el.addEventListener("pointercancel", drop);
    el.addEventListener("click", () => {
      if (wasDragged) return;
      this.canvas.endRename(true);
      put(null);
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
      void this.flush();
      return;
    }
    if (isInCode || this.onUndoKey(e)) return;
    const { selection, craft } = this;
    if (e.target !== this.canvas.el || !craft) return;

    const [entity] = selection;
    const isOne = selection.length === 1;
    if (craft.onKey(e, selection)) {
      // that was for this kind
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      this.select(craft.everything().filter((entity) => this.isThere(entity)));
    } else if (e.metaKey || e.ctrlKey || e.altKey) return;
    else if (e.key.startsWith("Arrow")) {
      const next = this.canvas.neighbour(entity, e.key);
      if (next) this.select([next]);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (selection.length > 0) craft.remove(selection);
    } else if ((e.key === "Enter" || e.key === "F2") && isOne) this.canvas.rename(entity);
    else if (e.key.length === 1 && e.key !== " " && isOne) this.canvas.rename(entity, e.key); // write over it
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
      this.sayNotCopied(error);
    }
  }

  private copyCode(): Promise<void> {
    return navigator.clipboard.writeText(this.source.trimEnd());
  }

  private sayNotCopied(error: unknown): void {
    console.error("[designer] copy", error);
    this.tell("This couldn't be copied.");
  }
}
