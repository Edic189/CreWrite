import assert from "node:assert/strict";
import { test } from "node:test";

import { splitRules } from "../src/ui/cssRules.ts";

test("rules are taken as they are written", () => {
  const css = `@import "a;b.css"; /* { */ :root, [data-theme="light"] { --bg: #fff; }
.a::before{content:"}{";border:solid var(--x);border-width:0 2px}`;
  assert.deepEqual(splitRules(css), [
    { selector: ':root, [data-theme="light"]', text: ':root, [data-theme="light"] { --bg: #fff; }' },
    { selector: ".a::before", text: '.a::before {content:"}{";border:solid var(--x);border-width:0 2px}' },
  ]);
});

test("rules that start with @ are left out, with what is in them", () => {
  const css = "@media print{.a{color:red}.b{color:blue}}.c{color:green}@font-face{font-family:X;src:url(x)}";
  assert.deepEqual(splitRules(css).map(({ selector }) => selector), [".c"]);
});

test("a stylesheet that is cut off has the rules before that", () => {
  assert.deepEqual(splitRules(".a{color:red} .b{color").map(({ selector }) => selector), [".a"]);
  assert.deepEqual(splitRules(""), []);
});
