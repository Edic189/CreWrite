// Mermaid's own reading of a diagram, without a browser.

import DOMPurify from "dompurify";

import { keptModel } from "../src/ui/diagramModels.ts";

// It cleans the texts for a page, and there is none.
Object.assign(DOMPurify, { sanitize: (text: string) => text, addHook: () => {} });
const { default: mermaid } = await import("mermaid");
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });

export async function readDb(source: string): Promise<unknown> {
  const { type, db } = await mermaid.mermaidAPI.getDiagramFromText(source);
  return keptModel(type, db);
}
