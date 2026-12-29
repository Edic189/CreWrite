// The properties at the start of a note that is being written: names in one column,
// values in the other, as they are read.

import type { Drawing } from "./drawing.ts";

/** Draw a line of the properties. `isFirst` and `isLast` are for the lines of `---`. */
export function drawProperty(drawing: Drawing, from: number, isFirst: boolean, isLast: boolean): void {
  const { text, to } = drawing.doc.lineAt(from);
  const isShown = drawing.isShown(from, to);
  if (isFirst || isLast) {
    if (!isShown) drawing.hide(from, to);
    const look = isShown ? "" : " cm-hidden-line";
    drawing.line(from, `cm-properties${look}${isLast ? " cm-properties-end" : ""}`);
    return;
  }

  const [, name, colon = "", item = ""] = /^([^\s:#-][^:#]*?)(:(?:\s+|$))|^(\s*-\s+)/.exec(text) ?? [];
  const start = from + (name ? name.length + colon.length : item.length);
  if (name) {
    drawing.line(from, "cm-properties cm-property");
    drawing.mark(from, start, "cm-property-name");
    if (!isShown) drawing.mark(from + name.length, start, "cm-unseen");
  } else if (item) {
    drawing.line(from, "cm-properties cm-property");
    drawing.mark(from, start, "cm-property-name cm-unseen");
  } else {
    drawing.line(from, "cm-properties cm-property cm-property-other");
    return;
  }

  const value = text.slice(start - from).trimEnd();
  const list = /^\[(.*)\]$/.exec(value);
  if (list) {
    if (!isShown) drawing.hide(start, start + 1);
    // Each with the comma and the space after it, which are between the chips.
    for (const part of list[1].matchAll(/([^,\s][^,]*?)(\s*(?:,\s*|$))/g)) {
      const at = start + 1 + part.index;
      drawValue(drawing, at, at + part[1].length, isShown, "cm-chip");
      if (!isShown) drawing.mark(at + part[1].length, at + part[0].length, "cm-unseen");
    }
    if (!isShown) drawing.hide(start + value.length - 1, start + value.length);
  } else {
    drawValue(drawing, start, start + value.length, isShown, item ? "cm-chip" : "");
  }
}

/** A value without its quotation marks. */
function drawValue(drawing: Drawing, from: number, to: number, isShown: boolean, className: string): void {
  const text = drawing.state.sliceDoc(from, to);
  const isQuoted = /^(["']).*\1$/.test(text) && text.length > 1 && !isShown;
  if (isQuoted) {
    drawing.hide(from, from + 1);
    drawing.hide(to - 1, to);
  }
  if (className) drawing.mark(from + (isQuoted ? 1 : 0), to - (isQuoted ? 1 : 0), className);
}
