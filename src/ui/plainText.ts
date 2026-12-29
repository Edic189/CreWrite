// Mermaid takes signs that mean something to it as "#58;" and the like. The library writes
// more of them that way than each kind of diagram needs, and a code with fewer is better to
// read.

const NAMED: Record<string, string> = { quot: '"', gt: ">" };

/** `written` with those of `signs` as they are, unless `old`, what was there before, has some
 * in the other way itself. */
export function plainly(written: string, old: string, signs: string): string {
  if (/[#&]\w+;/.test(old)) return written;
  return written.replace(/#(\w+);/g, (sign, name: string) => {
    const char = NAMED[name] ?? (/^\d+$/.test(name) ? String.fromCodePoint(Number(name)) : "");
    return char && signs.includes(char) ? char : sign;
  });
}
