// What Mermaid has read in a pie, a gantt chart or a timeline. For these it has one place
// for all, which the next diagram overwrites, so what is needed of it is taken at once.

export interface PieModel {
  title: string;
  showData: boolean;
  parts: [name: string, value: number][];
  rest: unknown;
}

export interface TimelineModel {
  title: string;
  direction: string;
  sections: string[];
  times: { section: string; name: string; events: string[] }[];
  rest: unknown;
}

export const TAGS = ["active", "done", "crit", "milestone", "vert"] as const;
export type Tag = (typeof TAGS)[number];

export interface GanttModel {
  title: string;
  /** The code says how the days on the axis are written. */
  hasAxis: boolean;
  excludes: string[];
  tasks: {
    section: string;
    name: string;
    id: string;
    tags: Tag[];
    /** When it starts and ends (ms). */
    start: number;
    end: number;
    /** What the code says about its end. */
    length: string;
  }[];
  rest: unknown;
}

/** Mermaid hides "#58;" and the like from its own reading. */
const shown = (text: unknown) =>
  String(text ?? "")
    .replace(/ﬂ°°(\d+)¶ß/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/ﬂ°(\w+)¶ß/g, (_, name: string) => ({ quot: '"', amp: "&", lt: "<", gt: ">", nbsp: "\u00a0", colon: ":", semi: ";", num: "#" })[name] ?? `#${name};`)
    .trim();

interface Common {
  getAccTitle(): string;
  getAccDescription(): string;
  getDiagramTitle(): string;
}
type Pie = Common & { getSections(): Map<string, number>; getShowData(): boolean };
type Timeline = {
  getCommonDb(): Common;
  getDirection(): string;
  getSections(): string[];
  getTasks(): { section: string; task: string; events: string[] }[];
};
type GanttTask = { section: string; task: string; id: string; startTime: Date; endTime: Date; raw: { endTime: { data: string } } } & Partial<Record<Tag, boolean>>;
type Gantt = Common & { getTasks(): GanttTask[]; getExcludes(): string[]; getLinks(): Map<string, string> } & Record<string, () => unknown>;

/** Its settings, which aren't in the table. */
const GANTT_REST = [
  "getAxisFormat", "getDateFormat", "getTickInterval", "getTodayMarker", "getIncludes", "getWeekday", "getDisplayMode",
  "endDatesAreInclusive", "topAxisEnabled", "getAccTitle", "getAccDescription",
];

const DAY = 24 * 60 * 60 * 1000;

/** How to write the times on the axis, so that they have room beside each other and tell
 * something. By itself Mermaid writes whole dates, even within one day. */
export function axisFor({ hasAxis, tasks }: GanttModel): { axisFormat?: string; tickInterval?: "1day" } {
  if (hasAxis || tasks.length === 0) return {};
  const span = Math.max(...tasks.map(({ end }) => end)) - Math.min(...tasks.map(({ start }) => start));
  if (span <= 2 * DAY) return { axisFormat: "%H:%M" };
  if (span <= 14 * DAY) return { axisFormat: "%-d %b", tickInterval: "1day" };
  return { axisFormat: span <= 366 * DAY ? "%-d %b" : "%b %Y" };
}

/** `db` as it is now, for the kinds that share one. */
export function keptModel(type: string, db: unknown): unknown {
  if (type === "pie") {
    const pie = db as Pie;
    return {
      title: shown(pie.getDiagramTitle()),
      showData: pie.getShowData(),
      parts: [...pie.getSections()].map(([name, value]) => [shown(name), value]),
      rest: [pie.getAccTitle(), pie.getAccDescription()],
    } satisfies PieModel;
  }
  if (type === "timeline") {
    const timeline = db as Timeline;
    const common = timeline.getCommonDb();
    return {
      title: shown(common.getDiagramTitle()),
      direction: timeline.getDirection(),
      sections: timeline.getSections().map(shown),
      // Each time it is asked, it adds them all to its list again.
      times: [...timeline.getTasks()].map(({ section, task, events }) => ({ section: shown(section), name: shown(task), events: events.map(shown) })),
      rest: [common.getAccTitle(), common.getAccDescription()],
    } satisfies TimelineModel;
  }
  if (type === "gantt") {
    const gantt = db as Gantt;
    return {
      title: shown(gantt.getDiagramTitle()),
      hasAxis: gantt.getAxisFormat() !== "",
      excludes: [...gantt.getExcludes()],
      tasks: gantt.getTasks().map((task) => ({
        section: shown(task.section),
        name: shown(task.task),
        id: task.id,
        tags: TAGS.filter((tag) => task[tag]),
        start: Number(task.startTime),
        end: Number(task.endTime),
        length: shown(task.raw.endTime.data),
      })),
      rest: [...GANTT_REST.map((name) => gantt[name]()), [...gantt.getLinks()]],
    } satisfies GanttModel;
  }
  return db;
}
