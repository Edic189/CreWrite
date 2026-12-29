// Images in a note that is being written.

import type { EditorState } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { showImage } from "./noteImage.ts";

export interface ImageSource {
  /** Its address, as Markdown has it. */
  src: string;
  alt: string;
  /** Its size in the note, if that is written there. */
  width?: number;
  height?: number;
}

/** What `![[…]]` can show. The rest are notes. */
const IS_IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|bmp|heic)$/i;

/** What an `Image` or an `Embed` shows, if it is an image. The same rules are in the
 * backend (`image_html` in markdown.rs). */
export function imageOf(state: EditorState, node: SyntaxNode): ImageSource | null {
  if (node.name === "Embed") {
    const [link, ...labels] = state.sliceDoc(node.from + 3, node.to - 2).split(/\\?\|/);
    const target = link.split(/[#^]/)[0].trim();
    if (!IS_IMAGE.test(target)) return null;
    const label = labels.join("|").trim();
    const [, width, height] = /^(\d+)(?:x(\d+))?$/.exec(label) ?? [];
    return {
      src: target.replace(/\\/g, "/").replace(/%/g, "%25"),
      alt: width ? "" : label || target,
      width: width ? Number(width) : undefined,
      height: height ? Number(height) : undefined,
    };
  }
  const url = node.getChild("URL");
  const [open, close] = node.getChildren("LinkMark");
  if (!url || !close) return null;
  const src = state
    .sliceDoc(url.from, url.to)
    .replace(/^<(.*)>$/, "$1")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return { src, alt: state.sliceDoc(open.to, close.from) };
}

/** Sizes of images that were shown, so that the text doesn't move when one is drawn
 * again before it has loaded. */
const sizes = new Map<string, { width: number; height: number }>();

export class ImageWidget extends WidgetType {
  private image: ImageSource;
  /** The note that the image is in. */
  private note: string;
  /** It is shown under how it's written, not in place of that. */
  private isUnder: boolean;

  constructor(image: ImageSource, note: string, isUnder: boolean) {
    super();
    this.image = image;
    this.note = note;
    this.isUnder = isUnder;
  }

  eq(other: ImageWidget): boolean {
    const key = ({ image, note, isUnder }: ImageWidget) => JSON.stringify([image, note, isUnder]);
    return key(this) === key(other);
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("span");
    box.className = this.isUnder ? "cm-image cm-image-under" : "cm-image";
    const img = document.createElement("img");
    const { src, alt, width, height } = this.image;
    img.alt = alt;
    if (width) img.width = width;
    if (height) img.height = height;
    const key = JSON.stringify([src, this.note]);
    const size = sizes.get(key);
    if (size && !height) {
      img.width = width ?? size.width;
      img.style.aspectRatio = `${size.width} / ${size.height}`;
    }
    img.addEventListener("load", () => {
      const { naturalWidth, naturalHeight } = img;
      if (naturalWidth && naturalHeight) sizes.set(key, { width: naturalWidth, height: naturalHeight });
      view.requestMeasure();
    });
    img.addEventListener("error", () => view.requestMeasure());
    box.append(img);
    showImage(img, src, this.note);
    return box;
  }

  ignoreEvent(): boolean {
    return false; // a click puts the cursor there, which shows how it's written
  }
}
