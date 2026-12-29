import assert from "node:assert/strict";
import { test } from "node:test";

import { fakeDocument, press } from "./fakeDom.ts";
import { quickOpen } from "../src/ui/quickOpen.ts";

/** Open the box, type `query`, press `keys`, and tell what came of it. */
function use(query: string, ...keys: string[]) {
  const events: string[] = [];
  const notes = ["x/Prva.md", "Druga.md", "Treća.md"].map((path) => ({
    path,
    name: path.replace(/^x\//, "").replace(/\.md$/, ""),
  }));
  quickOpen({
    notes,
    recent: ["Treća.md"],
    onOpen: (path) => events.push(`open ${path}`),
    onCreate: (name) => events.push(`create ${name}`),
    onCancel: () => events.push("cancel"),
  });
  const input = fakeDocument.activeElement!;
  input.value = query;
  input.fire("input");
  keys.forEach(press);
  return { events, isOpen: fakeDocument.body.children.length > 0 };
}

test("opens the note that is chosen with the keyboard", () => {
  assert.deepEqual(use("", "Enter"), { events: ["open Treća.md"], isOpen: false });
  assert.deepEqual(use("prv", "Enter").events, ["open x/Prva.md"]);
  assert.deepEqual(use("", "ArrowDown", "Enter").events, ["open Druga.md"]);
  assert.deepEqual(use("", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "Enter").events, [
    "open x/Prva.md",
  ]);
  assert.deepEqual(use("prva", "Escape"), { events: ["cancel"], isOpen: false });
  // Nothing is left listening.
  press("Enter");
  press("Escape");
});

test("offers to create a note that doesn't exist", () => {
  assert.deepEqual(use("Nova", "Enter").events, ["create Nova"]);
  assert.deepEqual(use("prv", "ArrowDown", "Enter").events, ["create prv"]);
  // It exists, by name or by path.
  assert.deepEqual(use("prva", "ArrowDown", "Enter").events, ["open x/Prva.md"]);
  assert.deepEqual(use("X/PRVA", "ArrowDown", "Enter").events, ["open x/Prva.md"]);
  assert.deepEqual(use("TREC\u0301A", "ArrowDown", "Enter").events, ["open Treća.md"]);
});
