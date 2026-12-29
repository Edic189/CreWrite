import assert from "node:assert/strict";
import { test } from "node:test";

import { byText, newElement } from "./fakeDom.ts";
import { changesTree, movedPath } from "../src/paths.ts";
import type { FileNode } from "../src/types.ts";
import { expandTo, makeDropTarget, renderFolders } from "../src/ui/tree.ts";

const node = (path: string, children?: FileNode[]): FileNode => ({
  name: path.split("/").pop()!,
  path,
  isDir: children !== undefined,
  children: children ?? [],
});
const tree = node("", [
  node("Škola", [node("Škola/Razred", [node("Škola/Razred/1A", [])]), node("Škola/Vježba.md")]),
  node("A.md"),
]);

test("shows folders, and those within when they are opened", () => {
  const container = newElement();
  const names = () => container.children.map((row) => row.children[0].textContent);
  const selected: string[] = [];
  const draw = () =>
    renderFolders(container as unknown as HTMLElement, tree, { selected: null, counts: new Map([["Škola", 1]]) }, {
      onSelect(path) {
        selected.push(path);
        draw(); // like the app
      },
      onMove() {},
      onMenu() {},
    });
  draw();
  assert.deepEqual(names(), ["Škola"]);
  assert.equal(container.children[0].children[1].textContent, "1");
  byText("Škola", container)!.click();
  assert.deepEqual([names(), selected], [["Škola", "Razred"], ["Škola"]]);
  // The arrow closes them again, without choosing the folder.
  container.children[0].children[2].click();
  assert.deepEqual([names(), selected], [["Škola"], ["Škola"]]);
  expandTo("Škola/Razred/1A/Nova.md");
  draw();
  assert.deepEqual(names(), ["Škola", "Razred", "1A"]);
});

test("a drop moves once, however often the lists were drawn", () => {
  const target = newElement();
  const moves: string[] = [];
  for (let i = 0; i < 5; i++) {
    makeDropTarget(target as unknown as HTMLElement, "Škola", (from, toDir) => moves.push(`${from} > ${toDir}`));
  }
  const event = { preventDefault() {}, stopPropagation() {}, dataTransfer: { getData: () => "A.md" } };
  (target as unknown as HTMLElement).ondrop!(event as unknown as DragEvent);
  assert.deepEqual(moves, ["A.md > Škola"]);
});

test("a path follows its entry when that is renamed or moved", () => {
  assert.equal(movedPath("A.md", "A.md", "B.md"), "B.md");
  assert.equal(movedPath("Škola/x/N.md", "Škola", "Arhiva/Škola"), "Arhiva/Škola/x/N.md");
  assert.equal(movedPath("Škola 2/N.md", "Škola", "Posao"), "Škola 2/N.md");
  assert.equal(movedPath("", "Škola", "Posao"), "");
});

test("only added or removed entries count as a change to the tree", () => {
  const changes = (kind: "created" | "modified" | "removed" | "other", ...paths: string[]) =>
    changesTree({ kind, paths }, tree);
  assert.equal(changes("modified", "A.md"), false);
  assert.equal(changes("created", "A.md"), false, "a save that replaced the file");
  assert.equal(changes("created", "Škola/Vježba.md", "Škola", ""), false);
  assert.equal(changes("created", "Škola/Nova.md"), true);
  assert.equal(changes("created", "A.md", "B.md"), true);
  assert.equal(changes("removed", "A.md"), true);
  assert.equal(changes("other", "A.md"), true);
  assert.equal(changesTree({ kind: "created", paths: ["A.md"] }, null), true);
});
