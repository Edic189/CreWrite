// The typefaces that notes can have (no DOM). The files of those with a name come with the
// app, see `fontFiles.ts`.

import type { Settings } from "../types";

/** What is set for the text, for headings and for code. Of a system's font only the kind is
 * known, of all others the name. Headings can also have "", which is the font of the text. */
export type FontKey = "editorFontFamily" | "headingFontFamily" | "codeFontFamily";

interface FontGroup {
  name: string;
  /** What a letter comes from that a font doesn't have. */
  fallback: string;
  fonts: string[];
}

const SERIF = 'ui-serif, Georgia, Cambria, "Times New Roman", serif';
const SANS = "var(--font-ui)";
const MONO = "var(--font-mono)";

const SYSTEM_FONTS = [
  { value: "serif", label: "System serif", stack: SERIF },
  { value: "sans", label: "System sans-serif", stack: SANS },
  { value: "mono", label: "System monospace", stack: MONO },
];

export const FONT_GROUPS: FontGroup[] = [
  {
    name: "Serif",
    fallback: SERIF,
    fonts: [
      "Alegreya", "Bitter", "Brygada 1918", "Cormorant", "Crimson Pro", "EB Garamond", "Fraunces", "Libre Baskerville",
      "Literata", "Lora", "Merriweather", "Newsreader", "Playfair Display", "Source Serif 4", "Vollkorn",
    ],
  },
  {
    name: "Sans-serif",
    fallback: SANS,
    fonts: [
      "Atkinson Hyperlegible Next", "DM Sans", "Figtree", "Geist", "Hanken Grotesk", "IBM Plex Sans", "Instrument Sans",
      "Inter", "Nunito", "Open Sans", "Public Sans", "Rubik", "Schibsted Grotesk", "Source Sans 3", "Work Sans",
    ],
  },
  {
    name: "Monospace",
    fallback: MONO,
    fonts: [
      "Atkinson Hyperlegible Mono", "Cascadia Code", "Fira Code", "Geist Mono", "JetBrains Mono", "Red Hat Mono",
      "Roboto Mono", "Source Code Pro",
    ],
  },
  { name: "Handwriting", fallback: SANS, fonts: ["Caveat"] },
];

/** The name of a font that comes with the app, where it is used. The computer can have
 * another version of it, under its own name. */
export const ownFamily = (font: string) => `${font} Variable`;

/** What CSS calls a font. */
export function fontStack(value: string): string {
  if (value === "") return "var(--note-font)";
  const system = SYSTEM_FONTS.find((font) => font.value === value);
  if (system) return system.stack;
  const group = FONT_GROUPS.find(({ fonts }) => fonts.includes(value));
  if (group) return `"${ownFamily(value)}", ${group.fallback}`;
  return `"${value.replace(/["\\\n]/g, "")}", ${SERIF}`;
}

/** What it is called for the user. */
export function fontLabel(value: string): string {
  if (value === "") return "Same as the text";
  return SYSTEM_FONTS.find((font) => font.value === value)?.label ?? value;
}

/** The variables in `styles.css` that the fonts are in. */
export function fontVariables(settings: Pick<Settings, FontKey>): Record<string, string> {
  const text = fontStack(settings.editorFontFamily);
  return {
    "--note-font": text,
    "--heading-font": settings.headingFontFamily === "" ? text : fontStack(settings.headingFontFamily),
    "--code-font": fontStack(settings.codeFontFamily),
  };
}

export interface FontChoices {
  title: string;
  fonts: string[];
}

/** What there is to choose from, with the `installed` ones that don't come with the app.
 * With a `query`, those that have all its words in their name or their kind. */
export function fontChoices(key: FontKey, installed: string[], query = ""): FontChoices[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const own = new Set(FONT_GROUPS.flatMap(({ fonts }) => fonts));
  const system = SYSTEM_FONTS.map(({ value }) => value);
  const groups = [
    { title: "", fonts: key === "headingFontFamily" ? ["", ...system] : system },
    ...FONT_GROUPS.map(({ name, fonts }) => ({ title: name, fonts })),
    { title: "On this computer", fonts: installed.filter((font) => !own.has(font)) },
  ];
  // Code is mostly wanted in one of these.
  if (key === "codeFontFamily") groups.splice(1, 0, ...groups.splice(3, 1));
  return groups
    .map(({ title, fonts }) => ({
      title,
      fonts: fonts.filter((font) => {
        const text = `${fontLabel(font)} ${title}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter(({ fonts }) => fonts.length > 0);
}
