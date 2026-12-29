// Mermaid diagrams in a note that is being written: drawn in place of their source, or,
// while the cursor is in that, under it.

import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension, Prec, type Range, StateField } from "@codemirror/state";
import { type Command, Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { cursor, cursorPlaces } from "./cursorPlaces.ts";
import { diagramError, drawDiagram, isLightTheme, knownDiagram } from "./diagram.ts";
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

export class DiagramWidget extends WidgetType {
  readonly source: string;
  readonly isLight: boolean;
  /** It is shown under its source, not in place of that. */
  readonly isUnder: boolean;

  constructor(source: string, isLight: boolean, isUnder: boolean) {
    super();
    this.source = source;
    this.isLight = isLight;
    this.isUnder = isUnder;
  }

  eq(other: DiagramWidget): boolean {
    return other.source === this.source && other.isLight === this.isLight && other.isUnder === this.isUnder;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("div");
    box.className = this.isUnder ? "cm-diagram cm-diagram-under" : "cm-diagram";
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", () => {
      if (box.classList.contains("cm-diagram-under")) return;
      // Into the source, which shows it.
      const { doc } = view.state;
      const first = doc.lineAt(view.posAtDOM(box)).number;
      view.dispatch({ selection: { anchor: doc.line(Math.min(first + 1, doc.lines)).from }, userEvent: "select" });
      view.focus();
    });
    this.show(box, view, 0);
    return box;
  }

  /** While it is written, the last drawing stays until the next one is ready. */
  updateDOM(box: HTMLElement, view: EditorView): boolean {
    if (box.classList.contains("cm-diagram-under") !== this.isUnder) return false;
    this.show(box, view, PAUSE);
    return true;
  }

  ignoreEvent(): boolean {
    return true;
  }

  private show(box: HTMLElement, view: EditorView, pause: number): void {
    const { source, isLight } = this;
    latest.set(box, this);
    const put = (content: string | HTMLElement) => {
      if (latest.get(box) !== this) return; // it was changed meanwhile
      if (typeof content === "string") box.innerHTML = content;
      else box.replaceChildren(content);
      view.requestMeasure();
    };
    const drawn = knownDiagram(source, isLight);
    if (drawn !== undefined) {
      put(drawn);
      return;
    }
    setTimeout(() => {
      if (latest.get(box) === this) drawDiagram(source, isLight).then(put, (error) => put(diagramError(error)));
    }, pause);
  }
}

/** Which diagram each box is to show. */
const latest = new WeakMap<HTMLElement, DiagramWidget>();

/** How to draw the diagrams of a note, with the ends of the selection at `places`. */
export function drawDiagrams(state: EditorState, places: readonly number[], isLight: boolean): DecorationSet {
  const drawn: Range<Decoration>[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === "Document") return true;
      const diagram = node.name === "FencedCode" ? diagramOf(state, node.node) : null;
      if (diagram) {
        const { from, to, source } = diagram;
        const isUnder = places.some((place) => place >= from && place <= to);
        const widget = new DiagramWidget(source, isLight, isUnder);
        drawn.push(
          isUnder
            ? Decoration.widget({ widget, side: 1, block: true }).range(to)
            : Decoration.replace({ widget, block: true }).range(from, to),
        );
      }
      return false;
    },
  });
  return Decoration.set(drawn);
}

/** What takes the place of whole lines can't come from a plugin of the view, as the rest
 * of the drawing does: it has to be known before the lines are laid out. */
const diagrams = StateField.define<DecorationSet>({
  create: (state) => drawDiagrams(state, state.field(cursor).places, isLightTheme()),
  update(drawn, { state, startState, docChanged, reconfigured }) {
    const { places } = state.field(cursor);
    const isSame = places === startState.field(cursor, false)?.places && syntaxTree(state) === syntaxTree(startState);
    // The theme is set together with other settings, which are configured anew.
    if (isSame && !docChanged && !reconfigured) return drawn;
    return drawDiagrams(state, places, isLightTheme());
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Where the cursor goes from the line at `at` when a drawn diagram is next to it: to the
 * first line of its source or, going up, the last. */
export function intoDiagram(state: EditorState, drawn: DecorationSet, at: number, isDown: boolean): number | null {
  const line = state.doc.lineAt(at);
  const next = isDown ? line.to + 1 : line.from - 1;
  if (next < 0 || next > state.doc.length) return null;
  let place: number | null = null;
  drawn.between(next, next, (from, to) => {
    if (from < to && next === (isDown ? from : to)) place = isDown ? from : state.doc.lineAt(to).from;
  });
  return place;
}

/** The arrow keys would take the cursor past a drawing, and there would be no way into its
 * source without the mouse. */
function goInto(isDown: boolean, isSelecting: boolean): Command {
  return (view) => {
    const { state } = view;
    const { main, ranges } = state.selection;
    if (ranges.length > 1 || (!main.empty && !isSelecting)) return false;
    const place = intoDiagram(state, state.field(diagrams), main.head, isDown);
    if (place === null) return false;
    // A long line has more rows, which come first.
    const line = state.doc.lineAt(main.head);
    if (view.moveToLineBoundary(main, isDown).head !== (isDown ? line.to : line.from)) return false;
    const selection = isSelecting ? EditorSelection.range(main.anchor, place) : EditorSelection.cursor(place);
    view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

const keys = keymap.of([
  { key: "ArrowDown", run: goInto(true, false), shift: goInto(true, true) },
  { key: "ArrowUp", run: goInto(false, false), shift: goInto(false, true) },
]);

export const liveDiagrams: Extension = [cursorPlaces, diagrams, Prec.high(keys)];
