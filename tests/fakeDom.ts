// Just enough DOM for the dialogs and the file tree: elements, focus and events
// that bubble. Import it before the module under test.

class FakeElement {
  parent: FakeElement | null = null;
  children: FakeElement[] = [];
  className = "";
  textContent = "";
  innerHTML = "";
  value = "";
  hidden = false;
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  classList = { add() {}, remove() {}, toggle() {} };
  onclick: ((e: unknown) => void) | null = null;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) {
      if (typeof node === "string") this.textContent += node;
      else this.appendChild(node);
    }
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
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  contains(other: FakeElement | null) {
    for (let at = other; at; at = at.parent) if (at === this) return true;
    return false;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  scrollIntoView() {}
  querySelector(): FakeElement | null {
    return null;
  }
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

Object.assign(globalThis, {
  document: fakeDocument,
  window: Object.assign(new FakeElement(), { innerWidth: 1000, innerHeight: 800 }),
});
