// Which notes the list shows, and in what order (no DOM, no backend).

import type { NoteInfo } from "./types";

/** What is chosen in the first column. */
export type View =
  | { kind: "all" }
  | { kind: "today" }
  | { kind: "folder"; path: string }
  | { kind: "tag"; tag: string };

/** Filename of a note, without its extension. */
export function noteName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.(md|markdown)$/i, "");
}

/** What a link calls a note, however its letters are written (as `name_key` in the
 * backend). */
export function linkKey(target: string): string {
  const path = target.replace(/\\/g, "/").replace(/\.(md|markdown)$/i, "");
  return path.normalize("NFC").toLowerCase();
}

/** Everything that links can call these notes: their paths and names. */
export function linkKeys(notes: NoteInfo[]): Set<string> {
  return new Set(notes.flatMap(({ path }) => [linkKey(path), linkKey(noteName(path))]));
}

/** Folder that an entry is in ("" is the vault itself). */
export function parentDir(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("/"), 0));
}

/** Whether two moments (in milliseconds) are on the same day here. */
function isSameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/** Whether `view` has this note. A folder also has what is in its subfolders. */
export function isInView(note: Pick<NoteInfo, "path" | "tags" | "modified">, view: View, now: number): boolean {
  switch (view.kind) {
    case "all":
      return true;
    case "today":
      return isSameDay(note.modified, now);
    case "folder":
      return note.path.startsWith(`${view.path}/`);
    case "tag":
      return note.tags.some((tag) => tag.toLowerCase() === view.tag.toLowerCase());
  }
}

/** The notes in `view`, the last changed first. */
export function notesIn(notes: NoteInfo[], view: View, now: number): NoteInfo[] {
  return notes
    .filter((note) => isInView(note, view, now))
    .sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path));
}

/** How many notes each folder has, with those in its subfolders. */
export function folderCounts(notes: Pick<NoteInfo, "path">[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { path } of notes) {
    for (let dir = parentDir(path); dir; dir = parentDir(dir)) {
      counts.set(dir, (counts.get(dir) ?? 0) + 1);
    }
  }
  return counts;
}

/** What to call something that was deleted at once: a note, a folder, or some of both. */
export function deletionName(files: string[]): { name: string; details: string } {
  const notes = files.filter((file) => /\.md$/i.test(file)).length;
  const count = `${notes} ${notes === 1 ? "note" : "notes"}`;
  if (files.length === 1) return { name: noteName(files[0]), details: parentDir(files[0]) };
  let dir = parentDir(files[0]);
  while (dir && !files.every((file) => file.startsWith(`${dir}/`))) dir = parentDir(dir);
  return dir ? { name: dir.slice(dir.lastIndexOf("/") + 1), details: count } : { name: count, details: "" };
}

/** When something was changed: the time today, otherwise the day (and the time, if wanted). */
export function dateLabel(time: number, now: number, withTime = false): string {
  const date = new Date(time);
  const clock = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (isSameDay(time, now)) return `Today, ${clock}`;
  const end = withTime ? `, ${clock}` : "";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(time, yesterday.getTime())) return `Yesterday${end}`;
  const isThisYear = date.getFullYear() === new Date(now).getFullYear();
  const day = date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: isThisYear ? undefined : "numeric",
  });
  return day + end;
}

/** A name for a new note in `dir` that isn't taken. */
export function newNotePath(dir: string, notes: string[]): string {
  const taken = new Set(notes.map((path) => path.normalize("NFC").toLowerCase()));
  for (let number = 1; ; number++) {
    const name = `${dir ? `${dir}/` : ""}Untitled${number > 1 ? ` ${number}` : ""}.md`;
    if (!taken.has(name.normalize("NFC").toLowerCase())) return name;
  }
}
