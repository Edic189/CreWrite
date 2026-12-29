// The vault's folders, in the first column. Notes and folders can be dropped on them
// to be moved there.

import type { FileNode } from "../types";
import { iconSvg } from "./icons.ts";
import { isTouchScreen } from "./phone.ts";

export interface FolderCallbacks {
  onSelect: (path: string) => void;
  /** An item was dropped on a folder ("" = the vault itself). */
  onMove: (from: string, toDir: string) => void;
  /** A folder was right-clicked. */
  onMenu: (path: string, at: { x: number; y: number }) => void;
}

interface FolderState {
  /** The folder whose notes are listed, if any. */
  selected: string | null;
  /** Notes in each folder. */
  counts: Map<string, number>;
}

/** Folders that show their subfolders. */
const expanded = new Set<string>();

/** Draw the folders of `root` into `container`. */
export function renderFolders(
  container: HTMLElement,
  root: FileNode,
  state: FolderState,
  cb: FolderCallbacks,
): void {
  const draw = () => renderFolders(container, root, state, cb);
  const rows: HTMLElement[] = [];
  const add = (folder: FileNode, depth: number) => {
    const folders = folder.children.filter((child) => child.isDir);
    rows.push(folderRow(folder, depth, folders.length > 0, state, cb, draw));
    if (expanded.has(folder.path)) folders.forEach((child) => add(child, depth + 1));
  };
  root.children.filter((child) => child.isDir).forEach((folder) => add(folder, 0));
  container.replaceChildren(...rows);
}

function folderRow(
  folder: FileNode,
  depth: number,
  hasFolders: boolean,
  state: FolderState,
  cb: FolderCallbacks,
  draw: () => void,
): HTMLElement {
  const { path } = folder;
  const isSelected = path === state.selected;
  const isOpen = expanded.has(path);
  const row = sideRow("folder", folder.name, state.counts.get(path) ?? 0, isSelected);
  row.style.paddingLeft = `${10 + depth * 14}px`;
  row.title = folder.name;

  if (hasFolders) {
    const toggle = document.createElement("span");
    toggle.className = isOpen ? "side-toggle open" : "side-toggle";
    toggle.innerHTML = iconSvg("forward");
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isOpen) expanded.delete(path);
      else expanded.add(path);
      draw();
    });
    row.append(toggle);
  }

  row.addEventListener("click", () => {
    expanded.add(path);
    cb.onSelect(path);
  });
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    cb.onMenu(path, { x: e.clientX, y: e.clientY });
  });
  makeDraggable(row, path);
  makeDropTarget(row, path, cb.onMove);
  return row;
}

/** A row of the first column. */
export function sideRow(
  icon: Parameters<typeof iconSvg>[0],
  label: string,
  count: number,
  isSelected: boolean,
): HTMLElement {
  const row = document.createElement("div");
  row.className = isSelected ? "side-row selected" : "side-row";
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target === row) row.click();
  });
  row.innerHTML = iconSvg(icon);
  const name = document.createElement("span");
  name.className = "side-label";
  name.textContent = label;
  const number = document.createElement("span");
  number.className = "side-count";
  number.textContent = count ? String(count) : "";
  row.append(name, number);
  return row;
}

/** Let `row` be dragged to a folder, to move `path` there. */
export function makeDraggable(row: HTMLElement, path: string): void {
  if (isTouchScreen()) return; // holding a finger on it opens its menu
  row.draggable = true;
  row.addEventListener("dragstart", (e) => {
    e.dataTransfer?.setData("text/plain", path);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  });
}

/** Move what is dropped on `el` to `toDir`. Can be called again for the same one. */
export function makeDropTarget(
  el: HTMLElement,
  toDir: string,
  onMove: FolderCallbacks["onMove"],
): void {
  // Assigned, not added: with one listener for each call, a drop would move it many
  // times.
  el.ondragover = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    el.classList.add("drop-target");
  };
  el.ondragleave = () => el.classList.remove("drop-target");
  el.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove("drop-target");
    const from = e.dataTransfer?.getData("text/plain");
    if (from) onMove(from, toDir);
  };
}

/** Open the folders that `path` is in, so it can be seen. */
export function expandTo(path: string): void {
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
    expanded.add(path.slice(0, at));
  }
}
