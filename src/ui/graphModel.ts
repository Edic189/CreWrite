// What the graph shows, and where there is room for its labels (no DOM).

import { noteName } from "../notesView.ts";
import type { GraphData } from "../types";
import type { LayoutNode } from "./graphLayout.ts";

export interface GraphNote extends LayoutNode {
  path: string;
  name: string;
  tags: string[];
  /** The notes it is linked with, in either direction. */
  linked: Set<GraphNote>;
}

export type Link = { source: GraphNote; target: GraphNote };

/** The notes of the vault, and the links between them. Two notes that link to each other
 * have one link. */
export function graphNotes({ nodes, edges }: GraphData): GraphNote[] {
  const notes = new Map<string, GraphNote>();
  for (const { id, tags } of nodes) {
    notes.set(id, { path: id, name: noteName(id), tags, linked: new Set(), x: 0, y: 0, vx: 0, vy: 0, fixed: false });
  }
  for (const { source, target } of edges) {
    const a = notes.get(source);
    const b = notes.get(target);
    if (!a || !b || a === b) continue;
    a.linked.add(b);
    b.linked.add(a);
  }
  return [...notes.values()];
}

/** The links among `notes`, each once. */
export function linksAmong(notes: GraphNote[]): Link[] {
  const order = new Map(notes.map((note, i) => [note, i]));
  return notes.flatMap((source, i) =>
    [...source.linked].filter((target) => (order.get(target) ?? -1) > i).map((target) => ({ source, target })),
  );
}

/** `note` and the notes that at most `steps` links lead to from it. */
export function around(note: GraphNote, steps: number): GraphNote[] {
  const found = new Set([note]);
  let last = [note];
  for (let step = 0; step < steps; step++) {
    last = last.flatMap((from) => [...from.linked]).filter((to) => !found.has(to) && found.add(to));
  }
  return [...found];
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const CELL = 48;

/** Boxes that are already drawn, for finding free places among many of them. */
export class TakenPlaces {
  private cells = new Map<string, Box[]>();

  /** Take the place of `box`, unless something is there. Returns whether it was free. */
  take(box: Box): boolean {
    const keys = this.keysOf(box);
    const isFree = keys.every((key) =>
      (this.cells.get(key) ?? []).every(
        (other) =>
          other.right <= box.left || other.left >= box.right || other.bottom <= box.top || other.top >= box.bottom,
      ),
    );
    if (isFree) this.add(box, keys);
    return isFree;
  }

  /** Take the place of `box`, whatever is there. */
  add(box: Box, keys = this.keysOf(box)): void {
    for (const key of keys) {
      const cell = this.cells.get(key);
      if (cell) cell.push(box);
      else this.cells.set(key, [box]);
    }
  }

  private keysOf({ left, top, right, bottom }: Box): string[] {
    const keys: string[] = [];
    for (let x = Math.floor(left / CELL); x <= Math.floor(right / CELL); x++) {
      for (let y = Math.floor(top / CELL); y <= Math.floor(bottom / CELL); y++) keys.push(`${x},${y}`);
    }
    return keys;
  }
}

/** How to place the notes in a window: `x * scale + left`, `y * scale + top`. */
export interface Camera {
  scale: number;
  left: number;
  top: number;
}

/** Shows all of `notes`, with `margin` around them. */
export function fit(notes: LayoutNode[], width: number, height: number, margin: number, maxScale: number): Camera {
  let box: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of notes) {
    box = {
      left: Math.min(box.left, x),
      top: Math.min(box.top, y),
      right: Math.max(box.right, x),
      bottom: Math.max(box.bottom, y),
    };
  }
  if (!notes.length) return { scale: 1, left: width / 2, top: height / 2 };
  const room = (size: number) => Math.max(size - 2 * margin, 50);
  const scale = Math.min(
    maxScale,
    room(width) / Math.max(box.right - box.left, 1),
    room(height) / Math.max(box.bottom - box.top, 1),
  );
  return {
    scale,
    left: width / 2 - ((box.left + box.right) / 2) * scale,
    top: height / 2 - ((box.top + box.bottom) / 2) * scale,
  };
}
