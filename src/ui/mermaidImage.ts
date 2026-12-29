// Draw a Mermaid diagram for export. Mermaid is JS-only and runs in the webview, so we render it to SVG
// (as the preview does) and rasterize that SVG onto a <canvas>.
//
// `htmlLabels: false` is important: it makes Mermaid emit plain SVG <text>
// instead of <foreignObject> (HTML), which a canvas cannot rasterize. We also
// force a light theme so diagrams read well on white export pages.

import type { Drawing } from "../types";
import { canvasToDrawing, drawPage } from "./canvas";
import { renderDiagram } from "./diagram";

/** Draw the diagram with the given `source`, or throw. */
export async function drawMermaid(source: string): Promise<Drawing> {
  const { image, width, height } = await loadSvg(await renderForPaper(source));
  // At twice its size, so it prints crisp.
  return canvasToDrawing(width, height, 2, (ctx) => ctx.drawImage(image, 0, 0, width, height));
}

/** Copy a diagram as a picture, for other programs. */
export async function copyMermaid(source: string): Promise<void> {
  const draw = async (): Promise<Blob> => {
    const { image, width, height } = await loadSvg(await renderForPaper(source));
    const canvas = drawPage(width, height, 2, (ctx) => ctx.drawImage(image, 0, 0, width, height));
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("empty image"))), "image/png");
    });
  };
  // The promise is what goes there: it is allowed only right after a click.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": draw() })]);
}

function renderForPaper(source: string): Promise<string> {
  return renderDiagram(source, {
    theme: "neutral", // light, prints well on white paper
    flowchart: { htmlLabels: false },
    // Some diagram types read the flag at the top level too.
    htmlLabels: false,
  });
}

function loadSvg(svg: string): Promise<{ image: HTMLImageElement; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve({ image, ...svgSize(svg) });
    image.onerror = () => reject(new Error("failed to rasterize SVG"));
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

/** Intrinsic size of a Mermaid SVG — prefer the viewBox (width may be "100%"). */
function svgSize(svg: string): { width: number; height: number } {
  const el = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const vb = (el.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    return { width: vb[2], height: vb[3] };
  }
  const w = parseFloat(el.getAttribute("width") ?? "");
  const h = parseFloat(el.getAttribute("height") ?? "");
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { width: w, height: h };
  }
  return { width: 800, height: 600 };
}
