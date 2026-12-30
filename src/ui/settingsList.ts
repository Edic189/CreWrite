// What can be set, in the order it is shown (no DOM). The settings page draws this
// list, and searches in it.

import type { Settings, Theme } from "../types";
import type { ColorKey } from "./colors.ts";
import { FONT_GROUPS, type FontKey } from "./fonts.ts";
import type { IconName } from "./icons.ts";
import { isAndroid, isMac } from "./platform.ts";

/** The settings whose value is a `T`. */
type KeyOf<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];

interface Described {
  label: string;
  help?: string;
  /** Whether it has an effect with the other settings as they are. */
  works?: (settings: Settings) => boolean;
}

/** One that is only a value. */
export type PlainSetting = Described & (
  | { kind: "switch"; key: KeyOf<boolean> }
  /** A few choices side by side, or a list of them. */
  | { kind: "choice" | "list"; key: KeyOf<string | number>; options: [value: string | number, label: string][] }
  | {
      kind: "slider";
      key: KeyOf<number>;
      min: number;
      max: number;
      step: number;
      show: (value: number) => string;
    }
);

export type Setting =
  | PlainSetting
  | (Described & ({ kind: "theme"; key: "theme" } | { kind: "font"; key: FontKey } | { kind: "colors"; key: "colors" }));

interface SettingsGroup {
  title?: string;
  settings: Setting[];
}

export interface SettingsPage {
  name: string;
  icon: IconName;
  about?: string;
  /** Shows a piece of a note above the settings, as they would make it look. */
  hasSample?: boolean;
  groups: SettingsGroup[];
  /** Shows the connection to GitHub below them. */
  hasGitHub?: boolean;
}

export const THEMES: { value: Theme; label: string; light?: boolean }[] = [
  { value: "light", label: "Light", light: true },
  { value: "retro", label: "Retro", light: true },
  { value: "summer", label: "Summer", light: true },
  { value: "dark", label: "Dark" },
  { value: "grey", label: "Grey" },
  { value: "forest", label: "Forest" },
  { value: "winter", label: "Winter" },
  { value: "sea", label: "Sea" },
  { value: "dracula", label: "Dracula" },
  { value: "nord", label: "Nord" },
  { value: "gruvbox", label: "Gruvbox" },
  { value: "mocha", label: "Mocha" },
  { value: "neon", label: "Neon" },
  { value: "rose", label: "Rosé" },
];

/** The colours that can be changed in each theme. */
export const COLORS: { key: ColorKey; label: string; help?: string }[] = [
  { key: "background", label: "Background", help: "Borders and shades follow it, and so does the text until you pick its color." },
  { key: "columns", label: "Folders and notes", help: "The columns on the left." },
  { key: "text", label: "Text" },
  { key: "headings", label: "Headings", help: "Also the name of the note." },
  { key: "accent", label: "Accent", help: "The open note, switches and buttons." },
  { key: "links", label: "Links and tags" },
  { key: "highlight", label: "Highlighted text", help: "What is between two pairs of ==." },
  { key: "code", label: "Behind code" },
];

/** Whether the system makes the PDF from what the app shows. Elsewhere it is made in a
 * simpler way, that knows nothing of these choices. */
const isPrinted = (settings: Settings) => settings.exportFormat === "pdf" && isMac;
const hasPages = (settings: Settings) => isPrinted(settings) || settings.exportFormat === "docx";
const isDrawn = (settings: Settings) => isPrinted(settings) || settings.exportFormat === "html";

/** The export: in the settings, and in its dialog. */
export const EXPORT_GROUPS: SettingsGroup[] = [
  {
    settings: [
      {
        kind: "choice", key: "exportFormat", label: "File type",
        options: [["pdf", "PDF"], ["docx", "Word"], ["html", "Web page"]],
      },
      {
        kind: "switch", key: "exportCombine", label: "Several notes in one file",
        help: "Otherwise a folder or a vault gives one file for each note.",
      },
    ],
  },
  {
    title: "Look",
    settings: [
      {
        kind: "choice", key: "exportPaper", label: "Paper", works: hasPages,
        options: [["a4", "A4"], ["a5", "A5"], ["letter", "Letter"]],
      },
      { kind: "switch", key: "exportLandscape", label: "Landscape", works: hasPages },
      {
        kind: "choice", key: "exportMargins", label: "Margins", works: hasPages,
        options: [["narrow", "Narrow"], ["normal", "Normal"], ["wide", "Wide"]],
      },
      {
        kind: "slider", key: "exportFontSize", label: "Size of text", works: hasPages,
        min: 8, max: 18, step: 1, show: (v) => `${v} pt`,
      },
      { kind: "switch", key: "exportPageNumbers", label: "Page numbers", works: hasPages },
      {
        kind: "choice", key: "exportColors", label: "Colors", works: isDrawn,
        options: [["white", "White paper"], ["theme", "As in the app"]],
      },
    ],
  },
  {
    title: "What goes in",
    settings: [
      { kind: "switch", key: "exportTitle", label: "Name of the note above it", works: (s) => isDrawn(s) || hasPages(s) },
      {
        kind: "switch", key: "exportContents", label: "Start with a list of headings",
        works: (s) => isDrawn(s) || hasPages(s),
      },
      {
        kind: "switch", key: "exportNewPage", label: "Start each note on a new page",
        works: (s) => hasPages(s) && s.exportCombine,
      },
      {
        kind: "switch", key: "exportStripFrontmatter", label: "Leave out properties",
        help: "The part between the --- lines at the top of a note.",
      },
      { kind: "switch", key: "exportOpen", label: "Open it when it is done" },
    ],
  },
];

const usesGit = (settings: Settings) => settings.gitEnabled;

export const SETTINGS_PAGES: SettingsPage[] = [
  {
    name: "Appearance",
    icon: "theme",
    groups: [
      { settings: [{ kind: "theme", key: "theme", label: "Theme" }] },
      { settings: [{ kind: "colors", key: "colors", label: "Colors" }] },
    ],
  },
  {
    name: "Text",
    icon: "text",
    hasSample: true,
    groups: [
      {
        settings: [
          { kind: "font", key: "editorFontFamily", label: "Font" },
          { kind: "font", key: "headingFontFamily", label: "Font of headings" },
          { kind: "font", key: "codeFontFamily", label: "Font of code" },
          { kind: "slider", key: "editorFontSize", label: "Size", min: 10, max: 28, step: 1, show: (v) => `${v} px` },
          {
            kind: "slider", key: "editorLineHeight", label: "Line spacing",
            min: 1.2, max: 2.4, step: 0.1, show: (v) => v.toFixed(1),
          },
        ],
      },
      {
        settings: [
          {
            kind: "switch", key: "readableLineWidth", label: "Keep lines short",
            help: "The text stays in a column in the middle of a wide window.",
          },
          {
            kind: "slider", key: "contentWidth", label: "Column width",
            min: 480, max: 1200, step: 20, show: (v) => `${v} px`, works: (s) => s.readableLineWidth,
          },
        ],
      },
    ],
  },
  {
    name: "Writing",
    icon: "newNote",
    groups: [
      {
        settings: [
          {
            kind: "switch", key: "showMarkup", label: "Always show Markdown symbols",
            help: "Otherwise **, ## and the like show only where the cursor is.",
          },
          { kind: "switch", key: "autoPair", label: "Close brackets and quotes", help: "Type one, and the other is added." },
          {
            kind: "switch", key: "spellcheck", label: "Check spelling",
            help: "Underlines words that the system's dictionary doesn't know. Right-click one with Shift held for others.",
          },
        ],
      },
      {
        title: "Lines",
        settings: [
          {
            kind: "switch", key: "lineWrap", label: "Wrap long lines",
            help: "Otherwise a long paragraph goes on past the edge.",
          },
          { kind: "switch", key: "highlightActiveLine", label: "Shade the line with the cursor" },
          { kind: "switch", key: "lineNumbers", label: "Line numbers" },
        ],
      },
      {
        title: "Tab key",
        settings: [
          {
            kind: "switch", key: "indentWithTabs", label: "Insert a real tab",
            help: "Otherwise the Tab key inserts spaces.",
          },
          { kind: "choice", key: "tabSize", label: "Width of a tab", options: [[2, "2"], [4, "4"], [8, "8"]] },
        ],
      },
    ],
  },
  {
    name: "Notes",
    icon: "folder",
    groups: [
      {
        title: "Opening",
        settings: [
          {
            kind: "switch", key: "reopenLastVault", label: "Start with the last vault",
            help: "Otherwise CreWrite asks which one to open.",
          },
          {
            kind: "choice", key: "defaultView", label: "Start in",
            help: "After that, notes open the way you left the last one.",
            options: [["edit", "Writing"], ["preview", "Reading"]],
          },
        ],
      },
      {
        title: "Files",
        settings: [
          {
            kind: "choice", key: "newNoteLocation", label: "New notes go to",
            options: [["current", "The shown folder"], ["root", "The vault itself"]],
          },
          { kind: "switch", key: "showMdExtension", label: "Show .md after names" },
          {
            kind: "switch", key: "confirmDelete", label: "Ask before deleting",
            help: "Deleted notes go to the Trash either way.",
          },
          {
            kind: "slider", key: "autosaveMs", label: "Save after a pause of",
            min: 100, max: 5000, step: 100, show: (v) => `${(v / 1000).toFixed(1)} s`,
          },
        ],
      },
    ],
  },
  {
    name: "Git",
    icon: "git",
    hasGitHub: true,
    groups: [
      {
        settings: [
          {
            kind: "switch", key: "gitEnabled", label: "Use Git",
            help: "Keeps every version you commit, in the vault itself. Nothing is sent anywhere, unless you connect the vault to GitHub.",
          },
        ],
      },
      {
        title: "Commits",
        settings: [
          {
            kind: "list", key: "gitAutoCommitMinutes", label: "Commit by itself", works: usesGit,
            help: `Only when something has changed.${isAndroid ? " Also when you leave the app." : ""}`,
            options: [
              [0, "Never"], [5, "Every 5 minutes"], [15, "Every 15 minutes"], [30, "Every 30 minutes"],
              [60, "Every hour"], [240, "Every 4 hours"],
            ],
          },
          {
            kind: "switch", key: "gitDescription", label: "Ask for a description", works: usesGit,
            help: "Otherwise only for a title. A description can still be added.",
          },
          {
            kind: "switch", key: "confirmDiscard", label: "Ask before discarding changes", works: usesGit,
            help: "Discarded edits can't be brought back.",
          },
        ],
      },
    ],
  },
  {
    name: "Export",
    icon: "export",
    about: "What an export starts with. All of this is in its dialog too, which keeps what you choose there.",
    groups: EXPORT_GROUPS,
  },
];

/** The settings that have all the words of `query` in their names or descriptions. */
export function findSettings(query: string): { page: SettingsPage; settings: Setting[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (page: SettingsPage, setting: Setting) => {
    const options =
      setting.kind === "theme" ? THEMES.map((theme) => theme.label)
      : setting.kind === "colors" ? COLORS.flatMap(({ label, help }) => [label, help])
      : setting.kind === "font" ? FONT_GROUPS.flatMap(({ name, fonts }) => ["Typeface", name, ...fonts])
      : [];
    const text = [page.name, setting.label, setting.help, ...options]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  };
  return SETTINGS_PAGES.map((page) => ({
    page,
    settings: page.groups.flatMap((group) => group.settings).filter((setting) => matches(page, setting)),
  })).filter((found) => found.settings.length > 0);
}
