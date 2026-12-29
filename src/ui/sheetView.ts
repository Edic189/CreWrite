// The table under the drawing of a pie, a gantt chart or a timeline, where it is put
// together. What its cells mean is up to the kind (`sheet.ts`). Here is how one writes in
// them and gets from one to the next, and how rows are added, moved and deleted.

import { fieldItems } from "./contextMenu.ts";
import { make } from "./controls.ts";
import type { Desk, Entity, Table } from "./craft.ts";
import { CLICK } from "./designerCanvas.ts";
import { iconSvg } from "./icons.ts";
import { inGroups, type MenuItem, openMenu } from "./menu.ts";
import { keys } from "./platform.ts";
import { blockOf, type Column, type Option, placeFor, type RowKind, rowEntity, rowIndex, type Sheet, type SheetEdit, type SheetKind, stepOf } from "./sheet.ts";

/** Near the edge, the table moves along while a row is dragged (px). */
const EDGE = 28;

/** A field with a text of the diagram, which may be another one while it is written. */
export class Cell {
  /** What the diagram says. */
  private text = "";
  /** What was sent to it last, and isn't there yet. */
  private sent: string | null = null;

  constructor(
    readonly field: HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement,
    /** Send what is written. False if it can't be so. `left` is for when nothing came of it. */
    private send: (text: string, left: (isRefused: boolean) => void) => boolean,
    private shown: (text: string) => string = (text) => text,
  ) {
    if (field instanceof HTMLButtonElement) return;
    field.spellcheck = false;
    field.addEventListener("input", () => this.grow());
    field.addEventListener("blur", () => this.commit());
  }

  get value(): string {
    return this.field instanceof HTMLButtonElement ? this.text : this.field.value;
  }

  /** Something is written here that wasn't sent yet. */
  get isOpen(): boolean {
    return this.value !== this.text && this.value !== this.sent;
  }

  /** What is written here was refused. */
  get isWrong(): boolean {
    return this.field.classList.contains("wrong");
  }

  /** Show what the diagram says now, but not over what is being written. */
  fill(text: string): void {
    const isTyped = this.isOpen && document.activeElement === this.field;
    this.text = text;
    if (!isTyped) this.revert();
  }

  revert(): void {
    this.sent = null;
    this.mark(false);
    const { field, text } = this;
    if (field instanceof HTMLButtonElement) field.firstElementChild!.textContent = this.shown(text);
    else if (field.value !== text) field.value = text;
    this.grow();
  }

  /** Take what is written. False if it can't be so. */
  commit(): boolean {
    const { value } = this;
    if (value === this.text) {
      this.revert();
      return true;
    }
    if (value === this.sent) return !this.isWrong;
    this.sent = value;
    const isFine = this.send(value, (isRefused) => {
      if (this.sent !== value) return;
      if (isRefused) this.mark(true);
      else this.revert(); // it says the same, in other words
    });
    this.mark(!isFine);
    return isFine;
  }

  /** Write over it, or choose all of it to do that. */
  open(start?: string): void {
    const { field } = this;
    field.focus({ preventScroll: true });
    if (field instanceof HTMLButtonElement) return;
    if (start === undefined) field.select();
    else {
      field.value = start;
      field.setSelectionRange(start.length, start.length);
      this.grow();
    }
  }

  private mark(isWrong: boolean): void {
    this.field.classList.toggle("wrong", isWrong);
    if (isWrong) this.field.setAttribute("aria-invalid", "true");
    else this.field.removeAttribute("aria-invalid");
  }

  /** What is beside a field with several lines says how high it has to be. */
  private grow(): void {
    if (this.field instanceof HTMLTextAreaElement) this.field.parentElement!.dataset.text = this.field.value;
  }
}

interface Line {
  el: HTMLElement;
  kind: RowKind;
  cells: Cell[];
}

export class SheetView implements Table {
  readonly el = make("div", "sheet");
  private pane = make("div", "sheet-pane");
  private body = make("div", "sheet-body");
  /** Where a row that is dragged would go. */
  private slot = make("div", "sheet-slot");
  private lines: Line[] = [];
  private source = "";
  private sheet: Sheet = { lines: [], options: {}, rows: [] };
  private model: unknown;
  /** A new row that nothing was written in yet. */
  private fresh: { row: number; name: string } | null = null;

  constructor(private desk: Desk<SheetEdit>, private kind: SheetKind) {
    const { columns, names } = kind;
    this.el.classList.add(kind.type);
    const head = make("div", "sheet-row sheet-head", make("span", ""));
    head.setAttribute("role", "row");
    for (const { name } of columns) {
      const cell = make("span", "", name);
      cell.setAttribute("role", "columnheader");
      head.append(cell);
    }
    this.slot.hidden = true;
    this.body.append(this.slot);
    this.pane.setAttribute("role", "table");
    this.pane.setAttribute("aria-label", "What is in the diagram");
    this.pane.append(head, this.body);

    const foot = make("div", "sheet-foot");
    for (const row of ["item", "section"] as const) {
      const name = names[row];
      if (!name) continue;
      const button = make("button", "");
      button.innerHTML = iconSvg("plus");
      button.append(name);
      button.title = `Add a ${name.toLowerCase()} at the end`;
      button.addEventListener("click", () => {
        this.flush();
        this.add(row, this.lines.length);
      });
      foot.append(button);
    }
    this.el.append(this.pane, foot);

    this.body.addEventListener("focusin", (e) => {
      const row = this.rowOf(e.target);
      if (row >= 0) this.choose(row);
    });
    this.body.addEventListener("contextmenu", (e) => {
      const row = this.rowOf(e.target);
      if (row < 0) return;
      e.preventDefault();
      this.choose(row);
      const field = (e.target as Element).closest<HTMLElement>("input, textarea");
      openMenu({ x: e.clientX, y: e.clientY }, inGroups([field ? fieldItems(field) : [], this.itemsFor(row)]));
    });
  }

  // --- What is shown --------------------------------------------------------

  show(source: string, sheet: Sheet, model: unknown): void {
    Object.assign(this, { source, sheet, model });
    if (this.fresh && !(this.fresh.row in sheet.rows)) this.fresh = null;
    const { lines } = this;
    sheet.rows.forEach(({ kind, cells }, row) => {
      const old = lines[row] as Line | undefined;
      if (old?.kind !== kind) {
        lines[row] = this.newLine(kind);
        if (old) old.el.replaceWith(lines[row].el);
        else this.body.append(lines[row].el);
      }
      cells.forEach((text, column) => lines[row].cells[column].fill(text));
    });
    for (const { el } of lines.splice(sheet.rows.length)) el.remove();
  }

  private newLine(kind: RowKind): Line {
    const { names, columns } = this.kind;
    const grip = make("button", "sheet-grip");
    grip.innerHTML = iconSvg("grip");
    grip.title = "Drag to move it, click for more";
    grip.tabIndex = -1;
    const line: Line = { el: make("div", `sheet-row sheet-${kind}`, grip), kind, cells: [] };
    line.el.setAttribute("role", "row");
    const own: Column[] = kind === "section" ? [{ name: names.section!, type: "text" }] : columns;
    own.forEach((column, i) => {
      const box = this.newCell(line, column, i);
      box.setAttribute("role", "cell");
      line.el.append(box);
    });
    this.bindGrip(grip, line);
    return line;
  }

  private newCell(line: Line, { name, hint = "", help = "", type, isListed }: Column, column: number): HTMLElement {
    const box = make("div", `sheet-cell ${type}`);
    const field = make(type === "choice" ? "button" : type === "lines" ? "textarea" : "input", "sheet-field");
    field.setAttribute("aria-label", name);
    if (help) field.title = help;
    if (field instanceof HTMLButtonElement) {
      field.append(make("span", ""));
      field.insertAdjacentHTML("beforeend", iconSvg("down"));
      field.setAttribute("aria-haspopup", "true");
      field.addEventListener("click", () => this.openOptions(field, line, column));
    } else {
      field.placeholder = hint;
      if (field instanceof HTMLTextAreaElement) field.rows = 1;
      else if (type === "number") field.inputMode = "decimal";
    }
    box.append(field);
    if (isListed && type !== "choice") {
      const button = make("button", "sheet-list");
      button.innerHTML = iconSvg("down");
      button.title = "Choose";
      button.tabIndex = -1;
      button.setAttribute("aria-haspopup", "true");
      button.addEventListener("click", () => this.openOptions(button, line, column));
      box.append(button);
    }
    const cell = new Cell(field, (text, left) => {
      const row = this.lines.indexOf(line);
      if (row < 0) return true; // it is gone
      const edit: SheetEdit = { type: "cell", row, column, text };
      this.desk.apply(edit, undefined, left);
      return !("problem" in this.kind.change(this.source, edit));
    }, (text) => this.kind.shown?.(column, text) ?? text);
    line.cells.push(cell);
    // Beside a higher one, a field doesn't fill its cell.
    box.addEventListener("click", (e) => e.target === box && cell.open());
    field.addEventListener("keydown", (e) => this.onKey(e as KeyboardEvent, line, column));
    return box;
  }

  // --- For the page ---------------------------------------------------------

  get current(): Entity | null {
    const row = this.rowOf(document.activeElement);
    return row < 0 ? null : rowEntity(row);
  }

  has(entity: Entity): boolean {
    return rowIndex(entity) < this.lines.length;
  }

  select(entities: Entity[]): void {
    const rows = new Set(entities.map(rowIndex));
    this.lines.forEach(({ el }, row) => el.classList.toggle("chosen", rows.has(row)));
    if (entities.length === 1 && this.current === null) this.reveal(rowIndex(entities[0]));
  }

  rename(entity: Entity, start?: string): void {
    this.go(rowIndex(entity), 0, start);
  }

  flush(): void {
    for (const { cells } of this.lines) for (const cell of cells) if (cell.isOpen) cell.commit();
  }

  adding(at: Entity | null): MenuItem[] {
    const place = at === null ? this.lines.length : rowIndex(at) + 1;
    const { item, section } = this.kind.names;
    return [
      { label: item, run: () => this.add("item", place) },
      ...(section ? [{ label: section, run: () => this.add("section", place) }] : []),
    ];
  }

  // --- Changing -------------------------------------------------------------

  add(kind: RowKind, at: number): void {
    this.desk.apply({ type: "add", kind, at }, ([created]) => {
      const row = rowIndex(created);
      this.fresh = { row, name: this.lines[row].cells[0].value };
      this.rename(created);
    });
  }

  /** Move a row one up or down. */
  step(row: number, isUp: boolean): void {
    const at = stepOf(this.sheet.rows, row, isUp);
    if (at !== null) this.move(row, at);
  }

  canStep(row: number, isUp: boolean): boolean {
    return row in this.sheet.rows && stepOf(this.sheet.rows, row, isUp) !== null;
  }

  private move(row: number, at: number): void {
    const column = this.lines[row].cells.findIndex(({ field }) => field === document.activeElement);
    this.desk.apply({ type: "move", row, at }, () => {
      const [entity] = this.desk.selection;
      if (column >= 0 && entity !== undefined) this.go(rowIndex(entity), column);
    });
  }

  remove(entities: Entity[]): void {
    const rows = entities.map(rowIndex);
    const isHere = this.el.contains(document.activeElement);
    this.desk.apply({ type: "delete", rows }, () => {
      if (isHere) this.go(Math.min(...rows, this.lines.length - 1), 0);
    });
  }

  /** The menu of a row. */
  private itemsFor(row: number): MenuItem[] {
    const { item, section } = this.kind.names;
    const add = (label: string, kind: RowKind, at: number, hint?: string): MenuItem => ({ label, hint, run: () => this.add(kind, at) });
    const step = (label: string, isUp: boolean, hint: string): MenuItem[] =>
      this.canStep(row, isUp) ? [{ label, hint, run: () => this.step(row, isUp) }] : [];
    return inGroups([
      [
        add(`Add a ${item.toLowerCase()} above`, "item", row),
        add(`Add a ${item.toLowerCase()} below`, "item", row + 1, keys("↩")),
        ...(section ? [add(`Add a ${section.toLowerCase()} above`, "section", row)] : []),
      ],
      [...step("Move up", true, "⌥↑"), ...step("Move down", false, "⌥↓")],
      [{ label: "Delete", danger: true, run: () => this.remove([rowEntity(row)]) }],
    ]);
  }

  /** The list of a cell. */
  openOptions(anchor: HTMLElement, line: Line, column: number): void {
    const row = this.lines.indexOf(line);
    const options = this.kind.optionsOf?.(this.source, this.model, row, column) ?? [];
    const item = ({ label, isOn, edit, items }: Option): MenuItem => {
      if (items) return { label, items: items.map(item) };
      const again = () => this.go(row, column);
      return { label, isOn, run: () => this.desk.apply(edit!, again, again) };
    };
    this.choose(row);
    if (options.length > 0) openMenu(anchor, options.map(item));
  }

  /** The same from elsewhere on the page. */
  openOptionsOf(anchor: HTMLElement, entity: Entity, column: number): void {
    const line = this.lines[rowIndex(entity)];
    if (line?.kind === "item") this.openOptions(anchor, line, column);
  }

  // --- Going about ----------------------------------------------------------

  private rowOf(target: EventTarget | null): number {
    const el = target instanceof Element ? target.closest(".sheet-row") : null;
    return this.lines.findIndex((line) => line.el === el);
  }

  private choose(row: number): void {
    const { selection } = this.desk;
    const entity = rowEntity(row);
    if (selection.length !== 1 || selection[0] !== entity) this.desk.select([entity]);
  }

  /** Go to a cell, and write in it. */
  private go(row: number, column: number, start?: string): void {
    const cells = this.lines[row]?.cells;
    if (!cells) return;
    cells[Math.min(column, cells.length - 1)].open(start);
    this.reveal(row);
  }

  private reveal(row: number): void {
    const el = this.lines[row]?.el;
    if (!el) return;
    const { pane } = this;
    const [own, room] = [el.getBoundingClientRect(), this.body.getBoundingClientRect()];
    const top = own.top - room.top;
    const height = pane.clientHeight - this.body.offsetTop; // what the head leaves
    if (top < pane.scrollTop) pane.scrollTop = top;
    else if (top + own.height > pane.scrollTop + height) pane.scrollTop = Math.min(top, top + own.height - height);
  }

  private onKey(e: KeyboardEvent, line: Line, column: number): void {
    if (e.isComposing) return;
    const row = this.lines.indexOf(line);
    const cell = line.cells[column];
    const { field } = cell;
    const isMod = e.metaKey || e.ctrlKey;
    if (isMod && !e.altKey && /^[zy]$/i.test(e.key) && cell.isOpen) {
      e.stopPropagation(); // take back what was typed, not what was done before
      return;
    }
    const isUp = e.key === "ArrowUp";
    const isLevel = isUp || e.key === "ArrowDown";
    if (isMod && !e.altKey && e.key === "Enter") {
      if (cell.commit()) this.add("item", row + 1);
    } else if (e.altKey && !isMod && isLevel) {
      if (cell.commit()) this.step(row, isUp);
    } else if (isMod || e.altKey) return;
    else if (e.key === "Enter" && !(field instanceof HTMLButtonElement) && !(e.shiftKey && field instanceof HTMLTextAreaElement)) {
      const isFine = cell.commit(); // if not, it stays, and the page says why
      const isNew = this.fresh?.row === row && line.cells[0].value === this.fresh.name;
      if (isFine && row + 1 < this.lines.length) this.go(row + 1, column);
      else if (isFine && !isNew) this.add("item", row + 1);
    } else if (isLevel && !e.shiftKey && canLeave(field, isUp)) {
      this.go(row + (isUp ? -1 : 1), column);
    } else if (e.key === "Tab") {
      // By hand, as WebKit leaves out buttons.
      const step = e.shiftKey ? -1 : 1;
      if (line.cells[column + step]) this.go(row, column + step);
      else if (this.lines[row + step]) this.go(row + step, e.shiftKey ? Infinity : 0);
      else return;
    } else if (e.key === "Escape") {
      if (cell.isOpen || cell.isWrong) cell.revert();
      else this.desk.focus(); // the row stays chosen
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // --- Dragging -------------------------------------------------------------

  private bindGrip(grip: HTMLElement, line: Line): void {
    let held: { y: number; at: number | null } | null = null;
    let wasDragged = false;
    const drop = () => {
      held = null;
      this.slot.hidden = true;
      line.el.classList.remove("dragged");
    };
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.flush();
      wasDragged = false;
      held = { y: e.clientY, at: null };
      grip.setPointerCapture(e.pointerId);
    });
    grip.addEventListener("pointermove", (e) => {
      if (!held || (!wasDragged && Math.abs(e.clientY - held.y) < CLICK)) return;
      wasDragged = true;
      line.el.classList.add("dragged");
      const pane = this.pane.getBoundingClientRect();
      if (e.clientY < pane.top + this.body.offsetTop + EDGE) this.pane.scrollTop -= 10;
      else if (e.clientY > pane.bottom - EDGE) this.pane.scrollTop += 10;
      const rects = this.lines.map(({ el }) => el.getBoundingClientRect());
      const row = this.lines.indexOf(line);
      const { rows } = this.sheet;
      const at = placeFor(rows, row, rects.filter(({ top, height }) => top + height / 2 < e.clientY).length);
      const isSame = at >= row && at <= row + blockOf(rows, row);
      held.at = isSame ? null : at;
      this.slot.hidden = isSame;
      const y = at < rects.length ? rects[at].top : rects[rects.length - 1].bottom;
      this.slot.style.top = `${y - this.body.getBoundingClientRect().top}px`;
    });
    grip.addEventListener("pointerup", () => {
      const at = held?.at ?? null;
      const row = this.lines.indexOf(line);
      drop();
      if (at !== null && row >= 0) this.move(row, at);
    });
    grip.addEventListener("pointercancel", drop);
    grip.addEventListener("click", () => {
      const row = this.lines.indexOf(line);
      if (wasDragged || row < 0) return;
      this.choose(row);
      openMenu(grip, this.itemsFor(row));
    });
  }
}

/** Whether an arrow key has nowhere to go in this field any more. */
function canLeave(field: HTMLElement, isUp: boolean): boolean {
  if (!(field instanceof HTMLTextAreaElement)) return true;
  const { selectionStart, selectionEnd, value } = field;
  if (selectionStart === 0 && selectionEnd === value.length) return true; // as one comes to it
  return selectionStart === selectionEnd && selectionStart === (isUp ? 0 : value.length);
}
