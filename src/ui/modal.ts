// In-app modal dialogs.
//
// The Tauri webview (WKWebView/WebView2/WebKitGTK) does NOT implement the
// native `window.prompt` / `window.confirm` — they silently no-op (prompt
// returns null), which is why "New note"/"New folder" appeared to do nothing.
// These DOM-based dialogs work identically in the webview and in a browser.

import { make } from "./controls.ts";

interface DialogOptions {
  title: string;
  content?: HTMLElement[];
  confirmLabel: string;
  /** Confirming can't be undone: start on Cancel, so a stray Enter is harmless. */
  danger?: boolean;
  className?: string;
  /** Has the cursor at first, instead of a button. */
  focus?: HTMLElement;
}

interface PromptOptions {
  title: string;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
}

interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
}

/** Show a dialog with two buttons. Resolves to whether it was confirmed. */
export function openDialog(opts: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const heading = make("div", "modal-title", opts.title);
    const cancelBtn = make("button", "modal-btn", "Cancel");
    const okBtn = make("button", "modal-btn primary", opts.confirmLabel);
    const actions = make("div", "modal-actions", cancelBtn, okBtn);
    const card = make("div", `modal-card ${opts.className ?? ""}`, heading, ...(opts.content ?? []), actions);
    const overlay = make("div", "modal-overlay", card);
    const before = document.activeElement as HTMLElement | null;

    const finish = (confirmed: boolean) => {
      overlay.remove();
      document.removeEventListener("keydown", onKey);
      before?.focus?.();
      resolve(confirmed);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        // In a field for several lines it starts a new one.
        if (document.activeElement?.tagName === "TEXTAREA" && !e.metaKey && !e.ctrlKey) return;
        e.preventDefault();
        finish(document.activeElement !== cancelBtn);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    };

    okBtn.addEventListener("click", () => finish(true));
    cancelBtn.addEventListener("click", () => finish(false));
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) finish(false);
    });

    document.body.appendChild(overlay);
    document.addEventListener("keydown", onKey);
    (opts.focus ?? (opts.danger ? cancelBtn : okBtn)).focus();
  });
}

/** Prompt for a line of text. Resolves to the trimmed value, or null if cancelled. */
export async function promptText(opts: PromptOptions): Promise<string | null> {
  const input = make("input", "modal-input");
  input.type = "text";
  input.value = opts.value ?? "";
  input.placeholder = opts.placeholder ?? "";
  const confirmed = openDialog({
    title: opts.title,
    content: [input],
    confirmLabel: opts.confirmLabel ?? "Create",
    focus: input,
  });
  input.select();
  return ((await confirmed) && input.value.trim()) || null;
}

/** Ask a yes/no question. Resolves true if confirmed, false otherwise. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return openDialog({
    ...opts,
    content: opts.message ? [make("div", "modal-message", opts.message)] : [],
    confirmLabel: opts.confirmLabel ?? "OK",
  });
}
