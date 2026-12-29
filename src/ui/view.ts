// A page that takes the place of the three areas until it is closed: a column on the
// left, and what is chosen there beside it. The settings, the history and the graph are
// such pages. On a phone, where only one column fits, a choice in the first one leads to
// the other.

import { make } from "./controls.ts";
import { iconSvg } from "./icons.ts";
import { isPhone } from "./phone.ts";

type Part = "side" | "main";

export class View {
  /** The one that is open, if any. */
  static shown: View | null = null;

  /** The first column, below the button that goes back. */
  readonly side = make("nav", "view-side");
  readonly main = make("main", "view-main");
  /** Above the second column of a phone. */
  private head = make("header", "view-head");
  private el = make("div", "view", this.side, this.head, this.main);
  private before: HTMLElement | null = null;

  /** `first` is what a phone starts with. */
  constructor(name: string, className = "", private onClose: () => void = () => {}, private first: Part = "side") {
    this.el.className = `view ${className}`;
    this.el.hidden = true;
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", name);
    const back = make("button", "view-back");
    back.innerHTML = `${iconSvg("back")}${name}`;
    back.title = "Back to the notes (Esc)";
    back.addEventListener("click", () => (isPhone() ? this.back() : this.close()));
    this.side.append(back);
    // On the way down: what is clicked may be drawn anew by its own listener.
    const choose = (e: Event) => {
      if ((e.target as Element).closest(".view-list :is(.side-row, .note-row)")) this.show("main");
    };
    this.side.addEventListener("click", choose, { capture: true });
    const backOnPhone = make("button", "view-back");
    backOnPhone.innerHTML = back.innerHTML;
    backOnPhone.addEventListener("click", () => this.back());
    this.head.append(backOnPhone);
    if (first === "main") {
      const more = make("button", "icon-btn");
      more.innerHTML = iconSvg("settings");
      more.title = "Options";
      more.addEventListener("click", () => this.show("side"));
      this.head.append(more);
    }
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
    View.shown = this;
    this.show(this.first);
    setInert(true);
  }

  /** Which of the two columns a phone shows. */
  show(part: Part): void {
    this.el.classList.toggle("in-main", part === "main");
  }

  /** On a phone, go to the column before this one, or out of the page. */
  back(): void {
    const isFirst = this.el.classList.contains("in-main") === (this.first === "main");
    if (isFirst) this.close();
    else this.show(this.first);
  }

  close(): void {
    if (!this.isOpen) return;
    this.el.hidden = true;
    View.shown = null;
    setInert(false);
    if (!isPhone()) this.before?.focus(); // there it would bring up the keyboard
    this.onClose();
  }
}

/** What is behind a page can't be reached with the Tab key either. */
function setInert(inert: boolean): void {
  document.querySelector<HTMLElement>(".layout")!.inert = inert;
}
