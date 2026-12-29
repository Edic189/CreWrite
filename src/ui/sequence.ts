// The code of a Mermaid sequence diagram, and what can be done to it by hand on its
// drawing: who takes part, the messages and notes in their order, and the blocks around
// them, like loops. A change touches only the lines it is about.
//
// Statements are read by @visimer/core, which also writes texts and names. Where lines go,
// and what goes with them, is done here.

import {
  applyEdits,
  buildSequenceGraph,
  classifyLines,
  compileSequenceOp,
  detectDiagramType,
  editLabelSource,
  labelDisplayText,
  type LineInfo,
  type NotePlacement,
  type ParticipantType,
  scanLines,
  type SeqMessageStmt,
  type SeqNoteStmt,
  type SeqStmt,
  type SequenceGraph,
  type SequenceOp,
} from "@visimer/core";

import type { Changed, Entity, Problem, Span } from "./craft.ts";
import { plainly } from "./plainText.ts";

export type { NotePlacement, ParticipantType };

/** The kinds of blocks that can be made here, with what starts their next part. */
export const NEXT_PART: Record<string, string> = { alt: "else", par: "and", critical: "option" };
export type BlockWord = "loop" | "alt" | "opt" | "par" | "critical" | "break";

interface Line {
  text: string;
  statement: SeqStmt | null;
}

export interface Block {
  word: string;
  /** Where it starts and ends, and where its next parts start, in `rows`. */
  open: number;
  parts: number[];
  end: number;
  parent: Block | null;
}

/** What has a place from top to bottom: a message, a note, or the edge of a block. */
export interface Row {
  kind: "event" | "open" | "part" | "end";
  line: number;
  /** The one it is in, or that it's an edge of. */
  block: Block | null;
}

export interface Sequence {
  source: string;
  lines: Line[];
  infos: LineInfo[];
  graph: SequenceGraph;
  rows: Row[];
  blocks: Block[];
  /** The lines of the boxes that participants are in. */
  boxes: { open: number; end: number }[];
}

export type SeqEdit =
  | { type: "participant"; as: ParticipantType; text: string; after?: string }
  /** Without `to` it goes to a new participant. Without `after`, a row, it goes to the end. */
  | { type: "message"; from: string; to: string | null; text: string; op?: string; after?: number }
  | { type: "note"; on: string; text: string; after?: number }
  | { type: "text"; of: Entity; text: string }
  | { type: "kind"; id: string; as: ParticipantType }
  | { type: "arrow"; of: Entity; op: string }
  | { type: "reverse"; of: Entity }
  | { type: "side"; of: Entity; placement: NotePlacement }
  | { type: "delete"; of: Entity[] }
  | { type: "move"; of: Entity; after: number }
  | { type: "shift"; id: string; by: -1 | 1 }
  /** Put a block around some of them, or around a new message after a row. */
  | { type: "wrap"; of: Entity[]; word: BlockWord; after?: number }
  | { type: "part"; of: Entity }
  | { type: "unwrap"; of: Entity }
  | { type: "numbers" };

export const NEW_MESSAGE = "New message";
const PART_TEXTS: Record<string, [string, string?]> = {
  loop: ["Again and again"],
  alt: ["If so", "If not"],
  opt: ["If needed"],
  par: ["At once", "Meanwhile"],
  critical: ["This has to work"],
  break: ["If it fails"],
};
const NEXT_TEXT = "Otherwise";

export const participantEntity = (id: string): Entity => `participant:${id}`;
export const participantId = (entity: Entity) => (entity.startsWith("participant:") ? entity.slice(12) : null);
/** The number of a message or note, a block, or the next part of one. */
const numberIn = (entity: Entity, kind: string) => (entity.startsWith(`${kind}:`) ? Number(entity.slice(kind.length + 1)) : null);

// --- Reading -----------------------------------------------------------------

/** The diagram that `source` is, or null if it isn't one, or has something in it that isn't
 * known here. */
export function readSequence(source: string): Sequence | null {
  const infos = scanLines(source);
  const { headerIndex } = classifyLines(infos);
  if (headerIndex < 0 || detectDiagramType(infos[headerIndex].text)?.id !== "sequence") return null;
  const graph = buildSequenceGraph(infos, headerIndex);
  const lines = infos.map(({ text, index }) => ({ text, statement: graph.statements.get(index) ?? null }));
  const rows: Row[] = [];
  const blocks: Block[] = [];
  const boxes: Sequence["boxes"] = [];
  const open: (Block | { box: number })[] = [];
  for (const [i, { text, statement }] of lines.entries()) {
    if (!statement) continue;
    // Two statements in one line would be one here.
    if (statement.kind === "unknown" || text.replace(/[#&]#?\w+;/g, "").replace(/;\s*$/, "").includes(";")) return null;
    const inner = open[open.length - 1];
    const block = inner && "word" in inner ? inner : null;
    if (statement.kind === "message" || statement.kind === "note") rows.push({ kind: "event", line: i, block });
    else if (statement.kind === "blockOpen" && statement.parts[0] === "box") open.push({ box: i });
    else if (statement.kind === "blockOpen") {
      const started: Block = { word: statement.parts[0], open: rows.length, parts: [], end: -1, parent: block };
      blocks.push(started);
      open.push(started);
      rows.push({ kind: "open", line: i, block: started });
    } else if (statement.kind === "blockMid") {
      if (!block) return null;
      block.parts.push(rows.length);
      rows.push({ kind: "part", line: i, block });
    } else if (statement.kind === "end") {
      if (!inner) return null;
      open.pop();
      if ("box" in inner) boxes.push({ open: inner.box, end: i });
      else {
        inner.end = rows.length;
        rows.push({ kind: "end", line: i, block });
      }
    }
  }
  return open.length === 0 ? { source, lines, infos, graph, rows, blocks, boxes } : null;
}

/** The part that starts, ends or is at a row. */
export function entityOfRow(seq: Sequence, row: number): Entity {
  const { kind, block } = seq.rows[row];
  const count = (kind: Row["kind"]) => seq.rows.slice(0, row).filter((other) => other.kind === kind).length;
  if (kind === "event") return `event:${count("event")}`;
  if (kind === "part") return `part:${count("part")}`;
  return `block:${seq.blocks.indexOf(block!)}`;
}

/** The first and the last row of a part. */
export function rowsOf(seq: Sequence, entity: Entity): [first: number, last: number] | null {
  const nth = (kind: Row["kind"], n: number) => {
    let left = n;
    return seq.rows.findIndex((row) => row.kind === kind && left-- === 0);
  };
  const event = numberIn(entity, "event");
  if (event !== null) {
    const row = nth("event", event);
    return row < 0 ? null : [row, row];
  }
  const block = seq.blocks[numberIn(entity, "block") ?? -1];
  if (block) return [block.open, block.end];
  const part = numberIn(entity, "part");
  const row = part === null ? -1 : nth("part", part);
  if (row < 0) return null;
  const { parts, end } = seq.rows[row].block!;
  return [row, (parts.find((other) => other > row) ?? end) - 1];
}

export function eventOf(seq: Sequence, entity: Entity): SeqMessageStmt | SeqNoteStmt | null {
  const [row] = numberIn(entity, "event") === null ? [] : (rowsOf(seq, entity) ?? []);
  return row === undefined ? null : (seq.lines[seq.rows[row].line].statement as SeqMessageStmt | SeqNoteStmt);
}

export function blockOf(seq: Sequence, entity: Entity): Block | null {
  return seq.blocks[numberIn(entity, "block") ?? -1] ?? null;
}

/** What stands after the word that starts a block. */
const headOf = (text: string) => /^(\s*)(\w+)[ \t]*(.*?)\s*$/.exec(text)!;

/** What stands on a part. */
export function partText(seq: Sequence, entity: Entity): string {
  const id = participantId(entity);
  if (id !== null) return seq.graph.participantById.get(id)?.label ?? id;
  const event = eventOf(seq, entity);
  if (event) return event.text;
  const [row] = rowsOf(seq, entity) ?? [];
  return row === undefined ? "" : labelDisplayText(headOf(seq.lines[seq.rows[row].line].text)[3]);
}

export function partSpan(seq: Sequence, entity: Entity): Span | null {
  const id = participantId(entity);
  const [row] = id === null ? (rowsOf(seq, entity) ?? []) : [];
  const line = row !== undefined ? seq.rows[row].line : id !== null ? seq.graph.participantById.get(id)?.decl?.lineIndex : undefined;
  if (line === undefined) return null;
  const { start, end, indent } = seq.infos[line];
  return { start: start + indent.length, end };
}

export function partAt(seq: Sequence, offset: number): Entity | null {
  const line = seq.infos.findIndex(({ start, end }) => offset >= start && offset <= end);
  const statement = seq.lines[line]?.statement;
  if (statement?.kind === "participant") return participantEntity(statement.id);
  const row = seq.rows.findIndex((row) => row.line === line);
  return row < 0 ? null : entityOfRow(seq, row);
}

// --- Changing ----------------------------------------------------------------

const ONLY_CODE: Problem = { problem: "This can only be changed in the code." };

/** `source` with the change made in it, or why it can't be. */
export function change(source: string, edit: SeqEdit): Changed | Problem {
  const seq = readSequence(source);
  if (!seq) return ONLY_CODE;
  // Those that nothing introduces stand in the order in which they are named, so a new or a
  // moved line can turn them around. Then introduce them first.
  for (const start of [() => seq, () => declare(seq)]) {
    const from = start();
    const changed = from && make(from, edit);
    if (changed && ("problem" in changed || isInOrder(from, edit, changed))) return changed;
  }
  return ONLY_CODE;
}

const idsOf = ({ graph }: Sequence) => graph.participants.map(({ id }) => id);

/** Whether the participants are where they were, but for what `edit` does to them. */
function isInOrder(seq: Sequence, edit: SeqEdit, { code, created }: Changed): boolean {
  const after = readSequence(code);
  if (!after) return false;
  const [was, is] = [idsOf(seq), idsOf(after)];
  if (edit.type === "text" && participantId(edit.of) !== null) {
    const at = was.indexOf(participantId(edit.of)!);
    return was.length === is.length && was.every((id, i) => i === at || id === is[i]); // it may have another name
  }
  return wantedOrder(was, edit, created).join("\n") === is.join("\n");
}

function wantedOrder(was: string[], edit: SeqEdit, created: Entity[]): string[] {
  const added = created.map(participantId).find((id) => id !== null);
  const order = [...was];
  if (added !== undefined) {
    const after = edit.type === "participant" && edit.after !== undefined ? order.indexOf(edit.after) + 1 : order.length;
    order.splice(after, 0, added);
  } else if (edit.type === "delete") {
    return order.filter((id) => !edit.of.includes(participantEntity(id)));
  } else if (edit.type === "shift") {
    const at = order.indexOf(edit.id);
    [order[at], order[at + edit.by]] = [order[at + edit.by], order[at]];
  }
  return order;
}

function make(seq: Sequence, edit: SeqEdit): Changed | Problem | null {
  const { graph, lines } = seq;
  switch (edit.type) {
    case "participant": {
      const { as, text, after } = edit;
      const [declared, line] = introduce(seq, as, text, after) ?? [];
      return declared && line ? finish(declared, [line]) : null;
    }
    case "message": {
      const { from, to, text, op = "->>", after } = edit;
      if (to !== null) return addLines(seq, after, [`${from}${op}${to}: ${text}`]);
      const [introduced, line] = introduce(seq, "participant", "New participant") ?? [];
      const next = introduced && readSequence(introduced.map(({ text }) => text).join("\n"));
      if (!next || !line) return null;
      const { id } = next.lines[introduced!.indexOf(line)].statement as { id: string } & SeqStmt;
      const added = addLines(next, after, [`${from}${op}${id}: ${text}`]);
      return added && { ...added, created: [participantEntity(id), ...added.created] };
    }
    case "note":
      return addLines(seq, edit.after, [`Note over ${edit.on}: ${edit.text}`]);
    case "text":
      return write(seq, edit.of, edit.text.trim());
    case "kind":
      return run(seq, { type: "seq.setParticipantType", id: edit.id, ptype: edit.as }, participantEntity(edit.id));
    case "arrow":
      // The library writes any of them, but names only the plain ones.
      return onEvent(seq, edit.of, (eventId) => ({ type: "seq.setMessageOp", eventId, op: edit.op as "->>" }));
    case "reverse": {
      const turned = onEvent(seq, edit.of, (eventId) => ({ type: "seq.reverseMessage", eventId }));
      return turned ?? { problem: "This message starts or ends an activity. Turn it in the code." };
    }
    case "side": {
      const note = eventOf(seq, edit.of);
      if (note?.kind !== "note") return null;
      const { targets } = note;
      const on = edit.placement === "left of" ? targets.slice(0, 1) : edit.placement === "right of" ? targets.slice(-1) : targets;
      const { start, indent } = seq.infos[note.lineIndex];
      const head = { start: start + indent.length, end: note.targetsSpan.end, text: `Note ${edit.placement} ${on.join(",")}` };
      return { code: applyEdits(seq.source, [head]).text, created: [], chosen: [edit.of] };
    }
    case "delete":
      return remove(seq, edit.of);
    case "move":
      return move(seq, edit.of, edit.after);
    case "shift":
      return shift(seq, edit.id, edit.by);
    case "wrap":
      return wrap(seq, edit);
    case "part": {
      const block = blockOf(seq, edit.of);
      const word = block && NEXT_PART[block.word];
      if (!block || !word) return null;
      const added = part(seq, `${word} ${NEXT_TEXT}`, indentOf(lines[seq.rows[block.open].line]), block);
      const at = seq.rows[block.end].line;
      return finish([...lines.slice(0, at), ...added, ...lines.slice(at)], [added[0]]);
    }
    case "unwrap": {
      const block = blockOf(seq, edit.of);
      if (!block) return null;
      const edges = new Set([block.open, ...block.parts, block.end].map((row) => seq.rows[row].line));
      const [first, last] = [seq.rows[block.open].line, seq.rows[block.end].line];
      const step = indentOf(lines[seq.rows[block.open + 1].line]).length - indentOf(lines[first]).length;
      const inner = lines.map((line, i) => (i > first && i < last ? shifted(line, -step) : line));
      return finish(inner.filter((_, i) => !edges.has(i)), [], []);
    }
    case "numbers":
      return graph.autonumber.enabled || graph.headerLine >= 0 ? run(seq, { type: "seq.toggleAutonumber" }) : null;
  }
}

/** Do what the library can. */
function run(seq: Sequence, op: SequenceOp, ...chosen: Entity[]): Changed | null {
  const compiled = compileSequenceOp({ code: seq.source, lines: seq.infos, graph: seq.graph }, op);
  return compiled && { code: applyEdits(seq.source, compiled.edits).text, created: [], chosen };
}

/** The same for a message or note, which the library calls by its line. */
function onEvent(seq: Sequence, entity: Entity, op: (eventId: string) => SequenceOp): Changed | null {
  const event = eventOf(seq, entity);
  return event && run(seq, op(`event:${event.lineIndex}`), entity);
}

/** The code of these lines, and what those that are new or to be chosen are called in it. */
function finish(lines: Line[], created: Line[], chosen?: Line[]): Changed | null {
  const code = lines.map(({ text }) => text).join("\n");
  const seq = readSequence(code);
  if (!seq) return null;
  const nameOf = (line: Line): Entity => {
    const at = lines.indexOf(line);
    const { statement } = seq.lines[at];
    return statement?.kind === "participant" ? participantEntity(statement.id) : entityOfRow(seq, seq.rows.findIndex((row) => row.line === at));
  };
  const names = created.map(nameOf);
  return { code, created: names, chosen: chosen ? chosen.map(nameOf) : names.slice(0, 1) };
}

const indentOf = ({ text }: Line) => /^\s*/.exec(text)![0];
const fresh = (text: string): Line => ({ text, statement: null });

/** A line further in, or less far with a negative number. */
function shifted(line: Line, by: number, step = " ".repeat(Math.max(0, by))): Line {
  if (!line.text.trim()) return line;
  return { ...line, text: by < 0 ? line.text.slice(Math.min(-by, indentOf(line).length)) : step + line.text };
}

/** How far in the lines of the diagram are, and those of a block from its first one. */
function bodyIndent({ lines, graph }: Sequence): string {
  const first = lines.find(({ statement, text }, i) => i > graph.headerLine && statement !== null && text.trim());
  return first ? indentOf(first) : "  ";
}
function stepOf({ lines, rows, blocks }: Sequence): string {
  for (const { open } of blocks) {
    const [outer, inner] = [indentOf(lines[rows[open].line]), indentOf(lines[rows[open + 1].line])];
    if (rows[open + 1].kind === "event" && inner.length > outer.length) return inner.slice(outer.length);
  }
  return "  ";
}

/** Where lines go that come after a row, and how far in. Before the first one is -1. */
function placeAfter(seq: Sequence, after = seq.rows.length - 1): { line: number; indent: string } {
  const { rows, lines, graph } = seq;
  if (rows.length === 0) return { line: graph.lastContentLine + 1, indent: bodyIndent(seq) };
  if (after < 0) return { line: rows[0].line, indent: indentOf(lines[rows[0].line]) };
  const row = rows[Math.min(after, rows.length - 1)];
  let line = row.line + 1;
  while (lines[line]?.statement?.kind === "activation") line++; // that belongs to the message before it
  const own = indentOf(lines[row.line]);
  if (row.kind === "event" || row.kind === "end") return { line, indent: own };
  const next = rows[after + 1];
  const isFilled = next.kind === "event" || next.kind === "open";
  return { line, indent: isFilled ? indentOf(lines[next.line]) : own + stepOf(seq) };
}

function addLines(seq: Sequence, after: number | undefined, texts: string[]): Changed | null {
  const { line, indent } = placeAfter(seq, after);
  const added = texts.map((text) => fresh(indent + text));
  return finish([...seq.lines.slice(0, line), ...added, ...seq.lines.slice(line)], added);
}

/** Signs that mean nothing in the texts of this kind of diagram. */
const PLAIN = "\":{}[]*~`|>%$";

/** The code with the text of a part in it as plain as it can be, `old` having been there. */
function withPlainText(code: string, entity: Entity, old: string): string {
  const seq = readSequence(code);
  const line = seq && (eventOf(seq, entity)?.lineIndex ?? seq.graph.participantById.get(participantId(entity) ?? "")?.decl?.lineIndex);
  if (!seq || line === undefined) return code;
  const texts = seq.lines.map(({ text }, i) => (i === line ? plainly(text, old, PLAIN) : text));
  const plain = readSequence(texts.join("\n"));
  const text = partText(seq, entity);
  const isSame = plain?.rows.length === seq.rows.length && partText(plain, entity) === text;
  return isSame && !/^:?(?:no)?wrap:/i.test(text) ? plain.source : code;
}

function write(seq: Sequence, entity: Entity, text: string): Changed | null {
  if (text === partText(seq, entity)) return { code: seq.source, created: [] };
  const id = participantId(entity);
  if (id !== null) {
    if (!text) return { code: seq.source, created: [] }; // it has to have one
    const renamed = run(seq, { type: "seq.renameParticipant", id, name: text });
    const after = renamed && readSequence(renamed.code);
    const now = after?.graph.participants[seq.graph.participantById.get(id)!.order];
    const chosen = participantEntity(now?.id ?? id);
    return renamed && { ...renamed, code: withPlainText(renamed.code, chosen, seq.graph.participantById.get(id)?.decl?.alias ?? ""), chosen: [chosen] };
  }
  const event = eventOf(seq, entity);
  if (event) {
    if (!text && event.kind === "note") return { code: seq.source, created: [] };
    const { start, end } = event.textSpan;
    const changed = onEvent(seq, entity, (eventId) => ({ type: "seq.setEventText", eventId, text }));
    return changed && { ...changed, code: withPlainText(changed.code, entity, seq.source.slice(start, end)) };
  }
  const [row] = rowsOf(seq, entity) ?? [];
  if (row === undefined) return null;
  const { line } = seq.rows[row];
  const [, indent, word, old] = headOf(seq.lines[line].text);
  const written = plainly(editLabelSource(old, labelDisplayText(old), text), old, PLAIN)
    .replace(/(#\w+;)|;/g, (_, sign) => sign ?? "#59;")
    .replace(/^(:?(?:no)?wrap):/i, "$1#58;"); // that is a setting
  const lines = seq.lines.map((other, i) => (i === line ? { ...other, text: `${indent}${word} ${written}`.trimEnd() } : other));
  return { code: lines.map(({ text }) => text).join("\n"), created: [], chosen: [entity] };
}

// --- Participants ------------------------------------------------------------

/** The lines in which participants are introduced before anything happens. */
function introductions({ lines, rows }: Sequence): number[] {
  const first = rows[0]?.line ?? lines.length;
  return lines.flatMap(({ statement }, i) => (i < first && statement?.kind === "participant" && !statement.created ? [i] : []));
}

/** The line after the introductions, also after the box that the last one is in. */
function afterIntroductions(seq: Sequence): number {
  const last = introductions(seq).pop() ?? seq.graph.headerLine;
  return (seq.boxes.find(({ open, end }) => last > open && last < end)?.end ?? last) + 1;
}

/** The same with a line for each participant that has none, or null if that can't be. */
function declare(seq: Sequence): Sequence | null {
  const known = new Set(introductions(seq));
  const indent = bodyIndent(seq);
  const late = new Set<number>(); // introduced further down
  const added = seq.graph.participants.flatMap(({ id, decl }) => {
    if (decl && known.has(decl.lineIndex)) return [];
    if (decl?.created) return [];
    if (decl) late.add(decl.lineIndex);
    return [fresh(decl ? indent + seq.lines[decl.lineIndex].text.trim() : `${indent}participant ${id}`)];
  });
  const at = afterIntroductions(seq);
  const rest = seq.lines.slice(at).filter((_, i) => !late.has(at + i));
  const declared = readSequence([...seq.lines.slice(0, at), ...added, ...rest].map(({ text }) => text).join("\n"));
  return declared && idsOf(declared).join("\n") === idsOf(seq).join("\n") ? declared : null;
}

/** The lines with one for a new participant, after another one or as the last. */
function introduce(seq: Sequence, as: ParticipantType, text: string, after?: string): [Line[], Line] | null {
  const ids = new Set(idsOf(seq));
  let id = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((letter) => !ids.has(letter));
  for (let i = 1; id === undefined; i++) if (!ids.has(`P${i}`)) id = `P${i}`;
  const word = as === "actor" ? "actor" : "participant";
  const kind = as === "actor" || as === "participant" ? "" : `@{ "type" : "${as}" }`;
  const known = after === undefined ? undefined : seq.graph.participantById.get(after)?.decl;
  const at = known ? known.lineIndex + 1 : after === undefined ? afterIntroductions(seq) : null;
  if (at === null) return null; // `declare` first
  const line = fresh(`${known ? indentOf(seq.lines[known.lineIndex]) : bodyIndent(seq)}${word} ${id}${kind} as ${text}`);
  return [[...seq.lines.slice(0, at), line, ...seq.lines.slice(at)], line];
}

/** Have a participant change places with the one beside it. */
function shift(start: Sequence, id: string, by: -1 | 1): Changed | Problem | null {
  const seq = declare(start);
  if (!seq) return null;
  const { participants } = seq.graph;
  const at = participants.findIndex((participant) => participant.id === id);
  const other = participants[at + by];
  if (!other) return { code: start.source, created: [] };
  const [a, b] = [participants[at].decl, other.decl].map((decl) => (decl && !decl.created ? decl.lineIndex : -1));
  const boxOf = (line: number) => seq.boxes.find(({ open, end }) => line > open && line < end);
  if (a < 0 || b < 0) return null;
  if (boxOf(a) !== boxOf(b)) return { problem: "They aren't in the same box. Move it in the code." };
  const lines = [...seq.lines];
  [lines[a], lines[b]] = [lines[b], lines[a]];
  return { code: lines.map(({ text }) => text).join("\n"), created: [], chosen: [participantEntity(id)] };
}

// --- Taking away and moving --------------------------------------------------

/** The lines from a row to another one, with what belongs to the last. */
function linesOf(seq: Sequence, [first, last]: [number, number]): [first: number, last: number] {
  let end = seq.rows[last].line;
  if (seq.rows[last].kind === "event") while (seq.lines[end + 1]?.statement?.kind === "activation") end++;
  return [seq.rows[first].line, end];
}

/** The first line of a block or of a next part of it, with whether there's anything in it. */
function headings(lines: Line[]): Map<Line, { isFilled: boolean; end: Line | null; next: Line | null }> {
  const found: ReturnType<typeof headings> = new Map();
  const open: { first: Line; current: Line }[] = [];
  for (const line of lines) {
    const kind = line.statement?.kind;
    const block = open[open.length - 1];
    const isBox = kind === "blockOpen" && line.statement!.kind === "blockOpen" && line.statement!.parts[0] === "box";
    if ((kind === "message" || kind === "note" || (kind === "blockOpen" && !isBox)) && block) found.get(block.current)!.isFilled = true;
    if (kind === "blockOpen") {
      open.push({ first: line, current: line });
      found.set(line, { isFilled: isBox, end: null, next: null });
    } else if (kind === "blockMid" && block) {
      found.get(block.current)!.next = line;
      block.current = line;
      found.set(line, { isFilled: false, end: null, next: null });
    } else if (kind === "end" && block) {
      found.get(block.first)!.end = line;
      open.pop();
    }
  }
  return found;
}

/** Take away the blocks and their parts that have become empty: Mermaid draws those over
 * what comes next. */
function withoutEmpty(before: Line[], after: Line[]): Line[] {
  const was = headings(before);
  let lines = after;
  for (;;) {
    const is = headings(lines);
    const empty = [...is].find(([line, { isFilled }]) => !isFilled && was.get(line)?.isFilled);
    if (!empty) return lines;
    const [line, { end, next }] = empty;
    if (line.statement!.kind === "blockMid") lines = lines.filter((other) => other !== line);
    else if (!next) lines = lines.filter((other) => other !== line && other !== end);
    else {
      // The next part is the first now.
      const head: Line = { ...line, text: `${headOf(line.text).slice(1, 3).join("")} ${headOf(next.text)[3]}`.trimEnd() };
      was.set(head, was.get(next)!);
      lines = lines.flatMap((other) => (other === line ? [head] : other === next ? [] : [other]));
    }
  }
}

/** An activity that has lost its start or its end is none any more. */
function withoutHalfActivities(before: Line[], after: Line[]): Line[] {
  const active = new Map<string, Line[]>();
  const partner = new Map<Line, Line>();
  for (const line of before) {
    const { statement } = line;
    let isStart: boolean;
    let id: string;
    if (statement?.kind === "message" && statement.activation) {
      isStart = statement.activation === "+";
      id = isStart ? statement.target : statement.source;
    } else if (statement?.kind === "activation") {
      isStart = statement.parts[0] === "activate";
      id = statement.parts[1];
    } else continue;
    const stack = active.get(id) ?? [];
    active.set(id, stack);
    if (isStart) stack.push(line);
    else {
      const start = stack.pop();
      if (start) partner.set(start, line).set(line, start);
    }
  }
  const kept = new Set(after);
  return after.flatMap((line) => {
    const other = partner.get(line);
    if (!other || kept.has(other)) return [line];
    const { statement } = line;
    if (statement?.kind !== "message") return [];
    const [arrow, sign] = [statement.op, statement.activation!];
    return [{ ...line, text: line.text.replace(new RegExp(`(${arrow.replace(/[^\w]/g, "\\$&")}\\s*)\\${sign}`), "$1") }];
  });
}

function remove(seq: Sequence, entities: Entity[]): Changed | null {
  const ids = entities.map(participantId).filter((id) => id !== null);
  const doomed = new Set<number>();
  const take = (rows: [number, number]) => {
    const [first, last] = linesOf(seq, rows);
    const isBlock = rows[0] !== rows[1] || seq.rows[rows[0]].kind !== "event";
    // An `activate` after a message stays, unless it has no other half then.
    for (let i = first; i <= (isBlock ? last : first); i++) doomed.add(i);
  };
  for (const entity of entities) {
    const rows = rowsOf(seq, entity);
    if (rows) take(rows);
  }
  seq.rows.forEach(({ line }, row) => {
    const event = seq.lines[line].statement;
    const isTheirs =
      event?.kind === "message" ? ids.includes(event.source) || ids.includes(event.target)
      : event?.kind === "note" ? event.targets.every((target) => ids.includes(target))
      : false;
    if (isTheirs) take([row, row]);
  });
  const left = seq.lines.filter((_, i) => !doomed.has(i));
  const lines = withoutHalfActivities(seq.lines, withoutEmpty(seq.lines, left));
  let code = lines.map(({ text }) => text).join("\n");
  for (const id of ids) {
    const next = readSequence(code);
    if (!next?.graph.participantById.has(id)) continue; // it was only in what is gone
    const removed = run(next, { type: "seq.deleteParticipant", id });
    if (!removed) return null;
    code = removed.code;
  }
  return { code, created: [], chosen: [] };
}

/** Put a message, a note or a block after another row. */
function move(seq: Sequence, entity: Entity, after: number): Changed | null {
  const rows = rowsOf(seq, entity);
  if (!rows || entity.startsWith("part:")) return null;
  if (after >= rows[0] - 1 && after <= rows[1]) return { code: seq.source, created: [] };
  const [first, last] = linesOf(seq, rows);
  const { line, indent } = placeAfter(seq, after);
  const own = indentOf(seq.lines[first]);
  const moving = seq.lines.slice(first, last + 1).map((line) => {
    return line.text.startsWith(own) ? { ...line, text: indent + line.text.slice(own.length) } : line;
  });
  const lines = seq.lines.flatMap((other, i) => [...(i === line ? moving : []), ...(i >= first && i <= last ? [] : [other])]);
  if (line >= seq.lines.length) lines.push(...moving);
  return finish(withoutEmpty(seq.lines, lines), [], [moving[0]]);
}

// --- Blocks ------------------------------------------------------------------

/** A next part of a block, with a message: Mermaid can't draw an empty one. */
function part(seq: Sequence, head: string, indent: string, near: Block | null, rows?: [number, number]): Line[] {
  const step = stepOf(seq);
  return [fresh(indent + head), fresh(`${indent}${step}${messageLike(seq, near ? [near.open, near.end] : rows)}`)];
}

/** A new message between the same two as the last one of these rows. */
function messageLike({ rows, lines, graph }: Sequence, [first, last]: [number, number] = [0, rows.length - 1]): string {
  const messages = rows.slice(first, last + 1).map(({ line }) => lines[line].statement).filter((event) => event?.kind === "message");
  const message = messages[messages.length - 1] as SeqMessageStmt | undefined;
  const [one, two = one] = graph.participants;
  return `${message?.source ?? one.id}->>${message?.target ?? two.id}: ${NEW_MESSAGE}`;
}

function wrap(seq: Sequence, { of, word, after }: SeqEdit & { type: "wrap" }): Changed | Problem | null {
  const { lines, rows, graph } = seq;
  if (graph.participants.length === 0) return { problem: "Add someone who takes part first." };
  const [firstText, nextText] = PART_TEXTS[word];
  const step = stepOf(seq);
  const chosen = of.flatMap((entity) => rowsOf(seq, entity) ?? []);
  if (chosen.length === 0) {
    const { line, indent } = placeAfter(seq, after);
    const added = part(seq, `${word} ${firstText}`, indent, null);
    if (nextText) added.push(...part(seq, `${NEXT_PART[word]} ${nextText}`, indent, null));
    added.push(fresh(`${indent}end`));
    return finish([...lines.slice(0, line), ...added, ...lines.slice(line)], [added[0]]);
  }
  const range: [number, number] = [Math.min(...chosen), Math.max(...chosen)];
  let depth = 0;
  const isWhole = rows.slice(range[0], range[1] + 1).every(({ kind }) => {
    if (kind === "open") depth++;
    if (kind === "end") depth--;
    return depth >= 0 && !(kind === "part" && depth === 0);
  });
  if (!isWhole || depth !== 0) return { problem: "Choose what is in the same block, or whole blocks." };
  const [first, last] = linesOf(seq, range);
  const indent = indentOf(lines[first]);
  const head = fresh(`${indent}${word} ${firstText}`);
  const inner = lines.slice(first, last + 1).map((line) => shifted(line, step.length, step));
  const next = nextText ? part(seq, `${NEXT_PART[word]} ${nextText}`, indent, null, range) : [];
  return finish([...lines.slice(0, first), head, ...inner, ...next, fresh(`${indent}end`), ...lines.slice(last + 1)], [head]);
}

// --- What Mermaid says -------------------------------------------------------

/** What is used of Mermaid's own model. */
interface SequenceDb {
  getMessages(): { id: string; type: number; from?: string; to?: string; message?: unknown; placement?: number }[];
  getActors(): Map<string, { name: string; description: string; type: string; box?: unknown }>;
  getActorKeys(): string[];
}

const OPENS: Record<number, string> = { 10: "loop", 12: "alt", 15: "opt", 19: "par", 22: "rect", 27: "critical", 30: "break", 32: "par_over" };
const PARTS = [13, 20, 28];
const ENDS = [11, 14, 16, 21, 23, 29, 31];
const ACTIVITY = [17, 18];
const NUMBERS = 26;

interface ModelRow {
  /** Its name in the drawing. */
  id: string;
  kind: Row["kind"];
  word: string;
  from: string;
  to: string;
  look: string;
}

export function modelRows(db: unknown): ModelRow[] {
  return (db as SequenceDb).getMessages().flatMap(({ id, type, from = "", to = "", message, placement }) => {
    if (ACTIVITY.includes(type) || type === NUMBERS) return [];
    const kind = OPENS[type] ? "open" : PARTS.includes(type) ? "part" : ENDS.includes(type) ? "end" : "event";
    return [{ id, kind, word: OPENS[type] ?? "", from, to, look: JSON.stringify([type, message, placement]) }] as ModelRow[];
  });
}

/** Whether Mermaid has read the same, in the same order. */
export function isUnderstood(seq: Sequence, db: unknown): boolean {
  const rows = modelRows(db);
  const keys = (db as SequenceDb).getActorKeys();
  return (
    keys.join("\n") === idsOf(seq).join("\n") &&
    rows.length === seq.rows.length &&
    rows.every(({ kind, word, from, to }, i) => {
      const row = seq.rows[i];
      if (row.kind !== kind) return false;
      const { statement } = seq.lines[row.line];
      if (statement?.kind === "message") return statement.source === from && statement.target === to;
      if (statement?.kind === "note") return statement.targets.includes(from);
      return kind !== "open" || row.block!.word === word;
    })
  );
}

/** A message or note with the blocks around it. */
interface ModelEvent {
  row: ModelRow;
  within: string;
}

function eventsOf(rows: ModelRow[]): ModelEvent[] {
  const open: string[] = [];
  return rows.flatMap((row) => {
    if (row.kind === "open") open.push(row.word);
    if (row.kind === "end") open.pop();
    return row.kind === "event" ? [{ row, within: open.join(" ") }] : [];
  });
}

/** Whether `edit` changed only what it says. */
export function isAsMeant(source: string, edit: SeqEdit, before: unknown, after: unknown, created: Entity[]): boolean {
  const seq = readSequence(source);
  if (!seq) return false;
  const [was, is] = [before as SequenceDb, after as SequenceDb];
  const [oldRows, newRows] = [modelRows(before), modelRows(after)];

  // Who takes part.
  const order = was.getActorKeys();
  const now = is.getActorKeys();
  const own = "id" in edit ? edit.id : edit.type === "text" ? participantId(edit.of) : null;
  const at = own === null ? -1 : order.indexOf(own);
  const isRenamed = edit.type === "text" && at >= 0;
  const nameNow = (id: string) => (isRenamed && id === own ? now[at] : id);
  if (wantedOrder(order.map(nameNow), edit, created).join("\n") !== now.join("\n")) return false;
  const lookOf = (db: SequenceDb, id: string) => {
    const actor = db.getActors().get(id);
    return actor && JSON.stringify([actor.type, actor.description, actor.box !== undefined]);
  };
  const isTheirs = (id: string) => id === own && (edit.type === "text" || edit.type === "kind");
  if (order.some((id) => now.includes(nameNow(id)) && !isTheirs(id) && lookOf(was, id) !== lookOf(is, id))) return false;

  // The messages and notes, in their order.
  const gone = new Set<number>();
  const eventNumber = (row: number) => seq.rows.slice(0, row).filter(({ kind }) => kind === "event").length;
  const eventsIn = (entity: Entity): number[] => {
    const rows = rowsOf(seq, entity);
    if (!rows) return [];
    const [first, last] = [eventNumber(rows[0]), eventNumber(rows[1] + 1)];
    return Array.from({ length: last - first }, (_, i) => first + i);
  };
  const old: (ModelEvent | null)[] = eventsOf(oldRows);
  const next = eventsOf(newRows);
  const key = ({ row: { from, to, look }, within }: ModelEvent) => [nameNow(from), nameNow(to), look, within].join("\n");
  const wanted: (string | null)[] = old.map((event) => key(event!));
  const chosen = "of" in edit ? [edit.of].flat() : [];
  const newOnes = created.filter((entity) => entity.startsWith("event:")).map((entity) => Number(entity.slice(6)));
  switch (edit.type) {
    case "message":
    case "note":
      for (const number of newOnes) wanted.splice(number, 0, null);
      break;
    case "text":
    case "arrow":
    case "reverse":
    case "side":
      if (edit.of.startsWith("event:")) for (const number of eventsIn(edit.of)) wanted[number] = null;
      break;
    case "delete": {
      for (const number of chosen.flatMap(eventsIn)) gone.add(number);
      const ids = chosen.map(participantId);
      old.forEach((event, i) => {
        const { from, to } = event!.row;
        const { statement } = seq.lines[seq.rows.filter(({ kind }) => kind === "event")[i].line];
        const isNote = statement?.kind === "note";
        if (isNote ? statement.targets.every((id) => ids.includes(id)) : ids.includes(from) || ids.includes(to)) gone.add(i);
        else if (isNote && statement.targets.some((id) => ids.includes(id))) wanted[i] = null;
      });
      break;
    }
    case "move": {
      const moving = eventsIn(edit.of);
      const goal = eventNumber(edit.after + 1);
      const kept = wanted.map((_, i) => i).filter((i) => !moving.includes(i));
      const place = kept.filter((i) => i < goal).length;
      const sequence = [...kept.slice(0, place), ...moving, ...kept.slice(place)];
      const all = sequence.map((i) => (moving.includes(i) ? null : wanted[i]));
      wanted.splice(0, wanted.length, ...all);
      break;
    }
    case "wrap":
    case "unwrap": {
      for (const number of chosen.flatMap(eventsIn)) wanted[number] = null;
      const numbers = chosen.flatMap(eventsIn);
      if (numbers.length > 0) for (let i = Math.min(...numbers); i <= Math.max(...numbers); i++) wanted[i] = null;
      break;
    }
  }
  const left = wanted.filter((_, i) => !gone.has(i));
  // A new block or part comes with messages of its own.
  const extra = next.length - left.length;
  if (edit.type === "wrap" || edit.type === "part") {
    if (extra < 0 || extra > 2) return false;
    const rows = readRowsOfNew(newRows, created[0]);
    if (rows === null) return false;
    let i = 0;
    for (const event of next) {
      const isNew = event.row.look.includes(NEW_MESSAGE) && rows.has(event.row);
      if (i < left.length && (left[i] === null || left[i] === key(event))) i++;
      else if (!isNew) return false;
    }
    if (i !== left.length) return false;
  } else if (extra !== 0 || !left.every((key_, i) => key_ === null || key_ === key(next[i]))) return false;

  // The edges of blocks: the others are still there, but for those that got empty.
  const edges = (rows: ModelRow[]) => rows.filter(({ kind }) => kind !== "event").length;
  const difference = edges(newRows) - edges(oldRows);
  if (edit.type === "wrap") return difference === 2 || difference === 3;
  if (edit.type === "part") return difference === 1;
  if (edit.type === "unwrap" || edit.type === "delete" || edit.type === "move") return difference <= 0;
  return difference === 0;
}

/** The rows of the block or part that is new. */
function readRowsOfNew(rows: ModelRow[], entity: Entity | undefined): Set<ModelRow> | null {
  const [kind, number] = entity?.split(":") ?? [];
  const wanted = kind === "block" ? "open" : kind === "part" ? "part" : null;
  if (wanted === null) return null;
  let left = Number(number);
  const start = rows.findIndex((row) => row.kind === wanted && left-- === 0);
  let depth = kind === "block" ? 0 : 1;
  for (let i = start; i >= 0 && i < rows.length; i++) {
    if (rows[i].kind === "open") depth++;
    if (rows[i].kind === "end" && --depth === 0) return new Set(rows.slice(start, i));
  }
  return null;
}
