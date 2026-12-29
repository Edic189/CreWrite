// What is drawn in place of a part of a note that is being written, or, while the cursor
// is in that, under it: diagrams and formulas.

import type { Text } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";

export abstract class BlockWidget extends WidgetType {
  readonly source: string;
  /** It is shown under its source, not in place of that. */
  readonly isUnder: boolean;
  /** The class of its box. The one under the source also has it with "-under". */
  protected abstract readonly className: string;

  constructor(source: string, isUnder: boolean) {
    super();
    this.source = source;
    this.isUnder = isUnder;
  }

  eq(other: BlockWidget): boolean {
    return other.className === this.className && other.source === this.source && other.isUnder === this.isUnder;
  }

  /** Draw it in `box`. `isChange` if that has a drawing, which stays until the new one is
   * ready. */
  protected abstract draw(box: HTMLElement, view: EditorView, isChange: boolean): void;

  /** Where the cursor goes with a click on what is drawn in place of the text at `from`. */
  protected abstract inside(doc: Text, from: number): number;

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("div");
    box.className = this.isUnder ? `${this.className} ${this.className}-under` : this.className;
    box.addEventListener("mousedown", (e) => e.preventDefault());
    if (!this.isUnder) {
      box.addEventListener("click", () => {
        // Into the source, which shows it.
        const anchor = this.inside(view.state.doc, view.posAtDOM(box));
        view.dispatch({ selection: { anchor }, userEvent: "select" });
        view.focus();
      });
    }
    this.draw(box, view, false);
    return box;
  }

  updateDOM(box: HTMLElement, view: EditorView): boolean {
    const isSame = box.classList.contains(this.className);
    if (!isSame || !this.isUnder || !box.classList.contains(`${this.className}-under`)) return false;
    this.draw(box, view, true);
    return true;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
