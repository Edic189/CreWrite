// The dialog that signs in to GitHub and has the user pick a repository there.

import type { GitHubRepo, GitHubRepos, SignIn, SignInProgress } from "../types";
import { make, radios, settingRow, switchControl } from "./controls.ts";
import { openCard } from "./modal.ts";
import { device, isAndroid } from "./platform.ts";

export interface GitHubDialogDeps {
  signIn: () => Promise<SignIn>;
  check: () => Promise<SignInProgress>;
  cancel: () => Promise<void>;
  repos: () => Promise<GitHubRepos>;
  openPage: (url: string) => void;
  copy: (text: string) => void;
}

export interface Picked {
  repo: GitHubRepo;
  /** Commit by itself from now on. */
  commits: boolean;
}

interface Options {
  login: string | null;
  title: string;
  /** What will happen with the repository, above the list. */
  about: string;
  confirmLabel: string;
  /** Offer to commit by itself. */
  offersCommits: boolean;
  /** Only to sign in: there is a repository already. */
  signsInOnly?: boolean;
}

/** Resolves to what was picked, `"signedIn"` when only that was wanted, or null. */
export function askGitHub(deps: GitHubDialogDeps, opts: Options): Promise<Picked | "signedIn" | null> {
  return new Promise((resolve) => {
    const body = make("div", "github-body");
    const cancel = make("button", "modal-btn", "Cancel");
    const ok = make("button", "modal-btn primary");
    const card = make("div", "modal-card github-card", make("div", "modal-title", opts.title), body, make("div", "modal-actions", cancel, ok));
    let isOpen = true;
    let confirm: (() => void) | null = null;

    const finish = (result: Picked | "signedIn" | null) => {
      isOpen = false;
      window.removeEventListener("focus", onReturn);
      if (result === null) void deps.cancel().catch(() => {});
      close();
      resolve(result);
    };
    /** What the button at the end does, if there is something for it. */
    const offer = (label: string, run: (() => void) | null) => {
      confirm = run;
      ok.textContent = label;
      ok.disabled = !run;
    };
    ok.addEventListener("click", () => confirm?.());
    cancel.addEventListener("click", () => finish(null));
    const close = openCard(
      card,
      (e) => {
        if (e.key === "Enter" && document.activeElement?.matches("button:not(.primary)")) return; // its own click
        e.preventDefault();
        if (e.key === "Escape") finish(null);
        else confirm?.();
      },
      () => {}, // the code would be lost with a stray click
    );

    // The user comes back from GitHub's page in the browser.
    let returned: (() => void) | null = null;
    const onReturn = () => returned?.();
    window.addEventListener("focus", onReturn);

    const say = (...parts: (string | Node)[]) => make("p", "modal-message", ...parts);
    const page = (label: string, url: string) => {
      const button = make("button", "link-btn", label);
      button.addEventListener("click", () => deps.openPage(url));
      return button;
    };
    const fail = (err: unknown, again: () => void) => {
      if (!isOpen) return;
      const { message } = (err ?? {}) as { message?: string };
      const text = message ?? String(err);
      body.replaceChildren(say(`${text.charAt(0).toUpperCase()}${text.slice(1)}.`));
      offer("Try again", again);
      ok.focus();
    };

    async function signIn(): Promise<void> {
      returned = null;
      body.replaceChildren(say("Asking GitHub for a code…"));
      offer("Open GitHub", null);
      try {
        const { code, url, pause } = await deps.signIn();
        if (!isOpen) return;
        const shown = make("div", "github-code", code);
        const copy = make("button", "link-btn", "Copy");
        copy.addEventListener("click", () => {
          deps.copy(code);
          copy.textContent = "Copied";
        });
        const waiting = say("Then come back here. Your password stays on GitHub's page: CreWrite never sees it.");
        body.replaceChildren(
          say("Type this code on the page of GitHub that opens, and allow CreWrite there."),
          make("div", "github-code-line", shown, copy),
          waiting,
        );
        offer("Copy the code and open GitHub", () => {
          deps.copy(code);
          copy.textContent = "Copied";
          deps.openPage(url);
          waiting.textContent = "Waiting for you to allow it on GitHub…";
        });
        ok.focus();
        await waitFor(pause);
      } catch (err) {
        fail(err, () => void signIn());
      }
    }

    async function waitFor(pause: number): Promise<void> {
      while (isOpen) {
        await new Promise((done) => setTimeout(done, pause * 1000));
        if (!isOpen) return;
        const progress = await deps.check();
        if (progress.kind === "done") return signedIn(progress.login);
        pause = progress.pause;
      }
    }

    function signedIn(login: string): void {
      if (!isOpen) return;
      if (opts.signsInOnly) finish("signedIn");
      else void choose(login);
    }

    let shown = "";
    let chosen: string | null = null;
    let commits = opts.offersCommits;
    async function choose(login: string, isQuiet = false): Promise<void> {
      if (!isQuiet) {
        body.replaceChildren(say("Looking at your repositories…"));
        offer(opts.confirmLabel, null);
      }
      try {
        const repos = await deps.repos();
        if (!isOpen) return;
        returned = () => void choose(login, true); // a new one may be there now
        const now = JSON.stringify(repos.list);
        if (isQuiet && now === shown) return;
        shown = now;
        showRepos(login, repos);
      } catch (err) {
        if (isQuiet) return;
        const { kind } = (err ?? {}) as { kind?: string };
        if (kind === "SignedOut" && isOpen) void signIn();
        else fail(err, () => void choose(login));
      }
    }

    function showRepos(login: string, { list, known, create, allow }: GitHubRepos): void {
      if (!list.length) {
        body.replaceChildren(
          say(`You are signed in as ${login}, but there is no repository for CreWrite yet. That is two steps on GitHub:`),
          make(
            "ol",
            "github-steps",
            make("li", "", page("Make a private repository", create), " and leave everything else empty."),
            make("li", "", page("Let CreWrite use it", allow), " with “Only select repositories”, so that it sees no other."),
          ),
          say("When you come back, it is here."),
        );
        offer(opts.confirmLabel, null);
        return;
      }
      const address = (url: string) => url.toLowerCase().replace(/\.git$/, "");
      chosen =
        list.find((repo) => repo.url === chosen)?.url ??
        list.find((repo) => known && address(repo.url) === address(known))?.url ??
        (list.length === 1 ? list[0].url : null);
      const warning = say("Everyone on the internet can read this repository, and so your notes.");
      warning.classList.add("github-warning");
      const choice = radios(
        "github-list",
        list.map((repo) => repo.url),
        (url) => {
          const repo = list.find((repo) => repo.url === url)!;
          return make("span", "github-repo", make("strong", "", repo.name), make("span", "", repo.isPrivate ? "Private" : "Public"));
        },
        (url) => {
          chosen = url;
          sync();
        },
      );
      choice.el.setAttribute("aria-label", "Repository");
      const sync = () => {
        const repo = list.find((repo) => repo.url === chosen);
        warning.hidden = !repo || repo.isPrivate;
        offer(opts.confirmLabel, repo ? () => finish({ repo, commits }) : null);
      };
      const parts: HTMLElement[] = [say(opts.about), choice.el, warning];
      if (opts.offersCommits) {
        const box = switchControl((on) => (commits = on));
        box.set(commits);
        parts.push(settingRow(isAndroid ? "Commit by itself when you leave the app" : "Commit by itself every 15 minutes", box as never, "Only what is committed goes to GitHub."));
      }
      const links = make("p", "modal-message github-links", page("New repository", create), page("Let CreWrite use another one", allow));
      body.replaceChildren(...parts, links);
      choice.set(chosen ?? "");
      sync();
      body.querySelector<HTMLElement>("input:checked")?.focus();
    }

    if (opts.login && !opts.signsInOnly) void choose(opts.login);
    else void signIn();
  });
}

/** The name of a repository in its address: "ana/notes". */
export function repoName(url: string): string {
  return url.replace(/\.git$/, "").split("/").slice(-2).join("/");
}

/** What GitHub means for the open vault, for the settings. */
export function githubGroup(opts: {
  url: string | null;
  login: string | null;
  hasVault: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onSignOut: () => void;
}): HTMLElement {
  const row = (label: string, help: string, action: string, run: () => void) => {
    const button = make("button", "modal-btn", action);
    button.addEventListener("click", run);
    return make("div", "setting-row", make("span", "setting-text", make("span", "setting-label", label), make("span", "setting-help", help)), button);
  };
  const group = make("section", "settings-group", make("h2", "settings-group-title", "GitHub"));
  if (opts.url) {
    group.append(row(`On GitHub as ${repoName(opts.url)}`, "Every commit of this vault is sent there, and what is new there comes here.", "Disconnect…", opts.onDisconnect));
  } else if (opts.hasVault) {
    group.append(row(`Only on this ${device}`, `On GitHub, the notes and their history are safe if something happens to this ${device}, and they come to your other devices.`, "Connect…", opts.onConnect));
  }
  if (opts.login) group.append(row(`Signed in as ${opts.login}`, "In this app only. The browser has its own account.", "Sign out…", opts.onSignOut));
  return group;
}
