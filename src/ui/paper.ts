// Notes laid out for a PDF, for printing and for a web page: the way they look when they
// are read, without what is there to be clicked. On the screen they are out of sight. On
// paper they are all there is (see the end of `styles.css`).

import type { PaperPage, RenderedNote, Settings, SourceFile } from "../types";
import { make } from "./controls";
import { loadFormulas } from "./formula";
import { findHeading } from "./headings";
import { decodePart } from "./noteImage";
import { PIXELS_PER_POINT } from "./paperPage";
import { Preview, textOf } from "./preview";

/** The deepest headings that the list of contents has. */
const CONTENTS_LEVELS = 3;

export interface PaperHeading {
  /** 1 to 6. */
  level: number;
  text: string;
  el: HTMLElement;
}

export interface Paper {
  el: HTMLElement;
  /** All of them, in order. The number of each is in its `id`. */
  headings: PaperHeading[];
  /** Where the page numbers of `headings` go in the list of contents, if there is one. */
  numbers: Map<number, HTMLElement>;
  /** How many pictures and formulas couldn't be shown. */
  failed: number;
  remove: () => void;
}

export interface PaperOptions {
  settings: Settings;
  /** The room for text, or null for a web page, which is as wide as its window. */
  page: PaperPage | null;
  render: (path: string, content: string) => Promise<RenderedNote>;
  /** The file that has the note at `path`, if a link can lead to another file. */
  fileOf?: (path: string) => string | undefined;
  onNote?: (index: number) => void;
}

/** Lay out the notes of `file`. */
export async function layOut(file: SourceFile, options: PaperOptions): Promise<Paper> {
  const { settings, page } = options;
  const el = make("div", "paper");
  // White paper has the plain colours of the light theme. Otherwise it takes those that
  // the window has, with the user's own.
  if (settings.exportColors === "white") el.dataset.theme = "light";
  if (page) {
    el.style.setProperty("--paper-width", `${(page.width - page.left - page.right) * PIXELS_PER_POINT}px`);
    // The most for an image: a heading should fit above it.
    el.style.setProperty("--paper-height", `${(page.height - page.top - page.bottom) * PIXELS_PER_POINT * 0.86}px`);
    el.style.setProperty("--note-font-size", `${settings.exportFontSize * PIXELS_PER_POINT}px`);
  } else {
    el.classList.add("web");
  }
  document.body.append(el);
  try {
    return await fill(el, file, options);
  } catch (error) {
    el.remove();
    throw error;
  }
}

async function fill(el: HTMLElement, file: SourceFile, options: PaperOptions): Promise<Paper> {
  const { settings, page } = options;
  const isLight = getComputedStyle(el).colorScheme === "light";
  const isAlone = file.notes.length === 1;
  const headings: PaperHeading[] = [];
  const notes: { path: string; el: HTMLElement; headings: PaperHeading[] }[] = [];

  for (const [index, note] of file.notes.entries()) {
    options.onNote?.(index);
    const section = make("section", "paper-note");
    if (settings.exportNewPage && page) section.classList.add("new-page");
    el.append(section);
    const rendered = await options.render(note.path, note.content);
    const preview = new Preview(section, section, {}, { isLight });
    await preview.render(settings.exportStripFrontmatter ? { ...rendered, frontmatter: null, frontmatterError: null } : rendered, note.path);

    const own = Array.from(section.querySelectorAll<HTMLElement>(".md-body :is(h1, h2, h3, h4, h5, h6)"), (h) => ({
      level: Number(h.tagName[1]),
      text: textOf(h).trim(),
      el: h,
    }));
    const isNamed = own[0]?.level === 1 && own[0].text.toLowerCase() === note.name.trim().toLowerCase()
      && section.querySelector(".md-body > :first-child") === own[0].el;
    const all = [...own];
    if ((settings.exportTitle || !isAlone) && !isNamed) {
      const title = make("h1", "paper-title", note.name);
      section.prepend(title);
      // The headings of the note are right within it, whatever level they start from.
      const shift = 2 - Math.min(...all.map(({ level }) => level));
      for (const heading of all) heading.level = Math.min(6, heading.level + shift);
      all.unshift({ level: 1, text: note.name, el: title });
    }
    section.id = `note-${index + 1}`;
    for (const heading of all) heading.el.id = `heading-${headings.push(heading)}`;
    notes.push({ path: note.path, el: section, headings: own });
  }

  for (const note of notes) {
    settle(note.el);
    for (const link of Array.from(note.el.querySelectorAll<HTMLAnchorElement>("a"))) {
      const target = targetOf(link, note, notes, options);
      if (target) {
        link.setAttribute("href", target);
        for (const name of Object.keys(link.dataset)) delete link.dataset[name];
      } else {
        link.replaceWith(...link.childNodes); // it leads nowhere from here
      }
    }
  }

  await loadPictures(el);
  if (el.querySelector(".math")) await loadFormulas().catch(() => {});
  await loadFonts(el);
  if (page) {
    keepHeadings(el);
    shrinkWide(el);
  }

  const numbers = new Map<number, HTMLElement>();
  if (settings.exportContents) {
    // The name of the only note is over the list already, or needn't be in it.
    const listed = headings
      .map((heading, index) => ({ ...heading, index }))
      .filter(({ level, text, el }) => level <= CONTENTS_LEVELS && text && !(isAlone && el.classList.contains("paper-title")));
    if (listed.length > 0) {
      const highest = Math.min(...listed.map(({ level }) => level));
      const rows = listed.map(({ level, text, index }) => {
        const row = make("a", "paper-contents-row", make("span", "", text));
        row.href = `#heading-${index + 1}`;
        row.style.setProperty("--level", String(level - highest));
        if (page) {
          const number = make("b", "", "0");
          numbers.set(index, number);
          row.append(make("i", ""), number);
        }
        return row;
      });
      const list = make("nav", "paper-contents", make("h2", "", "Contents"), ...rows);
      const title = isAlone ? el.querySelector(".paper-title") : null;
      if (title) title.after(list);
      else el.prepend(list);
    }
  }
  const failed = el.querySelectorAll(".image-missing, .formula-error, .mermaid-error").length;
  return { el, headings, numbers, failed, remove: () => el.remove() };
}

/** Take away what only works in the app, and open what is folded. */
function settle(note: HTMLElement): void {
  note.querySelectorAll<HTMLDetailsElement>("details").forEach((box) => (box.open = true));
  note.querySelectorAll<HTMLElement>("[data-lines]").forEach((el) => delete el.dataset.lines);
  note.querySelectorAll<HTMLElement>(".mermaid-rendered").forEach((el) => delete el.dataset.source);
  note.querySelectorAll<HTMLInputElement>("input").forEach((box) => {
    box.disabled = true;
    box.toggleAttribute("checked", box.checked);
  });
}

/** Where a link leads from the paper, or null. */
function targetOf(
  link: HTMLAnchorElement,
  note: { path: string; el: HTMLElement; headings: PaperHeading[] },
  notes: { path: string; el: HTMLElement; headings: PaperHeading[] }[],
  { fileOf }: PaperOptions,
): string | null {
  const href = link.getAttribute("href") ?? "";
  if (/^(https?:|mailto:)/i.test(href)) return href;
  if (link.classList.contains("missing")) return null;

  if (link.closest(".footnote-reference")) {
    const labels = Array.from(note.el.querySelectorAll(".footnote-definition-label"));
    const index = labels.findIndex((label) => label.textContent === link.textContent);
    if (index < 0) return null;
    return `#${(labels[index].id = `${note.el.id}-footnote-${index + 1}`)}`;
  }

  const isToNote = link.classList.contains("wikilink");
  const path = isToNote ? (link.dataset.path ?? note.path) : note.path;
  const place = isToNote ? (link.dataset.place ?? "") : /^#./.test(href) ? decodePart(href.slice(1)) : null;
  if (place === null) return null;
  const target = notes.find((other) => other.path === path);
  if (!target) return fileOf?.(path) ?? null;
  const heading = place && !place.startsWith("^") ? target.headings[findHeading(target.headings, place)] : undefined;
  return `#${heading?.el.id ?? target.el.id}`;
}

async function loadPictures(el: HTMLElement): Promise<void> {
  const waited = new Promise((done) => setTimeout(done, 15_000)); // for those on the web
  const loaded = Array.from(el.querySelectorAll("img"), async (img) => {
    if (!img.complete) {
      await new Promise((done) => {
        img.addEventListener("load", done);
        img.addEventListener("error", done);
      });
    }
    await img.decode().catch(() => {});
  });
  await Promise.race([Promise.all(loaded), waited]);
}

/** Load the fonts that the text is in. While a page is printed it's too late: what is in a
 * font that isn't there yet would be left out. */
async function loadFonts(el: HTMLElement): Promise<void> {
  const names = new Set<string>();
  for (const element of [el, ...el.querySelectorAll("*")]) {
    for (const name of getComputedStyle(element).fontFamily.split(",")) names.add(name.trim().replace(/^["']|["']$/g, ""));
  }
  const faces = [...document.fonts].filter((face) => names.has(face.family.replace(/^["']|["']$/g, "")));
  await Promise.allSettled(faces.map((face) => face.load()));
}

/** What doesn't go over two pages. */
const WHOLE = ".mermaid-rendered, pre, .callout, .math-display, p:has(> img:only-child)";

/** Put headings together with a picture right after them, so that they are on its page.
 * With text it's enough that a few lines fit (see the styles). */
function keepHeadings(el: HTMLElement): void {
  for (const block of el.querySelectorAll<HTMLElement>(`.md-body > :is(${WHOLE})`)) {
    const together: Element[] = [block];
    while (/^H[1-6]$/.test(together[0].previousElementSibling?.tagName ?? "")) together.unshift(together[0].previousElementSibling!);
    if (together.length === 1) continue;
    const kept = make("div", "kept");
    together[0].before(kept);
    kept.append(...together);
  }
}

/** Make what is wider than the page fit on it. The system would make everything smaller. */
function shrinkWide(el: HTMLElement): void {
  for (const box of el.querySelectorAll<HTMLElement>(".math-display, table")) {
    let size = 1;
    for (let round = 0; round < 4 && size > 0.35; round++) {
      const room = box.parentElement!.clientWidth;
      const width = Math.max(box.scrollWidth, box.offsetWidth);
      if (width <= room) break;
      size *= (room / width) * 0.98;
      box.style.fontSize = `${size}em`;
    }
  }
}

/** Put an invisible link in each heading. The backend finds by it where the heading is. */
export function markHeadings({ headings }: Paper): void {
  headings.forEach(({ el }, index) => {
    const mark = make("a", "paper-mark");
    mark.href = `crewrite-heading:${index}`;
    el.prepend(mark);
  });
}
