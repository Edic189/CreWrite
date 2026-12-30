// Git in the first column: one line with how much has changed. A click on it opens a
// menu with what can be done.

import type { SyncState } from "../githubSync.ts";
import type { GitStatus } from "../types";
import { make } from "./controls.ts";
import { iconSvg } from "./icons.ts";
import { type MenuItem, openMenu } from "./menu.ts";
import { device } from "./platform.ts";

export interface GitCallbacks {
  /** Create a Git repo in the vault. */
  onInit: () => void;
  /** Commit all current changes. */
  onCommit: () => void;
  /** Discard all changes since the last commit. */
  onDiscard: () => void;
  /** Show the versions of the vault. */
  onHistory: () => void;
  /** How it is going with GitHub. */
  github: () => { isOffered: boolean; state: SyncState; problem: string };
  onConnect: () => void;
  onSync: () => void;
  /** Choose between two versions of notes. */
  onChoose: () => void;
  onOpenGitHub: () => void;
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
    this.button.innerHTML = iconSvg("git");
    const [text, needsUser] = this.label(status);
    this.button.append(make("span", `side-label ${needsUser ? "needs-user" : ""}`, text));
  }

  /** The most important thing about the vault, and whether the user has to do something. */
  private label({ isRepo, filesChanged, github }: GitStatus): [text: string, needsUser: boolean] {
    if (!isRepo) return ["Git is off", false];
    const { isOffered, state } = this.cb.github();
    if (!isOffered) github = null;
    if (github) {
      if (state === "clashes") return ["Choose what stays", true];
      if (state === "signedOut") return ["Sign in to GitHub", true];
      if (state === "failed") return ["Not sent to GitHub", true];
      if (state === "busy") return ["Updating…", false];
    }
    if (filesChanged) return [count(filesChanged, "change"), false];
    if (!github) return ["No changes", false];
    if (github.unsent) return [`${github.unsent} to send`, false];
    return [state === "offline" ? "Offline" : "On GitHub", false];
  }

  /** What is on GitHub changed, or the way to it. */
  refresh(): void {
    this.render(this.status);
  }

  private items(): MenuItem[] {
    const { status, cb } = this;
    if (!status) return [];
    if (!status.isRepo) {
      return [
        { text: "Git can keep every version of your notes." },
        { label: "Turn on for this vault", run: cb.onInit },
        ...this.githubItems(status),
      ];
    }
    if (!status.filesChanged) {
      return [
        { text: "Everything is committed." },
        { label: "History", run: cb.onHistory },
        ...this.githubItems(status),
      ];
    }
    const items: MenuItem[] = [
      { text: changedLines(status) },
      { label: "Commit…", run: cb.onCommit },
      { label: "Changes and history", run: cb.onHistory },
      ...this.githubItems(status),
    ];
    // Without a commit there is nothing to go back to.
    if (status.hasHead) items.push("line", { label: "Discard all changes…", danger: true, run: cb.onDiscard });
    return items;
  }

  private githubItems({ github }: GitStatus): MenuItem[] {
    const { cb } = this;
    const { isOffered, state, problem } = cb.github();
    if (!isOffered) return [];
    if (!github) return ["line", { label: "Connect to GitHub…", run: cb.onConnect }];
    const { unsent, leftOut } = github;
    const waiting = unsent ? `${count(unsent, "commit")} ${unsent === 1 ? "waits" : "wait"} to be sent.` : "";
    const texts: Record<SyncState, string> = {
      rest: waiting || "Every commit is on GitHub.",
      busy: "Getting and sending…",
      offline: `GitHub can't be reached. ${waiting || "Nothing waits to be sent."} It is tried again by itself.`,
      signedOut: "GitHub wants you to sign in again.",
      clashes: "Some notes were changed here and on GitHub, in the same place.",
      failed: problem,
    };
    const items: MenuItem[] = ["line", { text: texts[state] }];
    if (leftOut.length) {
      const more = leftOut.length > 1 ? ` and ${leftOut.length - 1} more` : "";
      items.push({ text: `Too big for GitHub, so only on this ${device}: ${leftOut[0]}${more}` });
    }
    if (state === "clashes") items.push({ label: "Choose what stays…", run: cb.onChoose });
    else if (state === "signedOut") items.push({ label: "Sign in to GitHub…", run: cb.onConnect });
    else if (state !== "busy") items.push({ label: "Get and send now", run: cb.onSync });
    items.push({ label: "Open on GitHub", run: cb.onOpenGitHub });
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
