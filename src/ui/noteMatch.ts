// Finding notes by a few letters of their name.

export interface Note {
  path: string;
  name: string;
}

export interface NoteMatch {
  note: Note;
  /** Which characters of the name (as `composed` gives it) the query matched. */
  marks: number[];
}

/** `text` with each accented letter as one character. */
export function composed(text: string): string {
  return text.normalize("NFC");
}

/** `text` without case and accents, each character still where it was. */
function plain(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    out += c < "\x80" ? c.toLowerCase() : c === "đ" || c === "Đ" ? "d" : c.normalize("NFD")[0].toLowerCase()[0];
  }
  return out;
}

/** Where the words of `text` start. */
function wordStarts(text: string): number[] {
  const starts: number[] = [];
  for (const word of text.matchAll(/[\p{L}\p{N}]+/gu)) starts.push(word.index);
  return starts;
}

const range = (from: number, length: number) => Array.from({ length }, (_, i) => from + i);

/** Split `word` into pieces that each start a word of `text`, in order: "zca" is in
 * "zeleni čaj". Returns where its letters are. */
function acrossWords(word: string, text: string, starts: number[]): number[] | null {
  const failed = new Set<string>();
  const find = (at: number, first: number): number[] | null => {
    if (at === word.length) return [];
    if (failed.has(`${at} ${first}`)) return null;
    for (let k = first; k < starts.length; k++) {
      let length = 0;
      while (at + length < word.length && text[starts[k] + length] === word[at + length]) length++;
      for (; length > 0; length--) {
        const rest = find(at + length, k + 1);
        if (rest) return [...range(starts[k], length), ...rest];
      }
    }
    failed.add(`${at} ${first}`);
    return null;
  };
  return find(0, 0);
}

/** Returns a search in `notes`, which gives the best matches first. All words of the
 * query must be in a note's name or path. Among equally good ones, and without a
 * query, those in `recent` come first. */
export function noteMatcher(notes: Note[], recent: string[]): (query: string) => NoteMatch[] {
  const order = new Map(recent.map((path, i) => [path, i]));
  const { compare } = new Intl.Collator();
  const known = notes
    .map((note) => {
      const name = composed(note.name);
      const path = plain(composed(note.path).replace(/\.(md|markdown)$/i, ""));
      return { note, path, name: name.toLowerCase(), plain: plain(name), starts: wordStarts(name) };
    })
    .sort(
      (a, b) =>
        (order.get(a.note.path) ?? Infinity) - (order.get(b.note.path) ?? Infinity) ||
        compare(a.note.name, b.note.name) ||
        compare(a.note.path, b.note.path),
    );

  return (query) => {
    const typed = composed(query).trim().toLowerCase();
    const words = typed.split(/\s+/).filter(Boolean);
    const found: (NoteMatch & { cost: number })[] = [];

    search: for (const { note, path, name, plain: text, starts } of known) {
      const marks: number[] = [];
      // Lower is better.
      let cost = text === plain(typed) ? -10 : text.includes(plain(typed)) ? 0 : 1;
      for (const word of words) {
        const letters = plain(word);
        const start = starts.find((at) => text.startsWith(letters, at));
        const at = start ?? text.indexOf(letters);
        const pieces = at < 0 ? acrossWords(letters, text, starts) : null;
        if (at >= 0) {
          marks.push(...range(at, letters.length));
          cost += at === 0 ? 1 : start !== undefined ? 2 : 3;
          if (!name.includes(word)) cost += 0.5; // accents typed differently
        } else if (pieces) {
          marks.push(...pieces);
          cost += 5;
        } else if (path.includes(letters)) {
          cost += 10;
        } else {
          continue search;
        }
      }
      found.push({ note, marks, cost });
    }
    return found.sort((a, b) => a.cost - b.cost);
  };
}
