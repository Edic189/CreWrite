// Preview pane: renders a note's frontmatter (a "properties" panel) and its
// HTML body. The HTML is sanitized server-side by `ammonia`, so injecting it
// via innerHTML is safe here. Frontmatter *values* are still set via
// textContent — they're data, never markup.
//
// Phase 3 adds: click handling for links to notes (navigate / create-on-missing) and
// tags (filter), plus lazy Mermaid rendering for ```mermaid fenced blocks.

import type { RenderedNote } from "../types";
import { calloutLook } from "./callouts";
import { diagramError, drawDiagram, isLightTheme } from "./diagram";
import { showFormula } from "./formula";
import { findHeading } from "./headings";
import { copyText } from "./clipboard";
import { copyItem, selectedText } from "./contextMenu";
import { editButton } from "./liveDiagrams";
import { ascending, lineAt, type LinePlace, topOf } from "./lineMap";
import type { MenuItem } from "./menu";
import { copyMermaid } from "./mermaidImage";
import { decodePart, showImage } from "./noteImage";

/** What clicks in a note do. On paper there are none. */
export interface PreviewCallbacks {
  /** A link to a note was clicked → open this note path, at a place in it if `place`
   * isn't empty (see `goTo`). */
  onOpenPath: (path: string, place: string) => void;
  /** A link to a missing note was clicked → offer to create this target. */
  onMissingLink: (target: string) => void;
  /** A tag chip was clicked. */
  onTag: (tag: string) => void;
  /** A task-list checkbox was clicked → toggle the index-th task in source. */
  onToggleTask: (index: number) => void;
  /** An external link (http/mailto) was clicked → open it outside the app. */
  onOpenExternal: (url: string) => void;
  /** Design the diagram whose source starts in this line (from 0). */
  onDesign?: (line: number) => void;
  /** Whether that can be done with this one. */
  hasDiagram?: (line: number) => boolean;
}

/** What was right-clicked. */
export interface Clicked {
  /** What can be done with it. */
  items: MenuItem[];
  /** The line of the source (from 0) that it starts in, if that's known. */
  line: number | null;
}

/** The text of a heading, with its formulas as they are written. */
export function textOf(heading: Element): string {
  const copy = heading.cloneNode(true) as Element;
  copy.querySelectorAll<HTMLElement>(".math").forEach((formula) => formula.replaceWith(formula.dataset.source ?? ""));
  return copy.textContent ?? "";
}

export class Preview {
  private propsEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  /** The note that is shown. */
  private path = "";
  /** How many lines its source has. */
  private lines = 0;
  /** Where to start when it is next rendered, if not where it is now. */
  private start: number | null = null;
  /** Counts what scrolls, so that an earlier one doesn't undo a later one. */
  private scrolls = 0;

  /** `scroller` is what scrolls the note that `mount` is in. With `paper` it is drawn for
   * paper, dark or light, and nothing in it can be clicked. */
  constructor(
    mount: HTMLElement,
    private scroller: HTMLElement,
    private cb: Partial<PreviewCallbacks>,
    private paper: { isLight: boolean } | null = null,
  ) {
    this.propsEl = document.createElement("div");
    this.propsEl.className = "properties";
    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "md-body";
    mount.append(this.propsEl, this.bodyEl);
    if (!paper) this.bodyEl.addEventListener("click", (e) => this.onBodyClick(e));
    this.setEmpty();
  }

  /** Show nothing. */
  setEmpty(): void {
    this.propsEl.replaceChildren();
    this.propsEl.hidden = true;
    this.bodyEl.replaceChildren();
  }

  /** Start from this line of the source (see `topLine`) at the next render. */
  startAt(line: number): void {
    this.start = line;
  }

  /** The line of the source that is at the top of what is seen of the note. 0 also
   * while the text starts lower than that. */
  topLine(): number {
    const places = this.linePlaces();
    const { scrollTop } = this.scroller;
    return scrollTop <= places[0][1] ? 0 : lineAt(places, scrollTop);
  }

  /** Whether the note is where `startAt(line)` puts it. */
  isAt(line: number): boolean {
    if (line <= 0) return this.topLine() === 0;
    const { scrollTop, scrollHeight, clientHeight } = this.scroller;
    const top = Math.min(this.topOf(line), scrollHeight - clientHeight);
    return Math.abs(top - scrollTop) <= 2;
  }

  private topOf(line: number): number {
    return line <= 0 ? 0 : topOf(this.linePlaces(), line);
  }

  private linePlaces(): LinePlace[] {
    const origin = this.scroller.getBoundingClientRect().top - this.scroller.scrollTop;
    const text = this.propsEl.hidden ? this.bodyEl : this.propsEl;
    const places: LinePlace[] = [[0, text.getBoundingClientRect().top - origin]];
    for (const element of this.bodyEl.querySelectorAll<HTMLElement>("[data-lines]")) {
      const [start, end] = (element.dataset.lines ?? "").split("-").map(Number);
      const { top, bottom } = element.getBoundingClientRect();
      places.push([start, top - origin]);
      if (end !== undefined) places.push([end, bottom - origin]);
    }
    places.push([this.lines, this.bodyEl.getBoundingClientRect().bottom - origin]);
    return ascending(places);
  }

  /** Render a freshly-computed note, which is at `path` in the vault. */
  async render(note: RenderedNote, path: string): Promise<void> {
    this.path = path;
    this.lines = note.lines;
    this.renderProperties(note);
    // Safe: `html` is sanitized in the Rust backend before it reaches us. In a
    // template nothing loads yet, so images can still be given their addresses.
    const template = document.createElement("template");
    template.innerHTML = note.html;
    template.content.querySelectorAll("img").forEach((img) => showImage(img, img.getAttribute("src") ?? "", path));
    template.content.querySelectorAll<HTMLElement>(".callout").forEach((box) => {
      box.classList.add(`callout-${calloutLook(box.dataset.callout ?? "")}`);
    });
    this.bodyEl.replaceChildren(template.content);
    const { start } = this;
    this.start = null;
    if (!this.paper) this.enableTaskCheckboxes();
    // The diagrams replace their <pre>s before the others get copy buttons.
    const drawn = Promise.all([this.renderFormulas(), this.renderMermaid()]);
    if (start !== null && (start > 0 || this.topLine() > 0)) {
      void this.scroll(() => (this.scroller.scrollTop = this.topOf(start)), drawn);
    }
    await drawn;
    if (!this.paper) this.addCopyButtons();
  }

  /** Scroll to the first place where `text` is shown. */
  async reveal(text: string): Promise<void> {
    const target = this.findText((shown) => shown.includes(text));
    if (target) await this.scroll(() => target.scrollIntoView({ block: "center" }));
  }

  /** Scroll to a heading or a `^block`, named the way links do. False if the note
   * doesn't have it. */
  async goTo(place: string): Promise<boolean> {
    let target: Element | null | undefined;
    if (place.startsWith("^")) {
      target = this.findText((shown) => shown.trimEnd().endsWith(place));
    } else {
      const headings = Array.from(this.bodyEl.querySelectorAll("h1, h2, h3, h4, h5, h6"));
      const list = headings.map((h) => ({ level: Number(h.tagName[1]), text: textOf(h) }));
      target = headings[findHeading(list, place)];
    }
    if (target) await this.scroll(() => target.scrollIntoView({ block: "start" }));
    return Boolean(target);
  }

  private findText(isIt: (shown: string) => boolean): Element | null {
    const formulas = Array.from(this.bodyEl.querySelectorAll<HTMLElement>(".math"));
    const nodes = document.createTreeWalker(this.bodyEl, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      if (isIt(nodes.currentNode.textContent ?? "")) return nodes.currentNode.parentElement;
    }
    return formulas.find((formula) => isIt(formula.dataset.source ?? "")) ?? null;
  }

  /** Scroll with `scroll`, and once more when diagrams are `drawn` and images have
   * loaded, which moves the text, unless the user has scrolled since. */
  private async scroll(scroll: () => void, drawn?: Promise<unknown>): Promise<void> {
    const scrolls = ++this.scrolls;
    const stop = () => (this.scrolls += 1);
    const byUser = ["wheel", "touchmove", "pointerdown", "keydown"];
    byUser.forEach((type) => window.addEventListener(type, stop, true));
    scroll();

    await drawn;
    const loading = Array.from(this.bodyEl.querySelectorAll("img")).filter((img) => !img.complete);
    const loaded = loading.map(
      (img) =>
        new Promise((done) => {
          img.addEventListener("load", done);
          img.addEventListener("error", done);
        }),
    );
    await Promise.race([Promise.all(loaded), new Promise((done) => setTimeout(done, 1000))]);
    // By the next frame, WebKit has made up for what they pushed away. If it did
    // that after this scrolls, it would end up somewhere else.
    await new Promise((done) => {
      requestAnimationFrame(() => setTimeout(done));
      setTimeout(done, 100); // there are no frames while the window is hidden
    });
    byUser.forEach((type) => window.removeEventListener(type, stop, true));
    if (scrolls === this.scrolls) scroll();
  }

  /** Make GFM task-list checkboxes clickable (pulldown renders them disabled). */
  private enableTaskCheckboxes(): void {
    // The backend numbers each task; checkboxes the note has as raw HTML have no
    // number, because there is no task in the source to toggle.
    const boxes = this.bodyEl.querySelectorAll<HTMLInputElement>("input[data-task]");
    boxes.forEach((box) => {
      const index = Number(box.dataset.task);
      box.disabled = false;
      box.classList.add("task-check");
      box.addEventListener("click", (e) => {
        // Source markdown is the truth; prevent the browser's own toggle and
        // let the re-render reflect the new state.
        e.preventDefault();
        this.cb.onToggleTask?.(index);
      });
    });
  }

  /** Add a "Copy" button to each code block. */
  private addCopyButtons(): void {
    this.bodyEl.querySelectorAll("pre").forEach((pre) => {
      if (pre.parentElement?.classList.contains("code-block")) return; // already wrapped
      // Wrap the <pre> in a non-scrolling container and anchor the button to it,
      // so the button stays put when the code scrolls horizontally (rather than
      // scrolling away with the <pre>'s content).
      const wrapper = document.createElement("div");
      wrapper.className = "code-block";
      pre.replaceWith(wrapper);
      wrapper.appendChild(pre);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.textContent = "Copy";
      btn.addEventListener("click", async () => {
        const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
        btn.textContent = (await copyText(code)) ? "Copied" : "Failed";
        window.setTimeout(() => (btn.textContent = "Copy"), 1200);
      });
      wrapper.appendChild(btn);
    });
  }

  // --- Click handling -----------------------------------------------------

  /** What there is where `target` was right-clicked. */
  clicked(target: Element): Clicked {
    const items: MenuItem[] = selectedText(target) ? [copyItem()] : [];
    const copy = (label: string, text: string) => items.push({ label, run: () => void copyText(text) });
    const link = target.closest<HTMLElement>("a, span.tag");
    if (link && this.bodyEl.contains(link)) {
      const label = link.dataset.tag ? `Show notes with #${link.dataset.tag}` : "Open link";
      items.push({ label, run: () => void this.followLink(link, this.path) });
      const address = link.getAttribute("href") ?? "";
      if (/^(https?|mailto):/i.test(address)) copy("Copy address", address);
    }

    const place = target.closest<HTMLElement>("[data-lines]");
    const line = place ? parseInt(place.dataset.lines!, 10) : null;
    const { onDesign, hasDiagram } = this.cb;
    const diagram = target.closest<HTMLElement>(".mermaid-rendered")?.dataset.source;
    if (diagram !== undefined) {
      if (onDesign && line !== null && hasDiagram?.(line)) items.push({ label: "Edit diagram…", run: () => onDesign(line) });
      copy("Copy code", diagram);
      items.push({
        label: "Copy picture",
        run: () => void copyMermaid(diagram).catch((error) => console.error("[preview] copy", error)),
      });
    }
    const code = target.closest(".code-block")?.querySelector("pre")?.textContent;
    if (code) copy("Copy code", code);
    const formula = target.closest<HTMLElement>(".math")?.dataset.source;
    if (formula) copy("Copy formula", formula);
    return { items, line };
  }

  /** Do what a click on the first link or tag in `html` would, in the note at `path`. */
  follow(html: string, path: string): void {
    const template = document.createElement("template");
    template.innerHTML = html;
    const link = template.content.querySelector<HTMLElement>("a, span.tag");
    if (link) this.followLink(link, path);
  }

  private onBodyClick(e: MouseEvent): void {
    if (this.followLink(e.target as HTMLElement, this.path)) e.preventDefault();
  }

  /** Whether `target` is in a link or a tag of the note at `note`. */
  private followLink(target: HTMLElement, note: string): boolean {
    const link = target.closest<HTMLElement>("a.wikilink");
    if (link) {
      const { path, target: missing, place = "" } = link.dataset;
      if (path) this.cb.onOpenPath?.(path, place);
      else if (missing) this.cb.onMissingLink?.(missing);
      else this.cb.onOpenPath?.(note, place);
      return true;
    }
    // Any other anchor (external http/mailto link): never let it navigate the
    // webview — that would replace the whole app. Open it outside instead.
    const anchor = target.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      const href = anchor.getAttribute("href") ?? "";
      if (/^(https?:|mailto:)/i.test(href)) this.cb.onOpenExternal?.(href);
      else if (anchor.closest(".footnote-reference")) this.showFootnote(anchor.textContent);
      else if (/^#./.test(href)) this.cb.onOpenPath?.(note, decodePart(href.slice(1)));
      return true;
    }
    const tag = target.closest<HTMLElement>("span.tag");
    if (tag?.dataset.tag) this.cb.onTag?.(tag.dataset.tag);
    return Boolean(tag);
  }

  private showFootnote(number: string | null): void {
    const labels = Array.from(this.bodyEl.querySelectorAll(".footnote-definition-label"));
    const label = labels.find((el) => el.textContent === number);
    if (label) void this.scroll(() => label.scrollIntoView({ block: "center" }));
  }

  // --- Formulas and diagrams ----------------------------------------------

  /** Draw the formulas, of which the backend gives only the source. */
  private async renderFormulas(): Promise<void> {
    const formulas = Array.from(this.bodyEl.querySelectorAll<HTMLElement>("span.math"));
    const show = (box: HTMLElement) => showFormula(box, box.textContent ?? "", box.classList.contains("math-display"));
    await Promise.allSettled(formulas.map(show));
  }

  /** Draw the ```mermaid blocks. */
  private async renderMermaid(): Promise<void> {
    for (const code of Array.from(this.bodyEl.querySelectorAll<HTMLElement>("code.language-mermaid"))) {
      const host = code.closest("pre") ?? code;
      const figure = document.createElement("div");
      figure.className = "mermaid-rendered";
      if (host.dataset.lines) figure.dataset.lines = host.dataset.lines;
      figure.dataset.source = code.textContent ?? "";
      try {
        figure.innerHTML = await drawDiagram(code.textContent ?? "", this.paper?.isLight ?? isLightTheme());
        host.replaceWith(figure);
      } catch (error) {
        figure.replaceChildren(diagramError(error));
        host.replaceWith(figure);
      }
      const line = parseInt(figure.dataset.lines ?? "", 10);
      const { onDesign, hasDiagram } = this.cb;
      if (onDesign && hasDiagram?.(line)) figure.append(editButton(() => onDesign(line)));
    }
  }

  // --- Properties panel ---------------------------------------------------

  private renderProperties(note: RenderedNote): void {
    this.propsEl.replaceChildren();

    if (note.frontmatterError) {
      const warn = document.createElement("div");
      warn.className = "properties-error";
      warn.textContent = `Frontmatter error: ${note.frontmatterError}`;
      this.propsEl.appendChild(warn);
    }

    const fm = note.frontmatter;
    const entries = fm ? Object.entries(fm) : [];
    if (entries.length === 0) {
      this.propsEl.hidden = !note.frontmatterError;
      return;
    }
    this.propsEl.hidden = false;

    for (const [key, value] of entries) {
      const row = document.createElement("div");
      row.className = "property-row";

      const k = document.createElement("span");
      k.className = "property-key";
      k.textContent = key;

      const v = document.createElement("span");
      v.className = "property-value";
      this.fillValue(v, value);

      row.append(k, v);
      this.propsEl.appendChild(row);
    }
  }

  /** Render a single frontmatter value: arrays become chips, else plain text. */
  private fillValue(container: HTMLElement, value: unknown): void {
    if (Array.isArray(value)) {
      for (const item of value) {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.textContent = this.scalar(item);
        container.appendChild(chip);
      }
      if (value.length === 0) container.textContent = "—";
    } else {
      container.textContent = this.scalar(value);
    }
  }

  private scalar(value: unknown): string {
    if (value === null || value === undefined) return "—";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  }
}
