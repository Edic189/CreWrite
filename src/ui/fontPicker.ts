// A list of fonts to choose from, each written in its own letters. It opens at a button,
// and has a field to search in it.

import { type Control, make } from "./controls.ts";
import { type FontKey, fontChoices, fontLabel, fontStack } from "./fonts.ts";
import { iconSvg } from "./icons.ts";
import { pop } from "./menu.ts";
import { device } from "./platform.ts";

const HEIGHT = 420;
const MIN_HEIGHT = 240;
/** How long a font has to be chosen in the list to be tried out (ms). */
const TRYING = 70;

export interface FontUse {
  key: FontKey;
  /** What the setting is called. */
  label: string;
  /** The fonts of this computer. */
  installed: () => Promise<string[]>;
  /** Show how a font would look, or with null what is set. */
  onTry: (font: string | null) => void;
}

export function fontButton(use: FontUse, onChange: (font: string) => void): Control<string> {
  const name = make("span", "font-name");
  const button = make("button", "font-button", name);
  button.type = "button";
  button.insertAdjacentHTML("beforeend", iconSvg("down"));
  button.setAttribute("aria-haspopup", "listbox");
  let value = "";
  button.addEventListener("click", () => openFonts(button, use, value, onChange));
  return {
    el: button,
    set: (font) => {
      value = font;
      name.textContent = fontLabel(font);
      name.style.fontFamily = fontStack(font);
      button.setAttribute("aria-label", `${use.label}: ${fontLabel(font)}`);
    },
    enable: (enabled) => (button.disabled = !enabled),
  };
}

let lists = 0;

function openFonts(button: HTMLElement, use: FontUse, value: string, onChange: (font: string) => void): void {
  const search = make("input", "search-field");
  search.type = "search";
  search.placeholder = "Find a font";
  search.spellcheck = false;
  const list = make("div", "font-list");
  list.id = `fonts-${lists++}`;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", use.label);
  search.setAttribute("role", "combobox");
  search.setAttribute("aria-expanded", "true");
  search.setAttribute("aria-controls", list.id);
  search.setAttribute("aria-label", "Find a font");
  const box = make("div", "menu font-picker", search, list);

  let installed: string[] | null = null;
  let rows: { el: HTMLElement; font: string }[] = [];
  let chosen = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // A font is read from its file when it is first seen: there can be hundreds.
  const seen = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      (target as HTMLElement).style.fontFamily = fontStack(rows.find(({ el }) => el === target)?.font ?? "sans");
      seen.unobserve(target);
    }
  }, { root: list, rootMargin: "80px" });

  const choose = (index: number, isTried = true) => {
    rows[chosen]?.el.classList.remove("selected");
    chosen = index;
    const row = rows[index];
    row?.el.classList.add("selected");
    if (row) search.setAttribute("aria-activedescendant", row.el.id);
    else search.removeAttribute("aria-activedescendant");
    clearTimeout(timer);
    if (row && isTried) timer = setTimeout(() => use.onTry(row.font), TRYING);
  };
  const take = (font: string) => {
    popped?.close();
    button.focus();
    onChange(font);
  };

  const draw = () => {
    const query = search.value.trim();
    const groups = fontChoices(use.key, installed ?? [], query);
    // Where the installed ones aren't known, one can be used by its name.
    if (query && installed?.length === 0 && !groups.some(({ fonts }) => fonts.some((font) => font.toLowerCase() === query.toLowerCase()))) {
      groups.push({ title: `On this ${device}`, fonts: [query] });
    }
    seen.disconnect();
    rows = [];
    const content = groups.flatMap(({ title, fonts }) => {
      const group = make("div", "font-group");
      group.setAttribute("role", "group");
      if (title) {
        group.append(make("div", "menu-text", title));
        group.setAttribute("aria-label", title);
      }
      for (const font of fonts) {
        const el = make("div", "menu-item", fontLabel(font));
        el.id = `${list.id}-${rows.length}`;
        el.setAttribute("role", "option");
        el.setAttribute("aria-selected", String(font === value));
        const index = rows.length;
        el.addEventListener("pointermove", () => chosen !== index && choose(index));
        el.addEventListener("click", () => take(font));
        rows.push({ el, font });
        group.append(el);
      }
      return group;
    });
    if (rows.length === 0) content.push(make("div", "menu-text", installed ? "No font has this name." : "Looking…"));
    list.replaceChildren(...content);
    for (const { el } of rows) seen.observe(el);
    choose(query ? (rows.length ? 0 : -1) : rows.findIndex(({ font }) => font === value), query !== "");
    rows[chosen]?.el.scrollIntoView({ block: query ? "nearest" : "center" });
  };

  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step !== undefined) {
      const isAround = Math.abs(step) === 1;
      const next = chosen + step;
      choose(isAround ? (next + rows.length) % rows.length : Math.max(0, Math.min(rows.length - 1, next)));
      rows[chosen]?.el.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      if (rows[chosen]) take(rows[chosen].font);
    } else if (e.key === "Escape" || e.key === "Tab") {
      popped?.close();
      button.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const popped = pop(button, box, onKey, () => {
    clearTimeout(timer);
    seen.disconnect();
    use.onTry(null);
  });
  if (!popped) return;

  // The list is under the button as long as that leaves enough of it, or it would be over
  // the text that the fonts are tried out on.
  const { top, bottom } = button.getBoundingClientRect();
  const below = window.innerHeight - bottom - 12;
  box.style.height = `${Math.min(HEIGHT, below >= MIN_HEIGHT ? below : Math.max(MIN_HEIGHT, top - 12))}px`;
  popped.show();
  draw();
  search.focus({ preventScroll: true });
  search.addEventListener("input", draw);
  void use.installed().then((fonts) => {
    installed = fonts;
    if (!box.isConnected) return;
    // Those are at the end, so what is seen now stays where it is.
    const { scrollTop } = list;
    const font = rows[chosen]?.font;
    draw();
    if (search.value.trim()) return;
    const isListed = rows.findIndex((row) => row.font === font);
    if (font !== undefined && isListed >= 0) {
      choose(isListed, false);
      list.scrollTop = scrollTop;
    }
  });
}
