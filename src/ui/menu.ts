// A menu that pops up at a button, or where something was right-clicked.

interface MenuAction {
  label: string;
  /** Shown at the end of the row, like a keyboard shortcut. */
  hint?: string;
  danger?: boolean;
  run: () => void;
}

/** An action, a line between groups of them, or a line of text. */
export type MenuItem = MenuAction | "line" | { text: string };

/** A button to open the menu under, or a place in the window. */
type Anchor = HTMLElement | { x: number; y: number };

const EDGE = 8;

let closeOpenMenu: (() => void) | null = null;
let openAnchor: Anchor | null = null;

/** Show a menu. If it is already open at that button, close it instead. */
export function openMenu(anchor: Anchor, items: MenuItem[]): void {
  const before = document.activeElement as HTMLElement | null;
  const rows: { row: HTMLElement; choose: () => void }[] = [];
  let selected = -1;
  const select = (index: number) => {
    rows[selected]?.row.classList.remove("selected");
    selected = index;
    rows[selected]?.row.classList.add("selected");
  };
  const onKey = (e: KeyboardEvent) => {
    const { length } = rows;
    if (e.key === "ArrowDown") select((selected + 1) % length);
    else if (e.key === "ArrowUp") select((Math.max(selected, 0) + length - 1) % length);
    else if (e.key === "Enter" && selected >= 0) rows[selected].choose();
    else if (e.key === "Escape" || e.key === "Tab") {
      close();
      before?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation(); // what is under the menu must not act on it
  };
  const popped = pop(anchor, "menu", onKey);
  if (!popped) return;
  const { box: menu, close, show } = popped;
  menu.setAttribute("role", "menu");

  for (const item of items) {
    const row = document.createElement("div");
    if (item === "line") {
      row.className = "menu-line";
    } else if ("text" in item) {
      row.className = "menu-text";
      row.textContent = item.text;
    } else {
      row.className = item.danger ? "menu-item danger" : "menu-item";
      row.setAttribute("role", "menuitem");
      const label = document.createElement("span");
      label.textContent = item.label;
      row.append(label);
      if (item.hint) {
        const hint = document.createElement("span");
        hint.className = "menu-hint";
        hint.textContent = item.hint;
        row.append(hint);
      }
      const index = rows.length;
      const choose = () => {
        close();
        item.run();
      };
      row.addEventListener("click", choose);
      row.addEventListener("pointermove", () => selected !== index && select(index));
      rows.push({ row, choose });
    }
    menu.append(row);
  }

  show();
}

/** Show a few buttons at another one, like colours to choose from. `fill` puts them in the
 * box, and gets what closes it. */
export function openPanel(anchor: HTMLElement, className: string, fill: (close: () => void) => HTMLElement[]): void {
  const buttons: HTMLElement[] = [];
  const popped = pop(anchor, `menu ${className}`, (e) => {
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
  popped.box.append(...buttons);
  popped.show();
  buttons[0]?.focus({ preventScroll: true });
}

/** A box that is there until something else is clicked. Null if the one at `anchor` was
 * open, which is closed now. */
function pop(
  anchor: Anchor,
  className: string,
  onKey: (e: KeyboardEvent) => void,
): { box: HTMLElement; close: () => void; show: () => void } | null {
  const wasOpenHere = closeOpenMenu !== null && openAnchor === anchor;
  closeOpenMenu?.();
  if (wasOpenHere) return null;

  const box = document.createElement("div");
  box.className = className;
  const onPointer = (e: Event) => {
    const target = e.target as Node;
    const isOnButton = "contains" in anchor && anchor.contains(target);
    if (!box.contains(target) && !isOnButton) close();
  };
  const close = () => {
    closeOpenMenu = openAnchor = null;
    box.remove();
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
  return { box, close, show };
}

/** Put the menu at its anchor, but all of it within the window. */
function place(menu: HTMLElement, anchor: Anchor): void {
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
