// Editor pane: CodeMirror 6 for writing Markdown, drawn the way it is read (liveView.ts).
//
// Public surface: setContent (open a note) / replaceContent (same note, new text)
// / getContent / clear / focus + callbacks. Features: markdown syntax
// highlighting, a theme matching the app, [[wikilink]] / #tag autocomplete,
// ⌘B/⌘I shortcuts, ⌘F find/replace, line wrapping, undo, bracket niceties.

import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  startCompletion,
} from "@codemirror/autocomplete";
import { defaultKeymap, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import {
  bracketMatching,
  ensureSyntaxTree,
  HighlightStyle,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state";
import {
  type BlockInfo,
  BlockType,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  keymap,
  placeholder,
  type Command,
  type KeyBinding,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { tags as t } from "@lezer/highlight";

import { diagramAt, DiagramPlace } from "./diagramPlace";
import { openDoc, replaceDoc, resettableHistory, usesCrlf } from "./docSwap";
import { followHeadings, type PlacedHeading, type Renaming } from "./headingNames";
import { findHeading, headingText } from "./headings";
import { lineNumbers } from "./lineNumbers";
import { DIAGRAM, insertBlock, isInCode, linkText } from "./blocks";
import { cursor } from "./cursorPlaces";
import { editorMenu } from "./editorMenu";
import { designDiagram } from "./liveDiagrams";
import { liveView, notesChanged } from "./liveView";
import { formatBar } from "./formatBar";
import { inGroups, openMenu } from "./menu";
import { isPhone } from "./phone";
import { noteSyntax, textStart } from "./noteSyntax";
import { imagesIn } from "./pasteImages";
import { isMenuClick } from "./platform";
import { selectionBar } from "./selectionBar";
import { slashSource } from "./slashMenu";
import { tableActions } from "./tables";
import { toggleWrap } from "./toggleWrap";

export interface EditorCallbacks {
  /** Fired immediately on every user edit — used to mark the note dirty. */
  onInput: () => void;
  /** Fired (debounced) when the text changes — used for autosave. */
  onChange: (content: string) => void;
  /** Fired on ⌘/Ctrl+S — used for explicit save. */
  onSaveShortcut: () => void;
  /** Note names to suggest after `[[`. */
  getLinkTargets: () => string[];
  /** Tags to suggest after `#`. */
  getTags: () => string[];
  /** Whether no note has this name. */
  isMissing: (target: string) => boolean;
  /** A link or a tag was clicked. `source` is how it is written. */
  onFollow: (source: string) => void;
  /** The path of the open note. */
  getPath: () => string;
  /** Images were pasted, or dropped where the cursor now is. */
  onImages: (images: File[]) => void;
  /** Headings got other names, and the cursor has left them. None if they have their old
   * names again. */
  onHeadingsRenamed: (renaming: Renaming | null) => void;
  /** A diagram is to be designed. */
  onDesign: (place: DiagramPlace) => void;
}

// The app's colours (CSS variables resolve at render time). The editor is as high as
// its text: what scrolls is the note around it.
const appTheme = EditorView.theme(
  {
    "&": { color: "var(--text)", flex: "1", minWidth: "0" },
    "&.cm-focused": { outline: "none" },
    ".cm-content": {
      fontFamily: "var(--note-font)",
      fontSize: "var(--note-font-size)",
      lineHeight: "var(--note-line-height)",
      padding: "0 2px", // room for the cursor at the start of a line
      caretColor: "var(--accent)",
    },
    ".cm-line": { padding: "0" },
    // It is as high as the text, and the note around it is what scrolls. Left to itself,
    // WebKit can give it a scrollbar that comes and goes, and a wide drawing changes its
    // size each time.
    ".cm-scroller": { fontFamily: "var(--note-font)", overflowY: "hidden" },
    ".cm-gutters": { backgroundColor: "var(--bg)", border: "none" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
    // As exact as CodeMirror's own rule, or that one wins.
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
      { backgroundColor: "color-mix(in srgb, var(--accent) 25%, transparent)" },
    ".cm-activeLine": { backgroundColor: "var(--active-line)" },
    ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 20%, transparent)", outline: "none" },
    ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 18%, transparent)" },
    // Search/replace panel + autocomplete tooltip.
    ".cm-panels": { backgroundColor: "var(--bg-sidebar)", color: "var(--text)" },
    ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
    ".cm-searchMatch": {
      backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent)",
      borderRadius: "2px",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "color-mix(in srgb, var(--accent) 50%, transparent)",
    },
    ".cm-panel.cm-search": { padding: "10px 14px", fontFamily: "var(--font-ui)" },
    ".cm-textfield": {
      backgroundColor: "var(--bg)",
      border: "1px solid var(--border)",
      borderRadius: "5px",
      color: "var(--text)",
      fontFamily: "var(--font-ui)",
      fontSize: "13px",
      padding: "5px 8px",
      margin: "0 8px 6px 0",
      verticalAlign: "middle",
    },
    ".cm-textfield:focus": { borderColor: "var(--accent)", outline: "none" },
    ".cm-panel.cm-search input[name=search], .cm-panel.cm-search input[name=replace]": {
      minWidth: "210px",
    },
    ".cm-button": {
      backgroundColor: "var(--bg-hover)",
      backgroundImage: "none",
      border: "1px solid var(--border)",
      borderRadius: "5px",
      color: "var(--text)",
      fontFamily: "var(--font-ui)",
      fontSize: "12px",
      padding: "4px 10px",
      margin: "0 6px 6px 0",
      cursor: "pointer",
      verticalAlign: "middle",
    },
    ".cm-button:hover": { backgroundColor: "var(--bg-active)", borderColor: "var(--accent)" },
    ".cm-panel.cm-search label": {
      fontSize: "12px",
      color: "var(--text-dim)",
      margin: "0 10px 6px 0",
      verticalAlign: "middle",
      userSelect: "none",
    },
    ".cm-panel.cm-search label input": {
      accentColor: "var(--accent)",
      margin: "0 4px 0 0",
      verticalAlign: "middle",
    },
    ".cm-panel.cm-search button[name=close]": {
      margin: "0 0 6px 4px",
      padding: "2px 7px",
      background: "transparent",
      border: "none",
      borderRadius: "4px",
      color: "var(--text-dim)",
      fontSize: "18px",
      lineHeight: "1",
      cursor: "pointer",
      verticalAlign: "middle",
    },
    ".cm-panel.cm-search button[name=close]:hover": {
      backgroundColor: "var(--bg-hover)",
      color: "var(--text)",
    },
    // Like the other menus (see `.menu` in styles.css).
    ".cm-tooltip": {
      border: "none",
      borderRadius: "8px",
      backgroundColor: "var(--bg)",
      boxShadow: "0 0 0 1px var(--border), var(--shadow)",
      color: "var(--text)",
    },
    ".cm-tooltip.cm-tooltip-autocomplete > ul": {
      minWidth: "216px",
      maxHeight: "332px",
      padding: "6px",
      fontFamily: "var(--font-ui)",
      fontSize: "14px",
    },
    ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "16px",
      height: "32px",
      padding: "0 10px",
      borderRadius: "6px",
    },
    ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
      backgroundColor: "var(--bg-hover)",
      color: "var(--text)",
    },
    ".cm-completionLabel": { overflow: "hidden", textOverflow: "ellipsis" },
    ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "600" },
    ".cm-completionDetail": { margin: "0", fontStyle: "normal", color: "var(--text-dim)" },
  },
  { dark: true },
);

// Markdown token colors.
const appHighlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.contentSeparator, color: "var(--text-dim)" },
  // Dim the markup characters themselves (#, **, -, > …).
  { tag: [t.processingInstruction, t.meta, t.punctuation, t.url], color: "var(--text-dim)" },
]);

/** Completion source for `[[wikilinks]]`. */
function wikilinkSource(getLinkTargets: () => string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(/\[\[[^\]\n]*/);
    if (!before || isInCode(context.state, context.pos)) return null;
    const from = before.from + 2; // after the "[["
    const options: Completion[] = getLinkTargets().map((name) => ({
      label: name,
      type: "class",
      apply: (view, _completion, applyFrom, applyTo) => {
        // Don't duplicate a "]]" that close-brackets already inserted.
        const hasClosing = view.state.sliceDoc(applyTo, applyTo + 2) === "]]";
        view.dispatch({
          changes: { from: applyFrom, to: applyTo, insert: hasClosing ? name : `${name}]]` },
          selection: { anchor: applyFrom + name.length + 2 },
        });
      },
    }));
    return { from, options, validFor: /[^\]\n]*/ };
  };
}

/** Completion source for `#tags` (requires `#` + at least one char). */
function tagSource(getTags: () => string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(/#[\w/-]+/);
    if (!before || isInCode(context.state, context.pos)) return null;
    // Must follow a boundary (not mid-word like "C#").
    const prev = before.from > 0 ? context.state.sliceDoc(before.from - 1, before.from) : "";
    if (prev && !/\s/.test(prev)) return null;
    const from = before.from + 1; // after the "#"
    const options: Completion[] = getTags().map((tag) => ({ label: tag, type: "keyword" }));
    return { from, options, validFor: /[\w/-]*/ };
  };
}

export class Editor {
  private view: EditorView;
  /** Make the selected text a link, or change the one that the cursor is in. */
  private link: Command;
  private editable = new Compartment();
  private wrap = new Compartment();
  private spell = new Compartment();
  private tab = new Compartment();
  private pairs = new Compartment();
  private gutter = new Compartment();
  private activeLine = new Compartment();
  private live = new Compartment();
  private loading = false;
  private crlf = false;
  private debounceTimer: number | null = null;
  private debounceMs = 600;
  /** The headings that the names in `onHeadingsRenamed` are compared with. */
  private headings: PlacedHeading[] = [];
  /** What they were when they were last looked at, and the renaming that was found then. */
  private seen: PlacedHeading[] = [];
  private renaming: Renaming | null = null;
  /** The text was changed since. */
  private isEdited = false;

  /** `scroller` is what scrolls the note that `mount` is in. */
  constructor(mount: HTMLElement, private scroller: HTMLElement, private cb: EditorCallbacks) {
    const link: Command = (this.link = (view) => {
      const spec = linkText(view.state, (name) => cb.getLinkTargets().includes(name));
      if (!spec) return false;
      view.dispatch(spec, { userEvent: "input", scrollIntoView: true });
      const { main } = view.state.selection;
      const isStarted = main.empty && view.state.sliceDoc(main.head - 2, main.head + 2) === "[[]]";
      return isStarted ? startCompletion(view) : true;
    });
    const markdownShortcuts: KeyBinding[] = [
      { key: "Mod-b", run: toggleWrap("**") },
      { key: "Mod-i", run: toggleWrap("*") },
      { key: "Mod-k", preventDefault: true, run: link },
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          this.cancelDebounce();
          this.cb.onSaveShortcut();
          return true;
        },
      },
    ];

    this.view = new EditorView({
      parent: mount,
      doc: "",
      extensions: [
        resettableHistory(),
        drawSelection(),
        dropCursor(),
        Prec.highest(
          EditorView.domEventHandlers({
            mousedown: (event, view) => {
              if (!view.hasFocus) this.focus(); // or the note would move from under the pointer
              return isMenuClick(event); // the menu says where the cursor goes
            },
          }),
        ),
        EditorView.domEventHandlers({
          paste: (event) => this.takeImages(event.clipboardData),
          drop: (event, view) => {
            const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
            return this.takeImages(event.dataTransfer, at);
          },
        }),
        this.activeLine.of(highlightActiveLine()),
        bracketMatching(),
        highlightSelectionMatches(),
        this.gutter.of([]),
        this.pairs.of(closeBrackets()),
        this.wrap.of(EditorView.lineWrapping),
        this.spell.of(EditorView.contentAttributes.of({ spellcheck: "false" })),
        this.tab.of([EditorState.tabSize.of(4), indentUnit.of("    ")]),
        markdown({ base: markdownLanguage, codeLanguages: languages, extensions: noteSyntax }),
        this.live.of(this.liveView(false)),
        designDiagram.of((at, isEnd) => this.design(at, isEnd)),
        selectionBar(link),
        syntaxHighlighting(appHighlight),
        appTheme,
        placeholder("Start writing…"),
        autocompletion({
          override: [wikilinkSource(cb.getLinkTargets), tagSource(cb.getTags), slashSource(() => this.pickImages(), () => this.designNew())],
          icons: false,
        }),
        this.editable.of(EditorView.editable.of(false)),
        keymap.of([
          ...markdownShortcuts,
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !this.loading) {
            this.cb.onInput();
            this.scheduleChange();
          }
          const { startState, state, changes, docChanged } = update;
          if (docChanged) {
            this.isEdited = true;
            for (const heading of new Set([...this.headings, ...this.seen])) {
              heading.from = changes.mapPos(heading.from, 1);
            }
          }
          const lineOf = ({ doc, selection }: EditorState) => doc.lineAt(selection.main.head).number;
          const hasLeft = lineOf(startState) !== lineOf(state) || !state.field(cursor).isWriting;
          if (this.isEdited && hasLeft && !this.loading) this.lookAtHeadings();
        }),
      ],
    });
  }

  /** Open the menu for what was right-clicked, in the text or beside it. */
  openMenu(event: MouseEvent): void {
    event.preventDefault();
    if (!this.view.state.facet(EditorView.editable)) return;
    const items = editorMenu(this.view, event, {
      onFollow: this.cb.onFollow,
      link: this.link,
      designLine: (line) => this.designLine(line),
      design: () => this.designNew(),
      pickImages: () => this.pickImages(),
    });
    openMenu({ x: event.clientX, y: event.clientY }, items);
  }

  /** Buttons for a phone, to put above its keyboard. */
  formatBar(): HTMLElement {
    return formatBar(this.view, { link: this.link, pickImages: () => this.pickImages(), design: () => this.designNew() });
  }

  /** Design a diagram for where the cursor is. */
  private designNew(): void {
    if (isPhone()) {
      // The page for that needs more room.
      this.view.dispatch(insertBlock(this.view.state, DIAGRAM), { userEvent: "input", scrollIntoView: true });
      return;
    }
    this.cb.onDesign(new DiagramPlace(this.view, null));
  }

  /** Have the user choose images, which are then as if they were pasted. */
  private pickImages(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.multiple = true;
    input.addEventListener("change", () => {
      this.view.focus();
      if (input.files?.length) this.cb.onImages([...input.files]);
    });
    input.click();
  }

  /** Open a note: load its content with a fresh undo history, enable editing. */
  setContent(content: string): void {
    this.loading = true;
    this.crlf = usesCrlf(content);
    this.cancelDebounce();
    openDoc(this.view, content, [this.editable.reconfigure(EditorView.editable.of(true))]);
    // In the text, or the `---` before the properties would show.
    this.view.dispatch({ selection: { anchor: textStart(this.view.state.doc) } });
    this.loading = false;
    this.startHeadings();
  }

  /** Change the text of the note that's already open (undo still works). */
  replaceContent(content: string): void {
    this.loading = true;
    this.crlf = usesCrlf(content);
    this.cancelDebounce();
    replaceDoc(this.view, content);
    this.loading = false;
    this.startHeadings();
  }

  /** Take the headings as they are, with the names that they have. */
  private startHeadings(): void {
    this.headings = this.seen = this.readHeadings() ?? [];
    this.renaming = null;
    this.isEdited = false;
  }

  /** Whether headings got other names. The cursor is leaving them, or the whole note. */
  lookAtHeadings(): void {
    const after = this.isEdited && this.readHeadings();
    if (!after) return;
    this.isEdited = false;
    const now = followHeadings(this.headings, after);
    const isRenamed = this.headings.some(({ text }, i) => (after[now[i]]?.text ?? text) !== text);
    const isKnown = JSON.stringify(after.map(({ text }) => text)) === JSON.stringify(this.renaming?.after.map(({ text }) => text));
    this.seen = after;
    if (isRenamed) {
      if (isKnown) return;
      this.renaming = { before: this.headings, after, now };
      this.cb.onHeadingsRenamed(this.renaming);
      return;
    }
    this.headings = after;
    if (this.renaming) this.cb.onHeadingsRenamed(null);
    this.renaming = null;
  }

  /** Nothing is to be done about a renaming (any more). */
  settleHeadings(renaming: Renaming): void {
    if (this.renaming !== renaming) return; // it's about another note, or there is a later one
    this.headings = this.seen;
    this.renaming = null;
  }

  /** Clear and disable the editor (no note open). */
  clear(): void {
    this.loading = true;
    this.cancelDebounce();
    openDoc(this.view, "", [this.editable.reconfigure(EditorView.editable.of(false))]);
    this.loading = false;
    this.startHeadings();
  }

  getContent(): string {
    const text = this.view.state.doc.toString();
    return this.crlf ? text.replace(/\n/g, "\r\n") : text;
  }

  // --- Live-applied settings ------------------------------------------------

  setLineWrap(on: boolean): void {
    this.view.dispatch({
      effects: this.wrap.reconfigure(on ? EditorView.lineWrapping : []),
    });
  }

  setSpellcheck(on: boolean): void {
    this.view.dispatch({
      effects: this.spell.reconfigure(
        EditorView.contentAttributes.of({ spellcheck: on ? "true" : "false" }),
      ),
    });
  }

  setLineNumbers(on: boolean): void {
    this.view.dispatch({
      effects: this.gutter.reconfigure(on ? lineNumbers : []),
    });
  }

  setAutoPair(on: boolean): void {
    this.view.dispatch({
      effects: this.pairs.reconfigure(on ? closeBrackets() : []),
    });
  }

  /** Show the characters of the markup everywhere, not only where the cursor is. */
  setShowMarkup(on: boolean): void {
    this.view.dispatch({ effects: this.live.reconfigure(this.liveView(on)) });
  }

  private liveView(showMarkup: boolean) {
    const { isMissing, onFollow, getPath } = this.cb;
    return liveView({
      showMarkup,
      isMissing,
      onFollow,
      notePath: getPath,
      onTableMenu: (view, button) => {
        openMenu(button, inGroups(tableActions(view)));
      },
    });
  }

  /** Look again at which links lead to a note. */
  refreshLinks(): void {
    this.view.dispatch({ effects: notesChanged.of(null) });
  }

  setActiveLineHighlight(on: boolean): void {
    this.view.dispatch({
      effects: this.activeLine.reconfigure(on ? highlightActiveLine() : []),
    });
  }

  /** The letters have another size now. */
  remeasure(): void {
    this.view.requestMeasure();
  }

  /** Set indent width and whether Tab inserts a real tab or `size` spaces. */
  setIndent(n: number, useTabs: boolean): void {
    const size = Math.max(1, Math.min(8, Math.round(n)));
    this.view.dispatch({
      effects: this.tab.reconfigure([
        EditorState.tabSize.of(size),
        indentUnit.of(useTabs ? "\t" : " ".repeat(size)),
      ]),
    });
  }

  setAutosaveDelay(ms: number): void {
    this.debounceMs = Math.max(0, ms);
  }

  /** The line (from 0, with a fraction for a place within it) at the top of what is
   * seen of the note. 0 also while the text starts lower than that. */
  topLine(): number {
    const { contentDOM, state } = this.view;
    const { left, top } = contentDOM.getBoundingClientRect();
    const seenFrom = this.scroller.getBoundingClientRect().top;
    if (top >= seenFrom) return 0;
    const block = this.view.elementAtHeight(seenFrom - this.view.documentTop);
    if (block.type === BlockType.WidgetRange) {
      const { first, count } = this.linesOf(block);
      return first + ((seenFrom - this.view.documentTop - block.top) / block.height) * count;
    }
    const y = seenFrom + this.view.defaultLineHeight / 2;
    const at = this.view.posAtCoords({ x: left + 2, y }, false);
    const line = state.doc.lineAt(at);
    return line.number - 1 + (at - line.from) / (line.length + 1);
  }

  /** Whether the note is where `showLine(line)` puts it. */
  isAt(line: number): boolean {
    if (line <= 0) return this.topLine() === 0;
    const { scrollTop, scrollHeight, clientHeight } = this.scroller;
    const top = this.view.coordsAtPos(this.placeOf(line))?.top;
    if (top === undefined) return false;
    const offset = top + this.withinBlock(line) - this.scroller.getBoundingClientRect().top;
    const isAtEnd = scrollTop >= scrollHeight - clientHeight - 1;
    return Math.abs(offset) < this.view.defaultLineHeight || (isAtEnd && offset > 0 && offset < clientHeight);
  }

  /** Scroll so that `line` (see `topLine`) is at the top. */
  showLine(line: number): void {
    if (line <= 0) this.scroller.scrollTop = 0;
    else {
      const at = this.placeOf(line);
      this.view.dispatch({ effects: EditorView.scrollIntoView(at, { y: "start", yMargin: -this.withinBlock(line) }) });
    }
  }

  /** The lines (from 0) that something is drawn in place of, as a diagram is. */
  private linesOf({ from, to }: BlockInfo): { first: number; count: number } {
    const { doc } = this.view.state;
    const first = doc.lineAt(from).number - 1;
    return { first, count: doc.lineAt(to).number - first };
  }

  /** How far down `line` is in what is drawn in place of it and others. */
  private withinBlock(line: number): number {
    const block = this.view.lineBlockAt(this.placeOf(line));
    if (block.type !== BlockType.WidgetRange) return 0;
    const { first, count } = this.linesOf(block);
    return ((line - first) / count) * block.height;
  }

  private placeOf(line: number): number {
    const { doc } = this.view.state;
    const { from, length } = doc.line(Math.min(Math.floor(line) + 1, doc.lines));
    return from + Math.min(Math.round((line % 1) * (length + 1)), length);
  }

  /** Select part of the text and scroll to it. */
  reveal(from: number, to: number): void {
    const { length } = this.view.state.doc; // it may have been edited since
    const range = EditorSelection.range(Math.min(from, length), Math.min(to, length));
    this.view.dispatch({
      selection: range,
      effects: EditorView.scrollIntoView(range, { y: "center" }),
    });
    this.view.focus();
  }

  /** Go to a heading or a `^block`, named the way links do. False if the note doesn't
   * have it. */
  goTo(place: string): boolean {
    const at = place.startsWith("^") ? this.findBlock(place) : this.findHeading(place);
    if (at === undefined) return false;
    this.view.dispatch({
      selection: { anchor: at },
      effects: EditorView.scrollIntoView(at, { y: "start", yMargin: 16 }),
    });
    this.view.focus();
    return true;
  }

  private findHeading(name: string): number | undefined {
    const headings = this.readHeadings() ?? [];
    return headings[findHeading(headings, name)]?.to;
  }

  /** The headings of the note, or null if it takes too long. */
  private readHeadings(): PlacedHeading[] | null {
    const { state } = this.view;
    const tree = ensureSyntaxTree(state, state.doc.length, 1000);
    if (!tree) return null;
    const start = textStart(state.doc);
    const headings: PlacedHeading[] = [];
    tree.iterate({
      enter: ({ name, from }) => {
        const level = Number(/^(?:ATX|Setext)Heading(\d)$/.exec(name)?.[1]);
        if (level && from >= start) {
          const line = state.doc.lineAt(from);
          headings.push({ level, text: headingText(line.text), from: line.from, to: line.to });
        }
        // Headings are in nothing else.
        return /^(Document|Blockquote|BulletList|OrderedList|ListItem)$/.test(name);
      },
    });
    return headings;
  }

  private findBlock(name: string): number | undefined {
    const { doc } = this.view.state;
    for (let number = 1; number <= doc.lines; number++) {
      const { text, to } = doc.line(number);
      if (text.trimEnd().endsWith(name)) return to;
    }
    return undefined;
  }

  /** Put `text` in place of the selection, as if it was pasted. */
  insert(text: string): void {
    this.view.dispatch(this.view.state.replaceSelection(text), {
      userEvent: "input.paste",
      scrollIntoView: true,
    });
  }

  /** Whether a diagram starts in this line (from 0), and could be designed. */
  hasDiagram(line: number): boolean {
    return diagramAt(this.view.state, line + 1) !== null;
  }

  /** Design the diagram that starts in this line (from 0). */
  designLine(line: number): void {
    const place = diagramAt(this.view.state, line + 1);
    if (place) this.cb.onDesign(new DiagramPlace(this.view, place));
  }

  private design(at: number, isEnd: boolean): void {
    const { state } = this.view;
    const inside = syntaxTree(state).resolveInner(at, isEnd ? -1 : 1);
    for (let node: SyntaxNode | null = inside; node; node = node.parent) {
      if (node.name === "FencedCode") return this.designLine(state.doc.lineAt(node.from).number - 1);
    }
  }

  /** Put the cursor at the end of a line (from 0). */
  goToLine(line: number): void {
    const { doc } = this.view.state;
    this.view.dispatch({ selection: { anchor: doc.line(Math.min(line + 1, doc.lines)).to }, scrollIntoView: true });
  }

  /** Focus the editor where it is scrolled to. */
  focus(): void {
    const { scrollTop } = this.scroller;
    this.view.focus();
    this.scroller.scrollTop = scrollTop; // WebKit goes to the cursor, though told not to
  }

  /** Go on writing at the end of the text. */
  focusEnd(): void {
    this.view.dispatch({ selection: { anchor: this.view.state.doc.length }, scrollIntoView: true });
    this.view.focus();
  }

  /** Hand over the images in `data`, if it has any. `at` is where to put them. */
  private takeImages(data: DataTransfer | null, at?: number): boolean {
    const images = data && this.view.state.facet(EditorView.editable) ? imagesIn(data) : [];
    if (images.length === 0) return false;
    if (at !== undefined) {
      this.view.dispatch({ selection: { anchor: at } });
      this.view.focus();
    }
    this.cb.onImages(images);
    return true;
  }

  private scheduleChange(): void {
    this.cancelDebounce();
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      this.cb.onChange(this.getContent());
    }, this.debounceMs);
  }

  private cancelDebounce(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}
