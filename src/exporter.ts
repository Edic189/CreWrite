// Making the files of an export. A PDF is what macOS prints of the notes as the app lays
// them out, and a web page is the same in one file. Word files, and PDFs on other systems,
// are made in the backend, which gets drawings of what it can't draw.

import * as api from "./api";
import type { ExportImages, ExportOptions, PdfFinish, Settings, SourceFile } from "./types";
import type { ExportRequest } from "./ui/export";
import { drawFormula } from "./ui/formulaImage";
import { glyphToPngBase64 } from "./ui/glyphImage";
import { drawMermaid } from "./ui/mermaidImage";
import { layOut, markHeadings, type Paper } from "./ui/paper";
import { exportOptions, paperPage } from "./ui/paperPage";
import { isMac } from "./ui/platform";
import { drawVaultImage } from "./ui/vaultImage";
import { webPage } from "./ui/webPage";

type Say = (text: string) => void;

/** Export what was asked for. Returns what to tell the user, or null if they cancelled. */
export async function runExport({ scope, path, settings }: ExportRequest, say: Say): Promise<string | null> {
  const options = exportOptions(settings, scope, path);
  say("Reading the notes…");
  const files = await api.exportSources(scope, path, options.combine);
  if (!(await api.exportChoose(files.map(({ name }) => name), options.format))) return null;

  let failed: number;
  if (options.format === "html") failed = await makeWebPages(files, settings, say);
  else if (options.format === "pdf" && isMac) failed = await makePdfs(files, settings, say);
  else failed = await makeInBackend(options, say);

  if (settings.exportOpen) await api.exportOpen().catch((error) => console.warn("[export] open", error));
  const missing = failed ? ` · ${failed} image${failed === 1 ? " or formula" : "s or formulas"} could not be drawn` : "";
  return `Exported ${files.length} file${files.length === 1 ? "" : "s"}${missing}`;
}

/** Print a note as it would be in a PDF, with the system's own dialog. On white paper: the
 * margins of a printer can't be coloured. */
export async function printNote(path: string, chosen: Settings): Promise<void> {
  const settings: Settings = { ...chosen, exportColors: "white", exportContents: false, exportPageNumbers: false };
  const [file] = await api.exportSources("note", path, true);
  const page = paperPage(settings);
  const paper = await layOut(file, { settings, page, render: api.renderMarkdown });
  try {
    await api.printPage(page, file.name);
  } finally {
    paper.remove();
  }
}

/** What to say while a file is laid out. */
function progress(say: Say, files: SourceFile[], index: number): (note: number) => void {
  const { notes } = files[index];
  return (note) => {
    if (files.length > 1) say(`Exporting file ${index + 1} of ${files.length}…`);
    else say(notes.length > 1 ? `Exporting note ${note + 1} of ${notes.length}…` : "Exporting…");
  };
}

async function makePdfs(files: SourceFile[], settings: Settings, say: Say): Promise<number> {
  const page = paperPage(settings);
  let failed = 0;
  for (const [index, file] of files.entries()) {
    const paper = await layOut(file, { settings, page, render: api.renderMarkdown, onNote: progress(say, files, index) });
    try {
      failed += paper.failed;
      const isWhite = settings.exportColors === "white";
      const how: PdfFinish = {
        title: file.name,
        page,
        numbers: settings.exportPageNumbers ? colorOf(paper, "--text-dim") : null,
        background: isWhite ? null : colorOf(paper, "--bg"),
        headings: paper.headings.map(({ level, text }) => ({ level, text })),
      };
      markHeadings(paper);
      if (paper.numbers.size > 0) {
        // The pages are known only when it's printed. The numbers take no more room then.
        const pages = await api.exportPrinted(null, how);
        for (const [heading, number] of paper.numbers) number.textContent = String(pages[heading] ?? "");
      }
      await api.exportPrinted(index, how);
    } finally {
      paper.remove();
    }
  }
  return failed;
}

/** One of the paper's colours, in parts from 0 to 1. */
function colorOf(paper: Paper, name: string): [number, number, number] {
  const probe = document.createElement("i");
  probe.style.backgroundColor = `var(${name})`;
  paper.el.append(probe);
  const text = getComputedStyle(probe).backgroundColor;
  probe.remove();
  const most = text.startsWith("color(") ? 1 : 255;
  const [r = 0, g = 0, b = 0] = (text.match(/[\d.]+(?:e-?\d+)?/g) ?? []).map((part) => Math.min(1, Number(part) / most));
  return [r, g, b];
}

async function makeWebPages(files: SourceFile[], settings: Settings, say: Say): Promise<number> {
  // A link to a note in another file leads to that file, next to this one.
  const names = new Map(files.flatMap(({ name, notes }) => notes.map(({ path }) => [path, `${encodeURIComponent(name)}.html`])));
  let failed = 0;
  for (const [index, file] of files.entries()) {
    const paper = await layOut(file, {
      settings,
      page: null,
      render: api.renderMarkdown,
      fileOf: (path) => names.get(path),
      onNote: progress(say, files, index),
    });
    try {
      failed += paper.failed;
      await api.exportWebPage(index, await webPage(paper, file.name));
    } finally {
      paper.remove();
    }
  }
  return failed;
}

async function makeInBackend(options: ExportOptions, say: Say): Promise<number> {
  const images: ExportImages = { diagrams: {}, pictures: {}, formulas: {}, glyphs: {} };
  const failed = await drawImages(options, images, say);
  await api.exportDocuments(options, images);
  return failed;
}

/** Draw what the backend can't: diagrams, images, formulas, and characters that its PDF
 * fonts lack. Where one fails, the file gets its source, the image's description or an
 * empty box. Returns how many that is, without the characters. */
async function drawImages(options: ExportOptions, images: ExportImages, say: Say): Promise<number> {
  const needed = await api.exportImagesNeeded(options);
  for (const glyph of needed.glyphs) images.glyphs[glyph] = glyphToPngBase64(glyph);

  const total = needed.diagrams.length + needed.pictures.length + needed.formulas.length;
  let done = 0;
  let failed = 0;
  const drawAll = async <T>(keys: string[], draw: (key: string) => Promise<T>, drawings: Record<string, T>) => {
    for (const key of keys) {
      say(`Preparing image ${++done} of ${total}…`);
      try {
        drawings[key] = await draw(key);
      } catch (error) {
        failed++;
        console.warn("drawing for export failed", key, error);
      }
    }
  };
  await drawAll(needed.diagrams, drawMermaid, images.diagrams);
  await drawAll(needed.pictures, drawVaultImage, images.pictures);
  await drawAll(needed.formulas, drawFormula, images.formulas);
  say("Exporting…");
  return failed;
}
