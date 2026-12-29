// The way through the notes, for going back and forward like in a browser.

import { movedPath } from "./paths.ts";

export class NoteHistory {
  private paths: string[] = [];
  private at = -1;

  /** A note was opened, other than by going back or forward. */
  visit(path: string): void {
    if (this.paths[this.at] === path) return;
    this.paths = [...this.paths.slice(0, this.at + 1), path];
    this.at = this.paths.length - 1;
  }

  /** The note that is `steps` away (-1 is back, 1 is forward), if there is one. */
  peek(steps: -1 | 1): string | undefined {
    return this.paths[this.at + steps];
  }

  /** Move to where `peek` looks. */
  go(steps: -1 | 1): void {
    if (this.peek(steps) !== undefined) this.at += steps;
  }

  /** A note or folder was renamed or moved. */
  moved(from: string, to: string): void {
    this.paths = this.paths.map((path) => movedPath(path, from, to));
  }

  /** Forget the notes that aren't there any more. */
  keepOnly(exists: (path: string) => boolean): void {
    const kept: string[] = [];
    let at = -1;
    this.paths.forEach((path, index) => {
      // Two visits to a note can end up next to each other.
      if (exists(path) && kept[kept.length - 1] !== path) kept.push(path);
      if (index === this.at) at = kept.length - 1;
    });
    this.paths = kept;
    this.at = at;
  }

  clear(): void {
    this.paths = [];
    this.at = -1;
  }
}
