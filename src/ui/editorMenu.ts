// The menu of a right click in a note that is being written: for what was clicked, for the
// text, and what can be put in there.

import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { Command, EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

import { isInText, removeLines } from "./blocks";
import { copyText, paste, take } from "./clipboard";
import { formulaOf } from "./formulaSyntax";
import { diagramOf } from "./liveDiagrams";
import { imageOf } from "./liveImages";
import { followLink, linkAt } from "./liveView";
import { inGroups, type MenuItem } from "./menu";
import { copyMermaid } from "./mermaidImage";
import { keys } from "./platform";
import { isInCell, kindItems, markItems } from "./selectionBar";
import { insertEntries, insertEntry } from "./slashMenu";
import { posInCell, tableActions } from "./tables";

export interface EditorMenuActions {
  /** Go where a link or a tag leads. `source` is how it is written. */
  onFollow: (source: string) => void;
  /** Make the selected text a link, or change the one that the cursor is in. */
  link: Command;
  /** Design the diagram that starts in this line (from 0). */
  designLine: (line: number) => void;
  /** Design a new one. */
  design: () => void;
  pickImages: () => void;
}

/** What is drawn in place of its source. A click there isn't at a place in the text. */
const DRAWN_BLOCK = ".cm-diagram, .cm-display-formula";
const DRAWN = `${DRAWN_BLOCK}, .cm-formula, .cm-image`;

/** The menu for a place in the window that is over the note. The cursor goes there, unless
 * it's on what was selected, a link or a drawing. */
export function editorMenu(view: EditorView, event: MouseEvent, actions: EditorMenuActions): MenuItem[] {
  const target = event.target instanceof Element && view.contentDOM.contains(event.target) ? event.target : null;
  const drawn = target?.closest(DRAWN);
  const link = target?.closest(".cm-link, .cm-tag");
  const isHeld = Boolean(drawn ?? link);
  const clicked = drawn
    ? view.posAtDOM(drawn)
    : (posInCell(view, event) ?? view.posAtCoords({ x: event.clientX, y: event.clientY }, false));

  const { main } = view.state.selection;
  const isSelected = !main.empty && clicked >= main.from && clicked <= main.to;
  if (!isSelected && !isHeld) view.dispatch({ selection: { anchor: clicked }, userEvent: "select.pointer" });
  showSelection(view);

  const { state } = view;
  const at = isSelected ? main.to : isHeld ? clicked : state.selection.main.head;
  /** Have what is done next happen here. */
  const goThere = () => {
    if (state.selection.main.head !== at || !state.selection.main.empty) view.dispatch({ selection: { anchor: at } });
    if (!view.hasFocus) view.focus();
  };
  const isText = !drawn && (isInText(state, at) || isInCell(state));
  const word = isSelected || link || !isText ? null : state.wordAt(at);
  const tables = isSelected || isHeld ? [] : tableActions(view);

  const pasteItem = {
    label: "Paste",
    hint: keys("V"),
    run: () => {
      if (!isSelected) goThere();
      void paste();
    },
  };

  const own = ownItems(view, clicked, link ? linkAt(state, view.posAtDOM(link)) : null, actions);
  return inGroups([
    own.items,
    [
      ...(isSelected ? [{ label: "Cut", hint: keys("X"), run: () => take("cut") }] : []),
      ...(isSelected ? [{ label: "Copy", hint: keys("C"), run: () => take("copy") }] : []),
      ...(isSelected || !drawn?.matches(DRAWN_BLOCK) ? [pasteItem] : []), // or it would go into the source
    ],
    [
      {
        label: "Insert",
        items: inGroups(
          insertEntries(state, isText, actions.pickImages, actions.design).map((entries) =>
            entries.map((entry) => ({
              label: entry.label,
              hint: entry.detail,
              run: () => {
                goThere();
                insertEntry(view, entry);
              },
            })),
          ),
        ),
      },
      ...(isText && !link && isInText(state, at) ? [{ label: "Turn into", items: kindItems(view) }] : []),
      ...(isText && (isSelected || word)
        ? [{ label: "Format", items: markItems(view, () => word && view.dispatch({ selection: { anchor: word.from, head: word.to } })) }]
        : []),
      ...(isText && isSelected ? [{ label: "Link", hint: keys("K"), run: () => void actions.link(view) }] : []),
      ...(tables.length > 0 ? [{ label: "Table", items: inGroups(tables) }] : []),
    ],
    own.last,
  ]);
}

/** What can be done with a link, a diagram, a formula or an image that was clicked. */
function ownItems(
  view: EditorView,
  at: number,
  link: SyntaxNode | null,
  { onFollow, designLine, link: changeLink }: EditorMenuActions,
): { items: MenuItem[]; last: MenuItem[] } {
  const { state } = view;
  const copy = (label: string, text: string): MenuItem => ({ label, run: () => void copyText(text) });
  if (link) {
    const source = state.sliceDoc(link.from, link.to);
    if (link.name === "Hashtag") {
      return { items: [{ label: `Show notes with ${source}`, run: () => followLink(view, source, onFollow) }], last: [] };
    }
    const url = link.name === "URL" ? link : link.getChild("URL");
    const address = url ? state.sliceDoc(url.from, url.to) : "";
    const change = () => {
      view.dispatch({ selection: { anchor: link.from + 1 } });
      view.focus();
      changeLink(view);
    };
    return {
      items: [
        { label: "Open link", run: () => followLink(view, source, onFollow) },
        ...(/^(https?|mailto):/i.test(address) ? [copy("Copy address", address)] : []),
        ...(/^(Wiki)?Link$/.test(link.name) && !source.startsWith("[^") ? [{ label: "Change link", hint: keys("K"), run: change }] : []),
      ],
      last: [],
    };
  }

  const remove = (label: string, from: number, to: number): MenuItem => ({
    label,
    danger: true,
    run: () => {
      if (view.state.doc !== state.doc) return; // another program has changed the note
      const isAlone = state.doc.lineAt(from).from === from && state.doc.lineAt(to).to === to;
      const spec = isAlone ? removeLines(state, from, to) : { changes: { from, to }, selection: { anchor: from } };
      view.dispatch({ ...spec, userEvent: "delete" });
      view.focus();
    },
  });
  for (const node of nodesAt(state, at)) {
    const diagram = diagramOf(state, node);
    if (diagram) {
      const { from, to, source } = diagram;
      return {
        items: [
          { label: "Edit diagram…", run: () => designLine(state.doc.lineAt(from).number - 1) },
          copy("Copy code", source),
          { label: "Copy picture", run: () => void copyMermaid(source).catch((error) => console.error("[menu] copy", error)) },
        ],
        last: [remove("Delete diagram", from, to)],
      };
    }
    if (node.name === "FencedCode") {
      const code = node.getChildren("CodeText").map(({ from, to }) => state.sliceDoc(from, to)).join("");
      return { items: code ? [copy("Copy code", code)] : [], last: [] };
    }
    const formula = formulaOf(state.doc, node);
    if (formula?.source) {
      return { items: [copy("Copy formula", formula.source)], last: [remove("Delete formula", formula.from, formula.to)] };
    }
    if (/^(Image|Embed)$/.test(node.name) && imageOf(state, node)) {
      return { items: [], last: [remove("Delete image", node.from, node.to)] };
    }
  }
  return { items: [], last: [] };
}

/** What is at a place, from the inside out. */
function nodesAt(state: EditorState, at: number): SyntaxNode[] {
  const nodes: SyntaxNode[] = [];
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, side); node; node = node.parent) nodes.push(node);
  }
  return nodes;
}

/** WebKit selects the word under the pointer before it says that there was a right click.
 * The editor would take that for a selection made by hand. */
function showSelection(view: EditorView): void {
  const { anchor, head } = view.state.selection.main;
  const [from, to] = [view.domAtPos(anchor), view.domAtPos(head)];
  getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
}
