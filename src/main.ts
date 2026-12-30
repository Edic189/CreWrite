// App entry point: builds the window (folders, notes, the open note), wires it to the
// typed API in `api.ts`, and keeps the UI in sync with the Rust file watcher.
// Vanilla TS — DOM is constructed imperatively, state lives in store.

import "./styles.css";
import "./ui/fontFiles";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";

import * as api from "./api";
import { NoteHistory } from "./noteHistory";
import { GitHubSync } from "./githubSync";
import { NoteSession } from "./noteSession";
import {
  dateLabel,
  folderCounts,
  isInView,
  linkKey,
  linkKeys,
  newNotePath,
  noteName,
  notesIn,
  parentDir,
  type View,
} from "./notesView";
import { changesTree, inTree, movedPath } from "./paths";
import { getState, setState } from "./store";
import {
  DEFAULT_SETTINGS,
  isAppError,
  type AppInfo,
  type ChangeEvent,
  type FileNode,
  type Relinked,
  type TextHit,
  type NoteInfo,
  type Place,
  type Settings,
  type TagCount,
  type VaultInfo,
  type Version,
} from "./types";
import { Editor } from "./ui/editor";
import { bindContextMenus } from "./ui/contextMenu";
import { printNote, runExport } from "./exporter";
import { askExport, type ExportContext } from "./ui/export";
import { Designer } from "./ui/designer";
import { KINDS } from "./ui/diagramKinds";
import type { DiagramPlace } from "./ui/diagramPlace";
import { GraphView } from "./ui/graph";
import { newNames, renamedHeadings, type Renaming } from "./ui/headingNames";
import { fontVariables } from "./ui/fonts";
import { iconSvg } from "./ui/icons";
import { Mentions } from "./ui/mentions";
import { applyColors } from "./ui/ownColors";
import { closeMenu, inGroups, type MenuItem, openMenu } from "./ui/menu";
import { confirmDialog, noticeDialog, promptText, showWaiting } from "./ui/modal";
import { type ListedNote, NoteList } from "./ui/noteList";
import { imageName, readBase64 } from "./ui/pasteImages";
import { isPhone, isTouch, Screens } from "./ui/phone";
import { device, isAndroid, isMac, keys } from "./ui/platform";
import { followAndroidBars, leaveAndroidWindow, tellAndroidLook } from "./ui/androidWindow";
import { quickOpen } from "./ui/quickOpen";
import { Preview } from "./ui/preview";
import { askCommit } from "./ui/commitDialog";
import { ClashView } from "./ui/clashes";
import { copyText } from "./ui/clipboard";
import { changedLines, GitLine } from "./ui/git";
import { askGitHub, type GitHubDialogDeps, githubGroup } from "./ui/githubDialog";
import { HistoryView } from "./ui/history";
import { SettingsPanel } from "./ui/settings";
import { expandTo, makeDropTarget, renderFolders, sideRow } from "./ui/tree";
import { TrashView } from "./ui/trash";
import { View as Page } from "./ui/view";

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
  <div class="layout no-vault">
    <nav class="folders" aria-label="Folders and tags">
      <button class="vault-button" id="btn-vault" aria-haspopup="menu">
        <span class="vault-name" id="vault-name"></span>${iconSvg("down")}
      </button>
      <div class="folders-scroll">
        <div id="smart-views"></div>
        <div class="side-heading">Folders
          <button class="icon-btn small" id="btn-new-folder" title="New folder">${iconSvg("plus")}</button>
        </div>
        <div id="folder-list"></div>
        <div class="side-heading" id="tags-heading">Tags</div>
        <div id="tag-list"></div>
      </div>
      <button class="side-row" id="btn-git" aria-haspopup="menu" hidden></button>
      <button class="side-row" id="btn-graph">${iconSvg("graph")}Graph</button>
      <button class="side-row" id="btn-trash" hidden>${iconSvg("trash")}Trash</button>
      <button class="side-row" id="btn-settings" title="Settings (${keys(",")})">${iconSvg("settings")}Settings</button>
    </nav>
    <section class="notes" aria-label="Notes">
      <header class="notes-header">
        <button class="icon-btn phone-only" id="btn-folders" title="Folders and tags">${iconSvg("menu")}</button>
        <h2 class="notes-title" id="notes-title"></h2>
        <button class="icon-btn accent" id="btn-new" title="New note (${keys("N")})">${iconSvg("newNote")}</button>
      </header>
      <input
        id="search"
        class="search-field"
        type="search"
        placeholder="Search"
        title="Search all notes (${isMac ? "⇧⌘F" : "Ctrl+Shift+F"})"
        spellcheck="false"
      />
      <div class="note-list" id="note-list" tabindex="0"></div>
    </section>
    <main class="note-pane">
      <header class="note-header">
        <button class="text-btn phone-only" id="btn-notes" title="Back to the notes">${iconSvg("back")}<span id="btn-notes-name"></span></button>
        <button class="icon-btn" id="btn-lists" title="Hide or show the lists (${isMac ? "⌥⌘S" : "Ctrl+Alt+S"})">${iconSvg("lists")}</button>
        <button class="icon-btn" id="btn-back" title="Back (${isMac ? "⌥⌘←" : "Ctrl+Alt+←"})" disabled>${iconSvg("back")}</button>
        <button class="icon-btn" id="btn-forward" title="Forward (${isMac ? "⌥⌘→" : "Ctrl+Alt+→"})" disabled>${iconSvg("forward")}</button>
        <span class="note-status" id="save-status"></span>
        <span class="note-words" id="editor-stats"></span>
        <button class="text-btn" id="btn-preview" title="Read or write (${keys("E")})" aria-pressed="false" hidden>${iconSvg("book")}Reading</button>
        <button class="icon-btn" id="btn-more" title="More" aria-haspopup="menu" hidden>${iconSvg("more")}</button>
      </header>
      <div class="conflict-bar" id="conflict-bar" role="alert" hidden>
        <span class="conflict-text">This note was changed outside CreWrite while you were editing. Autosave is paused.</span>
        <button class="modal-btn" id="conflict-mine" title="Overwrite the file with your version">Keep mine</button>
        <button class="modal-btn" id="conflict-disk" title="Load the file's version and drop your edits">Use theirs</button>
        <button class="modal-btn primary" id="conflict-both" title="Load the file's version and save yours as a copy next to it">Keep both</button>
      </div>
      <div class="notice-bar" id="stale-links" role="status" hidden>
        <span class="notice-text" id="stale-links-text"></span>
        <button class="modal-btn" id="stale-links-leave">Leave them</button>
        <button class="modal-btn primary" id="stale-links-update">Update links</button>
      </div>
      <div class="note-scroll" id="note-scroll">
        <article class="note" id="note" hidden>
          <textarea
            id="inline-title"
            class="note-title"
            rows="1"
            placeholder="Untitled"
            aria-label="Name of the note"
            spellcheck="false"
          ></textarea>
          <div class="note-body mode-edit" id="note-body">
            <div class="editor-mount" id="editor-mount"></div>
            <div class="preview" id="preview"></div>
          </div>
          <section class="mentions" id="mentions" aria-label="Notes that link here"></section>
        </article>
        <div class="welcome" id="welcome"></div>
      </div>
    </main>
    <div class="folders-shade" id="folders-shade"></div>
  </div>
`;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  layout: document.querySelector<HTMLElement>(".layout")!,
  btnVault: byId<HTMLButtonElement>("btn-vault"),
  vaultName: byId("vault-name"),
  foldersScroll: document.querySelector<HTMLElement>(".folders-scroll")!,
  smartViews: byId("smart-views"),
  btnNewFolder: byId("btn-new-folder"),
  folderList: byId("folder-list"),
  tagsHeading: byId("tags-heading"),
  tagList: byId("tag-list"),
  btnGit: byId<HTMLButtonElement>("btn-git"),
  btnGraph: byId("btn-graph"),
  btnTrash: byId("btn-trash"),
  btnSettings: byId("btn-settings"),
  notesTitle: byId("notes-title"),
  btnNew: byId("btn-new"),
  search: byId<HTMLInputElement>("search"),
  noteList: byId("note-list"),
  btnFolders: byId("btn-folders"),
  foldersShade: byId("folders-shade"),
  btnNotes: byId("btn-notes"),
  btnNotesName: byId("btn-notes-name"),
  btnLists: byId("btn-lists"),
  btnBack: byId<HTMLButtonElement>("btn-back"),
  btnForward: byId<HTMLButtonElement>("btn-forward"),
  saveStatus: byId("save-status"),
  editorStats: byId("editor-stats"),
  btnPreview: byId<HTMLButtonElement>("btn-preview"),
  btnMore: byId<HTMLButtonElement>("btn-more"),
  conflictBar: byId("conflict-bar"),
  staleLinks: byId("stale-links"),
  staleLinksText: byId("stale-links-text"),
  staleLinksLeave: byId("stale-links-leave"),
  staleLinksUpdate: byId("stale-links-update"),
  conflictMine: byId("conflict-mine"),
  conflictDisk: byId("conflict-disk"),
  conflictBoth: byId("conflict-both"),
  noteScroll: byId("note-scroll"),
  note: byId("note"),
  inlineTitle: byId<HTMLTextAreaElement>("inline-title"),
  noteBody: byId("note-body"),
  editorMount: byId("editor-mount"),
  preview: byId("preview"),
  mentions: byId("mentions"),
  welcome: byId("welcome"),
};

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

const editor = new Editor(el.editorMount, el.noteScroll, {
  onInput: markEditing,
  onChange: () => void session.save(),
  onSaveShortcut: () => {
    void session.save().then((result) => result === "saved" && setSaveStatus("Saved"));
  },
  getLinkTargets: noteNames,
  getTags: () => tags.map(({ tag }) => tag),
  isMissing: (target) => known !== null && !known.has(linkKey(target)),
  onFollow: (source) => void followLink(source),
  getPath: () => getState().activePath ?? "",
  onImages: (images) => void insertImages(images),
  onHeadingsRenamed: (renaming) => void findStaleLinks(renaming),
  onDesign: designDiagram,
});

el.noteScroll.after(editor.formatBar());

const screens = new Screens(el.layout, el.foldersShade);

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

const preview = new Preview(el.preview, el.noteScroll, {
  onOpenPath: (path, place) => void openLink(path, place),
  onMissingLink: (target) => void createMissingNote(target),
  onTag: (tag) => {
    showLists(true);
    showView({ kind: "tag", tag });
  },
  onToggleTask: (index) => void toggleTask(index),
  onOpenExternal: (url) => void openExternal(url),
  onDesign: (line) => editor.designLine(line),
  hasDiagram: (line) => editor.hasDiagram(line),
});
// Editor vs. preview are mutually exclusive (no split): false = edit, true =
// reading/preview. Start in edit mode.
let previewMode = false;
// The line at the top of the pane when it was last switched to.
let switchedAt = 0;

// What the list of notes shows, and what is known about every note and tag. Read again
// when the index has been rebuilt.
let view: View = { kind: "all" };
let notes: NoteInfo[] = [];
/** What links can call these notes. */
let known: Set<string> | null = null;
let tags: TagCount[] = [];

const trail = new NoteHistory();
const mentions = new Mentions(el.mentions, (hit) => void openResult(hit.path, hit));
const noteList = new NoteList(el.noteList, {
  onOpen: ({ path, text }, byArrow) => {
    if (byArrow) void openNote(path, { keepFocus: true });
    else void openResult(path, typeof text === "string" ? undefined : text);
  },
  onMenu: (path, at) => openMenu(at, noteActions(path)),
});

const graph = new GraphView({
  onOpenNote: (path) => void openNote(path),
  onShowNear: (path) => void openGraph(path),
});

const designer = new Designer();

// User settings — defaults mirror the Rust `Settings::default()`. Replaced by
// the persisted values during init(); behavior fields are read at action time.
let settings: Settings = { ...DEFAULT_SETTINGS };

// Persisting on every keystroke of a color drag would spam the disk, so debounce
// the write; the visual apply (applySettings) still runs instantly per change.
const persistSettings = debounce((s: Settings) => void api.setSettings(s), 400);

const settingsPanel = new SettingsPanel({
  onChange: (next) => {
    settings = next;
    applySettings(next);
    persistSettings(next);
  },
  onFonts: () => api.installedFonts().catch(() => []),
  onGitHub: drawGitHubSettings,
});

// --- Git (in-app vault versioning) -----------------------------------------

const gitLine = new GitLine(el.btnGit, {
  onInit: () => void gitInitVault(),
  onCommit: () => void gitCommitVault(),
  onDiscard: () => void gitDiscardVault(),
  onHistory: () => void openHistory(null),
  github: () => ({ isOffered: isGitHubOffered, state: github.state, problem: github.problem }),
  onConnect: () => void connectToGitHub(),
  onSync: () => void syncWithGitHub(true),
  onChoose: () => void chooseVersions(),
  onOpenGitHub: () => {
    const { github: shared } = gitLine.status ?? {};
    if (shared) void openExternal(shared.url.replace(/\.git$/, ""));
  },
});

const historyView = new HistoryView({
  loadVersions: api.gitHistory,
  loadChanges: api.gitChanges,
  loadText: (path, version) => (version ? api.gitText(version) : api.readNote(path)),
  render: api.renderMarkdown,
  onRestore: (version, to) => void restoreFile(version, to),
  onDiscard: (version, to) => void discardInFile(version, to),
  onGoBack: (version, date) => void goBackTo(version, date),
  onCommit: () => void gitCommitVault(),
  onDiscardAll: () => void gitDiscardVault(),
  links: {
    onOpenPath: (path, place) => {
      historyView.close();
      void openLink(path, place);
    },
    onOpenExternal: (url) => void openExternal(url),
    onTag: (tag) => {
      historyView.close();
      showLists(true);
      showView({ kind: "tag", tag });
    },
  },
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
  if (!getState().vaultRoot || clashView.isOpen) return;
  try {
    const status = await api.gitStatus();
    if (status.isRepo && status.filesChanged > 0) {
      gitLine.render(await api.gitCommit(`Auto-commit — ${new Date().toLocaleString()}`));
      await syncWithGitHub();
    }
  } catch (err) {
    console.warn("[auto-commit]", err); // non-critical
  }
}

/** Re-read and render the vault's Git status (hidden when no vault is open). */
async function refreshGitStatus(): Promise<void> {
  if (!settings.gitEnabled || !getState().vaultRoot) {
    gitLine.render(null); // Git turned off, or no vault open
    return;
  }
  try {
    gitLine.render(await api.gitStatus());
  } catch (err) {
    console.warn("[gitStatus]", err); // non-critical; leave the panel as-is
  }
}

async function gitInitVault(): Promise<void> {
  try {
    gitLine.render(await api.gitInit());
    setSaveStatus("Git repository created");
  } catch (err) {
    reportError("gitInit", err);
  }
}

async function gitCommitVault(): Promise<void> {
  await session.save(); // what was just typed belongs to it too
  await refreshGitStatus();
  if (!gitLine.status) return;
  const message = await askCommit({
    summary: changedLines(gitLine.status),
    defaultTitle: `Notes — ${new Date().toLocaleString()}`,
    withDescription: settings.gitDescription,
  });
  if (!message) return;
  try {
    setSaveStatus("Committing…");
    gitLine.render(await api.gitCommit(message.title, message.description));
    setSaveStatus("Committed");
    void syncWithGitHub();
    await historyView.refresh();
  } catch (err) {
    historyView.close(); // so that the message is seen
    reportError("gitCommit", err);
  }
}

// --- GitHub ----------------------------------------------------------------

/** Look for something new this often, and at most once a minute when the window is used
 * again (ms). */
const LOOK_EVERY = 5 * 60_000;
const LOOK_AGAIN = 60_000;
/** Without a key for this long, the user isn't in the middle of a word (ms). */
const PAUSE = 1500;
/** How long closing the app may take for the last changes to be sent (ms). */
const LAST_SENDING = 6000;

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

let isGitHubOffered = false;
let lookedAt = 0;
let lastKeyAt = 0;

const github = new GitHubSync({
  look: api.githubLook,
  take: api.githubTake,
  send: api.githubSend,
  inPause: async (change) => {
    for (let tries = 0; tries < 20; tries++) {
      if (Date.now() - lastKeyAt > PAUSE && !designer.isOpen && (await session.save()) === "saved") {
        const done = await session.exclusive(async () => (getState().dirty ? null : { value: await change() }));
        if (done) return done.value;
      }
      await sleep(PAUSE);
    }
    return null;
  },
  onTaken: async (files) => {
    await syncActiveNote();
    scheduleTreeRefresh();
    setSaveStatus(`${files} file${files === 1 ? "" : "s"} changed on GitHub, and here now too`);
  },
  onChange: () => gitLine.refresh(),
});

const clashView = new ClashView(async (answer) => {
  const isSettled = await github.settle(answer);
  await refreshGitStatus();
  if (!isSettled) return github.clashes;
  tellAboutGitHub("Saved what you chose, and sent it to GitHub");
  return null;
});

/** Get what is new on GitHub and send what is new here. `isAsked`: the user waits for it. */
async function syncWithGitHub(isAsked = false): Promise<void> {
  if (!isGitHubOffered || !settings.gitEnabled || !gitLine.status?.github || clashView.isOpen) return;
  lookedAt = Date.now();
  await github.run();
  await refreshGitStatus();
  if (!isAsked) return;
  if (github.state === "clashes") await chooseVersions();
  else tellAboutGitHub("Everything is on GitHub");
}

/** Say how it ended: `done`, or what went wrong. */
function tellAboutGitHub(done: string): void {
  const { state, problem } = github;
  if (state === "failed") reportError("github", { kind: "GitHub", message: problem });
  else setSaveStatus(state === "offline" ? "GitHub can't be reached now" : state === "signedOut" ? "Sign in to GitHub again" : done);
}

/** Show the notes that were changed in two places. */
async function chooseVersions(): Promise<void> {
  if (!(await leaveNote())) return;
  try {
    // What isn't committed would only come between the two versions later.
    if (gitLine.status?.filesChanged) {
      gitLine.render(await api.gitCommit("Before choosing between two versions"));
      await github.run();
    }
    if (github.clashes) clashView.open(github.clashes);
    else await refreshGitStatus();
  } catch (err) {
    reportError("chooseVersions", err);
  }
}

const githubDeps: GitHubDialogDeps = {
  signIn: api.githubSignIn,
  check: api.githubCheck,
  cancel: api.githubCancel,
  repos: api.githubRepos,
  openPage: (url) => void openExternal(url),
  copy: (text) => void copyText(text),
};

/** The setting for commits, changed from outside the settings. */
function commitByItself(): void {
  settings = { ...settings, gitAutoCommitMinutes: 15 };
  applySettings(settings);
  persistSettings(settings);
}

/** Sign in, pick a repository, and send the vault there. */
async function connectToGitHub(): Promise<void> {
  const signsInOnly = Boolean(gitLine.status?.github);
  const login = await api.githubLogin().catch(() => null);
  const picked = await askGitHub(githubDeps, {
    login,
    title: signsInOnly ? "Sign in to GitHub" : "Connect to GitHub",
    about: "All notes of this vault are sent to the one you pick, with their history. So is every commit from then on.",
    confirmLabel: "Connect",
    offersCommits: settings.gitAutoCommitMinutes === 0,
    signsInOnly,
  });
  settingsPanel.refreshGitHub();
  if (picked === "signedIn") return void syncWithGitHub(true);
  if (!picked || !(await leaveNote())) return;

  const { url, name } = picked.repo;
  const connect = async (joins: boolean) => {
    const done = showWaiting(`Connecting to ${name}…`);
    return api.githubConnect(url, joins).finally(done);
  };
  try {
    const strangers = await connect(false);
    if (strangers !== null) {
      const ok = await confirmDialog({
        title: `“${name}” isn't empty`,
        message:
          `It has ${strangers} file${strangers === 1 ? "" : "s"} that ${strangers === 1 ? "isn't" : "aren't"} from this vault. ` +
          "They will come into it, and your notes will go there. Nothing is overwritten.",
        confirmLabel: "Put them together",
      });
      if (!ok) return;
      await connect(true);
    }
    if (picked.commits) commitByItself();
    github.reset();
    await refreshGitStatus();
    settingsPanel.refreshGitHub();
  } catch (err) {
    settingsPanel.close(); // so that the message is seen
    return reportError("githubConnect", err);
  }
  setSaveStatus("Sending your notes to GitHub…");
  await syncWithGitHub(true);
}

/** Copy a vault from GitHub to this computer, and open it. On Android there is one vault, which is connected. */
async function openFromGitHub(): Promise<void> {
  const login = await api.githubLogin().catch(() => null);
  const picked = await askGitHub(githubDeps, {
    login,
    title: "Open from GitHub",
    about: "Its notes are copied to this computer, into a folder in the one that you pick next.",
    confirmLabel: "Pick a folder…",
    offersCommits: settings.gitAutoCommitMinutes === 0,
  });
  if (!picked || picked === "signedIn") return;
  const done = showWaiting(`Getting the notes from ${picked.repo.name}…`);
  try {
    const path = await api.githubCopy(picked.repo.url);
    if (!path) return;
    if (picked.commits) commitByItself();
    await switchVault(path);
  } catch (err) {
    reportError("githubCopy", err);
    if (!getState().vaultRoot) await noticeDialog("The notes couldn't be copied", errorText(err));
  } finally {
    done();
  }
}

/** The part of the settings about GitHub. */
async function drawGitHubSettings(): Promise<HTMLElement | null> {
  if (!isGitHubOffered || !settings.gitEnabled) return null;
  const login = await api.githubLogin().catch(() => null);
  return githubGroup({
    url: gitLine.status?.github?.url ?? null,
    login,
    hasVault: getState().vaultRoot !== null,
    onConnect: () => void connectToGitHub(),
    onDisconnect: () => void disconnectFromGitHub(),
    onSignOut: () => void signOutOfGitHub(),
  });
}

async function disconnectFromGitHub(): Promise<void> {
  const ok = await confirmDialog({
    title: "Disconnect this vault from GitHub?",
    message: "The notes stay here, and what was sent stays on GitHub. From then on, nothing new is sent or gotten.",
    confirmLabel: "Disconnect",
  });
  if (!ok) return;
  try {
    await api.githubDisconnect();
    github.reset();
    clashView.reset();
    await refreshGitStatus();
    settingsPanel.refreshGitHub();
  } catch (err) {
    settingsPanel.close();
    reportError("githubDisconnect", err);
  }
}

async function signOutOfGitHub(): Promise<void> {
  const ok = await confirmDialog({
    title: "Sign out of GitHub?",
    message: `CreWrite forgets your account on this ${device}. Commits wait here until you sign in again.`,
    confirmLabel: "Sign out",
  });
  if (!ok) return;
  try {
    await api.githubSignOut();
    settingsPanel.refreshGitHub();
    await syncWithGitHub(); // shows that nothing is sent any more
  } catch (err) {
    settingsPanel.close();
    reportError("githubSignOut", err);
  }
}

const commitsByItself = () => settings.gitEnabled && settings.gitAutoCommitMinutes > 0;

/** Commit and send what was written last, so that it is there on another device. */
async function sendLast(): Promise<void> {
  await autoCommitTick();
  if (gitLine.status?.github?.unsent) await syncWithGitHub();
}

async function sendBeforeClosing(): Promise<void> {
  if (!gitLine.status?.github || !commitsByItself()) return;
  setSaveStatus("Sending the last changes to GitHub…");
  await Promise.race([sendLast(), sleep(LAST_SENDING)]);
}

window.setInterval(() => void syncWithGitHub(), LOOK_EVERY);
window.addEventListener("online", () => void syncWithGitHub());
const lookAgain = () => {
  if (Date.now() - lookedAt > LOOK_AGAIN) void syncWithGitHub();
};
window.addEventListener("focus", lookAgain);
if (isAndroid) {
  // The system can end the app at any time once it isn't on the screen.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return lookAgain();
    el.inlineTitle.blur(); // so that a new name is taken
    void (async () => {
      await titleSaved;
      await session.save();
      if (commitsByItself()) await sendLast();
    })();
  });
}

const trashView = new TrashView({
  load: api.listDeleted,
  loadText: ({ time }, file) => api.readDeleted(time, file),
  onRestore: ({ time }) =>
    changeTrash("restoreDeleted", async () => {
      await api.restoreDeleted(time);
      setState({ tree: await api.readVaultTree() });
      await loadNotes();
      setSaveStatus("Put back");
    }),
  onRemove: ({ time }) => changeTrash("removeDeleted", () => api.removeDeleted(time)),
});

async function changeTrash(name: string, change: () => Promise<void>): Promise<boolean> {
  try {
    await change();
    return true;
  } catch (err) {
    reportError(name, err);
    return false;
  }
}

async function openTrash(): Promise<void> {
  screens.closeFolders();
  await trashView.open();
}

/** Show the versions of a note, or of the vault if `note` is null. */
async function openHistory(note: string | null): Promise<void> {
  await session.save();
  screens.closeFolders();
  await historyView.open(note, note ?? getState().activePath);
}

/** Change files on the disk with `change`, which resolves to whether it did, and show
 * them as they are then. */
async function changeOnDisk(context: string, change: () => Promise<boolean>, done: string): Promise<boolean> {
  historyView.close();
  if (!(await leaveNote())) return false;
  try {
    // No autosave may land between the change and the reload.
    const hasChanged = await session.exclusive(async () => {
      const changed = await change();
      if (changed) await reloadAfterDiskChange();
      return changed;
    });
    await refreshGitStatus();
    setSaveStatus(hasChanged ? done : "It is already like that");
    void syncWithGitHub();
    return hasChanged;
  } catch (err) {
    reportError(context, err);
    return false;
  }
}

/** Put a file from an earlier version back. What it holds now becomes a version too. */
async function restoreFile(version: Place, to: string): Promise<void> {
  const name = `“${noteName(to)}”`;
  const isThere = inTree(getState().tree!, to);
  const done = isThere ? `Restored ${name}. What it was before is in its history` : `${name} is back`;
  const isRestored = await changeOnDisk("gitRestore", () => api.gitRestore(version, to, true), done);
  if (!isRestored || to === getState().activePath || !inTree(getState().tree!, to)) return;
  await openNote(to);
  setSaveStatus(done);
}

/** Drop what was changed in one file since the last commit. */
async function discardInFile(version: Place, to: string): Promise<void> {
  if (settings.confirmDiscard) {
    const ok = await confirmDialog({
      title: `Discard the changes in “${noteName(to)}”?`,
      message: "It goes back to the last commit, and the edits made since then are lost for good.",
      confirmLabel: "Discard changes",
      danger: true,
    });
    if (!ok) return;
  }
  await changeOnDisk("gitRestore", () => api.gitRestore(version, to, false), "Changes discarded");
}

/** Make the whole vault what it was in a version. */
async function goBackTo(version: Version, date: string): Promise<void> {
  const ok = await confirmDialog({
    title: `Go back to “${version.title}”?`,
    message:
      `All notes and other files will be what they were then (${date}). What you have now is committed first, ` +
      "so you can come back to it from the history.",
    confirmLabel: "Go back",
  });
  if (!ok) return;
  await changeOnDisk("gitGoBack", () => api.gitGoBack(version.id), `Went back to “${version.title}”`);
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
      gitLine.render(await api.gitDiscard());
      await reloadAfterDiskChange(); // the working tree changed on disk
    });
    setSaveStatus(created.length > 0 ? `Changes discarded, ${count} moved to Trash` : "Changes discarded");
    await historyView.refresh();
  } catch (err) {
    historyView.close();
    reportError("gitDiscard", err);
  }
}

/** Re-sync the UI after files change on disk underneath us (e.g. git discard). */
async function reloadAfterDiskChange(): Promise<void> {
  try {
    setState({ tree: await api.readVaultTree() });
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
    await loadNotes();
  } catch (err) {
    reportError("reloadAfterDiskChange", err);
  }
}

/** Apply settings that have a live visual/editor effect (others read on use). */
function applySettings(s: Settings): void {
  const root = document.documentElement;
  root.setAttribute("data-theme", s.theme);
  applyColors(root, s.theme, s.colors[s.theme]);
  tellAndroidLook();
  root.style.setProperty("--note-font-size", `${s.editorFontSize}px`);
  for (const [name, value] of Object.entries(fontVariables(s))) root.style.setProperty(name, value);
  root.style.setProperty("--note-line-height", String(s.editorLineHeight));
  root.style.setProperty("--content-width", `${s.contentWidth}px`);
  root.classList.toggle("readable-width", s.readableLineWidth);
  // Clear any zoom left by an older build that had the (removed) UI-scale setting.
  root.style.removeProperty("zoom");
  editor.setLineWrap(s.lineWrap);
  editor.setSpellcheck(s.spellcheck);
  editor.setLineNumbers(s.lineNumbers);
  editor.setAutoPair(s.autoPair);
  editor.setActiveLineHighlight(s.highlightActiveLine);
  editor.setShowMarkup(s.showMarkup);
  editor.setIndent(s.tabSize, s.indentWithTabs);
  editor.setAutosaveDelay(s.autosaveMs);
  configureAutoCommit(s.gitEnabled ? s.gitAutoCommitMinutes : 0);
  if (s.gitEnabled !== lastGitEnabled) {
    lastGitEnabled = s.gitEnabled;
    void refreshGitStatus(); // show or hide the Git line
  }
  fitTitle();
  renderLists(); // reflect the show-extensions setting
}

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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Surface a backend error in a uniform way (console + status line). */
/** What went wrong, in words for the user. */
function errorText(err: unknown): string {
  return isAppError(err) ? err.message : String(err);
}

function reportError(context: string, err: unknown): void {
  const msg = isAppError(err) ? `${err.kind}: ${err.message}` : String(err);
  console.error(`[${context}]`, err);
  el.saveStatus.textContent = el.saveStatus.title = `⚠ ${msg}`;
  el.saveStatus.classList.add("error");
}

function clearError(): void {
  el.saveStatus.classList.remove("error");
}

function setSaveStatus(text: string): void {
  clearError();
  el.saveStatus.textContent = el.saveStatus.title = text;
}

/** Sync the title above the text to the open note. */
function setInlineTitle(path: string | null): void {
  el.inlineTitle.value = path ? noteName(path) : "";
  el.inlineTitle.title = path ?? "";
  fitTitle();
}

/** Make the title as high as its text, which can take more than one line. */
function fitTitle(): void {
  el.inlineTitle.style.height = "0";
  el.inlineTitle.style.height = `${el.inlineTitle.scrollHeight}px`;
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
      setInlineTitle(moved);
    }
    if (view.kind === "folder") view = { kind: "folder", path: movedPath(view.path, from, to) };
    recentNotes = recentNotes.map((path) => movedPath(path, from, to));
    trail.moved(from, to);
    if (staleLinks) staleLinks.path = movedPath(staleLinks.path, from, to);
    const { openLinks } = links;
    if (openLinks && (await changeOpenNote((content) => api.retargetLinks(content, openLinks)))) {
      links.updated++;
    }
    return links;
  });
  await showRelinked(links, "Renamed");
}

/** Show what the change of the links has changed, and say how it went. `done` is what else
 * was done. */
async function showRelinked(links: Relinked, done?: string): Promise<void> {
  void updatePreview(); // links may lead elsewhere now
  await loadNotes();
  const saved = await session.save(); // before the message below, or it's replaced
  const notes = (n: number) => `${n} note${n === 1 ? "" : "s"}`;
  if (links.failed.length > 0) {
    reportError("rename", {
      kind: "Io",
      message: `${done ? `${done}, but links` : "Links"} couldn't be updated in ${links.failed.join(", ")}`,
    });
  } else if (links.unlinkable) {
    setSaveStatus(`${done}, but links to it are broken: a link can't contain # ^ [ ] |`);
  } else if (saved === "saved") {
    const updated = links.updated > 0 && `inks updated in ${notes(links.updated)}`;
    setSaveStatus(updated ? (done ? `${done} · l${updated}` : `L${updated}`) : done ?? "Saved");
  }
}

/** Links that still use the old names of headings of the note at `path`, and what they
 * should become. */
let staleLinks: { path: string; names: Record<string, string>; renaming: Renaming } | null = null;
let staleRequest = 0;

/** Headings of the open note got other names. If there are links to them, offer to update
 * those: it changes other notes, so it isn't done without asking. */
async function findStaleLinks(renaming: Renaming | null): Promise<void> {
  const request = ++staleRequest;
  const { activePath: path } = getState();
  if (!renaming || !path) {
    showStaleLinks(null);
    return;
  }
  try {
    const found = await api.headingLinks(path, { path, content: editor.getContent() });
    if (request !== staleRequest) return;
    const names = newNames(found, renaming);
    const count = found.filter((name) => names.has(name)).length;
    showStaleLinks(count > 0 ? { path, names: Object.fromEntries(names), renaming } : null, count);
    if (count === 0) editor.settleHeadings(renaming);
  } catch (err) {
    reportError("findStaleLinks", err);
  }
}

function showStaleLinks(stale: typeof staleLinks, count = 0): void {
  staleLinks = stale;
  el.staleLinks.hidden = stale === null;
  if (!stale) return;
  const renamed = renamedHeadings(stale.renaming);
  const what =
    renamed.length === 1
      ? `The heading “${renamed[0].from}” is now “${renamed[0].to}”.`
      : `${renamed.length} headings have other names now.`;
  const whose = renamed.length === 1 ? "its old name" : "their old names";
  el.staleLinksText.textContent = `${what} ${count === 1 ? "1 link still uses" : `${count} links still use`} ${whose}.`;
}

/** Close the offer to update links, and don't make it again. */
function leaveStaleLinks(): void {
  staleRequest++;
  if (staleLinks) editor.settleHeadings(staleLinks.renaming);
  showStaleLinks(null);
}

async function updateStaleLinks(): Promise<void> {
  if (!staleLinks) return;
  const { path, names } = staleLinks;
  leaveStaleLinks();
  try {
    const links = await session.exclusive(async () => {
      const open = getState().activePath;
      const links = await api.renameHeadings(path, names, open);
      const change = (content: string) => api.renameHeadingsIn(path, names, { path: open!, content });
      if (open && (await changeOpenNote(change))) links.updated++;
      return links;
    });
    await showRelinked(links);
  } catch (err) {
    reportError("updateStaleLinks", err);
  }
}

/** Change the open note's text, saved or not. False if there was nothing to change, or
 * another note was opened meanwhile. */
async function changeOpenNote(change: (content: string) => Promise<string>): Promise<boolean> {
  const { activePath } = getState();
  for (;;) {
    const current = editor.getContent();
    const updated = await change(current);
    if (getState().activePath !== activePath) return false;
    if (editor.getContent() !== current) continue; // typed meanwhile
    if (updated === current) return false;
    editor.replaceContent(updated);
    markEditing();
    return true;
  }
}

/** Settles when the name that was last typed is that of the file. */
let titleSaved = Promise.resolve();

/** Rename the active note to `newName` (kept in its current folder). */
async function renameActiveNote(newName: string): Promise<void> {
  const { activePath } = getState();
  if (!activePath) return;
  const current = noteName(activePath);
  const name = newName.trim().replace(/\s*\n\s*/g, " ");

  if (!name || name === current) {
    setInlineTitle(activePath); // no-op: restore display
    return;
  }
  if (/[/\\]/.test(name)) {
    reportError("rename", { kind: "InvalidPath", message: "Name can't contain slashes" });
    setInlineTitle(activePath);
    return;
  }

  const dir = parentDir(activePath);
  const dest = `${dir ? `${dir}/` : ""}${name}.md`;
  try {
    await renameOnDisk(activePath, dest);
  } catch (err) {
    setInlineTitle(getState().activePath);
    reportError("renameActiveNote", err);
  }
}

// --- The lists: folders and tags, and the notes in the chosen one -----------

/** Read what the lists show, once the index is up to date, and the backlinks. */
async function loadNotes(): Promise<void> {
  const root = getState().vaultRoot;
  if (!root) return;
  try {
    const loaded = await Promise.all([api.listNotes(), api.getTags()]);
    if (getState().vaultRoot !== root) return; // another vault was opened meanwhile
    [notes, tags] = loaded;
    known = linkKeys(notes);
    editor.refreshLinks();
    const paths = new Set(notes.map((note) => note.path));
    trail.keepOnly((path) => paths.has(path));
    renderLists();
    if (!getState().activePath) void renderWelcome();
    await loadMentions();
  } catch (err) {
    reportError("loadNotes", err);
  }
}

/** Show the notes that link to the open one. */
async function loadMentions(): Promise<void> {
  const { activePath } = getState();
  const hits = activePath ? await api.getBacklinks(activePath) : [];
  // Guard against a slower request landing after the user switched notes.
  if (getState().activePath === activePath) mentions.show(hits);
}

/** Choose what the list of notes shows. */
function showView(next: View): void {
  screens.showList();
  view = next;
  el.search.value = "";
  runSearch("");
}

let showAllTags = false;
const FEW_TAGS = 12;

/** Draw the lists as things are now. */
function renderLists(): void {
  updateHistoryButtons();
  const { tree } = getState();
  if (!tree) return;
  if (view.kind === "folder" && !inTree(tree, view.path)) view = { kind: "all" }; // it was deleted
  const now = Date.now();
  const isSearching = el.search.value.trim() !== "";
  const isShown = (kind: View["kind"]) => !isSearching && view.kind === kind;

  const all = sideRow("notes", "All notes", notes.length, isShown("all"));
  all.addEventListener("click", () => showView({ kind: "all" }));
  makeDropTarget(all, "", (from) => void moveEntry(from, ""));
  const todayCount = notes.filter((note) => isInView(note, { kind: "today" }, now)).length;
  const today = sideRow("calendar", "Today", todayCount, isShown("today"));
  today.addEventListener("click", () => showView({ kind: "today" }));
  el.smartViews.replaceChildren(all, today);

  renderFolders(
    el.folderList,
    tree,
    {
      selected: view.kind === "folder" && !isSearching ? view.path : null,
      counts: folderCounts(notes),
    },
    {
      onSelect: (path) => showView({ kind: "folder", path }),
      onMove: (from, toDir) => void moveEntry(from, toDir),
      onMenu: (path, at) => openMenu(at, folderActions(path)),
    },
  );

  el.tagsHeading.hidden = tags.length === 0;
  const shownTag = view.kind === "tag" && !isSearching ? view.tag.toLowerCase() : null;
  const tagRows = (showAllTags ? tags : tags.slice(0, FEW_TAGS)).map(({ tag, count }) => {
    const row = sideRow("tag", tag, count, tag.toLowerCase() === shownTag);
    row.title = `#${tag}`;
    row.addEventListener("click", () => showView({ kind: "tag", tag }));
    return row;
  });
  if (tags.length > FEW_TAGS) {
    const more = document.createElement("button");
    more.className = "side-more";
    more.textContent = showAllTags ? "Show fewer" : `Show all ${tags.length}`;
    more.addEventListener("click", () => {
      showAllTags = !showAllTags;
      renderLists();
    });
    tagRows.push(more);
  }
  el.tagList.replaceChildren(...tagRows);

  if (isSearching) runSearch(el.search.value); // which also draws the list
  else renderNoteList(now);
}

// What the list showed when it was last drawn, to know if it is another one now.
let shownList = "";

function showNotes(title: string, key: string, rows: ListedNote[], empty: string): void {
  el.notesTitle.textContent = el.notesTitle.title = el.btnNotesName.textContent = title;
  noteList.show(rows, getState().activePath, key === shownList, empty);
  shownList = key;
}

function renderNoteList(now: number): void {
  const [title, empty] = {
    all: ["All notes", "No notes yet."],
    today: ["Today", "Nothing changed today."],
    folder: [view.kind === "folder" ? baseName(view.path) : "", "This folder has no notes."],
    tag: [view.kind === "tag" ? `#${view.tag}` : "", "No notes have this tag."],
  }[view.kind];
  const rows = notesIn(notes, view, now).map((note) => listed(note, note.excerpt, now));
  showNotes(title, JSON.stringify(view), rows, empty);
}

/** A note for the list, with its folder unless the whole list is from there. */
function listed(note: NoteInfo, text: ListedNote["text"], now: number): ListedNote {
  const dir = parentDir(note.path);
  const isObvious = view.kind === "folder" && view.path === dir && typeof text === "string";
  const date = note.modified ? dateLabel(note.modified, now) : "";
  return {
    path: note.path,
    title: settings.showMdExtension ? (note.path.split("/").pop() ?? "") : noteName(note.path),
    text,
    details: [date, isObvious ? "" : dir].filter(Boolean).join(" · "),
  };
}

// --- Editor support (dirty flag + autocomplete data) -----------------------

/** Mark the active note as having unsaved edits (called on every keystroke). */
function markEditing(): void {
  lastKeyAt = Date.now();
  const { dirty, activePath } = getState();
  if (activePath && !dirty) {
    setState({ dirty: true });
    setSaveStatus("Editing…");
  }
  refreshEditorStats();
}

/** Live word count for the open note (cleared when none is open). */
function refreshEditorStats(): void {
  if (!getState().activePath) {
    el.editorStats.textContent = "";
    return;
  }
  const text = editor.getContent().replace(/\r\n/g, "\n");
  const words = (text.trim().match(/\S+/g) ?? []).length;
  const chars = [...text].length; // count code points, not UTF-16 units
  el.editorStats.textContent = `${words.toLocaleString()} word${words === 1 ? "" : "s"}`;
  el.editorStats.title = `${chars.toLocaleString()} character${chars === 1 ? "" : "s"}`;
}

/** Unique note names for the editor's `[[` autocomplete. */
function noteNames(): string[] {
  const { tree } = getState();
  if (!tree) return [];
  const files: { path: string; name: string }[] = [];
  flattenFiles(tree, files);
  return [...new Set(files.map((f) => f.name))].sort((a, b) => a.localeCompare(b));
}

// --- Search (names: over the in-memory tree; text: in the backend) ----------

/** Flatten the tree into a list of notes (path + display name). */
function flattenFiles(node: FileNode, out: { path: string; name: string }[]): void {
  for (const child of node.children) {
    if (child.isDir) flattenFiles(child, out);
    else out.push({ path: child.path, name: noteName(child.path) });
  }
}

/** Text as it is compared in search: without case, and with accents written one
 * way (macOS can store "č" as "c" plus an accent). */
function searchKey(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

// Results of the search in the notes' text, and the query they are for.
let textHits: { query: string; hits: TextHit[] } = { query: "", hits: [] };

/** List the notes that match in name (at once) or in text (as soon as the backend
 * has looked), or those in the view if there is no query. */
function runSearch(query: string): void {
  const q = searchKey(query.trim());
  if (!q || !getState().tree) {
    textHits = { query: "", hits: [] };
    renderLists();
    return;
  }
  renderSearchResults(q);
  searchInText(q);
}

const searchInText = debounce((q: string) => {
  void (async () => {
    // Skip queries that were typed over meanwhile, before and after asking.
    const isCurrent = () => searchKey(el.search.value.trim()) === q;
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
  const info = new Map(notes.map((note) => [note.path, note]));
  const now = Date.now();
  const paths = new Set([...byName.map((f) => f.path), ...hits.keys()]);
  const rows = Array.from(paths, (path) => {
    const note = info.get(path) ?? { path, excerpt: "", modified: 0, tags: [] };
    return listed(note, hits.get(path) ?? note.excerpt, now);
  });
  showNotes("Search", `search ${q}`, rows, textHits.query === q ? "No matching notes." : "Searching…");
}

/** Open a note from a list, at the match or link if there is one. */
async function openResult(path: string, hit: TextHit | undefined): Promise<void> {
  if (getState().activePath !== path) await openNote(path);
  if (!hit?.matched || getState().activePath !== path) return;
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
  if (previewMode) await previewShown;
  const isThere = previewMode ? await preview.goTo(place) : editor.goTo(place);
  if (!isThere) setSaveStatus(`This note has no "${place}"`);
}

/** Follow a link that was clicked while writing. The backend says where it leads, as it
 * does for reading. */
async function followLink(source: string): Promise<void> {
  const { activePath } = getState();
  if (!activePath) return;
  try {
    const { html } = await api.renderMarkdown(activePath, source);
    if (getState().activePath === activePath) preview.follow(html, activePath);
  } catch (err) {
    reportError("followLink", err);
  }
}

/** Open the first search result (Enter in the search box). */
function openFirstResult(): void {
  el.noteList.querySelector<HTMLElement>(".note-row")?.click();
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
    if (request !== previewRequest || !previewMode) return;
    showPane(); // not before, or the note would be empty for a moment
    await preview.render(rendered, activePath);
  } catch (err) {
    setPreviewMode(false);
    reportError("renderMarkdown", err);
  }
}

/** Show the text to write in, or the one to read. */
function showPane(): void {
  el.noteBody.classList.toggle("mode-preview", previewMode);
  el.noteBody.classList.toggle("mode-edit", !previewMode);
}

/** Switch between editing and reading (preview), never side by side. */
function setPreviewMode(enabled: boolean, keepFocus = false): void {
  previewMode = enabled;
  el.btnPreview.setAttribute("aria-pressed", String(enabled));
  if (enabled) {
    void updatePreview();
  } else {
    showPane();
    if (!keepFocus) editor.focus();
  }
}

/** Switch to the other pane, at the same place in the note. */
function togglePreview(): void {
  const pane = previewMode ? preview : editor;
  // Without scrolling, switching back and forth must not move anything.
  if (!pane.isAt(switchedAt)) switchedAt = pane.topLine();
  if (!previewMode) preview.startAt(switchedAt);
  setPreviewMode(!previewMode);
  if (!previewMode && !editor.isAt(switchedAt)) editor.showLine(switchedAt);
}

/** Rebuild the index after edits settle, then refresh what depends on it. */
const scheduleIndexRefresh = debounce(() => {
  void (async () => {
    try {
      await api.refreshIndex();
      await loadNotes();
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

/** Put a diagram together, or change one that the note has. */
function designDiagram(place: DiagramPlace): void {
  const { activePath } = getState();
  if (!activePath) return;
  designer.open({
    source: place.source ?? KINDS[0].source,
    isNew: place.source === null,
    write: (source) => getState().activePath === activePath && place.write(source),
    done: () => {
      place.done();
      if (previewMode) void updatePreview();
    },
  });
}

/** Show how the notes are linked: all of them, or only those around `note`. */
async function openGraph(note?: string): Promise<void> {
  const { vaultRoot, activePath } = getState();
  if (!vaultRoot) return;
  try {
    await session.save(); // with the links just written
    await api.refreshIndex();
    screens.closeFolders();
    graph.open(await api.getGraph(), note ?? activePath, note !== undefined);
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
  leaveStaleLinks();
  recentNotes = [];
  trail.clear();
  notes = [];
  tags = [];
  view = { kind: "all" };
  showAllTags = false;
  el.vaultName.textContent = baseName(info.root);
  el.vaultName.title = info.root;
  screens.start();
  el.search.value = "";
  runSearch("");
  setSaveStatus(takeCopyNotice() ?? "");
  void loadNotes();
  github.reset();
  clashView.reset();
  gitLine.render(null); // not the one of the last vault
  void refreshGitStatus().then(() => syncWithGitHub()); // show the vault's Git line
}

/** Last part of a path on this computer. */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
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

/** Leave this vault for one at a known path. */
async function switchVault(path: string): Promise<void> {
  if (!(await leaveNote())) return;
  try {
    // As in openVault: no save of the old note may land in the new vault.
    await session.exclusive(() => openVaultByPath(path));
  } catch (err) {
    reportError("switchVault", err);
  }
}

/** Open a vault at a known path (auto-reopen / recent vault). */
async function openVaultByPath(path: string): Promise<void> {
  applyVault(await api.openVault(path));
}

async function recentVaults(): Promise<string[]> {
  try {
    return await api.getRecentVaults();
  } catch {
    return []; // no config yet
  }
}

/** Fill the place of the note while none is open. */
async function renderWelcome(): Promise<void> {
  const hasVault = getState().vaultRoot !== null;
  const vaults = hasVault ? [] : await recentVaults();
  if (getState().activePath || hasVault !== (getState().vaultRoot !== null)) return;

  const add = (tag: string, className: string, text: string, onClick?: () => void) => {
    const part = document.createElement(tag);
    part.className = className;
    part.textContent = text;
    if (onClick) part.addEventListener("click", onClick);
    return part;
  };
  const row = (name: string, details: string, onClick: () => void) => {
    const button = add("button", "welcome-row", "", onClick);
    button.append(add("strong", "", name), add("span", "", details));
    return button;
  };
  const parts: HTMLElement[] = [];
  if (hasVault) {
    parts.push(
      add("h1", "", notes.length > 0 ? "No note is open" : "Your first note"),
      add("button", "modal-btn primary", isAndroid ? "New note" : `New note  ${keys("N")}`, () => void newNote()),
    );
    const now = Date.now();
    for (const note of notesIn(notes, { kind: "all" }, now).slice(0, 5)) {
      const details = dateLabel(note.modified, now);
      parts.push(row(noteName(note.path), details, () => void openNote(note.path)));
    }
  } else {
    parts.push(
      add("h1", "", "Welcome to CreWrite"),
      add("p", "", "Open a folder and write in it. Your notes are ordinary Markdown files, and they stay on this computer."),
      add("button", "modal-btn primary", "Open a folder…", () => void openVault()),
    );
    for (const path of vaults) {
      const open = () => void openVaultByPath(path).catch((err) => reportError("openRecent", err));
      parts.push(row(baseName(path), path, open));
    }
    if (isGitHubOffered) {
      parts.push(row("Open from GitHub…", "Notes from another device", () => void openFromGitHub()));
    }
    parts.push(row("Settings", keys(","), () => void openSettings()));
  }
  el.welcome.replaceChildren(...parts);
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
  isGitHubOffered = await api.githubIsOffered().catch(() => false);

  if (isAndroid) {
    await openVault(); // the only one it has
    return;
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
  await renderWelcome();
}

/** Clear the editor pane (no note open). Unsaved edits are dropped. */
function closeActiveNote(): void {
  session.close();
  showNote(false);
  screens.showList();
  setInlineTitle(null);
  editor.clear();
  refreshEditorStats();
  preview.setEmpty();
  mentions.show([]);
  void renderWelcome();
}

/** Show the note, or what is there while none is open. */
function showNote(isOpen: boolean): void {
  el.note.hidden = el.btnPreview.hidden = el.btnMore.hidden = !isOpen;
  el.welcome.hidden = isOpen;
}

/**
 * Store unsaved edits before the editor shows something else. False = stay on
 * the current note. If saving is impossible (e.g. the drive is gone) the user
 * decides, so a broken note can't trap them.
 */
async function leaveNote(): Promise<boolean> {
  editor.lookAtHeadings();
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

interface OpenOptions {
  /** It was just created, so it is there to be written in. */
  isNew?: boolean;
  /** Going back or forward leads to it. */
  steps?: -1 | 1;
  /** Don't put the cursor in the text. */
  keepFocus?: boolean;
}

async function openNote(path: string, { isNew, steps, keepFocus }: OpenOptions = {}): Promise<void> {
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
    if (steps) trail.go(steps);
    else trail.visit(path);
    showNote(true);
    screens.showNote();
    setInlineTitle(path);
    setSaveStatus(takeCopyNotice() ?? "Saved");
    editor.setContent(content);
    el.noteScroll.scrollTop = 0; // not where the last note was
    preview.startAt(0);
    switchedAt = 0;
    refreshEditorStats();
    // The first note opens in the configured view (focuses the editor, or renders
    // the preview). After that the view stays as it is, so following links while
    // reading doesn't switch to editing.
    setPreviewMode(!isNew && (isFirst ? settings.defaultView === "preview" : previewMode), keepFocus || isPhone());
    renderLists();
    mentions.show([]); // not those of the last note
    await loadMentions();
  } catch (err) {
    reportError("openNote", err);
  }
}

/** Go back or forward through the notes that were opened. */
function goThroughHistory(steps: -1 | 1): void {
  const path = trail.peek(steps);
  if (path !== undefined) void openNote(path, { steps });
}

function updateHistoryButtons(): void {
  el.btnBack.disabled = trail.peek(-1) === undefined;
  el.btnForward.disabled = trail.peek(1) === undefined;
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
  await loadNotes();
}

/** Bring the open note in line with its file after an outside change. */
async function syncActiveNote(): Promise<void> {
  const result = await session.syncFromDisk();
  if (result === "reloaded") {
    setSaveStatus("Reloaded from disk");
  } else if (result === "removed") {
    closeActiveNote();
    setSaveStatus("File deleted on disk");
    renderLists();
  }
}

/** The folder that new notes and folders go to: the one that is shown. */
function currentDir(): string {
  return view.kind === "folder" ? view.path : "";
}

/** The folder that new notes go to. */
function newNoteDir(): string {
  return settings.newNoteLocation === "root" ? "" : currentDir();
}

const inDir = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** Create an empty note called `input` (it can also be a path) and open it. */
async function createNamed(input: string): Promise<void> {
  const named = /\.(md|markdown)$/i.test(input) ? input : `${input}.md`;
  await createNote(inDir(newNoteDir(), named));
}

/** Create an empty note and open it. False if that failed. */
async function createNote(path: string): Promise<boolean> {
  try {
    setState({ tree: await api.createNote(path) });
    showWhereItIs(path);
    await loadNotes();
    await openNote(path, { isNew: true });
    return true;
  } catch (err) {
    reportError("createNote", err);
    return false;
  }
}

/** Make sure that a new note is in the list. */
function showWhereItIs(path: string): void {
  const dir = parentDir(path);
  expandTo(path);
  el.search.value = "";
  const isListed = view.kind === "all" || view.kind === "today" || (view.kind === "folder" && path.startsWith(`${view.path}/`));
  if (!isListed) view = dir ? { kind: "folder", path: dir } : { kind: "all" };
}

/** Create a note in `dir`, with the name ready to be typed. */
async function newNote(dir = newNoteDir()): Promise<void> {
  await session.idle(); // a rename from the title may be about to free a name
  const { tree } = getState();
  if (!tree) return;
  const files: { path: string; name: string }[] = [];
  flattenFiles(tree, files);
  if (await createNote(newNotePath(dir, files.map(({ path }) => path)))) editTitle();
}

/** Put the cursor in the name of the open note, to type another. */
function editTitle(): void {
  el.noteScroll.scrollTop = 0;
  el.inlineTitle.focus();
  el.inlineTitle.select();
}

// The notes opened since the vault was, the last one first.
let recentNotes: string[] = [];
let closeQuickOpen: (() => void) | null = null;

/** What the back button of a phone does: close what is on top, or go to the screen before
 * this one. False if there is nothing to go back from. */
function goBack(): boolean {
  if (closeMenu()) return true;
  if (document.querySelector(".modal-overlay")) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return true;
  }
  if (Page.shown) {
    Page.shown.back();
    return true;
  }
  if (screens.back()) return true;
  if (el.search.value || view.kind !== "all") {
    showView({ kind: "all" });
    return true;
  }
  return false;
}

/** Whether something is open over the window. */
function isDialogOpen(): boolean {
  const overlays = document.querySelectorAll<HTMLElement>(".modal-overlay, .view");
  return Array.from(overlays).some((overlay) => !overlay.hidden);
}

/** Open a note by typing a few letters of its name (⌘O). Again closes it. */
function toggleQuickOpen(): void {
  if (closeQuickOpen) {
    closeQuickOpen();
    return;
  }
  const { tree, activePath } = getState();
  if (!tree || isDialogOpen()) return;

  const files: { path: string; name: string }[] = [];
  flattenFiles(tree, files);
  const backToNote = () => {
    closeQuickOpen = null;
    if (!previewMode && activePath) editor.focus();
  };
  closeQuickOpen = quickOpen({
    notes: files,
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

/** Create a folder in `dir` and show it. */
async function newFolder(dir = ""): Promise<void> {
  if (!getState().vaultRoot) return;
  const input = await promptText({
    title: dir ? `New folder in ${dir}` : "New folder",
    placeholder: "Name",
    confirmLabel: "Create",
  });
  if (!input) return;
  const path = inDir(dir, input);
  try {
    setState({ tree: await api.createFolder(path) });
    expandTo(path);
    showView({ kind: "folder", path });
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

/** Compile the notes in `dir` ("" = all) into a single one (prompts for its name). */
async function compileFolder(dir: string): Promise<void> {
  // Default the output to a file *outside* the folder (in its parent), named
  // after the folder.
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
    setState({ tree });
    showWhereItIs(output);
    await loadNotes();
    await openNote(output); // show the result
  } catch (err) {
    reportError("compileFolder", err);
  }
}

/** A note or folder that something is done with. */
interface Entry {
  path: string;
  isDir: boolean;
}

/** Rename a note or folder via a popup (kept in its current folder). */
async function renameEntry(entry: Entry): Promise<void> {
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
    await renameOnDisk(from, dest);
  } catch (err) {
    reportError("renameEntry", err);
  }
}

/** Move a note or folder to the Trash (after confirmation). */
async function deleteEntry(entry: Entry): Promise<void> {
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
    if (view.kind === "folder" && (view.path === entry.path || view.path.startsWith(`${entry.path}/`))) {
      const parent = parentDir(entry.path);
      view = parent ? { kind: "folder", path: parent } : { kind: "all" };
    }
    setState({ tree });
    await loadNotes();
    setSaveStatus("Moved to Trash");
  } catch (err) {
    reportError("deleteEntry", err);
  }
}

/** Choose a folder to move a note or folder to. */
function chooseWhereTo(entry: Entry): void {
  const { tree } = getState();
  if (!tree || isDialogOpen()) return;
  const folders = [{ path: "", name: tree.name }];
  const add = (node: FileNode) => {
    for (const child of node.children) {
      if (!child.isDir || child.path === entry.path) continue;
      folders.push({ path: child.path, name: child.name });
      add(child);
    }
  };
  add(tree);
  quickOpen({
    notes: folders.filter(({ path }) => path !== parentDir(entry.path)),
    recent: [],
    placeholder: `Move “${entry.isDir ? entry.path : noteName(entry.path)}” to…`,
    onOpen: (dir) => void moveEntry(entry.path, dir),
    onCancel: () => {},
  });
}

/** In a menu. Android's way of choosing where a file goes isn't supported yet. */
const exportItem = (label: string, ctx: ExportContext) => (isAndroid ? [] : [{ label, run: () => void openExport(ctx) }]);

async function openExport(ctx: ExportContext): Promise<void> {
  if (isExporting) return;
  const request = await askExport(ctx, settings);
  if (!request) return;
  // The next one starts with the same choices.
  settings = { ...settings, ...exportSettings(request.settings) };
  persistSettings(settings);
  isExporting = true;
  try {
    await session.save(); // the files are made of what is on the disk
    setSaveStatus((await runExport(request, setSaveStatus)) ?? "Saved");
  } catch (err) {
    reportError("export", err);
  } finally {
    isExporting = false;
  }
}

/** Two exports would be on the same page at once. */
let isExporting = false;

/** Only the part of the settings that the export dialog changes. */
function exportSettings(from: Settings): Partial<Settings> {
  return Object.fromEntries(Object.entries(from).filter(([key]) => key.startsWith("export")));
}

async function printPaper(path: string): Promise<void> {
  if (isExporting) return;
  isExporting = true;
  try {
    await session.save();
    await printNote(path, settings);
  } catch (err) {
    reportError("print", err);
  } finally {
    isExporting = false;
  }
}

/** What can be done with a note. */
function noteActions(path: string): MenuItem[] {
  const entry = { path, isDir: false };
  const isOpen = path === getState().activePath;
  return [
    { label: "Rename", run: () => (isOpen ? editTitle() : void renameEntry(entry)) },
    { label: "Move to a folder…", run: () => chooseWhereTo(entry) },
    { label: "Show in graph", run: () => void openGraph(path) },
    ...exportItem("Export…", { activePath: path, selectedDir: parentDir(path) }),
    ...(isMac ? [{ label: "Print…", ...(isOpen ? { hint: keys("P") } : {}), run: () => void printPaper(path) }] : []),
    ...(gitLine.status?.hasHead ? [{ label: "History", run: () => void openHistory(path) }] : []),
    "line",
    { label: "Delete", danger: true, run: () => void deleteEntry(entry) },
  ];
}

/** What can be done with a folder. */
function folderActions(path: string): MenuItem[] {
  const entry = { path, isDir: true };
  return [
    { label: "New note here", run: () => void newNote(path) },
    { label: "New folder here…", run: () => void newFolder(path) },
    "line",
    { label: "Rename…", run: () => void renameEntry(entry) },
    { label: "Move to a folder…", run: () => chooseWhereTo(entry) },
    ...exportItem("Export…", { activePath: null, selectedDir: path }),
    { label: "Join into one note…", run: () => void compileFolder(path) },
    "line",
    { label: "Delete", danger: true, run: () => void deleteEntry(entry) },
  ];
}

/** What can be done with the vault, and the others that can be opened. */
async function openVaultMenu(): Promise<void> {
  const { vaultRoot } = getState();
  const others = (await recentVaults()).filter((path) => path !== vaultRoot);
  const items = inGroups([
    [
      ...others.map((path) => ({ label: baseName(path), run: () => void switchVault(path) })),
      ...(isAndroid ? [] : [{ label: "Open another folder…", run: () => void openVault() }]),
      ...(isGitHubOffered && !isAndroid ? [{ label: "Open from GitHub…", run: () => void openFromGitHub() }] : []),
    ],
    [
      ...exportItem("Export all notes…", { activePath: null, selectedDir: "" }),
      { label: "Join all into one note…", run: () => void compileFolder("") },
    ],
  ]);
  openMenu(el.btnVault, items);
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
      renderLists();
    } catch (err) {
      reportError("watcher.refreshTree", err);
    }
    scheduleIndexRefresh();
  })();
}, 200);

// ---------------------------------------------------------------------------
// Wire up
// ---------------------------------------------------------------------------

el.btnVault.addEventListener("click", () => void openVaultMenu());
el.btnNew.addEventListener("click", () => void newNote());
el.btnNewFolder.addEventListener("click", () => void newFolder());
el.btnGraph.addEventListener("click", () => void openGraph());
el.btnTrash.hidden = !isAndroid;
el.btnTrash.addEventListener("click", () => void openTrash());
el.btnSettings.addEventListener("click", () => void openSettings());
el.btnLists.addEventListener("click", () => showLists(el.layout.classList.contains("lists-hidden")));
el.btnFolders.addEventListener("click", () => screens.openFolders());
el.btnNotes.addEventListener("click", () => screens.showList());
el.btnBack.addEventListener("click", () => goThroughHistory(-1));
el.btnForward.addEventListener("click", () => goThroughHistory(1));
el.btnMore.addEventListener("click", () => {
  const { activePath } = getState();
  if (activePath) openMenu(el.btnMore, noteActions(activePath));
});
makeDropTarget(el.foldersScroll, "", (from) => void moveEntry(from, ""));

// Right clicks. A note or a folder in the lists has its own menu (see `onMenu`).
bindContextMenus();
const newNoteItem: MenuItem = { label: "New note", hint: keys("N"), run: () => void newNote() };
/** Have a right click on `area`, where nothing in it has a menu of its own, open one. */
function onRightClick(area: HTMLElement, open: (e: MouseEvent) => void): void {
  area.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented || !getState().vaultRoot) return;
    e.preventDefault();
    open(e);
  });
}
onRightClick(el.noteList, (e) => openMenu({ x: e.clientX, y: e.clientY }, [newNoteItem]));
onRightClick(el.foldersScroll, (e) => {
  openMenu({ x: e.clientX, y: e.clientY }, [newNoteItem, { label: "New folder…", run: () => void newFolder() }]);
});
el.noteScroll.addEventListener("contextmenu", (e) => {
  const { activePath } = getState();
  const target = e.target as Element;
  if (!activePath || el.inlineTitle.contains(target) || el.mentions.contains(target)) return;
  if (isTouch(e)) return;
  if (!previewMode) {
    editor.openMenu(e);
    return;
  }
  e.preventDefault();
  const { items, line } = preview.clicked(target);
  const write: MenuItem = {
    label: "Write here",
    hint: keys("E"),
    run: () => {
      togglePreview();
      if (line !== null) editor.goToLine(line);
    },
  };
  openMenu({ x: e.clientX, y: e.clientY }, inGroups([items, [write], items.length > 0 ? [] : noteActions(activePath)]));
});

/** Show or hide the folders and the list of notes. */
function showLists(visible: boolean): void {
  el.layout.classList.toggle("lists-hidden", !visible);
}

/** Gather version/config/vault info for the About tab, then open the panel. */
async function openSettings(): Promise<void> {
  let info: AppInfo = { version: "—", configPath: null };
  try {
    info = await api.appInfo();
  } catch {
    /* non-critical — About just shows placeholders */
  }
  screens.closeFolders();
  settingsPanel.open(settings, { ...info, vaultPath: getState().vaultRoot ?? null });
}

el.search.addEventListener("input", () => {
  renderLists(); // nothing is chosen in the first column while searching
});
el.search.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    openFirstResult();
  } else if (e.key === "Escape") {
    e.preventDefault();
    el.search.value = "";
    runSearch("");
    el.search.blur();
  }
});

// The title: Enter renames and goes on to the text, Escape reverts, blur renames.
el.inlineTitle.addEventListener("input", fitTitle);
const leaveTitle = (e: Event) => {
  e.preventDefault();
  el.inlineTitle.blur();
  if (!previewMode) editor.focus();
};
el.inlineTitle.addEventListener("keydown", (e) => {
  if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
  if (e.key === "Escape") setInlineTitle(getState().activePath);
  leaveTitle(e);
});
// While the keyboard of a phone still suggests words, it doesn't say which key was
// pressed, only that there should be a new line.
el.inlineTitle.addEventListener("beforeinput", (e) => {
  if (e.inputType === "insertLineBreak") leaveTitle(e);
});
el.inlineTitle.addEventListener("blur", () => {
  titleSaved = renameActiveNote(el.inlineTitle.value);
});
new ResizeObserver(fitTitle).observe(el.noteScroll);
// Until a font is read from its file, the text is in another one, with other widths.
document.fonts.addEventListener("loadingdone", () => {
  fitTitle();
  editor.remeasure();
});
el.btnPreview.addEventListener("click", togglePreview);

// Below a short text there is still room to click and write.
el.note.addEventListener("mousedown", (e) => {
  const isEmptyPlace = e.target === el.note || e.target === el.noteBody;
  const isBelow = e.clientY > el.editorMount.getBoundingClientRect().bottom;
  if (!isEmptyPlace || !isBelow || previewMode) return;
  e.preventDefault();
  editor.focusEnd();
});

// Changed-on-disk bar.
el.staleLinksLeave.addEventListener("click", leaveStaleLinks);
el.staleLinksUpdate.addEventListener("click", () => void updateStaleLinks());
el.conflictMine.addEventListener("click", () => void session.keepMine());
el.conflictDisk.addEventListener("click", () => {
  void session.useDisk(false).then((ok) => ok && setSaveStatus("Loaded from disk"));
});
el.conflictBoth.addEventListener("click", () => {
  void session.useDisk(true).then((ok) => ok && setSaveStatus(takeCopyNotice() ?? "Loaded from disk"));
});
// (The editor reports keystrokes via its onInput callback → markEditing.)

void api.onVaultChanged((event) => void handleVaultChanged(event));

// --- Data-loss protection: flush unsaved edits on blur / hide / quit -------

// Blur and hide are reliable (the page isn't tearing down, so the async save
// completes). beforeunload is best-effort only.
const saveNow = () => {
  designer.write();
  void session.save();
};
window.addEventListener("blur", saveNow);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) saveNow();
});
window.addEventListener("beforeunload", saveNow);

/** What a key does together with ⌘ (or Ctrl). */
function shortcut(e: KeyboardEvent): (() => void) | undefined {
  // With Alt, the key gives another character, so go by its place on the keyboard.
  if (e.altKey) {
    if (e.shiftKey) return undefined;
    return {
      KeyS: () => showLists(el.layout.classList.contains("lists-hidden")),
      ArrowLeft: () => goThroughHistory(-1),
      ArrowRight: () => goThroughHistory(1),
    }[e.code];
  }
  const key = e.key.toLowerCase();
  if (e.shiftKey) {
    if (key !== "f") return undefined;
    return () => {
      showLists(true);
      el.search.focus();
      el.search.select();
    };
  }
  return {
    n: () => void newNote(),
    e: () => getState().activePath && togglePreview(),
    p: () => {
      const { activePath } = getState();
      if (activePath && isMac) void printPaper(activePath);
    },
    ",": () => void openSettings(),
  }[key];
}

document.addEventListener(
  "keydown",
  (e) => {
    const isMod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!isMod) return;
    // This one closes its own box too.
    const isQuickOpen = e.key.toLowerCase() === "o" && !e.altKey && !e.shiftKey;
    const run = isQuickOpen ? toggleQuickOpen : shortcut(e);
    if (!run) return;
    e.preventDefault();
    // What was typed as a title counts, though the cursor is still in it.
    if (document.activeElement === el.inlineTitle) el.inlineTitle.blur();
    const isUsable = getState().vaultRoot !== null || e.key === ",";
    if (!e.repeat && (isQuickOpen || (isUsable && !isDialogOpen()))) run();
  },
  true, // before the editor, which may have its own use for it
);

// "Today" can be over since the lists were drawn.
window.addEventListener("focus", renderLists);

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
      await designer.flush();
      if (!(await session.leave())) {
        closing = "asking";
        void api.declineQuit();
      }
      safe = await leaveNote();
      if (safe) await sendBeforeClosing();
    } catch (err) {
      console.error("[beforeClose]", err);
    }
    if (safe) await getCurrentWindow().destroy();
  } finally {
    closing = "no";
  }
});

// Android has a button, or a swipe from the side, that goes back.
followAndroidBars();
if (isAndroid) {
  void api.onBackButton(() => {
    if (!goBack()) leaveAndroidWindow();
  });
}

// Auto-reopen the last vault (or show recent vaults).
void init();
