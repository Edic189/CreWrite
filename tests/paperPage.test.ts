import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SETTINGS } from "../src/types.ts";
import { exportOptions, paperPage } from "../src/ui/paperPage.ts";

test("paper has the chosen size and margins", () => {
  const page = paperPage({ ...DEFAULT_SETTINGS, exportMargins: "wide" });
  assert.deepEqual([Math.round(page.width), Math.round(page.height), page.left], [595, 842, 92]);
  const turned = paperPage({ ...DEFAULT_SETTINGS, exportLandscape: true });
  assert.deepEqual([Math.round(turned.width), Math.round(turned.height)], [842, 595]);
  assert.ok(paperPage({ ...DEFAULT_SETTINGS, exportPaper: "a5" }).left < paperPage(DEFAULT_SETTINGS).left);
});

test("a page number has room below the text", () => {
  const narrow = { ...DEFAULT_SETTINGS, exportMargins: "narrow" as const };
  assert.ok(paperPage(narrow).bottom > paperPage(narrow).top);
  const { bottom, top } = paperPage({ ...narrow, exportPageNumbers: false });
  assert.equal(bottom, top);
});

test("settings from another version still give paper", () => {
  const strange = { ...DEFAULT_SETTINGS, exportPaper: "b4", exportMargins: "none" } as never;
  assert.deepEqual(paperPage(strange), paperPage(DEFAULT_SETTINGS));
});

test("Word gets fonts by names that it knows", () => {
  const { fonts, combine } = exportOptions({ ...DEFAULT_SETTINGS, editorFontFamily: "Lora", exportCombine: false }, "note", "A.md");
  assert.deepEqual(fonts, { text: "Lora", headings: "Lora", code: "Courier New" });
  assert.ok(combine, "a note is always one file");
});
