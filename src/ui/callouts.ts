// Callouts: a quote that starts with `[!note] Title` is a box with that title. The same
// rules are in the backend (callouts.rs), which draws the note for reading.

import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/** The kinds that Obsidian has, by the colour of their title. The rest are like notes. */
const LOOKS = {
  good: ["tip", "hint", "important", "success", "check", "done"],
  warning: ["question", "help", "faq", "warning", "caution", "attention"],
  bad: ["failure", "fail", "missing", "danger", "error", "bug"],
  quiet: ["quote", "cite", "abstract", "summary", "tldr", "example"],
};

export type CalloutLook = keyof typeof LOOKS | "note";

export function calloutLook(kind: string): CalloutLook {
  const looks = Object.entries(LOOKS) as [CalloutLook, string[]][];
  return looks.find(([, kinds]) => kinds.includes(kind.toLowerCase()))?.[0] ?? "note";
}

export interface CalloutHead {
  look: CalloutLook;
  /** Its title if it isn't given another: "Warning". */
  name: string;
  /** Where `[!` is. */
  from: number;
  titleFrom: number;
}

/** What a quote starts with, if it is a callout. */
export function calloutAt(state: EditorState, quote: SyntaxNode): CalloutHead | null {
  const { from } = quote;
  const text = state.sliceDoc(from, state.doc.lineAt(from).to);
  const [head, before, kind] = /^(>[ \t]*)\[!([\p{L}\p{N}_-]+)\][+-]?[ \t]*/u.exec(text) ?? [];
  if (head === undefined) return null;
  const name = kind.toLowerCase().replace(/[-_]/g, " ");
  return {
    look: calloutLook(kind),
    name: name[0].toUpperCase() + name.slice(1),
    from: from + before.length,
    titleFrom: from + head.length,
  };
}
