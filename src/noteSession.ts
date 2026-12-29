// The open note's save state: when to write, when it's safe to leave the note,
// and what to do when the file changed on disk underneath us.
//
// DOM-free on purpose, so the rules that protect the user's text are unit-tested
// (see tests/noteSession.test.ts). main.ts supplies the editor and the backend.

import { getState, setState } from "./store.ts";

export interface NoteSessionDeps {
  /** Read a note from disk. Rejects with `{ kind: "NotFound" }` if it's gone. */
  read: (path: string) => Promise<string>;
  /**
   * Write a note. With `expected` set, rejects with `{ kind: "Conflict" }` when
   * the file no longer holds that content; null overwrites unconditionally.
   */
  write: (path: string, content: string, expected: string | null) => Promise<void>;
  /** Save `content` to a new file next to `path`. */
  writeCopy: (path: string, content: string) => Promise<void>;
  /** The editor's current text. */
  getText: () => string;
  /** Replace the editor's text for the same note (undoable). */
  replaceText: (content: string) => void;
  /** Something was written to the open note. */
  onSaved: () => void;
  /** The note entered or left the "changed on disk" state. */
  onConflict: (active: boolean) => void;
  onStatus: (text: string) => void;
  onError: (context: string, err: unknown) => void;
}

export type SaveResult = "saved" | "conflict" | "failed";
export type DiskSync = "unchanged" | "reloaded" | "conflict" | "removed";

function kindOf(err: unknown): string | undefined {
  return (err as { kind?: string } | null)?.kind;
}

export class NoteSession {
  private deps: NoteSessionDeps;
  private conflict = false;
  /** Changes when another note is opened, but not when this one is renamed. */
  private noteId = 0;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(deps: NoteSessionDeps) {
    this.deps = deps;
  }

  /**
   * Run `fn` with no save or disk check in flight. Backend commands run in
   * parallel, so anything that moves or replaces the open file goes through
   * here. Don't call other locking methods from inside `fn` — they would wait
   * for it forever.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Wait until every save or rename already started has finished. */
  idle(): Promise<void> {
    return this.exclusive(async () => {});
  }

  /** Make `path` the open note. The caller has already left the previous one. */
  open(path: string, content: string): void {
    this.noteId++;
    setState({ activePath: path, savedContent: content, dirty: false });
    this.setConflict(false);
  }

  /** No note is open any more. Unsaved text is dropped. */
  close(): void {
    this.noteId++;
    setState({ activePath: null, savedContent: "", dirty: false });
    this.setConflict(false);
  }

  /** Write unsaved edits. Never overwrites a version we haven't seen. */
  save(): Promise<SaveResult> {
    return this.exclusive(() => this.saveNow());
  }

  /**
   * Put unsaved edits somewhere safe before the editor's text is replaced. An
   * unresolved conflict is kept as a copy next to the note, so neither version
   * is lost. False means the edits could not be stored.
   */
  leave(): Promise<boolean> {
    return this.exclusive(async () => {
      // Loops because the user can keep typing while a write is running.
      while (getState().activePath && getState().dirty) {
        const result = await this.saveNow();
        if (result === "failed") return false;
        if (result === "conflict" && !(await this.copyNow())) return false;
      }
      return true;
    });
  }

  /** Compare the open note with the file after a change was seen on disk. */
  syncFromDisk(): Promise<DiskSync> {
    return this.exclusive(async () => {
      const { activePath: path } = getState();
      const id = this.noteId;
      if (!path) return "unchanged";

      let disk: string;
      try {
        disk = await this.deps.read(path);
      } catch (err) {
        if (this.noteId !== id) return "unchanged";
        if (kindOf(err) !== "NotFound") {
          this.deps.onError("syncFromDisk", err);
          return "unchanged";
        }
        // With unsaved edits the note stays open, and saving recreates it.
        return getState().dirty ? "unchanged" : "removed";
      }
      if (this.noteId !== id) return "unchanged";

      if (disk === getState().savedContent) {
        // Our own write, or the outside change was reverted.
        if (this.conflict) {
          this.setConflict(false);
          await this.saveNow();
        }
        return "unchanged";
      }
      if (disk === this.deps.getText()) {
        setState({ savedContent: disk, dirty: false });
        this.setConflict(false);
        return "unchanged";
      }
      if (getState().dirty) {
        this.setConflict(true);
        return "conflict";
      }
      this.showDisk(disk);
      return "reloaded";
    });
  }

  /** Resolve a conflict: overwrite the file with the editor's text. */
  keepMine(): Promise<SaveResult> {
    return this.exclusive(() => this.saveNow(true));
  }

  /** Resolve a conflict: load the file, optionally keeping our text as a copy. */
  useDisk(keepCopy: boolean): Promise<boolean> {
    return this.exclusive(async () => {
      const { activePath: path } = getState();
      const id = this.noteId;
      if (!path) return false;
      try {
        const disk = await this.deps.read(path);
        if (this.noteId !== id) return false;
        if (keepCopy && !(await this.copyNow())) return false;
        if (this.noteId !== id) return false;
        this.showDisk(disk);
        return true;
      } catch (err) {
        this.deps.onError("useDisk", err);
        return false;
      }
    });
  }

  private async saveNow(overwrite = false): Promise<SaveResult> {
    const { activePath: path, savedContent, dirty } = getState();
    const id = this.noteId;
    if (!path) return "saved";
    if (this.conflict && !overwrite) return "conflict";

    if (!dirty && !overwrite) return "saved";

    const text = this.deps.getText();
    if (text === savedContent && !overwrite) {
      setState({ dirty: false }); // edited back to what's on disk
      this.deps.onStatus("Saved");
      return "saved";
    }

    this.deps.onStatus("Saving…");
    try {
      await this.deps.write(path, text, overwrite ? null : savedContent);
    } catch (err) {
      if (kindOf(err) === "Conflict") {
        if (this.noteId === id) this.setConflict(true);
        return "conflict";
      }
      this.deps.onError("save", err);
      return "failed";
    }
    if (this.noteId === id) {
      // The user may have typed while the write ran; that text is still unsaved.
      const typedMore = this.deps.getText() !== text;
      setState({ savedContent: text, dirty: typedMore });
      this.setConflict(false);
      this.deps.onStatus(typedMore ? "Editing…" : "Saved");
    }
    this.deps.onSaved();
    return "saved";
  }

  /** Store the editor's text as a conflict copy and stop treating it as unsaved. */
  private async copyNow(): Promise<boolean> {
    const { activePath: path } = getState();
    const id = this.noteId;
    if (!path) return true;
    const text = this.deps.getText();
    try {
      await this.deps.writeCopy(path, text);
    } catch (err) {
      this.deps.onError("saveCopy", err);
      return false;
    }
    if (this.noteId === id) {
      setState({ dirty: this.deps.getText() !== text });
      this.setConflict(false);
    }
    return true;
  }

  private showDisk(disk: string): void {
    setState({ savedContent: disk, dirty: false });
    this.deps.replaceText(disk);
    this.setConflict(false);
  }

  private setConflict(active: boolean): void {
    if (this.conflict === active) return;
    this.conflict = active;
    this.deps.onConflict(active);
  }
}
