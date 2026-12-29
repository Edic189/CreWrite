import assert from "node:assert/strict";
import { test } from "node:test";

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";

import { FORMULA, insertBlock, isInCode, isInText } from "../src/ui/blocks.ts";
import { drawBlocks, intoBlock } from "../src/ui/liveBlocks.ts";
import { FormulaWidget } from "../src/ui/liveFormulas.ts";
import { drawNote } from "../src/ui/liveView.ts";
import { noteSyntax } from "../src/ui/noteSyntax.ts";
import { parsed } from "./parsed.ts";

const parser = markdown({ base: markdownLanguage, extensions: noteSyntax });

function stateOf(text: string): { state: EditorState; places: number[] } {
  const at = text.indexOf("¦");
  const state = parsed(EditorState.create({ doc: text.replace("¦", ""), extensions: parser }));
  return { state, places: at < 0 ? [] : [at] };
}

/** The formulas on their own in `text`: what each takes the place of (whole lines are
 * "lines"), or that it's under a line, and its source. */
function displayed(text: string): string[] {
  const { state, places } = stateOf(text);
  const found: string[] = [];
  drawBlocks(state, places, false).between(0, state.doc.length, (from, to, { spec }) => {
    const { isUnder, source } = spec.widget;
    const [first, last] = [from, to].map((place) => state.doc.lineAt(place).number);
    const where = isUnder ? `under ${first}` : `${spec.block ? "lines" : "part"} ${first}-${last}`;
    found.push(`${where}: ${source.replaceAll("\n", "⏎")}`);
  });
  return found;
}

/** The formulas within the text, and what is shown as it is written. */
function inText(text: string, showMarkup = false): { drawn: string[]; written: string[] } {
  const { state, places } = stateOf(text);
  const options = { showMarkup, isMissing: () => false, notePath: () => "a.md", onTableMenu() {} };
  const drawn: string[] = [];
  const written: string[] = [];
  drawNote(state, [{ from: 0, to: state.doc.length }], places, options).between(0, state.doc.length, (from, to, { spec }) => {
    if (spec.widget instanceof FormulaWidget) drawn.push(spec.widget.source);
    if (spec.class === "cm-formula-source") written.push(state.sliceDoc(from, to));
  });
  return { drawn, written };
}

test("a formula within text is drawn unless the cursor is in it", () => {
  assert.deepEqual(inText("# A $a$\n\n- **b $b$**, 5$ i 6$\n\n| $c\\|d$ |\n|--|"), { drawn: ["a", "b", "c|d"], written: [] });
  assert.deepEqual(inText("$a¦$ i $b$"), { drawn: ["b"], written: ["$a$"] });
  assert.deepEqual(inText("$a$¦ i $b$"), { drawn: ["b"], written: ["$a$"] });
  assert.deepEqual(inText("$a$ i $b$", true), { drawn: [], written: ["$a$", "$b$"] });
  assert.deepEqual(inText("---\na: $x$\n---\n$b$"), { drawn: ["b"], written: [] });
});

test("a formula on its own takes the place of its lines, or is drawn under them", () => {
  const text = "a\n\n$$\nx\n+ y\n$$\n\nb";
  assert.deepEqual(displayed(text), ["lines 3-6: x⏎+ y"]);
  assert.deepEqual(displayed(text.replace("+ y", "+ ¦y")), ["under 6: x⏎+ y"]);
  assert.deepEqual(inText(text), { drawn: [], written: [] });
  assert.deepEqual(inText(text.replace("+ y", "+ ¦y")).written, ["$$\nx\n+ y\n$$"]);
  assert.deepEqual(displayed("a\n$$ x $$  \nb"), ["lines 2-2: x"]);
  assert.deepEqual(displayed("prije $$x$$ i $$y$$"), ["part 1-1: x", "part 1-1: y"]);
  assert.deepEqual(displayed("prije $$x¦$$ i $$y$$"), ["part 1-1: y", "under 1: x"]);
  assert.deepEqual(displayed("- a\n\n  $$\n  x\n  $$\n\n> $$y$$"), ["part 3-5: x", "part 7-7: y"]);
  assert.deepEqual(displayed("| $$x¦$$ | $$y$$ |\n|--|--|"), ["part 1-1: y"]);
  for (const none of ["$$\n\n$$", "$$\nx", "```\n$$\nx\n$$\n```", "`$$x$$`", "---\na: $$x$$\n---\n", "$$$$"]) {
    assert.deepEqual(displayed(none), [], none);
  }
});

test("the arrow keys go into a formula that is drawn in place of its lines", () => {
  const { state } = stateOf("a\n$$\nx\n$$\nb $$y$$\nc");
  const drawn = drawBlocks(state, [], false);
  const from = (text: string, isDown: boolean) => intoBlock(state, drawn, state.doc.toString().indexOf(text), isDown);
  assert.equal(from("a", true), 2);
  assert.equal(from("b", false), 7);
  assert.equal(from("c", false), null, "that one is a part of its line");
});

test("nothing is markup in a formula", () => {
  const { state } = stateOf("a $x_1$\n\n$$\ny / z\n$$");
  const at = (text: string) => state.doc.toString().indexOf(text);
  assert.ok(isInCode(state, at("_1")) && isInCode(state, at("/ z")));
  assert.ok(isInText(state, 0) && !isInText(state, at("/ z")));
});

test("the menu puts in a formula with the cursor in it", () => {
  const state = EditorState.create({ doc: "a", extensions: parser, selection: { anchor: 1 } });
  const empty = state.update({ changes: { from: 1, insert: "\n\n" }, selection: { anchor: 3 } }).state;
  const { state: after } = empty.update(insertBlock(empty, FORMULA)!);
  assert.equal(after.doc.toString().trimEnd(), "a\n\n$$\n\n$$");
  assert.equal(after.doc.lineAt(after.selection.main.head).number, 4);
});
