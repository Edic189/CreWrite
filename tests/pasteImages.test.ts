import assert from "node:assert/strict";
import { test } from "node:test";

import { imageName, imagesIn } from "../src/ui/pasteImages.ts";

const file = (name: string, type: string) => ({ name, type }) as File;
const names = (text: string, ...files: File[]) =>
  imagesIn({ files, getData: (format) => (format === "text/plain" ? text : "") }).map((f) => f.name);

test("takes images, but not text that is also a picture", () => {
  const shot = file("image.png", "image/png");
  assert.deepEqual(names("", shot), ["image.png"]);
  assert.deepEqual(names("https://x.hr/a.png", shot), ["image.png"]); // copied in a browser
  assert.deepEqual(names("mačka.jpg", file("mačka.jpg", "image/jpeg")), ["mačka.jpg"]); // in Finder
  assert.deepEqual(names("Ime\tIznos\nAna\t5", shot), []); // cells of a spreadsheet
  assert.deepEqual(names("Napomena: nešto", shot), []);
  assert.deepEqual(names("", file("a.pdf", "application/pdf"), shot, file("b.jpg", "image/jpeg")), [
    "image.png",
    "b.jpg",
  ]);
  assert.deepEqual(names("samo tekst"), []);
});

test("names a screenshot by the time, and leaves other names", () => {
  const now = new Date(2026, 0, 5, 9, 3, 7);
  assert.equal(imageName(file("image.png", "image/png"), now), "Pasted image 20260105090307");
  assert.equal(imageName(file("", "image/png"), now), "Pasted image 20260105090307");
  assert.equal(imageName(file("image 2.png", "image/png"), now), "image 2.png");
});
