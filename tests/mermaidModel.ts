// Mermaid's own reading of a diagram, without a browser.

import DOMPurify from "dompurify";

// It cleans the texts for a page, and there is none.
Object.assign(DOMPurify, { sanitize: (text: string) => text, addHook: () => {} });
const { default: mermaid } = await import("mermaid");
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });

export async function readDb(source: string): Promise<unknown> {
  return (await mermaid.mermaidAPI.getDiagramFromText(source)).db;
}
