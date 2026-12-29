import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type ColorKey, contrast, isHardToRead, OWN_VARIABLES, type OwnColors, ownVariables, readable, readHex,
  shownColor, type ThemeColors,
} from "../src/ui/colors.ts";

const LIGHT: ThemeColors = {
  background: "#ffffff", columns: "#ececef", text: "#18181b", accent: "#a30f38", error: "#8f4700",
  highlight: "#ffe98f", code: "#efeff2",
};
const DARK: ThemeColors = {
  background: "#17171a", columns: "#222226", text: "#ececef", accent: "#f2849f", error: "#f0a35e",
  highlight: "#5b4d28", code: "#26262b",
};
const KEYS: ColorKey[] = ["background", "columns", "text", "headings", "accent", "links", "highlight", "code"];

test("a theme that wasn't changed stays as it is", () => {
  for (const theme of [LIGHT, DARK]) {
    assert.deepEqual(ownVariables(theme, {}), {});
    for (const key of ["background", "columns", "text", "accent", "highlight", "code"] as const) {
      assert.equal(shownColor(key, theme, {}), theme[key]);
    }
    assert.equal(shownColor("headings", theme, {}), theme.text);
    assert.equal(shownColor("links", theme, {}), theme.accent);
  }
});

test("only what depends on a colour changes with it", () => {
  assert.deepEqual(Object.keys(ownVariables(DARK, { headings: "#ff0000" })), ["--heading-color"]);
  assert.deepEqual(ownVariables(DARK, { links: "#66ccff" })["--link"], "#66ccff");
  const accent = ownVariables(DARK, { accent: "#ffcc00" });
  assert.equal(accent["--accent"], "#ffcc00");
  assert.equal(accent["--bg"], undefined);
  assert.ok(!("--text" in ownVariables(LIGHT, { columns: "#20304a" })));
});

test("whatever the background, everything that wasn't chosen can be read", () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const color = () => `#${Math.floor(random() * 0x1000000).toString(16).padStart(6, "0")}`;
  for (let i = 0; i < 3000; i++) {
    const theme = i % 2 ? LIGHT : DARK;
    const own: OwnColors = { background: color() };
    for (const key of ["columns", "highlight", "code", "accent"] as const) if (random() < 0.5) own[key] = color();
    const vars = ownVariables(theme, own);
    const seen = (text: string, on: string, least: number) => {
      const ratio = contrast(vars[text], vars[on]);
      assert.ok(ratio >= least, `${text} on ${on}: ${ratio.toFixed(2)} with ${JSON.stringify(own)}`);
    };
    seen("--text", "--bg", 4.5);
    seen("--text-dim", "--bg", 4.4);
    seen("--error", "--bg", 4.4);
    seen("--columns-text", "--bg-folders", 4.4);
    seen("--columns-dim", "--bg-folders", 4.4);
    seen("--columns-accent", "--bg-folders", 4.4);
    if (own.highlight) seen("--highlight-text", "--highlight", 4.2);
    if (own.code) seen("--code-text", "--code-bg", 4.2);
    if (vars["--accent"]) {
      seen("--accent-contrast", "--accent", 4.2);
      seen("--accent-text", "--bg", 4.4);
      if (!own.accent) seen("--accent", "--bg", 3);
    }
  }
});

test("a light theme with a dark background becomes a dark one, and the other way round", () => {
  assert.equal(ownVariables(LIGHT, { background: "#101820" })["color-scheme"], "dark");
  assert.equal(ownVariables(DARK, { background: "#fdf6e3" })["color-scheme"], "light");
});

test("the names of all the properties are known, to take them away", () => {
  for (const theme of [LIGHT, DARK]) {
    for (const key of KEYS) {
      for (const value of ["#000000", "#ffffff", "#808080"]) {
        for (const name of Object.keys(ownVariables(theme, { [key]: value }))) {
          assert.ok(OWN_VARIABLES.includes(name), name);
        }
      }
    }
  }
});

test("says when a chosen colour is hard to read", () => {
  assert.ok(isHardToRead("text", LIGHT, { text: "#dddddd" }));
  assert.ok(isHardToRead("links", DARK, { links: "#222244" }));
  assert.ok(!isHardToRead("links", DARK, { links: "#66ccff" }));
  assert.ok(!isHardToRead("text", LIGHT, {}));
  assert.ok(!isHardToRead("columns", LIGHT, { columns: "#000000" })); // its text follows
  assert.equal(readable("#ffffff", "#ffffff", 4.5) !== "#ffffff", true);
});

test("reads colours the way people write them", () => {
  assert.equal(readHex("#4FA3ff"), "#4fa3ff");
  assert.equal(readHex(" abc "), "#aabbcc");
  for (const wrong of ["", "#12", "red", "#12345g", "#1234567"]) assert.equal(readHex(wrong), null);
});
