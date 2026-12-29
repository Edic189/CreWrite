// Graph View: a hand-rolled force-directed graph on <canvas>. No graph library —
// the layout itself is in `graphLayout.ts`. Cooling (alpha decay) settles it, and
// dragging a node reheats it.
//
// Interactions: scroll to zoom, drag the background to pan, drag a node to move
// it, click a node to open that note. Esc or the close button dismisses.

import type { GraphData } from "../types";
import { layoutRadius, seed, step, type LayoutNode } from "./graphLayout";
import { iconSvg } from "./icons";

interface SimNode extends LayoutNode {
  id: string;
  label: string;
  degree: number;
}

interface SimEdge {
  source: SimNode;
  target: SimNode;
}

/** Below this the layout stands still. */
const COLD = 0.01;
/** Labels drawn at once. More would only cover each other, and text is slow. */
const MAX_LABELS = 150;
/** Lines drawn in one go: fewer calls, but short enough paths to stay fast. */
const EDGE_BATCH = 100;
const MIN_SCALE = 0.05;

export interface GraphCallbacks {
  onOpenNote: (path: string) => void;
}

export class GraphView {
  private overlay: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  private nodes: SimNode[] = [];
  /** The same nodes, best connected first: the order they get labels in. */
  private byDegree: SimNode[] = [];
  private edges: SimEdge[] = [];

  // Logical (CSS-pixel) canvas size. All simulation/drawing happens in this
  // space; the context is pre-scaled by devicePixelRatio for crisp rendering.
  private viewW = 0;
  private viewH = 0;

  // Camera (world → screen): screen = (world * scale) + offset.
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;

  private alpha = 1; // simulation "temperature"
  private rafId: number | null = null;

  // Interaction state.
  private hover: SimNode | null = null;
  private dragNode: SimNode | null = null;
  private panning = false;
  private pointerMoved = false;
  private lastPointer = { x: 0, y: 0 };

  // Theme/accent colors, refreshed each time the graph opens (so a custom
  // accent or theme change is picked up). Defaults match the dark theme.
  private colors = {
    accent: "#4fa3ff",
    accentHover: "#7cc0ff",
    text: "#d4d4d4",
    textDim: "rgba(212,212,212,0.85)",
  };

  constructor(mount: HTMLElement, private cb: GraphCallbacks) {
    this.overlay = document.createElement("div");
    this.overlay.className = "graph-overlay";
    this.overlay.hidden = true;
    this.overlay.innerHTML = `
      <div class="graph-toolbar">
        <span class="graph-title">Graph View</span>
        <button class="graph-close" title="Close (Esc)">${iconSvg("close")}</button>
      </div>
    `;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "graph-canvas";
    this.overlay.appendChild(this.canvas);
    mount.appendChild(this.overlay);

    this.ctx = this.canvas.getContext("2d")!;

    this.overlay
      .querySelector<HTMLButtonElement>(".graph-close")!
      .addEventListener("click", () => this.close());

    this.bindInteractions();
  }

  /** Load data and show the overlay. */
  open(data: GraphData): void {
    // Show first, THEN measure — a hidden element reports a 0×0 rect.
    this.overlay.hidden = false;
    this.refreshColors(); // pick up the current theme / custom accent
    const { width, height } = this.sizeCanvas();

    const map = new Map<string, SimNode>();
    this.nodes = data.nodes.map((n) => {
      const node: SimNode = {
        id: n.id,
        label: n.label,
        degree: n.degree,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        fixed: false,
      };
      map.set(n.id, node);
      return node;
    });
    seed(this.nodes, width / 2, height / 2);
    this.byDegree = [...this.nodes].sort((a, b) => b.degree - a.degree);
    this.edges = data.edges
      .map((e) => ({ source: map.get(e.source), target: map.get(e.target) }))
      .filter((e): e is SimEdge => !!e.source && !!e.target);

    // Start zoomed out far enough to see a big vault whole.
    const fit = (0.45 * Math.min(width, height)) / layoutRadius(this.nodes.length || 1);
    this.scale = Math.min(1, Math.max(MIN_SCALE, fit));
    this.offsetX = (width / 2) * (1 - this.scale);
    this.offsetY = (height / 2) * (1 - this.scale);
    this.hover = null;
    this.alpha = 1;
    this.startLoop();
  }

  close(): void {
    this.overlay.hidden = true;
    this.stopLoop();
  }

  get isOpen(): boolean {
    return !this.overlay.hidden;
  }

  /** Cache the current theme/accent colors from CSS (called on open). */
  private refreshColors(): void {
    const cs = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
    this.colors = {
      accent: read("--accent", "#4fa3ff"),
      accentHover: read("--accent-hover", "#7cc0ff"),
      text: read("--text", "#d4d4d4"),
      textDim: read("--text-dim", "rgba(212,212,212,0.85)"),
    };
  }

  private draw(): void {
    const { ctx } = this;
    // clearRect runs through the dpr-scaled transform, so use logical size.
    ctx.clearRect(0, 0, this.viewW, this.viewH);
    ctx.save();
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    // What is on screen, in world coordinates.
    const { x: left, y: top } = this.screenToWorld(0, 0);
    const { x: right, y: bottom } = this.screenToWorld(this.viewW, this.viewH);

    // Edges — a faint wash of the accent, so they read on any theme.
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.strokeStyle = this.colors.accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let lines = 0;
    for (const { source: a, target: b } of this.edges) {
      if (a.x < left && b.x < left) continue;
      if (a.x > right && b.x > right) continue;
      if (a.y < top && b.y < top) continue;
      if (a.y > bottom && b.y > bottom) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      if (++lines % EDGE_BATCH === 0) {
        ctx.stroke();
        ctx.beginPath();
      }
    }
    ctx.stroke();
    ctx.restore();

    // Nodes.
    const margin = 20; // more than the biggest node
    const visible = (n: SimNode) =>
      n.x > left - margin && n.x < right + margin && n.y > top - margin && n.y < bottom + margin;
    ctx.fillStyle = this.colors.accent;
    for (const n of this.nodes) {
      if (visible(n)) this.dot(n);
    }

    // Labels for well-connected nodes, or all when zoomed in, as far as there is
    // room for them.
    ctx.font = `${12 / this.scale + 2}px -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillStyle = this.colors.textDim;
    let labels = 0;
    for (const n of this.byDegree) {
      if (labels >= MAX_LABELS || (n.degree < 2 && this.scale <= 1.4)) break;
      if (n === this.hover || !visible(n)) continue;
      ctx.fillText(n.label, n.x, n.y - this.radius(n) - 4);
      labels++;
    }

    // The one under the pointer goes on top.
    if (this.hover) {
      ctx.fillStyle = this.colors.accentHover;
      this.dot(this.hover);
      ctx.fillStyle = this.colors.text;
      ctx.fillText(this.hover.label, this.hover.x, this.hover.y - this.radius(this.hover) - 4);
    }
    ctx.restore();
  }

  private dot(n: SimNode): void {
    this.ctx.beginPath();
    this.ctx.arc(n.x, n.y, this.radius(n), 0, Math.PI * 2);
    this.ctx.fill();
  }

  private loop = (): void => {
    // Panning, zooming and hovering only redraw: a settled layout stays put.
    if (this.alpha > COLD) {
      step(this.nodes, this.edges, this.viewW / 2, this.viewH / 2, this.alpha);
      this.alpha *= 0.992; // cool down
    }
    this.draw();
    // Keep animating while warm or while the user is interacting.
    if (this.alpha > COLD || this.dragNode) {
      this.rafId = requestAnimationFrame(this.loop);
    } else {
      this.rafId = null;
    }
  };

  private startLoop(): void {
    if (this.rafId === null) this.rafId = requestAnimationFrame(this.loop);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private reheat(): void {
    this.alpha = Math.max(this.alpha, 0.3);
    this.startLoop();
  }

  // --- Geometry / hit-testing --------------------------------------------

  private radius(n: SimNode): number {
    return 4 + Math.min(10, n.degree * 1.5);
  }

  private sizeCanvas(): { width: number; height: number } {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    // Fall back to the viewport if layout hasn't settled yet (rect can be 0
    // for a frame right after un-hiding).
    const width = rect.width || window.innerWidth;
    const height = rect.height || window.innerHeight - 44;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.viewW = width;
    this.viewH = height;
    return { width, height };
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (sy - this.offsetY) / this.scale,
    };
  }

  private nodeAt(sx: number, sy: number): SimNode | null {
    const { x, y } = this.screenToWorld(sx, sy);
    // Reverse order so topmost (last-drawn) wins.
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const n = this.nodes[i];
      const r = this.radius(n) + 3;
      if ((n.x - x) ** 2 + (n.y - y) ** 2 <= r * r) return n;
    }
    return null;
  }

  // --- Interaction --------------------------------------------------------

  private bindInteractions(): void {
    const c = this.canvas;

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      const { x: sx, y: sy } = this.localPoint(e);
      this.pointerMoved = false;
      this.lastPointer = { x: sx, y: sy };
      const node = this.nodeAt(sx, sy);
      if (node) {
        this.dragNode = node;
        node.fixed = true;
      } else {
        this.panning = true;
      }
    });

    c.addEventListener("pointermove", (e) => {
      const { x: sx, y: sy } = this.localPoint(e);
      const dx = sx - this.lastPointer.x;
      const dy = sy - this.lastPointer.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) this.pointerMoved = true;

      if (this.dragNode) {
        const w = this.screenToWorld(sx, sy);
        this.dragNode.x = w.x;
        this.dragNode.y = w.y;
        this.reheat();
      } else if (this.panning) {
        this.offsetX += dx;
        this.offsetY += dy;
        this.startLoop();
      } else {
        const prev = this.hover;
        this.hover = this.nodeAt(sx, sy);
        c.style.cursor = this.hover ? "pointer" : "default";
        if (prev !== this.hover) this.startLoop();
      }
      this.lastPointer = { x: sx, y: sy };
    });

    const endPointer = (e: PointerEvent) => {
      const { x: sx, y: sy } = this.localPoint(e);
      if (this.dragNode) {
        this.dragNode.fixed = false;
        // A press without movement = a click → open the note.
        if (!this.pointerMoved) {
          const id = this.dragNode.id;
          this.dragNode = null;
          this.close();
          this.cb.onOpenNote(id);
          return;
        }
      } else if (this.panning && !this.pointerMoved) {
        const node = this.nodeAt(sx, sy);
        if (node) {
          this.close();
          this.cb.onOpenNote(node.id);
          return;
        }
      }
      this.dragNode = null;
      this.panning = false;
    };
    c.addEventListener("pointerup", endPointer);
    c.addEventListener("pointercancel", () => {
      if (this.dragNode) this.dragNode.fixed = false;
      this.dragNode = null;
      this.panning = false;
    });

    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const { x: sx, y: sy } = this.localPoint(e);
        const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
        const newScale = Math.min(4, Math.max(MIN_SCALE, this.scale * factor));
        // Zoom toward the cursor: keep the world point under the cursor fixed.
        const world = this.screenToWorld(sx, sy);
        this.scale = newScale;
        this.offsetX = sx - world.x * this.scale;
        this.offsetY = sy - world.y * this.scale;
        this.startLoop();
      },
      { passive: false },
    );

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) this.close();
    });

    window.addEventListener("resize", () => {
      if (this.isOpen) {
        this.sizeCanvas();
        this.startLoop();
      }
    });
  }

  private localPoint(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
}
