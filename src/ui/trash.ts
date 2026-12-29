// The Trash of a phone, where the system has none: what was deleted, and ways to put it
// back or to delete it for good.

import { dateLabel, deletionName } from "../notesView.ts";
import type { Deletion } from "../types";
import { make } from "./controls.ts";
import { confirmDialog } from "./modal.ts";
import { View } from "./view.ts";

export interface TrashCallbacks {
  load: () => Promise<Deletion[]>;
  loadText: (deletion: Deletion, file: string) => Promise<string>;
  /** Put it back. Resolves to whether it did. */
  onRestore: (deletion: Deletion) => Promise<boolean>;
  onRemove: (deletion: Deletion) => Promise<boolean>;
}

export class TrashView {
  private view = new View("Trash", "trash history");
  private list = make("div", "view-list history-list");
  private shown: Deletion | null = null;

  constructor(private cb: TrashCallbacks) {
    this.view.side.append(this.list);
  }

  async open(): Promise<void> {
    this.list.replaceChildren();
    this.view.open();
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    this.shown = null;
    this.view.main.replaceChildren();
    try {
      const all = await this.cb.load();
      this.list.replaceChildren(...all.map((deletion) => this.row(deletion)));
      if (all.length === 0) this.list.append(make("p", "list-empty", "Nothing here. Notes that you delete can be put back from here."));
    } catch (err) {
      this.list.replaceChildren(make("p", "list-empty", `The Trash couldn't be read: ${(err as { message?: string }).message ?? err}`));
    }
  }

  private row(deletion: Deletion): HTMLElement {
    const { name, details } = deletionName(deletion.files);
    const date = dateLabel(deletion.time, Date.now());
    const row = make(
      "button",
      "note-row",
      make("span", "note-row-title", name),
      make("span", "note-row-details", [`Deleted ${date.replace(/^(Today|Yesterday)/, (day) => day.toLowerCase())}`, details].filter(Boolean).join(" · ")),
    );
    row.addEventListener("click", () => void this.show(deletion));
    return row;
  }

  private async show(deletion: Deletion): Promise<void> {
    this.shown = deletion;
    const { files } = deletion;
    const { name, details } = deletionName(files);

    const back = make("button", "modal-btn primary", "Put back");
    back.addEventListener("click", () => void this.act(() => this.cb.onRestore(deletion)));
    const remove = make("button", "modal-btn", "Delete for good…");
    remove.addEventListener("click", () => void this.act(() => this.remove(deletion, name)));

    const text = make("div", "trash-text");
    const page = make(
      "div",
      "history-page",
      make("h1", "settings-title", name),
      make("div", "history-actions", make("span", "history-line", details), remove, back),
      text,
    );
    this.view.main.replaceChildren(page);
    this.view.main.scrollTop = 0;

    if (files.length > 1) {
      text.textContent = files.join("\n");
      return;
    }
    const content = await this.cb.loadText(deletion, files[0]).catch(() => null);
    if (this.shown !== deletion) return;
    text.textContent = content === null ? "It can't be shown, but it can be put back." : content || "The note is empty.";
  }

  private async remove(deletion: Deletion, name: string): Promise<boolean> {
    const ok = await confirmDialog({
      title: `Delete “${name}” for good?`,
      message: "This can't be undone.",
      confirmLabel: "Delete for good",
      danger: true,
    });
    return ok && this.cb.onRemove(deletion);
  }

  /** Do that, and go back to the list if it was done. */
  private async act(what: () => Promise<boolean>): Promise<void> {
    if (!(await what())) return;
    this.view.show("side");
    await this.refresh();
  }
}
