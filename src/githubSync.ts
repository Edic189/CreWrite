// Keeps a vault the same as its repository on GitHub: gets what is new there, puts it
// together with what is here, and sends the rest (no DOM, see tests/githubSync.test.ts).

import type { Clashes, SyncAnswer, SyncOutcome } from "./types.ts";

export type SyncState =
  /** Nothing is being done, and nothing is wrong. */
  | "rest"
  | "busy"
  /** GitHub can't be reached. It is tried again by itself. */
  | "offline"
  | "signedOut"
  /** The user has to choose between two versions. */
  | "clashes"
  | "failed";

export interface SyncDeps {
  /** See whether GitHub has something new. */
  look: () => Promise<boolean>;
  /** Put it together with the files of the vault. */
  take: (answer: SyncAnswer | null) => Promise<SyncOutcome>;
  /** Send the versions that aren't there. Null: there is something new again. */
  send: () => Promise<number | null>;
  /** Run `change` while nothing is unsaved and nobody types. Null: that didn't come. */
  inPause: <T>(change: () => Promise<T>) => Promise<T | null>;
  /** Files of the vault have changed on the disk. */
  onTaken: (files: number) => Promise<void> | void;
  onChange: () => void;
}

/** How often to begin again when another computer keeps sending. */
const ROUNDS = 4;

export class GitHubSync {
  state: SyncState = "rest";
  /** What GitHub said, when the state is "failed". */
  problem = "";
  clashes: Clashes | null = null;
  /** When it last came to an end without a problem, in milliseconds since 1970. */
  doneAt = 0;
  private deps: SyncDeps;
  private running: Promise<void> | null = null;
  private isWanted = false;
  /** Changes when another vault is opened: what still runs for the last one is over. */
  private vault = 0;

  constructor(deps: SyncDeps) {
    this.deps = deps;
  }

  /** Another vault is open. */
  reset(): void {
    this.vault++;
    this.isWanted = false;
    this.clashes = null;
    this.doneAt = 0;
    this.set("rest");
  }

  /** Get and send. While that is being done already, once more after it. */
  async run(): Promise<void> {
    this.isWanted = true;
    this.running ??= (async () => {
      while (this.isWanted) {
        this.isWanted = false;
        await this.once(null);
      }
    })().finally(() => (this.running = null));
    await this.running;
  }

  /** Go on with what the user chose. Resolves to whether that settled everything. */
  async settle(answer: SyncAnswer): Promise<boolean> {
    await this.running;
    this.running = this.once(answer).finally(() => (this.running = null));
    await this.running;
    return this.state !== "clashes";
  }

  private async once(answer: SyncAnswer | null): Promise<void> {
    const { deps, vault } = this;
    const isOver = () => vault !== this.vault;
    this.set("busy");
    try {
      for (let round = 0; round < ROUNDS; round++) {
        const isNew = answer ? true : await deps.look();
        if (isOver()) return;
        if (isNew) {
          const outcome = await deps.inPause(() => deps.take(answer));
          if (isOver()) return;
          if (!outcome) return this.set("rest"); // the next time
          answer = null;
          if (outcome.kind === "clashes") {
            this.clashes = outcome;
            return this.set("clashes");
          }
          this.clashes = null;
          if (outcome.got > 0) await deps.onTaken(outcome.got);
        }
        const sent = await deps.send();
        if (isOver()) return;
        if (sent === null) continue;
        this.clashes = null;
        this.doneAt = Date.now();
        return this.set("rest");
      }
      this.fail("The notes on GitHub keep changing. Try again in a moment.");
    } catch (err) {
      if (isOver()) return;
      const { kind, message } = (err ?? {}) as { kind?: string; message?: string };
      if (kind === "Offline") this.set("offline");
      else if (kind === "SignedOut") this.set("signedOut");
      else this.fail(message ?? String(err));
    }
  }

  private fail(problem: string): void {
    this.problem = problem;
    this.set("failed");
  }

  private set(state: SyncState): void {
    this.state = state;
    this.deps.onChange();
  }
}
