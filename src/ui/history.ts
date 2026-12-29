// The history of a note or of the whole vault: its versions on the left, on the right
// what changed in the chosen one, and ways to get it back.

import { dateLabel, noteName, parentDir } from "../notesView.ts";
import type { Changes, FileChange, History, Place, RenderedNote, Version } from "../types";
import { make, segments } from "./controls.ts";
import { iconSvg } from "./icons.ts";
import { Preview, type PreviewCallbacks } from "./preview.ts";
import { View } from "./view.ts";
import { diffPieces } from "./wordDiff.ts";

export interface HistoryCallbacks {
  loadVersions: (path: string | null, from: Place | null) => Promise<History>;
  /** What changed in a version, or since the last one (`null`). */
  loadChanges: (id: string | null, path: string | null) => Promise<Changes>;
  /** The text of a file in a version, or as it is now (`null`). */
  loadText: (path: string, version: Place | null) => Promise<string>;
  render: (path: string, text: string) => Promise<RenderedNote>;
  /** Put a file from a version back as `to`. */
  onRestore: (version: Place, to: string) => void;
  /** Drop what was changed in a file since the last commit, which is `version`. */
  onDiscard: (version: Place, to: string) => void;
  onGoBack: (version: Version, date: string) => void;
  onCommit: () => void;
  onDiscardAll: () => void;
  /** A link in a note was clicked. */
  links: Pick<PreviewCallbacks, "onOpenPath" | "onOpenExternal" | "onTag">;
}

/** With more files than this, their changes are shown one by one. */
const OPEN_FILES = 8;

export class HistoryView {
  private view = new View("History", "history", () => this.request++);
  private scope = make("div", "history-scope");
  private list = make("div", "view-list history-list");
  /** The note whose history it is, or null for the whole vault. */
  private note: string | null = null;
  private versions: Version[] = [];
  private next: Place | null = null;
  /** Whether something has changed since the last version. */
  private hasNow = false;
  /** The chosen version; null: what isn't committed yet. */
  private shown: Version | null = null;
  /** These count what is loaded, the list and the chosen version, so that a slower,
   * older one doesn't replace a later one. */
  private listRequest = 0;
  private request = 0;

  constructor(private cb: HistoryCallbacks) {
    this.view.side.append(this.scope, this.list);
    this.list.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const row = (e.target as HTMLElement).closest(".note-row");
      const other = e.key === "ArrowDown" ? row?.nextElementSibling : row?.previousElementSibling;
      if (!(other instanceof HTMLElement)) return;
      e.preventDefault();
      other.focus();
      if (other.classList.contains("note-row")) other.click();
    });
  }

  get isOpen(): boolean {
    return this.view.isOpen;
  }

  /** Show the history of `note`, or of the vault if it is null. `openNote` can be
   * switched to from there. */
  async open(note: string | null, openNote: string | null): Promise<void> {
    this.scope.replaceChildren();
    if (openNote) {
      const name = noteName(openNote);
      const scope = segments<string | null>([[openNote, name], [null, "All notes"]], (path) => void this.show(path));
      scope.set(note);
      this.scope.append(scope.el);
    }
    this.view.open();
    await this.show(note);
    this.list.querySelector<HTMLElement>(".selected")?.focus({ preventScroll: true });
  }

  close(): void {
    this.view.close();
  }

  /** Load it again, after a commit for example. */
  async refresh(): Promise<void> {
    if (this.isOpen) await this.show(this.note);
  }

  private async show(note: string | null): Promise<void> {
    this.note = note;
    this.listRequest++;
    const request = ++this.request;
    try {
      const [history, now] = await Promise.all([this.cb.loadVersions(note, null), this.cb.loadChanges(null, note)]);
      if (request !== this.request) return;
      this.versions = history.versions;
      this.next = history.next;
      this.hasNow = now.files.length > 0;
      this.shown = this.hasNow ? null : (this.versions[0] ?? null);
      this.renderList(now);
      if (this.hasNow || this.shown) await this.renderShown(now);
      else this.renderMessage("Nothing is committed yet.");
    } catch (err) {
      if (request === this.request) this.renderMessage(`The history couldn't be read: ${message(err)}`);
    }
  }

  private renderMessage(text: string): void {
    this.view.main.replaceChildren(make("p", "history-empty", text));
  }

  // --- The versions ---------------------------------------------------------

  private renderList(now: Changes): void {
    const rows = this.versions.map((version) => this.row(version, version.title, versionDate(version), version));
    if (this.hasNow) {
      const sum = (key: "added" | "removed") => now.files.reduce((total, file) => total + file[key], 0);
      const counts = { files: now.files.length + now.more, added: sum("added"), removed: sum("removed") };
      rows.unshift(this.row(null, "Not committed yet", "Now", counts));
    }
    if (this.next) {
      const more = make("button", "link-btn history-more", "Show older versions");
      more.addEventListener("click", () => void this.loadMore(more));
      rows.push(more);
    }
    this.list.replaceChildren(...rows);
  }

  private row(
    version: Version | null,
    title: string,
    date: string,
    counts: { files: number; added: number; removed: number },
  ): HTMLElement {
    const files = this.note === null ? ` · ${count(counts.files, "file")}` : "";
    const row = make(
      "button",
      "note-row",
      make("span", "note-row-title", title),
      make("span", "note-row-details", `${date}${files} · +${counts.added} −${counts.removed}`),
    );
    row.classList.toggle("selected", version === this.shown);
    row.addEventListener("click", () => {
      if (version === this.shown) return;
      this.list.querySelector(".selected")?.classList.remove("selected");
      row.classList.add("selected");
      this.shown = version;
      void this.renderShown();
    });
    return row;
  }

  private async loadMore(button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    const { listRequest } = this;
    const older = await this.cb.loadVersions(this.note, this.next).catch(() => null);
    if (listRequest !== this.listRequest) return;
    button.disabled = false;
    if (!older) return;
    const isFocused = document.activeElement === button;
    const from = this.versions.length + (this.hasNow ? 1 : 0);
    const { scrollTop } = this.list;
    this.versions.push(...older.versions);
    this.next = older.next;
    const rows = older.versions.map((version) => this.row(version, version.title, versionDate(version), version));
    button.before(...rows);
    if (!this.next) button.remove();
    this.list.scrollTop = scrollTop;
    if (isFocused) (this.list.children[from] as HTMLElement | undefined)?.focus();
  }

  // --- The chosen version ---------------------------------------------------

  private async renderShown(loaded?: Changes): Promise<void> {
    const { shown: version, note } = this;
    const request = ++this.request;
    let changes = loaded;
    if (!changes || version) {
      try {
        changes = await this.cb.loadChanges(version?.id ?? null, version ? version.path : note);
      } catch (err) {
        if (request === this.request) this.renderMessage(`This version couldn't be read: ${message(err)}`);
        return;
      }
      if (request !== this.request) return;
    }

    const page = make("div", "history-page", make("h1", "settings-title", version?.title ?? "Not committed yet"));
    if (version?.description) page.append(make("p", "history-description", version.description));
    const actions = make("div", "history-actions", version ? this.versionLine(version) : this.nowLine(changes));
    page.append(actions);
    if (!version) {
      actions.append(
        action("Discard all…", () => this.cb.onDiscardAll()),
        action("Commit…", () => this.cb.onCommit(), "primary"),
      );
    } else if (note === null && (this.hasNow || version !== this.versions[0])) {
      actions.append(action("Go back to this version…", () => this.cb.onGoBack(version, versionDate(version))));
    }

    const { files, more } = changes;
    for (const file of files) page.append(this.file(file, files.length <= OPEN_FILES));
    if (more) page.append(make("p", "history-empty", `${count(more, "more file")} changed in this version.`));
    if (!files.length) page.append(make("p", "history-empty", "No file changed in this version."));
    this.view.main.replaceChildren(page);
    this.view.main.scrollTop = 0;
  }

  private versionLine({ time, files, added, removed }: Version): HTMLElement {
    const what = this.note === null ? `${count(files, "file")} · ` : "";
    const line = make("span", "history-line", `${dateLabel(time, Date.now(), true)} · ${what}+${added} −${removed} lines`);
    line.title = new Date(time).toLocaleString();
    return line;
  }

  private nowLine({ files, more }: Changes): HTMLElement {
    const what = this.note === null ? `${count(files.length + more, "file")} changed` : "Changed";
    return make("span", "history-line", `${what} since the last commit`);
  }

  /** A file, what changed in it, and how to get it back. */
  private file(file: FileChange, isOpen: boolean): HTMLElement {
    const isNote = /\.(md|markdown)$/i.test(file.path);
    const isDeleted = file.kind === "deleted";
    const body = make("div", "file-body");
    const section = make("section", "file");
    const header = make("header", "file-header");
    section.append(header, body);

    if (this.note === null) {
      const toggle = make("button", "file-name");
      toggle.innerHTML = iconSvg("forward");
      const name = isNote ? noteName(file.path) : file.path.split("/").pop()!;
      toggle.append(make("span", "", name), make("span", "file-folder", parentDir(file.path)));
      const setOpen = (open: boolean) => {
        section.classList.toggle("open", open);
        toggle.setAttribute("aria-expanded", String(open));
        if (open && !body.hasChildNodes()) this.renderDiff(body, file);
      };
      toggle.addEventListener("click", () => setOpen(!section.classList.contains("open")));
      header.append(toggle);
      setOpen(isOpen);
    } else {
      section.classList.add("open");
      this.renderDiff(body, file);
    }

    const state = file.oldPath ? `was “${noteName(file.oldPath)}”` : isDeleted ? "deleted" : file.kind === "new" ? "new" : "";
    header.append(make("span", "file-state", state));
    if (isNote && file.isText) {
      let wanted = "changes";
      const shown = segments<"changes" | "note">([["changes", "Changes"], ["note", "Whole note"]], (what) => {
        section.classList.add("open");
        wanted = what;
        if (what === "changes") this.renderDiff(body, file);
        else void this.renderNote(body, file, () => wanted === "note");
      });
      shown.set("changes");
      header.append(shown.el);
    }

    const { source } = file;
    const to = this.note ?? file.path;
    if (source && (isDeleted || (this.shown && !this.isCurrent()))) {
      const label = isDeleted ? "Bring it back" : "Restore this version";
      header.append(action(label, () => this.cb.onRestore(source, to)));
    } else if (source && !this.shown) {
      header.append(action("Discard changes…", () => this.cb.onDiscard(source, to)));
    }
    return section;
  }

  /** Whether the note is what it was in the chosen version. */
  private isCurrent(): boolean {
    return this.shown === this.versions[0] && !this.hasNow;
  }

  private renderDiff(body: HTMLElement, file: FileChange): void {
    if (!file.parts.length) {
      const text = !file.isText ? "This file isn't text, so its changes can't be shown." : file.oldPath ? "Only its name changed." : "It is empty.";
      body.replaceChildren(make("p", "history-empty", text));
      return;
    }
    const parts = file.parts.map((lines) => {
      const pieces = diffPieces(lines);
      const kinds: Record<string, string> = { "+": "added", "-": "removed" };
      return make(
        "div",
        "diff-part",
        ...lines.map(([sign], i) =>
          make(
            "div",
            `diff-line ${kinds[sign] ?? ""}`,
            make("span", "diff-sign", sign === "-" ? "−" : sign),
            make("span", "diff-text", ...pieces[i].map(([text, differs]) => (differs ? make("mark", "", text) : text))),
          ),
        ),
      );
    });
    body.replaceChildren(...parts);
    if (file.isCut) body.append(make("p", "history-empty", "There is more, but that is too long to show."));
  }

  private async renderNote(body: HTMLElement, file: FileChange, isWanted: () => boolean): Promise<void> {
    try {
      const isNow = !this.shown && file.kind !== "deleted";
      const text = await this.cb.loadText(file.path, isNow ? null : file.source);
      const rendered = await this.cb.render(file.path, text);
      if (!isWanted()) return;
      const mount = make("div", "file-note");
      const preview = new Preview(mount, this.view.main, {
        ...this.cb.links,
        onMissingLink: () => {},
        onToggleTask: () => {},
      });
      body.replaceChildren(mount);
      await preview.render(rendered, file.path);
      // A task of another version can't be ticked.
      mount.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((box) => (box.disabled = true));
    } catch (err) {
      if (isWanted()) body.replaceChildren(make("p", "history-empty", message(err)));
    }
  }
}

const versionDate = (version: Version) => dateLabel(version.time, Date.now(), true);

function action(label: string, run: () => void, kind = ""): HTMLElement {
  const button = make("button", `modal-btn ${kind}`, label);
  button.addEventListener("click", run);
  return button;
}

function count(number: number, noun: string): string {
  return `${number} ${noun}${number === 1 ? "" : "s"}`;
}

/** What the backend says went wrong. */
function message(err: unknown): string {
  const { message } = (err ?? {}) as { message?: string };
  return message ?? String(err);
}
