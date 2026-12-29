import assert from "node:assert/strict";
import test from "node:test";

import { arrange, crossings, layoutRadius, repel, seed, step, type LayoutNode } from "../src/ui/graphLayout.ts";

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
  for (let i = 0; i < 50; i++) step(nodes, [], 1);
  for (const n of nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
  assert.ok(Math.hypot(nodes[0].x - nodes[1].x, nodes[0].y - nodes[1].y) > 50);
  assert.ok(Math.hypot(nodes[1].x - nodes[2].x, nodes[1].y - nodes[2].y) > 50);
});

test("settles within its radius, linked notes nearer than others", () => {
  const random = randoms(3);
  const nodes = Array.from({ length: 300 }, () => node(0, 0));
  const edges = Array.from({ length: 300 }, (_, i) => ({
    source: nodes[i],
    target: nodes[Math.floor(random() * 300)],
  })).filter((e) => e.source !== e.target);
  seed(nodes, edges);
  nodes[0].fixed = true;
  const held = { ...nodes[0] };
  for (let alpha = 1; alpha > 0.01; alpha *= 0.992) step(nodes, edges, alpha);

  assert.deepEqual([nodes[0].x, nodes[0].y], [held.x, held.y]);
  const radius = layoutRadius(300);
  for (const n of nodes) assert.ok(Math.hypot(n.x, n.y) < 1.3 * radius);
  const mean = (d: number[]) => d.reduce((a, b) => a + b, 0) / d.length;
  const linked = mean(edges.map((e) => Math.hypot(e.source.x - e.target.x, e.source.y - e.target.y)));
  const any = mean(nodes.map((n, i) => Math.hypot(n.x - nodes[(i + 150) % 300].x, n.y - nodes[(i + 150) % 300].y)));
  assert.ok(linked < 0.7 * any, `${linked} vs ${any}`);
});

test("5000 notes take a small part of a frame's time", () => {
  const nodes = Array.from({ length: 5000 }, () => node(0, 0));
  seed(nodes, []);
  for (let i = 0; i < 5; i++) step(nodes, [], 1);
  const start = performance.now();
  for (let i = 0; i < 10; i++) step(nodes, [], 1);
  const each = (performance.now() - start) / 10;
  console.log(`one step: ${each.toFixed(1)} ms`);
  assert.ok(each < 150, `${each} ms`); // loose, for slow machines
});

/** Notes linked as a tree: it can be drawn without lines that cross. */
function tree(count: number) {
  const nodes = Array.from({ length: count }, () => node(0, 0));
  return { nodes, edges: nodes.slice(1).map((source, i) => ({ source, target: nodes[Math.floor(i / 2)] })) };
}

test("counts the lines that cross", () => {
  const [a, b, c, d] = [node(0, 0), node(10, 10), node(0, 10), node(10, 0)];
  assert.equal(crossings([{ source: a, target: b }, { source: c, target: d }]), 1);
  assert.equal(crossings([{ source: a, target: c }, { source: b, target: d }]), 0);
  assert.equal(crossings([{ source: a, target: b }, { source: a, target: d }]), 0, "they only meet");
});

test("a small tree is laid out without lines that cross, always the same", () => {
  const [one, two] = [tree(16), tree(16)];
  assert.ok(arrange(one.nodes, one.edges));
  assert.equal(crossings(one.edges), 0);
  Object.assign(two.nodes[3], { x: 500, y: -90, vx: 7 });
  arrange(two.nodes, two.edges);
  assert.deepEqual(two.nodes.map(({ x, y }) => [x, y]), one.nodes.map(({ x, y }) => [x, y]));
});

test("notes without links start around the others", () => {
  const { nodes, edges } = tree(20);
  const lone = [node(0, 0), node(0, 0), node(0, 0)];
  seed([...lone, ...nodes], edges);
  const furthest = Math.max(...nodes.map(({ x, y }) => Math.hypot(x, y)));
  for (const { x, y } of lone) assert.ok(Math.hypot(x, y) > furthest);
  assert.equal(new Set([...lone, ...nodes].map(({ x, y }) => `${x.toFixed(3)} ${y.toFixed(3)}`)).size, 23);
});

test("too many notes are only placed", () => {
  const { nodes, edges } = tree(1000);
  assert.ok(!arrange(nodes, edges));
  assert.ok(nodes.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));
  assert.ok(arrange([], []), "nothing to do");
});

test("a long chain of notes doesn't burst apart", () => {
  const nodes = Array.from({ length: 1500 }, () => node(0, 0));
  const edges = nodes.slice(1).map((source, i) => ({ source, target: nodes[i] }));
  arrange(nodes, edges);
  for (let i = 0, alpha = 1; i < 30; i++, alpha *= 0.992) step(nodes, edges, alpha);
  const furthest = Math.max(...nodes.map(({ x, y }) => Math.hypot(x, y)));
  assert.ok(furthest < 3 * layoutRadius(1500), `${furthest}`);
});
