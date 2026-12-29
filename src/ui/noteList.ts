// The second column: the notes of a folder, a tag or a search.

import type { TextHit } from "../types";
import { makeDraggable } from "./tree.ts";

/** A note as it is listed. */
export interface ListedNote {
  path: string;
  title: string;
  /** What is below the title: how the note starts, or where it matches. */
  text: string | TextHit;
  /** The last line: when it was changed, and where it is. */
  details: string;
}

export interface NoteListCallbacks {
  /** `byArrow`: it was reached with the arrow keys, which should go on working. */
  onOpen: (note: ListedNote, byArrow: boolean) => void;
  /** A note was right-clicked. */
  onMenu: (path: string, at: { x: number; y: number }) => void;
}

/** How many notes to draw at first, and each time the end comes near. */
const BATCH = 100;

export class NoteList {
  private mount: HTMLElement;
  private cb: NoteListCallbacks;
  private notes: ListedNote[] = [];
  private active: string | null = null;
  private drawn = 0;

  constructor(mount: HTMLElement, cb: NoteListCallbacks) {
    this.mount = mount;
    this.cb = cb;
    mount.addEventListener("scroll", () => {
      const left = mount.scrollHeight - mount.scrollTop - mount.clientHeight;
      if (left < 600) this.drawMore();
    });
    mount.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const at = this.notes.findIndex((note) => note.path === this.active);
      const next = this.notes[at + step];
      if (next) this.cb.onOpen(next, true);
    });
  }

  /** Show these notes. `isSame`: it is still the same list, which can have changed. */
  show(notes: ListedNote[], active: string | null, isSame: boolean, empty: string): void {
    const isNewActive = active !== this.active;
    this.notes = notes;
    this.active = active;
    const count = isSame ? Math.max(this.drawn, BATCH) : BATCH;
    this.drawn = 0;
    const { scrollTop } = this.mount;
    this.mount.replaceChildren();
    if (notes.length === 0) {
      const hint = document.createElement("div");
      hint.className = "list-empty";
      hint.textContent = empty;
      this.mount.append(hint);
    }
    this.drawMore(count);
    this.mount.scrollTop = isSame ? scrollTop : 0;
    if (isNewActive) this.mount.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }

  private drawMore(count = BATCH): void {
    const rows = this.notes.slice(this.drawn, this.drawn + count).map((note) => this.row(note));
    this.drawn += rows.length;
    this.mount.append(...rows);
  }

  private row(note: ListedNote): HTMLElement {
    const row = document.createElement("div");
    row.className = note.path === this.active ? "note-row selected" : "note-row";
    const text = part("note-row-text", "");
    if (typeof note.text === "string") text.textContent = note.text;
    else text.append(...hitParts(note.text));
    row.append(part("note-row-title", note.title), text, part("note-row-details", note.details));
    row.addEventListener("click", () => this.cb.onOpen(note, false));
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.cb.onMenu(note.path, { x: e.clientX, y: e.clientY });
    });
    makeDraggable(row, note.path);
    return row;
  }
}

/** The line of a match, with the match marked. */
export function hitParts(hit: TextHit): HTMLElement[] {
  return [part("", hit.before), part("hit", hit.matched), part("", hit.after)];
}

function part(className: string, text: string): HTMLElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}
