// What values are set with, in the settings and in the export dialog.

import { iconSvg } from "./icons.ts";

export interface Control<T> {
  el: HTMLElement;
  /** Show `value`, without calling `onChange`. */
  set: (value: T) => void;
  enable: (enabled: boolean) => void;
}

/** An element with a class and, maybe, things in it. */
export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...content: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...content);
  return element;
}

export function switchControl(onChange: (on: boolean) => void): Control<boolean> {
  const box = make("input", "switch");
  box.type = "checkbox";
  box.setAttribute("role", "switch");
  box.addEventListener("change", () => onChange(box.checked));
  return {
    el: box,
    set: (on) => (box.checked = on),
    enable: (enabled) => (box.disabled = !enabled),
  };
}

let groups = 0;

/** One of several, each drawn by `draw` as what is beside its (hidden) radio button. */
export function radios<T>(
  className: string,
  values: T[],
  draw: (value: T) => HTMLElement,
  onChange: (value: T) => void,
): Control<T> {
  const name = `choice-${groups++}`; // the browser's arrow keys work within a name
  const el = make("div", className);
  el.setAttribute("role", "radiogroup");
  const inputs = values.map((value) => {
    const input = make("input", "");
    input.type = "radio";
    input.name = name;
    input.addEventListener("change", () => onChange(value));
    el.append(make("label", "", input, draw(value)));
    return input;
  });
  return {
    el,
    set: (value) => inputs.forEach((input, i) => (input.checked = values[i] === value)),
    enable: (enabled) => inputs.forEach((input) => (input.disabled = !enabled)),
  };
}

/** A few choices side by side. */
export function segments<T>(options: [value: T, label: string][], onChange: (value: T) => void): Control<T> {
  const labels = new Map(options);
  return radios("segments", [...labels.keys()], (value) => make("span", "", labels.get(value)!), onChange);
}

/** Choices in a list that opens. A value that isn't among them is added. */
export function list<T extends string | number>(
  options: [value: T, label: string][],
  onChange: (value: T) => void,
): Control<T> {
  const el = make("select", "");
  const values = options.map(([value]) => value);
  for (const [value, label] of options) el.add(new Option(label, String(value)));
  el.addEventListener("change", () => onChange(values[el.selectedIndex]));
  const field = make("span", "list-control", el);
  field.insertAdjacentHTML("beforeend", iconSvg("down"));
  return {
    el: field,
    set: (value) => {
      if (!values.includes(value)) {
        values.push(value);
        el.add(new Option(String(value), String(value)));
      }
      el.selectedIndex = values.indexOf(value);
    },
    enable: (enabled) => (el.disabled = !enabled),
  };
}

export function slider(
  range: { min: number; max: number; step: number; show: (value: number) => string },
  onChange: (value: number) => void,
): Control<number> {
  const input = make("input", "slider");
  input.type = "range";
  input.min = String(range.min);
  input.max = String(range.max);
  input.step = String(range.step);
  const output = make("output", "slider-value");
  const show = () => {
    const value = Number(input.value);
    output.textContent = range.show(value);
    input.setAttribute("aria-valuetext", output.textContent);
    // How much of the track is coloured.
    input.style.setProperty("--filled", `${((value - range.min) / (range.max - range.min)) * 100}%`);
    return value;
  };
  input.addEventListener("input", () => onChange(show()));
  return {
    el: make("span", "slider-control", input, output),
    set: (value) => {
      input.value = String(value);
      show();
    },
    enable: (enabled) => (input.disabled = !enabled),
  };
}

/** A name with a control beside it. */
export function settingRow(label: string, control: Control<never>, help?: string): HTMLElement {
  const name = make("span", "setting-label", label);
  const text = make("span", "setting-text", name);
  if (help) text.append(make("span", "setting-help", help));
  // Only a single field can be reached by a click on its name.
  const isField = control.el.matches("input, .list-control");
  if (!isField) {
    const field = control.el.querySelector("input[type=range]") ?? control.el;
    field.setAttribute("aria-label", label);
  }
  return make(isField ? "label" : "div", "setting-row", text, control.el);
}
