// Mermaid diagrams in a note that is being written.

import { type EditorState, Facet, type Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { BlockWidget } from "./blockWidget.ts";
import { diagramError, drawDiagram, knownDiagram } from "./diagram.ts";
import { textStart } from "./noteSyntax.ts";

/** How long to wait for more typing before a diagram is drawn again (ms). */
const PAUSE = 250;

export interface Diagram {
  /** Its lines, from the start of the first to the end of the last. */
  from: number;
  to: number;
  source: string;
}

/** The diagram that a block of code is, if it is one that can be drawn here: not in a list
 * or a quote, whose lines have more than the code in them. */
export function diagramOf(state: EditorState, node: SyntaxNode): Diagram | null {
  if (node.name !== "FencedCode" || node.parent?.name !== "Document" || node.from < textStart(state.doc)) return null;
  const info = node.getChild("CodeInfo");
  if (!info || state.sliceDoc(info.from, info.to).split(/\s/)[0] !== "mermaid") return null;
  if (node.getChildren("CodeMark").length < 2) return null; // still being written
  const text = node.getChildren("CodeText").map(({ from, to }) => state.sliceDoc(from, to)).join("");
  if (!text.trim()) return null;
  return { from: state.doc.lineAt(node.from).from, to: state.doc.lineAt(node.to).to, source: text };
}

/** Open a diagram to be designed. It starts, or if `isEnd` ends, in the line at `at`. */
export const designDiagram = Facet.define<(at: number, isEnd: boolean) => void>();

/** The button on a drawing that opens it. */
export function editButton(run: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "diagram-edit";
  button.textContent = "Edit";
  button.title = "Edit the diagram by its drawing";
  button.addEventListener("click", (e) => {
    e.stopPropagation(); // or it would go into the source
    run();
  });
  return button;
}

export class DiagramWidget extends BlockWidget {
  protected readonly className = "cm-diagram";
  readonly isLight: boolean;

  constructor(source: string, isLight: boolean, isUnder: boolean) {
    super(source, isUnder);
    this.isLight = isLight;
  }

  eq(other: DiagramWidget): boolean {
    return super.eq(other) && other.isLight === this.isLight;
  }

  /** The first line after the one that says what it is. */
  protected inside(doc: Text, from: number): number {
    return doc.line(Math.min(doc.lineAt(from).number + 1, doc.lines)).from;
  }

  protected draw(box: HTMLElement, view: EditorView, isChange: boolean): void {
    const { source, isLight } = this;
    latest.set(box, this);
    const put = (content: string | HTMLElement) => {
      if (latest.get(box) !== this) return; // it was changed meanwhile
      if (typeof content === "string") box.innerHTML = content;
      else box.replaceChildren(content);
      const design = view.state.facet(designDiagram)[0];
      if (design) box.append(editButton(() => design(view.posAtDOM(box), this.isUnder)));
      view.requestMeasure();
    };
    const drawn = knownDiagram(source, isLight);
    if (drawn !== undefined) {
      put(drawn);
      return;
    }
    setTimeout(
      () => {
        if (latest.get(box) === this) drawDiagram(source, isLight).then(put, (error) => put(diagramError(error)));
      },
      isChange ? PAUSE : 0,
    );
  }
}

/** Which diagram each box is to show. */
const latest = new WeakMap<HTMLElement, DiagramWidget>();
