// The code of a Mermaid timeline, as a table of its times and what happened at each.

import type { Changed, Problem } from "./craft.ts";
import type { TimelineModel } from "./diagramModels.ts";
import {
  blockOf,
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
  placeFor,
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

const HEADER = /^(\s*timeline)(?:[ \t]+(LR|TD))?\s*$/i;
/** What happened comes after a colon with a space. One without a space is a part of the text. */
const LINE = /^(\s*)([^:]*?)\s*((?::\s(?:[^:]|:(?!\s))+)*)$/;
const EVENT = /:\s((?:[^:]|:(?!\s))+)/g;
const NEW_NAME = "New time";
const NEW_SECTION = "New section";
const SECTION_TAKEN: Problem = { problem: "There is a section with that name already." };

function read(source: string): (Sheet & { header: number }) | null {
  const { lines, header } = linesOf(source);
  const found = header < 0 ? null : HEADER.exec(lines[header]);
  if (!found) return null;
  const options = { title: "", direction: (found[2] ?? "LR").toUpperCase() };
  const rows: Row[] = [];
  let hasTitle = false;
  for (let i = header + 1; i < lines.length; i++) {
    const text = lines[i].trim();
    if (!text || /^(%%|#(?!\w+;))/.test(text) || /^acc(Title|Descr)\s*:/i.test(text)) continue;
    if (/^title\s/i.test(text)) {
      if (hasTitle) return null;
      hasTitle = true;
      options.title = decoded(text.slice(6).trim());
    } else if (/^section\s/i.test(text)) {
      const name = text.slice(8).trim();
      if (!name || name.includes(":")) return null;
      rows.push({ kind: "section", cells: [decoded(name)], first: i, last: i });
    } else {
      const [, , name, list] = LINE.exec(lines[i].trimEnd()) ?? [];
      if (list === undefined) return null;
      const events = [...list.matchAll(EVENT)].map(([, event]) => decoded(event.trim()));
      const last = rows[rows.length - 1];
      if (name) rows.push({ kind: "item", cells: [decoded(name), events.join("\n")], first: i, last: i });
      else if (last?.kind !== "item") return null;
      else {
        last.cells[1] = [last.cells[1], ...events].filter(Boolean).join("\n");
        last.last = i;
      }
    }
  }
  return { lines, options, rows, header };
}

/** A time or the name of a section, as it is written in the code. */
const nameFor = (text: string) =>
  encoded(text, /[:#]/g).replace(/^(?:%|timeline\b|title\s|section\s|acc(?:Title|Descr)\b)/i, (start) => `#${start.charCodeAt(0)};${start.slice(1)}`);
const eventFor = (text: string) => encoded(text, /:(?=\s|$)/g);

/** The lines for a time. If they were all on one line, they stay there. */
function write(indent: string, name: string, events: string[], isOneLine: boolean): string[] {
  const start = `${indent}${nameFor(name)}`;
  const [first, ...others] = events.map((event) => ` : ${eventFor(event)}`);
  if (first === undefined) return [start];
  if (isOneLine) return [[start, first, ...others].join("")];
  const under = " ".repeat(start.length);
  return [start + first, ...others.map((event) => under + event)];
}

function change(source: string, edit: SheetEdit): Changed | Problem {
  const sheet = read(source);
  if (!sheet) return ONLY_IN_CODE;
  const { lines, rows, options, header } = sheet;
  const done = (code: string, chosen?: number): Changed => ({ code, created: [], chosen: chosen === undefined ? undefined : [rowEntity(chosen)] });
  const namesOf = (kind: Row["kind"]) => rows.filter((row) => row.kind === kind).map(({ cells }) => cells[0]);
  switch (edit.type) {
    case "cell": {
      const { row, column, text } = edit;
      const { kind, cells, first, last } = rows[row];
      const indent = indentOf(lines[first]);
      const name = column === 0 ? tidy(text) : cells[0];
      if (!name) return done(source);
      let written: string[];
      if (kind === "section") {
        if (name === cells[0]) return done(source);
        // What is in both would be drawn twice.
        if (namesOf("section").includes(name)) return SECTION_TAKEN;
        written = [`${indent}section ${nameFor(name)}`];
      } else {
        const events = (column === 1 ? text : cells[1]).split("\n").map(tidy).filter(Boolean);
        if (name === cells[0] && events.join("\n") === cells[1]) return done(source);
        written = write(indent, name, events, first === last && cells[1].includes("\n"));
      }
      return done(withLines(lines, [{ from: first, to: last + 1, lines: written }]));
    }
    case "add": {
      const isSection = edit.kind === "section";
      // With sections, what is in none of them isn't drawn: the first one takes all.
      const at = isSection && namesOf("section").length === 0 ? 0 : edit.at;
      if (at === 0 && !isSection && rows[0]?.kind === "section") return change(source, { ...edit, at: 1 });
      const near = rows.find(({ kind }) => kind === edit.kind) ?? rows[0];
      const indent = near ? indentOf(lines[near.first]) : indentAfter(lines, header);
      const line = isSection ? `section ${unused(NEW_SECTION, namesOf("section"))}` : unused(NEW_NAME, namesOf("item"));
      const from = lineAt(sheet, at);
      return { code: withLines(lines, [{ from, to: from, lines: [indent + line] }]), created: [rowEntity(at)] };
    }
    case "move": {
      const at = placeFor(rows, edit.row, edit.at);
      const count = blockOf(rows, edit.row);
      if (at >= edit.row && at <= edit.row + count) return done(source);
      const code = moveRows(sheet, edit.row, count, at);
      return whole(code) ?? done(code, placeAfter(edit.row, count, at));
    }
    case "delete": {
      const from = [...edit.rows].sort((a, b) => a - b).map((row) => rows[row]);
      const code = withLines(lines, from.map(({ first, last }) => ({ from: first, to: last + 1, lines: [] })));
      return keepsOne(rows, edit.rows) ?? whole(code) ?? { ...done(code), chosen: [] };
    }
    case "option": {
      if (edit.name === "title") return done(withTitle(sheet, header, tidy(edit.text), (title) => encoded(title, /(?!)/g)));
      if (edit.text === options.direction) return done(source);
      const line = `${HEADER.exec(lines[header])![1]}${edit.text === "TD" ? " TD" : ""}`;
      return done(withLines(lines, [{ from: header, to: header + 1, lines: [line] }]));
    }
  }
}

/** With sections, what is in none of them wouldn't be drawn. */
function whole(code: string): Problem | null {
  const { rows } = read(code)!;
  const isLost = rows[0]?.kind === "item" && rows.some(({ kind }) => kind === "section");
  return isLost ? { problem: "With sections, everything has to be in one, or it isn't drawn." } : null;
}

export const TIMELINE: SheetKind = {
  type: "timeline",
  columns: [
    { name: "When", type: "text" },
    { name: "What happened", help: "One on each line (⇧↩)", type: "lines" },
  ],
  names: { item: "Time", section: "Section" },
  read,
  change,
  isUnderstood(source, model) {
    const sheet = read(source);
    const { title, direction, sections, times } = model as TimelineModel;
    if (!sheet || sheet.options.title !== title || sheet.options.direction !== direction) return false;
    let section = "";
    const own: TimelineModel["times"] = [];
    const names: string[] = [];
    for (const { kind, cells } of sheet.rows) {
      if (kind === "section") names.push((section = cells[0]));
      else own.push({ section, name: cells[0], events: cells[1] ? cells[1].split("\n") : [] });
    }
    return JSON.stringify([names, own]) === JSON.stringify([sections, times]);
  },
  restOf: (model) => (model as TimelineModel).rest,
};
