// Commands that make a line a heading, a list and so on, and that put in new blocks and
// links. They take the state of the editor and say how to change it.

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Line, TransactionSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

import { textStart } from "./noteSyntax.ts";

export type LineKind = "text" | "h1" | "h2" | "h3" | "bullet" | "number" | "task" | "quote";

/** What a line starts with: its indent and the marks of quotes, and then its own mark. */
const MARKS = /^([ \t]*(?:>[ \t]?)*[ \t]*)(#{1,6}[ \t]+|[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d+[.)][ \t]+)?/;

const mark = (kind: LineKind, index: number): string =>
  ({ text: "", h1: "# ", h2: "## ", h3: "### ", bullet: "- ", number: `${index + 1}. `, task: "- [ ] ", quote: "> " })[kind];

function kindOf(text: string): LineKind {
  const [, , own = ""] = MARKS.exec(text)!;
  if (/^#{1,3}\s/.test(own)) return `h${own.trimEnd().length}` as LineKind;
  if (/\[/.test(own)) return "task";
  if (/^\d/.test(own)) return "number";
  return /^[-*+]/.test(own) ? "bullet" : "text";
}

/** What the line at `at` is. */
export function kindAt(state: EditorState, at: number): LineKind {
  const { text } = state.doc.lineAt(at);
  const kind = kindOf(text);
  return kind === "text" && /^[ \t]*>/.test(text) ? "quote" : kind;
}

function parentOf(state: EditorState, at: number, names: RegExp): SyntaxNode | null {
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, side); node; node = node.parent) {
      if (names.test(node.name) && node.from <= at && node.to >= at) return node;
    }
  }
  return null;
}

/** Whether `at` is in code or a formula, where nothing is markup. */
export function isInCode(state: EditorState, at: number): boolean {
  return parentOf(state, at, /^(FencedCode|CodeBlock|InlineCode|Formula|DisplayFormula|FormulaBlock)$/) !== null;
}

/** Whether `at` is in text, not in code, a formula, a table or the properties. */
export function isInText(state: EditorState, at: number): boolean {
  return at >= textStart(state.doc) && !parentOf(state, at, /^Table$/) && !isInCode(state, at);
}

/** Make the selected lines headings, items… or, if they are that already, plain text. */
export function setKind(state: EditorState, kind: LineKind): TransactionSpec | null {
  const { from, to } = state.selection.main;
  if (!isInText(state, from) || !isInText(state, to)) return null;
  const all: Line[] = [];
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) all.push(state.doc.line(n));
  const lines = all.length > 1 ? all.filter(({ text }) => text.trim()) : all;

  const isQuote = ({ text }: Line) => /^[ \t]*>/.test(text);
  if (kind === "quote" || (kind === "text" && lines.every(isQuote) && lines.every(({ text }) => kindOf(text) === "text"))) {
    // Also the empty lines, or it would be more quotes.
    const isOff = lines.every(isQuote);
    const changes = all.map(({ from, text }) =>
      isOff ? { from, to: from + /^[ \t]*(?:>[ \t]?)?/.exec(text)![0].length } : { from, insert: "> " },
    );
    return { changes };
  }
  const isOff = lines.every(({ text }) => kindOf(text) === kind);
  const changes = lines.map(({ from, text }, index) => {
    const [, before, own = ""] = MARKS.exec(text)!;
    const start = from + before.length;
    return { from: start, to: start + own.length, insert: isOff ? "" : mark(kind, index) };
  });
  const [first] = changes;
  // At the start of an empty line, the cursor goes after the mark.
  const isAtStart = from === to && from <= first.to;
  return isAtStart ? { changes, selection: { anchor: first.from + first.insert.length } } : { changes };
}

/** Put in a block. It goes in the line of the cursor if that has nothing but the marks of
 * quotes in it, and otherwise under all of what the cursor is in. `mark` in `block` is where
 * the cursor goes, or else to the line under it. */
export function insertBlock(
  state: EditorState,
  block: string,
  mark = "¦",
): { changes: { from: number; to: number; insert: string }; selection: { anchor: number } } {
  const { doc } = state;
  const line = doc.lineAt(state.selection.main.head);
  const isEmpty = (n: number) => n < 1 || n > doc.lines || /^[\s>]*$/.test(doc.line(n).text);
  const isInPlace = isEmpty(line.number) && line.from >= textStart(doc);
  const last = isInPlace ? line : lastLineOf(state, line);
  const from = isInPlace ? line.from : last.to;
  const marks = isInPlace ? /^[\s>]*/.exec(line.text)![0] : "";
  const lines = [
    ...(isInPlace ? (isEmpty(line.number - 1) ? [] : [marks.trimEnd()]) : ["", ""]),
    ...block.split("\n").map((text) => marks + text),
  ].join("\n");
  // There is always a line under it to go on in.
  const text = last.number < doc.lines && isEmpty(last.number + 1) ? lines : `${lines}\n${marks.trimEnd()}`;
  const at = mark ? text.indexOf(mark) : -1;
  return {
    changes: { from, to: last.to, insert: at < 0 ? text : text.slice(0, at) + text.slice(at + mark.length) },
    selection: { anchor: from + (at < 0 ? lines.length + 1 : at) },
  };
}

/** The last line of what a line that isn't empty is in: a paragraph, a table, an item with
 * all that is under it… */
function lastLineOf(state: EditorState, line: Line): Line {
  const { doc } = state;
  const start = textStart(doc);
  if (line.from < start) return doc.lineAt(start - 1); // of the properties
  let block = syntaxTree(state).topNode.childAfter(line.from);
  if (block && /^(Bullet|Ordered)List$/.test(block.name)) block = block.childAfter(line.from) ?? block;
  let last = block && block.from <= line.to ? doc.lineAt(Math.max(block.to, line.to)) : line;
  const isEmpty = ({ text }: Line) => text.trim() === "";
  while (last.number > line.number && isEmpty(last)) last = doc.line(last.number - 1);
  // It may not be parsed yet.
  while (!block && last.number < doc.lines && !isEmpty(doc.line(last.number + 1))) last = doc.line(last.number + 1);
  return last;
}

/** Take away whole lines, and one of the empty ones around them. */
export function removeLines({ doc }: EditorState, from: number, to: number): TransactionSpec {
  const [first, last] = [doc.lineAt(from), doc.lineAt(to)];
  const isEmpty = (n: number) => n < 1 || n > doc.lines || doc.line(n).text.trim() === "";
  const isBetween = isEmpty(first.number - 1) && isEmpty(last.number + 1);
  const end = isBetween && last.number < doc.lines ? doc.line(last.number + 1) : last;
  if (end.number < doc.lines) return { changes: { from: first.from, to: end.to + 1 }, selection: { anchor: first.from } };
  return { changes: { from: Math.max(0, first.from - 1), to: end.to }, selection: { anchor: Math.max(0, first.from - 1) } };
}

export const CALLOUT = "> [!note]\n> ¦";
export const CODE = "```\n¦\n```";
export const FORMULA = "$$\n¦\n$$";
export const DIAGRAM = "```mermaid\nflowchart LR\n  ¦Start --> End\n```";
export const TABLE = "| ¦ |  |\n| --- | --- |\n|  |  |";
export const RULE = "---\n¦";

/** Start the properties, or go to them. */
export function addProperties(state: EditorState): TransactionSpec {
  const start = textStart(state.doc);
  if (start > 0) return { selection: { anchor: state.doc.line(2).to } };
  const text = "---\ntags: []\n---\n";
  return { changes: { from: 0, insert: text }, selection: { anchor: text.indexOf("]") } };
}

/** The date as it is written in properties: "2027-01-15". */
export function isoDate(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function insertText(state: EditorState, text: string): TransactionSpec {
  const { from, to } = state.selection.main;
  const at = text.indexOf("¦");
  return {
    changes: { from, to, insert: text.replace("¦", "") },
    selection: { anchor: from + (at < 0 ? text.length : at) },
  };
}

/** Make the selected text a link, or start one to a note. In a link, select where it
 * leads. `isNote` says whether there is a note of a name. */
export function linkText(state: EditorState, isNote: (name: string) => boolean): TransactionSpec | null {
  const { main } = state.selection;
  const link = parentOf(state, main.head, /^(Link|WikiLink)$/);
  if (link) {
    const url = link.getChild("URL");
    if (link.name === "WikiLink") return { selection: { anchor: link.from + 2, head: link.to - 2 } };
    return url ? { selection: { anchor: url.from, head: url.to } } : null;
  }
  if (parentOf(state, main.head, /^(FencedCode|CodeBlock|InlineCode)$/) || main.from < textStart(state.doc)) return null;
  const selected = state.sliceDoc(main.from, main.to);
  const text = selected.trim();
  if (text.includes("\n")) return null;
  if (!text) return insertText(state, "[[¦]]");
  const from = main.from + selected.indexOf(text);
  const to = from + text.length;
  if (isNote(text)) return { changes: [{ from, insert: "[[" }, { from: to, insert: "]]" }], selection: { anchor: to + 4 } };
  if (/^(https?:\/\/|www\.)\S+$/.test(text)) {
    return { changes: [{ from, insert: "[](" }, { from: to, insert: ")" }], selection: { anchor: from + 1 } };
  }
  return { changes: [{ from, insert: "[" }, { from: to, insert: "]()" }], selection: { anchor: to + 3 } };
}

/** The kinds of markup that all of the selected text is in. */
export function markupAround(state: EditorState): Set<string> {
  const { from, to } = state.selection.main;
  const names = new Set<string>();
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(from, 1); node; node = node.parent) {
    if (node.to >= to) names.add(node.name);
  }
  return names;
}
