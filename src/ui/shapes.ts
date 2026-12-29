// The shapes that parts of a diagram can have, as small drawings to choose from.

import { make } from "./controls.ts";
import { openPanel } from "./menu.ts";

export interface Choice<Id extends string = string> {
  id: Id;
  name: string;
  /** On 44 × 28. */
  drawing: string;
}

export const drawingOf = (drawing: string) => `<svg viewBox="0 0 44 28" aria-hidden="true">${drawing}</svg>`;

export function shapeButton(name: string, drawing: string): HTMLButtonElement {
  const el = make("button", "designer-shape");
  el.innerHTML = drawingOf(drawing);
  el.append(make("span", "", name));
  return el;
}

/** Let one be chosen, from a panel at `anchor`. */
export function choices<Id extends string>(
  anchor: HTMLElement,
  list: Choice<Id>[],
  isCurrent: (id: Id) => boolean,
  choose: (id: Id) => void,
): void {
  openPanel(anchor, "designer-shapes designer-shape-panel", (close) =>
    list.map(({ id, name, drawing }) => {
      const el = shapeButton(name, drawing);
      el.setAttribute("aria-pressed", String(isCurrent(id)));
      el.addEventListener("click", () => {
        close();
        choose(id);
      });
      return el;
    }),
  );
}
