// What can be done with a sequence diagram on its drawing. The changes themselves are in
// `sequence.ts`. There time goes down, so where something is put says when it happens.

import { type Control, make, switchControl } from "./controls.ts";
import type { Changed, Craft, Desk, Entity, Part, Preview, Problem, Span, Spot, Tool } from "./craft.ts";
import { widen } from "./flowCraft.ts";
import { type MenuItem, openMenu } from "./menu.ts";
import { keys } from "./mindCraft.ts";
import {
  type BlockWord,
  blockOf,
  change,
  entityOfRow,
  eventOf,
  isAsMeant,
  isUnderstood,
  modelRows,
  NEW_MESSAGE,
  NEXT_PART,
  type NotePlacement,
  partAt,
  participantEntity,
  participantId,
  type ParticipantType,
  partSpan,
  partText,
  readSequence,
  rowsOf,
  type SeqEdit,
  type Sequence,
} from "./sequence.ts";
import { choices, type Choice } from "./shapes.ts";

const KINDS: Choice<ParticipantType>[] = [
  { id: "participant", name: "Participant", drawing: '<path d="M6 3h32v12H6zM22 15v11"/>' },
  { id: "actor", name: "Person", drawing: '<circle cx="22" cy="6" r="4"/><path d="M22 10v9M14 13h16M22 19l-6 7M22 19l6 7"/>' },
  { id: "database", name: "Database", drawing: '<path d="M12 6c0-4 20-4 20 0v16c0 4-20 4-20 0zM12 6c0 4 20 4 20 0"/>' },
  { id: "queue", name: "Queue", drawing: '<path d="M10 7h24c4 0 4 14 0 14H10c-4 0-4-14 0-14zM34 7c-4 0-4 14 0 14"/>' },
  { id: "collections", name: "Collection", drawing: '<path d="M7 8h25v15H7zM12 8V4h25v15h-5"/>' },
  { id: "boundary", name: "Boundary", drawing: '<circle cx="26" cy="14" r="9"/><path d="M17 14H8M8 6v16"/>' },
  { id: "control", name: "Control", drawing: '<circle cx="22" cy="15" r="9"/><path d="M26 3l-5 3 5 3"/>' },
  { id: "entity", name: "Entity", drawing: '<circle cx="22" cy="12" r="9"/><path d="M12 25h20"/>' },
];
const BLOCKS: (Choice<BlockWord> & { what: string })[] = [
  { id: "loop", name: "Loop", what: "again and again", drawing: '<path d="M5 4h34v20H5zM5 11h10l4-3V4"/>' },
  { id: "alt", name: "Either or", what: "one or the other", drawing: '<path d="M5 4h34v20H5z"/><path d="M5 14h34" stroke-dasharray="3 3"/>' },
  { id: "opt", name: "Maybe", what: "only if needed", drawing: '<path d="M5 4h34v20H5z" stroke-dasharray="4 3"/>' },
  { id: "par", name: "At once", what: "at the same time", drawing: '<path d="M5 4h34v20H5zM18 9v10M26 9v10"/>' },
];
const MORE_BLOCKS: typeof BLOCKS = [
  { id: "critical", name: "Critical", what: "has to work", drawing: "" },
  { id: "break", name: "Break", what: "it ends here", drawing: "" },
];
const MESSAGE = '<path d="M5 14h32M31 9l7 5-7 5"/>';
const NOTE = '<path d="M8 4h22l6 6v14H8zM30 4v6h6"/>';

const HEADS: [end: string, name: string, full: string, dashed: string][] = [
  ["arrow", "Arrow →", "->>", "-->>"],
  ["none", "No arrow —", "->", "-->"],
  ["both", "Both ways ↔", "<<->>", "<<-->>"],
  ["cross", "Cross —×", "-x", "--x"],
  ["open", "Without waiting —)", "-)", "--)"],
];
const SIDES: [NotePlacement, string][] = [["over", "Over it"], ["left of", "On the left"], ["right of", "On the right"]];

/** How far beside the last participant a new one is meant. */
const BESIDE = 30;

export class SequenceCraft implements Craft<SeqEdit> {
  readonly palette = make("div", "designer-palette");
  readonly hint = "Drag from one line to another for a message. Drag a message up or down to change when it happens.";
  readonly plusTitle = "Add the next one (Tab)";
  readonly isNumbered = true;
  private numbers: Control<boolean>;
  private seq!: Sequence;
  /** What the rows are called in the drawing. */
  private names: string[] = [];
  /** Where the lines of the participants are, and where these are over. */
  private lines: { id: string; x: number }[] = [];

  constructor(private desk: Desk<SeqEdit>) {
    const people = KINDS.slice(0, 3).map(({ id, name, drawing }) =>
      desk.supply({ name, drawing, preview: () => ({}), put: () => this.addParticipant(id) }),
    );
    const message = desk.supply({
      name: "Message",
      drawing: MESSAGE,
      preview: (spot) => ({ aimed: this.nearest(spot), slot: this.slotAt(this.rowAt(spot)) }),
      put: (spot) => this.addMessage(spot),
    });
    const note = desk.supply({
      name: "Note",
      drawing: NOTE,
      preview: (spot) => ({ aimed: this.nearest(spot), slot: this.slotAt(this.rowAt(spot)) }),
      put: (spot) => this.addNote(spot),
    });
    const blocks = BLOCKS.map(({ id, name, drawing }) =>
      desk.supply({
        name,
        drawing,
        preview: (spot) => (this.isRow(spot.entity) ? { aimed: spot.entity } : { slot: this.slotAt(this.rowAt(spot)) }),
        put: (spot) => this.addBlock(id, spot),
      }),
    );
    this.numbers = switchControl(() => desk.apply({ type: "numbers" }));
    this.palette.append(
      make("div", "side-heading", "Add"),
      make("div", "designer-shapes", ...people, message, note, ...blocks),
      make("label", "designer-switch", make("span", "", "Number the messages"), this.numbers.el),
      make("div", "side-heading", "Keys"),
      keys([["Tab", "Add an answer"], ["⌥ ↑ ↓", "Move a message"], ["⌥ ← →", "Move a participant"]]),
    );
  }

  fits(type: string): boolean {
    return type === "sequence";
  }

  read(source: string, db: unknown): boolean {
    const seq = readSequence(source);
    if (!seq || !isUnderstood(seq, db)) return false;
    this.seq = seq;
    this.names = modelRows(db).map(({ id }) => `i${id}`);
    this.numbers.set(seq.graph.autonumber.enabled);
    return true;
  }

  // --- The drawing ----------------------------------------------------------

  partsOf(svg: SVGSVGElement): Map<Entity, Part> {
    const { seq } = this;
    const parts = new Map<Entity, Part>();
    const rowOf = new Map(this.names.map((name, row) => [name, row]));
    const [left] = (svg.getAttribute("viewBox") ?? "0").split(/[\s,]+/).map(Number);

    const lines = [...svg.querySelectorAll<SVGLineElement>("[data-et='life-line']")];
    this.lines = [];
    const middles: number[] = [];
    for (const { id } of seq.graph.participants) {
      const line = lines.find(({ dataset }) => dataset.id === id);
      const head = [...svg.querySelectorAll<SVGGElement>("[data-et='participant']")].find(({ dataset }) => dataset.id === id);
      if (!line || !head) continue;
      const foot = [...svg.querySelectorAll<SVGGraphicsElement>(".actor-bottom")].find((other) => other.getAttribute("name") === id);
      const elements = [line, widen(line), head];
      if (foot) elements.push(foot.tagName === "g" ? foot : (foot.closest<SVGGElement>("g") ?? foot));
      parts.set(participantEntity(id), { elements, isBox: true, body: head, label: head.querySelector<SVGTextElement>("text") ?? undefined });
      const x = Number(line.getAttribute("x1"));
      this.lines.push({ id, x: x - left });
      middles.push(x);
    }
    // While one is active there is a bar on its line.
    for (const bar of svg.querySelectorAll<SVGRectElement>("rect[class^='activation']")) {
      const x = Number(bar.getAttribute("x")) + Number(bar.getAttribute("width")) / 2;
      const closest = middles.reduce((best, middle, i) => (Math.abs(middle - x) < Math.abs(middles[best] - x) ? i : best), 0);
      if (this.lines[closest]) parts.get(participantEntity(this.lines[closest].id))!.elements.push(bar);
    }

    for (const element of svg.querySelectorAll<SVGGraphicsElement>("[data-et='message']")) {
      const row = rowOf.get(element.dataset.id!);
      if (row === undefined) continue;
      const texts: SVGGraphicsElement[] = [];
      for (let before = element.previousElementSibling; before?.matches("text.messageText"); before = before.previousElementSibling) {
        texts.unshift(before as SVGTextElement);
      }
      const elements = [element, widen(element as SVGGeometryElement), ...texts];
      parts.set(entityOfRow(seq, row), { elements, isBox: false, label: texts[0] });
    }
    for (const element of svg.querySelectorAll<SVGGElement>("[data-et='note']")) {
      const row = rowOf.get(element.dataset.id!);
      if (row !== undefined) parts.set(entityOfRow(seq, row), { elements: [element], isBox: true });
    }
    for (const element of svg.querySelectorAll<SVGGElement>("[data-et='control-structure']")) {
      // It is called after its end.
      const { block } = seq.rows[rowOf.get(element.dataset.id!) ?? -1] ?? {};
      if (!block) continue;
      const edges = [...element.querySelectorAll<SVGLineElement>(":scope > line.loopLine")];
      const label = element.querySelector<SVGTextElement>("text.loopText") ?? undefined;
      const wide = edges.map(widen);
      parts.set(entityOfRow(seq, block.open), { elements: [element, ...wide.slice(0, 4)], isBox: true, isTitled: true, label });
      // After its four sides come the lines between its parts.
      const titles = [...element.querySelectorAll<SVGTextElement>("text.sectionTitle")];
      const height = (line: Element, name: string) => Number(line.getAttribute(name));
      block.parts.forEach((row, i) => {
        const line = edges[4 + i];
        if (!line) return;
        const next = edges[5 + i];
        const own = titles.filter((title) => height(title, "y") >= height(line, "y1") && (!next || height(title, "y") < height(next, "y1")));
        parts.set(entityOfRow(seq, row), { elements: [line, wide[4 + i], ...own], isBox: false, label: own[0] });
      });
    }
    return parts;
  }

  private isRow(entity: Entity | null): entity is Entity {
    return entity !== null && /^(event|block):/.test(entity);
  }

  /** How far down a row is. */
  private heightOf(row: number): { top: number; bottom: number } | null {
    const { kind, block } = this.seq.rows[row];
    const place = this.desk.placeOf(entityOfRow(this.seq, row));
    if (!place) return null;
    if (kind === "event") return { top: place.top, bottom: place.bottom };
    const own = kind === "end" ? place.bottom : place.top;
    // What an edge says is right under it.
    return { top: own, bottom: kind === "end" || !block ? own : own + 22 };
  }

  /** The bottom of the boxes at the top. */
  private headBottom(): number {
    const places = this.lines.map(({ id }) => this.desk.placeOf(participantEntity(id))?.bottom ?? 0);
    return Math.max(0, ...places);
  }

  /** The row after which something comes that is put at a place. At the participants
   * themselves it is the last one, or the chosen one. */
  private rowAt({ y }: Spot): number {
    const { rows } = this.seq;
    if (y <= this.headBottom()) return this.chosenRow() ?? rows.length - 1;
    let after = -1;
    for (let row = 0; row < rows.length; row++) {
      const height = this.heightOf(row);
      if (height && (height.top + height.bottom) / 2 < y) after = row;
    }
    return after;
  }

  /** The last row of what is chosen. */
  private chosenRow(): number | null {
    const { selection } = this.desk;
    return selection.length === 1 && this.isRow(selection[0]) ? (rowsOf(this.seq, selection[0])?.[1] ?? null) : null;
  }

  /** The middle between a row and the next one. */
  private slotAt(after: number): number | undefined {
    const { rows } = this.seq;
    if (rows.length === 0) return undefined;
    const above = after < 0 ? null : this.heightOf(after);
    const below = after + 1 < rows.length ? this.heightOf(after + 1) : null;
    if (above && below) return (above.bottom + below.top) / 2;
    return above ? above.bottom + 12 : below ? below.top - 8 : undefined;
  }

  /** The participant whose line is the nearest. */
  private nearest({ x }: Spot): Entity | null {
    let best: { id: string; x: number } | null = null;
    for (const line of this.lines) if (!best || Math.abs(line.x - x) < Math.abs(best.x - x)) best = line;
    return best && participantEntity(best.id);
  }

  /** The same, but null to the right of all: there a new one is meant. */
  private goal(spot: Spot): Entity | null {
    const last = this.lines[this.lines.length - 1];
    const place = last && this.desk.placeOf(participantEntity(last.id));
    return place && spot.x > place.right + BESIDE ? null : this.nearest(spot);
  }

  // --- What is where --------------------------------------------------------

  textOf(entity: Entity): string {
    return partText(this.seq, entity);
  }

  spansOf(entity: Entity): Span[] {
    const span = partSpan(this.seq, entity);
    return span ? [span] : [];
  }

  entityAt(offset: number): Entity | null {
    return partAt(this.seq, offset);
  }

  everything(): Entity[] {
    return this.seq.rows.flatMap(({ kind }, row) => (kind === "event" ? [entityOfRow(this.seq, row)] : []));
  }

  // --- Changing -------------------------------------------------------------

  change(source: string, edit: SeqEdit): Changed | Problem {
    return change(source, edit);
  }

  isAsMeant(source: string, edit: SeqEdit, before: unknown, after: unknown, created: Entity[]): boolean {
    return isAsMeant(source, edit, before, after, created);
  }

  write(of: Entity, text: string): void {
    this.desk.apply({ type: "text", of, text });
  }

  remove(of: Entity[]): void {
    this.desk.apply({ type: "delete", of });
  }

  /** Change it, and have the text of what is new written. */
  private put(edit: SeqEdit): void {
    this.desk.apply(edit, ([created]) => this.desk.rename(created));
  }

  private addParticipant(as: ParticipantType, after?: string): void {
    const text = as === "actor" ? "Someone" : as === "database" ? "Database" : "New participant";
    this.put({ type: "participant", as, text, after });
  }

  private addMessage(spot: Spot | null): void {
    const ids = this.lines.map(({ id }) => id);
    if (ids.length === 0) return this.addParticipant("participant");
    const [chosen] = this.desk.selection;
    const event = chosen ? eventOf(this.seq, chosen) : null;
    const from = (spot && participantId(this.nearest(spot)!)) ?? (chosen && participantId(chosen)) ?? null;
    const after = spot ? this.rowAt(spot) : (this.chosenRow() ?? undefined);
    if (from === null && event?.kind === "message") {
      this.put({ type: "message", from: event.source, to: event.target, text: NEW_MESSAGE, after });
      return;
    }
    const at = Math.max(0, ids.indexOf(from ?? ids[0]));
    this.put({ type: "message", from: ids[at], to: ids[at + 1] ?? ids[at - 1] ?? null, text: NEW_MESSAGE, after });
  }

  private addNote(spot: Spot | null): void {
    const [chosen] = this.desk.selection;
    const event = chosen ? eventOf(this.seq, chosen) : null;
    const on = (spot && participantId(this.nearest(spot) ?? "")) ?? (chosen && participantId(chosen)) ?? null;
    const near = event?.kind === "message" ? event.target : (event?.targets[0] ?? this.lines[0]?.id);
    const id = on ?? near;
    if (id === undefined) return this.addParticipant("participant");
    this.put({ type: "note", on: id, text: "New note", after: spot ? this.rowAt(spot) : (this.chosenRow() ?? undefined) });
  }

  /** Put a block around what is chosen, or where it's dropped. */
  private addBlock(word: BlockWord, spot: Spot | null = null): void {
    const chosen = this.desk.selection.filter((entity) => this.isRow(entity));
    const of = spot ? (this.isRow(spot.entity) ? [spot.entity] : []) : chosen;
    this.put({ type: "wrap", of, word, after: spot ? this.rowAt(spot) : undefined });
  }

  // --- On the drawing -------------------------------------------------------

  plusAt(entity: Entity): "right" | null {
    return participantId(entity) !== null || eventOf(this.seq, entity)?.kind === "message" ? "right" : null;
  }

  /** After a message comes its answer, and beside a participant another one. */
  addTo(entity: Entity): void {
    const id = participantId(entity);
    if (id !== null) return this.addParticipant("participant", id);
    const event = eventOf(this.seq, entity);
    const [row] = rowsOf(this.seq, entity) ?? [];
    if (event?.kind !== "message" || row === undefined) return;
    const isAnswer = event.op.includes("--");
    this.put({ type: "message", from: event.target, to: event.source, text: isAnswer ? NEW_MESSAGE : "Answer", op: isAnswer ? "->>" : "-->>", after: row });
  }

  drag(entity: Entity, spot: Spot): Preview | null {
    if (participantId(entity) !== null) {
      const goal = this.goal(spot);
      return { aimed: goal === entity ? null : goal, wire: { hasHead: true, isLevel: spot.y > this.headBottom() } };
    }
    if (!this.isRow(entity)) return null;
    const after = this.rowAt(spot);
    const [first, last] = rowsOf(this.seq, entity) ?? [0, 0];
    return after >= first - 1 && after <= last ? {} : { slot: this.slotAt(after) };
  }

  drop(entity: Entity, spot: Spot): void {
    if (participantId(entity) === null) this.desk.apply({ type: "move", of: entity, after: this.rowAt(spot) });
    else if (this.goal(spot) !== entity) this.join(entity, spot);
  }

  join(from: Entity, spot: Spot): void {
    const goal = this.goal(spot);
    const to = goal && participantId(goal);
    this.put({ type: "message", from: participantId(from)!, to, text: NEW_MESSAGE, after: this.rowAt(spot) });
  }

  onKey(e: KeyboardEvent, selection: Entity[]): boolean {
    const [entity] = selection;
    if (selection.length !== 1) return false;
    if (e.key === "Tab" && !e.shiftKey && !e.altKey) {
      if (this.plusAt(entity) === null) return false;
      this.addTo(entity);
      return true;
    }
    if (!e.altKey || !e.key.startsWith("Arrow")) return false;
    const id = participantId(entity);
    const isAcross = e.key === "ArrowLeft" || e.key === "ArrowRight";
    if (id !== null && isAcross) this.desk.apply({ type: "shift", id, by: e.key === "ArrowLeft" ? -1 : 1 });
    else if (this.isRow(entity) && !isAcross) this.moveBy(entity, e.key === "ArrowUp" ? -1 : 1);
    return true;
  }

  /** Move it over the next row, also into a block and out of it. */
  private moveBy(entity: Entity, by: -1 | 1): void {
    const rows = rowsOf(this.seq, entity);
    if (!rows) return;
    const after = by < 0 ? rows[0] - 2 : rows[1] + 1;
    if (after >= -1 && after < this.seq.rows.length) this.desk.apply({ type: "move", of: entity, after });
  }

  /** Up and down go through what happens, left and right through who takes part. */
  neighbour(entity: Entity | undefined, key: string): Entity | null {
    const { seq, lines } = this;
    const isAcross = key === "ArrowLeft" || key === "ArrowRight";
    const by = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
    const id = entity ? participantId(entity) : null;
    const participantAt = (index: number) => (lines[index] ? participantEntity(lines[index].id) : null);
    if (!entity) return participantAt(0);
    if (id !== null) {
      if (isAcross) return participantAt(lines.findIndex((line) => line.id === id) + by);
      if (by < 0) return null;
    }
    const row = id !== null ? -1 : rowsOf(seq, entity)?.[0];
    if (row === undefined) return participantAt(0);
    if (isAcross) {
      const event = eventOf(seq, entity);
      if (event?.kind !== "message") return null;
      const [one, two] = [event.source, event.target].map((id) => lines.findIndex((line) => line.id === id));
      return participantAt(by < 0 ? Math.min(one, two) : Math.max(one, two));
    }
    for (let next = row + by; next >= 0 && next < seq.rows.length; next += by) {
      const found = entityOfRow(seq, next);
      // A coloured background has nothing to choose.
      if (seq.rows[next].kind !== "end" && this.desk.placeOf(found)) return found;
    }
    return by < 0 ? participantAt(0) : null;
  }

  tools(selection: Entity[]): Tool[] {
    const { desk, seq } = this;
    const [entity] = selection;
    const around: Tool = { label: "Block", title: "Put a block around it", opens: true, run: (el) => this.openBlocks(el) };
    if (selection.length > 1) return selection.every((entity) => this.isRow(entity)) ? [around] : [];
    const id = participantId(entity);
    if (id !== null) {
      const at = this.lines.findIndex((line) => line.id === id);
      const shift = (label: string, title: string, by: -1 | 1): Tool => ({ label, title, run: () => desk.apply({ type: "shift", id, by }) });
      return [
        { label: "Kind", title: "Change what it is", opens: true, run: (el) => this.openKinds(el, id) },
        { label: "Message", title: "Then click who gets it", icon: "arrow", isExtra: true, run: () => desk.link(entity) },
        ...(at > 0 ? [shift("Move left", "Move to the left (⌥←)", -1)] : []),
        ...(at < this.lines.length - 1 ? [shift("Move right", "Move to the right (⌥→)", 1)] : []),
      ];
    }
    const event = eventOf(seq, entity);
    if (event?.kind === "message") {
      return [
        { label: "Line", title: "Change the line", opens: true, run: (el) => this.openLines(el, entity, event.op) },
        { label: "Answer", title: "Add an answer (Tab)", isExtra: true, run: () => this.addTo(entity) },
        { label: "Turn around", title: "Have it go the other way", run: () => desk.apply({ type: "reverse", of: entity }) },
        around,
      ];
    }
    if (event) return [{ label: "Place", title: "Where it is", opens: true, run: (el) => this.openSides(el, entity, event.placement) }, around];
    const block = blockOf(seq, entity);
    if (!block) return [];
    return [
      ...(NEXT_PART[block.word] ? [{ label: "Add a part", title: "Add another case", run: () => this.put({ type: "part", of: entity }) }] : []),
      { label: "Unwrap", title: "Take the block away, but not what is in it", run: () => desk.apply({ type: "unwrap", of: entity }) },
      around,
    ];
  }

  private openKinds(anchor: HTMLElement, id: string): void {
    const current = this.seq.graph.participantById.get(id)?.ptype;
    choices(anchor, KINDS, (kind) => kind === current, (as) => {
      this.desk.focus();
      this.desk.apply({ type: "kind", id, as });
    });
  }

  private openBlocks(anchor: HTMLElement): void {
    openMenu(
      anchor,
      [...BLOCKS, ...MORE_BLOCKS].map(({ id, name, what }) => ({ label: name, hint: what, run: () => this.addBlock(id) })),
    );
  }

  private openLines(anchor: HTMLElement, of: Entity, current: string): void {
    const isDashed = current.includes("--");
    const head = HEADS.find(([, , full, dashed]) => current === full || current === dashed) ?? HEADS[0];
    const mark = (isChosen: boolean) => (isChosen ? { hint: "✓" } : {});
    const set = (op: string) => () => this.desk.apply({ type: "arrow", of, op });
    const items: MenuItem[] = [
      { label: "Solid", ...mark(!isDashed), run: set(head[2]) },
      { label: "Dashed", ...mark(isDashed), run: set(head[3]) },
      "line",
      ...HEADS.map(([end, label, full, dashed]) => ({ label, ...mark(end === head[0]), run: set(isDashed ? dashed : full) })),
    ];
    openMenu(anchor, items);
  }

  private openSides(anchor: HTMLElement, of: Entity, current: NotePlacement): void {
    openMenu(
      anchor,
      SIDES.map(([placement, label]) => ({
        label,
        ...(placement === current ? { hint: "✓" } : {}),
        run: () => this.desk.apply({ type: "side", of, placement }),
      })),
    );
  }
}
