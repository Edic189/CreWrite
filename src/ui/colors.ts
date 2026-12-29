// The colours that the user has changed in a theme (no DOM). They choose a few, and the
// others follow: borders, shades and grey text come from the background and the text, and
// what they left alone changes only if it couldn't be read any more.

/** What can be changed. Kept in the settings under these names. */
export type ColorKey =
  | "background" | "columns" | "text" | "headings" | "accent" | "links" | "highlight" | "code";

/** Colours like "#4fa3ff". */
export type OwnColors = Partial<Record<ColorKey, string>>;

/** The colours of a theme that the others are made from. */
export interface ThemeColors {
  background: string;
  columns: string;
  text: string;
  accent: string;
  error: string;
  highlight: string;
  code: string;
}

type Rgb = [number, number, number];

const DARK_INK = "#17171a";
const LIGHT_INK = "#f4f4f6";

/** `text` as "#rrggbb", or null if it isn't a colour written with # and digits. */
export function readHex(text: string): string | null {
  const digits = /^\s*#?([0-9a-f]{3}|[0-9a-f]{6})\s*$/i.exec(text)?.[1].toLowerCase();
  if (!digits) return null;
  return `#${digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits}`;
}

const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;

/** `share` (0 to 1) of `to` in `from`. */
export function mix(from: string, to: string, share: number): string {
  const [a, b] = [rgb(from), rgb(to)];
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** How light a colour is to the eye, from 0 to 1 (WCAG's relative luminance). */
function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** How far two colours are apart, from 1 to 21. Text needs about 4.5 to be easy to read. */
export function contrast(a: string, b: string): number {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

/** Whether dark text is what goes on this colour. */
export const isLight = (color: string) => contrast(color, "#000000") > contrast(color, "#ffffff");

/** `color`, moved towards black or white as far as it takes to be seen on `background`. */
export function readable(color: string, background: string, least: number): string {
  const end = isLight(background) ? "#000000" : "#ffffff";
  for (let share = 0; share < 1; share += 0.1) {
    const moved = mix(color, end, share);
    if (contrast(moved, background) >= least) return moved;
  }
  return end;
}

const inkOn = (color: string) => readable(isLight(color) ? DARK_INK : LIGHT_INK, color, 4.5);

/** `text`, but fainter, and still easy to read on `background`. */
function faint(text: string, background: string): string {
  for (let share = 0.36; share > 0; share -= 0.06) {
    const moved = mix(text, background, share);
    if (contrast(moved, background) >= 4.5) return moved;
  }
  return text;
}

/** The CSS properties that a theme gets with the user's colours in it. */
export function ownVariables(theme: ThemeColors, own: OwnColors): Record<string, string> {
  const vars: Record<string, string> = {};
  const background = own.background ?? theme.background;
  const text = own.text ?? (contrast(theme.text, background) >= 7 ? theme.text : inkOn(background));
  const isChanged = Boolean(own.background || own.text);
  const shade = (share: number) => mix(background, text, share);

  if (isChanged) {
    const light = isLight(background);
    Object.assign(vars, {
      "color-scheme": light ? "light" : "dark",
      "--bg": background,
      "--text": text,
      "--text-dim": faint(text, background),
      "--bg-sidebar": shade(0.05),
      "--bg-soft": shade(0.03),
      "--bg-hover": shade(0.1),
      "--bg-active": shade(0.14),
      "--bg-field": shade(0.08),
      "--bg-segment": light ? background : shade(0.18),
      "--border": shade(0.14),
      "--scrollbar": shade(0.25),
      "--active-line": shade(0.04),
      "--code-bg": shade(0.08),
      "--pre-bg": shade(0.05),
      "--highlight": light ? "#ffe98f" : mix(background, "#ffd54a", 0.3),
      "--error": readable(theme.error, background, 4.5),
    });
  }

  if (isChanged || own.columns) {
    const columns = own.columns ?? (own.background ? shade(0.07) : theme.columns);
    const onColumns = contrast(text, columns) >= 4.5 ? text : inkOn(columns);
    const columnShade = (share: number) => mix(columns, onColumns, share);
    // Next to a page of the other kind, the second column can't be halfway to it.
    const isAlike = isLight(columns) === isLight(background);
    Object.assign(vars, {
      "--bg-folders": columns,
      "--bg-list": isAlike ? mix(columns, background, 0.5) : columnShade(0.05),
      "--bg-chosen": columnShade(0.14),
      "--columns-text": onColumns,
      "--columns-dim": faint(onColumns, columns),
      "--columns-hover": columnShade(0.1),
      "--columns-active": columnShade(0.14),
      "--columns-field": columnShade(0.09),
      "--columns-border": columnShade(0.14),
      "--columns-scrollbar": columnShade(0.25),
      "--columns-accent": readable(own.accent ?? theme.accent, columns, 4.5),
    });
  }

  const accent = own.accent ?? readable(theme.accent, background, 3);
  if (accent !== theme.accent) {
    const onAccent = inkOn(accent);
    Object.assign(vars, {
      "--accent": accent,
      "--accent-hover": isLight(accent) ? mix(accent, "#000000", 0.14) : mix(accent, "#ffffff", 0.16),
      "--accent-text": readable(accent, background, 4.5),
      "--accent-contrast": onAccent,
      "--selected": accent,
      "--selected-text": onAccent,
    });
  }

  if (own.links) {
    vars["--link"] = vars["--tag"] = own.links;
    vars["--link-hover"] = mix(own.links, text, 0.3);
  }
  if (own.headings) vars["--heading-color"] = own.headings;
  if (own.highlight) {
    vars["--highlight"] = own.highlight;
    vars["--highlight-text"] = contrast(text, own.highlight) >= 4.5 ? text : inkOn(own.highlight);
  }
  if (own.code) {
    vars["--code-bg"] = vars["--code-block"] = own.code;
    vars["--code-text"] = contrast(text, own.code) >= 4.5 ? text : inkOn(own.code);
  }
  return vars;
}

/** The names of all of them, to take them away again. */
export const OWN_VARIABLES: string[] = Object.keys(
  ownVariables(
    { background: "#ffffff", columns: "#ffffff", text: "#000000", accent: "#000000", error: "#000000", highlight: "#ffffff", code: "#ffffff" },
    {
      background: "#000000", columns: "#000000", text: "#ffffff", headings: "#ffffff",
      accent: "#ffffff", links: "#ffffff", highlight: "#000000", code: "#000000",
    },
  ),
);

/** The colour that `key` has now. */
export function shownColor(key: ColorKey, theme: ThemeColors, own: OwnColors): string {
  const vars = ownVariables(theme, own);
  const of = { background: "--bg", columns: "--bg-folders", text: "--text", accent: "--accent", highlight: "--highlight", code: "--code-bg" };
  if (own[key]) return own[key];
  if (key === "headings") return vars["--text"] ?? theme.text;
  if (key === "links") return vars["--accent"] ?? theme.accent;
  return vars[of[key]] ?? theme[key];
}

/** Whether the user's own colour for this is hard to read on the background. */
export function isHardToRead(key: ColorKey, theme: ThemeColors, own: OwnColors): boolean {
  const color = own[key];
  if (!color || !["text", "headings", "links", "accent"].includes(key)) return false;
  return contrast(color, own.background ?? theme.background) < (key === "text" ? 4.5 : 3);
}
