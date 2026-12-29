// Where the cells of a Markdown table are in the text, and the changes that add, remove
// and align rows and columns.

import { syntaxTree } from "@codemirror/language";
import type { ChangeSpec, EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type Alignment = "left" | "center" | "right" | "";

export interface Cell {
  /** What is written in it. */
  from: number;
  to: number;
  /** All of the text between the `|` before and after it. */
  textFrom: number;
  textTo: number;
  /** The same with the `|` before it, and for the last cell to the end of the line. */
  start: number;
  end: number;
}

export interface Row {
  from: number;
  to: number;
  cells: Cell[];
}

/** A table: `rows` starts with the header, `rule` is the line under that. */
export interface Table {
  from: number;
  to: number;
  rows: Row[];
  rule: Row;
}

/** Take apart a row whose text starts at `from`. */
export function readRow(text: string, from: number): Row {
  const pipes: number[] = [];
  let isEscaped = false;
  for (let at = 0; at < text.length; at++) {
    if (text[at] === "|" && !isEscaped) pipes.push(at);
    isEscaped = text[at] === "\\" && !isEscaped;
  }
  // The parts of the text that are cells, with the `|` they start with.
  const starts = text.slice(0, pipes[0]).trim() ? [0, ...pipes] : [...pipes];
  const last = pipes[pipes.length - 1];
  const isClosed = starts.length > 1 && !text.slice(last + 1).trim();
  if (isClosed) starts.pop();

  const cells = starts.map((start, index) => {
    const isLast = index === starts.length - 1;
    const end = isLast ? text.length : starts[index + 1];
    const textEnd = isLast && isClosed ? last : end;
    const textStart = start + (text[start] === "|" ? 1 : 0);
    const inner = text.slice(textStart, textEnd);
    const words = inner.trim();
    const at = from + textStart + (words ? inner.indexOf(words) : Math.min(1, inner.length));
    const [textFrom, textTo] = [from + textStart, from + textEnd];
    return { from: at, to: at + words.length, textFrom, textTo, start: from + start, end: from + end };
  });
  return { from, to: from + text.length, cells };
}

/** The row that a line of a table has, without the marks of a list or quote before it. */
export function rowOf(state: EditorState, node: SyntaxNode): Row {
  return readRow(state.sliceDoc(node.from, state.doc.lineAt(node.from).to), node.from);
}

function read(state: EditorState, node: SyntaxNode): Table | null {
  const header = node.getChild("TableHeader");
  const rule = node.getChild("TableDelimiter");
  if (!header || !rule) return null;
  const rows = [header, ...node.getChildren("TableRow")].map((row) => rowOf(state, row));
  return { from: node.from, to: node.to, rows, rule: rowOf(state, rule) };
}

/** The table that `pos` is in, or next to in its line. */
export function tableAt(state: EditorState, pos: number): Table | null {
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name !== "Table") continue;
      const last = state.doc.lineAt(node.to);
      if (pos >= state.doc.lineAt(node.from).from && pos <= last.to) return read(state, node);
    }
  }
  // After the last `|` only space can follow, which the table isn't said to have.
  const { from, to, text } = state.doc.lineAt(pos);
  const end = from + text.trimEnd().length;
  return end < pos && pos <= to && end > from ? tableAt(state, end) : null;
}

export interface Place {
  table: Table;
  /** -1 for the line under the header. */
  row: number;
  column: number;
  cell: Cell;
}

/** The cell that `pos` is in or closest to. */
export function cellAt(state: EditorState, pos: number): Place | null {
  const table = tableAt(state, pos);
  if (!table) return null;
  const line = state.doc.lineAt(pos);
  const isHere = (row: Row) => row.from >= line.from && row.from <= line.to;
  const index = table.rows.findIndex(isHere);
  const row = table.rows[index] ?? table.rule;
  if (!isHere(row) || row.cells.length === 0) return null;
  const distance = ({ from, to }: Cell) => Math.max(from - pos, pos - to, 0);
  let column = 0;
  row.cells.forEach((cell, i) => {
    if (distance(cell) < distance(row.cells[column])) column = i;
  });
  return { table, row: index, column, cell: row.cells[column] };
}

export function alignments({ rule }: Pick<Table, "rule">, state: EditorState): Alignment[] {
  return rule.cells.map(({ from, to }) => {
    const text = state.sliceDoc(from, to);
    if (text.endsWith(":")) return text.startsWith(":") ? "center" : "right";
    return text.startsWith(":") ? "left" : "";
  });
}

/** How many columns a table has. */
export function width({ rows }: Table): number {
  return rows[0].cells.length;
}

/** An empty row. Its first cell is 2 characters after its start. */
export function emptyRow(columns: number): string {
  return `|${"  |".repeat(columns)}`;
}

/** What is before each line of the table: the marks of a quote, the indent of a list. */
function prefix(state: EditorState, { rule }: Table): string {
  return state.sliceDoc(state.doc.lineAt(rule.from).from, rule.from);
}

export interface Edit {
  changes: ChangeSpec;
  /** Where the cursor goes, in the changed text. */
  anchor: number;
}

/** Add an empty row under the one with this index, which can be the header's (0). */
export function addRow(state: EditorState, table: Table, index: number): Edit {
  const after = index === 0 ? table.rule : table.rows[index];
  const before = `\n${prefix(state, table)}`;
  return {
    changes: { from: after.to, insert: before + emptyRow(width(table)) },
    anchor: after.to + before.length + 2,
  };
}

/** Remove a row, but not the header. */
export function removeRow(state: EditorState, table: Table, index: number): Edit {
  const line = state.doc.lineAt(table.rows[index].from);
  const above = table.rows[index - 1].cells[0];
  return { changes: { from: line.from - 1, to: line.to }, anchor: above?.to ?? line.from - 1 };
}

/** Change which columns each line has. `change` gets the texts between the `|` of a line,
 * and the one for the line under the header is for `rule`. The cursor goes to the cell
 * in `row` and `column` of the new table. */
function changeColumns(
  state: EditorState,
  table: Table,
  change: (texts: string[], isRule: boolean) => void,
  row: number,
  column: number,
): Edit {
  const changes: { from: number; to: number; insert: string }[] = [];
  let anchor = table.from;
  let shift = 0;
  for (const line of [table.rows[0], table.rule, ...table.rows.slice(1)]) {
    const texts = line.cells.map(({ textFrom, textTo }) => state.sliceDoc(textFrom, textTo));
    change(texts, line === table.rule);
    const insert = `|${texts.join("|")}|`;
    changes.push({ from: line.from, to: line.to, insert });
    if (line === table.rows[row]) {
      const { cells } = readRow(insert, line.from + shift);
      anchor = cells[Math.min(column, cells.length - 1)]?.from ?? line.from + shift;
    }
    shift += insert.length - (line.to - line.from);
  }
  return { changes, anchor };
}

/** Add an empty column so that it has this index. */
export function addColumn(state: EditorState, table: Table, index: number, row: number): Edit {
  const add = (texts: string[], isRule: boolean) => {
    while (texts.length < index) texts.push(isRule ? " --- " : "  ");
    texts.splice(index, 0, isRule ? " --- " : "  ");
  };
  return changeColumns(state, table, add, row, index);
}

/** Remove the column with this index, unless it's the only one. */
export function removeColumn(state: EditorState, table: Table, index: number, row: number): Edit {
  const remove = (texts: string[]) => {
    if (texts.length > 1) texts.splice(index, 1);
  };
  return changeColumns(state, table, remove, row, Math.max(index - 1, 0));
}

const RULES: Record<Alignment, string> = { left: ":---", center: ":---:", right: "---:", "": "---" };

export function alignColumn(table: Table, index: number, alignment: Alignment): ChangeSpec {
  const cell = table.rule.cells[index];
  return cell ? { from: cell.from, to: cell.to, insert: RULES[alignment] } : [];
}
