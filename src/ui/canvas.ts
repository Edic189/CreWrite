// Turning what a canvas shows into image data for export.

import type { Drawing } from "../types";

/** What `draw` draws on a white page of `width` × `height`, with `scale` pixels
 * for each of its own. */
export function canvasToDrawing(
  width: number,
  height: number,
  scale: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
): Drawing {
  const canvas = drawPage(width, height, scale, draw);

  // PNG keeps drawings and screenshots sharp, but is many times bigger for photos.
  const png = canvas.toDataURL("image/png");
  const jpeg = canvas.toDataURL("image/jpeg", 0.88);
  const isPhoto = jpeg.startsWith("data:image/jpeg") && jpeg.length < png.length / 3;
  const data = (isPhoto ? jpeg : png).split(",")[1];
  if (!data) throw new Error("empty image"); // too big for a canvas
  return { data, width, height };
}

/** The canvas with that. */
export function drawPage(
  width: number,
  height: number,
  scale: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d canvas context");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  ctx.imageSmoothingQuality = "high";
  draw(ctx);
  return canvas;
}
