// Mermaid diagrams as SVG. Mermaid is large, so it is loaded with the first of them.

import type { Mermaid, MermaidConfig } from "mermaid";

import { axisFor, type GanttModel, keptModel } from "./diagramModels.ts";
import { THEMES } from "./settingsList.ts";

const GANTT_WIDTH = 800;

let count = 0;
let last: Promise<unknown> = Promise.resolve();

interface Drawn {
  svg: string;
  /** What the names in it start with. */
  id: string;
}

let loaded: Promise<Mermaid> | undefined;

function load(): Promise<Mermaid> {
  loaded ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false }); // before that it knows no diagrams
    return mermaid;
  });
  return loaded;
}

/** Draw `source` with these settings, or throw. Mermaid has its settings in one place for
 * all, so it is one diagram after the other. */
function render(source: string, config: MermaidConfig): Promise<Drawn> {
  const drawn = last.then(async () => {
    const mermaid = await load();
    // By itself a chart is as wide as the window, and its texts get tiny in a note.
    const gantt = { useWidth: GANTT_WIDTH, ...(/^\s*gantt\b/m.test(source) ? await axisOf(source) : {}) };
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true, // or a failed diagram stays on the page
      gantt,
      ...config,
    });
    const id = newId();
    return { id, svg: (await mermaid.render(id, source)).svg };
  });
  last = drawn.catch(() => {});
  return drawn;
}

async function axisOf(source: string): Promise<ReturnType<typeof axisFor>> {
  try {
    const { type, db } = await read(source);
    return type === "gantt" ? axisFor(db as GanttModel) : {};
  } catch {
    return {}; // drawing it says why
  }
}

async function read(source: string): Promise<{ type: string; db: unknown }> {
  const mermaid = await load();
  const { type, db } = await mermaid.mermaidAPI.getDiagramFromText(source);
  return { type, db: keptModel(type, db) };
}

const newId = () => `diagram-${count++}-`;

/** What Mermaid reads in `source`: its kind, and its own model of it. Throws if it can't. */
export function readDiagram(source: string): ReturnType<typeof read> {
  const model = last.then(() => read(source));
  last = model.catch(() => {});
  return model;
}

export async function renderDiagram(source: string, config: MermaidConfig): Promise<string> {
  return (await render(source, config)).svg;
}

/** Whether diagrams have to go with a light page. */
export function isLightTheme(): boolean {
  const theme = document.documentElement.dataset.theme;
  return THEMES.some(({ value, light }) => value === theme && light);
}

/** The last diagrams, to have them at once when they are shown again. */
const known = new Map<string, Drawn>();
const MOST_KNOWN = 100;
const keyOf = (source: string, isLight: boolean) => `${isLight} ${source}`;

/** The diagram, if it was drawn lately. */
export function knownDiagram(source: string, isLight: boolean): string | undefined {
  const drawn = known.get(keyOf(source, isLight));
  // The arrows of one are found by name in the whole page, so each needs its own names.
  return drawn?.svg.replaceAll(drawn.id, newId());
}

/** The colors of the branches of a mind map, of the parts of a timeline and such. In
 * Mermaid's own looks they are black on black, or white on white. */
const branches = (colors: string[], ink: string) =>
  Object.fromEntries(colors.flatMap((color, i) => [[`cScale${i}`, color], [`cScalePeer${i}`, color], [`cScaleLabel${i}`, ink]]));

const DARK: MermaidConfig = {
  theme: "dark",
  themeVariables: {
    // Groups and texts on arrows are on a glaring grey by themselves.
    clusterBkg: "rgba(255, 255, 255, 0.05)",
    clusterBorder: "#5c5f66",
    edgeLabelBackground: "#2a2b30",
    ...branches(
      ["#4c5a68", "#5b4a7d", "#7a4a63", "#7d5240", "#6f6235", "#47663f", "#2f6664", "#3f6478", "#5d5580", "#74505a", "#5f5f45", "#3d5a80"],
      "#eceef2",
    ),
    git0: "#dfe1e6", // the middle of a mind map
    gitBranchLabel0: "#1c1c1f",
    noteBkgColor: "#4a4530",
    noteBorderColor: "#6d6646",
    noteTextColor: "#f0ead2",
    // Every other part of a gantt chart is on a light olive green.
    sectionBkgColor: "#8d93a1",
    sectionBkgColor2: "#8d93a1",
  },
};

/** For light pages, and for paper. */
export const LIGHT: MermaidConfig = {
  theme: "neutral",
  themeVariables: {
    ...branches(
      ["#d9dfe6", "#ddd3f3", "#f3d0e0", "#f6d7c3", "#f1e4b3", "#d3e6c8", "#c4e5e1", "#cbe2ee", "#dcd8f0", "#f0d6d9", "#e6e4c9", "#cfe0f5"],
      "#26272b",
    ),
    git0: "#3a3d45",
    gitBranchLabel0: "#ffffff",
    noteBkgColor: "#fbf2cf",
    noteBorderColor: "#e0d194",
    noteTextColor: "#333333",
  },
};

/** Draw a diagram for the screen, or throw. */
export async function drawDiagram(source: string, isLight: boolean): Promise<string> {
  const key = keyOf(source, isLight);
  if (!known.has(key)) {
    const drawn = await render(source, isLight ? LIGHT : DARK);
    known.set(key, drawn);
    if (known.size > MOST_KNOWN) known.delete(known.keys().next().value!);
  }
  return knownDiagram(source, isLight)!;
}

/** What is wrong with a diagram, for the one who writes it. */
export function diagramError(error: unknown): HTMLElement {
  const box = document.createElement("div");
  box.className = "mermaid-error";
  const message = error instanceof Error ? error.message : String(error);
  // This one goes on with the whole source.
  const isUnknown = message.startsWith("No diagram type detected");
  box.textContent = isUnknown ? 'This isn\'t a diagram that Mermaid knows. One starts with its kind, like "flowchart LR".' : message;
  return box;
}
