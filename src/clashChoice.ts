// What the user has chosen between two versions of their notes (no DOM).

import type { ClashPick, ClashPiece, Clashes, SyncAnswer } from "./types.ts";

export type Clash = Extract<ClashPiece, { kind: "clash" }>;

export class ClashChoice {
  readonly files: { path: string; clashes: Clash[]; pieces: ClashPiece[]; picks: (ClashPick | null)[] }[];
  private versions: { ours: string; theirs: string };

  /** `before` is what was chosen until something changed: that counts where the places are
   * still the same. */
  constructor({ ours, theirs, files }: Clashes, before?: ClashChoice) {
    this.versions = { ours, theirs };
    this.files = files.map(({ path, pieces }) => {
      const clashes = pieces.filter((piece): piece is Clash => piece.kind === "clash");
      const old = before?.files.find((file) => file.path === path);
      const picks = clashes.map((clash) => {
        const same = old?.clashes.findIndex((c) => c.ours === clash.ours && c.theirs === clash.theirs) ?? -1;
        return same < 0 ? null : old!.picks[same];
      });
      return { path, clashes, pieces, picks };
    });
  }

  /** How many places of a note still wait. */
  left(file: number): number {
    return this.files[file].picks.filter((pick) => pick === null).length;
  }

  get isDone(): boolean {
    return this.files.every((_, i) => this.left(i) === 0);
  }

  answer(): SyncAnswer {
    const files = this.files.map(({ path, picks }) => ({ path, picks: picks.filter((pick) => pick !== null) }));
    return { ...this.versions, files };
  }
}

/** The lines of a piece that nobody has to choose in, without those far from a choice.
 * Null stands for lines that were left out. */
export function linesAround(text: string, isFirst: boolean, isLast: boolean, near = 3): (string | null)[] {
  const lines = text.replace(/\n$/, "").split("\n");
  const head = isFirst ? 0 : near;
  const tail = isLast ? 0 : near;
  if (lines.length <= head + tail + 1) return lines;
  return [...lines.slice(0, head), null, ...(tail ? lines.slice(-tail) : [])];
}
