// Writing in a note that looks as it does when it's read: headings are large, links and
// lists are drawn, and the characters that make them so (`**`, `##`, `[[`) are shown only
// where the cursor is. The text itself is never changed by this, only how it is drawn.

import { syntaxTree } from "@codemirror/language";
import { type EditorSelection, type EditorState, type Extension, Prec, StateEffect } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { calloutAt } from "./callouts.ts";
import { cursor, cursorPlaces, setHeld } from "./cursorPlaces.ts";
import { Drawing, type Span } from "./drawing.ts";
import { formulaOf } from "./formulaSyntax.ts";
import { liveBlocks } from "./liveBlocks.ts";
import { diagramOf } from "./liveDiagrams.ts";
import { displayFormulaOf, FormulaWidget } from "./liveFormulas.ts";
import { imageOf, ImageWidget } from "./liveImages.ts";
import { textStart } from "./noteSyntax.ts";
import { drawProperty } from "./properties.ts";
import { isMac, isMenuClick } from "./platform.ts";
import { drawTable, type OpenTableMenu, tableCells } from "./tables.ts";

export interface LiveOptions {
  /** Show the characters of the markup everywhere. */
  showMarkup: boolean;
  /** Whether no note has the name that a `[[link]]` gives. */
  isMissing: (target: string) => boolean;
  /** A link or a tag was clicked. `source` is how it is written. */
  onFollow: (source: string) => void;
  /** The path of the note, which the addresses of its images start from. */
  notePath: () => string;
  onTableMenu: OpenTableMenu;
}

/** Notes were added, renamed or deleted, so other links may be missing now. */
export const notesChanged = StateEffect.define<null>();

const BULLETS = 3;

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

/** A line break written as `<br>`. For the cursor it's one character. */
class LineBreak extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    return document.createElement("br");
  }
}

function lineBreaksIn(drawn: DecorationSet): DecorationSet {
  return drawn.update({ filter: (_from, _to, { spec }) => spec.widget instanceof LineBreak });
}

/** The title of a callout that has none of its own: what it is. */
class CalloutName extends WidgetType {
  private name: string;

  constructor(name: string) {
    super();
    this.name = name;
  }

  eq(other: CalloutName): boolean {
    return this.name === other.name;
  }

  toDOM(): HTMLElement {
    const title = document.createElement("span");
    title.textContent = this.name;
    return title;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

/** How to draw the parts of a note in `spans`. `places` are where the ends of the
 * selection are: markup that touches one of them is shown. */
export function drawNote(
  state: EditorState,
  spans: readonly Span[],
  places: readonly number[],
  { showMarkup, isMissing, notePath, onTableMenu }: Omit<LiveOptions, "onFollow">,
): DecorationSet {
  const { doc } = state;
  const tree = syntaxTree(state);
  const start = textStart(doc);
  const drawing = new Drawing(state, places, showMarkup);
  const isShown = drawing.isShown.bind(drawing);
  const isLineShown = drawing.isLineShown.bind(drawing);
  const hide = drawing.hide.bind(drawing);
  const mark = drawing.mark.bind(drawing);
  const line = drawing.line.bind(drawing);
  const lines = drawing.lines.bind(drawing);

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

  /** `whole` also has the "!" of a note that is embedded, which is shown as a link. */
  const wikiLink = (node: SyntaxNode, whole: Span = node) => {
    const inner = doc.sliceString(node.from + 2, node.to - 2);
    const target = inner.split(/\\?[|#^]/)[0].trim();
    const label = /^(.*?\\?\|\s*)\S/.exec(inner)?.[1].length ?? 0;
    const className = target && isMissing(target) ? "cm-link cm-missing" : "cm-link";
    link(whole, { from: node.from + 2 + label, to: node.to - 2 }, className);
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

  const image = (node: SyntaxNode) => {
    const source = imageOf(state, node);
    const { from, to } = node;
    const embedded = node.getChild("WikiLink");
    if (!source && embedded) {
      wikiLink(embedded, node);
    } else if (!source || showMarkup) {
      mark(from, to, "cm-raw");
    } else if (isShown(from, to)) {
      mark(from, to, "cm-raw");
      drawing.add(to, new ImageWidget(source, notePath(), true));
    } else {
      drawing.replace(from, to, new ImageWidget(source, notePath(), false));
    }
  };

  const callout = (node: SyntaxNode, span: Span) => {
    const head = calloutAt(state, node);
    if (!head) return;
    const last = doc.lineAt(node.to);
    lines(node, span, `cm-callout cm-callout-${head.look}`);
    line(node.from, "cm-callout-first");
    line(last.from, "cm-callout-last");
    const { to } = doc.lineAt(node.from);
    mark(head.from, to, "cm-callout-title");
    if (isShown(head.from, to)) return;
    if (head.titleFrom < to) hide(head.from, head.titleFrom);
    else drawing.replace(head.from, to, new CalloutName(head.name));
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
      case "Formula": {
        const formula = isShown(from, to) ? null : formulaOf(doc, node);
        if (formula) drawing.replace(from, to, new FormulaWidget(formula.source));
        else mark(from, to, "cm-formula-source");
        return false;
      }
      case "DisplayFormula":
      case "FormulaBlock": {
        const formula = displayFormulaOf(state, node);
        // Otherwise liveBlocks draws it.
        if (!formula || isShown(formula.from, formula.to)) mark(from, to, "cm-formula-source");
        return false;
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
        wikiLink(node);
        return false;
      case "Embed":
      case "Image":
        image(node);
        return false;
      case "Blockquote":
        callout(node, span);
        break;
      case "Hashtag":
        if (parent?.name !== "Link" || !parent.getChild("URL")) mark(from, to, "cm-tag");
        break;
      case "LinkReference":
        mark(from, to, "cm-raw");
        break;
      case "HorizontalRule":
        if (isLineShown(from)) break;
        line(from, "cm-rule");
        hide(from, to);
        break;
      case "HTMLTag":
        // The only way to have a line break in a cell.
        if (/^<br\s*\/?>$/i.test(state.sliceDoc(from, to)) && !showMarkup) {
          drawing.replace(from, to, new LineBreak());
        }
        break;
      case "Table":
        if (showMarkup) lines(node, span, "cm-table");
        else drawTable(drawing, node, span, onTableMenu);
        break;
      case "HTMLBlock":
      case "CommentBlock":
        lines(node, span, "cm-html");
        return false;
      case "CodeBlock":
      case "FencedCode": {
        const diagram = showMarkup ? null : diagramOf(state, node);
        if (diagram && !isShown(diagram.from, diagram.to)) return false; // liveBlocks draws it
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

  /** The quotes that a mark is in, from the outermost. A mark is in the innermost block
   * that goes on in its line, so its place in the line says which quote it is of. */
  const quotesAround = (mark: SyntaxNode): SyntaxNode[] => {
    const quotes: SyntaxNode[] = [];
    for (let node: SyntaxNode | null = mark; node; node = node.parent) {
      if (node.name === "Blockquote") quotes.unshift(node);
    }
    return quotes;
  };

  /** What a line starts with: the marks of lists and quotes, and the room for them. The
   * text after them starts at the same place in every line of an item. */
  const lineStart = (from: number, to: number) => {
    let at = from;
    // The levels that have a box in this line, and all that the text is in.
    let [lists, quotes] = [0, 0];
    let [boxedLists, boxedQuotes] = [0, 0];
    let listsBeforeQuote = 0;
    let callouts = 0; // quotes that are boxes, without a line beside them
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
        const quote = quotesAround(node)[quotes];
        if (quotes === 0) listsBeforeQuote = countParents(quote ?? node, "ListItem");
        if (before < at && listsBeforeQuote > lists) box(before, at, "", listsBeforeQuote - lists, 0);
        lists = Math.max(lists, listsBeforeQuote);
        const end = afterSpace(node.to);
        box(at, end, isLineShown(from) ? "" : "cm-unseen", 0, 1);
        if (callouts === quotes && quote && calloutAt(state, quote)) callouts++;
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
          drawing.replace(at, task.to, widget);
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
    const isInner = callouts > 0 && quotes > callouts;
    const className = quotes > 0 ? `cm-quote${isInner ? " cm-inner-quote" : ""}` : "cm-in-list";
    const style = [
      `padding-left:${width(lists, quotes)}`,
      `text-indent:calc(-1 * ${width(boxedLists, boxedQuotes)})`,
      ...(quotes > 0 ? [`--quotes:${quotes - callouts}`, `--quotes-at:${width(listsBeforeQuote, callouts)}`] : []),
    ];
    line(from, className, style.join(";"));
  };

  for (const span of spans) {
    for (let at = doc.lineAt(span.from).from; at <= span.to; ) {
      const { from, to } = doc.lineAt(at);
      if (from < start) drawProperty(drawing, from, from === 0, to + 1 >= start);
      else lineStart(from, to);
      at = to + 1;
    }
    tree.iterate({ ...span, enter: inline(span) });
  }
  return drawing.finish();
}

/** The link or tag at a place, as it is written. */
export function linkAt(state: EditorState, at: number): SyntaxNode | null {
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
    lineBreaks: DecorationSet;
    /** See `drawNote`. */
    places: readonly number[];
    /** The link that was pressed, and the selection before that. */
    pressed: { source: string; x: number; y: number; selection: EditorSelection } | null = null;

    constructor(view: EditorView) {
      this.places = view.state.field(cursor).places;
      this.decorations = drawNote(view.state, view.visibleRanges, this.places, options);
      this.lineBreaks = lineBreaksIn(this.decorations);
    }

    update({ view, state, startState, docChanged, viewportChanged, transactions }: ViewUpdate): void {
      const { places } = state.field(cursor);
      const isSame = places === this.places;
      this.places = places;
      const isParsed = syntaxTree(state) !== syntaxTree(startState);
      const hasOtherNotes = transactions.some((tr) => tr.effects.some((effect) => effect.is(notesChanged)));
      if (docChanged || viewportChanged || !isSame || isParsed || hasOtherNotes) {
        this.decorations = drawNote(state, view.visibleRanges, this.places, options);
        this.lineBreaks = lineBreaksIn(this.decorations);
      }
    }

    press(event: MouseEvent, view: EditorView): void {
      this.pressed = null;
      if (event.button !== 0 || isMenuClick(event)) return;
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
      if (view.state.field(cursor).isHeld) return;
      view.dispatch({ effects: setHeld.of(true) });
      const release = (event: Event) => {
        if (event instanceof MouseEvent && event.type === "mousemove" && event.buttons !== 0) return;
        for (const type of ["mouseup", "dragend", "mousemove"]) window.removeEventListener(type, release);
        view.dispatch({ ...this.besideMark(view.state), effects: setHeld.of(false) });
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
      followLink(view, pressed.source, onFollow);
      return true;
    }
  }

  const plugin = ViewPlugin.fromClass(Live, {
    decorations: (live) => live.decorations,
    provide: (live) => EditorView.atomicRanges.of((view) => view.plugin(live)?.lineBreaks ?? Decoration.none),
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
  if (options.showMarkup) return [cursorPlaces, Prec.low(plugin)];
  return [cursorPlaces, Prec.low(plugin), liveBlocks, tableCells, EditorView.editorAttributes.of({ class: "cm-drawn" })];
}

/** Go where a link or a tag leads. */
export function followLink(view: EditorView, source: string, onFollow: (source: string) => void): void {
  if (!toFootnote(view, source)) onFollow(source);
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
