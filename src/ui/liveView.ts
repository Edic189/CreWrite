// Writing in a note that looks as it does when it's read: headings are large, links and
// lists are drawn, and the characters that make them so (`**`, `##`, `[[`) are shown only
// where the cursor is. The text itself is never changed by this, only how it is drawn.

import { syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import { type EditorSelection, type EditorState, type Extension, Prec, type Range, StateEffect } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { textStart } from "./noteSyntax.ts";

export interface LiveOptions {
  /** Show the characters of the markup everywhere. */
  showMarkup: boolean;
  /** Whether no note has the name that a `[[link]]` gives. */
  isMissing: (target: string) => boolean;
  /** A link or a tag was clicked. `source` is how it is written. */
  onFollow: (source: string) => void;
}

interface Span {
  from: number;
  to: number;
}

/** Notes were added, renamed or deleted, so other links may be missing now. */
export const notesChanged = StateEffect.define<null>();

const hidden = Decoration.replace({});
const BULLETS = 3;
const isMac = /Mac/.test(navigator.platform);

/** The box of a task in place of `- [ ]`. */
class TaskBox extends WidgetType {
  private isDone: boolean;
  /** Where the character between the brackets is, from the start of what this replaces. */
  private offset: number;

  constructor(isDone: boolean, offset: number) {
    super();
    this.isDone = isDone;
    this.offset = offset;
  }

  eq(other: TaskBox): boolean {
    return this.isDone === other.isDone && this.offset === other.offset;
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "task-check";
    box.checked = this.isDone;
    box.tabIndex = -1;
    box.addEventListener("mousedown", (e) => e.preventDefault()); // the cursor stays
    box.addEventListener("click", (e) => {
      e.preventDefault(); // it is drawn again when the text has changed
      const from = view.posAtDOM(box) + this.offset;
      const insert = this.isDone ? " " : "x";
      view.dispatch({ changes: { from, to: from + 1, insert }, userEvent: "input" });
    });
    return box;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** The width of `lists` levels of a list and `quotes` levels of a quote. */
function width(lists: number, quotes: number): string {
  return `calc(${lists} * var(--indent) + ${quotes} * var(--quote))`;
}

function countParents(node: SyntaxNode | null, name: string): number {
  let count = 0;
  for (; node; node = node.parent) if (node.name === name) count++;
  return count;
}

/** How to draw the parts of a note in `spans`. `places` are where the ends of the
 * selection are: markup that touches one of them is shown. */
export function drawNote(
  state: EditorState,
  spans: readonly Span[],
  places: readonly number[],
  { showMarkup, isMissing }: Pick<LiveOptions, "showMarkup" | "isMissing">,
): DecorationSet {
  const { doc } = state;
  const tree = syntaxTree(state);
  const start = textStart(doc);
  const drawn: Range<Decoration>[] = [];

  const isShown = (from: number, to: number) =>
    showMarkup || places.some((place) => place >= from && place <= to);
  const isLineShown = (at: number) => isShown(doc.lineAt(at).from, doc.lineAt(at).to);
  const hide = (from: number, to: number) => {
    if (from < to) drawn.push(hidden.range(from, to));
  };
  const mark = (from: number, to: number, className: string, style?: string) => {
    if (from >= to) return;
    const attributes = style ? { style } : undefined;
    // Inclusive, or a box that starts at the same place would not be in it.
    drawn.push(Decoration.mark({ class: className, attributes, inclusiveStart: true }).range(from, to));
  };
  const line = (at: number, className: string, style?: string) => {
    const attributes = style ? { style } : undefined;
    drawn.push(Decoration.line({ class: className, attributes }).range(doc.lineAt(at).from));
  };
  const lines = ({ from, to }: Span, within: Span, className: string) => {
    const last = Math.min(to, within.to);
    for (let at = doc.lineAt(Math.max(from, within.from)).from; at <= last; at = doc.lineAt(at).to + 1) {
      line(at, className);
    }
  };
  /** Hide what is in a link before and after its text, and draw the text as a link. */
  const link = (whole: Span, text: Span, className = "cm-link") => {
    if (!isShown(whole.from, whole.to)) {
      hide(whole.from, text.from);
      hide(text.to, whole.to);
    }
    mark(text.from, text.to, className);
  };

  const heading = (node: SyntaxNode, level: string) => {
    line(node.from, `cm-heading cm-h${level}`);
    const isAsWritten = isLineShown(node.from);
    for (const { from, to } of node.getChildren("HeaderMark")) {
      if (isAsWritten) continue;
      const rest = doc.sliceString(from, node.to);
      if (from === node.from) hide(from, to + /^\s*/.exec(rest.slice(to - from))![0].length);
      else hide(from - /\s*$/.exec(doc.sliceString(node.from, from))![0].length, to);
    }
  };

  const wikiLink = (node: SyntaxNode) => {
    const inner = doc.sliceString(node.from + 2, node.to - 2);
    const target = inner.split(/\\?[|#^]/)[0].trim();
    const label = /^(.*?\\?\|\s*)\S/.exec(inner)?.[1].length ?? 0;
    const className = target && isMissing(target) ? "cm-link cm-missing" : "cm-link";
    link(node, { from: node.from + 2 + label, to: node.to - 2 }, className);
  };

  const markdownLink = (node: SyntaxNode) => {
    const [open, close] = node.getChildren("LinkMark");
    if (node.getChild("URL") && close) {
      const text = { from: open.to, to: close.from };
      if (text.from < text.to) link(node, text);
      return;
    }
    // In a definition ("[^1]: …") the label stays as it is written.
    const isNote = doc.sliceString(node.from, node.from + 2) === "[^";
    const isDefinition = doc.sliceString(node.to, node.to + 1) === ":" && doc.lineAt(node.from).from === node.from;
    if (isNote && !isDefinition) link(node, { from: node.from + 2, to: node.to - 1 }, "cm-link cm-footnote");
  };

  const inline = (span: Span) => (ref: { name: string; from: number; to: number; node: SyntaxNode }) => {
    const { name, from, to } = ref;
    // What the parser makes of the properties means nothing.
    if (from < start && name !== "Document") return to > start;
    const { node } = ref;
    const parent = node.parent;
    const [, kind, level] = /^(ATX|Setext)Heading(\d)$/.exec(name) ?? [];
    if (kind && doc.lineAt(from).from === 0) line(0, "cm-first");
    if (kind === "ATX") heading(node, level);
    if (kind === "Setext") {
      const under = node.getChild("HeaderMark");
      const text = { from, to: under ? doc.lineAt(under.from).from - 1 : to };
      lines(text, span, `cm-heading cm-h${level}`);
      if (under && !isShown(from, to)) hide(under.from, under.to);
    }
    switch (name) {
      case "EmphasisMark":
      case "StrikethroughMark":
      case "HighlightMark":
        if (parent && !isShown(parent.from, parent.to)) hide(from, to);
        break;
      case "Highlight":
        mark(from, to, "cm-highlight");
        break;
      case "InlineCode": {
        const [open, close] = node.getChildren("CodeMark");
        if (!open || !close) break;
        if (isShown(from, to)) mark(from, to, "cm-code");
        else {
          hide(open.from, open.to);
          mark(open.to, close.from, "cm-code");
          hide(close.from, close.to);
        }
        break;
      }
      case "Escape":
        if (!isShown(from, to)) hide(from, from + 1);
        break;
      case "Link":
        markdownLink(node);
        break;
      case "Autolink":
        link(node, { from: from + 1, to: to - 1 });
        return false;
      case "URL":
        if (!/^(Link|Image|LinkReference|Autolink)$/.test(parent?.name ?? "")) mark(from, to, "cm-link");
        break;
      case "WikiLink":
        if (parent?.name === "Embed") mark(parent.from, parent.to, "cm-raw");
        else wikiLink(node);
        return false;
      case "Hashtag":
        if (parent?.name !== "Link" || !parent.getChild("URL")) mark(from, to, "cm-tag");
        break;
      case "Image":
      case "LinkReference":
        mark(from, to, "cm-raw");
        break;
      case "HorizontalRule":
        if (isLineShown(from)) break;
        line(from, "cm-rule");
        hide(from, to);
        break;
      case "Table":
        lines(node, span, "cm-table");
        break;
      case "HTMLBlock":
      case "CommentBlock":
        lines(node, span, "cm-html");
        return false;
      case "CodeBlock":
      case "FencedCode": {
        lines(node, span, "cm-code-block");
        const [open, close] = node.getChildren("CodeMark");
        const language = node.getChild("CodeInfo");
        if (language) mark(language.from, language.to, "cm-raw cm-language");
        line(from, "cm-code-start");
        if (!open || close) line(to, "cm-code-end");
        if (open && !isShown(from, to)) {
          hide(open.from, open.to);
          if (close) hide(close.from, close.to);
        }
        return false; // what is in it has a language of its own
      }
    }
    return true;
  };

  /** What a line starts with: the marks of lists and quotes, and the room for them. The
   * text after them starts at the same place in every line of an item. */
  const lineStart = (from: number, to: number) => {
    let at = from;
    // The levels that have a box in this line, and all that the text is in.
    let [lists, quotes] = [0, 0];
    let [boxedLists, boxedQuotes] = [0, 0];
    let listsBeforeQuote = 0;
    const box = (start: number, end: number, className: string, inLists: number, inQuotes: number) => {
      mark(start, end, `cm-box ${className}`, `min-width:${width(inLists, inQuotes)}`);
      boxedLists += inLists;
      boxedQuotes += inQuotes;
    };
    const afterSpace = (end: number) => (doc.sliceString(end, end + 1) === " " ? end + 1 : end);

    for (;;) {
      const before = at;
      at += /^[ \t]*/.exec(doc.sliceString(at, to))![0].length;
      if (at === to) break;
      const node = tree.resolveInner(at, 1);

      if (node.name === "QuoteMark") {
        if (quotes === 0) listsBeforeQuote = countParents(node, "ListItem");
        if (before < at && listsBeforeQuote > lists) box(before, at, "", listsBeforeQuote - lists, 0);
        lists = Math.max(lists, listsBeforeQuote);
        const end = afterSpace(node.to);
        box(at, end, isLineShown(from) ? "" : "cm-unseen", 0, 1);
        quotes++;
        at = end;
        continue;
      }
      if (node.name === "ListMark") {
        const level = countParents(node, "ListItem");
        if (before < at && level - 1 > lists) box(before, at, "", level - 1 - lists, 0);
        lists = level;
        const task = node.parent?.getChild("Task")?.getChild("TaskMarker");
        const end = afterSpace((task ?? node).to);
        box(at, end, task ? "cm-task" : "cm-item", 1, 0);
        if (task && !isShown(at, task.to)) {
          const isDone = doc.sliceString(task.from + 1, task.from + 2) !== " ";
          const widget = new TaskBox(isDone, task.from + 1 - at);
          drawn.push(Decoration.replace({ widget }).range(at, task.to));
        } else if (!task && /[-*+]/.test(doc.sliceString(at, at + 1)) && !isShown(node.from, node.to)) {
          mark(node.from, node.to, `cm-bullet cm-bullet-${(level - 1) % BULLETS}`);
        }
        at = end;
        continue;
      }

      const isCode = countParents(node, "FencedCode") + countParents(node, "CodeBlock") > 0;
      quotes = Math.max(quotes, countParents(node, "Blockquote"));
      if (isCode) break;
      const level = countParents(node, "ListItem");
      if (before < at && level > lists) box(before, at, "", level - lists, 0);
      lists = Math.max(lists, level);
      break;
    }

    if (lists + quotes === 0) return;
    const className = quotes > 0 ? "cm-quote" : "cm-in-list";
    const style = [
      `padding-left:calc(2px + ${width(lists, quotes)})`,
      `text-indent:calc(-1 * ${width(boxedLists, boxedQuotes)})`,
      ...(quotes > 0 ? [`--quotes:${quotes}`, `--quotes-at:${width(listsBeforeQuote, 0)}`] : []),
    ];
    line(from, className, style.join(";"));
  };

  for (const span of spans) {
    for (let at = doc.lineAt(span.from).from; at <= span.to; ) {
      const { from, to } = doc.lineAt(at);
      if (from < start) line(from, to + 1 < start ? "cm-properties" : "cm-properties cm-properties-end");
      else lineStart(from, to);
      at = to + 1;
    }
    tree.iterate({ ...span, enter: inline(span) });
  }
  return Decoration.set(drawn, true);
}

/** The link or tag at a place, as it is written. */
function linkAt(state: EditorState, at: number): Span | null {
  const isLink = /^(Link|WikiLink|Autolink|URL|Hashtag)$/;
  let found: SyntaxNode | null = null;
  // The outermost one: the address in "<https://…>" is a link too.
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
    if (isLink.test(node.name)) found = node;
  }
  return found;
}

export function liveView(options: LiveOptions): Extension {
  const { onFollow } = options;

  class Live {
    decorations: DecorationSet;
    /** See `drawNote`. */
    places: number[];
    /** The mouse button is down. Until it's let go nothing is shown or hidden, or the
     * text would move away from under the pointer. */
    isHeld = false;
    /** The link that was pressed, and the selection before that. */
    pressed: { source: string; x: number; y: number; selection: EditorSelection } | null = null;

    constructor(view: EditorView) {
      this.places = this.placesIn(view);
      this.decorations = drawNote(view.state, view.visibleRanges, this.places, options);
    }

    placesIn(view: EditorView): number[] {
      const isWriting = view.root.activeElement === view.contentDOM || searchPanelOpen(view.state);
      return isWriting ? view.state.selection.ranges.flatMap(({ anchor, head }) => [anchor, head]) : [];
    }

    update({ view, state, startState, docChanged, viewportChanged, changes, transactions }: ViewUpdate): void {
      const before = this.places;
      if (!this.isHeld) this.places = this.placesIn(view);
      else if (docChanged) this.places = before.map((place) => changes.mapPos(place));

      const isSame = before.length === this.places.length && before.every((place, i) => place === this.places[i]);
      const isParsed = syntaxTree(state) !== syntaxTree(startState);
      const hasOtherNotes = transactions.some((tr) => tr.effects.some((effect) => effect.is(notesChanged)));
      if (docChanged || viewportChanged || !isSame || isParsed || hasOtherNotes) {
        this.decorations = drawNote(state, view.visibleRanges, this.places, options);
      }
    }

    press(event: MouseEvent, view: EditorView): void {
      this.pressed = null;
      if (event.button !== 0 || (isMac && event.ctrlKey)) return; // it's for a menu
      this.hold(view);
      const target = event.target instanceof Element ? event.target.closest(".cm-link, .cm-tag") : null;
      const link = target && linkAt(view.state, view.posAtDOM(target));
      if (!link || event.shiftKey) return;
      // Where the link is shown as it's written, a click is for changing it.
      const isWritten = options.showMarkup || this.places.some((place) => place >= link.from && place <= link.to);
      if (isWritten && !(isMac ? event.metaKey : event.ctrlKey)) return;
      const { selection } = view.state;
      const source = view.state.sliceDoc(link.from, link.to);
      this.pressed = { source, x: event.clientX, y: event.clientY, selection };
    }

    hold(view: EditorView): void {
      if (this.isHeld) return;
      this.isHeld = true;
      const release = (event: Event) => {
        if (event instanceof MouseEvent && event.type === "mousemove" && event.buttons !== 0) return;
        for (const type of ["mouseup", "dragend", "mousemove"]) window.removeEventListener(type, release);
        this.isHeld = false;
        view.dispatch(this.besideMark(view.state));
      };
      for (const type of ["mouseup", "dragend", "mousemove"]) window.addEventListener(type, release);
    }

    /** A click at the start of a heading is for its text, not for before the `##` that
     * wasn't shown. */
    besideMark(state: EditorState): { selection?: { anchor: number } } {
      const { main } = state.selection;
      const line = state.doc.lineAt(main.head);
      const wasShown = options.showMarkup || this.places.some((place) => place >= line.from && place <= line.to);
      const mark = /^#{1,6}\s+/.exec(line.text)?.[0].length ?? 0;
      const isBefore = main.empty && main.head < line.from + mark;
      const isHeading = syntaxTree(state).resolveInner(line.from, 1).name === "HeaderMark";
      return isBefore && isHeading && !wasShown ? { selection: { anchor: line.from + mark } } : {};
    }

    click(event: MouseEvent, view: EditorView): boolean {
      const { pressed } = this;
      this.pressed = null;
      if (!pressed || !view.state.selection.main.empty) return false;
      if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 4) return false;
      event.preventDefault();
      // The cursor stays where it was, and the link as it was.
      view.dispatch({ selection: pressed.selection });
      if (!toFootnote(view, pressed.source)) onFollow(pressed.source);
      return true;
    }
  }

  const plugin = ViewPlugin.fromClass(Live, {
    decorations: (live) => live.decorations,
    eventHandlers: {
      mousedown(event, view) {
        this.press(event, view);
      },
      click(event, view) {
        return this.click(event, view);
      },
    },
  });
  // Below the colours of the syntax, or those would cut the boxes at the start of a line.
  return Prec.low(plugin);
}

/** Go to the text of a footnote, if `source` is a link to one. */
function toFootnote(view: EditorView, source: string): boolean {
  if (!source.startsWith("[^")) return false;
  const { doc } = view.state;
  for (let number = 1; number <= doc.lines; number++) {
    const { from, text } = doc.line(number);
    if (!text.startsWith(`${source}:`)) continue;
    const anchor = Math.min(from + source.length + 2, from + text.length);
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    break;
  }
  return true;
}
