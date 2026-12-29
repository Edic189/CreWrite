// A menu that pops up at a button, or where something was right-clicked.

import { iconSvg } from "./icons.ts";
import { isPhone } from "./phone.ts";

interface MenuAction {
  label: string;
  /** Shown at the end of the row, like a keyboard shortcut. */
  hint?: string;
  danger?: boolean;
  /** One of several that can be on. */
  isOn?: boolean;
  run: () => void;
}

/** A row that opens more of them beside it. */
interface Submenu {
  label: string;
  items: MenuItem[];
}

/** An action, more of them, a line between groups, or a line of text. */
export type MenuItem = MenuAction | Submenu | "line" | { text: string };

/** The groups that have something in them, with lines in between. */
export function inGroups(groups: MenuItem[][]): MenuItem[] {
  return groups.filter((group) => group.length > 0).flatMap((group, i) => (i > 0 ? ["line" as const, ...group] : group));
}

/** A button to open the menu under, or a place in the window. */
type Anchor = HTMLElement | { x: number; y: number };

const EDGE = 8;
/** How long the pointer has to be on a row for its submenu to open (ms). */
const OPENING = 60;
/** The same while another one is open: the way to that one can go over other rows. */
const LEAVING = 260;

let closeOpenMenu: (() => void) | null = null;
let openAnchor: Anchor | null = null;

/** A menu, or one that was opened from it. */
interface Level {
  box: HTMLElement;
  rows: { el: HTMLElement; item: MenuAction | Submenu }[];
  /** The chosen row, or -1. */
  selected: number;
}

/** Close the menu that is open. False if there is none. */
export function closeMenu(): boolean {
  if (!closeOpenMenu) return false;
  closeOpenMenu();
  return true;
}

/** Show a menu. If it is already open at that button, close it instead. */
export function openMenu(anchor: Anchor, items: MenuItem[]): void {
  const before = document.activeElement as HTMLElement | null;
  /** The menu, its submenu that is open, the one of that… */
  const levels: Level[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const select = (level: Level, index: number) => {
    level.rows[level.selected]?.el.classList.remove("selected");
    level.selected = index;
    level.rows[index]?.el.classList.add("selected");
  };
  const closeBelow = (depth: number) => {
    clearTimeout(timer);
    for (const { box } of levels.splice(depth + 1)) popped?.remove(box);
    const { rows, selected } = levels[depth];
    if (rows[selected] && "items" in rows[selected].item) rows[selected].el.setAttribute("aria-expanded", "false");
  };
  /** Show what the chosen row has, if it isn't an action. */
  const openBelow = (depth: number): Level | null => {
    closeBelow(depth);
    const { rows, selected } = levels[depth];
    const row = rows[selected];
    if (!row || !("items" in row.item)) return null;
    const next = draw(row.item.items, depth + 1);
    row.el.setAttribute("aria-expanded", "true");
    popped!.add(next.box, row.el);
    levels.push(next);
    return next;
  };
  const choose = (depth: number, index: number, isByKey: boolean) => {
    const { item } = levels[depth].rows[index];
    select(levels[depth], index);
    if ("items" in item) {
      const next = openBelow(depth)!;
      if (isByKey) select(next, 0);
      return;
    }
    popped!.close();
    item.run();
  };

  const onKey = (e: KeyboardEvent) => {
    // The one that something is chosen in. A submenu can be open only to be seen.
    let depth = levels.length - 1;
    while (depth > 0 && levels[depth].selected < 0) depth--;
    const level = levels[depth];
    const { rows, selected } = level;
    const go = (index: number) => {
      closeBelow(depth);
      select(level, index);
    };
    if (e.key === "ArrowDown") go((selected + 1) % rows.length);
    else if (e.key === "ArrowUp") go((Math.max(selected, 0) + rows.length - 1) % rows.length);
    else if (e.key === "ArrowRight" && rows[selected] && "items" in rows[selected].item) choose(depth, selected, true);
    else if (e.key === "ArrowLeft" && depth > 0) closeBelow(depth - 1);
    else if (e.key === "Enter" && selected >= 0) choose(depth, selected, true);
    else if (e.key === "Escape" || e.key === "Tab") {
      popped!.close();
      if (document.activeElement !== before) before?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation(); // what is under the menu must not act on it
  };

  const draw = (items: MenuItem[], depth: number): Level => {
    const level: Level = { box: document.createElement("div"), rows: [], selected: -1 };
    const hasChecks = items.some((item) => typeof item === "object" && "isOn" in item && item.isOn !== undefined);
    level.box.className = hasChecks ? "menu menu-checks" : "menu";
    level.box.setAttribute("role", "menu");
    level.box.addEventListener("mousedown", (e) => e.preventDefault()); // the cursor stays in the text
    for (const item of items) {
      const row = document.createElement("div");
      level.box.append(row);
      if (item === "line") {
        row.className = "menu-line";
        continue;
      }
      if ("text" in item) {
        row.className = "menu-text";
        row.textContent = item.text;
        continue;
      }
      const isSubmenu = "items" in item;
      row.className = !isSubmenu && item.danger ? "menu-item danger" : "menu-item";
      row.setAttribute("role", "menuitem");
      if (!isSubmenu && item.isOn !== undefined) {
        row.classList.add("menu-check");
        row.setAttribute("role", "menuitemcheckbox");
        row.setAttribute("aria-checked", String(item.isOn));
      }
      const label = document.createElement("span");
      label.textContent = item.label;
      row.append(label);
      if (isSubmenu || item.hint) {
        const end = document.createElement("span");
        end.className = isSubmenu ? "menu-more" : item.hint === "✓" ? "menu-hint menu-tick" : "menu-hint";
        if (isSubmenu) end.innerHTML = iconSvg("forward");
        else end.textContent = item.hint!;
        row.append(end);
      }
      if (isSubmenu) row.setAttribute("aria-haspopup", "menu");
      const index = level.rows.length;
      row.addEventListener("click", () => choose(depth, index, false));
      row.addEventListener("pointermove", () => {
        // It got here from the row that this submenu is of, maybe over others.
        const above = levels[depth - 1];
        const own = above?.rows.findIndex(({ item }) => "items" in item && item.items === items);
        if (above && above.selected !== own) {
          select(above, own);
          clearTimeout(timer);
        }
        if (level.selected === index) return;
        select(level, index);
        const isOther = levels.length > depth + 1;
        clearTimeout(timer);
        if (isSubmenu || isOther) timer = setTimeout(() => openBelow(depth), isOther ? LEAVING : OPENING);
      });
      level.rows.push({ el: row, item });
    }
    return level;
  };

  const first = draw(items, 0);
  const popped = pop(anchor, first.box, onKey, () => clearTimeout(timer));
  if (!popped) return;
  levels.push(first);
  popped.show();
}

/** Show a few buttons at another one, like colours to choose from. `fill` puts them in the
 * box, and gets what closes it. */
export function openPanel(anchor: HTMLElement, className: string, fill: (close: () => void) => HTMLElement[]): void {
  const buttons: HTMLElement[] = [];
  const box = document.createElement("div");
  box.className = `menu ${className}`;
  const popped = pop(anchor, box, (e) => {
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      popped?.close();
      anchor.focus();
    } else if (e.key === "ArrowRight" || e.key === "ArrowDown") buttons[(at + 1) % buttons.length]?.focus();
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") buttons[(at + buttons.length - 1) % buttons.length]?.focus();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  if (!popped) return;
  buttons.push(...fill(popped.close));
  box.append(...buttons);
  popped.show();
  buttons[0]?.focus({ preventScroll: true });
}

interface Popped {
  show: () => void;
  /** Show another box beside a row of this one. */
  add: (box: HTMLElement, row: HTMLElement) => void;
  remove: (box: HTMLElement) => void;
  close: () => void;
}

/** Have `box` there until something else is clicked. Null if the one at `anchor` was open,
 * which is closed now. */
export function pop(anchor: Anchor, box: HTMLElement, onKey: (e: KeyboardEvent) => void, onClose = () => {}): Popped | null {
  const wasOpenHere = closeOpenMenu !== null && openAnchor === anchor;
  closeOpenMenu?.();
  if (wasOpenHere) return null;

  const boxes = new Set([box]);
  const onPointer = (e: Event) => {
    const target = e.target as Node;
    const isOnButton = "contains" in anchor && anchor.contains(target);
    if (![...boxes].some((box) => box.contains(target)) && !isOnButton) close();
  };
  const close = () => {
    closeOpenMenu = openAnchor = null;
    onClose();
    for (const box of boxes) box.remove();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPointer, true);
    window.removeEventListener("blur", close);
    window.removeEventListener("resize", close);
    if ("setAttribute" in anchor) anchor.setAttribute("aria-expanded", "false");
  };
  const show = () => {
    document.body.append(box);
    place(box, anchor);
    if ("setAttribute" in anchor) anchor.setAttribute("aria-expanded", "true");
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    closeOpenMenu = close;
    openAnchor = anchor;
  };
  const add = (other: HTMLElement, row: HTMLElement) => {
    boxes.add(other);
    document.body.append(other);
    placeBeside(other, row);
  };
  const remove = (other: HTMLElement) => {
    boxes.delete(other);
    other.remove();
  };
  return { show, add, remove, close };
}

/** Put a submenu beside the row that opened it, with its first row at the same height. */
function placeBeside(menu: HTMLElement, row: HTMLElement): void {
  if (isPhone()) return; // it covers the first one
  const { width, height } = menu.getBoundingClientRect();
  const { left, right, top } = row.getBoundingClientRect();
  const isOnLeft = right + width > window.innerWidth - EDGE && left - width > EDGE;
  menu.style.left = `${Math.max(EDGE, isOnLeft ? left - width : Math.min(right, window.innerWidth - width - EDGE))}px`;
  menu.style.top = `${Math.max(EDGE, Math.min(top - 6, window.innerHeight - height - EDGE))}px`;
}

/** Put the menu at its anchor, but all of it within the window. */
function place(menu: HTMLElement, anchor: Anchor): void {
  if (isPhone()) return; // all of them are at the bottom of the screen (see the styles)
  const { width, height } = menu.getBoundingClientRect();
  let left: number;
  let top: number;
  if ("getBoundingClientRect" in anchor) {
    const button = anchor.getBoundingClientRect();
    const isOnRight = button.left + width > window.innerWidth - EDGE;
    left = isOnRight ? button.right - width : button.left;
    const isAtBottom = button.bottom + 4 + height > window.innerHeight - EDGE;
    top = isAtBottom ? button.top - 4 - height : button.bottom + 4;
  } else {
    left = Math.min(anchor.x, window.innerWidth - width - EDGE);
    top = Math.min(anchor.y, window.innerHeight - height - EDGE);
  }
  menu.style.left = `${Math.max(EDGE, left)}px`;
  menu.style.top = `${Math.max(EDGE, top)}px`;
}
