// Formulas in the text of a note: `$a^2$`, and `$$…$$` on its own. What is one and what is
// money ("5$, 10$") is decided by the same rules in the backend (math.rs); the cases that
// both are tested with are in tests/formulas.txt.

import type { Text } from "@codemirror/state";
import { tags } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";
import type { BlockContext, Element, LeafBlock, Line, MarkdownConfig } from "@lezer/markdown";

const [DOLLAR, BACKSLASH, OPEN, CLOSE] = [..."$\\{}"].map((char) => char.charCodeAt(0));

/** What the parser also has, but doesn't say in its types. */
interface LineInside {
  depth: number;
  /** Marks of the quotes around it. */
  markers: readonly Element[];
  /** The text without those marks, which are spaces instead. */
  scrub(): string;
}

/** Where in `text` each `$$` is. */
function signsIn(text: string): number[] {
  return [...text.matchAll(/\\[^]|\$\$/g)].filter(([sign]) => sign === "$$").map(({ index }) => index);
}

/** Whether a formula on its own starts in this line and goes on in the next ones. */
function startsBlock(line: Line): boolean {
  if (line.next !== DOLLAR || !/^[ \t>]*$/.test(line.text.slice(0, line.pos))) return false;
  const signs = signsIn(line.text.slice(line.pos));
  return signs.length === 1 && signs[0] === 0;
}

/** Whether the end of the paragraph so far is in a formula, which this line may end. */
function isInFormula({ content }: LeafBlock): boolean {
  return signsIn(content.replace(/(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)/g, "")).length % 2 === 1;
}

function parseBlock(cx: BlockContext, line: Line): boolean {
  if (!startsBlock(line)) return false;
  const inside = line as unknown as LineInside;
  const from = cx.lineStart + line.pos;
  const marks: Element[] = [cx.elt("FormulaMark", from, from + 2)];
  const quotes: Element[] = [];
  let text = line.text.slice(line.pos);
  while (cx.nextLine() && inside.depth >= cx.depth && line.pos < line.text.length) {
    marks.push(...inside.markers);
    quotes.push(...inside.markers);
    const [sign] = signsIn(line.text.slice(line.pos));
    if (sign === undefined) {
      text += `\n${inside.scrub()}`;
      continue;
    }
    const end = cx.lineStart + line.pos + sign + 2;
    marks.push(cx.elt("FormulaMark", end - 2, end));
    cx.addElement(cx.elt("FormulaBlock", from, end, marks));
    const rest = line.text.slice(line.pos + sign + 2);
    if (rest.trim()) {
      cx.addElement(cx.elt("Paragraph", end, end + rest.length, cx.parser.parseInline(rest, end)));
    }
    cx.nextLine();
    return true;
  }
  // It has no end (yet), so it's text like any other.
  const inline = [...cx.parser.parseInline(text, from), ...quotes].sort((a, b) => a.from - b.from);
  cx.addElement(cx.elt("Paragraph", from, from + text.length, inline));
  return true;
}

export const formulaSyntax: MarkdownConfig = {
  defineNodes: [
    { name: "Formula" },
    // `$$…$$` within a paragraph, and the one that starts and ends a line.
    { name: "DisplayFormula" },
    { name: "FormulaBlock", block: true },
    { name: "FormulaMark", style: tags.processingInstruction },
  ],
  parseBlock: [
    {
      name: "FormulaBlock",
      after: "FencedCode",
      parse: parseBlock,
      endLeaf: (_cx, line, leaf) => startsBlock(line) && !isInFormula(leaf),
    },
  ],
  parseInline: [
    {
      name: "Formula",
      after: "Escape",
      parse(cx, next, pos) {
        if (next !== DOLLAR || !/\S/.test(cx.slice(pos + 1, pos + 2))) return -1;
        const isDisplay = cx.char(pos + 1) === DOLLAR;
        const size = isDisplay ? 2 : 1;
        // The end is outside of any braces that were opened in the formula.
        let depth = 0;
        let end = pos + size;
        for (; end < cx.end; end++) {
          const char = cx.char(end);
          if (char === BACKSLASH && /[!-/:-@[-`{-~]/.test(cx.slice(end + 1, end + 2))) end++;
          else if (char === OPEN) depth++;
          else if (char === CLOSE && --depth < 0) return -1;
          else if (char === DOLLAR && depth === 0) break;
        }
        if (end >= cx.end) return -1;
        const to = end + size;
        if (isDisplay) {
          if (cx.char(end + 1) !== DOLLAR) return -1;
          if (!cx.slice(pos + size, end).trim()) return to; // nothing in it
        } else {
          if (!/\S/.test(cx.slice(end - 1, end))) return -1;
          // Money: "5$, 10$" and "$5-$10".
          if (/[\p{Alphabetic}\p{N}]$/u.test(cx.slice(Math.max(pos - 2, cx.offset), pos))) return -1;
          if (/\d/.test(cx.slice(to, to + 1))) return -1;
        }
        const marks = [cx.elt("FormulaMark", pos, pos + size), cx.elt("FormulaMark", end, to)];
        return cx.addElement(cx.elt(isDisplay ? "DisplayFormula" : "Formula", pos, to, marks));
      },
    },
  ],
};

export interface Formula {
  /** With its signs. */
  from: number;
  to: number;
  source: string;
  /** It is on its own, between `$$`. */
  isDisplay: boolean;
}

/** The formula that a part of a note is, if it is one. */
export function formulaOf(doc: Text, node: SyntaxNode): Formula | null {
  if (!/^(Formula|DisplayFormula|FormulaBlock)$/.test(node.name)) return null;
  const [open, close] = node.getChildren("FormulaMark");
  if (!open || !close) return null;
  // Without the marks of the quote that it is in, which are among its lines.
  let source = "";
  let at = open.to;
  for (const { from, to } of node.getChildren("QuoteMark")) {
    source += doc.sliceString(at, from);
    at = to;
  }
  source += doc.sliceString(at, close.from);
  // In a table, that is how a `|` is written.
  const isInTable = /^Table/.test(node.parent?.name ?? "");
  if (isInTable) source = source.replaceAll("\\|", "|");
  const isDisplay = node.name !== "Formula";
  return { from: node.from, to: node.to, source: isDisplay ? source.trim() : source, isDisplay };
}
