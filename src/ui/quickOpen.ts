// Quick open (⌘O): type a few letters of a note's name and press Enter.

import { composed, type Note, noteMatcher } from "./noteMatch.ts";

interface QuickOpenOptions {
  notes: Note[];
  /** Paths of the notes to offer first, the most recent one first. */
  recent: string[];
  /** What the empty box says. */
  placeholder?: string;
  onOpen: (path: string) => void;
  /** Create a note with the name (or path) that was typed. If left out, there is no
   * offer to. */
  onCreate?: (name: string) => void;
  /** Closed without choosing anything. */
  onCancel: () => void;
}

const MAX_ROWS = 50;

/** Show the box. Returns a function that closes it. */
export function quickOpen(opts: QuickOpenOptions): () => void {
  const match = noteMatcher(opts.notes, opts.recent);

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay quick-open";
  const card = document.createElement("div");
  card.className = "modal-card";
  const input = document.createElement("input");
  input.className = "modal-input";
  input.type = "text";
  input.placeholder = opts.placeholder ?? "Open or create a note…";
  input.spellcheck = false;
  const list = document.createElement("div");
  list.className = "quick-open-list";
  card.append(input, list);
  overlay.append(card);

  let rows: { row: HTMLElement; choose: () => void }[] = [];
  let selected = 0;

  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };
  const cancel = () => {
    close();
    opts.onCancel();
  };

  const select = (index: number) => {
    rows[selected]?.row.classList.remove("selected");
    selected = index;
    rows[selected]?.row.classList.add("selected");
    rows[selected]?.row.scrollIntoView({ block: "nearest" });
  };

  const addRow = (title: HTMLElement[], details: string, onChoose: () => void) => {
    const row = document.createElement("div");
    row.className = "quick-open-row";
    const name = span("quick-open-name", "");
    name.append(...title);
    row.append(name, span("quick-open-folder", details));
    const choose = () => {
      close();
      onChoose();
    };
    row.addEventListener("click", choose);
    rows.push({ row, choose });
  };

  const update = () => {
    const query = input.value.trim();
    rows = [];
    for (const { note, marks } of match(query).slice(0, MAX_ROWS)) {
      const folder = note.path.split("/").slice(0, -1).join(" / ");
      addRow(marked(composed(note.name), marks), folder, () => opts.onOpen(note.path));
    }
    const { onCreate } = opts;
    const typed = composed(query).toLowerCase();
    const exists = opts.notes.some((note) => {
      const path = note.path.replace(/\.(md|markdown)$/i, "");
      return [note.name, path].some((name) => composed(name).toLowerCase() === typed);
    });
    if (query && !exists && onCreate) {
      addRow([span("", `Create “${query}”`)], "New note", () => onCreate(query));
    }
    list.replaceChildren(...rows.map(({ row }) => row));
    select(0);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return; // Enter ends the composition
    if (e.key === "Escape") cancel();
    else if (e.key === "Enter") rows[selected]?.choose();
    else if (e.key === "ArrowDown") select(Math.min(selected + 1, rows.length - 1));
    else if (e.key === "ArrowUp") select(Math.max(selected - 1, 0));
    else return;
    e.preventDefault();
  };

  input.addEventListener("input", update);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) cancel();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(overlay);
  update();
  input.focus();
  return cancel;
}

function span(className: string, text: string): HTMLElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}

/** `text` with the characters at `marks` highlighted. */
function marked(text: string, marks: number[]): HTMLElement[] {
  const parts: HTMLElement[] = [];
  const isMarked = new Set(marks);
  for (let from = 0; from < text.length; ) {
    let to = from + 1;
    while (to < text.length && isMarked.has(to) === isMarked.has(from)) to++;
    parts.push(span(isMarked.has(from) ? "hit" : "", text.slice(from, to)));
    from = to;
  }
  return parts;
}
