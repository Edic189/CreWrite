// Asks what to call a commit, and for more about it if the user wants that.

import { make } from "./controls.ts";
import { openDialog } from "./modal.ts";

export interface CommitMessage {
  title: string;
  description: string;
}

/** Resolves to null if cancelled. Without a title, it is `defaultTitle`. */
export async function askCommit(opts: {
  /** What will be committed. */
  summary: string;
  defaultTitle: string;
  /** Show the field for a description from the start. */
  withDescription: boolean;
}): Promise<CommitMessage | null> {
  const title = make("input", "modal-input");
  title.type = "text";
  title.placeholder = opts.defaultTitle;
  title.setAttribute("aria-label", "Title");
  const description = make("textarea", "modal-input");
  description.rows = 5;
  description.placeholder = "Description (optional)";
  description.setAttribute("aria-label", "Description");

  const more = make("button", "link-btn", "Add a description");
  const showDescription = (shown: boolean) => {
    description.hidden = !shown;
    more.hidden = shown;
  };
  showDescription(opts.withDescription);
  more.addEventListener("click", () => {
    showDescription(true);
    description.focus();
  });

  const confirmed = await openDialog({
    title: "Commit",
    className: "commit-card",
    content: [make("div", "modal-message", opts.summary), title, description, more],
    confirmLabel: "Commit",
    focus: title,
  });
  if (!confirmed) return null;
  return { title: title.value.trim() || opts.defaultTitle, description: description.value.trim() };
}
