import assert from "node:assert/strict";
import { test } from "node:test";

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";

import { cursor, setHeld } from "../src/ui/cursorPlaces.ts";
import { drawDiagrams, intoDiagram } from "../src/ui/liveDiagrams.ts";
import { noteSyntax } from "../src/ui/noteSyntax.ts";

const parser = markdown({ base: markdownLanguage, extensions: noteSyntax });

/** The diagrams of `text`, with the cursor where `¦` is: the lines each takes the place of
 * (or the line it is under), and its source. */
function diagrams(text: string): string[] {
  const at = text.indexOf("¦");
  const state = EditorState.create({ doc: text.replace("¦", ""), extensions: parser });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const found: string[] = [];
  drawDiagrams(state, at < 0 ? [] : [at], false).between(0, state.doc.length, (from, to, { spec }) => {
    const [first, last] = [from, to].map((place) => state.doc.lineAt(place).number);
    found.push(`${spec.widget.isUnder ? "under " : ""}${first}-${last}: ${spec.widget.source}`);
  });
  return found;
}

test("draws diagrams in place of their source, or under it", () => {
  const text = "a\n\n```mermaid\ngraph LR\n  A-->B\n```\n\nb";
  assert.deepEqual(diagrams(text), ["3-6: graph LR\n  A-->B"]);
  assert.deepEqual(diagrams(`¦${text}`), ["3-6: graph LR\n  A-->B"]);
  assert.deepEqual(diagrams(text.replace("A--", "A¦--")), ["under 6-6: graph LR\n  A-->B"]);
  assert.deepEqual(diagrams(text.replace("```mermaid", "¦```mermaid")), ["under 6-6: graph LR\n  A-->B"]);
  assert.deepEqual(diagrams("```mermaid  \npie\n```  "), ["1-3: pie"]);
});

test("leaves alone what isn't a whole diagram", () => {
  for (const text of [
    "```js\ngraph LR\n```",
    "```\nmermaid\n```",
    "```mermaids\npie\n```",
    "```mermaid\npie", // not closed yet
    "```mermaid\n\n```",
    "- a\n\n  ```mermaid\n  pie\n  ```",
    "> ```mermaid\n> pie\n> ```",
    "---\na: |\n\n  b\n---\ntext",
  ]) {
    assert.deepEqual(diagrams(text), [], text);
  }
});

test("the arrow keys go into a drawn diagram", () => {
  const doc = "a\n```mermaid\npie\n```\nb\n\nc";
  const state = EditorState.create({ doc, extensions: parser });
  ensureSyntaxTree(state, doc.length, 5000);
  const drawn = drawDiagrams(state, [], false);
  const from = (text: string, isDown: boolean) => intoDiagram(state, drawn, doc.indexOf(text), isDown);
  assert.equal(from("a\n", true), doc.indexOf("```mermaid"));
  assert.equal(from("b\n", false), doc.indexOf("```\nb"));
  assert.equal(from("a\n", false), null, "nothing is above");
  assert.equal(from("b\n", true), null);
  assert.equal(intoDiagram(state, drawn, doc.length, true), null, "nothing is under");
  // While its source is shown, there is nothing to go into.
  assert.equal(intoDiagram(state, drawDiagrams(state, [doc.indexOf("pie")], false), 0, true), null);
});

test("while the mouse button is down, nothing is shown or hidden", () => {
  let state = EditorState.create({ doc: "abc def", extensions: [cursor], selection: { anchor: 2 } });
  assert.deepEqual(state.field(cursor).places, [], "it isn't being written");
  state = state.update({ effects: setHeld.of(true) }).state;
  state = state.update({ selection: { anchor: 5 } }).state;
  const { places } = state.field(cursor);
  state = state.update({ changes: { from: 0, insert: "x" } }).state;
  assert.equal(state.field(cursor).places, places);
  state = state.update({ effects: setHeld.of(false) }).state;
  assert.equal(state.field(cursor).isHeld, false);
});
