// Line numbers, in the margin beside the text. CodeMirror's own stand at the
// top of their line, too high beside a heading; these stand on the line of its
// text, as what is around them has the size of that text.

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Line, Text } from "@codemirror/state";
import { gutter, GutterMarker } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { textStart } from "./noteSyntax.ts";

class LineNumber extends GutterMarker {
  readonly elementClass: string;
  private readonly text: string;

  constructor(text: string, elementClass: string) {
    super();
    this.text = text;
    this.elementClass = elementClass;
  }

  eq(other: GutterMarker): boolean {
    return other instanceof LineNumber && other.text === this.text && other.elementClass === this.elementClass;
  }

  toDOM(): Node {
    const number = document.createElement("span");
    number.textContent = this.text;
    return number;
  }
}

/** The classes of `line` (see liveView.ts) that set how large its text is. */
export function sizeClass(state: EditorState, line: Line, textFrom: number): string {
  if (line.from < textFrom) return "cm-properties";
  const start = line.from + /^[\s>]*/.exec(line.text)![0].length;
  const inner = syntaxTree(state).resolveInner(start, 1);
  if (inner.name === "HeaderMark" && inner.parent?.name.startsWith("Setext")) return ""; // the line under it
  for (let node: SyntaxNode | null = inner; node; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") return "cm-code-block";
    if (node.name === "Table") return "cm-table";
    const level = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name)?.[1];
    if (level) return `cm-heading cm-h${level}${line.from === 0 ? " cm-first" : ""}`;
  }
  return "";
}

/** Where the text starts, looked up once for each state of the note. */
const textStarts = new WeakMap<Text, number>();
function textFrom(doc: Text): number {
  const known = textStarts.get(doc) ?? textStart(doc);
  textStarts.set(doc, known);
  return known;
}

export const lineNumbers = gutter({
  class: "cm-numbers",
  lineMarker: ({ state }, { from }) => {
    const line = state.doc.lineAt(from);
    return new LineNumber(String(line.number), sizeClass(state, line, textFrom(state.doc)));
  },
  lineMarkerChange: (update) => syntaxTree(update.startState) !== syntaxTree(update.state),
});
