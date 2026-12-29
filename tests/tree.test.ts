import assert from "node:assert/strict";
import { test } from "node:test";

import { newElement } from "./fakeDom.ts";
import { changesTree, movedPath } from "../src/paths.ts";
import type { FileNode } from "../src/types.ts";

// Loaded here, not above: all of a file's static imports are resolved before any
// of them runs, which would be before fakeDom can deal with the icons.
const { renderTree } = await import("../src/ui/tree.ts");

const node = (path: string, children?: FileNode[]): FileNode => ({
  name: path.split("/").pop()!,
  path,
  isDir: children !== undefined,
  children: children ?? [],
});
const tree = node("", [node("Škola", [node("Škola/Vježba.md")]), node("A.md")]);

test("a click on the empty area runs once, however often the tree was drawn", () => {
  const container = newElement();
  let clicks = 0;
  const draw = () =>
    renderTree(container as unknown as HTMLElement, tree, { selectedPath: null }, {
      onOpenFile() {},
      onSelectDir() {
        clicks++;
        draw(); // like the app: selecting redraws
      },
      onMove() {},
    });
  for (let i = 0; i < 5; i++) draw();

  container.click();
  container.click();
  assert.equal(clicks, 2);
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
