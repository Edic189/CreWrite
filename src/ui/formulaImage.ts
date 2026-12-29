// Draw a formula to an image for export. KaTeX makes a formula out of HTML, and a webview
// has no way to turn that into an image. But there is little in it: characters in KaTeX's
// fonts, lines, and SVG shapes for what stretches (roots, braces). So KaTeX lays the
// formula out, and here each of those is drawn where it is.

import type { FormulaDrawing } from "../types";
import { canvasToDrawing } from "./canvas";
import { loadFormulas, renderFormula } from "./formula";

/** The size of the text around it that it's drawn for, in px: about 380 dpi in a PDF. */
const SIZE = 64;
/** Room around it, so that nothing is cut off, in px. */
const EDGE = 2;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Shape extends Box {
  draw: (ctx: CanvasRenderingContext2D) => void;
}

/** `formula` is with its signs, `$` or `$$`. Throws if there is something wrong with it. */
export async function drawFormula(formula: string): Promise<FormulaDrawing> {
  await loadFormulas();
  const isDisplay = formula.startsWith("$$");
  const holder = document.createElement("div");
  holder.className = "formula-image";
  holder.style.fontSize = `${SIZE}px`;
  document.body.append(holder);
  try {
    renderFormula(holder, isDisplay ? formula.slice(2, -2) : formula.slice(1, -1), isDisplay);
    makeRoomForTag(holder);
    await loadFonts(holder);
    // Marks where the line is that the text stands on.
    const start = probe();
    holder.querySelector(".base")?.prepend(start);
    const baseline = start.getBoundingClientRect().bottom;
    start.remove();

    const shapes = [...lines(holder), ...characters(holder), ...stretched(holder)];
    if (shapes.length === 0) throw new Error("the formula is empty");
    const bases = Array.from(holder.querySelectorAll(".base"), (base) => base.getBoundingClientRect());
    const left = Math.min(...bases.map((base) => base.left), ...shapes.map((shape) => shape.left));
    const right = Math.max(...bases.map((base) => base.right), ...shapes.map((shape) => shape.right));
    const top = Math.min(...shapes.map((shape) => shape.top)) - EDGE;
    const bottom = Math.max(...shapes.map((shape) => shape.bottom), baseline) + EDGE;

    const drawing = canvasToDrawing((right - left) / SIZE, (bottom - top) / SIZE, SIZE, (ctx) => {
      ctx.scale(1 / SIZE, 1 / SIZE);
      ctx.translate(-left, -top);
      for (const shape of shapes) {
        ctx.save();
        shape.draw(ctx);
        ctx.restore();
      }
    });
    return { ...drawing, below: (bottom - baseline) / SIZE };
  } finally {
    holder.remove();
  }
}

/** A number at the side (`\tag`) is at the edge of the page, which there isn't here. */
function makeRoomForTag(holder: HTMLElement): void {
  const tags = Array.from(holder.querySelectorAll(".tag"), (tag) => tag.getBoundingClientRect().width);
  const inner = holder.querySelector<HTMLElement>(".katex-html");
  if (tags.length > 0 && inner) inner.style.paddingInline = `${Math.max(...tags) + SIZE}px`;
}

function texts(holder: HTMLElement): Text[] {
  const nodes = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  while (nodes.nextNode()) {
    if (nodes.currentNode.textContent?.replace(/[\s\u200b]/g, "")) found.push(nodes.currentNode as Text);
  }
  return found;
}

function fontOf(text: Text): string {
  const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(text.parentElement!);
  return `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
}

async function loadFonts(holder: HTMLElement): Promise<void> {
  const used = new Map(texts(holder).map((text) => [fontOf(text), text.data]));
  await Promise.all(Array.from(used, ([font, text]) => document.fonts.load(font, text)));
}

/** Something without a size that stands on the line of the text it is in. */
function probe(): HTMLElement {
  const mark = document.createElement("span");
  mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
  return mark;
}

function characters(holder: HTMLElement): Shape[] {
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("no 2d canvas context");
  return texts(holder).map((text) => {
    const mark = probe();
    text.before(mark);
    const { left: x, bottom: y } = mark.getBoundingClientRect();
    mark.remove();
    const font = fontOf(text);
    const { color } = getComputedStyle(text.parentElement!);
    measure.font = font;
    const size = measure.measureText(text.data);
    return {
      left: x - size.actualBoundingBoxLeft,
      right: x + size.actualBoundingBoxRight,
      top: y - size.actualBoundingBoxAscent,
      bottom: y + size.actualBoundingBoxDescent,
      draw(ctx) {
        ctx.font = font;
        ctx.fillStyle = color;
        ctx.fillText(text.data, x, y);
      },
    };
  });
}

/** Lines are the borders of elements, as those of fractions, frames and tables are, or
 * their backgrounds. */
function lines(holder: HTMLElement): Shape[] {
  const found: Shape[] = [];
  const add = (left: number, top: number, right: number, bottom: number, color: string) => {
    if (right <= left || bottom <= top) return;
    const draw = (ctx: CanvasRenderingContext2D) => {
      ctx.fillStyle = color;
      ctx.fillRect(left, top, right - left, bottom - top);
    };
    found.push({ left, top, right, bottom, draw });
  };
  for (const element of holder.querySelectorAll<HTMLElement>(".katex-html *")) {
    if (element.closest("svg")) continue;
    const style = getComputedStyle(element);
    const { left, top, right, bottom } = element.getBoundingClientRect();
    if (!/^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor)) {
      add(left, top, right, bottom, style.backgroundColor);
    }
    const width = (side: string) =>
      style.getPropertyValue(`border-${side}-style`) === "none"
        ? 0
        : parseFloat(style.getPropertyValue(`border-${side}-width`));
    const color = (side: string) => style.getPropertyValue(`border-${side}-color`);
    add(left, top, right, top + width("top"), color("top"));
    add(left, bottom - width("bottom"), right, bottom, color("bottom"));
    add(left, top, left + width("left"), bottom, color("left"));
    add(right - width("right"), top, right, bottom, color("right"));
  }
  return found;
}

/** The part of `element` that is seen: what stretches is longer, and cut off. */
function seen(element: Element, holder: HTMLElement): Box {
  let { left, top, right, bottom } = element.getBoundingClientRect();
  for (let around = element.parentElement; around && around !== holder; around = around.parentElement) {
    if (getComputedStyle(around).overflowX !== "hidden") continue;
    const box = around.getBoundingClientRect();
    [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
    [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
  }
  return { left, top, right, bottom };
}

function stretched(holder: HTMLElement): Shape[] {
  const found: Shape[] = [];
  for (const svg of holder.querySelectorAll("svg")) {
    const box = seen(svg, holder);
    if (box.right <= box.left || box.bottom <= box.top) continue;
    const { color } = getComputedStyle(svg);
    for (const shape of svg.querySelectorAll<SVGGraphicsElement>("path, line")) {
      const place = shape.getScreenCTM();
      if (!place) continue;
      const { a, b, c, d, e, f } = place;
      const draw = (ctx: CanvasRenderingContext2D) => {
        ctx.beginPath();
        ctx.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
        ctx.clip();
        ctx.transform(a, b, c, d, e, f);
        if (shape instanceof SVGLineElement) {
          const { x1, y1, x2, y2 } = shape;
          ctx.strokeStyle = color;
          ctx.lineWidth = parseFloat(getComputedStyle(shape).strokeWidth);
          ctx.beginPath();
          ctx.moveTo(x1.baseVal.value, y1.baseVal.value);
          ctx.lineTo(x2.baseVal.value, y2.baseVal.value);
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.fill(new Path2D(shape.getAttribute("d") ?? ""));
        }
      };
      found.push({ ...box, draw });
    }
  }
  return found;
}
