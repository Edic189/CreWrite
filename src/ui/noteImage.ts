// Images in notes, which are files in the vault or on the web.

import { convertFileSrc } from "@tauri-apps/api/core";

/** Part of an address as the user knows it: "a b.png" for "a%20b.png". */
export function decodePart(src: string): string {
  try {
    return decodeURIComponent(src);
  } catch {
    return src; // a "%" that isn't part of a code
  }
}

/** Show in `img` what the address `src` in the note at `note` leads to. The backend
 * looks up what isn't on the web (see `vault_image`). If there is no such image, the
 * element makes place for a text that says so. */
export function showImage(img: HTMLImageElement, src: string, note: string): void {
  const isWeb = /^([a-z][a-z0-9+.-]+:|\/\/)/i.test(src);
  img.addEventListener("error", () => {
    const missing = document.createElement("span");
    missing.className = "image-missing";
    missing.textContent = `Image not found: ${isWeb ? src : decodePart(src)}`;
    img.replaceWith(missing);
  });
  img.src = isWeb ? src : `${convertFileSrc(src, "vault-image")}?note=${encodeURIComponent(note)}`;
}
