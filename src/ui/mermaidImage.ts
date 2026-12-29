// Draw a Mermaid diagram for export. Mermaid is JS-only and runs in the webview, so we render it to SVG
// (as the preview does) and rasterize that SVG onto a <canvas>.
//
// `htmlLabels: false` is important: it makes Mermaid emit plain SVG <text>
// instead of <foreignObject> (HTML), which a canvas cannot rasterize. We also
// force a light theme so diagrams read well on white export pages.

import type { Drawing } from "../types";
import { canvasToDrawing } from "./canvas";

let seq = 0;

/** Draw the diagram with the given `source`, or throw. */
export async function drawMermaid(source: string): Promise<Drawing> {
  const mermaid = (await import("mermaid")).default;
  // Every time: the settings are global, and the preview sets its own (dark).
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "neutral", // light, prints well on white paper
    suppressErrorRendering: true, // or a failed diagram stays on the page
    flowchart: { htmlLabels: false },
    // Some diagram types read the flag at the top level too.
    htmlLabels: false,
  });
  const { svg } = await mermaid.render(`export-mmd-${seq++}`, source);
  return await drawSvg(svg);
}

/** Draw an SVG string at twice its size, so it prints crisp. */
function drawSvg(svg: string): Promise<Drawing> {
  return new Promise((resolve, reject) => {
    const { width, height } = svgSize(svg);
    const img = new Image();
    img.onload = () => {
      try {
        resolve(canvasToDrawing(width, height, 2, (ctx) => ctx.drawImage(img, 0, 0, width, height)));
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    };
    img.onerror = () => reject(new Error("failed to rasterize SVG"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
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
