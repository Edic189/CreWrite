// Put Markdown markers (`**`, `*`, `~~`, `==`, `` ` ``) around each selection, or take
// them away.

import { EditorSelection, type SelectionRange, type Text, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** Length of the run of `char` that ends at `pos` (dir -1) or starts there (1). */
function runLength(doc: Text, pos: number, char: string, dir: 1 | -1): number {
  // `***` is the longest that means anything.
  const text = dir > 0 ? doc.sliceString(pos, pos + 4) : doc.sliceString(Math.max(0, pos - 4), pos);
  const chars = dir > 0 ? [...text] : [...text].reverse();
  const end = chars.findIndex((c) => c !== char);
  return end < 0 ? chars.length : end;
}

/** Does a run of `length` characters include this marker? `**` is bold only, and `***`
 * is bold and italic. */
function includes(length: number, marker: string): boolean {
  return marker.length === 2 ? length >= 2 : length % 2 === 1;
}

function toggleRange(doc: Text, range: SelectionRange, marker: string) {
  // Markers don't work next to a space ("**word **"), so leave those outside.
  const text = doc.sliceString(range.from, range.to);
  const blank = !text.trim();
  const from = blank ? range.from : range.from + (text.length - text.trimStart().length);
  const to = blank ? range.to : range.to - (text.length - text.trimEnd().length);
  const len = marker.length;
  const char = marker[0];

  // Markers just outside the selection…
  const around = Math.min(runLength(doc, from, char, -1), runLength(doc, to, char, 1));
  if (includes(around, marker)) {
    return {
      changes: [
        { from: from - len, to: from },
        { from: to, to: to + len },
      ],
      range: EditorSelection.range(from - len, to - len),
    };
  }
  // …or selected along with the text.
  const within = Math.min(runLength(doc, from, char, 1), runLength(doc, to, char, -1));
  if (to - from > 2 * within && includes(within, marker)) {
    return {
      changes: [
        { from, to: from + len },
        { from: to - len, to },
      ],
      range: EditorSelection.range(from, to - 2 * len),
    };
  }
  return {
    changes: [
      { from, insert: marker },
      { from: to, insert: marker },
    ],
    range: EditorSelection.range(from + len, to + len),
  };
}

/** A command that toggles `marker` on each selection. */
export function toggleWrap(marker: string) {
  return (view: Pick<EditorView, "state" | "dispatch">): boolean => {
    const { state } = view;
    const spec: TransactionSpec = state.changeByRange((range) => toggleRange(state.doc, range, marker));
    view.dispatch(state.update(spec, { userEvent: "input", scrollIntoView: true }));
    return true;
  };
}
