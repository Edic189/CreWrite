// Backlinks, at the end of a note: the notes that link to it, each with the line that
// the link is in.

import { noteName } from "../notesView.ts";
import type { TextHit } from "../types";
import { iconSvg } from "./icons.ts";
import { hitParts } from "./noteList.ts";

export class Mentions {
  private isOpen = true;

  constructor(private mount: HTMLElement, private onOpen: (hit: TextHit) => void) {
    this.show([]);
  }

  /** Show these backlinks. Without any, there is nothing to see. */
  show(hits: TextHit[]): void {
    this.mount.hidden = hits.length === 0;
    if (hits.length === 0) {
      this.mount.replaceChildren();
      return;
    }
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "mentions-toggle";
    toggle.innerHTML = iconSvg("link");
    toggle.append(`Mentioned in ${hits.length} ${hits.length === 1 ? "note" : "notes"}`);
    const list = document.createElement("div");
    list.className = "mentions-list";
    for (const hit of hits) {
      const row = document.createElement("div");
      row.className = "mention";
      const title = document.createElement("strong");
      title.textContent = noteName(hit.path);
      row.append(title, ...hitParts(hit));
      row.title = hit.path;
      row.addEventListener("click", () => this.onOpen(hit));
      list.append(row);
    }
    const update = () => {
      list.hidden = !this.isOpen;
      toggle.setAttribute("aria-expanded", String(this.isOpen));
    };
    toggle.addEventListener("click", () => {
      this.isOpen = !this.isOpen;
      update();
    });
    update();
    this.mount.replaceChildren(toggle, list);
  }
}
