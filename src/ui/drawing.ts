// What the parts of a note are drawn with while it is written (see liveView.ts).

import type { EditorState, Range, Text } from "@codemirror/state";
import { Decoration, type DecorationSet, type WidgetType } from "@codemirror/view";

export interface Span {
  from: number;
  to: number;
}

const hidden = Decoration.replace({});

/** Collects how to draw a note. `places` are where the ends of the selection are:
 * markup that touches one of them is shown. */
export class Drawing {
  readonly state: EditorState;
  readonly doc: Text;
  readonly showMarkup: boolean;
  private readonly places: readonly number[];
  private readonly drawn: Range<Decoration>[] = [];

  constructor(state: EditorState, places: readonly number[], showMarkup: boolean) {
    this.state = state;
    this.doc = state.doc;
    this.places = places;
    this.showMarkup = showMarkup;
  }

  /** Whether an end of the selection is in this part, or next to it. */
  isTouched(from: number, to: number): boolean {
    return this.places.some((place) => place >= from && place <= to);
  }

  /** The last end of the selection in this part. */
  lastPlace(from: number, to: number): number | undefined {
    const places = this.places.filter((place) => place >= from && place <= to);
    return places.length > 0 ? Math.max(...places) : undefined;
  }

  /** Whether the markup of this part is shown. */
  isShown(from: number, to: number): boolean {
    return this.showMarkup || this.isTouched(from, to);
  }

  isLineShown(at: number): boolean {
    const { from, to } = this.doc.lineAt(at);
    return this.isShown(from, to);
  }

  hide(from: number, to: number): void {
    if (from < to) this.drawn.push(hidden.range(from, to));
  }

  /** Put `widget` in place of this part. */
  replace(from: number, to: number, widget: WidgetType): void {
    this.drawn.push(Decoration.replace({ widget }).range(from, to));
  }

  /** Put `widget` after the character before `at`. */
  add(at: number, widget: WidgetType): void {
    this.drawn.push(Decoration.widget({ widget, side: 1 }).range(at));
  }

  mark(from: number, to: number, className: string, style?: string): void {
    if (from >= to) return;
    const attributes = style ? { style } : undefined;
    // Inclusive, or what is drawn in place of its start would not be in it.
    this.drawn.push(Decoration.mark({ class: className, attributes, inclusive: true }).range(from, to));
  }

  line(at: number, className: string, style?: string): void {
    const attributes = style ? { style } : undefined;
    this.drawn.push(Decoration.line({ class: className, attributes }).range(this.doc.lineAt(at).from));
  }

  /** `line` for each line of a part, as far as it is `within`. */
  lines({ from, to }: Span, within: Span, className: string): void {
    const last = Math.min(to, within.to);
    for (let at = this.doc.lineAt(Math.max(from, within.from)).from; at <= last; at = this.doc.lineAt(at).to + 1) {
      this.line(at, className);
    }
  }

  finish(): DecorationSet {
    return Decoration.set(this.drawn, true);
  }
}
