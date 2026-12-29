// Tables in a note that is being written. Each line stays a line of the text, but is
// drawn as a row, and CSS makes a table of the rows. What is between the cells is never
// shown, so the cursor goes over it, and no edit in a cell can break the table.

import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { type Command, EditorView, keymap, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import type { Drawing, Span } from "./drawing.ts";
import {
  addColumn,
  addRow,
  alignColumn,
  type Alignment,
  alignments,
  type Cell,
  cellAt,
  type Edit,
  emptyRow,
  type Place,
  removeColumn,
  removeRow,
  rowOf,
  type Table,
  tableAt,
  width,
} from "./tableText.ts";

/** Opens the menu of the table that the cursor is in, at a button. */
export type OpenTableMenu = (view: EditorView, button: HTMLElement) => void;

class TableButton extends WidgetType {
  private open: OpenTableMenu;

  constructor(open: OpenTableMenu) {
    super();
    this.open = open;
  }

  eq(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-table-button";
    button.title = "Rows and columns";
    button.setAttribute("aria-label", button.title);
    button.tabIndex = -1;
    button.textContent = "⋯";
    button.addEventListener("mousedown", (e) => e.preventDefault()); // the cursor stays
    button.addEventListener("click", () => this.open(view, button));
    return button;
  }
}

/** Draw the rows of a table that are in `span`. */
export function drawTable(drawing: Drawing, node: SyntaxNode, span: Span, openMenu: OpenTableMenu): void {
  const { state } = drawing;
  const ruleNode = node.getChild("TableDelimiter");
  if (!ruleNode) return;
  const aligned = alignments({ rule: rowOf(state, ruleNode) }, state);
  const looks: Record<string, string> = { TableHeader: "cm-row cm-row-head", TableDelimiter: "cm-row cm-row-rule" };
  for (let row = node.firstChild; row; row = row.nextSibling) {
    if (row.to < span.from) continue;
    if (row.from > span.to) break;
    drawing.line(row.from, looks[row.name] ?? "cm-row");
    const { cells } = rowOf(state, row);
    for (const [column, { start, from, to, textTo, end }] of cells.entries()) {
      drawing.mark(start, end, `cm-cell${aligned[column] ? ` cm-cell-${aligned[column]}` : ""}`);
      if (row.name === "TableDelimiter") {
        drawing.hide(start, end);
        continue;
      }
      drawing.hide(start, from);
      // A space at the end is shown while the cursor is after it: a word may follow.
      const shownTo = drawing.lastPlace(to, textTo) ?? to;
      const isLast = column === cells.length - 1;
      if (row.name === "TableHeader" && isLast && drawing.isTouched(node.from, node.to)) {
        drawing.add(shownTo, new TableButton(openMenu));
      }
      drawing.hide(shownTo, end);
    }
  }
}

function last<T>(items: readonly T[] | undefined): T | undefined {
  return items?.[items.length - 1];
}

/** Marks a change that is meant to change more than what is in the cells. */
const byTable = { userEvent: "input.table" };

function edit(view: EditorView, { changes, anchor }: Edit): boolean {
  view.dispatch({ changes, selection: { anchor }, scrollIntoView: true, ...byTable });
  return true;
}

function select(view: EditorView, { from, to }: Pick<Cell, "from" | "to">): boolean {
  view.dispatch({ selection: EditorSelection.range(from, to), scrollIntoView: true });
  return true;
}

/** The cell that the cursor is in. */
function here({ state }: EditorView): Place | null {
  const place = cellAt(state, state.selection.main.head);
  if (!place || place.row >= 0) return place;
  // A selection can end in the line under the header.
  return { ...place, row: 0, column: 0, cell: place.table.rows[0].cells[0] };
}

/** What a command does in a table. Elsewhere, its key does what it always does. */
function inTable(run: (view: EditorView, place: Place) => boolean): Command {
  return (view) => {
    const place = here(view);
    return place !== null && run(view, place);
  };
}

/** Put the cursor in a line of its own under the table. */
function leave(view: EditorView, table: Table): boolean {
  const { doc } = view.state;
  const last = doc.lineAt(table.to);
  if (last.number === doc.lines) return edit(view, { changes: { from: last.to, insert: "\n\n" }, anchor: last.to + 2 });
  view.dispatch({ selection: { anchor: last.to + 1 }, scrollIntoView: true });
  return true;
}

function toNext(view: EditorView, { table, row, column }: Place): boolean {
  const next = table.rows[row].cells[column + 1] ?? table.rows[row + 1]?.cells[0];
  return next ? select(view, next) : edit(view, addRow(view.state, table, table.rows.length - 1));
}

function toPrevious(view: EditorView, { table, row, column }: Place): boolean {
  const previous = table.rows[row].cells[column - 1] ?? last(table.rows[row - 1]?.cells);
  return previous ? select(view, previous) : true;
}

/** Go down a row. From the last one, add another; from an empty last one, leave. */
function toRowBelow(view: EditorView, { table, row, column }: Place): boolean {
  const { rows } = table;
  const isEmpty = rows[row].cells.every(({ from, to }) => from === to);
  if (row < rows.length - 1) {
    const { cells } = rows[row + 1];
    return select(view, cells[Math.min(column, cells.length - 1)]);
  }
  if (row === 0 || !isEmpty) {
    const added = addRow(view.state, table, row);
    return edit(view, { ...added, anchor: added.anchor + 3 * Math.min(column, width(table) - 1) });
  }
  // Text right under a table would be another row, so there is an empty line between.
  const { from, to } = view.state.doc.lineAt(rows[row].from);
  return edit(view, { changes: { from, to, insert: "\n" }, anchor: from + 1 });
}

/** Delete back from the start of a cell: only a row that is empty goes. */
function deleteBefore(view: EditorView, { table, row, column, cell }: Place): boolean {
  const { main } = view.state.selection;
  if (!main.empty || main.head > cell.from) return false;
  const isEmpty = table.rows[row].cells.every(({ from, to }) => from === to);
  const above = last(table.rows[row - 1]?.cells);
  if (row > 0 && isEmpty) return edit(view, { ...removeRow(view.state, table, row), anchor: above?.to ?? 0 });
  const previous = table.rows[row].cells[column - 1] ?? above;
  if (previous) view.dispatch({ selection: { anchor: previous.to }, scrollIntoView: true });
  return true;
}

/** The last cell of the table that ends in the line at `pos`. */
function lastCell(state: EditorState, pos: number): Cell | undefined {
  const table = tableAt(state, pos);
  return table && state.doc.lineAt(table.to).to === pos ? last(last(table.rows)?.cells) : undefined;
}

/** Text right under a table is one of its rows. Deleting back from what is under a table
 * goes to its last cell instead of making that. */
const deleteUnder: Command = (view) => {
  const { state } = view;
  const { main } = state.selection;
  const line = state.doc.lineAt(main.head);
  if (!main.empty || main.head > line.from || line.number === 1 || tableAt(state, main.head)) return false;
  const above = state.doc.line(line.number - 1);
  const under = lastCell(state, above.to);
  const cell = under ?? (above.length === 0 && line.length > 0 && above.number > 1 ? lastCell(state, above.from - 1) : undefined);
  if (!cell) return false;
  const isNeeded = line.number < state.doc.lines && state.doc.line(line.number + 1).length > 0;
  const changes = under && line.length === 0 && !isNeeded ? { from: above.to, to: line.to } : [];
  return edit(view, { changes, anchor: cell.to });
};

/** After a line like `| a | b |`, Enter makes a table that starts with it. */
const startTable: Command = (view) => {
  const { state } = view;
  const { main } = state.selection;
  const line = state.doc.lineAt(main.head);
  if (!main.empty || main.head !== line.to || !/^\s*\|.*[^\s|\\].*\|\s*$/.test(line.text)) return false;
  if (cellAt(state, main.head) || isInCode(state, line.from)) return false;
  const columns = line.text.trim().replace(/\\./g, "").split("|").length - 2;
  if (columns < 2) return false;
  const indent = /^\s*/.exec(line.text)![0];
  const rule = `\n${indent}|${" --- |".repeat(columns)}\n${indent}`;
  return edit(view, {
    changes: { from: line.to, insert: rule + emptyRow(columns) },
    anchor: line.to + rule.length + 2,
  });
};

function isInCode(state: EditorState, at: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
  }
  return false;
}

const lineBreak = (view: EditorView): boolean => {
  view.dispatch(view.state.replaceSelection("<br>"), { scrollIntoView: true, userEvent: "input" });
  return true;
};

const keys = keymap.of([
  { key: "Tab", run: inTable(toNext), shift: inTable(toPrevious) },
  { key: "Enter", run: (view) => inTable(toRowBelow)(view) || startTable(view), shift: inTable(lineBreak) },
  { key: "Mod-Enter", run: inTable((view, { table }) => leave(view, table)) },
  { key: "Backspace", run: (view) => inTable(deleteBefore)(view) || deleteUnder(view) },
  {
    key: "Delete",
    run: inTable((view, { cell }) => view.state.selection.main.empty && view.state.selection.main.head >= cell.to),
  },
  {
    key: "ArrowDown",
    // At the end of the note, there is no line under the table to go to.
    run: inTable((view, { table, row }) => {
      const { doc, selection } = view.state;
      if (row < table.rows.length - 1 || doc.lineAt(table.to).number < doc.lines) return false;
      const { main } = selection;
      const topOf = (at: number) => view.coordsAtPos(at)?.top ?? 0;
      const isLastLine = topOf(view.moveVertically(main, true).head) < topOf(main.head) + 5;
      return main.empty && isLastLine && leave(view, table);
    }),
  },
]);

/** Where the cursor goes from `before` when `at` is in a table, but not in a cell. */
function nearestCell({ doc }: EditorState, { table, row, cell }: Place, at: number, before: number): number {
  const isStep = Math.abs(at - before) === 1;
  if (row >= 0 && !isStep) return Math.max(cell.from, Math.min(at, cell.to));
  // On to the next cell or back to the previous one, or out of the table.
  const cells = table.rows.flatMap((own) => own.cells);
  const to =
    at > before
      ? cells.find(({ from }) => from >= at)?.from ?? doc.lineAt(table.to).to + 1
      : last(cells.filter(({ to }) => to <= at))?.to ?? doc.lineAt(table.from).from - 1;
  return to < 0 || to > doc.length ? before : to;
}

/** Keep the cursor within the cells. */
function keepInCells(tr: Transaction): Transaction | TransactionSpec[] {
  const state = tr.startState;
  const ranges = tr.selection!.ranges.map((range) => {
    const at = range.head;
    const place = range.empty ? cellAt(state, at) : null;
    if (!place || (at >= place.cell.from && at <= place.cell.to)) return range;
    const to = nearestCell(state, place, at, state.selection.main.head);
    return EditorSelection.cursor(to, to < at ? 1 : -1);
  });
  if (ranges.every((range, i) => range === tr.selection!.ranges[i])) return tr;
  return [tr, { selection: EditorSelection.create(ranges, tr.selection!.mainIndex) }];
}

/** Where in the text of a cell the pointer is. Null when it isn't over one. */
export function posInCell(view: EditorView, { target, clientX, clientY }: MouseEvent): number | null {
  const drawn = target instanceof Element ? target.closest(".cm-cell") : null;
  if (!drawn || !view.contentDOM.contains(drawn)) return null;
  // What is between the cells has no width, so the place alone doesn't say which it is.
  const cell = cellAt(view.state, view.posAtDOM(drawn) + 1)?.cell;
  return cell ? Math.max(cell.from, Math.min(view.posAtCoords({ x: clientX, y: clientY }, false), cell.to)) : null;
}

/** A click goes to the cell that it is in, also when there is nothing in that cell. */
const pointer = EditorView.mouseSelectionStyle.of((view, start) => {
  if (start.button !== 0 || start.detail > 1) return null; // a word or a line
  const pressed = posInCell(view, start);
  if (pressed === null) return null;
  let anchor = pressed;
  return {
    update({ changes, docChanged }) {
      if (docChanged) anchor = changes.mapPos(anchor);
    },
    get(event, extend) {
      const head = posInCell(view, event) ?? view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      return EditorSelection.single(extend ? view.state.selection.main.anchor : anchor, head);
    },
  };
});

/** Text as it can be in a cell. */
function forCell(text: string): string {
  return text
    .replace(/(\\.)|\|/gs, (_, escaped) => escaped ?? "\\|")
    .replace(/\s*\n\s*(?=\S)/g, "<br>")
    .replace(/\s*\n\s*/g, "");
}

/** Keep an edit from changing what is between the cells. */
function keepTable(tr: Transaction): Transaction | TransactionSpec[] {
  const state = tr.startState;
  const edits: { from: number; to: number; insert: string }[] = [];
  // To delete a word or up to the start of the line is meant for the cell with the cursor.
  const { main } = state.selection;
  const own = main.empty && tr.isUserEvent("delete") ? cellAt(state, main.head)?.cell : undefined;
  /** The end of the last edit that is not as it was meant. */
  let changed: number | undefined;
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const insert = inserted.toString();
    const line = state.doc.lineAt(from);
    const table = tableAt(state, from);
    if (!table) {
      const isUnder = line.number > 1 && /^[\s>]*$/.test(line.text) && lastCell(state, line.from - 1) !== undefined;
      const isText = from === to && /^[^|\s]/.test(insert);
      if (isUnder && isText) changed = to;
      // An empty line between, or the text would be a row.
      edits.push({ from, to, insert: isUnder && isText ? `\n${line.text}${insert}` : insert });
      return;
    }
    const cells = table.rows.flatMap((row) => row.cells);
    const isWithinOne = cells.some((cell) => from >= cell.from && to <= cell.textTo);
    const goesOut = from < table.from || to > state.doc.lineAt(table.to).to || (from === table.from && to >= table.to);
    if (goesOut || (isWithinOne && !/[|\n]/.test(insert))) {
      edits.push({ from, to, insert });
      return;
    }
    const touched = own ? [own] : cells.filter((cell) => cell.textTo >= from && cell.from <= to);
    touched.forEach((cell, i) => {
      const last = Math.max(cell.to, i === 0 ? Math.min(from, cell.textTo) : 0);
      const start = Math.max(cell.from, Math.min(from, last));
      const end = Math.max(start, Math.min(to, last));
      if (i === 0) changed = end;
      if (i === 0 || start < end) edits.push({ from: start, to: end, insert: i === 0 ? forCell(insert) : "" });
    });
    changed ??= to;
  });
  if (changed === undefined) return tr;
  const changes = state.changes(edits);
  return [
    {
      changes,
      selection: tr.selection && { anchor: changes.mapPos(changed, 1) },
      userEvent: tr.annotation(Transaction.userEvent),
      scrollIntoView: tr.scrollIntoView,
    },
  ];
}

/** Commands for whole lines: a row can be moved, copied and deleted, but not the header. */
function keepRows(tr: Transaction): Transaction | TransactionSpec[] {
  const { from, to, head } = tr.startState.selection.main;
  const [first, second] = [cellAt(tr.startState, from), cellAt(tr.startState, to)];
  if (!first || !second || first.table.from !== second.table.from) return tr;
  const isMove = tr.isUserEvent("move.line");
  const isUp = tr.newSelection.main.head < head;
  const isKept = isMove && (isUp ? first.row === 1 : second.row === first.table.rows.length - 1);
  return first.row < 1 || isKept ? [] : tr;
}

const guard = EditorState.transactionFilter.of((tr) => {
  if (tr.isUserEvent(byTable.userEvent)) return tr;
  if (["move.line", "input.copyline", "delete.line"].some((event) => tr.isUserEvent(event))) return keepRows(tr);
  if (tr.docChanged) return ["input", "delete", "move"].some((event) => tr.isUserEvent(event)) ? keepTable(tr) : tr;
  return tr.selection ? keepInCells(tr) : tr;
});

/** What makes the cells of tables work like cells. */
export const tableCells: Extension = [Prec.high(keys), pointer, guard];

/** Something to do with the table that the cursor is in. */
export interface TableAction {
  label: string;
  danger?: boolean;
  run: () => void;
}

/** What can be done where the cursor is, in groups. */
export function tableActions(view: EditorView): TableAction[][] {
  const place = here(view);
  if (!place) return [];
  const { table, row, column } = place;
  const { state } = view;
  const run = (change: () => Edit) => () => {
    edit(view, change());
    view.focus();
  };
  const align = (label: string, alignment: Alignment) => ({
    label,
    run: () => {
      view.dispatch({ changes: alignColumn(table, column, alignment), ...byTable });
      view.focus();
    },
  });
  const [from, to] = [state.doc.lineAt(table.from).from, state.doc.lineAt(table.to).to];
  return [
    [
      ...(row > 0 ? [{ label: "Add row above", run: run(() => addRow(state, table, row - 1)) }] : []),
      { label: "Add row below", run: run(() => addRow(state, table, row)) },
      { label: "Add column before", run: run(() => addColumn(state, table, column, row)) },
      { label: "Add column after", run: run(() => addColumn(state, table, column + 1, row)) },
    ],
    [align("Align left", "left"), align("Align center", "center"), align("Align right", "right")],
    [
      ...(row > 0 ? [{ label: "Delete row", run: run(() => removeRow(state, table, row)) }] : []),
      ...(width(table) > 1 ? [{ label: "Delete column", run: run(() => removeColumn(state, table, column, row)) }] : []),
      { label: "Delete table", danger: true, run: run(() => ({ changes: { from, to }, anchor: from })) },
    ],
  ];
}
