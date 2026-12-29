// A page that takes the place of the three areas until it is closed: a column on the
// left, and what is chosen there beside it. The settings, the history and the graph are
// such pages.

import { make } from "./controls.ts";
import { iconSvg } from "./icons.ts";

export class View {
  /** The first column, below the button that goes back. */
  readonly side = make("nav", "view-side");
  readonly main = make("main", "view-main");
  private el = make("div", "view", this.side, this.main);
  private before: HTMLElement | null = null;

  constructor(name: string, className = "", private onClose: () => void = () => {}) {
    this.el.className = `view ${className}`;
    this.el.hidden = true;
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", name);
    const back = make("button", "view-back");
    back.innerHTML = `${iconSvg("back")}${name}`;
    back.title = "Back to the notes (Esc)";
    back.addEventListener("click", () => this.close());
    this.side.append(back);
    document.body.append(this.el);
    document.addEventListener("keydown", (e) => {
      // A dialog over the page takes the key for itself.
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".modal-overlay")) return;
      this.close();
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  open(): void {
    if (this.isOpen) return;
    this.before = document.activeElement as HTMLElement | null;
    this.el.hidden = false;
    setInert(true);
  }

  close(): void {
    if (!this.isOpen) return;
    this.el.hidden = true;
    setInert(false);
    this.before?.focus();
    this.onClose();
  }
}

/** What is behind a page can't be reached with the Tab key either. */
function setInert(inert: boolean): void {
  document.querySelector<HTMLElement>(".layout")!.inert = inert;
}
