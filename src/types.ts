// TypeScript mirrors of the Rust types returned over the Tauri bridge.
// These MUST stay in sync with `src-tauri/src` (serde uses camelCase).

import type { OwnColors } from "./ui/colors.ts";

/** One entry in the vault explorer. Files have an empty `children` array. */
export interface FileNode {
  /** Display name (final path segment). */
  name: string;
  /** Forward-slash path relative to the vault root. "" === the root. */
  path: string;
  /** True for directories. */
  isDir: boolean;
  /** Child nodes (dirs first, then alphabetical). Empty for files. */
  children: FileNode[];
}

/** What the list of notes shows of one. Mirrors `NoteInfo` in Rust. */
export interface NoteInfo {
  path: string;
  /** How its text starts, without markup. */
  excerpt: string;
  /** When the file was last changed, in milliseconds since 1970. */
  modified: number;
  tags: string[];
}

/** A note, with a place in its text: where a search matches, or a link to another
 * note. Mirrors `TextHit` in Rust. */
export interface TextHit {
  path: string;
  /** The line that it is in, in three parts and shortened. */
  before: string;
  matched: string;
  after: string;
  /** Position of the match in the editor. */
  from: number;
  to: number;
}

/** Old target → new target, for the links in one note. Mirrors `LinkChanges` in Rust. */
export interface LinkChanges {
  /** Of wikilinks. */
  names: Record<string, string>;
  /** Of Markdown links. */
  files: Record<string, string>;
}

/** What happened to the links when something was renamed. Mirrors `Relinked` in Rust. */
export interface Relinked {
  /** How many notes had links updated on disk. */
  updated: number;
  /** Notes with links to update that couldn't be written. */
  failed: string[];
  /** The new name can't be written in a link, so some links are broken now. */
  unlinkable: boolean;
  /** What to change in the open note, if anything. */
  openLinks: LinkChanges | null;
}

/** Result of renaming or moving something. Mirrors `Renamed` in Rust. */
export interface Renamed {
  tree: FileNode;
  links: Relinked;
}

/** Everything needed to render a freshly-opened vault. */
export interface VaultInfo {
  /** Absolute path of the vault root. */
  root: string;
  /** The full recursive file tree (root node has path ""). */
  tree: FileNode;
}

/** A wikilink and its resolution (matches the Rust `ResolvedLink`). */
export interface ResolvedLink {
  /** Raw target text (alias/heading stripped). */
  target: string;
  /** Resolved vault-relative path, or null if no matching note exists. */
  path: string | null;
}

/** Result of rendering a note's raw text (from the `render_markdown` command). */
export interface RenderedNote {
  /** Sanitized HTML for the body (frontmatter excluded). Safe to inject. */
  html: string;
  /** How many lines the note has. `data-lines` in `html` says what is from where. */
  lines: number;
  /** Parsed YAML frontmatter (a mapping), or null if none was present. */
  frontmatter: Record<string, unknown> | null;
  /** YAML parse error message if the frontmatter block was malformed. */
  frontmatterError: string | null;
  /** Wikilinks found in the body. */
  links: ResolvedLink[];
  /** Tags found in the body (without the leading `#`). */
  tags: string[];
}

/** User settings (mirrors the Rust `Settings`). */
export type Theme =
  | "dark" | "light" | "grey" | "forest" | "winter" | "sea" | "retro" | "summer"
  | "dracula" | "nord" | "gruvbox" | "mocha" | "neon" | "rose";

export interface Settings {
  /** Which look these are for (see `renewed` in Rust). */
  look: number;
  theme: Theme;
  /** The colours that the user has changed, for each theme on its own. */
  colors: Partial<Record<Theme, OwnColors>>;
  editorFontSize: number;
  /** The font of the text, of headings and of code: see `ui/fonts.ts`. */
  editorFontFamily: string;
  headingFontFamily: string;
  codeFontFamily: string;
  editorLineHeight: number;
  readableLineWidth: boolean;
  contentWidth: number;
  lineWrap: boolean;
  spellcheck: boolean;
  lineNumbers: boolean;
  autoPair: boolean;
  indentWithTabs: boolean;
  tabSize: number;
  defaultView: "edit" | "preview";
  newNoteLocation: "root" | "current";
  autosaveMs: number;
  confirmDelete: boolean;
  highlightActiveLine: boolean;
  /** Show the characters of the markup (`**`, `##`) not only where the cursor is. */
  showMarkup: boolean;
  reopenLastVault: boolean;
  showMdExtension: boolean;
  gitEnabled: boolean;
  gitAutoCommitMinutes: number;
  /** Ask for a description when committing, not only for a title. */
  gitDescription: boolean;
  confirmDiscard: boolean;
  /** What the next export starts with; the last one left it so. */
  exportFormat: "pdf" | "docx" | "html";
  exportCombine: boolean;
  exportStripFrontmatter: boolean;
  exportPaper: "a4" | "a5" | "letter";
  exportLandscape: boolean;
  exportMargins: "narrow" | "normal" | "wide";
  /** In points. */
  exportFontSize: number;
  exportColors: "white" | "theme";
  exportPageNumbers: boolean;
  exportContents: boolean;
  exportTitle: boolean;
  exportNewPage: boolean;
  exportOpen: boolean;
}

/** Defaults — must mirror the Rust `Settings::default()`. */
export const DEFAULT_SETTINGS: Settings = {
  look: 1,
  theme: "dark",
  colors: {},
  editorFontSize: 18,
  editorFontFamily: "serif",
  headingFontFamily: "",
  codeFontFamily: "mono",
  editorLineHeight: 1.6,
  readableLineWidth: true,
  contentWidth: 720,
  lineWrap: true,
  spellcheck: false,
  lineNumbers: false,
  autoPair: true,
  indentWithTabs: false,
  tabSize: 4,
  defaultView: "edit",
  newNoteLocation: "current",
  autosaveMs: 600,
  confirmDelete: true,
  highlightActiveLine: false,
  showMarkup: false,
  reopenLastVault: true,
  showMdExtension: false,
  gitEnabled: true,
  gitAutoCommitMinutes: 0,
  gitDescription: false,
  confirmDiscard: true,
  exportFormat: "pdf",
  exportCombine: true,
  exportStripFrontmatter: false,
  exportPaper: "a4",
  exportLandscape: false,
  exportMargins: "normal",
  exportFontSize: 11,
  exportColors: "white",
  exportPageNumbers: true,
  exportContents: false,
  exportTitle: true,
  exportNewPage: false,
  exportOpen: true,
};

/** App version + config location (from the `app_info` command). */
/** What the backend can't draw itself: Mermaid diagrams (by source), images, formulas and,
 * for a PDF, characters its fonts lack. */
export interface ExportImagesNeeded {
  diagrams: string[];
  /** Paths of images in the vault. */
  pictures: string[];
  /** With their `$` or `$$` signs. */
  formulas: string[];
  glyphs: string[];
}

/** An image drawn for export. */
export interface Drawing {
  /** PNG or JPEG in base64, without a data-URL prefix. */
  data: string;
  /** Size on the screen, in CSS pixels. */
  width: number;
  height: number;
}

/** Its sizes are for the text around it being 1 high ("em"). */
export interface FormulaDrawing extends Drawing {
  /** How much of its height is under the line that the text stands on. */
  below: number;
}

/** What `ExportImagesNeeded` lists, drawn, by the same strings. */
export interface ExportImages {
  diagrams: Record<string, Drawing>;
  pictures: Record<string, Drawing>;
  formulas: Record<string, FormulaDrawing>;
  /** PNGs in base64. */
  glyphs: Record<string, string>;
}

/** A file that an export makes, with its notes as they are written. */
export interface SourceFile {
  name: string;
  notes: { path: string; name: string; content: string }[];
}

/** A page of paper and its margins, in points. */
export interface PaperPage {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** What to export and how, for the files that the backend makes by itself. */
export interface ExportOptions {
  scope: "note" | "folder" | "vault";
  /** Of the note or the folder; "" for the vault. */
  path: string;
  combine: boolean;
  stripFrontmatter: boolean;
  format: Settings["exportFormat"];
  title: boolean;
  contents: boolean;
  newPage: boolean;
  pageNumbers: boolean;
  fontSize: number;
  page: PaperPage;
  /** The way Word knows them. */
  fonts: { text: string; headings: string; code: string };
}

/** What a printed PDF gets besides what is on its pages. Colours go from 0 to 1. */
export interface PdfFinish {
  title: string;
  page: PaperPage;
  numbers: [number, number, number] | null;
  background: [number, number, number] | null;
  headings: { level: number; text: string }[];
}

export interface AppInfo {
  version: string;
  configPath: string | null;
}

/** Git state of the current vault (mirrors the Rust `GitStatus`). */
export interface GitStatus {
  /** The vault is its own Git repository. */
  isRepo: boolean;
  /** At least one commit exists (Discard has a baseline). */
  hasHead: boolean;
  /** Files changed since the last commit. */
  filesChanged: number;
  /** Lines inserted since the last commit. */
  added: number;
  /** Lines deleted since the last commit. */
  removed: number;
  /** Where the vault is on GitHub, if it is connected. */
  github: SharedVault | null;
}

/** A vault that is on GitHub too. */
export interface SharedVault {
  url: string;
  /** Commits that GitHub doesn't have yet. */
  unsent: number;
  /** Files that are too big for it. */
  leftOut: string[];
}

/** A code to type on a page of GitHub. */
export interface SignIn {
  code: string;
  url: string;
  /** Seconds until it can be asked whether it was typed. */
  pause: number;
}

export type SignInProgress = { kind: "waiting"; pause: number } | { kind: "done"; login: string };

export interface GitHubRepo {
  /** With the name of its owner: "ana/notes". */
  name: string;
  url: string;
  isPrivate: boolean;
}

/** The repositories that CreWrite may use. */
export interface GitHubRepos {
  list: GitHubRepo[];
  /** The address that the vault has from another program. */
  known: string | null;
  /** The pages where a new one is made, and where CreWrite is let to use it. */
  create: string;
  allow: string;
}

/** A piece of a note that was changed in two places. */
export type ClashPiece =
  | { kind: "settled"; text: string }
  /** Both have changed this one. */
  | { kind: "clash"; ours: string; theirs: string };

export type ClashPick = "ours" | "theirs" | "both";

/** Notes in which the user has to choose, between two versions of the vault. */
export interface Clashes {
  ours: string;
  theirs: string;
  files: { path: string; pieces: ClashPiece[] }[];
}

/** What the user chose, one pick for each clash of a note. */
export interface SyncAnswer {
  ours: string;
  theirs: string;
  files: { path: string; picks: ClashPick[] }[];
}

export type SyncOutcome =
  /** All of it is here now: `got` files have changed. */
  | { kind: "same"; got: number }
  | ({ kind: "clashes" } & Clashes);

/** A version of the vault, and the name a file had in it (null: the whole vault). */
export interface Place {
  id: string;
  path: string | null;
}

export interface Version extends Place {
  title: string;
  description: string;
  /** When it was committed, in milliseconds since 1970. */
  time: number;
  files: number;
  added: number;
  removed: number;
}

export interface History {
  /** The newest first. */
  versions: Version[];
  /** Where the older ones start. */
  next: Place | null;
}

/** What changed in a file, in one version. */
export interface FileChange {
  path: string;
  /** The name before, if it was renamed. */
  oldPath: string | null;
  kind: "new" | "changed" | "deleted";
  added: number;
  removed: number;
  isText: boolean;
  /** The changed parts: lines with "+", "-" or " " before each. */
  parts: [sign: string, text: string][][];
  /** There are more changed lines than given. */
  isCut: boolean;
  /** The version it can be got back from. */
  source: Place | null;
}

export interface Changes {
  files: FileChange[];
  /** How many more files have changed. */
  more: number;
}

/** What was deleted at once, on a phone. Mirrors `Deletion` in Rust. */
export interface Deletion {
  /** When, in milliseconds since 1970. */
  time: number;
  /** The paths that the files had. */
  files: string[];
}

/** A tag with its note count. */
export interface TagCount {
  tag: string;
  count: number;
}

/** A node in the relationship graph. */
export interface GraphNode {
  id: string;
  label: string;
  tags: string[];
  degree: number;
}

/** A directed edge (source links to target). */
export interface GraphEdge {
  source: string;
  target: string;
}

/** The full graph payload for the Graph View. */
export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Normalized filesystem change pushed from the Rust watcher. */
export interface ChangeEvent {
  kind: "created" | "modified" | "removed" | "other";
  /** Vault-relative, forward-slash paths affected. */
  paths: string[];
}

/** Shape of a rejected `invoke(...)` — matches `AppError`'s Serialize impl. */
export interface AppError {
  kind:
    | "NoVaultOpen"
    | "PathOutsideVault"
    | "InvalidPath"
    | "NotMarkdown"
    | "NotFound"
    | "AlreadyExists"
    | "Conflict"
    | "Io"
    | "Watcher"
    | "LockPoisoned"
    | string;
  message: string;
}

/** Type guard so callers can branch on a backend error safely. */
export function isAppError(err: unknown): err is AppError {
  return (
    typeof err === "object" &&
    err !== null &&
    "kind" in err &&
    "message" in err
  );
}
