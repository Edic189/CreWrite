import assert from "node:assert/strict";
import test from "node:test";

import { layoutRadius, repel, seed, step, type LayoutNode } from "../src/ui/graphLayout.ts";

const node = (x: number, y: number): LayoutNode => ({ x, y, vx: 0, vy: 0, fixed: false });

/** Repeatable "random" numbers from 0 to 1. */
function randoms(seedValue: number): () => number {
  let s = seedValue;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

/** The push on each node, added up pair by pair. */
function exact(nodes: LayoutNode[]): { x: number; y: number }[] {
  return nodes.map((a) => {
    let x = 0, y = 0;
    for (const b of nodes) {
      if (a === b) continue;
      const dx = a.x - b.x, dy = a.y - b.y;
      const d = Math.hypot(dx, dy);
      const push = 9000 / (Math.max(d * d, 4) * d);
      x += dx * push;
      y += dy * push;
    }
    return { x, y };
  });
}

test("the push is close to the exact one", () => {
  const random = randoms(7);
  const nodes = Array.from({ length: 800 }, () => node(random() * 2000, random() ** 3 * 2000));
  const want = exact(nodes);
  repel(nodes);
  let error = 0, total = 0;
  nodes.forEach((n, i) => {
    error += Math.hypot(n.vx - want[i].x, n.vy - want[i].y);
    total += Math.hypot(want[i].x, want[i].y);
  });
  assert.ok(error / total < 0.05, `off by ${((100 * error) / total).toFixed(1)}%`);
});

test("notes in the same spot come apart", () => {
  const nodes = [node(5, 5), node(5, 5), node(5, 5)];
  for (let i = 0; i < 50; i++) step(nodes, [], 0, 0, 1);
  for (const n of nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
  assert.ok(Math.hypot(nodes[0].x - nodes[1].x, nodes[0].y - nodes[1].y) > 50);
  assert.ok(Math.hypot(nodes[1].x - nodes[2].x, nodes[1].y - nodes[2].y) > 50);
});

test("settles within its radius, linked notes nearer than others", () => {
  const random = randoms(3);
  const nodes = Array.from({ length: 300 }, () => node(0, 0));
  seed(nodes, 400, 300);
  const edges = Array.from({ length: 300 }, (_, i) => ({
    source: nodes[i],
    target: nodes[Math.floor(random() * 300)],
  })).filter((e) => e.source !== e.target);
  nodes[0].fixed = true;
  const held = { ...nodes[0] };
  for (let alpha = 1; alpha > 0.01; alpha *= 0.992) step(nodes, edges, 400, 300, alpha);

  assert.deepEqual([nodes[0].x, nodes[0].y], [held.x, held.y]);
  const radius = layoutRadius(300);
  for (const n of nodes) assert.ok(Math.hypot(n.x - 400, n.y - 300) < 1.3 * radius);
  const mean = (d: number[]) => d.reduce((a, b) => a + b, 0) / d.length;
  const linked = mean(edges.map((e) => Math.hypot(e.source.x - e.target.x, e.source.y - e.target.y)));
  const any = mean(nodes.map((n, i) => Math.hypot(n.x - nodes[(i + 150) % 300].x, n.y - nodes[(i + 150) % 300].y)));
  assert.ok(linked < 0.7 * any, `${linked} vs ${any}`);
});

test("5000 notes take a small part of a frame's time", () => {
  const nodes = Array.from({ length: 5000 }, () => node(0, 0));
  seed(nodes, 0, 0);
  for (let i = 0; i < 5; i++) step(nodes, [], 0, 0, 1);
  const start = performance.now();
  for (let i = 0; i < 10; i++) step(nodes, [], 0, 0, 1);
  const each = (performance.now() - start) / 10;
  console.log(`one step: ${each.toFixed(1)} ms`);
  assert.ok(each < 150, `${each} ms`); // loose, for slow machines
});
