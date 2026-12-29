import assert from "node:assert/strict";
import { test } from "node:test";

import { byText, fakeDocument, newElement, press } from "./fakeDom.ts";
import { openMenu } from "../src/ui/menu.ts";

const isOpen = () => fakeDocument.body.children.length > 0;

function open(anchor: unknown = { x: 10, y: 10 }) {
  const chosen: string[] = [];
  openMenu(anchor as HTMLElement, [
    { text: "Some text" },
    { label: "First", run: () => chosen.push("first") },
    "line",
    { label: "Last", danger: true, run: () => chosen.push("last") },
  ]);
  return chosen;
}

test("an action is chosen with the keyboard or a click", () => {
  for (const [keys, want] of [
    [["ArrowDown", "Enter"], "first"],
    [["ArrowUp", "Enter"], "last"],
    [["ArrowDown", "ArrowDown", "ArrowDown", "Enter"], "first"],
  ] as const) {
    const chosen = open();
    keys.forEach(press);
    assert.deepEqual([chosen, isOpen()], [[want], false]);
  }
  const chosen = open();
  byText("Last")!.click();
  assert.deepEqual([chosen, isOpen()], [["last"], false]);
  press("Enter"); // nothing is left listening
  assert.equal(chosen.length, 1);
});

test("closes without choosing", () => {
  const field = newElement();
  field.focus();
  const chosen = open();
  press("Enter"); // nothing is selected yet
  assert.ok(isOpen());
  press("Escape");
  assert.ok(!isOpen() && fakeDocument.activeElement === field);

  open();
  byText("Some text")!.fire("pointerdown");
  assert.ok(isOpen());
  fakeDocument.fire("pointerdown");
  assert.ok(!isOpen());
  assert.deepEqual(chosen, []);
});

test("a row can open more of them", () => {
  const chosen: string[] = [];
  const item = (label: string) => ({ label, run: () => chosen.push(label) });
  const open = () => openMenu({ x: 10, y: 10 }, [item("Paste"), { label: "Insert", items: [item("Diagram"), { label: "More", items: [item("Table")] }] }]);
  const count = () => fakeDocument.body.children.length;

  open();
  ["ArrowDown", "ArrowRight"].forEach(press); // nothing to open there
  assert.equal(count(), 1);
  ["ArrowDown", "ArrowRight"].forEach(press);
  assert.equal(count(), 2);
  press("ArrowLeft");
  assert.equal(count(), 1);
  ["Enter", "Enter"].forEach(press);
  assert.deepEqual([chosen, isOpen()], [["Diagram"], false]);

  open();
  ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowRight"].forEach(press);
  assert.equal(count(), 3);
  press("ArrowLeft");
  press("ArrowUp");
  press("Enter");
  assert.deepEqual([chosen, isOpen()], [["Diagram", "Diagram"], false]);

  open();
  byText("Insert")!.click();
  assert.equal(count(), 2);
  byText("Diagram")!.fire("pointerdown"); // it is a part of the menu
  byText("Diagram")!.click();
  assert.deepEqual([chosen.length, isOpen()], [3, false]);

  open();
  byText("Insert")!.click();
  fakeDocument.fire("pointerdown");
  assert.ok(!isOpen());
});

test("a second click on its button closes it", () => {
  const button = newElement();
  open(button);
  assert.equal(button.attributes.get("aria-expanded"), "true");
  open(button);
  assert.ok(!isOpen());
  assert.equal(button.attributes.get("aria-expanded"), "false");
  // Another menu takes the place of the first.
  open(button);
  open();
  assert.equal(fakeDocument.body.children.length, 1);
  press("Escape");
});
