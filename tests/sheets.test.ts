// Changing pies, timelines and gantt charts as tables. Mermaid itself says whether each
// change did what it was meant to, and nothing else.

import assert from "node:assert/strict";
import { test } from "node:test";

import { KINDS } from "../src/ui/diagramKinds.ts";
import { axisFor, type GanttModel } from "../src/ui/diagramModels.ts";
import { dateFor, dateText, GANTT, lengthFor, lengthInWords } from "../src/ui/gantt.ts";
import { PIE } from "../src/ui/pie.ts";
import { isAsMeant, placeFor, rowAt, rowSpan, type SheetEdit, type SheetKind, stepOf } from "../src/ui/sheet.ts";
import { TIMELINE } from "../src/ui/timeline.ts";
import { readDb } from "./mermaidModel.ts";

/** `source` after `edit`, checked as the app does, or why it can't be. */
async function after(kind: SheetKind, source: string, edit: SheetEdit): Promise<string> {
  const changed = kind.change(source, edit);
  if ("problem" in changed) return changed.problem;
  if (changed.code === source) return source;
  const [before, now] = [await readDb(source), await readDb(changed.code)];
  assert.ok(kind.isUnderstood(source, before), source);
  assert.ok(isAsMeant(kind, source, edit, before, now), `${JSON.stringify(edit)}\n${source}\n---\n${changed.code}\n${JSON.stringify(now, null, 1)}`);
  return changed.code;
}

const cell = (row: number, column: number, text: string, rows?: number[]): SheetEdit => ({ type: "cell", row, column, text, rows });
const option = (name: string, text: string): SheetEdit => ({ type: "option", name, text });

test("the kinds that are tables are understood as they come", async () => {
  for (const kind of [PIE, GANTT, TIMELINE]) {
    const { source } = KINDS.find(({ source }) => source.startsWith(kind.type))!;
    assert.ok(kind.isUnderstood(source, await readDb(source)), source);
    const sheet = kind.read(source)!;
    for (const [i] of sheet.rows.entries()) assert.equal(rowAt(sheet, rowSpan(sheet, i).start + 1), i);
  }
});

const PARTS = `pie showData
  title Where the time goes
  "Work" : 45
  %% mine
  "Sleep"  :  35.5 %% about
`;

test("changes a pie", async () => {
  const cases: [SheetEdit, string | RegExp][] = [
    [cell(0, 0, 'A "good" #1; day'), PARTS.replace('"Work"', '"A #34;good#34; #35;1; day"')],
    [cell(0, 0, "  "), PARTS],
    [cell(0, 0, "Sleep"), /already/],
    [cell(1, 1, "12,5 %"), PARTS.replace("35.5", "12.5")],
    [cell(1, 1, "007"), PARTS.replace("35.5", "7")],
    [cell(1, 1, "-3"), /less than/],
    [cell(1, 1, "a few"), /number/],
    [{ type: "add", kind: "item", at: 2 }, PARTS.replace("about\n", 'about\n  "New part" : 10\n')],
    [{ type: "add", kind: "item", at: 0 }, PARTS.replace('  "Work"', '  "New part" : 10\n  "Work"')],
    [{ type: "move", row: 1, at: 0 }, 'pie showData\n  title Where the time goes\n  "Sleep"  :  35.5 %% about\n  "Work" : 45\n  %% mine\n'],
    [{ type: "delete", rows: [0] }, PARTS.replace('  "Work" : 45\n', "")],
    [{ type: "delete", rows: [0, 1] }, /has to stay/],
    [option("title", ""), PARTS.replace("  title Where the time goes\n", "")],
    [option("title", "100%% of: it"), PARTS.replace("Where the time goes", "100#37;% of: it")],
    [option("showData", ""), PARTS.replace(" showData", "")],
  ];
  for (const [edit, wanted] of cases) {
    const code = await after(PIE, PARTS, edit);
    if (typeof wanted === "string") assert.equal(code, wanted, JSON.stringify(edit));
    else assert.match(code, wanted);
  }
  const short = 'pie title Pets\n"Dogs" : 3';
  assert.equal(await after(PIE, short, option("title", "All")), 'pie title All\n"Dogs" : 3');
  assert.equal(await after(PIE, short, option("title", "")), 'pie\n"Dogs" : 3');
  assert.equal(await after(PIE, short, option("showData", "on")), 'pie showData title Pets\n"Dogs" : 3');
  assert.equal(await after(PIE, 'pie\n"Dogs" : 3', option("title", "All")), 'pie\ntitle All\n"Dogs" : 3');
});

const TIMES = `timeline
  title What happened
  section Before
    2025 : Idea : Plan
  section After
    2026 : First version
         : Redesign
    2027
`;

test("changes a timeline", async () => {
  const cases: [SheetEdit, string | RegExp][] = [
    [cell(1, 0, "At 10:30 #2"), TIMES.replace("2025", "At 10#58;30 #35;2")],
    [cell(1, 0, "title one"), TIMES.replace("2025", "#116;itle one")],
    [cell(1, 1, "Idea\nPlan\n\nWork: a lot"), TIMES.replace("Plan", "Plan : Work#58; a lot")],
    [cell(3, 1, "At 10:30"), TIMES.replace("First version\n         : Redesign", "At 10:30")],
    [cell(3, 1, "One\nTwo\nThree"), TIMES.replace("First version\n         : Redesign", "One\n         : Two\n         : Three")],
    [cell(4, 1, "One\nTwo"), TIMES.replace("2027", "2027 : One\n         : Two")],
    [cell(3, 1, ""), TIMES.replace(" : First version\n         : Redesign", "")],
    [cell(0, 0, "Long: ago"), TIMES.replace("section Before", "section Long#58; ago")],
    [cell(0, 0, "After"), /already/],
    [{ type: "add", kind: "item", at: 5 }, `${TIMES}    New time\n`],
    [{ type: "add", kind: "item", at: 0 }, TIMES.replace("    2025", "    New time\n    2025")],
    [{ type: "add", kind: "section", at: 4 }, TIMES.replace("    2027", "  section New section\n    2027")],
    [{ type: "move", row: 3, at: 1 }, TIMES.replace("    2026 : First version\n         : Redesign\n", "").replace("    2025", "    2026 : First version\n         : Redesign\n    2025")],
    [{ type: "move", row: 2, at: 0 }, TIMES.replace("  section Before\n    2025 : Idea : Plan\n", "").replace("2027\n", "2027\n  section Before\n    2025 : Idea : Plan\n")],
    [{ type: "delete", rows: [3] }, TIMES.replace("    2026 : First version\n         : Redesign\n", "")],
    [{ type: "delete", rows: [2] }, TIMES.replace("  section After\n", "")],
    [{ type: "delete", rows: [0] }, /has to be in one/],
    [{ type: "delete", rows: [0, 2] }, TIMES.replace(/ {2}section.*\n/g, "")],
    [option("direction", "TD"), TIMES.replace("timeline", "timeline TD")],
  ];
  for (const [edit, wanted] of cases) {
    const code = await after(TIMELINE, TIMES, edit);
    if (typeof wanted === "string") assert.equal(code, wanted, JSON.stringify(edit));
    else assert.match(code, wanted);
  }
  assert.equal(await after(TIMELINE, "timeline\n  a : b\n  c", { type: "add", kind: "section", at: 2 }), "timeline\n  section New section\n  a : b\n  c");
});

const TASKS = `gantt
  title Plan
  dateFormat YYYY-MM-DD
  axisFormat %d.%m.
  section Preparation
    Research :done, a1, 2027-01-04, 5d
    Design   :a2, after a1, 4d
  section Work
    Build    :after a2, 10d
    Test     :crit, 3d
    %% the end
    Show     :milestone, after a1 a2, 0d
`;

test("changes a gantt chart", async () => {
  const cases: [SheetEdit, string | RegExp][] = [
    [cell(1, 0, "Look: around"), TASKS.replace("Research :", "Look#58; around :")],
    [cell(1, 0, "section one"), TASKS.replace("Research :", "#115;ection one :")],
    [cell(1, 0, "2027-01-04 start"), TASKS.replace("Research :", "#50;027-01-04 start :")],
    [cell(1, 2, "2 weeks"), TASKS.replace("5d", "2w")],
    [cell(1, 2, "8"), TASKS.replace("5d", "8d")],
    [cell(1, 2, "20.1.2027"), TASKS.replace("5d", "2027-01-20")],
    [cell(1, 2, "long"), /how long/],
    [cell(1, 1, "6. 1."), TASKS.replace("2027-01-04", "2027-01-06")],
    [cell(1, 1, "31.2.2027"), /Write a date/],
    [cell(1, 1, ""), /first one needs/],
    [cell(1, 1, "after Build"), /wait for each other/],
    [cell(1, 1, "after me"), /no task called/],
    [cell(4, 1, "2027-02-01"), TASKS.replace("after a2, 10d", "2027-02-01, 10d")],
    [cell(4, 1, "after research"), TASKS.replace("after a2, 10d", "after a1, 10d")],
    [cell(4, 1, ""), TASKS],
    // After the one above is what it is without saying so.
    [cell(6, 1, "after Test"), TASKS.replace("after a1 a2, 0d", "0d")],
    // One that is needed by others gets a name.
    [cell(6, 1, "after", [4, 1]), TASKS.replace("after a2, 10d", "t1, after a2, 10d").replace("after a1 a2", "after t1 a1")],
    [cell(5, 3, "done crit"), TASKS.replace("crit, 3d", "done, crit, 3d")],
    [cell(5, 3, ""), TASKS.replace("crit, 3d", "3d")],
    [cell(3, 0, "Doing"), TASKS.replace("section Work", "section Doing")],
    [cell(3, 0, "Preparation"), /already/],
    [{ type: "add", kind: "item", at: 5 }, TASKS.replace("    Test", "    New task :10d\n    Test")],
    [{ type: "add", kind: "item", at: 1 }, TASKS.replace("    Research", "    New task :2027-01-04, 1d\n    Research")],
    [{ type: "add", kind: "section", at: 5 }, TASKS.replace("    Test", "  section New section\n    Test")],
    [{ type: "move", row: 5, at: 4 }, TASKS.replace("    Test     :crit, 3d\n", "").replace("    Build    :after a2, 10d", "    Test     :crit, t1, after a2, 3d\n    Build    :after t1, 10d")],
    [{ type: "move", row: 2, at: 1 }, TASKS.replace("    Design   :a2, after a1, 4d\n", "").replace("    Research :done, a1, 2027-01-04, 5d\n", "    Design   :a2, 2027-01-04, 4d\n    Research :done, a1, 2027-01-04, 5d\n").replace("after a2, 10d", "after a1, 10d")],
    [{ type: "delete", rows: [2] }, TASKS.replace("    Design   :a2, after a1, 4d\n", "").replace("after a2, 10d", "after a1, 10d").replace("after a1 a2", "after a1")],
    [{ type: "delete", rows: [1] }, TASKS.replace("    Research :done, a1, 2027-01-04, 5d\n", "").replace("a2, after a1, 4d", "a2, 2027-01-04, 4d").replace("after a1 a2", "after a2")],
    [{ type: "delete", rows: [3] }, TASKS.replace("  section Work\n", "")],
    [option("weekends", "on"), TASKS.replace("  axis", "  excludes weekends\n  axis")],
    [option("title", "Our plan"), TASKS.replace("Plan", "Our plan")],
  ];
  for (const [edit, wanted] of cases) {
    const code = await after(GANTT, TASKS, edit);
    if (typeof wanted === "string") assert.equal(code, wanted, JSON.stringify(edit));
    else assert.match(code, wanted, JSON.stringify(edit));
  }
  const free = await after(GANTT, TASKS, option("weekends", "on"));
  assert.equal(await after(GANTT, free, option("weekends", "")), TASKS);
});

test("shows a gantt chart in words", () => {
  const { rows, options } = GANTT.read(TASKS.replace("a2, 0d", "a2, until a1"))!;
  assert.deepEqual(rows.map(({ cells }) => cells), [
    ["Preparation"],
    ["Research", "2027-01-04", "5 days", "done"],
    ["Design", "", "4 days", ""],
    ["Work"],
    ["Build", "", "10 days", ""],
    ["Test", "", "3 days", "crit"],
    ["Show", "after Research, Design", "until Research", "milestone"],
  ]);
  assert.deepEqual(options, { title: "Plan", weekends: "" });
  assert.deepEqual(["1d", "1.5h", "30m", "2M", "200ms", "2027-01-01"].map(lengthInWords), ["1 day", "1.5 hours", "30 minutes", "2 months", "200 milliseconds", "2027-01-01"]);
  assert.deepEqual(["3", "3 days", "3D", "2 weeks", "1 month", "5 min", "1,5 h", "M", "3 x"].map((text) => lengthFor(text)), ["3d", "3d", "3d", "2w", "1M", "5m", "1.5h", null, null]);
  assert.deepEqual(["2027-1-4", "4.1.2027.", "4.1.", "2027/01/04", "4", "29.2.2027"].map((text) => dateFor(text, "YYYY-MM-DD", 2028)), ["2027-01-04", "2027-01-04", "2028-01-04", "2027-01-04", null, null]);
  assert.deepEqual(["10:30", "1030", "2027-01-04"].map((text) => dateFor(text, "HH:mm", 2028)), ["10:30", null, null]);
});

test("offers what a task can start after, and its states", async () => {
  const model = await readDb(TASKS);
  const labels = (row: number, column: number) =>
    GANTT.optionsOf!(TASKS, model, row, column).map(({ label, isOn, items }) => (isOn ? "+" : "") + label + (items ? `: ${items.map(({ label }) => label).join(", ")}` : ""));
  assert.deepEqual(labels(1, 1), ["+On a date"]); // all others wait for it
  assert.deepEqual(labels(4, 1), ["+After the one above", "On a date", "After: Research, Design, Show"]);
  assert.deepEqual(labels(5, 3), ["Active", "Done", "+Critical", "Milestone", "Vertical line"]);
  assert.deepEqual(labels(0, 1), []);
  const code = async (row: number, column: number, label: string) => after(GANTT, TASKS, GANTT.optionsOf!(TASKS, model, row, column).find((option) => option.label === label)!.edit!);
  assert.equal(await code(4, 1, "On a date"), TASKS.replace("after a2, 10d", "2027-01-13, 10d")); // where it is now
  assert.equal(await code(1, 3, "Active"), TASKS.replace(":done,", ":active,")); // not both
  const day = new Date(2027, 0, 4, 9, 5).getTime();
  assert.deepEqual(["", "DD.MM.YYYY", "HH:mm", "D/M", "MMM D"].map((format) => dateText(day, format)), ["2027-01-04", "04.01.2027", "09:05", "4/1", null]);
});

test("moves rows one step, and sections with what is in them", () => {
  const rows = [..."sIIsIsI"].map((kind) => ({ kind: kind === "s" ? ("section" as const) : ("item" as const) }));
  assert.deepEqual(rows.map((_, i) => stepOf(rows, i, true)), [null, 0, 1, 0, 3, 3, 5]);
  assert.deepEqual(rows.map((_, i) => stepOf(rows, i, false)), [5, 3, 4, 7, 6, null, null]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((at) => placeFor(rows, 5, at)), [0, 0, 3, 3, 3, 5, 5, 7]);
});

test("writes the times under a gantt chart as they are needed", async () => {
  const axis = async (tasks: string) => axisFor((await readDb(`gantt\n${tasks}`)) as GanttModel);
  assert.deepEqual(await axis("dateFormat HH:mm\nA :08:00, 3h\nB :5h"), { axisFormat: "%H:%M" });
  assert.deepEqual(await axis("A :2027-01-04, 9d"), { axisFormat: "%-d %b", tickInterval: "1day" });
  assert.deepEqual(await axis("A :2027-01-04, 3M"), { axisFormat: "%-d %b" });
  assert.deepEqual(await axis("A :2027-01-04, 3y"), { axisFormat: "%b %Y" });
  assert.deepEqual(await axis("axisFormat %d.\nA :2027-01-04, 9d"), {});
});

test("what isn't known here is left to the code", async () => {
  const sources: [SheetKind, string][] = [
    [PIE, "pie\n  'Dogs' : 3"],
    [PIE, 'pie\n  "Dogs" : 3\n  "Dogs" : 4'],
    [TIMELINE, "timeline\n  C# : one"],
    [GANTT, "gantt\n  dateFormat YYYY-MM-DD\n  A :a1, 2027-01-01, 1d\n  B :a1, 2027-01-02, 1d"],
    [GANTT, "gantt\n  dateFormat YYYY-MM-DD\n  A :2027-01-01, 1d\n  B :after nobody, 1d"],
  ];
  for (const [kind, source] of sources) assert.ok(!kind.isUnderstood(source, await readDb(source)), source);
});

test("any changes, one after the other, are as they were meant", async () => {
  let seed = 7;
  const random = (count: number) => (seed = (seed * 48271) % 2147483647) % count;
  const pick = <T>(list: T[]): T => list[random(list.length)];
  const TEXTS = ["Plain", 'With "quotes"', "a: b", "10:30", "#58; and #tag", "50 %% off", "end; of", "<b>big</b>", "title x", "Šuma, đak", "(a) [b] {c}", "after all", "back\\slash", "gantt"];
  const CELLS: Record<string, string[][]> = {
    pie: [TEXTS, ["1", "0", "12,5", "300"]],
    timeline: [TEXTS, [...TEXTS, "One\nTwo: 2", "", "a\nb\nc"]],
    gantt: [TEXTS, ["", "2027-03-01", "5.2.2027"], ["2d", "1 week", "2027-12-31", "36 h"], ["", "done", "active crit", "milestone"]],
  };
  const options: Record<string, SheetEdit[]> = {
    pie: [option("showData", "on"), option("showData", "")],
    timeline: [option("direction", "TD"), option("direction", "LR")],
    gantt: [option("weekends", "on"), option("weekends", "")],
  };
  for (const [kind, start] of [[PIE, PARTS], [TIMELINE, TIMES], [GANTT, TASKS]] as [SheetKind, string][]) {
    let source = start;
    let done = 0;
    for (let i = 0; i < 150; i++) {
      const { rows } = kind.read(source)!;
      const row = random(rows.length);
      const column = rows[row].kind === "section" ? 0 : random(kind.columns.length);
      const items = rows.flatMap(({ kind }, i) => (kind === "item" ? [i] : []));
      const edit = pick<SheetEdit>([
        cell(row, column, pick(CELLS[kind.type][column])),
        cell(row, column, pick(CELLS[kind.type][column])),
        kind === GANTT && rows[row].kind === "item" ? cell(row, 1, "after", [pick(items)]) : { type: "add", kind: "item", at: random(rows.length + 1) },
        { type: "add", kind: kind.names.section && rows.length < 14 ? pick(["item", "section"]) : "item", at: random(rows.length + 1) },
        { type: "move", row, at: random(rows.length + 1) },
        { type: "delete", rows: [row] },
        { type: "delete", rows: [row] },
        option("title", pick([...TEXTS, ""])),
        pick(options[kind.type]),
      ]);
      const next = await after(kind, source, edit);
      if (kind.read(next)) {
        if (next !== source) done++;
        source = next;
      }
    }
    assert.ok(done > 60, `${kind.type}: ${done}`);
  }
});
