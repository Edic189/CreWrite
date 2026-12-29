// The code of a Mermaid mind map, and what can be done to it by hand on its drawing. Its
// tree is in how far its lines are indented. A change touches only the lines it is about.

import { classifyLines, detectDiagramType, editLabelSource, labelDisplayText, scanLines } from "@visimer/core";

import type { Changed, Entity, Problem, Span } from "./craft.ts";
import { plainly } from "./plainText.ts";

export type TopicShape = "plain" | "square" | "round" | "circle" | "cloud" | "bang" | "hexagon";

interface Topic {
  /** The lines that say what it is, with those for its icon and class. */
  first: number;
  last: number;
  indent: string;
  /** Its place in the list. Null for the one in the middle. */
  parent: number | null;
  shape: TopicShape;
  /** What stands before the bracket of its shape. */
  id: string;
  /** Its text as it is in the code. */
  label: string;
  quotes: "" | '"' | '"`';
}

export interface Mindmap {
  lines: string[];
  /** In the order of the code, which is also Mermaid's. */
  topics: Topic[];
}

export type MindEdit =
  | { type: "add"; to: Entity; text: string }
  /** Next to another one. */
  | { type: "follow"; after: Entity; text: string }
  | { type: "text"; of: Entity; text: string }
  | { type: "shape"; of: Entity[]; shape: TopicShape }
  | { type: "move"; of: Entity[]; to: Entity }
  | { type: "delete"; of: Entity[] };

/** The brackets of each shape, and Mermaid's number for it. The longer ones first. */
const BRACKETS: [TopicShape, open: string, close: string, type: number][] = [
  ["circle", "((", "))", 3],
  ["bang", "))", "((", 5],
  ["hexagon", "{{", "}}", 6],
  ["round", "(", ")", 1],
  ["cloud", ")", "(", 4],
  ["square", "[", "]", 2],
];

export const topicEntity = (index: number): Entity => `topic:${index}`;
export const topicIndex = (entity: Entity) => Number(entity.slice(6));

// --- Reading -----------------------------------------------------------------

const literal = (text: string) => text.replace(/[()[\]{}]/g, "\\$&");
const SHAPED = BRACKETS.map(([shape, open, close]) => {
  const text = '"`([^`]*)`"|"([^"]*)"|((?!")[^()\\]}\\n]+)';
  return { shape, pattern: new RegExp(`^([^()[\\]{}\\n]*)${literal(open)}(?:${text})${literal(close)}\\s*(?:%%.*)?$`) };
});

/** The mind map that `source` is, or null if it isn't one, or has something in it that isn't
 * known here. */
export function readMindmap(source: string): Mindmap | null {
  const scanned = scanLines(source);
  const { headerIndex } = classifyLines(scanned);
  if (headerIndex < 0 || !/^\s*mindmap\s*$/i.test(scanned[headerIndex].text)) return null;
  if (detectDiagramType(scanned[headerIndex].text)?.id !== "mindmap") return null;
  const lines = scanned.map(({ text }) => text);
  const topics: Topic[] = [];
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const text = lines[i].trim();
    if (!text || text.startsWith("%%")) continue;
    const previous = topics[topics.length - 1];
    if (/^:::|^::icon\(/i.test(text)) {
      if (!previous) return null;
      previous.last = i;
      continue;
    }
    const indent = /^\s*/.exec(lines[i])![0];
    const first = i;
    let read = readTopic(text);
    // A text in quotes can go over several lines.
    for (let whole = text; !read && i + 1 < lines.length && whole.split('"').length === 2; read = readTopic(whole.trim())) {
      whole += `\n${lines[++i]}`;
    }
    if (!read) return null;
    // It belongs to the last one that is less far in.
    let parent = topics.length - 1;
    while (parent >= 0 && topics[parent].indent.length >= indent.length) parent--;
    if (parent < 0 && previous) return null; // there can be only one in the middle
    topics.push({ first, last: i, indent, parent: previous ? parent : null, ...read });
  }
  return topics.length > 0 ? { lines, topics } : null;
}

function readTopic(text: string): Pick<Topic, "shape" | "id" | "label" | "quotes"> | null {
  if (/^mindmap\b/i.test(text)) return null;
  if (/^[^()[\]{}\n]+$/.test(text)) return { shape: "plain", id: "", label: text, quotes: "" };
  for (const { shape, pattern } of SHAPED) {
    const [, id, marked, quoted, bare] = pattern.exec(text) ?? [];
    if (id === undefined) continue;
    const quotes = marked !== undefined ? '"`' : quoted !== undefined ? '"' : "";
    return { shape, id, label: marked ?? quoted ?? bare, quotes };
  }
  return null;
}

/** What stands in a topic. */
export function topicText({ topics }: Mindmap, entity: Entity): string {
  const { label, quotes } = topics[topicIndex(entity)];
  // In Markdown a line goes on in the next one of the code.
  return quotes === '"`' ? label.replace(/\n[ \t]*/g, "\n") : labelDisplayText(label);
}

export function topicSpan({ lines, topics }: Mindmap, entity: Entity): Span {
  const { first, last, indent } = topics[topicIndex(entity)];
  const startOf = (line: number) => lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0);
  return { start: startOf(first) + indent.length, end: startOf(last) + lines[last].length };
}

export function topicAt({ lines, topics }: Mindmap, offset: number): Entity | null {
  let line = 0;
  for (let end = lines[0].length; end < offset && line < lines.length - 1; end += lines[line].length + 1) line++;
  const index = topics.findIndex(({ first, last }) => line >= first && line <= last);
  return index < 0 ? null : topicEntity(index);
}

/** The last one of those that belong to a topic, or the topic itself. */
function endOf(topics: Topic[], index: number): number {
  let end = index;
  while (end + 1 < topics.length && topics[end + 1].parent! >= index) end++;
  return end;
}

const childrenOf = (topics: Topic[], index: number) => topics.filter(({ parent }) => parent === index);

// --- Changing ----------------------------------------------------------------

/** `source` with the change made in it, or why it can't be. */
export function change(source: string, edit: MindEdit): Changed | Problem {
  const map = readMindmap(source);
  return (map && make(map, edit)) ?? { problem: "This can only be changed in the code." };
}

function make(map: Mindmap, edit: MindEdit): Changed | Problem | null {
  const { topics } = map;
  switch (edit.type) {
    case "add": {
      const to = topicIndex(edit.to);
      return insert(map, endOf(topics, to) + 1, indentIn(topics, to), edit.text);
    }
    case "follow": {
      const after = topicIndex(edit.after);
      if (topics[after].parent === null) return make(map, { type: "add", to: edit.after, text: edit.text });
      return insert(map, endOf(topics, after) + 1, topics[after].indent, edit.text);
    }
    case "text": {
      const index = topicIndex(edit.of);
      const text = edit.text.trim();
      const { shape, label, quotes } = topics[index];
      if (!text || text === topicText(map, edit.of)) return same(map); // it has to have one
      const written = quotes === '"`' ? text.replaceAll("`", "'") : labelFor(text, label, shape);
      return { ...rewrite(map, index, shape, written, quotes), chosen: [edit.of] };
    }
    case "shape": {
      let next = map;
      for (const entity of edit.of) {
        const index = topicIndex(entity);
        const { shape, label, quotes } = next.topics[index];
        if (shape === edit.shape) continue;
        const changed = readMindmap(rewrite(next, index, edit.shape, label, quotes).code);
        if (!changed) return null;
        next = changed;
      }
      return { ...same(next), chosen: edit.of };
    }
    case "move":
      return move(map, edit.of.map(topicIndex), topicIndex(edit.to));
    case "delete":
      return remove(map, edit.of.map(topicIndex));
  }
}

const same = ({ lines }: Mindmap): Changed => ({ code: lines.join("\n"), created: [] });

/** How far in those are that belong to a topic. */
function indentIn(topics: Topic[], index: number): string {
  const children = childrenOf(topics, index);
  // The last one, which is the least far in if they aren't all the same.
  if (children.length > 0) return children[children.length - 1].indent;
  const inner = topics.find(({ parent }) => parent !== null);
  const step = inner ? inner.indent.slice(topics[inner.parent!].indent.length) : "  ";
  return topics[index].indent + step;
}

/** Put a new topic before the one that is now at `index`. */
function insert({ lines, topics }: Mindmap, index: number, indent: string, text: string): Changed {
  const line = topics[index - 1].last + 1;
  const written = `${indent}${write("plain", "", labelFor(text.trim(), "", "plain"), "")}`;
  return { code: [...lines.slice(0, line), written, ...lines.slice(line)].join("\n"), created: [topicEntity(index)] };
}

/** A text as it is written in the code, where `old` was. */
function labelFor(text: string, old: string, shape: TopicShape): string {
  return plainly(editLabelSource(old, labelDisplayText(old), text), old, shape === "plain" ? "\"`|>" : "|>");
}

/** A topic as it is written in the code. */
function write(shape: TopicShape, id: string, label: string, quotes: Topic["quotes"]): string {
  if (shape === "plain") {
    // Without brackets around it, all of them and some beginnings mean something.
    const plain = label.replace(/\n[ \t]*/g, "<br/>").replace(/[()[\]{}]/g, (char) => `#${char.charCodeAt(0)};`);
    return plain.replace(/^(?:%%|:::?|mindmap\b)/i, (start) => `#${start.charCodeAt(0)};${start.slice(1)}`);
  }
  const [, open, close] = BRACKETS.find(([name]) => name === shape)!;
  const isBare = quotes === "" && /^[^-()[\]{}"`%][^()[\]{}"`%]*$/.test(label) && !label.endsWith("-"); // "(-" is one too
  const [start, end] = isBare ? ["", ""] : quotes === '"`' ? ['"`', '`"'] : ['"', '"'];
  const inner = quotes === '"`' ? label : label.replaceAll('"', "#quot;").replaceAll("`", "#96;");
  return `${id}${open}${start}${inner}${end}${close}`;
}

function rewrite({ lines, topics }: Mindmap, index: number, shape: TopicShape, label: string, quotes: Topic["quotes"]): Changed {
  const { first, last, indent, id } = topics[index];
  // What comes after it are the lines for its icon and class.
  let after = last + 1;
  while (after - 1 > first && /^\s*(?::::|::icon\(|%%|$)/i.test(lines[after - 1])) after--;
  const comment = /\S(\s*%%(?!.*[)\]}"]).*)$/.exec(lines[after - 1])?.[1] ?? "";
  const isShaped = topics[index].shape !== "plain" && shape !== "plain";
  const written = `${indent}${write(shape, id, label, quotes)}${isShaped ? comment : ""}`;
  return { code: [...lines.slice(0, first), written, ...lines.slice(after)].join("\n"), created: [] };
}

/** Those of `chosen` that don't go with another one of them. */
function topmost(topics: Topic[], chosen: number[]): number[] {
  const isWithin = (index: number): boolean => {
    const { parent } = topics[index];
    return parent !== null && (chosen.includes(parent) || isWithin(parent));
  };
  return [...new Set(chosen)].filter((index) => !isWithin(index)).sort((a, b) => a - b);
}

function remove({ lines, topics }: Mindmap, chosen: number[]): Changed | Problem {
  if (chosen.some((index) => topics[index].parent === null)) return { problem: "The one in the middle has to stay." };
  const kept = [...lines];
  for (const index of topmost(topics, chosen).reverse()) {
    kept.splice(topics[index].first, topics[endOf(topics, index)].last + 1 - topics[index].first);
  }
  const [first] = chosen;
  const parent = chosen.length === 1 ? topics[first].parent! : null;
  return { code: kept.join("\n"), created: [], chosen: parent === null ? [] : [topicEntity(parent)] };
}

function move(map: Mindmap, chosen: number[], to: number): Changed | Problem | null {
  if (chosen.some((index) => map.topics[index].parent === null)) return { problem: "The one in the middle has to stay there." };
  const moving = topmost(map.topics, chosen);
  if (moving.some((index) => to >= index && to <= endOf(map.topics, index))) {
    return moving.includes(to) && moving.length > 1 ? same(map) : { problem: "It can't be put in one of its own." };
  }
  let next = map;
  let target = to;
  let left = moving.filter((index) => map.topics[index].parent !== to);
  const placed: Entity[] = [];
  while (left.length > 0) {
    const [index, ...others] = left;
    const { lines, topics } = next;
    const { first, indent } = topics[index];
    const end = endOf(topics, index);
    const count = end + 1 - index;
    const inner = indentIn(topics, target);
    const last = topics[end].last;
    const depths = new Map(topics.slice(index, end + 1).map((topic) => [topic.first, topic]));
    const block = lines.slice(first, last + 1).map((text, i) => {
      // The other lines of a text aren't about the tree.
      const isOwn = depths.has(first + i) || /^\s*(?::::|::icon\(|%%)/i.test(text);
      return isOwn && text.startsWith(indent) ? inner + text.slice(indent.length) : text;
    });
    const line = topics[endOf(topics, target)].last + 1;
    const rest = [...lines];
    if (line > last) {
      rest.splice(line, 0, ...block);
      rest.splice(first, block.length);
    } else {
      rest.splice(first, block.length);
      rest.splice(line, 0, ...block);
    }
    const goal = endOf(topics, target) + 1 - (target > index || endOf(topics, target) > end ? count : 0);
    const moved = readMindmap(rest.join("\n"));
    if (!moved) return null;
    // Those that lie between its old and its new place have other numbers now.
    const renumber = (other: number) => {
      const without = other > end ? other - count : other;
      return without >= goal ? without + count : without;
    };
    placed.forEach((entity, i) => (placed[i] = topicEntity(renumber(topicIndex(entity)))));
    placed.push(topicEntity(goal));
    target = renumber(target);
    left = others.map(renumber);
    next = moved;
  }
  return { ...same(next), chosen: placed.length > 0 ? placed : chosen.map(topicEntity) };
}

// --- What Mermaid says -------------------------------------------------------

interface MindNode {
  id: number;
  descr: string;
  type: number;
  icon?: string;
  class?: string;
  children: MindNode[];
}

/** A tree of what each topic is, with null for a text that isn't compared. */
interface Tree {
  text: string | null;
  type: number;
  extra: string;
  children: Tree[];
}

const rootOf = (db: unknown) => (db as { getMindmap(): MindNode | null }).getMindmap();

/** All of them, in the order of the code. */
function listOf(root: MindNode): { node: MindNode; parent: number | null }[] {
  const list: { node: MindNode; parent: number | null }[] = [];
  const walk = (node: MindNode, parent: number | null) => {
    list[node.id] = { node, parent };
    for (const child of node.children) walk(child, node.id);
  };
  walk(root, null);
  return list;
}

const typeOf = (shape: TopicShape) => BRACKETS.find(([name]) => name === shape)?.[3] ?? 0;

/** Whether Mermaid has read the same topics, with the same places and shapes. */
export function isUnderstood({ topics }: Mindmap, db: unknown): boolean {
  const root = rootOf(db);
  const list = root ? listOf(root) : [];
  return (
    list.length === topics.length &&
    topics.every(({ parent, shape }, i) => list[i]?.parent === parent && list[i].node.type === typeOf(shape))
  );
}

/** Whether `edit` changed only what it says. */
export function isAsMeant(edit: MindEdit, before: unknown, after: unknown): boolean {
  const [was, is] = [rootOf(before), rootOf(after)];
  if (!was || !is) return false;
  const trees: Tree[] = [];
  const parents: (Tree | null)[] = [];
  const treeOf = (node: MindNode, parent: Tree | null): Tree => {
    const tree: Tree = { text: node.descr, type: node.type, extra: `${node.icon ?? ""} ${node.class ?? ""}`, children: [] };
    trees[node.id] = tree;
    parents[node.id] = parent;
    tree.children = node.children.map((child) => treeOf(child, tree));
    return tree;
  };
  const wanted = treeOf(was, null);
  const added: Tree = { text: null, type: 0, extra: " ", children: [] };
  const take = (tree: Tree) => {
    const home = parents[trees.indexOf(tree)]!;
    home.children = home.children.filter((other) => other !== tree);
  };
  const chosen = "of" in edit ? [edit.of].flat().map((entity) => trees[topicIndex(entity)]) : [];
  const isWithin = (tree: Tree): boolean => {
    const home = parents[trees.indexOf(tree)];
    return home !== null && (chosen.includes(home) || isWithin(home));
  };
  switch (edit.type) {
    case "add":
      trees[topicIndex(edit.to)].children.push(added);
      break;
    case "follow": {
      const tree = trees[topicIndex(edit.after)];
      const list = (parents[topicIndex(edit.after)] ?? tree).children;
      list.splice(list.includes(tree) ? list.indexOf(tree) + 1 : list.length, 0, added);
      break;
    }
    case "text":
      chosen[0].text = null;
      break;
    case "shape":
      // Some signs are written in another way with other brackets.
      for (const tree of chosen) Object.assign(tree, { type: typeOf(edit.shape), text: null });
      break;
    case "delete":
      for (const tree of chosen) if (!isWithin(tree)) take(tree);
      break;
    case "move": {
      const to = trees[topicIndex(edit.to)];
      const moving = trees.filter((tree) => chosen.includes(tree) && !isWithin(tree) && !to.children.includes(tree));
      for (const tree of moving) take(tree);
      to.children.push(...moving);
      break;
    }
  }
  return isSame(wanted, treeOf(is, null));
}

function isSame(wanted: Tree, tree: Tree): boolean {
  return (
    (wanted.text === null || wanted.text === tree.text) &&
    wanted.type === tree.type &&
    wanted.extra === tree.extra &&
    wanted.children.length === tree.children.length &&
    wanted.children.every((child, i) => isSame(child, tree.children[i]))
  );
}
