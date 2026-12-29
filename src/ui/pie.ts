// The code of a Mermaid pie chart, as a table of its parts.

import type { Changed, Problem } from "./craft.ts";
import type { PieModel } from "./diagramModels.ts";
import {
  decoded,
  encoded,
  indentAfter,
  indentOf,
  keepsOne,
  lineAt,
  linesOf,
  moveRows,
  ONLY_IN_CODE,
  placeAfter,
  rowEntity,
  type Row,
  type Sheet,
  type SheetEdit,
  type SheetKind,
  tidy,
  unused,
  withLines,
  withTitle,
} from "./sheet.ts";

const HEADER = /^(\s*pie)(\s+showData)?(?:(\s+title\s+)(.*?))?\s*$/;
const PART = /^(\s*)"((?:[^"\\]|\\.)*)"(\s*:\s*)(-?\d+(?:\.\d+)?)(\s*(?:%%.*)?)$/;
const NEW_NAME = "New part";
const NEW_VALUE = "10";

function read(source: string): (Sheet & { header: number }) | null {
  const { lines, header } = linesOf(source);
  const [, , showData, , title] = (header >= 0 && HEADER.exec(lines[header])) || [];
  if (header < 0 || !HEADER.test(lines[header])) return null;
  const options = { title: decoded(title ?? ""), showData: showData ? "on" : "" };
  const rows: Row[] = [];
  for (let i = header + 1; i < lines.length; i++) {
    const text = lines[i].trim();
    if (!text || text.startsWith("%%") || /^acc(Title|Descr)\s*:/.test(text)) continue;
    const [, , name, , value] = PART.exec(lines[i]) ?? [];
    if (name !== undefined) rows.push({ kind: "item", cells: [decoded(name).trim(), value], first: i, last: i });
    else if (/^title(\s|$)/.test(text) && !options.title) options.title = decoded(text.slice(5).trim());
    else return null;
  }
  return { lines, options, rows, header };
}

const nameFor = (text: string) => encoded(text, /["\\]/g);

/** A number as Mermaid takes it, or what is wrong with it. */
function valueFor(text: string): string | Problem {
  const number = text.replace(/[\s\u00a0%]/g, "").replace(",", ".");
  if (/^[-\u2212]/.test(number)) return { problem: "A part can't be less than nothing." };
  if (!/^(\d{1,15}(\.\d*)?|\.\d+)$/.test(number)) return { problem: "Write a number here, like 45 or 12.5." };
  return /^(0|[1-9]\d*)(\.\d+)?$/.test(number) ? number : String(Number(number));
}

function change(source: string, edit: SheetEdit): Changed | Problem {
  const sheet = read(source);
  if (!sheet) return ONLY_IN_CODE;
  const { lines, rows, options, header } = sheet;
  const names = rows.map(({ cells }) => cells[0]);
  const done = (code: string, chosen?: number): Changed => ({ code, created: [], chosen: chosen === undefined ? undefined : [rowEntity(chosen)] });
  switch (edit.type) {
    case "cell": {
      const { row, column, text } = edit;
      const { first, cells } = rows[row];
      const [, indent, name, colon, value, end] = PART.exec(lines[first])!;
      let line: string;
      if (column === 0) {
        const next = tidy(text);
        if (!next || next === cells[0]) return done(source);
        // Mermaid would leave out the second one.
        if (names.some((other, i) => i !== row && other === next)) return { problem: "There is a part with that name already." };
        line = `${indent}"${nameFor(next)}"${colon}${value}${end}`;
      } else {
        if (!text.trim()) return done(source);
        const next = valueFor(text);
        if (typeof next !== "string") return next;
        line = `${indent}"${name}"${colon}${next}${end}`;
      }
      return done(withLines(lines, [{ from: first, to: first + 1, lines: [line] }]));
    }
    case "add": {
      const at = lineAt(sheet, edit.at);
      const indent = rows.length > 0 ? indentOf(lines[rows[0].first]) : indentAfter(lines, header);
      const line = `${indent}"${unused(NEW_NAME, names)}" : ${NEW_VALUE}`;
      return { code: withLines(lines, [{ from: at, to: at, lines: [line] }]), created: [rowEntity(edit.at)] };
    }
    case "move":
      return done(moveRows(sheet, edit.row, 1, edit.at), placeAfter(edit.row, 1, edit.at));
    case "delete": {
      const problem = keepsOne(rows, edit.rows);
      const from = [...edit.rows].sort((a, b) => a - b).map((row) => rows[row].first);
      return problem ?? { ...done(withLines(lines, from.map((from) => ({ from, to: from + 1, lines: [] })))), chosen: [] };
    }
    case "option": {
      const [, pie, showData = "", word, title] = HEADER.exec(lines[header])!;
      const text = tidy(edit.text);
      const own = word ? `${word}${title}` : "";
      const withHeader = (line: string) => done(withLines(lines, [{ from: header, to: header + 1, lines: [line] }]));
      if (edit.name === "showData") return withHeader(`${pie}${text ? showData || " showData" : ""}${own}`);
      if (text === options.title) return done(source);
      if (word) return withHeader(`${pie}${showData}${text && `${word}${titleFor(text)}`}`);
      return done(withTitle(sheet, header, text, titleFor));
    }
  }
}

const titleFor = (text: string) => encoded(text, /%(?=%)/g);

export const PIE: SheetKind = {
  type: "pie",
  columns: [
    { name: "Part", type: "text" },
    { name: "Value", type: "number" },
  ],
  names: { item: "Part" },
  read,
  change,
  isUnderstood(source, model) {
    const sheet = read(source);
    const { title, showData, parts } = model as PieModel;
    return (
      sheet !== null &&
      sheet.options.title === title &&
      (sheet.options.showData === "on") === showData &&
      sheet.rows.length === parts.length &&
      sheet.rows.every(({ cells }, i) => cells[0] === parts[i][0] && Number(cells[1]) === parts[i][1])
    );
  },
  restOf: (model) => (model as PieModel).rest,
};
