// What the page on which diagrams are put together (`designer.ts`) has to know about one
// kind of them. The page and its canvas are the same for all; what can be done with a
// flowchart is in `flowCraft.ts`, with a mind map in `mindCraft.ts`, and so on.

import type { MenuItem } from "./menu.ts";

/** A part of a diagram that can be chosen, like `node:A` or `event:3`. */
export type Entity = string;

/** A diagram after a change. */
export interface Changed {
  code: string;
  /** What is new in it, the most important first. */
  created: Entity[];
  /** What is to be chosen then, if not the first new one or the same as before. */
  chosen?: Entity[];
}

/** Why a change can't be made. */
export interface Problem {
  problem: string;
}

/** A place on the drawing, in its own units, and what is there. */
export interface Spot {
  entity: Entity | null;
  x: number;
  y: number;
}

/** How a part is drawn. */
export interface Part {
  /** What can be clicked. */
  elements: SVGGraphicsElement[];
  /** It gets a frame when it is chosen. The others get another color. */
  isBox: boolean;
  /** One of those that are joined with each other. They glide to their new places. */
  isNode?: boolean;
  /** What tells where it is, if not all its elements. */
  body?: SVGGraphicsElement;
  /** Its text, if that isn't in the middle of it. */
  label?: SVGGraphicsElement;
  /** Without a label, its text is at its top. */
  isTitled?: boolean;
}

/** What is shown while something is dragged. */
export interface Preview {
  /** What it would be joined with, or put in. */
  aimed?: Entity | null;
  /** A line from what is dragged to the pointer. */
  wire?: { hasHead: boolean; isLevel?: boolean };
  /** The height at which it would be put in between. */
  slot?: number;
}

/** A button over the drawing. */
export interface Tool {
  label: string;
  title: string;
  run: (el: HTMLButtonElement) => void;
  /** It opens a list. */
  opens?: boolean;
  /** A color to show on it, or null for none. */
  color?: string | null;
  icon?: "arrow";
  /** What the drawing takes directly too: it goes first when there's little room. */
  isExtra?: boolean;
  isDanger?: boolean;
}

/** Something on the left of the page, to click or to drag to its place. */
export interface Supply {
  name: string;
  /** On 44 × 28. */
  drawing: string;
  preview: (spot: Spot) => Preview;
  /** Without a place it goes to what is chosen. */
  put: (spot: Spot | null) => void;
  /** It goes with a part of the diagram, so an empty place says nothing. */
  needsPart?: boolean;
}

/** What a craft can use of the page. */
export interface Desk<Edit> {
  readonly selection: Entity[];
  /** Change the diagram, and go on with what is new in it. `left` is for when it stays as
   * it was: because it can't be so, or because it says the same already. */
  apply(edit: Edit, next?: (created: Entity[]) => void, left?: (isRefused: boolean) => void): void;
  select(entities: Entity[]): void;
  /** Have the text of a part written. */
  rename(entity: Entity): void;
  /** Let the next click say what this is to be joined with. */
  link(from: Entity): void;
  /** Where a part is on the drawing. */
  placeOf(entity: Entity): DOMRect | null;
  supply(supply: Supply): HTMLElement;
  /** Back to the drawing, after a list that was opened. */
  focus(): void;
}

export interface Span {
  start: number;
  end: number;
}

/** A table under the drawing that says the same, and takes what is written. */
export interface Table {
  readonly el: HTMLElement;
  /** The part that is being written in. */
  readonly current: Entity | null;
  /** A part can be here and not on the drawing, like a section without anything in it. */
  has(entity: Entity): boolean;
  select(entities: Entity[]): void;
  /** What can be added at a part, or at the end. */
  adding(at: Entity | null): MenuItem[];
}

export interface Craft<Edit> {
  /** What is on the left of the page. */
  readonly palette: HTMLElement;
  /** Shown while nothing is chosen. */
  readonly hint: string;
  readonly plusTitle: string;
  /** Parts are named by their order, so after an undo a name can mean another one. */
  readonly isNumbered: boolean;
  readonly table?: Table;

  /** Whether it is for this kind, as Mermaid calls it. */
  fits(type: string): boolean;
  /** Take what is drawn now. False if there is something in it that only the code can have. */
  read(source: string, db: unknown): boolean;
  partsOf(svg: SVGSVGElement): Map<Entity, Part>;
  textOf(entity: Entity): string;
  /** Where a part is in the code, and the other way round. */
  spansOf(entity: Entity): Span[];
  entityAt(offset: number): Entity | null;
  /** All that ⌘A chooses. */
  everything(): Entity[];
  tools(selection: Entity[]): Tool[];

  change(source: string, edit: Edit): Changed | Problem;
  /** Whether `edit` changed only what it says, by what Mermaid has read before and after. */
  isAsMeant(source: string, edit: Edit, before: unknown, after: unknown, created: Entity[]): boolean;

  /** Where the + is, for adding the next one. */
  plusAt(entity: Entity): "left" | "right" | "below" | null;
  /** The + was clicked. */
  addTo(entity: Entity): void;
  /** What to show while a part is dragged. Null if it can't be: then the drawing moves. */
  drag(entity: Entity, spot: Spot, isPlus: boolean): Preview | null;
  drop(entity: Entity, spot: Spot, isPlus: boolean): void;
  /** What was clicked after `Desk.link`. */
  join(from: Entity, spot: Spot): void;
  write(entity: Entity, text: string): void;
  /** Have the text of a part written, if not on the drawing. With `start`, that takes the
   * place of what is there. */
  rename?(entity: Entity, start?: string): void;
  /** Take what is being written there. */
  flush?(): void;
  remove(selection: Entity[]): void;
  /** Whether it had a use for the key. */
  onKey(e: KeyboardEvent, selection: Entity[]): boolean;
  /** Where the arrow keys go, if not to the nearest node. */
  neighbour?(entity: Entity | undefined, key: string): Entity | null;
}
