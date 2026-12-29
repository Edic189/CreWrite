// What can be set, in the order it is shown (no DOM). The settings page draws this
// list, and searches in it.

import type { Settings, Theme } from "../types";
import { FONT_GROUPS, type FontKey } from "./fonts.ts";
import type { IconName } from "./icons.ts";

/** The settings whose value is a `T`. */
type KeyOf<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];

export type Setting = {
  label: string;
  help?: string;
  /** Whether it has an effect with the other settings as they are. */
  works?: (settings: Settings) => boolean;
} & (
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
  | { kind: "theme"; key: "theme" }
  | { kind: "font"; key: FontKey }
  | { kind: "accent"; key: "accentColor" }
);

export interface SettingsPage {
  name: string;
  icon: IconName;
  /** Shows a piece of a note above the settings, as they would make it look. */
  hasSample?: boolean;
  groups: { title?: string; settings: Setting[] }[];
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

const usesGit = (settings: Settings) => settings.gitEnabled;

export const SETTINGS_PAGES: SettingsPage[] = [
  {
    name: "Appearance",
    icon: "theme",
    groups: [
      { settings: [{ kind: "theme", key: "theme", label: "Theme" }] },
      {
        settings: [
          {
            kind: "accent",
            key: "accentColor",
            label: "Accent color",
            help: "Links, tags and the open note. Each theme has its own until you pick one.",
          },
        ],
      },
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
            help: "Only when something has changed.",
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
    groups: [
      {
        title: "What the export starts with",
        settings: [
          { kind: "choice", key: "exportFormat", label: "File type", options: [["pdf", "PDF"], ["docx", "Word"]] },
          {
            kind: "switch", key: "exportCombine", label: "Several notes in one file",
            help: "Otherwise a folder or a vault gives one file for each note.",
          },
          {
            kind: "switch", key: "exportStripFrontmatter", label: "Leave out properties",
            help: "The part between the --- lines at the top of a note.",
          },
        ],
      },
    ],
  },
];

/** The settings that have all the words of `query` in their names or descriptions. */
export function findSettings(query: string): { page: SettingsPage; settings: Setting[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (page: SettingsPage, setting: Setting) => {
    const options =
      setting.kind === "theme" ? THEMES.map((theme) => theme.label)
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
