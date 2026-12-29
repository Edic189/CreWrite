// Just enough DOM for the dialogs and the file tree: elements, focus and events
// that bubble. Import it before the module under test.

import { registerHooks } from "node:module";

// Vite turns icon files into strings; Node needs to be told how.
registerHooks({
  load: (url, context, next) =>
    url.includes(".svg") ? { format: "module", source: "export default ''", shortCircuit: true } : next(url, context),
});

class FakeElement {
  parent: FakeElement | null = null;
  children: FakeElement[] = [];
  className = "";
  textContent = "";
  innerHTML = "";
  value = "";
  classList = { add() {}, remove() {}, toggle() {} };
  onclick: ((e: unknown) => void) | null = null;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  append(...nodes: FakeElement[]) {
    for (const node of nodes) this.appendChild(node);
  }
  appendChild(node: FakeElement) {
    node.parent = this;
    this.children.push(node);
  }
  replaceChildren(...nodes: FakeElement[]) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  focus() {
    fakeDocument.activeElement = this;
  }
  select() {}
  scrollIntoView() {}
  click() {
    this.fire("click");
  }
  fire(type: string, props: object = {}) {
    let stopped = false;
    const event = {
      target: this,
      preventDefault() {},
      stopPropagation: () => (stopped = true),
      ...props,
    };
    for (let at: FakeElement | null = this; at && !stopped; at = at.parent) {
      if (type === "click") at.onclick?.(event);
      for (const fn of [...(at.listeners.get(type) ?? [])]) fn(event);
    }
  }
}

export const fakeDocument = Object.assign(new FakeElement(), {
  body: new FakeElement(),
  activeElement: null as FakeElement | null,
  createElement: () => new FakeElement(),
});

/** Find the element with this text, e.g. a button by its label. */
export function byText(text: string, from: FakeElement = fakeDocument.body): FakeElement | undefined {
  if (from.textContent === text) return from;
  for (const child of from.children) {
    const found = byText(text, child);
    if (found) return found;
  }
  return undefined;
}

export const press = (key: string) => fakeDocument.fire("keydown", { key });
export const newElement = () => new FakeElement();

Object.assign(globalThis, { document: fakeDocument });
