// Puts the user's colours (see colors.ts) on the page.

import type { Theme } from "../types.ts";
import { mix, OWN_VARIABLES, type OwnColors, ownVariables, type ThemeColors } from "./colors.ts";

const known = new Map<Theme, ThemeColors>();

/** The colours that a theme has by itself, as `styles.css` gives them. */
export function themeColors(theme: Theme): ThemeColors {
  let colors = known.get(theme);
  if (!colors) {
    const probe = document.createElement("div");
    probe.dataset.theme = theme;
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const read = (name: string) => {
      probe.style.backgroundColor = `var(${name})`;
      return readComputed(style.backgroundColor);
    };
    const background = read("--bg").hex;
    // Some let what is behind them through.
    const over = ({ hex, alpha }: { hex: string; alpha: number }) => mix(background, hex, alpha);
    colors = {
      background,
      columns: over(read("--bg-folders")),
      text: over(read("--text")),
      accent: over(read("--accent")),
      error: over(read("--error")),
      highlight: over(read("--highlight")),
      code: over(read("--code-bg")),
    };
    probe.remove();
    known.set(theme, colors);
  }
  return colors;
}

/** A colour as the browser tells it: "rgb(1, 2, 3)", "rgba(1, 2, 3, 0.5)", or
 * "color(srgb 0.1 0.2 0.3 / 0.5)". */
function readComputed(text: string): { hex: string; alpha: number } {
  const [r = 0, g = 0, b = 0, alpha = 1] = (text.match(/[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
  const most = text.startsWith("color(") ? 1 : 255;
  const hex = [r, g, b].map((v) => Math.round((Math.min(v, most) / most) * 255).toString(16).padStart(2, "0"));
  return { hex: `#${hex.join("")}`, alpha };
}

/** Give `element`, which has that `theme`, the user's colours for it. */
export function applyColors(element: HTMLElement, theme: Theme, own: OwnColors = {}): void {
  const vars = Object.keys(own).length ? ownVariables(themeColors(theme), own) : {};
  for (const name of OWN_VARIABLES) {
    if (name in vars) element.style.setProperty(name, vars[name]);
    else element.style.removeProperty(name);
  }
}
