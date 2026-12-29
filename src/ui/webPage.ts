// A web page with everything in it: one file that opens in any browser, without the app.
// Only images that a note has from the web stay there. It takes the parts of the app's own
// styles that it needs.

import { canvasToDrawing } from "./canvas";
import { splitRules } from "./cssRules";
import type { Paper } from "./paper";

/** What only this page needs: on its own, the text is in a column in the middle. */
const FRAME = `
html { background: var(--bg); }
body { margin: 0; }
.paper {
  position: static;
  visibility: visible;
  box-sizing: border-box;
  width: auto;
  max-width: calc(var(--content-width) + 64px);
  margin: 0 auto;
  padding: 56px 32px 96px;
  font-variant-ligatures: normal;
}
.paper table { display: block; overflow-x: auto; width: max-content; }
.paper .math-display { overflow-x: auto; }
@media print { .paper { max-width: none; padding: 0; } }
`;

/** Formats that not every browser shows. */
const RARE_IMAGES = /^data:image\/(heic|heif|tiff)/;

/** The whole page. `title` is what the browser's tab says. */
export async function webPage(paper: Paper, title: string): Promise<string> {
  const { el } = paper;
  const copy = el.cloneNode(true) as HTMLElement;
  const shown = Array.from(el.querySelectorAll("img"));
  for (const [index, img] of Array.from(copy.querySelectorAll("img")).entries()) {
    if (/^(https?:|data:)/.test(img.src) && !isFromVault(img.src)) continue;
    img.src = await embedded(shown[index]).catch(() => img.src);
  }

  const root = document.documentElement;
  // With the user's fonts and colours, which are set on the window as a whole.
  const page = document.implementation.createHTMLDocument(title);
  page.documentElement.dataset.theme = el.dataset.theme ?? root.dataset.theme;
  page.documentElement.style.cssText = root.style.cssText;
  if (el.dataset.theme) removeColors(page.documentElement);
  delete copy.dataset.theme;
  const styles = await stylesFor(el, page.documentElement);
  const charset = page.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const viewport = page.createElement("meta");
  viewport.name = "viewport";
  viewport.content = "width=device-width, initial-scale=1";
  const style = page.createElement("style");
  style.textContent = styles + FRAME;
  page.head.prepend(charset, viewport);
  page.head.append(style);
  page.body.append(page.importNode(copy, true));
  return `<!doctype html>\n${page.documentElement.outerHTML}\n`;
}

/** Leave only the fonts and sizes. */
function removeColors(root: HTMLElement): void {
  for (const name of Array.from(root.style)) {
    if (!/^--(note|heading-font|code-font|content)/.test(name)) root.style.removeProperty(name);
  }
}

const isFromVault = (address: string) => /^(vault-image:|https?:\/\/vault-image\.)/.test(address);

async function embedded(img: HTMLImageElement): Promise<string> {
  const data = await readAsData(img.src);
  if (!RARE_IMAGES.test(data)) return data;
  const image = new Image();
  image.src = data;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  const scale = Math.min(1, 2000 / Math.max(width, height));
  const { data: drawn } = canvasToDrawing(width, height, scale, (ctx) => ctx.drawImage(image, 0, 0, width, height));
  return `data:image/${drawn.startsWith("/9j/") ? "jpeg" : "png"};base64,${drawn}`;
}

async function readAsData(address: string): Promise<string> {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${response.status} for ${address}`);
  const blob = await response.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The rules of the app's styles that hold for `el` on a page with this root, with the
 * fonts that it uses. */
async function stylesFor(el: HTMLElement, root: HTMLElement): Promise<string> {
  const rules: string[] = [];
  const fonts: CSSFontFaceRule[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    const owner = sheet.ownerNode as Element | null;
    if (owner && el.contains(owner)) continue; // a diagram has it with it
    try {
      fonts.push(...Array.from(sheet.cssRules).filter((rule): rule is CSSFontFaceRule => rule instanceof CSSFontFaceRule));
      // As it is written: what the browser gives back of a rule can lack a part of it.
      const text = sheet.href ? await (await fetch(sheet.href)).text() : (owner?.textContent ?? "");
      rules.push(...splitRules(text).filter(({ selector }) => holds(selector, el, root)).map(({ text }) => text));
    } catch (error) {
      console.warn("[export] styles", sheet.href, error); // not the app's own
    }
  }
  return [...(await Promise.all(usedFaces(fonts, el).map(faceWithFile))), ...rules].join("\n");
}

/** Whether a rule is for the page as a whole, in its theme, or for something in `el`. */
function holds(selector: string, el: HTMLElement, root: HTMLElement): boolean {
  // Of what something is while it is pointed at, and of its parts, only the element counts.
  const plain = selector.replace(/::?(before|after|marker|hover|focus|focus-visible|active)\b/g, "");
  if (plain.includes("::")) return false;
  try {
    return root.matches(plain) || el.matches(plain) || el.querySelector(plain) !== null;
  } catch {
    return false; // nothing was left of it, or it's one that this browser doesn't know
  }
}

/** The faces that `el` has text in. */
function usedFaces(faces: CSSFontFaceRule[], el: HTMLElement): CSSFontFaceRule[] {
  const bare = (name: string) => name.trim().replace(/^["']|["']$/g, "");
  /** By name and "italic" or "normal", the characters that are in it. */
  const used = new Map<string, Set<number>>();
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode.textContent ?? "";
    const parent = texts.currentNode.parentElement;
    if (!parent || !text.trim()) continue;
    const { fontFamily, fontStyle } = getComputedStyle(parent);
    for (const name of fontFamily.split(",")) {
      const key = `${bare(name)}/${fontStyle === "normal" ? "normal" : "italic"}`;
      const letters = used.get(key) ?? new Set();
      for (const letter of text) letters.add(letter.codePointAt(0)!);
      used.set(key, letters);
    }
  }
  return faces.filter((face) => {
    const value = (name: string) => face.style.getPropertyValue(name);
    const style = value("font-style") === "italic" ? "italic" : "normal";
    const letters = used.get(`${bare(value("font-family"))}/${style}`);
    if (!letters) return false;
    const ranges = (value("unicode-range") || "U+0-10FFFF").split(",").map((range) => {
      const [from, to = from] = range.trim().replace(/^U\+/i, "").split("-");
      return [parseInt(from.replace(/\?/g, "0"), 16), parseInt(to.replace(/\?/g, "F"), 16)];
    });
    return [...letters].some((letter) => ranges.some(([from, to]) => letter >= from && letter <= to));
  });
}

async function faceWithFile(face: CSSFontFaceRule): Promise<string> {
  const address = /url\(["']?([^"')]+)["']?\)/.exec(face.style.getPropertyValue("src"))?.[1];
  if (!address) return "";
  const from = face.parentStyleSheet?.href ?? document.baseURI;
  const data = await readAsData(new URL(address, from).href);
  const rest = ["font-family", "font-style", "font-weight", "font-stretch", "unicode-range"]
    .map((name) => [name, face.style.getPropertyValue(name)])
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value};`);
  return `@font-face { ${rest.join(" ")} src: url("${data}") format("woff2"); }`;
}
