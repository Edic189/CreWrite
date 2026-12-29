import assert from "node:assert/strict";
import { test } from "node:test";

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type TransactionSpec } from "@codemirror/state";

import {
  addProperties,
  CALLOUT,
  CODE,
  insertBlock,
  removeLines,
  isoDate,
  type LineKind,
  linkText,
  RULE,
  setKind,
  TABLE,
} from "../src/ui/blocks.ts";
import { noteSyntax } from "../src/ui/noteSyntax.ts";
import { parsed } from "./parsed.ts";

const parser = markdown({ base: markdownLanguage, extensions: noteSyntax });

/** `text` after a command. `«` and `»` are the ends of the selection, or `¦` is the cursor. */
function after(text: string, command: (state: EditorState) => TransactionSpec | null): string | null {
  const doc = text.replace(/[«»¦]/g, "");
  const anchor = Math.max(text.indexOf("¦"), text.indexOf("«"));
  const head = text.includes("»") ? text.indexOf("»") - 1 : anchor;
  const state = parsed(EditorState.create({ doc, selection: { anchor, head }, extensions: parser }));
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

test("new blocks go under what the cursor is in", () => {
  const block = (text: string, own = RULE) => after(text, (state) => insertBlock(state, own));
  assert.equal(block("a¦b\nc\n\nd"), "ab\nc\n\n---\n¦\n\nd");
  assert.equal(block("# a¦\nb"), "# a\n\n---\n¦\n\nb");
  assert.equal(block("a¦"), "a\n\n---\n¦\n");
  // An item with all that is under it, but not the ones after it.
  assert.equal(block("- a¦\n  - b\n- c"), "- a\n  - b\n\n---\n¦\n\n- c");
  assert.equal(block("- a\n  - b¦\n- c"), "- a\n  - b\n\n---\n¦\n\n- c");
  // Not within these, where it would be a part of them.
  assert.equal(block("| a¦ |\n| --- |\n| b |\n\nc"), "| a |\n| --- |\n| b |\n\n---\n¦\n\nc");
  assert.equal(block("```\na¦\n\nb\n```\n"), "```\na\n\nb\n```\n\n---\n¦\n");
  assert.equal(block("> a¦\n> b\n\nc"), "> a\n> b\n\n---\n¦\n\nc");
  assert.equal(block("---\na: ¦1\nb: 2\n---\nc"), "---\na: 1\nb: 2\n---\n\n---\n¦\n\nc");
});

test("lines are taken away with one of the empty ones around them", () => {
  const remove = (text: string) => after(text, (state) => removeLines(state, state.selection.main.from, state.selection.main.to));
  assert.equal(remove("a\n\n«b\nc»\n\nd"), "a\n\n¦d");
  assert.equal(remove("a\n«b»\n\nd"), "a\n¦\nd");
  assert.equal(remove("a\n\n«b»"), "a\n¦");
  assert.equal(remove("«b»\n\nd"), "¦d");
  assert.equal(remove("«b»"), "¦");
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
