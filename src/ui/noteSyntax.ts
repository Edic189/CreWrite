// What notes have beside ordinary Markdown: [[links]], #tags, ==highlights== and formulas.
// The same rules are in the backend (markdown.rs), which draws the note for reading.

import type { Text } from "@codemirror/state";
import { tags } from "@lezer/highlight";
import type { MarkdownConfig } from "@lezer/markdown";

import { formulaSyntax } from "./formulaSyntax.ts";

const [EXCLAMATION, HASH, EQUALS, BRACKET] = [..."!#=["].map((char) => char.charCodeAt(0));

const wikiLink: MarkdownConfig = {
  defineNodes: [
    // One with "!" in front puts the note or the image itself there.
    { name: "Embed" },
    { name: "WikiLink" },
    { name: "WikiLinkMark", style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: "WikiLink",
      before: "Link",
      parse(cx, next, pos) {
        const from = next === EXCLAMATION ? pos + 1 : pos;
        if (cx.char(from) !== BRACKET || cx.char(from + 1) !== BRACKET) return -1;
        const text = /^\[\[[^[\]\n]+\]\]/.exec(cx.slice(from, cx.end))?.[0];
        if (!text) return -1;
        const to = from + text.length;
        const link = cx.elt("WikiLink", from, to, [
          cx.elt("WikiLinkMark", from, from + 2),
          cx.elt("WikiLinkMark", to - 2, to),
        ]);
        return cx.addElement(from > pos ? cx.elt("Embed", pos, to, [link]) : link);
      },
    },
  ],
};

const hashtag: MarkdownConfig = {
  defineNodes: [{ name: "Hashtag" }],
  parseInline: [
    {
      name: "Hashtag",
      parse(cx, next, pos) {
        if (next !== HASH || (pos > cx.offset && !/[\s(]/.test(cx.slice(pos - 1, pos)))) return -1;
        const name = /^#([\p{L}\p{N}_/-]+)/u.exec(cx.slice(pos, cx.end))?.[1];
        if (!name || /^\d+$/.test(name)) return -1;
        return cx.addElement(cx.elt("Hashtag", pos, pos + 1 + name.length));
      },
    },
  ],
};

const highlightDelimiter = { resolve: "Highlight", mark: "HighlightMark" };

const highlight: MarkdownConfig = {
  defineNodes: [{ name: "Highlight" }, { name: "HighlightMark", style: tags.processingInstruction }],
  parseInline: [
    {
      name: "Highlight",
      after: "Emphasis",
      parse(cx, next, pos) {
        if (next !== EQUALS || cx.char(pos + 1) !== EQUALS) return -1;
        if (cx.char(pos + 2) === EQUALS || cx.char(pos - 1) === EQUALS) return -1;
        const isText = (char: string) => /\S/.test(char);
        const opens = isText(cx.slice(pos + 2, pos + 3));
        const closes = isText(cx.slice(pos - 1, pos));
        return cx.addDelimiter(highlightDelimiter, pos, pos + 2, opens, closes);
      },
    },
  ],
};

export const noteSyntax: MarkdownConfig[] = [wikiLink, hashtag, highlight, formulaSyntax];

/** Where the text of a note starts, after its properties (YAML between two lines of
 * `---`). 0 if it has none. */
export function textStart(doc: Text): number {
  if (doc.line(1).text.replace(/^\ufeff/, "") !== "---") return 0;
  for (let number = 2; number <= doc.lines; number++) {
    const { text, to } = doc.line(number);
    if (text === "---" || text === "...") return Math.min(to + 1, doc.length);
  }
  return 0;
}
