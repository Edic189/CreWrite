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

/** The cards that are open. Only the last one gets the keys. */
const cards: HTMLElement[] = [];

/** A card over the window. Returns what takes it away again. `onKey` gets the keys that
 * end a dialog, `onOutside` a click beside the card. */
export function openCard(
  card: HTMLElement,
  onKey: (e: KeyboardEvent) => void,
  onOutside: () => void,
): () => void {
  const overlay = make("div", "modal-overlay", card);
  const before = document.activeElement as HTMLElement | null;
  const keys = (e: KeyboardEvent) => {
    if (cards[cards.length - 1] === card && (e.key === "Enter" || e.key === "Escape")) onKey(e);
  };
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) onOutside();
  });
  document.body.appendChild(overlay);
  document.addEventListener("keydown", keys);
  cards.push(card);
  return () => {
    cards.splice(cards.indexOf(card), 1);
    overlay.remove();
    document.removeEventListener("keydown", keys);
    before?.focus?.();
  };
}

/** Show a dialog with two buttons. Resolves to whether it was confirmed. */
export function openDialog(opts: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const heading = make("div", "modal-title", opts.title);
    const cancelBtn = make("button", "modal-btn", "Cancel");
    const okBtn = make("button", "modal-btn primary", opts.confirmLabel);
    const actions = make("div", "modal-actions", cancelBtn, okBtn);
    const card = make("div", `modal-card ${opts.className ?? ""}`, heading, ...(opts.content ?? []), actions);

    const finish = (confirmed: boolean) => {
      close();
      resolve(confirmed);
    };
    const onKey = (e: KeyboardEvent) => {
      // In a field for several lines Enter starts a new one.
      const isInText = document.activeElement?.tagName === "TEXTAREA" && !e.metaKey && !e.ctrlKey;
      if (e.key === "Enter" && isInText) return;
      e.preventDefault();
      finish(e.key === "Enter" && document.activeElement !== cancelBtn);
    };
    okBtn.addEventListener("click", () => finish(true));
    cancelBtn.addEventListener("click", () => finish(false));
    const close = openCard(card, onKey, () => finish(false));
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

/** Say something that can only be read. */
export function noticeDialog(title: string, message: string): Promise<void> {
  return new Promise((resolve) => {
    const ok = make("button", "modal-btn primary", "OK");
    const text = make("div", "modal-message", message);
    const finish = () => {
      close();
      resolve();
    };
    ok.addEventListener("click", finish);
    const card = make("div", "modal-card", make("div", "modal-title", title), text, make("div", "modal-actions", ok));
    const close = openCard(card, (e) => (e.preventDefault(), finish()), finish);
    ok.focus();
  });
}

/** Say what is being done, and keep the window from being used until the returned function
 * is called. */
export function showWaiting(text: string): () => void {
  const card = make("div", "modal-card waiting-card", make("span", "waiting-dot"), text);
  card.tabIndex = -1;
  card.setAttribute("role", "status");
  const close = openCard(card, (e) => e.preventDefault(), () => {});
  card.focus();
  return close;
}
