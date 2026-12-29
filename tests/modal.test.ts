import assert from "node:assert/strict";
import { test } from "node:test";

import { byText, fakeDocument, press } from "./fakeDom.ts";
import { confirmDialog, promptText } from "../src/ui/modal.ts";

test("Enter confirms, but not while Cancel is focused", async () => {
  const confirmed = confirmDialog({ title: "Move to Trash?" });
  press("Enter");
  assert.equal(await confirmed, true);

  const cancelled = confirmDialog({ title: "Move to Trash?" });
  byText("Cancel")!.focus();
  press("Enter");
  assert.equal(await cancelled, false);

  const prompt = promptText({ title: "New note", value: "untitled.md" });
  byText("Cancel")!.focus();
  press("Enter");
  assert.equal(await prompt, null);
});

test("a dialog for something irreversible starts on Cancel", async () => {
  const stray = confirmDialog({ title: "Discard?", confirmLabel: "Discard", danger: true });
  press("Enter");
  assert.equal(await stray, false);

  const meant = confirmDialog({ title: "Discard?", confirmLabel: "Discard", danger: true });
  byText("Discard")!.click();
  assert.equal(await meant, true);
  assert.equal(fakeDocument.body.children.length, 0, "closed");
});
