import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { DEFAULT_SETTINGS } from "../src/types.ts";
import { FONT_GROUPS, fontChoices, fontLabel, fontStack, fontVariables, ownFamily } from "../src/ui/fonts.ts";

const PACKAGES = new URL("../node_modules/@fontsource-variable/", import.meta.url);
const all = FONT_GROUPS.flatMap(({ fonts }) => fonts);

/** The faces in a package's file that the app keeps: see `latinFonts` in `vite.config.ts`. */
function faces(name: string, file: string): { family: string; url: string; range: string }[] {
  const path = new URL(`${name}/${file}`, PACKAGES);
  if (!existsSync(path)) return [];
  return (readFileSync(path, "utf8").match(/@font-face\s*{[^}]*}/g) ?? [])
    .filter((face) => /-latin(-ext)?-wght-/.test(face))
    .map((face) => ({
      family: /font-family: '([^']+)'/.exec(face)![1],
      url: /url\(([^)]+)\)/.exec(face)![1],
      range: /unicode-range: ([^;]+)/.exec(face)![1],
    }));
}

function covers(ranges: string[], char: string): boolean {
  const code = char.codePointAt(0)!;
  return ranges.join(",").split(",").some((range) => {
    const [from, to] = range.trim().slice(2).split("-").map((hex) => parseInt(hex, 16));
    return code >= from && code <= (to ?? from);
  });
}

test("the fonts to choose from are those that come with the app", () => {
  const slanted: string[] = [];
  const families = readdirSync(PACKAGES).map((name) => {
    const upright = faces(name, "wght.css");
    assert.equal(upright.length, 2, name);
    for (const char of "azAZčćđšžČĆĐŠŽäöüßéñøłőș„“–…€") {
      assert.ok(covers(upright.map(({ range }) => range), char), `${name} ${char}`);
    }
    const italic = faces(name, "wght-italic.css");
    if (italic.length === 0) slanted.push(upright[0].family);
    for (const { family, url } of [...upright, ...italic]) {
      assert.equal(family, upright[0].family);
      assert.ok(existsSync(new URL(`${name}/${url}`, PACKAGES)), url);
    }
    assert.match(readFileSync(new URL(`${name}/LICENSE`, PACKAGES), "utf8"), /SIL Open Font License, Version 1\.1/i, name);
    return upright[0].family;
  });
  assert.deepEqual(families.sort(), all.map(ownFamily).sort());
  // The webview slants these two by itself.
  assert.deepEqual(slanted.sort(), ["Caveat", "Fira Code"].map(ownFamily));
  for (const { fonts } of FONT_GROUPS) assert.deepEqual(fonts, [...fonts].sort((a, b) => a.localeCompare(b)));
});

test("what is set becomes what CSS calls it", () => {
  assert.match(fontStack("Literata"), /^"Literata Variable", ui-serif/);
  assert.equal(fontStack("JetBrains Mono"), '"JetBrains Mono Variable", var(--font-mono)');
  assert.match(fontStack("Charter"), /^"Charter", ui-serif/);
  assert.match(fontStack('a"; color: red\\'), /^"a; color: red", /); // it stays a name
  assert.equal(fontLabel("serif"), "System serif");

  const same = fontVariables(DEFAULT_SETTINGS);
  assert.equal(same["--heading-font"], same["--note-font"]);
  assert.equal(same["--code-font"], "var(--font-mono)");
  const other = fontVariables({ ...DEFAULT_SETTINGS, editorFontFamily: "Inter", headingFontFamily: "Lora" });
  assert.match(other["--note-font"], /^"Inter Variable"/);
  assert.match(other["--heading-font"], /^"Lora Variable"/);
});

test("fonts are found by their name or their kind", () => {
  const titles = (...args: Parameters<typeof fontChoices>) => fontChoices(...args).map(({ title }) => title);
  assert.deepEqual(titles("editorFontFamily", []), ["", "Serif", "Sans-serif", "Monospace", "Handwriting"]);
  assert.deepEqual(titles("codeFontFamily", ["Menlo"]), ["", "Monospace", "Serif", "Sans-serif", "Handwriting", "On this computer"]);
  assert.equal(fontChoices("headingFontFamily", [])[0].fonts[0], "");
  assert.ok(!fontChoices("editorFontFamily", [])[0].fonts.includes(""));

  const found = (query: string) => fontChoices("editorFontFamily", ["Menlo", "Inter", "Charter"], query).flatMap(({ fonts }) => fonts);
  assert.deepEqual(found("  GARAMOND "), ["EB Garamond"]);
  assert.deepEqual(found("source mono"), ["Source Code Pro"]);
  assert.deepEqual(found("inter"), ["Inter"]); // the one that comes with the app
  assert.deepEqual(found("computer"), ["Menlo", "Charter"]);
  assert.deepEqual(found("nothing"), []);
});
