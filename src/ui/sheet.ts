// Diagrams that are put together in a table: pies, gantt charts and timelines. What a table
// is and what can be done to it is the same for all of them. How it is written in the code
// is in `pie.ts`, `gantt.ts` and `timeline.ts`.

import { classifyLines, scanLines } from "@visimer/core";

import type { Changed, Entity, Problem, Span } from "./craft.ts";

export type RowKind = "item" | "section";

/** A line of the table. A section is a heading over those that follow it. */
export interface Row {
  kind: RowKind;
  /** What stands in its columns. A section has only its name. */
  cells: string[];
  /** The lines of the code that say it. */
  first: number;
  last: number;
}

export interface Sheet {
  lines: string[];
  /** What is said once for all of it, like its title. What is only on or off is "on" or "". */
  options: Record<string, string>;
  rows: Row[];
}

export type SheetEdit =
  /** `rows` are those that the text means by "after". */
  | { type: "cell"; row: number; column: number; text: string; rows?: number[] }
  /** Before the row that is at `at` now. */
  | { type: "add"; kind: RowKind; at: number }
  | { type: "move"; row: number; at: number }
  /** A section goes without what is in it. */
  | { type: "delete"; rows: number[] }
  | { type: "option"; name: string; text: string };

export interface Column {
  name: string;
  /** Shown while nothing is in it. */
  hint?: string;
  /** What can be written there. */
  help?: string;
  /** "lines" is for several, one under the other. "choice" can't be written in. */
  type: "text" | "number" | "lines" | "choice";
  /** It has a list to choose from (`optionsOf`). */
  isListed?: boolean;
}

/** Something to choose for a cell, or a list of more. */
export interface Option {
  label: string;
  isOn?: boolean;
  edit?: SheetEdit;
  items?: Option[];
}

/** One kind of diagram that is a table. */
export interface SheetKind {
  /** As Mermaid calls it. */
  type: string;
  columns: Column[];
  /** What a row is called. */
  names: { item: string; section?: string };
  read(source: string): Sheet | null;
  /** What can be chosen in a cell. `model` is what Mermaid has read. */
  optionsOf?(source: string, model: unknown, row: number, column: number): Option[];
  /** What is shown for the text of a cell, if not the text. */
  shown?(column: number, text: string): string;
  change(source: string, edit: SheetEdit): Changed | Problem;
  /** Whether Mermaid, which has read `model`, sees the same in `source`. */
  isUnderstood(source: string, model: unknown): boolean;
  /** What Mermaid has read that isn't in the table, to see that it stays. */
  restOf(model: unknown): unknown;
}

export const ONLY_IN_CODE: Problem = { problem: "This can only be changed in the code." };

export const rowEntity = (index: number): Entity => `row:${index}`;
export const rowIndex = (entity: Entity) => Number(entity.slice(4));

/** Whether `edit` changed only what it says: Mermaid sees what is in the table now, and the
 * rest is as it was. */
export function isAsMeant(kind: SheetKind, source: string, edit: SheetEdit, before: unknown, after: unknown): boolean {
  const changed = kind.change(source, edit);
  return (
    "code" in changed &&
    kind.isUnderstood(changed.code, after) &&
    JSON.stringify(kind.restOf(before)) === JSON.stringify(kind.restOf(after))
  );
}

// --- Texts -------------------------------------------------------------------

/** What Mermaid makes of its "#58;" and the like. */
export function decoded(text: string): string {
  const named: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", nbsp: "\u00a0", colon: ":", semi: ";", num: "#" };
  return text.replace(/#(\w+);/g, (sign, name: string) => {
    if (/^\d+$/.test(name)) return Number(name) <= 0x10ffff ? String.fromCodePoint(Number(name)) : sign;
    return named[name] ?? sign;
  });
}

/** `text` with the signs that `pattern` finds written so that they mean nothing. */
export function encoded(text: string, pattern: RegExp): string {
  return text
    .replace(/#(?=\w+;)/g, "\u0000") // it would be one of those signs
    .replace(pattern, (signs) => [...signs].map((sign) => (sign === "\u0000" ? sign : `#${sign.codePointAt(0)};`)).join(""))
    .replaceAll("\u0000", "#35;");
}

/** On one line, without spaces around it. */
export const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** `name`, with a number if there is one already. */
export function unused(name: string, taken: string[]): string {
  let next = name;
  for (let i = 2; taken.includes(next); i++) next = `${name} ${i}`;
  return next;
}

// --- Lines -------------------------------------------------------------------

/** The lines of a diagram, and which one says what kind it is. */
export function linesOf(source: string): { lines: string[]; header: number } {
  const scanned = scanLines(source);
  return { lines: scanned.map(({ text }) => text), header: classifyLines(scanned).headerIndex };
}

export const indentOf = (line: string) => /^\s*/.exec(line)![0];

/** How far in new lines are that belong to the whole diagram. */
export function indentAfter(lines: string[], header: number): string {
  const next = lines.slice(header + 1).find((line) => line.trim() && !line.trim().startsWith("%%"));
  return next !== undefined ? indentOf(next) : `${indentOf(lines[header])}  `;
}

/** `lines` with some of them replaced, given from the first to the last. */
export function withLines(lines: string[], changes: { from: number; to: number; lines: string[] }[]): string {
  const next = [...lines];
  for (const { from, to, lines } of [...changes].reverse()) next.splice(from, to - from, ...lines);
  return next.join("\n");
}

/** Where the lines of a new row start that is to be at `at`. */
export function lineAt({ lines, rows }: Pick<Sheet, "lines" | "rows">, at: number): number {
  if (at > 0) return rows[at - 1].last + 1;
  if (rows.length > 0) return rows[0].first;
  let end = lines.length;
  while (end > 1 && !lines[end - 1].trim()) end--;
  return end;
}

/** Put the lines of some rows, which are one after the other, before the row at `at`. */
export function moveRows(sheet: Pick<Sheet, "lines" | "rows">, from: number, count: number, at: number): string {
  const { lines, rows } = sheet;
  const target = lineAt(sheet, at);
  const own = new Set<number>();
  for (const { first, last } of rows.slice(from, from + count)) for (let i = first; i <= last; i++) own.add(i);
  const block = lines.filter((_, i) => own.has(i));
  const rest = (start: number, end: number) => lines.slice(start, end).filter((_, i) => !own.has(start + i));
  return [...rest(0, target), ...block, ...rest(target, lines.length)].join("\n");
}

/** How many rows go with this one when it is moved: a section has those under it. */
export function blockOf(rows: Pick<Row, "kind">[], index: number): number {
  let end = index + 1;
  if (rows[index].kind === "section") while (end < rows.length && rows[end].kind === "item") end++;
  return end - index;
}

/** Where a row goes that is dropped at `at`. A section isn't put into another one. */
export function placeFor(rows: Pick<Row, "kind">[], index: number, at: number): number {
  if (rows[index].kind === "item") return at;
  const isBorder = (i: number) => i === 0 || i >= rows.length || rows[i].kind === "section";
  for (let step = 0; ; step++) {
    if (isBorder(at - step)) return Math.max(0, at - step);
    if (isBorder(at + step)) return at + step;
  }
}

/** Where a row goes that is moved one up or down. Null if there is nothing any more. */
export function stepOf(rows: Pick<Row, "kind">[], index: number, isUp: boolean): number | null {
  const isSection = rows[index].kind === "section";
  if (isUp) {
    let at = index - 1;
    if (isSection) while (at > 0 && rows[at].kind === "item") at--;
    return at < 0 ? null : at;
  }
  const end = index + blockOf(rows, index);
  if (end >= rows.length) return null;
  return isSection ? end + blockOf(rows, end) : end + 1;
}

/** Where a row is after it was moved. */
export const placeAfter = (index: number, count: number, at: number) => (at > index ? at - count : at);

/** The line of the code with an option like the title, with another text in it. */
export function withTitle({ lines, options }: Sheet, header: number, text: string, write: (title: string) => string): string {
  const line = lines.findIndex((line, i) => i > header && /^\s*title(\s|$)/i.test(line));
  const written = text && `${line < 0 ? indentAfter(lines, header) : indentOf(lines[line])}title ${write(text)}`;
  if (text === options.title) return lines.join("\n");
  if (line < 0) return withLines(lines, [{ from: header + 1, to: header + 1, lines: [written] }]);
  return withLines(lines, [{ from: line, to: line + 1, lines: written ? [written] : [] }]);
}

export function rowSpan({ lines, rows }: Sheet, index: number): Span {
  const { first, last } = rows[index];
  const startOf = (line: number) => lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0);
  return { start: startOf(first) + indentOf(lines[first]).length, end: startOf(last) + lines[last].length };
}

export function rowAt({ lines, rows }: Sheet, offset: number): number | null {
  let line = 0;
  for (let end = lines[0].length; end < offset && line < lines.length - 1; end += lines[line].length + 1) line++;
  const index = rows.findIndex(({ first, last }) => line >= first && line <= last);
  return index < 0 ? null : index;
}

/** Why some rows can't be taken away, if so. */
export function keepsOne(rows: Pick<Row, "kind">[], deleted: number[]): Problem | null {
  const isLeft = rows.some(({ kind }, i) => kind === "item" && !deleted.includes(i));
  return isLeft ? null : { problem: "The last one has to stay." };
}
