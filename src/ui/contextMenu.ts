// Right clicks. What has a menu of its own opens it itself, and marks the event as handled.
// The rest is here: fields with text, and text that is only to be read. Elsewhere the menu
// of the webview would open, which can only reload the app.

import { paste, take } from "./clipboard";
import { type MenuItem, openMenu } from "./menu";
import { isTouch } from "./phone";
import { keys } from "./platform";

/** Have right clicks open the menus of the app. With Shift it's still the system's, which
 * also knows how a word is spelled. */
export function bindContextMenus(): void {
  window.addEventListener("contextmenu", (e) => e.shiftKey && e.stopImmediatePropagation(), true);
  document.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented || (isTouch(e) && isForText(e.target as Element))) return;
    e.preventDefault();
    if (!(e.target instanceof Element) || e.target.closest(".menu")) return;
    const field = e.target.closest<HTMLElement>("input, textarea, [contenteditable=true]");
    const items = field ? fieldItems(field) : selectedText(e.target) ? [copyItem()] : [];
    if (items.length > 0) openMenu({ x: e.clientX, y: e.clientY }, items);
  });
}

/** Whether text can be selected there with a finger. */
const isForText = (target: Element) => target.closest("input, textarea, [contenteditable=true], .note-scroll, .history-page") !== null;

/** The selected text, if `target` has some of it. */
export function selectedText(target: Element): string {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.containsNode(target, true)) return "";
  return selection.toString().trim();
}

export const copyItem = (): MenuItem => ({ label: "Copy", hint: keys("C"), run: () => take("copy") });

export function fieldItems(field: HTMLElement): MenuItem[] {
  const isInput = field instanceof HTMLInputElement;
  if (isInput && !/^(text|search|number|email|url)$/.test(field.type)) return [];
  const isText = isInput || field instanceof HTMLTextAreaElement;
  const { selectionStart, selectionEnd } = isText ? field : { selectionStart: null, selectionEnd: null };
  // Fields for numbers don't say what is selected in them.
  const isSelected = isText ? selectionStart === null || selectionStart !== selectionEnd : selectedText(field) !== "";
  const isFixed = isText && (field.readOnly || field.disabled);
  const item = (label: string, key: string, run: () => void): MenuItem => ({
    label,
    hint: keys(key),
    run: () => {
      if (document.activeElement !== field) field.focus();
      run();
    },
  });
  return [
    ...(isSelected && !isFixed ? [item("Cut", "X", () => take("cut"))] : []),
    ...(isSelected ? [item("Copy", "C", () => take("copy"))] : []),
    ...(isFixed ? [] : [item("Paste", "V", () => void paste())]),
    item("Select all", "A", () => document.execCommand("selectAll")),
  ];
}
