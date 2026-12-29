// Which words differ between two versions of a line (no DOM). In a note a line is a
// whole paragraph, so a changed line alone says little.

/** A piece of a line, and whether it is only in this version of it. */
export type Piece = [text: string, differs: boolean];

/** A line of a comparison: added ("+"), removed ("-") or the same (" "). */
export type DiffLine = [sign: string, text: string];

/** Comparing takes this many steps at most. Longer lines differ as a whole. */
const MAX_STEPS = 400_000;
/** With less than this in common, they aren't two versions of the same line. */
const MIN_SHARED = 0.35;

const wordsOf = (line: string) => line.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/** The pieces of both versions of a line. */
export function diffWords(before: string, after: string): [Piece[], Piece[]] {
  const a = wordsOf(before);
  const b = wordsOf(after);
  const whole: [Piece[], Piece[]] = [[[before, false]], [[after, false]]];

  // What is the same at both ends needs no comparing.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const rows = a.length - start - end;
  const columns = b.length - start - end;
  if (rows * columns > MAX_STEPS) return whole;

  // lengths[i][j]: how many words the rests from i and from j have in common.
  const lengths = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      lengths[i][j] =
        a[start + i] === b[start + j]
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const inA = a.map((_, i) => i >= start && i < a.length - end);
  const inB = b.map((_, j) => j >= start && j < b.length - end);
  for (let i = 0, j = 0; i < rows && j < columns; ) {
    if (a[start + i] === b[start + j]) inA[start + i++] = inB[start + j++] = false;
    else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
    else j++;
  }

  const shared = a.reduce((sum, word, i) => sum + (inA[i] || !word.trim() ? 0 : word.length), 0);
  const longer = Math.max(before.replace(/\s/g, "").length, after.replace(/\s/g, "").length);
  if (shared < longer * MIN_SHARED) return whole;
  return [join(a, inA), join(b, inB)];
}

/** Words in a row that are alike in `differs` as one piece. */
function join(words: string[], differs: boolean[]): Piece[] {
  const pieces: Piece[] = [];
  words.forEach((word, i) => {
    // A space between two words that differ belongs to them.
    const isBetween = !word.trim() && differs[i - 1] && differs[i + 1];
    const last = pieces[pieces.length - 1];
    const value = differs[i] || isBetween;
    if (last && last[1] === value) last[0] += word;
    else pieces.push([word, value]);
  });
  return pieces;
}

/** The pieces of every line. A removed line is compared with the one added in its place. */
export function diffPieces(lines: DiffLine[]): Piece[][] {
  const pieces: Piece[][] = lines.map(([, text]) => [[text, false]]);
  for (let i = 0; i < lines.length; ) {
    let added = i;
    while (lines[added]?.[0] === "-") added++;
    let after = added;
    while (lines[after]?.[0] === "+") after++;
    for (let n = 0; i + n < added && added + n < after; n++) {
      [pieces[i + n], pieces[added + n]] = diffWords(lines[i + n][1], lines[added + n][1]);
    }
    i = Math.max(after, i + 1);
  }
  return pieces;
}
