// A row of buttons above the keyboard of a phone, for what is hard to type there or done
// with ⌘ elsewhere. It can be scrolled sideways.

import { redo, undo } from "@codemirror/commands";
import type { Command, EditorView } from "@codemirror/view";

import { isInText, setKind } from "./blocks.ts";
import { make } from "./controls.ts";
import { iconSvg } from "./icons.ts";
import { inGroups, openMenu } from "./menu.ts";
import { isInCell, kindItems } from "./selectionBar.ts";
import { insertEntries, insertEntry } from "./slashMenu.ts";
import { toggleWrap } from "./toggleWrap.ts";

export interface FormatBarActions {
  link: Command;
  pickImages: () => void;
  design: () => void;
}

export function formatBar(view: EditorView, { link, pickImages, design }: FormatBarActions): HTMLElement {
  const bar = make("div", "format-bar");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Formatting");
  // The cursor, and with it the keyboard, stays where it is.
  bar.addEventListener("mousedown", (e) => e.preventDefault());

  const button = (name: string, html: string, run: (button: HTMLElement) => void) => {
    const el = make("button", "");
    el.type = "button";
    el.tabIndex = -1;
    el.setAttribute("aria-label", name);
    el.innerHTML = html;
    el.addEventListener("click", () => run(el));
    bar.append(el);
  };
  const command = (name: string, html: string, run: Command) => button(name, html, () => void run(view));

  button("Insert", iconSvg("plus"), (el) => {
    const { state } = view;
    const isText = isInText(state, state.selection.main.head) || isInCell(state);
    const groups = insertEntries(state, isText, pickImages, design);
    const items = groups.map((entries) => entries.map((entry) => ({ label: entry.label, run: () => insertEntry(view, entry) })));
    openMenu(el, inGroups(items));
  });
  button("Kind of text", "Aa", (el) => openMenu(el, kindItems(view)));
  command("Task", iconSvg("task"), ({ state, dispatch }) => {
    const spec = setKind(state, "task");
    if (spec) dispatch(state.update(spec, { userEvent: "input", scrollIntoView: true }));
    return spec !== null;
  });
  command("Bold", "<b>B</b>", toggleWrap("**"));
  command("Italic", "<i>I</i>", toggleWrap("*"));
  command("Highlight", "<mark>A</mark>", toggleWrap("=="));
  command("Link", iconSvg("link"), link);
  command("Code", iconSvg("code"), toggleWrap("`"));
  command("Undo", iconSvg("undo"), undo);
  command("Redo", iconSvg("redo"), redo);
  return bar;
}
