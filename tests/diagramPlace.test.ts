import assert from "node:assert/strict";
import { test } from "node:test";

import { redo, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";

import { diagramAt, DiagramPlace } from "../src/ui/diagramPlace.ts";
import { replaceDoc, resettableHistory } from "../src/ui/docSwap.ts";

class Note {
  state: EditorState;
  constructor(doc: string, anchor = 0) {
    this.state = EditorState.create({ doc, selection: { anchor }, extensions: resettableHistory() });
  }
  dispatch = (spec: TransactionSpec) => void (this.state = this.state.update(spec).state);
  get text() {
    return this.state.doc.toString();
  }
  /** The diagram that starts in this line. */
  place(line: number) {
    return new DiagramPlace(this, diagramAt(this.state, line));
  }
}

const block = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;

test("a diagram is found by the line it starts in", () => {
  const at = (doc: string, line: number) => {
    const { state } = new Note(doc);
    const place = diagramAt(state, line);
    return place && state.sliceDoc(place.from, place.to);
  };
  const doc = `One\n\n${block("flowchart TD\n  A --> B")}\n\nTwo`;
  assert.equal(at(doc, 3), block("flowchart TD\n  A --> B"));
  assert.equal(at(doc, 1), null);
  assert.equal(at(doc, 4), null);
  assert.equal(at(doc, 99), null);
  assert.equal(at("```mermaid\npie", 1), null); // not closed
  assert.equal(at("```mermaids\npie\n```", 1), null);
  assert.equal(at("> ```mermaid\n> pie\n> ```", 1), null);
  assert.equal(at("~~~~ mermaid\n~~~\npie\n~~~~~\nx", 1), "~~~~ mermaid\n~~~\npie\n~~~~~");
});

test("all changes of a diagram are one step to undo", () => {
  const note = new Note(`One\n\n${block("flowchart TD\n  A --> B")}\n\nTwo`);
  const start = note.text;
  note.dispatch({ changes: { from: 3, insert: "!" }, userEvent: "input.type" });
  const typed = note.text;
  const place = note.place(3);
  assert.equal(place.source, "flowchart TD\n  A --> B");
  assert.ok(place.write("flowchart TD\n  A --> B\n  B --> C"));
  assert.ok(place.write("flowchart LR\n  A --> B\n  B --> C"));
  assert.ok(place.write("flowchart LR\n  A --> B2\n  B --> C"));
  place.done();
  note.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
  const last = note.text;
  assert.equal(last, `xOne!\n\n${block("flowchart LR\n  A --> B2\n  B --> C")}\n\nTwo`);
  undo(note);
  assert.equal(note.text, last.slice(1));
  undo(note);
  assert.equal(note.text, typed);
  undo(note);
  assert.equal(note.text, start);
  redo(note);
  redo(note);
  assert.equal(note.text, last.slice(1));
});

test("a new diagram goes where the cursor is, with room around it", () => {
  const source = "flowchart TD\n  A --> B";
  const note = new Note("One\n\nTwo", 4);
  const place = new DiagramPlace(note, null);
  assert.equal(place.source, null);
  assert.ok(place.write(source));
  assert.ok(place.write(`${source}\n  B --> C`));
  assert.equal(note.text, `One\n\n${block(`${source}\n  B --> C`)}\n\nTwo`);
  assert.equal(note.state.doc.lineAt(note.state.selection.main.head).text, ""); // under it
  undo(note);
  assert.equal(note.text, "One\n\nTwo");

  const other = new Note("One\nTwo", 1);
  new DiagramPlace(other, null).write(source);
  assert.equal(other.text, `One\nTwo\n\n${block(source)}\n`);
});

test("a new diagram isn't taken for the same one above it", () => {
  const source = "flowchart TD\n  A --> B";
  const note = new Note(`${block(source)}\n\nTwo`, 5);
  const place = new DiagramPlace(note, null);
  place.write(source);
  place.write("pie ¦");
  assert.equal(note.text, `${block(source)}\n\n${block("pie ¦")}\n\nTwo`);
});

test("the code can't end its block, and what was around the source stays", () => {
  const note = new Note("~~~mermaid {.wide}\npie\n~~~\n");
  const place = note.place(1);
  place.write("pie\n~~~~\n```");
  assert.equal(note.text, "~~~~~mermaid {.wide}\npie\n~~~~\n```\n~~~~~\n");
  assert.equal(note.place(1).source, "pie\n~~~~\n```");
  const other = new Note("");
  new DiagramPlace(other, null).write("mindmap\n```\n  a");
  assert.equal(diagramAt(other.state, 1) && other.place(1).source, "mindmap\n```\n  a");
});

test("a diagram is found again in a note that was changed meanwhile", () => {
  const note = new Note(`One\n\n${block("pie")}\n`);
  const place = note.place(3);
  place.write("pie\n  a: 1");
  replaceDoc(note, `Zero\n\n${note.text}`);
  assert.ok(place.write("pie\n  a: 2"));
  assert.equal(note.text, `Zero\n\nOne\n\n${block("pie\n  a: 2")}\n`);

  // Not one that is only like it.
  replaceDoc(note, `Zero\n\nOne\n\n${block("pie\n  a: 3")}\n`);
  assert.equal(place.write("pie\n  a: 4"), false);
  assert.equal(note.text, `Zero\n\nOne\n\n${block("pie\n  a: 3")}\n`);
});
