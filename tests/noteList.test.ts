import assert from "node:assert/strict";
import { test } from "node:test";

import { newElement } from "./fakeDom.ts";
import { type ListedNote, NoteList } from "../src/ui/noteList.ts";

test("draws a long list in parts, and the arrow keys go through all of it", () => {
  const mount = Object.assign(newElement(), { scrollTop: 0, scrollHeight: 5000, clientHeight: 500 });
  const opened: string[] = [];
  const list = new NoteList(mount as unknown as HTMLElement, {
    onOpen: (note, byArrow) => opened.push(`${note.path} ${byArrow}`),
    onMenu() {},
  });
  const notes = Array.from({ length: 250 }, (_, i): ListedNote => {
    return { path: `${i}.md`, title: String(i), text: "", details: "" };
  });
  const press = (key: string) => mount.fire("keydown", { key });

  list.show(notes, "99.md", false, "");
  assert.equal(mount.children.length, 100);
  press("ArrowDown");
  press("ArrowUp");
  mount.children[3].click();
  assert.deepEqual(opened, ["100.md true", "98.md true", "3.md false"]);

  mount.fire("scroll");
  assert.equal(mount.children.length, 100, "the end is still far");
  mount.scrollTop = 4400;
  mount.fire("scroll");
  mount.fire("scroll");
  assert.equal(mount.children.length, 250);

  // The same list again, with something changed in it, stays where it was.
  list.show(notes.slice(1), "99.md", true, "");
  assert.deepEqual([mount.children.length, mount.scrollTop], [249, 4400]);
  list.show(notes, null, false, "");
  assert.deepEqual([mount.children.length, mount.scrollTop], [100, 0]);
  press("ArrowUp");
  assert.equal(opened.length, 3);
  list.show([], null, false, "Nothing here.");
  assert.equal(mount.children[0].textContent, "Nothing here.");
});
