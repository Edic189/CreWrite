import assert from "node:assert/strict";
import { test } from "node:test";

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";

import { sizeClass } from "../src/ui/lineNumbers.ts";
import { drawNote } from "../src/ui/liveView.ts";
import { noteSyntax, textStart } from "../src/ui/noteSyntax.ts";

const parser = markdown({ base: markdownLanguage, extensions: noteSyntax });

function drawnAs({ isDone, image, name, open }: Record<string, any>): string {
  if (isDone !== undefined) return isDone ? "☑" : "☐";
  if (image) return `<${[image.src, image.alt, image.width, image.height].filter(Boolean).join(" ")}>`;
  return name ?? (open ? "⋯" : "⏎");
}

/** `text` as it is drawn when the cursor is where `|` is, or not in it without one.
 * Boxes of tasks are ☐ and ☑, images are their address. `classes` are those of the parts whose text is `part`. */
function draw(text: string, showMarkup = false) {
  const cursor = text.indexOf("¦");
  const state = EditorState.create({ doc: text.replace("¦", ""), extensions: parser });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const isMissing = (target: string) => target === "Nema";
  const whole = [{ from: 0, to: state.doc.length }];
  const drawn = drawNote(state, whole, cursor < 0 ? [] : [cursor], {
    showMarkup,
    isMissing,
    notePath: () => "a.md",
    onTableMenu() {},
  });

  let shown = "";
  let at = 0;
  const marks: [string, string][] = [];
  const lines: Record<number, string> = {};
  const parts: { from: number; to: number; spec: Record<string, any> }[] = [];
  drawn.between(0, state.doc.length, (from, to, { spec }) => void parts.push({ from, to, spec }));
  parts.sort((a, b) => a.from - b.from);
  for (const { from, to, spec } of parts) {
    if (spec.class && from === to) {
      const { number } = state.doc.lineAt(from);
      lines[number] = `${lines[number] ?? ""} ${spec.class}`.trim();
    } else if (spec.class) marks.push([state.sliceDoc(from, to), spec.class.trim()]);
    else {
      shown += state.sliceDoc(at, Math.max(at, from));
      if (spec.widget) shown += drawnAs(spec.widget);
      at = Math.max(at, to);
    }
  }
  shown += state.sliceDoc(at);
  const classes = (part: string) => marks.filter(([own]) => own === part).map(([, name]) => name);
  return { shown, classes, lines };
}

test("markup is hidden except where the cursor is", () => {
  const text = "**bold** *it* ~~no~~ ==hi== `code` ***both*** \\*star";
  assert.equal(draw(text).shown, "bold it no hi code both *star");
  assert.equal(draw(text, true).shown, text);
  assert.equal(draw("a **bo¦ld** *it*").shown, "a **bold** it");
  assert.equal(draw("a ¦**bold** *it*").shown, "a **bold** it");
  assert.equal(draw("a **bold**¦ *it*").shown, "a **bold** it");
  assert.equal(draw("¦a **bold** *it*").shown, "a bold it");
  assert.equal(draw("**a *b¦* c** `d`").shown, "**a *b* c** d");
});

test("highlights need text next to their marks", () => {
  assert.deepEqual(draw("a ==b c== d").classes("==b c=="), ["cm-highlight"]);
  for (const text of ["a == b == c", "a === b", "===a===", "a ==b", "`==a==`x"]) {
    assert.equal(draw(text).shown, text.replaceAll("`", ""));
  }
});

test("headings", () => {
  const { shown, lines } = draw("# One\n\n## Two ##\ntext\n\nThree\n===\n");
  assert.equal(shown, "One\n\nTwo\ntext\n\nThree\n\n");
  assert.deepEqual(lines, { 1: "cm-first cm-heading cm-h1", 3: "cm-heading cm-h2", 6: "cm-heading cm-h1" });
  assert.equal(draw("# One\n## Two¦").shown, "One\n## Two");
  assert.equal(draw("#one\n").shown, "#one\n", "a tag");
});

test("line numbers have the size of the text beside them", () => {
  const sizes = (name = "") => name.split(" ").filter((c) => /^cm-(heading|h\d|first|properties|property|code-block|row.*|callout-first|hidden-line)$/.test(c)).sort();
  const texts = ["# One\n\n## Two ##\ntext\n\nThree\nand\n===\n\n#tag\n", "One\n---\n> # Two\n> > ### Three\n> text\n\n```\n# no\n```\n\n| a |\n|---|\n| b |\n", "---\na: 1\n---\n# One\n"];
  for (const text of texts) {
    const { lines } = draw(text);
    const state = EditorState.create({ doc: text, extensions: parser });
    ensureSyntaxTree(state, state.doc.length, 5000);
    for (let n = 1; n <= state.doc.lines; n++) {
      assert.deepEqual(sizes(sizeClass(state, state.doc.line(n), textStart(state.doc))), sizes(lines[n]), `line ${n} of ${text}`);
    }
  }
});

test("links", () => {
  assert.equal(draw("[[A]] [[a/B#c|text]] [[A\\|b]] [web](https://x.hr \"t\") <https://y.hr>").shown, "A text b web https://y.hr");
  assert.deepEqual(draw("[[Nema]]").classes("Nema"), ["cm-link cm-missing"]);
  assert.deepEqual(draw("[[Nema#x|y]]").classes("y"), ["cm-link cm-missing"]);
  assert.deepEqual(draw("[[#x]]").classes("#x"), ["cm-link"]);
  assert.deepEqual(draw("see https://x.hr/a_b, ok").classes("https://x.hr/a_b"), ["cm-link"]);
  assert.equal(draw("[[A¦]] [[B]]").shown, "[[A]] B");
  assert.equal(draw("[ ] [text] [a][b]").shown, "[ ] [text] [a][b]");
  assert.deepEqual(draw("a[^1]\n\n[^1]: note").shown, "a1\n\n[^1]: note");
});

test("tags follow the backend's rules", () => {
  const { classes } = draw("#one a#two (#three/a-b) #123 #č1 [#four](x) `#five`");
  const found = ["#one", "#two", "#three/a-b", "#123", "#č1", "#four", "#five"].filter((tag) => classes(tag).includes("cm-tag"));
  assert.deepEqual(found, ["#one", "#three/a-b", "#č1"]);
});

test("lists and tasks", () => {
  const list = "- a\n  - b\n    - c\n  more\n1. d\n- [ ] e\n- [x] f";
  const { shown, classes } = draw(list);
  assert.equal(shown, "- a\n  - b\n    - c\n  more\n1. d\n☐ e\n☑ f");
  assert.deepEqual(classes("-"), ["cm-bullet cm-bullet-0", "cm-bullet cm-bullet-1", "cm-bullet cm-bullet-2"]);
  assert.deepEqual(classes("1. "), ["cm-box cm-item"]);
  assert.equal(draw("- [ ]¦ e").shown, "- [ ] e");
  assert.equal(draw("- [ ] ¦e").shown, "☐ e");
  assert.deepEqual(draw("¦- a").classes("-"), []);
});

test("images", () => {
  assert.equal(draw("a ![x](y%20z.png) b").shown, "a <y%20z.png x> b");
  assert.equal(draw('![x *y*](<y z.png> "t")').shown, "<y z.png x *y*>");
  assert.equal(draw("![[a/y 1.png]] ![[y.PNG|300]] ![[y.jpg|300x20]] ![[y.webp|opis]]").shown,
    "<a/y 1.png a/y 1.png> <y.PNG 300> <y.jpg 300 20> <y.webp opis>");
  assert.equal(draw("![[Note]] ![[Nema|x]]").shown, "Note x", "a note is a link");
  assert.equal(draw("![x][y] ![x]").shown, "![x][y] ![x]");
  assert.equal(draw("a ![x](y.png)¦ b").shown, "a ![x](y.png)<y.png x> b", "as it's written, and under that the image");
  assert.equal(draw("![x](y.png)", true).shown, "![x](y.png)");
});

test("callouts", () => {
  const note = draw("> [!note] Title\n> text\n\n> [!TIP]-\n> a\n> > b\n\n> [x] c");
  assert.equal(note.shown, "> Title\n> text\n\n> Tip\n> a\n> > b\n\n> [x] c");
  assert.deepEqual(note.lines, {
    1: "cm-quote cm-callout cm-callout-note cm-callout-first",
    2: "cm-quote cm-callout cm-callout-note cm-callout-last",
    4: "cm-quote cm-callout cm-callout-good cm-callout-first",
    5: "cm-quote cm-callout cm-callout-good",
    6: "cm-quote cm-inner-quote cm-callout cm-callout-good cm-callout-last",
    8: "cm-quote",
  });
  assert.deepEqual(note.classes("[!note] Title"), ["cm-callout-title"]);
  assert.equal(draw("> [!note]¦ Title").shown, "> [!note] Title");
  assert.equal(draw("> [!note]\n> a¦").shown, "> Note\n> a");
});

test("quotes, code, rules and tables", () => {
  const quote = draw("> a\n> > b\nlazy");
  assert.deepEqual(quote.classes("> "), ["cm-box cm-unseen", "cm-box cm-unseen", "cm-box cm-unseen"]);
  assert.deepEqual(quote.lines, { 1: "cm-quote", 2: "cm-quote", 3: "cm-quote" });
  const code = draw("```js\n**a**\n```\n\n---\n\n| a |\n|--|\n| b |");
  assert.equal(code.shown, "js\n**a**\n\n\n\n\na\n\nb");
  assert.deepEqual(code.lines, {
    1: "cm-code-block cm-code-start",
    2: "cm-code-block",
    3: "cm-code-block cm-code-end",
    5: "cm-rule",
    7: "cm-row cm-row-head",
    8: "cm-row cm-row-rule",
    9: "cm-row",
  });
  assert.deepEqual(draw("| a |\n|--|", true).lines, { 1: "cm-table", 2: "cm-table" });
  const table = draw("| a | **b** |\n|--|:-:|\n| c<br>¦ |  |");
  assert.equal(table.shown, "ab⋯\n\nc⏎");
  assert.deepEqual(table.classes("| **b** |"), ["cm-cell cm-cell-center"]);
  assert.equal(draw("```js\na¦\n```").shown, "```js\na\n```");
});

test("properties", () => {
  const text = '---\ntags: [a, "b c"]\nx: "**y**"\nlist:\n  - d\n\nodd\n---\n# Title\n';
  const { shown, lines, classes } = draw(text);
  assert.equal(shown, '\ntags: a, b c\nx: **y**\nlist:\n  - d\n\nodd\n\nTitle\n');
  assert.deepEqual(lines, {
    1: "cm-properties cm-hidden-line",
    2: "cm-properties cm-property",
    3: "cm-properties cm-property",
    4: "cm-properties cm-property",
    5: "cm-properties cm-property",
    6: "cm-properties cm-property cm-property-other",
    7: "cm-properties cm-property cm-property-other",
    8: "cm-properties cm-hidden-line cm-properties-end",
    9: "cm-heading cm-h1",
  });
  assert.deepEqual([classes("a"), classes("b c"), classes("d")], Array(3).fill(["cm-chip"]));
  assert.deepEqual(classes("tags: "), ["cm-property-name"]);
  assert.equal(draw(text.replace("x:", "x¦:")).shown, shown.replace("x: **y**", 'x: "**y**"'));
  assert.equal(draw(text, true).shown, text);
  const start = (text: string) => textStart(EditorState.create({ doc: text }).doc);
  assert.deepEqual([start("---\na\n...\nb"), start("---\na"), start(" ---\na\n---"), start("---\n---")], [10, 0, 0, 7]);
});

test("everything at once doesn't break on odd text", () => {
  const parts = ["**", "[[", "]]", "- ", "> ", "\n", "  ", "# ", "`", "==", "[x](y)", "- [ ] ", "```", "#t", "|", "1. ", "\t", "a", "---\n"];
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 1500; i++) {
    const text = Array.from({ length: 14 }, () => parts[Math.floor(random() * parts.length)]).join("");
    const at = Math.floor(random() * text.length);
    draw(`${text.slice(0, at)}¦${text.slice(at)}`);
  }
});
