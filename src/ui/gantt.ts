// The code of a Mermaid gantt chart, as a table of its tasks.
//
// In the code a task starts on a date, after others that are called by a name of their own,
// or, if it says nothing, after the one above it. In the table nobody has to know of those
// names: they are given when they are needed.

import type { Changed, Problem } from "./craft.ts";
import { type GanttModel, type Tag, TAGS } from "./diagramModels.ts";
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
  type Option,
  placeFor,
  rowEntity,
  type RowKind,
  type Sheet,
  type SheetEdit,
  type SheetKind,
  tidy,
  unused,
  withLines,
  withTitle,
} from "./sheet.ts";

export const NAME = 0;
export const START = 1;
export const LENGTH = 2;
export const STATE = 3;

type Start =
  /** After the one above it, or, as the first one, never. `isNamed` if the code says so. */
  | { type: "above"; isNamed: boolean }
  | { type: "date"; text: string }
  | { type: "after"; tasks: Task[] };
type Length = { type: "text"; text: string } | { type: "until"; tasks: Task[] };

interface Task {
  kind: "item";
  name: string;
  tags: Tag[];
  /** What the others call it. */
  id: string;
  start: Start;
  length: Length;
  line: number;
}
interface Section {
  kind: "section";
  name: string;
  line: number;
}
type Entry = Task | Section;

interface Gantt {
  lines: string[];
  header: number;
  title: string;
  /** How dates are written. */
  format: string;
  /** The line that says which days don't count. */
  excludes: { line: number; days: string[] } | null;
  entries: Entry[];
}

const SETTING =
  /^(?:dateFormat|axisFormat|tickInterval|excludes|includes|todayMarker|weekday|weekend|inclusiveEndDates|topAxis|accTitle|accDescr|accDescription|click)\b/i;
const TASK = /^(\s*)([^:]+?)(\s*:)([^#;]*)$/;
const LENGTH_TEXT = /^(\d+(?:\.\d+)?)(ms|[Mdhmswy])$/;
const NEW_NAME = "New task";
const NEW_SECTION = "New section";

const isTask = (entry: Entry): entry is Task => entry.kind === "item";
const tasksOf = (entries: Entry[]) => entries.filter(isTask);

// --- Reading -----------------------------------------------------------------

/** What is written after the colon of a task. */
function readData(text: string): { tags: Tag[]; id: string; start: string; length: string } | null {
  const parts = text.split(",").map((part) => part.trim());
  const tags: Tag[] = [];
  while (TAGS.includes(parts[0] as Tag)) tags.push(parts.shift() as Tag);
  if (parts.length < 1 || parts.length > 3 || parts.some((part) => !part)) return null;
  const length = parts.pop()!;
  return { tags, id: parts.length === 2 ? parts[0] : "", start: parts[parts.length - 1] ?? "", length };
}

export function readGantt(source: string): Gantt | null {
  const { lines, header } = linesOf(source);
  if (header < 0 || !/^\s*gantt\s*$/i.test(lines[header])) return null;
  const gantt: Gantt = { lines, header, title: "", format: "", excludes: null, entries: [] };
  let hasTitle = false;
  const raw = new Map<Task, { start: string; length: string }>();
  for (let i = header + 1; i < lines.length; i++) {
    const text = lines[i].trim();
    if (!text || text.startsWith("%%")) continue;
    if (SETTING.test(text)) {
      if (/^accDescr\s*\{/i.test(text)) return null; // goes on in the next lines
      const [, word, value] = /^(\w+)\s*(.*)$/.exec(text)!;
      if (/^dateFormat$/i.test(word)) gantt.format = value.trim();
      if (/^excludes$/i.test(word)) gantt.excludes = { line: i, days: value.toLowerCase().split(/[\s,]+/).filter(Boolean) };
    } else if (/^title\s/i.test(text)) {
      if (hasTitle) return null;
      hasTitle = true;
      gantt.title = decoded(text.slice(6).trim());
    } else if (/^section\s/i.test(text)) {
      gantt.entries.push({ kind: "section", name: decoded(text.slice(8).trim()), line: i });
    } else {
      const [, , name, , data] = TASK.exec(hidden(lines[i])) ?? [];
      const read = data === undefined ? null : readData(data);
      if (!read) return null;
      const { tags, id, start, length } = read;
      const task: Task = {
        kind: "item",
        name: decoded(name.replaceAll(HIDDEN, "#")),
        tags,
        id,
        start: { type: "above", isNamed: false },
        length: { type: "text", text: length },
        line: i,
      };
      raw.set(task, { start, length });
      gantt.entries.push(task);
    }
  }
  // Now that all of them are there, find those that are meant.
  const tasks = tasksOf(gantt.entries);
  const ids = new Map(tasks.filter(({ id }) => id).map((task) => [task.id, task]));
  if (ids.size < tasks.filter(({ id }) => id).length) return null;
  const meant = (text: string, word: string): Task[] | null | undefined => {
    const list = new RegExp(`^${word}\\s+([\\w\\- ]+)$`).exec(text)?.[1];
    const found = list?.trim().split(/\s+/).map((id) => ids.get(id));
    return found && (found.every((task) => task !== undefined) ? (found as Task[]) : null);
  };
  for (const [i, task] of tasks.entries()) {
    const { start, length } = raw.get(task)!;
    const after = meant(start, "after");
    const until = meant(length, "until");
    if (after === null || until === null || (!start && i === 0)) return null;
    if (after) task.start = after.length === 1 && after[0] === tasks[i - 1] ? { type: "above", isNamed: true } : { type: "after", tasks: after };
    else if (start) task.start = { type: "date", text: start };
    if (until) task.length = { type: "until", tasks: until };
  }
  return gantt;
}

/** In a name, a sign like "#58;" isn't the end of it. */
const HIDDEN = "\u0001";
const hidden = (line: string) => line.replace(/#(?=\w+;)/g, HIDDEN);

const UNITS: Record<string, string> = { ms: "millisecond", s: "second", m: "minute", h: "hour", d: "day", w: "week", M: "month", y: "year" };

/** How long, in words. */
export function lengthInWords(text: string): string {
  const [, count, unit] = LENGTH_TEXT.exec(text) ?? [];
  return unit ? `${count} ${UNITS[unit]}${count === "1" ? "" : "s"}` : text;
}

const list = (tasks: Task[]) => tasks.map(({ name }) => name).join(", ");

function cellsOf(entry: Entry): string[] {
  if (entry.kind === "section") return [entry.name];
  const { name, start, length, tags } = entry;
  return [
    name,
    start.type === "above" ? "" : start.type === "date" ? start.text : `after ${list(start.tasks)}`,
    length.type === "until" ? `until ${list(length.tasks)}` : lengthInWords(length.text),
    tags.join(" "),
  ];
}

export interface GanttSheet extends Sheet {
  /** How dates are written, and whether that is as the calendar of the system takes them. */
  format: string;
  isPlain: boolean;
}

function read(source: string): GanttSheet | null {
  const gantt = readGantt(source);
  if (!gantt) return null;
  const { lines, title, format, excludes, entries } = gantt;
  return {
    lines,
    options: { title, weekends: excludes?.days.includes("weekends") ? "on" : "" },
    rows: entries.map((entry) => ({ kind: entry.kind, cells: cellsOf(entry), first: entry.line, last: entry.line })),
    format,
    isPlain: isPlain(format),
  };
}

const isPlain = (format: string) => !format || format === "YYYY-MM-DD";

const TAG_NAMES: Record<Tag, string> = { active: "Active", done: "Done", crit: "Critical", milestone: "Milestone", vert: "Vertical line" };
/** One that is done isn't being worked on. */
const OPPOSITE: Partial<Record<Tag, Tag>> = { active: "done", done: "active" };

/** The lists of the cells for the start and the state of a task. */
function optionsOf(source: string, model: unknown, row: number, column: number): Option[] {
  const { entries, format } = readGantt(source)!;
  const entry = entries[row];
  if (!isTask(entry)) return [];
  const { start, tags } = entry;
  const cell = (text: string, rows?: number[]): SheetEdit => ({ type: "cell", row, column, text, rows });
  if (column === STATE) {
    return TAGS.map((tag) => {
      const isOn = tags.includes(tag);
      const next = isOn ? tags.filter((other) => other !== tag) : [...tags.filter((other) => other !== OPPOSITE[tag]), tag];
      return { label: TAG_NAMES[tag], isOn, edit: cell(next.join(" ")) };
    });
  }
  if (column !== START) return [];
  const tasks = tasksOf(entries);
  const index = tasks.indexOf(entry);
  const date = start.type === "date" ? start.text : dateText((model as GanttModel).tasks[index].start, format);
  const others = tasks
    .filter((task) => task !== entry)
    .map((task): Option => ({ label: task.name, isOn: start.type === "after" && start.tasks.includes(task), edit: cell("after", [entries.indexOf(task)]) }))
    .filter(({ edit }) => !("problem" in change(source, edit!)));
  return [
    ...(index > 0 ? [{ label: "After the one above", isOn: start.type === "above", edit: cell("") }] : []),
    ...(date ? [{ label: "On a date", isOn: start.type === "date", edit: cell(date) }] : []),
    ...(others.length > 0 ? [{ label: "After", items: others }] : []),
  ];
}

// --- What is written in a cell -----------------------------------------------

const two = (number: number) => String(number).padStart(2, "0");

/** A date as it is in the code, or null. "4.1.2027" and "4.1." are taken too. */
export function dateFor(text: string, format: string, year: number): string | null {
  const plain = text.trim();
  if (!isPlain(format)) return isLike(plain, format) ? plain : null;
  const [, y, m, d] = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})\.?$/.exec(plain) ?? [];
  const [, day, month, own] = /^(\d{1,2})\.\s*(\d{1,2})\.?\s*(\d{4})?\.?$/.exec(plain) ?? [];
  const parts = y ? [y, m, d] : day ? [own ?? year, month, day] : null;
  if (!parts) return null;
  const [years, months, days] = parts.map(Number);
  const date = new Date(Date.UTC(years, months - 1, days));
  if (date.getUTCMonth() !== months - 1 || date.getUTCDate() !== days) return null;
  return `${years}-${two(months)}-${two(days)}`;
}

/** A time as it is written in this format. Null if there is more in it than is known here. */
export function dateText(time: number, format: string): string | null {
  const date = new Date(time);
  const parts: Record<string, string> = {
    YYYY: String(date.getFullYear()),
    MM: two(date.getMonth() + 1),
    DD: two(date.getDate()),
    HH: two(date.getHours()),
    mm: two(date.getMinutes()),
    ss: two(date.getSeconds()),
    M: String(date.getMonth() + 1),
    D: String(date.getDate()),
    H: String(date.getHours()),
  };
  const text = (format || "YYYY-MM-DD").replace(/[A-Za-z]+/g, (word) => parts[word] ?? word);
  return /[A-Za-z]/.test(text) ? null : text;
}

/** Whether a text can be a date in this format. */
function isLike(text: string, format: string): boolean {
  const parts: Record<string, string> = { YYYY: "\\d{4}", YY: "\\d\\d", MM: "\\d\\d", DD: "\\d\\d", HH: "\\d\\d", hh: "\\d\\d", mm: "\\d\\d", ss: "\\d\\d", M: "\\d\\d?", D: "\\d\\d?", H: "\\d\\d?", h: "\\d\\d?", X: "\\d+", x: "\\d+" };
  const pattern = format.replace(/YYYY|YY|MM|DD|HH|hh|mm|ss|[MDHhXx]|[^\w\s]/g, (part) => parts[part] ?? `\\${part}`);
  return /[A-Za-z]{2}/.test(pattern.replace(/\\d/g, "")) ? !/[,:#;]/.test(text.replace(/\d:\d/g, "")) : new RegExp(`^${pattern}$`).test(text);
}

/** "3 days", "3" or "3d" as it is in the code, or null. */
export function lengthFor(text: string, old = "d"): string | null {
  const [, count, word] = /^(\d+(?:[.,]\d+)?)\s*([a-z]*)\.?$/i.exec(text.trim()) ?? [];
  if (count === undefined) return null;
  const number = String(Number(count.replace(",", ".")));
  if (!word) return number + old;
  if (word in UNITS) return number + word;
  const units: [RegExp, string][] = [[/^(ms|milli)/i, "ms"], [/^mi/i, "m"], [/^m/i, "M"], [/^s/i, "s"], [/^h/i, "h"], [/^d/i, "d"], [/^w/i, "w"], [/^y/i, "y"]];
  const unit = units.find(([pattern]) => pattern.test(word))?.[1];
  return unit ? number + unit : null;
}

// --- Changing ----------------------------------------------------------------

const nameFor = (text: string) =>
  encoded(text, /:|%(?=%)/g).replace(
    /^(?:\d(?=\d{3}-\d\d-\d\d\b)|["%]|(?:gantt|click|href|call|title|section|dateFormat|axisFormat|tickInterval|excludes|includes|todayMarker|weekday|weekend|inclusiveEndDates|topAxis|acc(?:Title|Descr|Description))\b)/i,
    (start) => `#${start.charCodeAt(0)};${start.slice(1)}`,
  );

const NO_TASK = (name: string): Problem => ({ problem: `There is no task called “${name}”.` });

/** The tasks that a text like "after One, Two" means. */
function named(tasks: Task[], text: string): Task[] | Problem {
  const found: Task[] = [];
  const same = (name: string) => tasks.find((task) => task.name.toLowerCase() === name.toLowerCase());
  const whole = same(tidy(text));
  if (whole) return [whole];
  for (const name of text.split(",").map(tidy).filter(Boolean)) {
    const task = same(name);
    if (!task) return NO_TASK(name);
    if (!found.includes(task)) found.push(task);
  }
  return found.length > 0 ? found : NO_TASK("");
}

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

/** A new task takes as long as the one above it. */
function lengthLike(gantt: Gantt, before: Task | undefined): Length {
  const text = before?.length.type === "text" ? before.length.text : "";
  if (LENGTH_TEXT.test(text) && Number.parseFloat(text) > 0) return { type: "text", text };
  return { type: "text", text: isPlain(gantt.format) || /D/.test(gantt.format) ? "1d" : "1h" };
}

/** After which ones a task comes, whatever way it says so. */
function waitsFor(tasks: Task[], task: Task): Task[] {
  const { start, length } = task;
  const before = tasks[tasks.indexOf(task) - 1];
  return [...(start.type === "above" ? (before ? [before] : []) : start.type === "after" ? start.tasks : []), ...(length.type === "until" ? length.tasks : [])];
}

function isCircle(tasks: Task[]): boolean {
  const known = new Map<Task, boolean>(); // false while it is being looked at
  const isIn = (task: Task): boolean => {
    if (known.has(task)) return !known.get(task);
    known.set(task, false);
    if (waitsFor(tasks, task).some(isIn)) return true;
    known.set(task, true);
    return false;
  };
  return tasks.some(isIn);
}

/** The first task has none above it, so it needs a day of its own. */
function giveFirstStart(gantt: Gantt, entries: Entry[], old: Start | undefined): void {
  const [first] = tasksOf(entries);
  if (first?.start.type !== "above") return;
  const next = tasksOf(entries).find(({ start }) => start.type === "date")?.start;
  const start = old && old.type !== "above" && !(old.type === "after" && old.tasks.includes(first)) ? old : next;
  first.start = start ?? { type: "date", text: isPlain(gantt.format) ? today() : "" };
}

/** The code with the entries as they are now. `lines` already has a line for each. */
function written(lines: string[], entries: Entry[]): string {
  const tasks = tasksOf(entries);
  const next = [...lines];
  // Who has to have a name for the others.
  const needed = new Set(tasks.filter(({ id }) => id));
  for (const { start, length } of tasks) {
    if (start.type === "after") for (const task of start.tasks) needed.add(task);
    if (length.type === "until") for (const task of length.tasks) needed.add(task);
  }
  // One with a name has to say when it starts, and then the one above needs a name too.
  for (let i = tasks.length - 1; i > 0; i--) {
    const { start } = tasks[i];
    if (start.type === "above" && (start.isNamed || needed.has(tasks[i]))) needed.add(tasks[i - 1]);
  }
  const ids = new Set(tasks.map(({ id }) => id).filter(Boolean));
  for (const task of tasks) {
    if (!needed.has(task) || task.id) continue;
    let number = 1;
    while (ids.has(`t${number}`)) number++;
    task.id = `t${number}`;
    ids.add(task.id);
  }
  const idsOf = (tasks: Task[]) => tasks.map(({ id }) => id).join(" ");
  for (const [i, task] of tasks.entries()) {
    const { start, length, tags, id, line, name } = task;
    const isNamed = start.type === "above" && (start.isNamed || needed.has(task));
    const own = {
      tags,
      id,
      start: isNamed ? `after ${tasks[i - 1].id}` : start.type === "date" ? start.text : start.type === "after" ? `after ${idsOf(start.tasks)}` : "",
      length: length.type === "until" ? `until ${idsOf(length.tasks)}` : length.text,
    };
    const [, indent, old, colon, data] = TASK.exec(hidden(next[line]))!.map((part) => part.replaceAll(HIDDEN, "#"));
    const label = decoded(old) === name ? old : nameFor(name);
    // What says the same already stays as it is.
    const before = readData(data);
    const isSame = before !== null && JSON.stringify({ ...before, start: before.start.replace(/\s+/g, " ") }) === JSON.stringify(own);
    next[line] = `${indent}${label}${colon}${isSame ? data : [...own.tags, own.id, own.start, own.length].filter(Boolean).join(", ")}`;
  }
  return next.join("\n");
}

export function change(source: string, edit: SheetEdit): Changed | Problem {
  const gantt = readGantt(source);
  if (!gantt) return ONLY_IN_CODE;
  const changed = make(source, gantt, edit);
  if ("problem" in changed || changed.code === source) return changed;
  const next = readGantt(changed.code);
  if (!next) return ONLY_IN_CODE;
  return isCircle(tasksOf(next.entries)) ? { problem: "Then the two would wait for each other." } : changed;
}

function make(source: string, gantt: Gantt, edit: SheetEdit): Changed | Problem {
  const { lines, header, entries } = gantt;
  const tasks = tasksOf(entries);
  const sheet = read(source)!;
  const same: Changed = { code: source, created: [] };
  const namesOf = (kind: RowKind) => entries.filter((entry) => entry.kind === kind).map(({ name }) => name);
  /** `code` read again, with what its tasks say taken from here. */
  const settle = (code: string, order: Entry[], old?: Start): string => {
    giveFirstStart(gantt, order, old);
    const moved = linesOf(code).lines;
    // Where each is now: the lines are in the order of the entries.
    const own = moved.map((line, i) => ({ line, i })).filter(({ line, i }) => i > header && isEntryLine(line));
    order.forEach((entry, i) => (entry.line = own[i].i));
    return written(moved, order);
  };
  switch (edit.type) {
    case "cell": {
      const entry = entries[edit.row];
      const text = tidy(edit.text);
      if (!isTask(entry)) {
        if (!text || text === entry.name) return same;
        if (namesOf("section").includes(text)) return { problem: "There is a section with that name already." };
        const line = `${indentOf(lines[entry.line])}section ${encoded(text, /(?!)/g)}`;
        return { code: withLines(lines, [{ from: entry.line, to: entry.line + 1, lines: [line] }]), created: [], chosen: [rowEntity(edit.row)] };
      }
      const problem = write(gantt, entry, edit, text);
      if (problem) return problem;
      return { code: written(lines, entries), created: [], chosen: [rowEntity(edit.row)] };
    }
    case "add": {
      const { at, kind } = edit;
      const near = entries.find((entry) => entry.kind === kind);
      const inner = entries[at - 1] ?? entries[at];
      const indent = near ? indentOf(lines[near.line]) : inner ? indentOf(lines[inner.line]) : indentAfter(lines, header);
      const from = lineAt(sheet, at);
      const put = (line: string) => withLines(lines, [{ from, to: from, lines: [indent + line] }]);
      if (kind === "section") return { code: put(`section ${unused(NEW_SECTION, namesOf("section"))}`), created: [rowEntity(at)] };
      const before = tasks[entries.slice(0, at).filter(isTask).length - 1];
      const task: Task = {
        kind: "item",
        name: unused(NEW_NAME, namesOf("item")),
        tags: [],
        id: "",
        start: { type: "above", isNamed: false },
        length: lengthLike(gantt, before),
        line: 0,
      };
      const order = [...entries.slice(0, at), task, ...entries.slice(at)];
      return { code: settle(put(`${task.name} :1d`), order, tasks[0]?.start), created: [rowEntity(at)] };
    }
    case "move": {
      const at = placeFor(entries, edit.row, edit.at);
      const count = blockOf(entries, edit.row);
      if (at >= edit.row && at <= edit.row + count) return same;
      const order = [...entries];
      const block = order.splice(edit.row, count);
      const place = placeAfter(edit.row, count, at);
      order.splice(place, 0, ...block);
      const code = settle(moveRows(sheet, edit.row, count, at), order, tasks[0]?.start);
      return { code, created: [], chosen: [rowEntity(place)] };
    }
    case "delete": {
      const problem = keepsOne(entries, edit.rows);
      if (problem) return problem;
      const gone = [...edit.rows].sort((a, b) => a - b).map((row) => entries[row]);
      const order = [...entries];
      for (const entry of gone) {
        if (isTask(entry)) {
          const now = tasksOf(order);
          const waiting = now.find(({ length }) => length.type === "until" && length.tasks.includes(entry));
          if (waiting && !gone.includes(waiting)) return { problem: `“${waiting.name}” goes on until “${entry.name}” starts. Change its length first.` };
          leave(now, entry);
        }
        order.splice(order.indexOf(entry), 1);
      }
      const old = tasks[0].start;
      const code = withLines(lines, gone.map(({ line }) => ({ from: line, to: line + 1, lines: [] })));
      return { code: settle(code, order, old), created: [], chosen: [] };
    }
    case "option":
      if (edit.name === "title") return { code: withTitle(sheet, header, tidy(edit.text), (title) => encoded(title, /(?!)/g)), created: [] };
      return { code: withWeekends(gantt, edit.text !== ""), created: [] };
  }
}

const isEntryLine = (line: string) => {
  const text = line.trim();
  return text !== "" && !text.startsWith("%%") && !SETTING.test(text) && !/^title\s/i.test(text);
};

/** Have those that come after `task` come after what it came after. */
function leave(tasks: Task[], task: Task): void {
  const before = tasks[tasks.indexOf(task) - 1];
  for (const other of tasks) {
    const { start } = other;
    if (start.type !== "after" || !start.tasks.includes(task)) continue;
    const others = start.tasks.filter((one) => one !== task);
    if (others.length > 0) other.start = { type: "after", tasks: others };
    else if (task.start.type === "above") other.start = before ? { type: "after", tasks: [before] } : task.start;
    else other.start = task.start.type === "after" && task.start.tasks.includes(other) ? { type: "above", isNamed: false } : task.start;
  }
}

/** Take what was written in a cell of a task. */
function write(gantt: Gantt, task: Task, edit: SheetEdit & { type: "cell" }, text: string): Problem | null {
  const { entries, format } = gantt;
  const tasks = tasksOf(entries);
  const meant = (names: string) => (edit.rows ? edit.rows.map((row) => entries[row]).filter(isTask) : named(tasks, names));
  if (text === cellsOf(task)[edit.column]) return null;
  // A date without a year is in that of the one before it.
  const dates = tasks.slice(0, tasks.indexOf(task) + 1).flatMap(({ start }) => (start.type === "date" ? [start.text] : []));
  const year = Number(/^\d{4}/.exec(dates[dates.length - 1] ?? "")?.[0] ?? new Date().getFullYear());
  switch (edit.column) {
    case NAME:
      if (text) task.name = text;
      return null;
    case START: {
      const above = tasks[tasks.indexOf(task) - 1];
      const after = /^after(?:\s+(.*))?$/i.exec(text);
      if (!text || /^after the one above$/i.test(text)) {
        if (!above) return { problem: "The first one needs a date: there is none above it." };
        task.start = { type: "above", isNamed: false };
      } else if (after) {
        const found = meant(after[1] ?? "");
        if ("problem" in found) return found;
        if (found.includes(task)) return { problem: "It can't start after itself." };
        task.start = found.length === 1 && found[0] === above ? { type: "above", isNamed: false } : { type: "after", tasks: found };
      } else {
        const date = dateFor(text, format, year);
        if (!date) return { problem: isPlain(format) ? "Write a date like 2027-01-31, or “after” and the name of a task." : `Write a date like ${format}, or “after” and the name of a task.` };
        task.start = { type: "date", text: date };
      }
      return null;
    }
    case LENGTH: {
      if (!text) return null;
      const until = /^until(?:\s+(.*))$/i.exec(text);
      const date = dateFor(until ? until[1] : text, format, year);
      const length = lengthFor(text, task.length.type === "text" ? LENGTH_TEXT.exec(task.length.text)?.[2] : undefined);
      if (length && !(date && !isPlain(format))) task.length = { type: "text", text: length };
      else if (date) task.length = { type: "text", text: date };
      else if (until) {
        const found = meant(until[1]);
        if ("problem" in found) return found;
        if (found.includes(task)) return { problem: "It can't end when it starts itself." };
        task.length = { type: "until", tasks: found };
      } else return { problem: "Write how long it takes, like 5 days, or the date when it ends." };
      return null;
    }
    default:
      task.tags = text.split(" ").filter((tag): tag is Tag => TAGS.includes(tag as Tag));
      return null;
  }
}

/** Have weekends not count, or count. */
function withWeekends({ lines, header, excludes, format }: Gantt, areOut: boolean): string {
  if (Boolean(excludes?.days.includes("weekends")) === areOut) return lines.join("\n");
  if (!excludes) {
    const line = lines.findIndex((line) => /^\s*dateFormat\b/i.test(line));
    const from = (format && line > header ? line : header) + 1;
    return withLines(lines, [{ from, to: from, lines: [`${indentAfter(lines, header)}excludes weekends`] }]);
  }
  const days = areOut ? [...excludes.days, "weekends"] : excludes.days.filter((day) => day !== "weekends");
  const line = `${indentOf(lines[excludes.line])}excludes ${days.join(", ")}`;
  return withLines(lines, [{ from: excludes.line, to: excludes.line + 1, lines: days.length > 0 ? [line] : [] }]);
}

// --- What Mermaid says -------------------------------------------------------

/** Whether each task is what the table says, and starts when it says. */
function isUnderstood(source: string, model: unknown): boolean {
  const gantt = readGantt(source);
  const { title, tasks: read, excludes } = model as GanttModel;
  if (!gantt || gantt.title !== title || excludes.join() !== (gantt.excludes?.days ?? []).join()) return false;
  const tasks = tasksOf(gantt.entries);
  if (tasks.length !== read.length) return false;
  let section = "";
  let i = 0;
  for (const entry of gantt.entries) {
    if (entry.kind === "section") {
      section = entry.name;
      continue;
    }
    const own = read[i];
    const { name, tags, id, start, length } = entry;
    const isKnown = own.name === name && own.section === section && own.tags.length === tags.length && own.tags.every((tag) => tags.includes(tag));
    if (!isKnown || (id && own.id !== id) || Number.isNaN(own.start) || Number.isNaN(own.end)) return false;
    if (length.type === "text" && own.length !== length.text) return false;
    const before = start.type === "above" ? [read[i - 1]] : start.type === "after" ? start.tasks.map((task) => read[tasks.indexOf(task)]) : [];
    if (before.length > 0 && own.start !== Math.max(...before.map(({ end }) => end))) return false;
    if (length.type === "until" && own.end < own.start) return false;
    i++;
  }
  return true;
}

export const GANTT: SheetKind = {
  type: "gantt",
  columns: [
    { name: "Task", type: "text" },
    { name: "Starts", hint: "after the one above", help: "A date, or “after” and the names of tasks", type: "text", isListed: true },
    { name: "Takes", help: "Like 5 days or 2 weeks, or the date when it ends", type: "text" },
    { name: "State", type: "choice", isListed: true },
  ],
  names: { item: "Task", section: "Section" },
  read,
  optionsOf,
  shown: (column, text) => (column === STATE && text ? text.split(" ").map((tag) => TAG_NAMES[tag as Tag]).join(", ") : text),
  change,
  isUnderstood,
  restOf: (model) => (model as GanttModel).rest,
};
