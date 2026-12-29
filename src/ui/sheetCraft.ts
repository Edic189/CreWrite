// What can be done with the diagrams that are put together in a table: pies, gantt charts
// and timelines. The table itself is `sheetView.ts`, and the changes are in `pie.ts`,
// `gantt.ts` and `timeline.ts`. Here is what is on the left of the page, and which part of
// the drawing goes with which row.

import { make, segments, switchControl } from "./controls.ts";
import type { Changed, Craft, Desk, Entity, Part, Problem, Span, Tool } from "./craft.ts";
import type { GanttModel } from "./diagramModels.ts";
import { GANTT, STATE } from "./gantt.ts";
import { keys } from "./mindCraft.ts";
import { PIE } from "./pie.ts";
import { isAsMeant, rowAt, rowEntity, rowIndex, rowSpan, type Sheet, type SheetEdit, type SheetKind } from "./sheet.ts";
import { Cell, SheetView } from "./sheetView.ts";
import { TIMELINE } from "./timeline.ts";

/** Something that is said once for the whole diagram, besides the title. */
interface OptionField {
  name: string;
  el: HTMLElement;
  set: (text: string) => void;
}
type SetOption = (name: string, text: string) => void;

/** What the kinds differ in, besides their code. */
interface Look {
  kind: SheetKind;
  /** The text with the title in the drawing. */
  title: (svg: SVGSVGElement) => SVGGraphicsElement | null;
  options: (set: SetOption) => OptionField;
  /** Keys that only this one has. */
  keys: [key: string, what: string][];
  partsOf: (svg: SVGSVGElement, sheet: Sheet, model: unknown) => Map<Entity, Part>;
  tools?: (table: SheetView, entity: Entity) => Tool[];
}

const TITLE: Entity = "title";

function onOff(set: SetOption, name: string, label: string): OptionField {
  const control = switchControl((on) => set(name, on ? "on" : ""));
  return {
    name,
    el: make("label", "designer-switch", make("span", "", label), control.el),
    set: (text) => control.set(text !== ""),
  };
}

const all = (within: ParentNode, selector: string) => [...within.querySelectorAll<SVGGraphicsElement>(selector)];

const pie: Look = {
  kind: PIE,
  title: (svg) => svg.querySelector("text.pieTitleText"),
  options: (set) => onOff(set, "showData", "Show the values"),
  keys: [],
  partsOf(svg, { rows }) {
    const [legends, slices, labels] = [all(svg, "g.legend"), all(svg, "path.pieCircle"), all(svg, "text.slice")];
    const values = rows.map(({ cells }) => Number(cells[1]));
    const sum = values.reduce((sum, value) => sum + value, 0);
    let next = 0;
    return new Map(rows.map((_, row) => {
      // One that is hardly anything has no slice.
      const slice = (values[row] / sum) * 100 >= 1 ? next++ : -1;
      const elements = [slices[slice], labels[slice], legends[row]].filter((element) => element !== undefined);
      return [rowEntity(row), { elements, isBox: false }];
    }));
  },
};

const timeline: Look = {
  kind: TIMELINE,
  title: (svg) => svg.querySelector(":scope > text"),
  options(set) {
    const control = segments([["LR", "Across"], ["TD", "Down"]], (direction) => set("direction", direction));
    return { name: "direction", el: make("div", "", make("div", "side-heading", "Direction"), control.el), set: control.set };
  },
  keys: [["⇧ ↩", "Write another event"]],
  partsOf(svg, { rows }) {
    // In the order of the rows: each section, each time, and the events of each.
    const sections = all(svg, ":scope > g:not([class])").filter((element) => element.querySelector(".timeline-node"));
    const [times, events] = [all(svg, "g.taskWrapper"), all(svg, "g.eventWrapper")];
    const parts = new Map<Entity, Part>();
    rows.forEach(({ kind, cells }, row) => {
      const body = kind === "section" ? sections.shift() : times.shift();
      const own = kind === "item" && cells[1] ? events.splice(0, cells[1].split("\n").length) : [];
      if (body) parts.set(rowEntity(row), { elements: [body, ...own], body, isBox: true });
    });
    return parts;
  },
};

const gantt: Look = {
  kind: GANTT,
  title: (svg) => svg.querySelector("text.titleText"),
  options: (set) => onOff(set, "weekends", "Skip weekends"),
  keys: [],
  partsOf(svg, { rows }, model) {
    const { tasks } = model as GanttModel;
    const byId = new Map(all(svg, "rect.task, text[id]").map((element) => [element.id, element]));
    const titles = all(svg, "text.sectionTitle");
    const parts = new Map<Entity, Part>();
    let task = 0;
    rows.forEach(({ kind, cells: [name] }, row) => {
      if (kind === "section") {
        const own = name.replace(/<br\s*\/?>/gi, "");
        const index = titles.findIndex(({ textContent }) => textContent === own);
        if (index >= 0) parts.set(rowEntity(row), { elements: titles.splice(index, 1), isBox: false });
        return;
      }
      const id = `${svg.id}-${tasks[task++].id}`;
      const [body, text] = [byId.get(id), byId.get(`${id}-text`)];
      if (body) parts.set(rowEntity(row), { elements: text ? [body, text] : [body], body, isBox: true });
    });
    return parts;
  },
  tools: (table, entity) => [
    { label: "State", title: "Whether it is done, critical, …", opens: true, run: (el) => table.openOptionsOf(el, entity, STATE) },
  ],
};

export const SHEETS = [pie, gantt, timeline];

export class SheetCraft implements Craft<SheetEdit> {
  readonly palette = make("div", "designer-palette");
  readonly hint = "Change it in the table, or double-click a part of the drawing.";
  readonly plusTitle = "";
  readonly isNumbered = true;
  readonly table: SheetView;
  private title: Cell;
  private option: OptionField;
  private sheet!: Sheet;
  private model: unknown;

  constructor(private desk: Desk<SheetEdit>, private look: Look) {
    const { kind } = look;
    this.table = new SheetView(desk, kind);
    const field = make("input", "sheet-title");
    field.placeholder = "None";
    field.setAttribute("aria-label", "Title");
    this.title = new Cell(field, (text, left) => {
      desk.apply({ type: "option", name: "title", text }, undefined, left);
      return true;
    });
    field.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      const isUndo = (e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key);
      if (isUndo && this.title.isOpen) e.stopPropagation(); // that of the field
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      if (e.key === "Escape") this.title.revert();
      else this.title.commit();
      desk.focus();
    });
    this.option = look.options((name, text) => desk.apply({ type: "option", name, text }));
    const item = kind.names.item.toLowerCase();
    this.palette.append(
      make("div", "side-heading", "Title"),
      field,
      this.option.el,
      make("div", "side-heading", "Keys"),
      keys([["↩", "Next row, or a new one"], ...look.keys, ["⌘ ↩", `Add a ${item} below`], ["⌥ ↑ ↓", "Move it up or down"], ["⌫", "Delete what is chosen"]]),
    );
  }

  fits(type: string): boolean {
    return type === this.look.kind.type;
  }

  read(source: string, db: unknown): boolean {
    const { kind } = this.look;
    const sheet = kind.read(source);
    if (!sheet || !kind.isUnderstood(source, db)) return false;
    this.sheet = sheet;
    this.model = db;
    this.table.show(source, sheet, db);
    this.title.fill(sheet.options.title);
    this.option.set(sheet.options[this.option.name]);
    return true;
  }

  partsOf(svg: SVGSVGElement): Map<Entity, Part> {
    const parts = this.look.partsOf(svg, this.sheet, this.model);
    const title = this.sheet.options.title ? this.look.title(svg) : null;
    if (title) parts.set(TITLE, { elements: [title], isBox: true });
    return parts;
  }

  textOf(entity: Entity): string {
    return entity === TITLE ? this.sheet.options.title : (this.sheet.rows[rowIndex(entity)]?.cells[0] ?? "");
  }

  spansOf(entity: Entity): Span[] {
    const row = rowIndex(entity);
    return row in this.sheet.rows ? [rowSpan(this.sheet, row)] : [];
  }

  entityAt(offset: number): Entity | null {
    const row = rowAt(this.sheet, offset);
    return row === null ? null : rowEntity(row);
  }

  everything(): Entity[] {
    return this.sheet.rows.map((_, row) => rowEntity(row));
  }

  // --- Changing -------------------------------------------------------------

  change(source: string, edit: SheetEdit): Changed | Problem {
    return this.look.kind.change(source, edit);
  }

  isAsMeant(source: string, edit: SheetEdit, before: unknown, after: unknown): boolean {
    return isAsMeant(this.look.kind, source, edit, before, after);
  }

  /** Take what is being written beside the drawing. */
  flush(): void {
    this.title.commit();
    this.table.flush();
  }

  rename(entity: Entity, start?: string): void {
    if (entity === TITLE) this.title.open(start);
    else this.table.rename(entity, start);
  }

  write(): void {} // the table does

  remove(selection: Entity[]): void {
    if (selection.includes(TITLE)) this.desk.apply({ type: "option", name: "title", text: "" });
    const rows = selection.filter((entity) => entity !== TITLE);
    if (rows.length > 0) this.table.remove(rows);
  }

  // --- On the drawing -------------------------------------------------------

  plusAt(): null {
    return null;
  }

  addTo(): void {}

  drag(): null {
    return null;
  }

  drop(): void {}

  join(): void {}

  neighbour(entity: Entity | undefined, key: string): Entity | null {
    const { length } = this.sheet.rows;
    const step = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
    const row = entity === undefined || entity === TITLE ? 0 : rowIndex(entity) + step;
    return row >= 0 && row < length ? rowEntity(row) : null;
  }

  onKey(e: KeyboardEvent, [entity, ...others]: Entity[]): boolean {
    if (entity === undefined || entity === TITLE || others.length > 0) return false;
    const row = rowIndex(entity);
    const isMod = e.metaKey || e.ctrlKey;
    if (isMod && !e.altKey && e.key === "Enter") this.table.add("item", row + 1);
    else if (e.altKey && !isMod && (e.key === "ArrowUp" || e.key === "ArrowDown")) this.table.step(row, e.key === "ArrowUp");
    else return false;
    return true;
  }

  tools(selection: Entity[]): Tool[] {
    const [entity] = selection;
    if (selection.length !== 1 || entity === TITLE) return [];
    const { table, look, sheet } = this;
    const row = rowIndex(entity);
    const step = (label: string, isUp: boolean, key: string): Tool[] =>
      table.canStep(row, isUp) ? [{ label, title: `${label} (${key})`, isExtra: true, run: () => table.step(row, isUp) }] : [];
    return [
      ...(sheet.rows[row]?.kind === "item" ? (look.tools?.(table, entity) ?? []) : []),
      { label: "Add below", title: "Add one below (⌘↩)", isExtra: true, run: () => table.add("item", row + 1) },
      ...step("Move up", true, "⌥↑"),
      ...step("Move down", false, "⌥↓"),
    ];
  }
}
