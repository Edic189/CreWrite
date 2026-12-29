// Images that are pasted or dropped into a note.

/** What this needs of a `DataTransfer` (of a paste or a drop). */
interface Transfer {
  files: ArrayLike<File>;
  getData(format: string): string;
}

/** The images in `data`, unless it is text that also comes as a picture, the way
 * spreadsheets copy cells. */
export function imagesIn(data: Transfer): File[] {
  const images = Array.from(data.files).filter((file) => file.type.startsWith("image/"));
  const text = data.getData("text/plain").trim();
  // The address of a copied image, or the name of a copied file, isn't such text.
  const isAddress = /^[a-z][a-z0-9+.-]*:\S+$/i.test(text);
  const isName = images.some((image) => text.includes(image.name));
  return text === "" || isAddress || isName ? images : [];
}

/** The file name to save `image` under. A screenshot has none of its own (the
 * webview calls each one "image.png"), so it gets the time, as in Obsidian. */
export function imageName(image: Pick<File, "name">, now: Date): string {
  if (image.name && !/^image\.\w+$/i.test(image.name)) return image.name;
  const digits = (n: number) => String(n).padStart(2, "0");
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(digits).join("");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(digits).join("");
  return `Pasted image ${date}${time}`;
}

/** The contents of `file` in base64. */
export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("could not read the file"));
    reader.readAsDataURL(file);
  });
}
