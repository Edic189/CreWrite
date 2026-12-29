// Preview pane: renders a note's frontmatter (a "properties" panel) and its
// HTML body. The HTML is sanitized server-side by `ammonia`, so injecting it
// via innerHTML is safe here. Frontmatter *values* are still set via
// textContent — they're data, never markup.
//
// Phase 3 adds: click handling for links to notes (navigate / create-on-missing) and
// tags (filter), plus lazy Mermaid rendering for ```mermaid fenced blocks.

import { convertFileSrc } from "@tauri-apps/api/core";

import type { RenderedNote } from "../types";
import { findHeading } from "./headings";
import { ascending, lineAt, type LinePlace, topOf } from "./lineMap";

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
}

/** Copy text to the clipboard, with a fallback for older webviews. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** Part of an address as the user knows it: "a b.png" for "a%20b.png". */
function decodePart(src: string): string {
  try {
    return decodeURIComponent(src);
  } catch {
    return src; // a "%" that isn't part of a code
  }
}

let mermaidSeq = 0;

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

  /** `scroller` is what scrolls the note that `mount` is in. */
  constructor(mount: HTMLElement, private scroller: HTMLElement, private cb: PreviewCallbacks) {
    this.propsEl = document.createElement("div");
    this.propsEl.className = "properties";
    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "md-body";
    mount.append(this.propsEl, this.bodyEl);
    this.bodyEl.addEventListener("click", (e) => this.onBodyClick(e));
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
    this.setImageSources(template.content, path);
    this.bodyEl.replaceChildren(template.content);
    const { start } = this;
    this.start = null;
    this.enableTaskCheckboxes();
    const drawn = this.renderMermaid(); // replaces mermaid <pre>s before copy buttons
    if (start !== null && (start > 0 || this.topLine() > 0)) {
      void this.scroll(() => (this.scroller.scrollTop = this.topOf(start)), drawn);
    }
    await drawn;
    this.addCopyButtons();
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
      const list = headings.map((h) => ({ level: Number(h.tagName[1]), text: h.textContent ?? "" }));
      target = headings[findHeading(list, place)];
    }
    if (target) await this.scroll(() => target.scrollIntoView({ block: "start" }));
    return Boolean(target);
  }

  private findText(isIt: (shown: string) => boolean): Element | null {
    const nodes = document.createTreeWalker(this.bodyEl, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      if (isIt(nodes.currentNode.textContent ?? "")) return nodes.currentNode.parentElement;
    }
    return null;
  }

  /** Scroll with `scroll`, and once more when diagrams are `drawn` and images have
   * loaded, which moves the text, unless the user has scrolled since. */
  private async scroll(scroll: () => void, drawn?: Promise<void>): Promise<void> {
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

  /** Have the backend look up images that aren't on the web (see `vault_image`). */
  private setImageSources(content: DocumentFragment, note: string): void {
    content.querySelectorAll("img").forEach((img) => {
      const src = img.getAttribute("src") ?? "";
      const isWeb = /^([a-z][a-z0-9+.-]+:|\/\/)/i.test(src);
      if (!isWeb) {
        img.src = `${convertFileSrc(src, "vault-image")}?note=${encodeURIComponent(note)}`;
      }
      img.addEventListener("error", () => {
        const missing = document.createElement("span");
        missing.className = "image-missing";
        missing.textContent = `Image not found: ${isWeb ? src : decodePart(src)}`;
        img.replaceWith(missing);
      });
    });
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
        this.cb.onToggleTask(index);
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
      if (path) this.cb.onOpenPath(path, place);
      else if (missing) this.cb.onMissingLink(missing);
      else this.cb.onOpenPath(note, place);
      return true;
    }
    // Any other anchor (external http/mailto link): never let it navigate the
    // webview — that would replace the whole app. Open it outside instead.
    const anchor = target.closest<HTMLAnchorElement>("a[href]");
    if (anchor) {
      const href = anchor.getAttribute("href") ?? "";
      if (/^(https?:|mailto:)/i.test(href)) this.cb.onOpenExternal(href);
      else if (anchor.closest(".footnote-reference")) this.showFootnote(anchor.textContent);
      else if (/^#./.test(href)) this.cb.onOpenPath(note, decodePart(href.slice(1)));
      return true;
    }
    const tag = target.closest<HTMLElement>("span.tag");
    if (tag?.dataset.tag) this.cb.onTag(tag.dataset.tag);
    return Boolean(tag);
  }

  private showFootnote(number: string | null): void {
    const labels = Array.from(this.bodyEl.querySelectorAll(".footnote-definition-label"));
    const label = labels.find((el) => el.textContent === number);
    if (label) void this.scroll(() => label.scrollIntoView({ block: "center" }));
  }

  // --- Mermaid ------------------------------------------------------------

  /**
   * Render any ```mermaid blocks into SVG. Mermaid is large, so it's imported
   * lazily — only loaded the first time a note actually contains a diagram.
   */
  private async renderMermaid(): Promise<void> {
    const blocks = Array.from(
      this.bodyEl.querySelectorAll<HTMLElement>("code.language-mermaid"),
    );
    if (blocks.length === 0) return;

    const mermaid = (await import("mermaid")).default;
    const theme = document.documentElement.getAttribute("data-theme") ?? "dark";
    const lightThemes = ["light", "retro", "summer"];
    mermaid.initialize({
      startOnLoad: false,
      theme: lightThemes.includes(theme) ? "neutral" : "dark",
      securityLevel: "strict",
      suppressErrorRendering: true, // or a failed diagram stays on the page
    });

    for (const code of blocks) {
      const host = code.closest("pre") ?? code;
      const source = code.textContent ?? "";
      try {
        const { svg } = await mermaid.render(`mmd-${mermaidSeq++}`, source);
        const figure = document.createElement("div");
        figure.className = "mermaid-rendered";
        figure.innerHTML = svg;
        host.replaceWith(figure);
      } catch (err) {
        const errBox = document.createElement("div");
        errBox.className = "mermaid-error";
        errBox.textContent = `Mermaid error: ${String(err)}`;
        host.replaceWith(errBox);
      }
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
