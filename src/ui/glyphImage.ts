// Draw a character to a PNG (base64, no data-URL prefix) for PDF export. The
// fonts embedded in the PDF have no colour emoji or Chinese/Japanese/Korean;
// here the system's own fonts are at hand.

/** Font size to draw at, in px: about 380 dpi for body text. */
const SIZE = 64;
// `export/pdf.rs` places the picture by the same numbers: 1.25 times the font
// size high, with the baseline one font size from the top.
const HEIGHT = SIZE * 1.25;
const BASELINE = SIZE;

/** Draw `glyph` (one character as the reader sees it) in black on white. */
export function glyphToPngBase64(glyph: string): string {
  const canvas = document.createElement("canvas");
  const font = `${SIZE}px system-ui, sans-serif`;
  const measure = canvas.getContext("2d");
  if (!measure) throw new Error("no 2d canvas context");
  measure.font = font;
  canvas.width = Math.max(1, Math.ceil(measure.measureText(glyph).width));
  canvas.height = HEIGHT;

  // Resizing a canvas resets its context.
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d canvas context");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000000";
  ctx.font = font;
  ctx.fillText(glyph, 0, BASELINE);
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}
