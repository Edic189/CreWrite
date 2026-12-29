// The code of a diagram, in an editor of its own beside the drawing.

import { defaultKeymap, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { type Extension, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap } from "@codemirror/view";
import { tags } from "@lezer/highlight";

import { resettableHistory } from "./docSwap.ts";

/** Only what is the same in all kinds of diagrams: comments, texts, arrows and the word
 * that a line starts with. */
const language = StreamLanguage.define<{ isStart: boolean }>({
  startState: () => ({ isStart: true }),
  token(stream, state) {
    if (stream.sol()) state.isStart = true;
    if (stream.eatSpace()) return null;
    const { isStart } = state;
    state.isStart = false;
    if (stream.match(/^%%.*/)) return "comment";
    if (stream.match(/^"[^"]*"?/)) return "string";
    if (stream.match(/^[<ox]?[-=~.]{2,}[->)ox]*/)) return "operator";
    if (isStart && stream.match(/^[a-zA-Z][\w-]*(?=\s+[\w"'[(]|\s*$)/)) {
      const isKnown = /^(flowchart|graph|subgraph|end|direction|style|class|classDef|linkStyle|click|sequenceDiagram|participant|actor|loop|alt|else|opt|par|and|note|mindmap|gantt|section|title|dateFormat|axisFormat|pie|timeline|stateDiagram(-v2)?|state|classDiagram|erDiagram|gitGraph|commit|branch|checkout|merge)$/i;
      return isKnown.test(stream.current()) ? "keyword" : null;
    }
    stream.next();
    return null;
  },
});

const colors = HighlightStyle.define([
  { tag: tags.comment, color: "var(--text-dim)", fontStyle: "italic" },
  { tag: tags.keyword, color: "var(--accent-text)" },
  { tag: tags.operator, color: "var(--text-dim)" },
]);

const theme = EditorView.theme(
  {
    "&": { height: "100%", color: "var(--text)", fontSize: "12.5px" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.7" },
    ".cm-content": { padding: "2px 0 16px", caretColor: "var(--accent)" },
    ".cm-line": { padding: "0 16px" },
    ".cm-cursor": { borderLeftColor: "var(--accent)" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      { backgroundColor: "color-mix(in srgb, var(--accent) 25%, transparent)" },
  },
  { dark: true },
);

/** Mark the parts of the code that are chosen in the drawing. */
export const markCode = StateEffect.define<{ start: number; end: number }[]>();

const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, { changes, effects, state }) {
    let now = marks.map(changes);
    for (const effect of effects) {
      if (!effect.is(markCode)) continue;
      const mark = Decoration.mark({ class: "designer-code-mark" });
      const ranges: Range<Decoration>[] = [];
      for (const { start, end } of effect.value) if (start < end && end <= state.doc.length) ranges.push(mark.range(start, end));
      now = Decoration.set(ranges, true);
    }
    return now;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const mermaidCode: Extension = [
  resettableHistory(),
  drawSelection(),
  EditorView.lineWrapping,
  language,
  syntaxHighlighting(colors),
  marks,
  theme,
  EditorView.contentAttributes.of({ spellcheck: "false", "aria-label": "Mermaid code" }),
  keymap.of([...historyKeymap, ...defaultKeymap, indentWithTab]),
];
