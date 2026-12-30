// The page where the user chooses between what they wrote on this computer and what is on
// GitHub, in the places where both have changed. Nothing changes until they are done.

import { type Clash, ClashChoice, linesAround } from "../clashChoice.ts";
import { noteName, parentDir } from "../notesView.ts";
import type { Clashes, ClashPick, ClashPiece, SyncAnswer } from "../types";
import { make, radios, segments } from "./controls.ts";
import { device } from "./platform.ts";
import { View } from "./view.ts";
import { diffPieces, type Piece } from "./wordDiff.ts";

const SIDES: [ClashPick, string][] = [
  ["ours", `On this ${device}`],
  ["theirs", "On GitHub"],
  ["both", "Both, one after the other"],
];

export class ClashView {
  private view = new View("Choose what stays", "history clashes");
  private list = make("div", "view-list history-list");
  private save = make("button", "modal-btn primary", "Save what I chose");
  private left = make("p", "clash-left");
  private choice: ClashChoice | null = null;
  private shown = 0;

  /** `onSave` resolves to clashes that have come up meanwhile, or null when it is over. */
  constructor(private onSave: (answer: SyncAnswer) => Promise<Clashes | null>) {
    this.view.side.append(this.list, make("div", "clash-end", this.left, this.save));
    this.save.addEventListener("click", () => void this.finish());
  }

  get isOpen(): boolean {
    return this.view.isOpen;
  }

  open(clashes: Clashes): void {
    this.choice = new ClashChoice(clashes, this.choice ?? undefined);
    this.shown = 0;
    this.render();
    this.view.open();
    this.list.querySelector<HTMLElement>(".selected")?.focus({ preventScroll: true });
  }

  /** Forget what was chosen: another vault is open. */
  reset(): void {
    this.view.close();
    this.choice = null;
  }

  private async finish(): Promise<void> {
    if (!this.choice?.isDone) return;
    this.save.disabled = true;
    this.save.textContent = "Saving…";
    const more = await this.onSave(this.choice.answer());
    if (more) {
      this.open(more);
      this.left.textContent = `Something has changed meanwhile. ${this.left.textContent}`;
    } else {
      this.reset();
    }
  }

  private render(): void {
    this.renderList();
    this.renderNote();
  }

  private renderList(): void {
    const choice = this.choice!;
    const hadFocus = this.list.contains(document.activeElement);
    const rows = choice.files.map(({ path, clashes }, i) => {
      const left = choice.left(i);
      const all = clashes.length;
      const state = left === 0 ? "Chosen" : left === all ? `${count(all, "place")} to choose` : `${left} of ${all} places left`;
      const row = make("button", "note-row", make("span", "note-row-title", nameOf(path)), make("span", "note-row-details", state));
      row.classList.toggle("selected", i === this.shown);
      row.classList.toggle("done", left === 0);
      row.addEventListener("click", () => {
        this.shown = i;
        this.render();
        this.view.main.scrollTop = 0;
      });
      return row;
    });
    this.list.replaceChildren(...rows);
    if (hadFocus) rows[this.shown]?.focus();

    const left = choice.files.reduce((total, _, i) => total + choice.left(i), 0);
    this.left.textContent = left ? `${count(left, "place")} left. Nothing changes until you save.` : "Everything is chosen.";
    this.save.disabled = left > 0;
    this.save.textContent = "Save what I chose";
  }

  private renderNote(): void {
    const { path, pieces, clashes, picks } = this.choice!.files[this.shown];
    const page = make("div", "history-page", make("h1", "settings-title", nameOf(path)));
    if (parentDir(path)) page.append(make("p", "history-description file-folder", parentDir(path)));
    const intro = "This note was changed here and on another device, in the same place. Choose what stays.";
    page.append(make("p", "clash-intro", intro));

    if (clashes.length > 1) {
      const all = segments<ClashPick>([["ours", `This ${device}`], ["theirs", "GitHub"], ["both", "Both"]], (pick) => {
        picks.fill(pick);
        this.render();
        this.view.main.querySelector<HTMLElement>(".clash-all input:checked")?.focus();
      });
      if (picks.every((pick) => pick && pick === picks[0])) all.set(picks[0]!);
      all.el.setAttribute("aria-label", "All places in this note");
      page.append(make("div", "clash-all", make("span", "", "All places in this note"), all.el));
    }

    const text = make("div", "clash-text");
    let number = 0;
    pieces.forEach((piece: ClashPiece, i) => {
      if (piece.kind === "settled") {
        text.append(settledLines(piece.text, i === 0, i === pieces.length - 1));
        return;
      }
      const at = number++;
      text.append(this.clash(piece, `Place ${at + 1} of ${clashes.length}`, picks[at], (pick) => {
        picks[at] = pick;
        this.renderList();
        const all = this.view.main.querySelector<HTMLElement>(".clash-all");
        // It says what is chosen only while that is the same everywhere.
        all?.querySelectorAll("input").forEach((input, side) => (input.checked = picks.every((p) => p === SIDES[side][0])));
      }));
    });
    page.append(text);
    this.view.main.replaceChildren(page);
  }

  private clash(piece: Clash, label: string, pick: ClashPick | null, onPick: (pick: ClashPick) => void): HTMLElement {
    const [ours, theirs] = [piece.ours, piece.theirs].map(linesOf);
    const words = diffPieces([...ours.map((line) => ["-", line] as [string, string]), ...theirs.map((line) => ["+", line] as [string, string])]);
    const lines = { ours: words.slice(0, ours.length), theirs: words.slice(ours.length) };
    const choice = radios<ClashPick>(
      "clash",
      SIDES.map(([side]) => side),
      (side) => {
        const name = make("span", "clash-side", SIDES.find(([other]) => other === side)![1]);
        if (side === "both") return make("span", "clash-option", name);
        return make("span", `clash-option ${side}`, name, ...(lines[side].length ? lines[side].map(drawLine) : [make("span", "clash-none", "These lines were deleted.")]));
      },
      onPick,
    );
    choice.el.setAttribute("aria-label", label);
    if (pick) choice.set(pick);
    return choice.el;
  }
}

const nameOf = (path: string) => (/\.(md|markdown)$/i.test(path) ? noteName(path) : path.split("/").pop()!);

const linesOf = (text: string) => (text ? text.replace(/\n$/, "").split("\n") : []);

function drawLine(pieces: Piece[]): HTMLElement {
  return make("span", "clash-line", ...pieces.map(([text, differs]) => (differs ? make("mark", "", text) : text)));
}

/** The text around a choice, to see where in the note it is. */
function settledLines(text: string, isFirst: boolean, isLast: boolean): HTMLElement {
  const lines = linesAround(text, isFirst, isLast).map((line) => (line === null ? make("span", "clash-gap", "⋯") : make("span", "clash-line", line)));
  return make("div", "clash-settled", ...lines);
}

function count(number: number, noun: string): string {
  return `${number} ${noun}${number === 1 ? "" : "s"}`;
}
