// Who made the fonts that come with the app, and what they may be used for. The license
// asks for that to be with them.

const files = import.meta.glob<string>("/node_modules/@fontsource-variable/*/LICENSE", {
  query: "?raw",
  import: "default",
  eager: true,
});

const LICENSE = "This Font Software";

/** What is said of each font, and then the license, which is the same for all. */
export function fontLicenses(): string {
  const parts = Object.values(files).map((text) => text.split(LICENSE));
  const makers = new Set(parts.map(([maker]) => maker.trim().replace(/\s*\n\s*/g, " ")));
  const [, ...license] = parts[0];
  return [...makers].join("\n") + "\n\n" + ["", ...license].join(LICENSE).trim();
}
