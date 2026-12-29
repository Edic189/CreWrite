// App entry point: builds the split-pane shell, wires the toolbar/tree/editor
// to the typed API in `api.ts`, and keeps the UI in sync with the Rust file
// watcher. Vanilla TS — DOM is constructed imperatively, state lives in store.

import "./styles.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";

import * as api from "./api";
import { NoteSession } from "./noteSession";
import { changesTree, movedPath } from "./paths";
import { getState, setState } from "./store";
import {
  DEFAULT_SETTINGS,
  isAppError,
  type AppInfo,
  type ChangeEvent,
  type Drawing,
  type ExportImages,
  type FileNode,
  type LinkChanges,
  type TextHit,
  type NoteRef,
  type Settings,
  type VaultInfo,
} from "./types";
import { Editor } from "./ui/editor";
import { ExportPanel, type ExportOptions } from "./ui/export";
import { GraphView } from "./ui/graph";
import { iconSvg } from "./ui/icons";
import { glyphToPngBase64 } from "./ui/glyphImage";
import { drawMermaid } from "./ui/mermaidImage";
import { confirmDialog, promptText } from "./ui/modal";
import { imageName, readBase64 } from "./ui/pasteImages";
import { quickOpen } from "./ui/quickOpen";
import { Preview } from "./ui/preview";
import { GitPanel } from "./ui/git";
import { SettingsPanel } from "./ui/settings";
import { expandFolder, expandTo, renderTree } from "./ui/tree";
import { drawVaultImage } from "./ui/vaultImage";

/** Trailing-edge debounce. */
function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  ms: number,
): (...args: A) => void {
  let timer: number | null = null;
  return (...args: A) => {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
}

// ---------------------------------------------------------------------------
// Shell markup
// ---------------------------------------------------------------------------

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <div class="layout">
    <aside class="sidebar">
      <header class="sidebar-header">
        <span class="vault-name" id="vault-name">No vault</span>
        <div class="sidebar-actions">
          <button id="btn-graph" title="Graph view" disabled></button>
          <button id="btn-export" title="Export…" disabled></button>
          <button id="btn-compile" title="Compile folder into one file" disabled></button>
          <button id="btn-new-folder" title="New folder" disabled></button>
          <button id="btn-new" title="New note" disabled></button>
          <button id="btn-rename" title="Rename selected" disabled></button>
          <button id="btn-delete" title="Delete selected" disabled></button>
          <button id="btn-open" title="Open vault"></button>
        </div>
      </header>
      <input
        id="sidebar-search"
        class="sidebar-search"
        type="text"
        placeholder="Search notes…"
        spellcheck="false"
        disabled
      />
      <nav class="tree" id="tree">
        <div class="empty-hint">Open a vault to begin.</div>
      </nav>
      <div class="search-results" id="search-results" hidden></div>
      <div id="git-mount"></div>
      <footer class="sidebar-footer">
        <button id="btn-settings" title="Settings"></button>
      </footer>
    </aside>
    <main class="editor-pane">
      <header class="editor-header">
        <span class="note-title" id="note-title">—</span>
        <div class="editor-header-right">
          <span class="editor-stats" id="editor-stats"></span>
          <span class="save-status" id="save-status"></span>
          <button id="btn-preview" class="toggle-btn" title="Show preview"></button>
        </div>
      </header>
      <input
        id="inline-title"
        class="inline-title"
        type="text"
        placeholder="Untitled"
        spellcheck="false"
        hidden
        disabled
      />
      <div class="conflict-bar" id="conflict-bar" role="alert" hidden>
        <span class="conflict-text">This note was changed outside CreWrite while you were editing. Autosave is paused.</span>
        <button class="modal-btn" id="conflict-mine" title="Overwrite the file with your version">Keep mine</button>
        <button class="modal-btn" id="conflict-disk" title="Load the file's version and drop your edits">Use theirs</button>
        <button class="modal-btn primary" id="conflict-both" title="Load the file's version and save yours as a copy next to it">Keep both</button>
      </div>
      <div class="editor-body mode-edit" id="editor-body">
        <div class="editor-mount" id="editor-mount"></div>
        <div class="preview" id="preview"></div>
      </div>
      <section class="context-panel" id="context-panel">
        <header class="context-header">
          <span class="context-title" id="context-title">Backlinks</span>
          <button id="btn-tags" class="toggle-btn" title="All tags"></button>
        </header>
        <div class="context-list" id="context-list"></div>
      </section>
    </main>
  </div>
`;

const el = {
  vaultName: document.querySelector<HTMLSpanElement>("#vault-name")!,
  btnGraph: document.querySelector<HTMLButtonElement>("#btn-graph")!,
  btnExport: document.querySelector<HTMLButtonElement>("#btn-export")!,
  btnCompile: document.querySelector<HTMLButtonElement>("#btn-compile")!,
  btnNewFolder: document.querySelector<HTMLButtonElement>("#btn-new-folder")!,
  btnNew: document.querySelector<HTMLButtonElement>("#btn-new")!,
  btnRename: document.querySelector<HTMLButtonElement>("#btn-rename")!,
  btnDelete: document.querySelector<HTMLButtonElement>("#btn-delete")!,
  btnOpen: document.querySelector<HTMLButtonElement>("#btn-open")!,
  sidebarSearch: document.querySelector<HTMLInputElement>("#sidebar-search")!,
  tree: document.querySelector<HTMLElement>("#tree")!,
  searchResults: document.querySelector<HTMLDivElement>("#search-results")!,
  noteTitle: document.querySelector<HTMLSpanElement>("#note-title")!,
  inlineTitle: document.querySelector<HTMLInputElement>("#inline-title")!,
  editorStats: document.querySelector<HTMLSpanElement>("#editor-stats")!,
  saveStatus: document.querySelector<HTMLSpanElement>("#save-status")!,
  btnPreview: document.querySelector<HTMLButtonElement>("#btn-preview")!,
  conflictBar: document.querySelector<HTMLDivElement>("#conflict-bar")!,
  conflictMine: document.querySelector<HTMLButtonElement>("#conflict-mine")!,
  conflictDisk: document.querySelector<HTMLButtonElement>("#conflict-disk")!,
  conflictBoth: document.querySelector<HTMLButtonElement>("#conflict-both")!,
  editorBody: document.querySelector<HTMLDivElement>("#editor-body")!,
  editorMount: document.querySelector<HTMLDivElement>("#editor-mount")!,
  preview: document.querySelector<HTMLDivElement>("#preview")!,
  btnTags: document.querySelector<HTMLButtonElement>("#btn-tags")!,
  contextTitle: document.querySelector<HTMLSpanElement>("#context-title")!,
  contextList: document.querySelector<HTMLDivElement>("#context-list")!,
  btnSettings: document.querySelector<HTMLButtonElement>("#btn-settings")!,
  gitMount: document.querySelector<HTMLDivElement>("#git-mount")!,
};

// Material Symbols icons for the toolbar controls (replaces emoji glyphs).
el.btnGraph.innerHTML = iconSvg("hub");
el.btnExport.innerHTML = iconSvg("download");
el.btnCompile.innerHTML = iconSvg("merge");
el.btnNewFolder.innerHTML = iconSvg("createNewFolder");
el.btnNew.innerHTML = iconSvg("noteAdd");
el.btnRename.innerHTML = iconSvg("rename");
el.btnDelete.innerHTML = iconSvg("delete");
el.btnOpen.innerHTML = iconSvg("folderOpen");
el.btnPreview.innerHTML = iconSvg("visibility");
el.btnTags.innerHTML = iconSvg("tag");
el.btnSettings.innerHTML = iconSvg("settings");

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

const editor = new Editor(el.editorMount, {
  onInput: markEditing,
  onChange: () => void session.save(),
  onSaveShortcut: () => {
    void session.save().then((result) => result === "saved" && setSaveStatus("Saved"));
  },
  getLinkTargets: noteNames,
  getTags: () => cachedTags,
  onImages: (images) => void insertImages(images),
});

// Owns saving the open note: autosave, leaving a note, and outside changes.
const session = new NoteSession({
  read: api.readNote,
  write: api.writeNote,
  writeCopy: writeConflictCopy,
  getText: () => editor.getContent(),
  replaceText: (content) => {
    editor.replaceContent(content);
    refreshEditorStats();
    void updatePreview();
  },
  // Links/tags may have changed — rebuild the index once edits settle.
  onSaved: () => scheduleIndexRefresh(),
  onConflict: (active) => {
    el.conflictBar.hidden = !active;
    if (active) setSaveStatus("⚠ Not saved — changed on disk");
  },
  onStatus: setSaveStatus,
  onError: reportError,
});

const preview = new Preview(el.preview, {
  onOpenPath: (path, place) => void openLink(path, place),
  onMissingLink: (target) => void createMissingNote(target),
  onTag: (tag) => void showTagResults(tag),
  onToggleTask: (index) => void toggleTask(index),
  onOpenExternal: (url) => void openExternal(url),
});
// Editor vs. preview are mutually exclusive (no split): false = edit, true =
// reading/preview. Start in edit mode.
let previewMode = false;
// The line at the top of the pane when it was last switched to.
let switchedAt = 0;

// The "active directory" new notes/folders are created into, and the drop
// fallback. "" = vault root. Set by clicking a folder or opening a note.
let selectedDir = "";

// The last-selected tree item — the target of the Delete button. Set when a
// folder is selected or a note is opened; the confirm dialog names it.
let selectedEntry: { path: string; isDir: boolean } | null = null;

// Tag names cached for the editor's `#` autocomplete (note names come straight
// from the tree). Refreshed on vault open and after the index rebuilds.
let cachedTags: string[] = [];

const graph = new GraphView(document.body, {
  onOpenNote: (path) => void openNote(path),
});

// User settings — defaults mirror the Rust `Settings::default()`. Replaced by
// the persisted values during init(); behavior fields are read at action time.
let settings: Settings = { ...DEFAULT_SETTINGS };

// Editor font choices map to CSS font stacks (applied via the --editor-font var).
const FONT_STACKS: Record<Settings["editorFontFamily"], string> = {
  mono: "var(--font-mono)",
  sans: "var(--font-ui)",
  serif: 'Georgia, Cambria, "Times New Roman", serif',
};

// Persisting on every keystroke of a color drag would spam the disk, so debounce
// the write; the visual apply (applySettings) still runs instantly per change.
const persistSettings = debounce((s: Settings) => void api.setSettings(s), 400);

const settingsPanel = new SettingsPanel(document.body, {
  onChange: (next) => {
    settings = next;
    applySettings(next);
    persistSettings(next);
  },
});

// --- Git panel (in-app vault versioning) -----------------------------------

const gitPanel = new GitPanel(el.gitMount, {
  onInit: () => void gitInitVault(),
  onCommit: () => void gitCommitVault(),
  onDiscard: () => void gitDiscardVault(),
});

// Auto-commit timer (0 = off). Reconfigured whenever the setting changes.
let autoCommitTimer: number | null = null;
let autoCommitMinutes = -1;
let lastGitEnabled = true; // tracks gitEnabled so we only re-render on a real toggle
function configureAutoCommit(minutes: number): void {
  if (minutes === autoCommitMinutes) return; // no change
  autoCommitMinutes = minutes;
  if (autoCommitTimer !== null) {
    window.clearInterval(autoCommitTimer);
    autoCommitTimer = null;
  }
  if (minutes > 0) {
    autoCommitTimer = window.setInterval(() => void autoCommitTick(), minutes * 60_000);
  }
}

/** If the vault is a repo with changes, commit them (used by the auto-commit timer). */
async function autoCommitTick(): Promise<void> {
  if (!getState().vaultRoot) return;
  try {
    const status = await api.gitStatus();
    if (status.isRepo && status.filesChanged > 0) {
      gitPanel.render(await api.gitCommit(`Auto-commit — ${new Date().toLocaleString()}`));
    }
  } catch (err) {
    console.warn("[auto-commit]", err); // non-critical
  }
}

/** Re-read and render the vault's Git status (hidden when no vault is open). */
async function refreshGitStatus(): Promise<void> {
  if (!settings.gitEnabled || !getState().vaultRoot) {
    gitPanel.render(null); // Git turned off, or no vault open
    return;
  }
  try {
    gitPanel.render(await api.gitStatus());
  } catch (err) {
    console.warn("[gitStatus]", err); // non-critical; leave the panel as-is
  }
}

async function gitInitVault(): Promise<void> {
  try {
    gitPanel.render(await api.gitInit());
    setSaveStatus("Git repository created");
  } catch (err) {
    reportError("gitInit", err);
  }
}

async function gitCommitVault(): Promise<void> {
  const message = await promptText({
    title: "Commit message",
    value: `Notes — ${new Date().toLocaleString()}`,
    confirmLabel: "Commit",
  });
  if (!message) return; // cancelled or left empty
  try {
    setSaveStatus("Committing…");
    gitPanel.render(await api.gitCommit(message));
    setSaveStatus("Committed");
  } catch (err) {
    reportError("gitCommit", err);
  }
}

async function gitDiscardVault(): Promise<void> {
  // So a new note goes to the Trash with its latest text.
  if (!(await leaveNote())) return;
  try {
    const created = await api.gitNewFiles();
    const count = `${created.length} new file${created.length === 1 ? "" : "s"}`;
    if (settings.confirmDiscard) {
      let message = "Every file goes back to the last commit, and edits made since then are lost for good.";
      if (created.length > 0) {
        const more = created.length > 5 ? ` and ${created.length - 5} more` : "";
        message += ` ${count} will be moved to the Trash: ${created.slice(0, 5).join(", ")}${more}.`;
      }
      const ok = await confirmDialog({
        title: "Discard all changes?",
        message,
        confirmLabel: "Discard changes",
        danger: true,
      });
      if (!ok) return;
    }
    // No autosave may land between the discard and the reload.
    await session.exclusive(async () => {
      gitPanel.render(await api.gitDiscard());
      await reloadAfterDiskChange(); // the working tree changed on disk
    });
    setSaveStatus(created.length > 0 ? `Changes discarded, ${count} moved to Trash` : "Changes discarded");
  } catch (err) {
    reportError("gitDiscard", err);
  }
}

/** Re-sync the UI after files change on disk underneath us (e.g. git discard). */
async function reloadAfterDiskChange(): Promise<void> {
  try {
    setState({ tree: await api.readVaultTree() });
    refreshTreeView();
    const { activePath } = getState();
    if (activePath) {
      try {
        const content = await api.readNote(activePath);
        session.open(activePath, content);
        editor.replaceContent(content);
        void updatePreview();
      } catch {
        closeActiveNote(); // the open note no longer exists
      }
    }
    refreshEditorStats();
    await api.refreshIndex();
    await refreshContext();
    await refreshTagCache();
  } catch (err) {
    reportError("reloadAfterDiskChange", err);
  }
}

/** Apply settings that have a live visual/editor effect (others read on use). */
function applySettings(s: Settings): void {
  const root = document.documentElement;
  root.setAttribute("data-theme", s.theme);
  applyAccent(s.accentColor);
  root.style.setProperty("--editor-font-size", `${s.editorFontSize}px`);
  root.style.setProperty("--editor-font", FONT_STACKS[s.editorFontFamily] ?? FONT_STACKS.mono);
  root.style.setProperty("--editor-line-height", String(s.editorLineHeight));
  root.style.setProperty("--content-width", `${s.contentWidth}px`);
  root.classList.toggle("readable-width", s.readableLineWidth);
  // Clear any zoom left by an older build that had the (removed) UI-scale setting.
  root.style.removeProperty("zoom");
  editor.setLineWrap(s.lineWrap);
  editor.setSpellcheck(s.spellcheck);
  editor.setLineNumbers(s.lineNumbers);
  editor.setAutoPair(s.autoPair);
  editor.setActiveLineHighlight(s.highlightActiveLine);
  editor.setIndent(s.tabSize, s.indentWithTabs);
  editor.setAutosaveDelay(s.autosaveMs);
  configureAutoCommit(s.gitEnabled ? s.gitAutoCommitMinutes : 0);
  if (s.gitEnabled !== lastGitEnabled) {
    lastGitEnabled = s.gitEnabled;
    void refreshGitStatus(); // show or hide the Git panel
  }
  refreshTreeView(); // reflect the show-extensions setting
}

/** Apply a custom accent (deriving hover/contrast/active-line), or clear it. */
function applyAccent(hex: string | null): void {
  const root = document.documentElement;
  const props = ["--accent", "--accent-hover", "--accent-text", "--accent-contrast", "--active-line"];
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
    for (const p of props) root.style.removeProperty(p); // fall back to the theme
    return;
  }
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = relLuminance(r, g, b);
  root.style.setProperty("--accent", hex);
  // Lift dark accents toward white on hover; settle light accents toward black.
  root.style.setProperty(
    "--accent-hover",
    lum < 0.5 ? mixHex(r, g, b, 255, 255, 255, 0.16) : mixHex(r, g, b, 0, 0, 0, 0.14),
  );
  root.style.setProperty("--accent-text", hex);
  root.style.setProperty("--accent-contrast", lum > 0.55 ? "#10171f" : "#ffffff");
  root.style.setProperty("--active-line", `rgba(${r}, ${g}, ${b}, 0.1)`);
}

/** WCAG relative luminance (0 = black, 1 = white). */
function relLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Mix an rgb color toward (tr,tg,tb) by `amt` (0..1) → "#rrggbb". */
function mixHex(
  r: number, g: number, b: number,
  tr: number, tg: number, tb: number,
  amt: number,
): string {
  const ch = (a: number, t: number) => Math.round(a + (t - a) * amt).toString(16).padStart(2, "0");
  return `#${ch(r, tr)}${ch(g, tg)}${ch(b, tb)}`;
}

const exportPanel = new ExportPanel(document.body, {
  onExport: (opts) => void runExport(opts),
});

/** Save pasted or dropped images to the vault, and show them at the cursor. */
async function insertImages(images: File[]): Promise<void> {
  const note = getState().activePath;
  if (note === null) return;
  setSaveStatus(images.length === 1 ? "Saving image…" : `Saving ${images.length} images…`);
  const embeds: string[] = [];
  let error: unknown = null;
  for (const image of images) {
    try {
      const name = await api.saveImage(imageName(image, new Date()), image.type, await readBase64(image));
      embeds.push(`![[${name}]]`);
    } catch (err) {
      error = err;
    }
  }
  if (embeds.length > 0 && getState().activePath === note) {
    editor.insert(embeds.join("\n"));
    await session.save();
  } else if (embeds.length > 0) {
    // Another note was opened meanwhile, and the image isn't for that one.
    setSaveStatus(`Not shown in a note, but saved: ${embeds.join(" ")}`);
  }
  if (error !== null) reportError("save image", error);
}

/** Draw what the export can't: diagrams, images, and characters that the PDF fonts
 * lack. Where one fails, the file gets the diagram's source, the image's description
 * or an empty box. Returns how many diagrams and images that is. */
async function drawExportImages(opts: ExportOptions, images: ExportImages): Promise<number> {
  const needed = await api.exportImagesNeeded(
    opts.scope,
    opts.path,
    opts.combine,
    opts.stripFrontmatter,
    opts.format,
  );
  for (const glyph of needed.glyphs) images.glyphs[glyph] = glyphToPngBase64(glyph);

  const total = needed.diagrams.length + needed.pictures.length;
  let done = 0;
  let failed = 0;
  const drawAll = async (
    keys: string[],
    draw: (key: string) => Promise<Drawing>,
    drawings: Record<string, Drawing>,
  ) => {
    for (const key of keys) {
      setSaveStatus(`Preparing image ${++done} of ${total}…`);
      try {
        drawings[key] = await draw(key);
      } catch (e) {
        failed++;
        console.warn("drawing for export failed", key, e);
      }
    }
  };
  await drawAll(needed.diagrams, drawMermaid, images.diagrams);
  await drawAll(needed.pictures, drawVaultImage, images.pictures);
  if (total) setSaveStatus("Exporting…");
  return failed;
}

/** Run a built-in export (DOCX/PDF generated in Rust, saved via a dialog). */
async function runExport(opts: ExportOptions): Promise<void> {
  try {
    setSaveStatus("Exporting…");
    const images: ExportImages = { diagrams: {}, pictures: {}, glyphs: {} };
    const failed = await drawExportImages(opts, images);
    const count = await api.exportDocuments(
      opts.scope,
      opts.path,
      opts.combine,
      opts.stripFrontmatter,
      opts.format,
      images,
    );
    if (count == null) {
      setSaveStatus("Saved");
      return;
    }
    const missing = failed ? ` · ${failed} image${failed === 1 ? "" : "s"} could not be included` : "";
    setSaveStatus(`Exported ${count} file${count === 1 ? "" : "s"}${missing}`);
  } catch (err) {
    reportError("export", err);
  }
}

// Context panel (backlinks / tag results / all tags) state, so we can refresh
// the right view after the index rebuilds.
type ContextMode = "backlinks" | "tag" | "tags";
let contextMode: ContextMode = "backlinks";
let currentTag: string | null = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Surface a backend error in a uniform way (console + status line). */
function reportError(context: string, err: unknown): void {
  const msg = isAppError(err) ? `${err.kind}: ${err.message}` : String(err);
  console.error(`[${context}]`, err);
  el.saveStatus.textContent = `⚠ ${msg}`;
  el.saveStatus.classList.add("error");
}

function clearError(): void {
  el.saveStatus.classList.remove("error");
}

function setSaveStatus(text: string): void {
  clearError();
  el.saveStatus.textContent = text;
}

/** Filename of a note path, without its `.md`/`.markdown` extension. */
function noteName(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.(md|markdown)$/i, "");
}

/** Parent directory of a path ("" if at the vault root). */
function parentDir(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

/** Sync the editable inline title to the active note (hidden when none). */
function setInlineTitle(path: string | null): void {
  if (!path) {
    el.inlineTitle.hidden = true;
    el.inlineTitle.disabled = true;
    el.inlineTitle.value = "";
    return;
  }
  el.inlineTitle.hidden = false;
  el.inlineTitle.disabled = false;
  el.inlineTitle.value = noteName(path);
}

/**
 * Rename or move an entry, with the links to it, and keep the open note and the
 * selection pointing at their files if they were (or were inside) that entry.
 * Saves wait until all is done, so none can recreate the file at its old path.
 */
async function renameOnDisk(from: string, to: string): Promise<void> {
  const links = await session.exclusive(async () => {
    const open = getState().activePath;
    const { tree, links } = await api.renameEntry(
      from,
      to,
      open ? { path: open, content: editor.getContent() } : null,
    );
    setState({ tree });
    const { activePath } = getState();
    const moved = activePath && movedPath(activePath, from, to);
    if (moved !== activePath) {
      setState({ activePath: moved });
      el.noteTitle.textContent = moved;
      setInlineTitle(moved);
    }
    selectedDir = movedPath(selectedDir, from, to);
    recentNotes = recentNotes.map((path) => movedPath(path, from, to));
    if (selectedEntry) {
      selectedEntry = { ...selectedEntry, path: movedPath(selectedEntry.path, from, to) };
    }
    if (links.openLinks && (await retargetOpenNote(links.openLinks))) {
      links.updated++;
    }
    return links;
  });

  void updatePreview(); // links may lead elsewhere now
  refreshTreeView();
  await refreshContext();
  const saved = await session.save(); // before the message below, or it's replaced
  const notes = (n: number) => `${n} note${n === 1 ? "" : "s"}`;
  if (links.failed.length > 0) {
    reportError("rename", {
      kind: "Io",
      message: `Renamed, but links couldn't be updated in ${links.failed.join(", ")}`,
    });
  } else if (links.unlinkable) {
    setSaveStatus("Renamed, but links to it are broken: a link can't contain # ^ [ ] |");
  } else if (saved === "saved") {
    setSaveStatus(links.updated ? `Renamed · links updated in ${notes(links.updated)}` : "Renamed");
  }
}

/** Update the links in the open note's text, saved or not. False if there was
 * nothing to change, or another note was opened meanwhile. */
async function retargetOpenNote(links: LinkChanges): Promise<boolean> {
  const { activePath } = getState();
  for (;;) {
    const current = editor.getContent();
    const updated = await api.retargetLinks(current, links);
    if (getState().activePath !== activePath) return false;
    if (editor.getContent() !== current) continue; // typed meanwhile
    if (updated === current) return false;
    editor.replaceContent(updated);
    markEditing();
    return true;
  }
}

/** Rename the active note to `newName` (kept in its current folder). */
async function renameActiveNote(newName: string): Promise<void> {
  const { activePath } = getState();
  if (!activePath) return;
  const current = noteName(activePath);
  const name = newName.trim();

  if (!name || name === current) {
    el.inlineTitle.value = current; // no-op: restore display
    return;
  }
  if (/[/\\]/.test(name)) {
    reportError("rename", { kind: "InvalidPath", message: "Name can't contain slashes" });
    el.inlineTitle.value = current;
    return;
  }

  const dir = parentDir(activePath);
  const dest = `${dir ? `${dir}/` : ""}${name}.md`;
  try {
    await renameOnDisk(activePath, dest);
  } catch (err) {
    el.inlineTitle.value = current;
    reportError("renameActiveNote", err);
  }
}

function refreshTreeView(): void {
  const { tree } = getState();
  renderTree(
    el.tree,
    tree,
    { selectedPath: selectedEntry?.path ?? null, showExtensions: settings.showMdExtension },
    {
      onOpenFile: (p) => void openNote(p),
      onSelectDir: (p) => {
        selectedDir = p;
        selectedEntry = p ? { path: p, isDir: true } : null;
        refreshTreeView();
      },
      onMove: (from, toDir) => void moveEntry(from, toDir),
    },
  );
  // Keep search results in sync if a query is active.
  if (el.sidebarSearch.value.trim()) runSearch(el.sidebarSearch.value);
}

// --- Editor support (dirty flag + autocomplete data) -----------------------

/** Mark the active note as having unsaved edits (called on every keystroke). */
function markEditing(): void {
  const { dirty, activePath } = getState();
  if (activePath && !dirty) {
    setState({ dirty: true });
    setSaveStatus("Editing…");
  }
  refreshEditorStats();
}

/** Live word + character count for the open note (cleared when none is open). */
function refreshEditorStats(): void {
  if (!getState().activePath) {
    el.editorStats.textContent = "";
    return;
  }
  const text = editor.getContent().replace(/\r\n/g, "\n");
  const words = (text.trim().match(/\S+/g) ?? []).length;
  const chars = [...text].length; // count code points, not UTF-16 units
  el.editorStats.textContent =
    `${words.toLocaleString()} word${words === 1 ? "" : "s"} · ${chars.toLocaleString()} character${chars === 1 ? "" : "s"}`;
}

/** Unique note names for the editor's `[[` autocomplete. */
function noteNames(): string[] {
  const { tree } = getState();
  if (!tree) return [];
  const files: { path: string; name: string }[] = [];
  flattenFiles(tree, files);
  return [...new Set(files.map((f) => f.name))].sort((a, b) => a.localeCompare(b));
}

/** Refresh the cached tag list used by the editor's `#` autocomplete. */
async function refreshTagCache(): Promise<void> {
  try {
    cachedTags = (await api.getTags()).map((tc) => tc.tag);
  } catch {
    /* non-critical; keep the previous cache */
  }
}

// --- Search (names: over the in-memory tree; text: in the backend) ----------

/** Flatten the tree into a list of notes (path + display name). */
function flattenFiles(node: FileNode, out: { path: string; name: string }[]): void {
  for (const child of node.children) {
    if (child.isDir) flattenFiles(child, out);
    else out.push({ path: child.path, name: noteName(child.path) });
  }
}

/** Show the file tree (hide search results). */
function showTree(): void {
  el.tree.hidden = false;
  el.searchResults.hidden = true;
}

/** Text as it is compared in search: without case, and with accents written one
 * way (macOS can store "č" as "c" plus an accent). */
function searchKey(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

// Results of the search in the notes' text, and the query they are for.
let textHits: { query: string; hits: TextHit[] } = { query: "", hits: [] };

/** Show the notes that match in name (at once) or in text (as soon as the backend
 * has looked), or the tree if there is no query. */
function runSearch(query: string): void {
  const q = searchKey(query.trim());
  if (!q || !getState().tree) {
    textHits = { query: "", hits: [] };
    showTree();
    return;
  }
  renderSearchResults(q);
  searchInText(q);
}

const searchInText = debounce((q: string) => {
  void (async () => {
    // Skip queries that were typed over meanwhile, before and after asking.
    const isCurrent = () => searchKey(el.sidebarSearch.value.trim()) === q;
    if (!isCurrent()) return;
    try {
      const hits = await api.searchNotes(q);
      if (!isCurrent()) return;
      textHits = { query: q, hits };
      renderSearchResults(q);
    } catch (err) {
      reportError("search", err);
    }
  })();
}, 150);

function renderSearchResults(q: string): void {
  const { tree } = getState();
  if (!tree) return;
  const files: { path: string; name: string }[] = [];
  flattenFiles(tree, files);

  const byName = files
    .map((f) => {
      const name = searchKey(f.name);
      let score = -1;
      if (name === q) score = 0;
      else if (name.startsWith(q)) score = 1;
      else if (name.includes(q)) score = 2;
      return { ...f, score };
    })
    .filter((f) => f.score >= 0)
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, 100);

  // Until the new ones come, the previous hits stay, so the list doesn't flicker.
  const hits = new Map(textHits.hits.map((hit) => [hit.path, hit]));
  const rows = byName.map((f) => searchRow(f.path, hits.get(f.path)));
  const named = new Set(byName.map((f) => f.path));
  for (const hit of textHits.hits) {
    if (!named.has(hit.path)) rows.push(searchRow(hit.path, hit));
  }

  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-hint";
    empty.textContent = textHits.query === q ? "No matching notes." : "Searching…";
    rows.push(empty);
  }
  el.searchResults.replaceChildren(...rows);
  el.tree.hidden = true;
  el.searchResults.hidden = false;
}

function searchRow(path: string, hit: TextHit | undefined): HTMLElement {
  const span = (className: string, text: string) => {
    const part = document.createElement("span");
    part.className = className;
    part.textContent = text;
    return part;
  };
  const row = document.createElement("div");
  row.className = "search-item";
  row.append(span("search-item-title", noteName(path)), span("search-item-path", path));
  if (hit) {
    const line = span("search-item-text", hit.before);
    line.append(span("search-item-match", hit.matched), hit.after);
    row.append(line);
  }
  row.addEventListener("click", () => void openResult(path, hit));
  return row;
}

/** Open a search result, at the match if it is in the text. */
async function openResult(path: string, hit: TextHit | undefined): Promise<void> {
  if (getState().activePath !== path) await openNote(path);
  if (!hit || getState().activePath !== path) return;
  if (previewMode) {
    await previewShown;
    await preview.reveal(hit.matched);
  } else {
    editor.reveal(hit.from, hit.to);
  }
}

/** Follow a link in the preview to a note, and to `place` in it if there is one. */
async function openLink(path: string, place: string): Promise<void> {
  if (getState().activePath !== path) await openNote(path);
  if (!place || getState().activePath !== path) return;
  await previewShown;
  if (!(await preview.goTo(place))) setSaveStatus(`This note has no "${place}"`);
}

/** Open the first search result (Enter in the search box). */
function openFirstResult(): void {
  el.searchResults.querySelector<HTMLElement>(".search-item")?.click();
}

let previewRequest = 0;
/** Settles when the preview shows the note as it was at the last `updatePreview`. */
let previewShown: Promise<void> = Promise.resolve();

/** Re-render the preview from the current editor buffer (only in preview mode). */
function updatePreview(): Promise<void> {
  previewShown = renderPreview();
  return previewShown;
}

async function renderPreview(): Promise<void> {
  if (!previewMode) return;
  const request = ++previewRequest;
  const { activePath } = getState();
  if (!activePath) {
    preview.setEmpty();
    return;
  }
  try {
    const rendered = await api.renderMarkdown(activePath, editor.getContent());
    // A slower, older render must not replace what's shown now: its checkboxes
    // would toggle tasks in a different note.
    if (request === previewRequest) await preview.render(rendered, activePath);
  } catch (err) {
    reportError("renderMarkdown", err);
  }
}

/** Switch between editing and reading (preview) — full-width, never split. */
function setPreviewMode(enabled: boolean): void {
  previewMode = enabled;
  el.editorBody.classList.toggle("mode-preview", enabled);
  el.editorBody.classList.toggle("mode-edit", !enabled);
  el.btnPreview.classList.toggle("active", enabled);
  el.btnPreview.innerHTML = iconSvg(enabled ? "edit" : "visibility");
  el.btnPreview.title = enabled ? "Back to editing" : "Show preview";
  if (enabled) void updatePreview();
  else editor.focus();
}

/** Switch to the other pane, at the same place in the note. */
function togglePreview(): void {
  const pane = previewMode ? preview : editor;
  // Without scrolling, switching back and forth must not move anything.
  if (!pane.isAt(switchedAt)) switchedAt = pane.topLine();
  if (!previewMode) preview.startAt(switchedAt);
  else if (!editor.isAt(switchedAt)) editor.showLine(switchedAt);
  setPreviewMode(!previewMode);
}

// ---------------------------------------------------------------------------
// Context panel (backlinks / tag results / all tags) + graph
// ---------------------------------------------------------------------------

function contextEmpty(text: string): void {
  el.contextList.replaceChildren();
  const hint = document.createElement("div");
  hint.className = "context-empty";
  hint.textContent = text;
  el.contextList.appendChild(hint);
}

function renderNoteList(refs: NoteRef[]): void {
  if (refs.length === 0) {
    contextEmpty("Nothing here.");
    return;
  }
  el.contextList.replaceChildren();
  for (const ref of refs) {
    const row = document.createElement("div");
    row.className = "context-item";
    const title = document.createElement("span");
    title.className = "context-item-title";
    title.textContent = ref.title;
    const path = document.createElement("span");
    path.className = "context-item-path";
    path.textContent = ref.path;
    row.append(title, path);
    row.addEventListener("click", () => void openNote(ref.path));
    el.contextList.appendChild(row);
  }
}

async function showBacklinks(): Promise<void> {
  contextMode = "backlinks";
  currentTag = null;
  el.contextTitle.textContent = "Backlinks";
  el.btnTags.classList.remove("active");

  const { activePath, vaultRoot } = getState();
  if (!vaultRoot) {
    contextEmpty("Open a vault.");
    return;
  }
  if (!activePath) {
    contextEmpty("No note open.");
    return;
  }
  try {
    const refs = await api.getBacklinks(activePath);
    // Guard against a slower request landing after the user switched notes.
    if (getState().activePath === activePath) renderNoteList(refs);
  } catch (err) {
    reportError("getBacklinks", err);
  }
}

async function showTagResults(tag: string): Promise<void> {
  contextMode = "tag";
  currentTag = tag;
  el.contextTitle.textContent = `#${tag}`;
  el.btnTags.classList.remove("active");
  try {
    renderNoteList(await api.notesWithTag(tag));
  } catch (err) {
    reportError("notesWithTag", err);
  }
}

async function showAllTags(): Promise<void> {
  contextMode = "tags";
  currentTag = null;
  el.contextTitle.textContent = "Tags";
  el.btnTags.classList.add("active");
  try {
    const tags = await api.getTags();
    if (tags.length === 0) {
      contextEmpty("No tags yet.");
      return;
    }
    el.contextList.replaceChildren();
    const cloud = document.createElement("div");
    cloud.className = "tag-cloud";
    for (const t of tags) {
      const chip = document.createElement("span");
      chip.className = "tag-chip";
      chip.textContent = `#${t.tag}`;
      const count = document.createElement("span");
      count.className = "tag-count";
      count.textContent = String(t.count);
      chip.appendChild(count);
      chip.addEventListener("click", () => void showTagResults(t.tag));
      cloud.appendChild(chip);
    }
    el.contextList.appendChild(cloud);
  } catch (err) {
    reportError("getTags", err);
  }
}

/** Re-render whichever context view is currently active. */
async function refreshContext(): Promise<void> {
  if (contextMode === "tag" && currentTag) await showTagResults(currentTag);
  else if (contextMode === "tags") await showAllTags();
  else await showBacklinks();
}

/** Rebuild the index after edits settle, then refresh the context view. */
const scheduleIndexRefresh = debounce(() => {
  void (async () => {
    try {
      await api.refreshIndex();
      await refreshContext();
      await refreshTagCache();
      await refreshGitStatus(); // saved edits change the working tree
    } catch (err) {
      reportError("refreshIndex", err);
    }
  })();
}, 1200);

/** Open an external link in the system browser (never in the app webview). */
async function openExternal(url: string): Promise<void> {
  try {
    await openUrl(url);
  } catch (err) {
    reportError("openExternal", err);
  }
}

async function openGraph(): Promise<void> {
  const { vaultRoot } = getState();
  if (!vaultRoot) return;
  try {
    await api.refreshIndex();
    graph.open(await api.getGraph());
  } catch (err) {
    reportError("getGraph", err);
  }
}

async function createMissingNote(target: string): Promise<void> {
  const path = /\.(md|markdown)$/i.test(target) ? target : `${target}.md`;
  const ok = await confirmDialog({
    title: "Create note?",
    message: `"${target}" doesn't exist yet. Create ${path}?`,
    confirmLabel: "Create",
  });
  if (ok) await createNote(path);
}

/** Toggle a preview task-list checkbox: flip it in the source and persist. */
async function toggleTask(index: number): Promise<void> {
  const { activePath } = getState();
  if (!activePath) return;
  try {
    const current = editor.getContent();
    const updated = await api.toggleTask(current, index);
    // Another note may have been opened while that ran.
    if (updated === current || getState().activePath !== activePath) return;
    if (editor.getContent() !== current) return await toggleTask(index); // edited meanwhile
    editor.replaceContent(updated);
    markEditing();
    await session.save();
    void updatePreview();
  } catch (err) {
    reportError("toggleTask", err);
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** Apply a freshly-opened vault to the UI (shared by picker + by-path open). */
function applyVault(info: VaultInfo): void {
  closeActiveNote();
  setState({ vaultRoot: info.root, tree: info.tree });
  selectedDir = ""; // reset folder context to root
  recentNotes = [];
  selectedEntry = null;
  el.vaultName.textContent = info.root.split(/[\\/]/).pop() || info.root;
  el.vaultName.title = info.root;
  for (const b of [
    el.btnNew,
    el.btnNewFolder,
    el.btnGraph,
    el.btnExport,
    el.btnCompile,
    el.btnRename,
    el.btnDelete,
  ]) {
    b.disabled = false;
  }
  el.sidebarSearch.disabled = false;
  el.sidebarSearch.value = "";
  runSearch("");
  setSaveStatus(takeCopyNotice() ?? "");
  refreshTreeView();
  void showBacklinks();
  void refreshTagCache(); // seed editor #-autocomplete
  void refreshGitStatus(); // show the vault's Git panel
}

/** Open the native folder picker and load the chosen vault. */
async function openVault(): Promise<void> {
  if (!(await leaveNote())) return;
  try {
    // The backend switches vaults as soon as one is picked, so hold saves until
    // the old note is closed — one landing in between would go to the new vault.
    const switched = await session.exclusive(async () => {
      const info = await api.selectVault();
      if (info) applyVault(info);
      return info !== null; // null = user cancelled
    });
    if (!switched) await syncActiveNote();
  } catch (err) {
    reportError("openVault", err);
  }
}

/** Open a vault at a known path (auto-reopen / recent vault). */
async function openVaultByPath(path: string): Promise<void> {
  applyVault(await api.openVault(path));
}

/** Render the empty (no-vault) state with a clickable list of recent vaults. */
async function renderEmptyState(): Promise<void> {
  let recent: string[] = [];
  try {
    recent = await api.getRecentVaults();
  } catch {
    /* no config yet — show the plain hint */
  }

  el.tree.replaceChildren();
  const hint = document.createElement("div");
  hint.className = "empty-hint";
  hint.textContent = recent.length
    ? "Open a vault, or pick a recent one:"
    : "Open a vault to begin.";
  el.tree.appendChild(hint);

  if (recent.length === 0) return;
  const list = document.createElement("div");
  list.className = "recent-list";
  for (const path of recent) {
    const item = document.createElement("div");
    item.className = "recent-item";
    const name = document.createElement("span");
    name.className = "recent-name";
    name.textContent = path.split(/[\\/]/).pop() || path;
    const full = document.createElement("span");
    full.className = "recent-path";
    full.textContent = path;
    item.append(name, full);
    item.addEventListener("click", () => {
      void openVaultByPath(path).catch((err) => reportError("openRecent", err));
    });
    list.appendChild(item);
  }
  el.tree.appendChild(list);
}

/** On launch: load settings, then auto-reopen the last vault or show recents. */
async function init(): Promise<void> {
  // Load + apply settings first so the theme/font are right before anything paints.
  try {
    settings = await api.getSettings();
    applySettings(settings);
  } catch (err) {
    reportError("getSettings", err); // keep defaults
  }

  if (settings.reopenLastVault) {
    try {
      const last = await api.getLastVault();
      if (last) {
        await openVaultByPath(last);
        return;
      }
    } catch (err) {
      reportError("autoReopen", err); // vault gone/moved — fall back to recents
    }
  }
  await renderEmptyState();
}

/** Clear the editor pane (no note open). Unsaved edits are dropped. */
function closeActiveNote(): void {
  session.close();
  el.noteTitle.textContent = "—";
  setInlineTitle(null);
  editor.clear();
  refreshEditorStats();
  preview.setEmpty();
}

/**
 * Store unsaved edits before the editor shows something else. False = stay on
 * the current note. If saving is impossible (e.g. the drive is gone) the user
 * decides, so a broken note can't trap them.
 */
async function leaveNote(): Promise<boolean> {
  if (await session.leave()) return true;
  const { activePath, savedContent } = getState();
  if (!activePath) return true;
  const ok = await confirmDialog({
    title: "Couldn't save this note",
    message: `Your latest edits to "${activePath}" couldn't be written to disk. Leave anyway and lose them?`,
    confirmLabel: "Leave without saving",
    danger: true,
  });
  if (ok) session.open(activePath, savedContent); // nothing left to save
  return ok;
}

let openRequest = 0;

/** Open a note. `isNew`: it was just created, so it is there to be written in. */
async function openNote(path: string, isNew = false): Promise<void> {
  const request = ++openRequest;
  try {
    let content: string;
    do {
      if (!(await leaveNote())) return;
      content = await api.readNote(path);
      if (request !== openRequest) return; // a later click won
    } while (getState().dirty); // typed while the note was loading

    const isFirst = getState().activePath === null;
    session.open(path, content);
    recentNotes = [path, ...recentNotes.filter((recent) => recent !== path)];
    // New notes/folders default to the open note's folder; the note becomes
    // the delete target.
    const slash = path.lastIndexOf("/");
    selectedDir = slash >= 0 ? path.slice(0, slash) : "";
    selectedEntry = { path, isDir: false };
    el.noteTitle.textContent = path;
    setInlineTitle(path);
    setSaveStatus(takeCopyNotice() ?? "Saved");
    editor.setContent(content);
    preview.startAt(0);
    switchedAt = 0;
    refreshEditorStats();
    // The first note opens in the configured view (focuses the editor, or renders
    // the preview). After that the view stays as it is, so following links while
    // reading doesn't switch to editing.
    setPreviewMode(!isNew && (isFirst ? settings.defaultView === "preview" : previewMode));
    refreshTreeView();
    void showBacklinks();
  } catch (err) {
    reportError("openNote", err);
  }
}

// Set when a conflict copy was written, until the user has been told.
let copyWritten = false;

function takeCopyNotice(): string | null {
  const notice = copyWritten ? "Your version was saved as a conflict copy" : null;
  copyWritten = false;
  return notice;
}

/** Save `content` next to `path` as "Name (conflict <date> <time>).md". */
async function writeConflictCopy(path: string, content: string): Promise<void> {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ` +
    `${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
  const dir = parentDir(path);
  const copy = `${dir ? `${dir}/` : ""}${noteName(path)} (conflict ${stamp}).md`;
  const tree = await api.createNote(copy); // fails rather than overwrite
  await api.writeNote(copy, content, "");
  copyWritten = true;
  setState({ tree });
  refreshTreeView();
}

/** Bring the open note in line with its file after an outside change. */
async function syncActiveNote(): Promise<void> {
  const result = await session.syncFromDisk();
  if (result === "reloaded") {
    setSaveStatus("Reloaded from disk");
  } else if (result === "removed") {
    closeActiveNote();
    setSaveStatus("File deleted on disk");
    refreshTreeView();
  }
}

/** Join the active directory with a relative name ("" dir → just the name). */
function inSelectedDir(name: string): string {
  return selectedDir ? `${selectedDir}/${name}` : name;
}

/** Create an empty note called `input` (it can also be a path) and open it. */
async function createNamed(input: string): Promise<void> {
  const named = /\.(md|markdown)$/i.test(input) ? input : `${input}.md`;
  await createNote(settings.newNoteLocation === "root" ? named : inSelectedDir(named));
}

async function createNote(path: string): Promise<void> {
  try {
    const tree = await api.createNote(path);
    expandTo(path);
    setState({ tree });
    refreshTreeView();
    await openNote(path, true);
  } catch (err) {
    reportError("createNote", err);
  }
}

async function newNote(): Promise<void> {
  const { vaultRoot } = getState();
  if (!vaultRoot) return;
  const input = await promptText({
    title: selectedDir ? `New note in ${selectedDir}/` : "New note",
    value: "untitled.md",
    placeholder: "idea.md",
  });
  if (input) await createNamed(input);
}

// The notes opened since the vault was, the last one first.
let recentNotes: string[] = [];
let closeQuickOpen: (() => void) | null = null;

/** Open a note by typing a few letters of its name (⌘O). Again closes it. */
function toggleQuickOpen(): void {
  if (closeQuickOpen) {
    closeQuickOpen();
    return;
  }
  const { tree, activePath } = getState();
  const overlays = document.querySelectorAll<HTMLElement>(".modal-overlay, .settings-overlay, .graph-overlay");
  if (!tree || Array.from(overlays).some((overlay) => !overlay.hidden)) return;

  const notes: { path: string; name: string }[] = [];
  flattenFiles(tree, notes);
  const backToNote = () => {
    closeQuickOpen = null;
    if (!previewMode && activePath) editor.focus();
  };
  closeQuickOpen = quickOpen({
    notes,
    recent: recentNotes.filter((path) => path !== activePath),
    onOpen: (path) => {
      backToNote();
      if (path !== activePath) void openNote(path);
    },
    onCreate: (name) => {
      backToNote();
      void createNamed(name);
    },
    onCancel: backToNote,
  });
}

async function newFolder(): Promise<void> {
  const { vaultRoot } = getState();
  if (!vaultRoot) return;
  const input = await promptText({
    title: selectedDir ? `New folder in ${selectedDir}/` : "New folder",
    placeholder: "ideas",
  });
  if (!input) return;
  const path = inSelectedDir(input);
  try {
    const tree = await api.createFolder(path);
    expandTo(path); // open ancestor folders…
    expandFolder(path); // …and the new folder itself
    setState({ tree });
    refreshTreeView();
  } catch (err) {
    reportError("newFolder", err);
  }
}

/** Compile `dir` into `output`, asking before it replaces a note. Null = kept. */
async function compileTo(dir: string, output: string): Promise<FileNode | null> {
  try {
    return await api.compileFolder(dir, output, false);
  } catch (err) {
    if (!isAppError(err) || err.kind !== "AlreadyExists") throw err;
  }
  const ok = await confirmDialog({
    title: "Replace existing note?",
    message: `"${output}" already exists. Compiling will replace everything in it.`,
    confirmLabel: "Replace",
    danger: true,
  });
  return ok ? api.compileFolder(dir, output, true) : null;
}

/** Compile the selected folder's notes into a single file (prompts for name). */
async function compileFolder(): Promise<void> {
  const { vaultRoot } = getState();
  if (!vaultRoot) return;

  // Default the output to a file *outside* the folder (in its parent), named
  // after the folder. "" (root selected) compiles the whole vault.
  const dir = selectedDir;
  const folderName = dir ? dir.split("/").pop()! : "vault";
  const parent = parentDir(dir);
  const defaultOutput = parent ? `${parent}/${folderName}.md` : `${folderName}.md`;

  const input = await promptText({
    title: dir ? `Compile "${dir}/" to…` : "Compile vault to…",
    value: defaultOutput,
    placeholder: "compiled.md",
    confirmLabel: "Compile",
  });
  if (!input) return;
  const output = /\.(md|markdown)$/i.test(input) ? input : `${input}.md`;

  try {
    await session.save(); // the files are read from disk, so include the latest edits
    const tree = await compileTo(dir, output);
    if (!tree) return;
    expandTo(output);
    setState({ tree });
    refreshTreeView();
    await openNote(output); // show the result
  } catch (err) {
    reportError("compileFolder", err);
  }
}

/** Rename the selected note/folder via a popup (kept in its current folder). */
async function renameSelected(): Promise<void> {
  await session.idle(); // a rename from the title field may be about to change it
  const entry = selectedEntry;
  if (!entry) {
    setSaveStatus("Select a note or folder to rename");
    return;
  }

  // Preserve a note's extension; folders have none.
  const ext = entry.isDir ? "" : (entry.path.match(/\.(md|markdown)$/i)?.[0] ?? "");
  const currentName = entry.isDir
    ? (entry.path.split("/").pop() ?? entry.path)
    : noteName(entry.path);

  const input = await promptText({
    title: entry.isDir ? "Rename folder" : "Rename note",
    value: currentName,
    confirmLabel: "Rename",
  });
  if (!input) return;
  const name = input.trim();
  if (!name || name === currentName) return;
  if (/[/\\]/.test(name)) {
    reportError("rename", { kind: "InvalidPath", message: "Name can't contain slashes" });
    return;
  }

  const from = entry.path;
  const parent = parentDir(from);
  const dest = `${parent ? `${parent}/` : ""}${name}${ext}`;
  if (dest === from) return;

  try {
    expandTo(dest);
    if (entry.isDir) expandFolder(dest);
    await renameOnDisk(from, dest);
  } catch (err) {
    reportError("renameSelected", err);
  }
}

/** Move the selected note/folder to the Trash (after confirmation). */
async function deleteSelected(): Promise<void> {
  await session.idle(); // a rename from the title field may be about to change it
  const entry = selectedEntry;
  if (!entry) {
    setSaveStatus("Select a note or folder to delete");
    return;
  }
  const what = entry.isDir
    ? `folder "${entry.path}" and everything inside it`
    : `"${entry.path}"`;
  const ok =
    !settings.confirmDelete ||
    (await confirmDialog({
      title: "Move to Trash?",
      message: `Move ${what} to the Trash?`,
      confirmLabel: "Move to Trash",
    }));
  if (!ok) return;

  try {
    await session.save(); // so the trashed file has the latest edits
    // No autosave may land after the delete — it would recreate the file.
    const tree = await session.exclusive(async () => {
      const updated = await api.deleteEntry(entry.path);
      // If the open note was deleted (directly or via its folder), clear it.
      const { activePath } = getState();
      if (activePath && (activePath === entry.path || activePath.startsWith(`${entry.path}/`))) {
        closeActiveNote();
      }
      return updated;
    });
    // Reset the folder context if it pointed into the deleted path.
    if (selectedDir === entry.path || selectedDir.startsWith(`${entry.path}/`)) {
      selectedDir = "";
    }
    selectedEntry = null;

    setState({ tree });
    refreshTreeView();
    await refreshContext();
    setSaveStatus("Moved to Trash");
  } catch (err) {
    reportError("deleteSelected", err);
  }
}

/** Move a note/folder into `toDir` ("" = vault root) via drag & drop. */
async function moveEntry(fromPath: string, toDir: string): Promise<void> {
  const name = fromPath.split("/").pop();
  if (!name) return;
  const dest = toDir ? `${toDir}/${name}` : name;
  if (dest === fromPath) return; // dropped back into its current location
  // Can't move a folder into itself or one of its descendants.
  if (toDir === fromPath || toDir.startsWith(`${fromPath}/`)) {
    reportError("moveEntry", {
      kind: "InvalidPath",
      message: "Can't move a folder into itself",
    });
    return;
  }
  try {
    expandTo(dest);
    await renameOnDisk(fromPath, dest);
  } catch (err) {
    reportError("moveEntry", err);
  }
}

// ---------------------------------------------------------------------------
// External change sync (Rust file watcher)
// ---------------------------------------------------------------------------

async function handleVaultChanged(event: ChangeEvent): Promise<void> {
  const { activePath, tree } = getState();
  // Structural changes need the tree re-read; new content only the link index.
  if (changesTree(event, tree)) scheduleTreeRefresh();
  else scheduleIndexRefresh();

  // Any kind of event can mean new content: many apps save by writing a new
  // file and renaming it over the old one.
  if (activePath && event.paths.includes(activePath)) await syncActiveNote();
}

/** Show notes added/removed outside the app, once a burst of changes settles. */
const scheduleTreeRefresh = debounce(() => {
  void (async () => {
    try {
      setState({ tree: await api.readVaultTree() });
      refreshTreeView();
    } catch (err) {
      reportError("watcher.refreshTree", err);
    }
    scheduleIndexRefresh();
  })();
}, 200);

// ---------------------------------------------------------------------------
// Wire up
// ---------------------------------------------------------------------------

el.btnOpen.addEventListener("click", () => void openVault());
el.btnNew.addEventListener("click", () => void newNote());
el.btnNewFolder.addEventListener("click", () => void newFolder());
el.btnGraph.addEventListener("click", () => void openGraph());
el.btnSettings.addEventListener("click", () => void openSettings());

/** Gather version/config/vault info for the About tab, then open the panel. */
async function openSettings(): Promise<void> {
  let info: AppInfo = { version: "—", configPath: null };
  try {
    info = await api.appInfo();
  } catch {
    /* non-critical — About just shows placeholders */
  }
  settingsPanel.open(settings, { ...info, vaultPath: getState().vaultRoot ?? null });
}
el.btnExport.addEventListener("click", () =>
  exportPanel.open(
    { activePath: getState().activePath, selectedDir },
    {
      format: settings.exportFormat,
      combine: settings.exportCombine,
      stripFrontmatter: settings.exportStripFrontmatter,
    },
  ),
);
el.btnCompile.addEventListener("click", () => void compileFolder());
el.btnRename.addEventListener("click", () => void renameSelected());
el.btnDelete.addEventListener("click", () => void deleteSelected());

// Sidebar search.
el.sidebarSearch.addEventListener("input", () => runSearch(el.sidebarSearch.value));
el.sidebarSearch.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    openFirstResult();
  } else if (e.key === "Escape") {
    e.preventDefault();
    el.sidebarSearch.value = "";
    runSearch("");
    el.sidebarSearch.blur();
  }
});

// Inline title: Enter commits (rename), Escape reverts, blur commits.
el.inlineTitle.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    el.inlineTitle.blur();
  } else if (e.key === "Escape") {
    e.preventDefault();
    const { activePath } = getState();
    el.inlineTitle.value = activePath ? noteName(activePath) : "";
    el.inlineTitle.blur();
  }
});
el.inlineTitle.addEventListener("blur", () => void renameActiveNote(el.inlineTitle.value));
el.btnPreview.addEventListener("click", togglePreview);

// Changed-on-disk bar.
el.conflictMine.addEventListener("click", () => void session.keepMine());
el.conflictDisk.addEventListener("click", () => {
  void session.useDisk(false).then((ok) => ok && setSaveStatus("Loaded from disk"));
});
el.conflictBoth.addEventListener("click", () => {
  void session.useDisk(true).then((ok) => ok && setSaveStatus(takeCopyNotice() ?? "Loaded from disk"));
});
el.btnTags.addEventListener("click", () => {
  if (contextMode === "tags") void showBacklinks();
  else void showAllTags();
});

// (The editor reports keystrokes via its onInput callback → markEditing.)

void api.onVaultChanged((event) => void handleVaultChanged(event));

// --- Data-loss protection: flush unsaved edits on blur / hide / quit -------

// Blur and hide are reliable (the page isn't tearing down, so the async save
// completes). beforeunload is best-effort only.
window.addEventListener("blur", () => void session.save());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) void session.save();
});
window.addEventListener("beforeunload", () => void session.save());

const isMac = /Mac/.test(navigator.platform);
document.addEventListener(
  "keydown",
  (e) => {
    const isMod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!isMod || e.altKey || e.shiftKey || e.key.toLowerCase() !== "o") return;
    e.preventDefault();
    if (!e.repeat) toggleQuickOpen();
  },
  true, // before the editor, which may have its own use for it
);

// A file dropped where nothing takes it would open in place of the app.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
}

// The reliable quit path (⌘Q, the Dock, logging out, the close button): Rust
// defers the close and emits this; we save, then close for real via destroy().
// If the note can't be saved, leaveNote() asks, and the user can stay.
let closing: "no" | "saving" | "asking" = "no";
void api.onBeforeClose(async () => {
  void api.closeAcknowledged();
  if (closing === "asking") void api.declineQuit();
  if (closing !== "no") return;
  closing = "saving";
  try {
    let safe = true; // an unexpected failure must not trap the user in the app
    try {
      if (!(await session.leave())) {
        closing = "asking";
        void api.declineQuit();
      }
      safe = await leaveNote();
    } catch (err) {
      console.error("[beforeClose]", err);
    }
    if (safe) await getCurrentWindow().destroy();
  } finally {
    closing = "no";
  }
});

// Auto-reopen the last vault (or show recent vaults).
void init();
