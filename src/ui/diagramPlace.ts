// Where in a note a diagram is that is being designed, and how the note gets its changes.
// Works on anything with a state and dispatch, so it's testable without a DOM.

import { isolateHistory } from "@codemirror/commands";
import { type EditorState, type Text, Transaction } from "@codemirror/state";

import { insertBlock } from "./blocks.ts";
import { difference, type EditorLike } from "./docSwap.ts";

const OPENING = /^( {0,3})(`{3,}|~{3,})[ \t]*mermaid(?!\S)/;
const isClosing = (text: string, fence: string) => /^ {0,3}(`+|~+)[ \t]*$/.test(text) && text.trim().startsWith(fence);

/** The diagram whose block of code starts in this line (from 1), if one does that isn't in
 * a list or a quote. */
export function diagramAt({ doc }: EditorState, line: number): { from: number; to: number } | null {
  if (line < 1 || line > doc.lines) return null;
  const { from, text } = doc.line(line);
  const fence = OPENING.exec(text)?.[2];
  if (!fence) return null;
  for (let number = line + 1; number <= doc.lines; number++) {
    const { text, to } = doc.line(number);
    if (isClosing(text, fence)) return { from, to };
  }
  return null;
}

/** The block of code with `source` in it, and the fences that `block` has. */
function withSource(block: string, source: string): string {
  const lines = block.split("\n");
  const [, , fence] = OPENING.exec(lines[0])!;
  // One in the code itself mustn't end it.
  let length = 0;
  for (const line of source.split("\n")) if (isClosing(line, fence[0].repeat(3))) length = Math.max(length, line.trim().length + 1);
  const longer = (line: string) => line.replace(/[`~]+/, (marks) => marks.padEnd(length, fence[0]));
  return [longer(lines[0]), source, longer(lines[lines.length - 1])].join("\n");
}

export class DiagramPlace {
  private view: EditorLike;
  /** The block of code as the note has it, or null as long as it has none. */
  private block: string | null = null;
  private from = 0;
  /** The note after the last change made here. */
  private doc: Text | null = null;

  /** `place` is where the diagram is. A new one goes where the cursor is. */
  constructor(view: EditorLike, place: { from: number; to: number } | null) {
    this.view = view;
    if (!place) return;
    this.from = place.from;
    this.block = view.state.sliceDoc(place.from, place.to);
  }

  /** The code of the diagram, or null if it isn't in the note yet. */
  get source(): string | null {
    return this.block === null ? null : this.block.split("\n").slice(1, -1).join("\n");
  }

  /** Have the note as the diagram is now. False if it isn't there any more. */
  write(source: string): boolean {
    const { view } = this;
    if (this.block === null) {
      this.insert(withSource("```mermaid\n```", source));
      return true;
    }
    if (!this.find()) return false;
    const after = withSource(this.block, source);
    if (after === this.block) return true;
    const { from, to, insert } = difference(this.block, after);
    // However long it takes, it is one step to undo. This name is what makes the history
    // add a change to the last one, whenever that was.
    const isNext = this.doc === view.state.doc;
    view.dispatch({
      changes: { from: this.from + from, to: this.from + to, insert },
      annotations: isNext ? Transaction.userEvent.of("input.type.compose") : isolateHistory.of("before"),
      filter: false,
    });
    this.block = after;
    this.doc = view.state.doc;
    return true;
  }

  /** What is written in the note now is a step of its own. */
  done(): void {
    this.view.dispatch({ annotations: isolateHistory.of("full") });
  }

  /** The note may have been changed by another program meanwhile. */
  private find(): boolean {
    const { doc } = this.view.state;
    const block = this.block!;
    if (doc === this.doc || doc.sliceString(this.from, this.from + block.length) === block) return true;
    const text = doc.toString();
    const at = text.indexOf(block);
    if (at < 0 || text.indexOf(block, at + 1) >= 0) return false; // or which one it was isn't known
    this.from = at;
    return true;
  }

  private insert(block: string): void {
    const { view } = this;
    const { doc, selection } = view.state;
    const line = doc.lineAt(selection.main.head);
    const annotations = isolateHistory.of("before");
    if (line.text.trim() === "") {
      view.dispatch({ ...insertBlock(view.state, block), annotations, scrollIntoView: true, filter: false });
      this.from = view.state.doc.toString().indexOf(block, line.from);
    } else {
      // There was something else written in its place.
      const text = `\n\n${block}\n`;
      view.dispatch({ changes: { from: doc.length, insert: text }, annotations, filter: false });
      this.from = doc.length + 2;
    }
    this.block = block;
    this.doc = view.state.doc;
  }
}
