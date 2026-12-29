// The menu that opens when "/" is typed: blocks at the start of a line, and what goes
// within text after a space.

import { type Completion, type CompletionContext, type CompletionResult, startCompletion } from "@codemirror/autocomplete";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import {
  addProperties,
  CALLOUT,
  CODE,
  DIAGRAM,
  FORMULA,
  insertBlock,
  insertText,
  isInText,
  isoDate,
  type LineKind,
  RULE,
  setKind,
  TABLE,
} from "./blocks.ts";
import { textStart } from "./noteSyntax.ts";

export interface Entry {
  label: string;
  /** How it's written. */
  detail?: string;
  /** Other words to find it by. */
  words?: string;
  change?: (state: EditorState) => TransactionSpec | null;
  /** What to do after that, if anything was changed, or instead. */
  run?: (view: EditorView, isChanged: boolean) => void;
}

const kind = (label: string, to: LineKind, detail: string, words?: string): Entry => ({
  label,
  detail,
  words,
  change: (state) => setKind(state, to),
});
const block = (label: string, text: string, detail?: string, words?: string): Entry => ({
  label,
  detail,
  words,
  change: (state) => insertBlock(state, text),
});

const KINDS = [
  kind("Heading 1", "h1", "#", "title"),
  kind("Heading 2", "h2", "##", "title"),
  kind("Heading 3", "h3", "###", "title"),
  kind("Bulleted list", "bullet", "-", "unordered"),
  kind("Numbered list", "number", "1.", "ordered"),
  kind("Task", "task", "- [ ]", "todo checkbox"),
];
const QUOTE = kind("Quote", "quote", ">");
const BLOCKS = [
  block("Callout", CALLOUT, "> [!note]", "note box warning tip"),
  block("Table", TABLE),
  block("Code block", CODE, "```"),
  block("Formula", FORMULA, "$$", "math equation latex katex"),
  block("Divider", RULE, "---", "line rule"),
];

/** A diagram is put together on its own page, but for one in a quote. */
const diagram = (design: () => void): Entry => {
  const isInQuote = ({ doc, selection }: EditorState) => /^[\s>]*>[\s>]*$/.test(doc.lineAt(selection.main.head).text);
  return {
    label: "Diagram",
    detail: "```mermaid",
    words: "mermaid chart flowchart mindmap",
    change: (state) => (isInQuote(state) ? insertBlock(state, DIAGRAM) : null),
    run: (_view, isChanged) => {
      if (!isChanged) design();
    },
  };
};

/** What fits within a line. */
function inline(pickImages: () => void): Entry[] {
  return [
    { label: "Link to note", detail: "[[", change: (state) => insertText(state, "[[¦]]"), run: startCompletion },
    { label: "Formula in text", detail: "$", words: "math latex", change: (state) => insertText(state, "$¦$") },
    { label: "Image…", words: "picture photo", run: pickImages },
    { label: "Today's date", words: "now day", change: (state) => insertText(state, isoDate(new Date())) },
  ];
}

const PROPERTIES: Entry = { label: "Properties", detail: "---", words: "tags frontmatter", change: addProperties };

/** What can be put in where the cursor is, or under what that is in: whole blocks, and what
 * fits within a line if that is text. */
export function insertEntries(state: EditorState, isText: boolean, pickImages: () => void, design: () => void): Entry[][] {
  return [
    [diagram(design), ...BLOCKS],
    isText ? inline(pickImages) : [],
    textStart(state.doc) === 0 ? [PROPERTIES] : [],
  ];
}

/** Put it in. */
export function insertEntry(view: EditorView, { change, run }: Entry): void {
  const spec = change?.(view.state) ?? null;
  // It may go right under a table, which isn't in its cells.
  if (spec) view.dispatch({ ...spec, userEvent: "input.block", scrollIntoView: true, filter: false });
  run?.(view, spec !== null);
}

/** Do what was chosen in place of the "/" and the letters after it, as one step. */
function choose(view: EditorView, { change, run }: Entry, from: number, to: number): void {
  const { state } = view;
  const removed = state.update({ changes: { from, to }, selection: { anchor: from }, filter: false });
  const spec = change?.(removed.state) ?? null;
  const changed = removed.state.update(spec ?? {}, { filter: false });
  view.dispatch({
    changes: removed.changes.compose(changed.changes),
    selection: changed.newSelection,
    userEvent: "input.block",
    scrollIntoView: true,
  });
  run?.(view, spec !== null);
}

/** Completion source for the menu. */
export function slashSource(pickImages: () => void, design: () => void) {
  return ({ state, pos }: CompletionContext): CompletionResult | null => {
    const line = state.doc.lineAt(pos);
    const [, before, typed] = /^(.*?)\/([\p{L}\d ]{0,20})$/u.exec(state.sliceDoc(line.from, pos)) ?? [];
    if (typed === undefined || !/(^|\s)$/.test(before) || pos < textStart(state.doc)) return null;
    const isAtStart = /^[\s>]*$/.test(before);
    const isInItem = /^[\s>]*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?$/.test(before);
    const slash = line.from + before.length;
    // Within text "/" is mostly just that: "and / or". So there it takes a letter too.
    if (!isAtStart && !isInItem && !/^\p{L}/u.test(typed)) return null;
    if (!isInText(state, pos)) return null;

    const isEmpty = isAtStart && pos === line.to;
    const entries = [
      ...(isAtStart || isInItem ? KINDS : []),
      ...(isEmpty ? [QUOTE, ...BLOCKS, diagram(design)] : []),
      ...inline(pickImages),
      ...(isEmpty && textStart(state.doc) === 0 ? [PROPERTIES] : []),
    ];
    const wanted = typed.toLowerCase();
    const isWanted = ({ label, words = "" }: Entry) =>
      `${label} ${words}`.toLowerCase().split(/[\s-]+/).some((_, i, all) => all.slice(i).join(" ").startsWith(wanted));
    const options: Completion[] = entries.filter(isWanted).map((entry) => ({
      label: entry.label,
      detail: entry.detail,
      apply: (view, _completion, _from, to) => choose(view, entry, slash, to),
    }));
    return options.length > 0 ? { from: slash + 1, options, filter: false } : null;
  };
}
