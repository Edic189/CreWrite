// Draw an image from the vault for export. The webview knows every format that the
// preview shows (also SVG and HEIC) and turns photos the right way up.

import { convertFileSrc } from "@tauri-apps/api/core";

import type { Drawing } from "../types";
import { canvasToDrawing } from "./canvas";

/** Widest picture, in px: over 200 dpi across a page. */
const MAX_WIDTH = 1400;
const MAX_HEIGHT = 2000;

/** Draw the image at `path` in the vault, or throw. */
export async function drawVaultImage(path: string): Promise<Drawing> {
  const img = new Image();
  img.crossOrigin = "anonymous"; // or the canvas can't be read
  // The backend decodes the address, so a "%" in the name must be encoded.
  img.src = convertFileSrc(path.replace(/%/g, "%25"), "vault-image");
  await img.decode();

  // An SVG may not say how big it is.
  const width = img.naturalWidth || 300;
  const height = img.naturalHeight || 150;
  const room = Math.min(MAX_WIDTH / width, MAX_HEIGHT / height);
  // Made of lines, not pixels: sharp at any size.
  const scale = /\.svg$/i.test(path) ? Math.min(room, 3) : Math.min(room, 1);
  return canvasToDrawing(width, height, scale, (ctx) => ctx.drawImage(img, 0, 0, width, height));
}
