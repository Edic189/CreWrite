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
  const wasOpenHere = closeOpenMenu !== null && openAnchor === anchor;
  closeOpenMenu?.();
  if (wasOpenHere) return;

  const before = document.activeElement as HTMLElement | null;
  const menu = document.createElement("div");
  menu.className = "menu";
  menu.setAttribute("role", "menu");
  const rows: { row: HTMLElement; choose: () => void }[] = [];
  let selected = -1;

  const close = () => {
    closeOpenMenu = openAnchor = null;
    menu.remove();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointerdown", onPointer, true);
    window.removeEventListener("blur", close);
    window.removeEventListener("resize", close);
    if ("setAttribute" in anchor) anchor.setAttribute("aria-expanded", "false");
  };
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
  const onPointer = (e: Event) => {
    const target = e.target as Node;
    const isOnButton = "contains" in anchor && anchor.contains(target);
    if (!menu.contains(target) && !isOnButton) close();
  };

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

  document.body.append(menu);
  place(menu, anchor);
  if ("setAttribute" in anchor) anchor.setAttribute("aria-expanded", "true");
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onPointer, true);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
  closeOpenMenu = close;
  openAnchor = anchor;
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
