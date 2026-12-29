// Mermaid diagrams as SVG. Mermaid is large, so it is loaded with the first of them.

import type { MermaidConfig } from "mermaid";

import { THEMES } from "./settingsList.ts";

let count = 0;
let last: Promise<unknown> = Promise.resolve();

interface Drawn {
  svg: string;
  /** What the names in it start with. */
  id: string;
}

/** Draw `source` with these settings, or throw. Mermaid has its settings in one place for
 * all, so it is one diagram after the other. */
function render(source: string, config: MermaidConfig): Promise<Drawn> {
  const drawn = last.then(async () => {
    const mermaid = (await import("mermaid")).default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true, // or a failed diagram stays on the page
      ...config,
    });
    const id = newId();
    return { id, svg: (await mermaid.render(id, source)).svg };
  });
  last = drawn.catch(() => {});
  return drawn;
}

const newId = () => `diagram-${count++}-`;

/** What Mermaid reads in `source`: its kind, and its own model of it. Throws if it can't. */
export function readDiagram(source: string): Promise<{ type: string; db: unknown }> {
  const read = last.then(async () => {
    const mermaid = (await import("mermaid")).default;
    return await mermaid.mermaidAPI.getDiagramFromText(source);
  });
  last = read.catch(() => {});
  return read;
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

/** Mermaid's own dark look has groups and texts on arrows on a glaring grey. */
const DARK: MermaidConfig = {
  theme: "dark",
  themeVariables: { clusterBkg: "rgba(255, 255, 255, 0.05)", clusterBorder: "#5c5f66", edgeLabelBackground: "#2a2b30" },
};

/** Draw a diagram for the screen, or throw. */
export async function drawDiagram(source: string, isLight: boolean): Promise<string> {
  const key = keyOf(source, isLight);
  if (!known.has(key)) {
    const drawn = await render(source, isLight ? { theme: "neutral" } : DARK);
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
