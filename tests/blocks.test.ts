import assert from "node:assert/strict";
import { test } from "node:test";

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";

import {
  addProperties,
  CALLOUT,
  CODE,
  insertBlock,
  isoDate,
  type LineKind,
  linkText,
  RULE,
  setKind,
  TABLE,
} from "../src/ui/blocks.ts";
import { noteSyntax } from "../src/ui/noteSyntax.ts";

const parser = markdown({ base: markdownLanguage, extensions: noteSyntax });

/** `text` after a command. `«` and `»` are the ends of the selection, or `¦` is the cursor. */
function after(text: string, command: (state: EditorState) => TransactionSpec | null): string | null {
  const doc = text.replace(/[«»¦]/g, "");
  const anchor = Math.max(text.indexOf("¦"), text.indexOf("«"));
  const head = text.includes("»") ? text.indexOf("»") - 1 : anchor;
  const state = EditorState.create({ doc, selection: { anchor, head }, extensions: parser });
  ensureSyntaxTree(state, doc.length, 5000);
  const spec = command(state);
  if (!spec) return null;
  const changed = state.update(spec).state;
  const { from, to } = changed.selection.main;
  const all = changed.doc.toString();
  const inside = from === to ? "¦" : `«${all.slice(from, to)}»`;
  return all.slice(0, from) + inside + all.slice(to);
}

test("lines change their kind, and back", () => {
  const kind = (text: string, to: LineKind) => after(text, (state) => setKind(state, to));
  assert.equal(kind("¦", "h1"), "# ¦");
  assert.equal(kind("a¦b", "h2"), "## a¦b");
  assert.equal(kind("## a¦b", "h2"), "a¦b");
  assert.equal(kind("## a¦b", "h3"), "### a¦b");
  assert.equal(kind("- [x] a¦", "bullet"), "- a¦");
  assert.equal(kind("  - a¦", "task"), "  - [ ] a¦");
  assert.equal(kind("> a¦", "h1"), "> # a¦");
  assert.equal(kind("1. a¦", "text"), "a¦");
  assert.equal(kind("«a\n\nb»", "number"), "1. «a\n\n2. b»");
  assert.equal(kind("«a\n\nb»", "quote"), "> «a\n> \n> b»");
  assert.equal(kind("> «a\n>\n> b»", "quote"), "«a\n\nb»");
  assert.equal(kind("> a¦", "text"), "a¦");
  assert.equal(kind("```\na¦\n```", "h1"), null);
  assert.equal(kind("---\na: ¦\n---", "h1"), null);
});

test("new blocks have empty lines around them", () => {
  const block = (text: string, own: string) => after(text, (state) => insertBlock(state, own));
  assert.equal(block("¦", CODE), "```\n¦\n```\n");
  assert.equal(block("a\n¦\nb", RULE), "a\n\n---\n¦\n\nb");
  assert.equal(block("a\n\n¦\n\nb", CALLOUT), "a\n\n> [!note]\n> ¦\n\nb");
  assert.equal(block("> a\n> ¦", TABLE), "> a\n>\n> | ¦ |  |\n> | --- | --- |\n> |  |  |\n>");
});

test("properties are added once", () => {
  assert.equal(after("a¦", addProperties), "---\ntags: [¦]\n---\na");
  assert.equal(after("---\ntags: [x]\n---\na¦", addProperties), "---\ntags: [x]¦\n---\na");
});

test("links", () => {
  const link = (text: string) => after(text, (state) => linkText(state, (name) => name === "Note"));
  assert.equal(link("a ¦b"), "a [[¦]]b");
  assert.equal(link("a «word »b"), "a [word](¦) b");
  assert.equal(link("«Note»"), "[[Note]]¦");
  assert.equal(link("«https://a.hr»"), "[¦](https://a.hr)");
  assert.equal(link("[a¦](https://a.hr)"), "[a](«https://a.hr»)");
  assert.equal(link("[[No¦te]]"), "[[«Note»]]");
  assert.equal(link("«a\nb»"), null);
  assert.equal(link("`a¦b`"), null);
});

test("dates are as in properties", () => {
  assert.equal(isoDate(new Date(2027, 0, 5)), "2027-01-05");
});
