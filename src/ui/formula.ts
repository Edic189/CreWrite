// Formulas drawn with KaTeX. It comes with fonts of its own, so it is loaded with the
// first of them.

import type { KatexOptions } from "katex";

type Katex = (typeof import("katex"))["default"];

let katex: Katex | undefined;
let loading: Promise<unknown> | undefined;

async function load(): Promise<void> {
  const [module] = await Promise.all([import("katex"), import("katex/dist/katex.css")]);
  // These are in nearly every formula. With them it has its size from the start.
  await Promise.allSettled(["1em KaTeX_Main", "italic 1em KaTeX_Math"].map((font) => document.fonts.load(font)));
  katex = module.default;
}

/** Make KaTeX ready for `renderFormula`. */
export function loadFormulas(): Promise<unknown> {
  loading ??= load().catch((error) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

/** Draw a formula in `box`, or throw. */
export function renderFormula(box: HTMLElement, source: string, isDisplay: boolean): void {
  if (!katex) throw new Error("KaTeX isn't loaded");
  const options: KatexOptions = { displayMode: isDisplay, output: "html", strict: false, trust: false, maxSize: 100 };
  katex.render(source, box, options);
}

/** What each box is to show. */
const latest = new WeakMap<HTMLElement, string>();

export interface FormulaOptions {
  /** Say what is wrong with it, for the one who writes it. Otherwise it's shown as it is
   * written, and that is in a tooltip. */
  explains?: boolean;
  /** Its size may have changed. */
  onSize?: () => void;
}

/** Show a formula in `box`: at once, or when KaTeX is there. */
export async function showFormula(
  box: HTMLElement,
  source: string,
  isDisplay: boolean,
  { explains = false, onSize }: FormulaOptions = {},
): Promise<void> {
  latest.set(box, source);
  box.dataset.source = source;
  box.setAttribute("role", "math");
  box.setAttribute("aria-label", source);
  if (!katex) {
    if (!box.firstChild) box.textContent = source;
    await loadFormulas();
    if (latest.get(box) !== source) return; // it was changed meanwhile
  }
  try {
    renderFormula(box, source, isDisplay);
  } catch (error) {
    const wrong = document.createElement("span");
    wrong.className = "formula-error";
    const message = formulaError(error);
    wrong.textContent = explains ? message : source;
    if (!explains) wrong.title = message;
    box.replaceChildren(wrong);
  }
  onSize?.();
  if (document.fonts.status === "loading" && onSize) void document.fonts.ready.then(onSize);
}

function formulaError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^KaTeX parse error: /, "").replaceAll("\u0332", ""); // it underlines the place
}
