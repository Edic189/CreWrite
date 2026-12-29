// The graph view's layout: a spring-electrical model. Edges pull connected notes
// together, all notes push each other apart, and a weak gravity keeps everything
// centred. The push is worked out with a quadtree (Barnes–Hut): notes that are
// far away count as one, so thousands of them still move smoothly.

export interface LayoutNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Held by the user: the layout doesn't move it. */
  fixed: boolean;
}

export interface LayoutEdge {
  source: LayoutNode;
  target: LayoutNode;
}

const REPULSION = 9000;
const SPRING_LENGTH = 90;
const SPRING_STIFFNESS = 0.02;
const GRAVITY = 0.015;
const DAMPING = 0.85;
/** The most that a note moves in one step (px). */
const MAX_SPEED = 60;
/** Nearer than this (squared, px), notes push no harder: or they'd fly off. */
const MIN_DISTANCE_SQ = 4;
/** A square seen under a smaller angle than this counts as one note. */
const THETA_SQ = 0.8 * 0.8;
/** Notes at (nearly) the same place are not worth telling apart any further. */
const MAX_DEPTH = 24;

/** How far from the centre `count` notes spread before gravity holds them. */
export function layoutRadius(count: number): number {
  return Math.cbrt((count * REPULSION) / GRAVITY);
}

/** Place the nodes for a start around (0, 0), like branches: each one further out than
 * one it is linked with, in the same direction. So few lines cross from the beginning.
 * Those without links go around all the others. */
export function seed(nodes: LayoutNode[], edges: LayoutEdge[]): void {
  const linked = new Map(nodes.map((node) => [node, [] as LayoutNode[]]));
  for (const { source, target } of edges) {
    linked.get(source)!.push(target);
    linked.get(target)!.push(source);
  }
  // Everywhere equally dense: from a tighter start they would burst apart.
  const put = (node: LayoutNode, i: number, angle: number) => {
    const r = layoutRadius(nodes.length) * 0.8 * Math.sqrt(i / nodes.length);
    Object.assign(node, { x: r * Math.cos(angle), y: r * Math.sin(angle), vx: 0, vy: 0 });
  };

  // Every branch starts with the note that has the most links.
  const lone = nodes.filter((node) => !linked.get(node)!.length);
  const byLinks = nodes.filter((node) => linked.get(node)!.length);
  byLinks.sort((a, b) => linked.get(b)!.length - linked.get(a)!.length);
  const depths = new Map<LayoutNode, number>();
  const further = new Map<LayoutNode, LayoutNode[]>();
  const starts: LayoutNode[] = [];
  const order: LayoutNode[] = []; // a note is always after the one it branches from
  for (const start of byLinks) {
    if (depths.has(start)) continue;
    starts.push(start);
    depths.set(start, 0);
    const branch = [start];
    for (const node of branch) {
      const next = linked.get(node)!.filter((to) => !depths.has(to) && depths.set(to, depths.get(node)! + 1));
      further.set(node, next);
      for (const to of next) branch.push(to);
    }
    for (const node of branch) order.push(node);
  }

  // The more ends a branch has, the more of the circle it gets.
  const ends = new Map<LayoutNode, number>();
  const sum = (list: LayoutNode[]) => list.reduce((total, node) => total + ends.get(node)!, 0);
  for (const node of [...order].reverse()) ends.set(node, Math.max(1, sum(further.get(node)!)));
  const sectors = new Map<LayoutNode, { from: number; size: number }>();
  const divide = (list: LayoutNode[], from: number, size: number) => {
    const total = sum(list);
    for (const node of list) {
      const part = (size * ends.get(node)!) / total;
      sectors.set(node, { from, size: part });
      from += part;
    }
  };
  divide(starts, 0, 2 * Math.PI);
  for (const node of order) {
    const { from, size } = sectors.get(node)!;
    divide(further.get(node)!, from, size);
  }
  order.sort((a, b) => depths.get(a)! - depths.get(b)!);
  order.forEach((node, i) => {
    const { from, size } = sectors.get(node)!;
    put(node, i, from + size / 2);
  });
  const golden = Math.PI * (3 - Math.sqrt(5));
  lone.forEach((node, i) => put(node, order.length + i, i * golden));
}

/** Move everything one step, around (0, 0). `alpha` (1 → 0) is how freely it still moves. */
export function step(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  alpha: number,
): void {
  repel(nodes);

  for (const { source, target } of edges) {
    const dx = target.x - source.x;
    const dy = target.y - source.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const pull = ((dist - SPRING_LENGTH) * SPRING_STIFFNESS) / dist;
    source.vx += dx * pull;
    source.vy += dy * pull;
    target.vx -= dx * pull;
    target.vy -= dy * pull;
  }

  for (const n of nodes) {
    if (n.fixed) {
      n.vx = 0;
      n.vy = 0;
      continue;
    }
    n.vx = (n.vx - n.x * GRAVITY) * DAMPING;
    n.vy = (n.vy - n.y * GRAVITY) * DAMPING;
    const slower = Math.min(1, MAX_SPEED / (Math.hypot(n.vx, n.vy) || 1));
    n.vx *= slower;
    n.vy *= slower;
    n.x += n.vx * alpha;
    n.y += n.vy * alpha;
  }
}

/** Below this the layout stands still. */
export const COLD = 0.01;
/** What `alpha` is multiplied with after each step. Faster, and more lines cross. */
export const COOLING = 0.992;
/** How many notes are laid out in one go, and how often at most. */
const AT_ONCE = 400;
const MAX_TRIES = 20;

/** Lay out all of it at once, around (0, 0): from several starts, to keep the one where
 * the fewest lines cross. The same notes always get the same places. With too many
 * notes for that, it only places them for `step` and returns false. */
export function arrange(nodes: LayoutNode[], edges: LayoutEdge[]): boolean {
  let random = 1;
  const shuffled = <T>(list: T[]): T[] => {
    const out = [...list];
    for (let last = out.length - 1; last > 0; last--) {
      random = (random * 16807) % 2147483647;
      const other = random % (last + 1);
      [out[last], out[other]] = [out[other], out[last]];
    }
    return out;
  };
  seed(nodes, edges);
  const tries = Math.min(MAX_TRIES, Math.floor(AT_ONCE / Math.max(nodes.length, 1)));
  let best: { x: number; y: number }[] = [];
  let fewest = Infinity;
  for (let i = 0; i < tries && fewest > 0; i++) {
    if (i > 0) seed(shuffled(nodes), shuffled(edges));
    for (let alpha = 1; alpha > COLD; alpha *= COOLING) step(nodes, edges, alpha);
    const count = crossings(edges);
    if (count < fewest) {
      fewest = count;
      best = nodes.map(({ x, y }) => ({ x, y }));
    }
  }
  best.forEach((place, i) => Object.assign(nodes[i], place));
  return tries > 0;
}

/** How many pairs of lines cross. */
export function crossings(edges: LayoutEdge[]): number {
  const side = (a: LayoutNode, b: LayoutNode, c: LayoutNode) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
  let count = 0;
  edges.forEach(({ source: a, target: b }, i) => {
    for (let j = i + 1; j < edges.length; j++) {
      const { source: c, target: d } = edges[j];
      if (a === c || a === d || b === c || b === d) continue;
      if (side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)) count++;
    }
  });
  return count;
}

/** One square of the quadtree. */
interface Cell {
  /** How many notes are in it, and the sum of their positions. */
  count: number;
  sumX: number;
  sumY: number;
  /** The four quarters, once it has more than one note. */
  quarters: (Cell | null)[] | null;
  /** The notes themselves, while it isn't divided. */
  nodes: number[];
}

function newCell(): Cell {
  return { count: 0, sumX: 0, sumY: 0, quarters: null, nodes: [] };
}

/** Add to each node's speed the push it gets from all the others. */
export function repel(nodes: LayoutNode[]): void {
  if (nodes.length < 2) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of nodes) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const size = Math.max(maxX - minX, maxY - minY) + 1;
  const root = newCell();
  for (let i = 0; i < nodes.length; i++) insert(root, nodes, i, minX, minY, size);

  // Squares still to look at for the current node, with their sizes.
  const cells: Cell[] = [];
  const sizes: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    let fx = 0;
    let fy = 0;
    cells.push(root);
    sizes.push(size);
    while (cells.length > 0) {
      const cell = cells.pop()!;
      const cellSize = sizes.pop()!;
      if (cell.quarters) {
        const dx = node.x - cell.sumX / cell.count;
        const dy = node.y - cell.sumY / cell.count;
        const distSq = dx * dx + dy * dy;
        if (cellSize * cellSize < THETA_SQ * distSq) {
          const push = (REPULSION * cell.count) / (distSq * Math.sqrt(distSq));
          fx += dx * push;
          fy += dy * push;
        } else {
          for (const quarter of cell.quarters) {
            if (quarter) {
              cells.push(quarter);
              sizes.push(cellSize / 2);
            }
          }
        }
        continue;
      }
      for (const j of cell.nodes) {
        if (j === i) continue;
        let dx = node.x - nodes[j].x;
        let dy = node.y - nodes[j].y;
        if (dx === 0 && dy === 0) {
          // In the same spot: any direction does, opposite for the two.
          const angle = i + j;
          dx = (i < j ? 0.1 : -0.1) * Math.cos(angle);
          dy = (i < j ? 0.1 : -0.1) * Math.sin(angle);
        }
        const distSq = dx * dx + dy * dy;
        const push = REPULSION / (Math.max(distSq, MIN_DISTANCE_SQ) * Math.sqrt(distSq));
        fx += dx * push;
        fy += dy * push;
      }
    }
    node.vx += fx;
    node.vy += fy;
  }
}

function insert(root: Cell, nodes: LayoutNode[], i: number, left: number, top: number, size: number): void {
  const { x, y } = nodes[i];
  let cell = root;
  for (let depth = 0; ; depth++) {
    cell.count++;
    cell.sumX += x;
    cell.sumY += y;
    size /= 2;
    if (!cell.quarters) {
      if (cell.nodes.length === 0 || depth >= MAX_DEPTH) {
        cell.nodes.push(i);
        return;
      }
      // A second note: divide, and move the first one down.
      const first = cell.nodes.pop()!;
      const { x: fx, y: fy } = nodes[first];
      const down = newCell();
      down.count = 1;
      down.sumX = fx;
      down.sumY = fy;
      down.nodes.push(first);
      cell.quarters = [null, null, null, null];
      cell.quarters[(fx >= left + size ? 1 : 0) + (fy >= top + size ? 2 : 0)] = down;
    }
    const right = x >= left + size;
    const bottom = y >= top + size;
    const at = (right ? 1 : 0) + (bottom ? 2 : 0);
    if (right) left += size;
    if (bottom) top += size;
    cell = cell.quarters[at] ??= newCell();
  }
}
