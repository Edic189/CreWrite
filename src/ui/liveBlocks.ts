// The diagrams and formulas in a note that is being written: drawn in place of their
// source, or, while the cursor is in that, under it.

import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension, Prec, type Range, StateField, type Text } from "@codemirror/state";
import { type Command, Decoration, type DecorationSet, EditorView, keymap } from "@codemirror/view";

import type { BlockWidget } from "./blockWidget.ts";
import { cursor, cursorPlaces } from "./cursorPlaces.ts";
import { isLightTheme } from "./diagram.ts";
import { diagramOf, DiagramWidget } from "./liveDiagrams.ts";
import { displayFormulaOf, DisplayFormulaWidget } from "./liveFormulas.ts";

/** Where each `$$` of the last note is: most changes are only of where the cursor is. */
let lastSigns: { doc: Text; places: number[] } | undefined;

function formulaSigns(doc: Text): number[] {
  if (lastSigns?.doc === doc) return lastSigns.places;
  const places: number[] = [];
  let start = 0;
  for (const text of doc.iter()) {
    for (let at = text.indexOf("$$"); at >= 0; at = text.indexOf("$$", at + 2)) places.push(start + at);
    start += text.length;
  }
  lastSigns = { doc, places };
  return places;
}

/** How to draw them, with the ends of the selection at `places`. */
export function drawBlocks(state: EditorState, places: readonly number[], isLight: boolean): DecorationSet {
  const { doc } = state;
  const tree = syntaxTree(state);
  const drawn: Range<Decoration>[] = [];
  const isTouched = (from: number, to: number) => places.some((place) => place >= from && place <= to);
  const under = (at: number, widget: BlockWidget) =>
    drawn.push(Decoration.widget({ widget, side: 1, block: true }).range(doc.lineAt(at).to));

  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    const diagram = node.name === "FencedCode" ? diagramOf(state, node) : null;
    if (!diagram) continue;
    const { from, to, source } = diagram;
    const isUnder = isTouched(from, to);
    const widget = new DiagramWidget(source, isLight, isUnder);
    if (isUnder) under(to, widget);
    else drawn.push(Decoration.replace({ widget, block: true }).range(from, to));
  }

  let end = 0;
  for (const sign of formulaSigns(doc)) {
    if (sign < end) continue;
    const node = tree.resolveInner(sign, 1).parent;
    if (node?.from !== sign) continue;
    const formula = displayFormulaOf(state, node);
    if (!formula) continue;
    end = node.to;
    const { from, to, source, isBlock } = formula;
    const isUnder = isTouched(from, to);
    const widget = new DisplayFormulaWidget(source, isUnder);
    if (!isUnder) drawn.push(Decoration.replace({ widget, block: isBlock }).range(from, to));
    // There is no room under a cell of a table.
    else if (!/^Table/.test(node.parent?.name ?? "")) under(to, widget);
  }
  return Decoration.set(drawn, true);
}

/** What takes the place of whole lines can't come from a plugin of the view, as the rest
 * of the drawing does: it has to be known before the lines are laid out. */
const blocks = StateField.define<DecorationSet>({
  create: (state) => drawBlocks(state, state.field(cursor).places, isLightTheme()),
  update(drawn, { state, startState, docChanged, reconfigured }) {
    const { places } = state.field(cursor);
    const isSame = places === startState.field(cursor, false)?.places && syntaxTree(state) === syntaxTree(startState);
    // The theme is set together with other settings, which are configured anew.
    if (isSame && !docChanged && !reconfigured) return drawn;
    return drawBlocks(state, places, isLightTheme());
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Where the cursor goes from the line at `at` when something drawn is next to it: to the
 * first line of its source or, going up, the last. */
export function intoBlock(state: EditorState, drawn: DecorationSet, at: number, isDown: boolean): number | null {
  const line = state.doc.lineAt(at);
  const next = isDown ? line.to + 1 : line.from - 1;
  if (next < 0 || next > state.doc.length) return null;
  let place: number | null = null;
  drawn.between(next, next, (from, to, { spec }) => {
    if (!spec.block || from === to) return;
    if (next === (isDown ? from : to)) place = isDown ? from : state.doc.lineAt(to).from;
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
    const place = intoBlock(state, state.field(blocks), main.head, isDown);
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

export const liveBlocks: Extension = [cursorPlaces, blocks, Prec.high(keys)];
