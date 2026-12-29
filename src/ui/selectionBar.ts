// A bar above the selected text, with what can be done to it.

import { type EditorState, type Extension, StateField } from "@codemirror/state";
import { type Command, EditorView, showTooltip, type Tooltip, type TooltipView } from "@codemirror/view";

import { isInText, kindAt, type LineKind, markupAround, setKind } from "./blocks.ts";
import { iconSvg } from "./icons.ts";
import { type MenuItem, openMenu } from "./menu.ts";
import { keys } from "./platform.ts";
import { toggleWrap } from "./toggleWrap.ts";

interface Button {
  title: string;
  /** Its shortcut. */
  key?: string;
  /** A letter that looks like what it does, or an icon. */
  html: string;
  /** The name of the markup in the syntax tree. */
  markup: string;
  run: Command;
}

const buttons = (link: Command): Button[] => [
  { title: "Bold", key: "B", html: "<b>B</b>", markup: "StrongEmphasis", run: toggleWrap("**") },
  { title: "Italic", key: "I", html: "<i>I</i>", markup: "Emphasis", run: toggleWrap("*") },
  { title: "Strikethrough", html: "<s>S</s>", markup: "Strikethrough", run: toggleWrap("~~") },
  { title: "Highlight", html: "<mark>A</mark>", markup: "Highlight", run: toggleWrap("==") },
  { title: "Code", html: iconSvg("code"), markup: "InlineCode", run: toggleWrap("`") },
  { title: "Link", key: "K", html: iconSvg("link"), markup: "Link", run: link },
];

const labels = new Map<LineKind, string>([
  ["text", "Text"],
  ["h1", "Heading 1"],
  ["h2", "Heading 2"],
  ["h3", "Heading 3"],
  ["bullet", "Bulleted list"],
  ["number", "Numbered list"],
  ["task", "Task"],
  ["quote", "Quote"],
]);

function button(title: string, html: string, run: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.title = title;
  element.setAttribute("aria-label", title);
  element.innerHTML = html;
  element.tabIndex = -1;
  element.addEventListener("click", run);
  return element;
}

function createBar(view: EditorView, link: Command): TooltipView {
  const dom = document.createElement("div");
  dom.className = "cm-selection-bar";
  dom.setAttribute("role", "toolbar");
  dom.addEventListener("mousedown", (e) => e.preventDefault()); // the text stays selected
  const all = buttons(link).map((own) => ({ own, element: button(own.key ? `${own.title} (${keys(own.key)})` : own.title, own.html, () => own.run(view)) }));
  const kinds = button("Kind of text", `<span>Text</span>${iconSvg("down")}`, () => openMenu(kinds, kindItems(view)));
  dom.append(...all.map(({ element }) => element), kinds);

  const show = (state: EditorState) => {
    const around = markupAround(state);
    for (const { own, element } of all) element.setAttribute("aria-pressed", String(around.has(own.markup)));
    const { from } = state.selection.main;
    kinds.hidden = !isInText(state, from);
    kinds.firstElementChild!.textContent = labels.get(kindAt(state, from)) ?? "Text";
  };
  show(view.state);
  return { dom, offset: { x: 0, y: 6 }, update: ({ state, docChanged, selectionSet }) => void ((docChanged || selectionSet) && show(state)) };
}

/** What the selected lines can be made, or that of the cursor. */
export function kindItems(view: EditorView): MenuItem[] {
  const current = kindAt(view.state, view.state.selection.main.from);
  const items = [...labels].map(([kind, label]): MenuItem => ({
    label,
    ...(kind === current ? { hint: "✓" } : {}),
    run: () => apply(view, kind),
  }));
  return [...items.slice(0, 4), "line", ...items.slice(4)];
}

/** The marks that can be put around the selected text, or taken away. */
export function markItems(view: EditorView, before: () => void): MenuItem[] {
  const around = markupAround(view.state);
  return buttons(() => false)
    .filter(({ markup }) => markup !== "Link")
    .map(({ title, key, markup, run }) => ({
      label: title,
      hint: around.has(markup) ? "✓" : key && keys(key),
      run: () => {
        before();
        run(view);
      },
    }));
}

function apply(view: EditorView, kind: LineKind): void {
  const spec = setKind(view.state, kind);
  if (spec) view.dispatch(spec, { userEvent: "input", scrollIntoView: true });
  view.focus();
}

/** Whether what is selected is text that the bar can do something to. */
function isForBar(state: EditorState): boolean {
  const { from, to, empty } = state.selection.main;
  if (empty || !state.sliceDoc(from, to).trim()) return false;
  const isText = (at: number) => isInText(state, at) || markupAround(state).has("InlineCode") || isInCell(state);
  return isText(from) && isText(to);
}

export function isInCell(state: EditorState): boolean {
  const names = markupAround(state);
  return names.has("TableCell") || (names.has("Table") && !state.sliceDoc(state.selection.main.from, state.selection.main.to).includes("|"));
}

export function selectionBar(link: Command): Extension {
  const create = (view: EditorView) => createBar(view, link);
  const field = StateField.define<Tooltip | null>({
    create: () => null,
    update(bar, tr) {
      if (!tr.docChanged && !tr.selection) return bar;
      // Only for what was selected by hand, not by a search or by going to a cell.
      const isWanted = tr.isUserEvent("select") || (bar !== null && tr.docChanged);
      if (!isWanted || !isForBar(tr.state)) return null;
      // It stays where it is when marks are put around the text, or its buttons would
      // move from under the pointer.
      const pos = bar && tr.docChanged ? tr.changes.mapPos(bar.pos, -1) : tr.state.selection.main.from;
      return bar?.pos === pos ? bar : { pos, above: true, create };
    },
    provide: (bar) => showTooltip.from(bar),
  });
  const whileSelecting = EditorView.domEventHandlers({
    mousedown: (_event, view) => {
      view.dom.classList.add("cm-selecting");
      window.addEventListener("mouseup", () => view.dom.classList.remove("cm-selecting"), { once: true, capture: true });
    },
  });
  return [field, whileSelecting];
}
