// Pure helpers for vault-relative paths and the file tree (no DOM, no backend).

import type { ChangeEvent, FileNode } from "./types";

/**
 * Where `path` is after `from` was renamed or moved to `to`: follows if it was
 * that entry or something inside it, otherwise stays the same.
 */
export function movedPath(path: string, from: string, to: string): string {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
}

/** Whether the tree has an entry at `path` ("" is the root). */
export function inTree(tree: FileNode, path: string): boolean {
  if (path === tree.path) return true;
  return tree.children.some(
    (child) => child.path === path || (path.startsWith(`${child.path}/`) && inTree(child, path)),
  );
}

/**
 * Whether a change on disk adds or removes something the tree shows. A file that
 * is "created" but already listed was only saved: replacing a file with a new
 * version is reported that way.
 */
export function changesTree(event: ChangeEvent, tree: FileNode | null): boolean {
  if (event.kind === "modified") return false;
  if (event.kind !== "created" || !tree) return true;
  return event.paths.some((path) => !inTree(tree, path));
}
