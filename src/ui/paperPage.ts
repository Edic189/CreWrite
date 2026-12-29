// The paper that an export goes to (no DOM).

import type { ExportOptions, PaperPage, Settings } from "../types";

/** Width and height in points. */
const PAPERS: Record<Settings["exportPaper"], [number, number]> = {
  a4: [595.28, 841.89],
  a5: [419.53, 595.28],
  letter: [612, 792],
};
const MARGINS: Record<Settings["exportMargins"], number> = { narrow: 36, normal: 62, wide: 92 };
/** What a page number needs below the text. */
const NUMBER_ROOM = 48;

/** macOS puts this many CSS pixels in a point when it prints. */
export const PIXELS_PER_POINT = 1.25;

/** Kept settings may be from another version: what is unknown is as at first. */
export function paperPage(settings: Settings): PaperPage {
  const [short, long] = PAPERS[settings.exportPaper] ?? PAPERS.a4;
  const [width, height] = settings.exportLandscape ? [long, short] : [short, long];
  // Of a smaller sheet, less.
  const margin = Math.round((MARGINS[settings.exportMargins] ?? MARGINS.normal) * (short < 500 ? 0.75 : 1));
  const bottom = settings.exportPageNumbers ? Math.max(margin, NUMBER_ROOM) : margin;
  return { width, height, top: margin, right: margin, bottom, left: margin };
}

/** What Word calls a font. It has fonts of its own in place of the system's here. */
export function wordFont(value: string): string {
  return { serif: "Georgia", sans: "Arial", mono: "Courier New" }[value] ?? value;
}

export function exportOptions(settings: Settings, scope: ExportOptions["scope"], path: string): ExportOptions {
  return {
    scope,
    path,
    combine: scope === "note" || settings.exportCombine,
    stripFrontmatter: settings.exportStripFrontmatter,
    format: settings.exportFormat,
    title: settings.exportTitle,
    contents: settings.exportContents,
    newPage: settings.exportNewPage,
    pageNumbers: settings.exportPageNumbers,
    fontSize: settings.exportFontSize,
    page: paperPage(settings),
    fonts: {
      text: wordFont(settings.editorFontFamily),
      headings: wordFont(settings.headingFontFamily || settings.editorFontFamily),
      code: wordFont(settings.codeFontFamily),
    },
  };
}
