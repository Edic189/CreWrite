// Git in the first column: one line with how much has changed. A click on it opens a
// menu with what can be done.

import type { GitStatus } from "../types";
import { iconSvg } from "./icons.ts";
import { type MenuItem, openMenu } from "./menu.ts";

export interface GitCallbacks {
  /** Create a Git repo in the vault. */
  onInit: () => void;
  /** Commit all current changes. */
  onCommit: () => void;
  /** Discard all changes since the last commit. */
  onDiscard: () => void;
  /** Show the versions of the vault. */
  onHistory: () => void;
}

export class GitLine {
  /** What was shown last; `null` when there is no line. */
  status: GitStatus | null = null;

  constructor(private button: HTMLButtonElement, private cb: GitCallbacks) {
    button.addEventListener("click", () => openMenu(button, this.items()));
    this.render(null);
  }

  /** Show `status`; `null` hides the line (no vault open, or Git turned off). */
  render(status: GitStatus | null): void {
    this.status = status;
    this.button.hidden = !status;
    if (!status) return;
    const { isRepo, filesChanged } = status;
    this.button.innerHTML = iconSvg("git");
    this.button.append(
      !isRepo ? "Git is off" : filesChanged ? count(filesChanged, "change") : "No changes",
    );
  }

  private items(): MenuItem[] {
    const { status, cb } = this;
    if (!status) return [];
    if (!status.isRepo) {
      return [
        { text: "Git can keep every version of your notes." },
        { label: "Turn on for this vault", run: cb.onInit },
      ];
    }
    if (!status.filesChanged) {
      return [{ text: "Everything is committed." }, { label: "History", run: cb.onHistory }];
    }
    const items: MenuItem[] = [
      { text: changedLines(status) },
      { label: "Commit…", run: cb.onCommit },
      { label: "Changes and history", run: cb.onHistory },
    ];
    // Without a commit there is nothing to go back to.
    if (status.hasHead) items.push("line", { label: "Discard all changes…", danger: true, run: cb.onDiscard });
    return items;
  }
}

/** How much has changed since the last commit. */
export function changedLines(status: GitStatus): string {
  return `+${status.added} −${status.removed} lines in ${count(status.filesChanged, "file")}`;
}

function count(number: number, noun: string): string {
  return `${number} ${noun}${number === 1 ? "" : "s"}`;
}
