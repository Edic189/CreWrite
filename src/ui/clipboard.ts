// The clipboard, for what is chosen in a menu. The keys do it without this.

import * as api from "../api";

/** Copy text to the clipboard, with a fallback for older webviews. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** Copy or cut what is selected in what has the focus, as the keys do. */
export function take(action: "copy" | "cut"): void {
  document.execCommand(action);
}

/** Paste where the cursor is, as the keys do. */
export async function paste(): Promise<void> {
  const field = document.activeElement;
  // A page may not do this by itself, but macOS can be told to.
  if (!field || (await api.paste().catch(() => false))) return;
  const data = new DataTransfer();
  try {
    for (const item of await navigator.clipboard.read()) {
      const image = item.types.find((type) => type.startsWith("image/"));
      if (item.types.includes("text/plain")) {
        data.setData("text/plain", await (await item.getType("text/plain")).text());
      } else if (image) data.items.add(new File([await item.getType(image)], "image", { type: image }));
    }
  } catch (error) {
    console.error("[paste]", error); // it wasn't allowed
    return;
  }
  const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  if (field.dispatchEvent(event)) document.execCommand("insertText", false, data.getData("text/plain"));
}
