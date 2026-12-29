import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Text } from "@codemirror/state";
import type { SyntaxNodeRef, Tree } from "@lezer/common";
import { TreeFragment } from "@lezer/common";
import { GFM, parser as markdown } from "@lezer/markdown";

import { formulaOf } from "../src/ui/formulaSyntax.ts";
import { noteSyntax } from "../src/ui/noteSyntax.ts";

const parser = markdown.configure([GFM, ...noteSyntax]);

/** The formulas in `text`; those on their own have "= " in front. */
function formulas(text: string, tree: Tree = parser.parse(text)): string[] {
  const doc = Text.of(text.split("\n"));
  const found: string[] = [];
  tree.iterate({
    enter({ node }: SyntaxNodeRef) {
      const formula = formulaOf(doc, node);
      if (formula) found.push((formula.isDisplay ? "= " : "") + formula.source.replaceAll("\n", "⏎"));
    },
  });
  return found;
}

test("formulas are found by the same rules as in the backend, and money is left alone", () => {
  const cases = readFileSync(new URL("formulas.txt", import.meta.url), "utf8").split("\n---\n");
  assert.ok(cases.length > 15);
  for (const one of cases) {
    const [text, ...wanted] = one.split("\n=>");
    // Spaces that are left of the mark of a quote don't matter in a formula.
    const plain = (list: string[]) => list.map((line) => line.trim().replace(/⏎ +/g, "⏎")).filter(Boolean);
    assert.deepEqual(plain(formulas(text)), plain(wanted), text);
  }
});

test("a formula is found while it is typed, whatever its lines look like", () => {
  const whole = "# A\n\ntekst\n\n$$\na\n+ b\n- c\n# d\n$$\n\nkraj $x$";
  let text = "";
  let tree = parser.parse(text);
  for (const char of whole) {
    const at = text.length;
    text += char;
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [
      { fromA: at, toA: at, fromB: at, toB: at + 1 },
    ]);
    tree = parser.parse(text, fragments);
    assert.equal(tree.toString(), parser.parse(text).toString(), text);
  }
  assert.deepEqual(formulas(whole, tree), ["= a⏎+ b⏎- c⏎# d", "x"]);
});

test("a formula without an end is text", () => {
  const names = parser.parse("$$\n**a** [[b]]\n\n> $$ c\n> *d*\n\n- e").toString();
  assert.match(names, /StrongEmphasis/);
  assert.match(names, /WikiLink/);
  assert.match(names, /Blockquote\(QuoteMark,Paragraph\(QuoteMark,Emphasis/);
  assert.match(names, /BulletList/);
  assert.doesNotMatch(names, /Formula/);
});
