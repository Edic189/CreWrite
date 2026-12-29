// Finding the heading that a link names.

export interface Heading {
  /** 1 to 6. */
  level: number;
  text: string;
}

/** The text of a heading from its line in the source, without the markup. */
export function headingText(line: string): string {
  return line
    .replace(/^[\s>]*(?:[-*+]\s+|\d+[.)]\s+)?#{1,6}(?:\s+|$)|\s#+\s*$/g, "")
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|==|`|\*/g, "")
    .trim();
}

/** `text` as headings are compared: only its letters and digits. The same heading
 * is "Kako se kuha?" in Obsidian's links and "kako-se-kuha" in GitHub's. */
function key(text: string): string {
  const letters = text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
  return letters || text.trim();
}

/** Which of a note's headings `name` (the part of a link after `#`) is about, or -1. */
export function findHeading(headings: Heading[], name: string): number {
  const keys = headings.map((heading) => key(heading.text));
  const exact = keys.indexOf(key(name));
  if (exact >= 0) return exact;

  // "Chapter#Section" is the section of that chapter.
  const path = name.split("#").map(key);
  const last = path.pop();
  const isWithin = (index: number) => {
    const parents = [...path];
    let { level } = headings[index];
    for (let i = index - 1; i >= 0 && parents.length > 0; i--) {
      if (headings[i].level >= level) continue;
      level = headings[i].level;
      if (keys[i] === parents[parents.length - 1]) parents.pop();
    }
    return parents.length === 0;
  };
  const nested = path.length > 0 ? keys.findIndex((k, i) => k === last && isWithin(i)) : -1;
  if (nested >= 0) return nested;

  // GitHub numbers headings that have the same text: "name-1" is the second one.
  const [, text, number] = /^(.+)-(\d+)$/.exec(name) ?? [];
  if (!text) return -1;
  const same = keys.flatMap((k, i) => (k === key(text) ? [i] : []));
  return same[Number(number)] ?? -1;
}
