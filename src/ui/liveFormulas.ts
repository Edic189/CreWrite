// Formulas in a note that is being written.

import type { EditorState, Text } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { BlockWidget } from "./blockWidget.ts";
import { showFormula } from "./formula.ts";
import { formulaOf } from "./formulaSyntax.ts";
import { textStart } from "./noteSyntax.ts";

/** One within text. */
export class FormulaWidget extends WidgetType {
  readonly source: string;

  constructor(source: string) {
    super();
    this.source = source;
  }

  eq(other: FormulaWidget): boolean {
    return other.source === this.source;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("span");
    box.className = "cm-formula";
    void showFormula(box, this.source, false, { onSize: () => view.requestMeasure() });
    return box;
  }

  ignoreEvent(): boolean {
    return false; // a click puts the cursor there, which shows how it's written
  }
}

/** One on its own. */
export class DisplayFormulaWidget extends BlockWidget {
  protected readonly className = "cm-display-formula";

  protected inside(doc: Text, from: number): number {
    // After the `$$`, and a line that has only that.
    const { text, from: start } = doc.lineAt(from);
    const at = text.indexOf("$$", from - start) + 2;
    return start + (text.slice(at).trim() ? at : text.length + 1);
  }

  protected draw(box: HTMLElement, view: EditorView): void {
    void showFormula(box, this.source, true, { explains: this.isUnder, onSize: () => view.requestMeasure() });
  }
}

export interface DisplayFormula {
  source: string;
  /** What the drawing takes the place of, and where the cursor shows the source. */
  from: number;
  to: number;
  /** That is whole lines, with nothing else in them. */
  isBlock: boolean;
}

/** The formula on its own that a part of a note is, if there is something to draw. */
export function displayFormulaOf({ doc }: EditorState, node: SyntaxNode): DisplayFormula | null {
  const formula = node.from < textStart(doc) ? null : formulaOf(doc, node);
  if (!formula?.isDisplay || !formula.source) return null;
  const { source, from, to } = formula;
  const [first, last] = [doc.lineAt(from), doc.lineAt(to)];
  const block = node.name === "FormulaBlock" ? node : node.parent;
  // In a list or a quote, its lines also have the marks of that.
  const isAlone = !doc.sliceString(first.from, from).trim() && !doc.sliceString(to, last.to).trim();
  const isBlock = isAlone && block?.parent?.name === "Document";
  return isBlock ? { source, from: first.from, to: last.to, isBlock } : { source, from, to, isBlock };
}
