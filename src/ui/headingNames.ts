// Headings that got another name while a note was written, and what the links to them
// have to call them then.

import { findHeading, type Heading } from "./headings.ts";

/** A heading, and where it is in the text. */
export interface PlacedHeading extends Heading {
  from: number;
  to: number;
}

export interface Renaming {
  before: Heading[];
  after: Heading[];
  /** Where each of `before` is in `after`, or -1 if it's gone. */
  now: number[];
}

/** Find the headings of `before` in `after`. The places in `before` have followed the text
 * as it changed, so a heading with another name is still where it was. */
export function followHeadings(before: PlacedHeading[], after: PlacedHeading[]): number[] {
  const now = before.map(({ text, from }) => {
    const there = after.findIndex((heading) => heading.from <= from && from <= heading.to);
    return there >= 0 && after[there].text === text ? there : -1;
  });
  const isFree = (index: number) => index >= 0 && !now.includes(index);
  before.forEach(({ text, from }, i) => {
    if (now[i] >= 0) return;
    // Cut and put elsewhere, or else renamed.
    const moved = after.findIndex((heading, index) => heading.text === text && isFree(index));
    const there = after.findIndex((heading) => heading.from <= from && from <= heading.to);
    now[i] = moved >= 0 ? moved : isFree(there) ? there : -1;
  });
  return now;
}

/** The headings that have another name now. */
export function renamedHeadings({ before, after, now }: Renaming): { from: string; to: string }[] {
  return before.flatMap(({ text }, i) => {
    const to = after[now[i]]?.text ?? text;
    return to === text ? [] : [{ from: text, to }];
  });
}

/** As GitHub names a heading in a link. */
function slug(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "").replace(/ /g, "-");
}

/** `text` without what can't be in a `[[link]]`. */
function forLink(text: string): string {
  return text.replace(/[#|^[\]\\]/g, " ").replace(/\s+/g, " ").trim();
}

/** New names for those of `names` (the parts of links after `#`) that would no longer lead
 * to the heading that they did. */
export function newNames(names: readonly string[], { before, after, now }: Renaming): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of new Set(names)) {
    if (name.startsWith("^")) continue; // a block
    const old = findHeading(before, name);
    const there = old < 0 ? -1 : now[old];
    if (there < 0 || findHeading(after, name) === there) continue;

    const { level, text } = after[there];
    const above = after.slice(0, there);
    const parent = above.filter((heading) => heading.level < level).pop();
    const same = above.filter((heading) => slug(heading.text) === slug(text)).length;
    const plain = forLink(text);
    const nested = parent && `${forLink(parent.text)}#${plain}`;
    const [short, numbered] = [slug(text), `${slug(text)}-${same}`];

    // The way it was written first.
    const wasSlug = name !== before[old].text && !/[\s\p{Lu}]/u.test(name);
    const ways = wasSlug ? [short, numbered, plain, nested] : name.includes("#") ? [nested, plain] : [plain, nested];
    const best = [...ways, short, numbered].find((way) => way && findHeading(after, way) === there);
    if (best) found.set(name, best);
  }
  return found;
}
