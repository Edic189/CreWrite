import { defineConfig, type Plugin } from "vite";

/** KaTeX has each of its fonts in three formats. Every webview that the app runs in knows
 * the smallest one, so the others aren't put in the app. */
const smallestFonts: Plugin = {
  name: "smallest-fonts",
  enforce: "pre",
  transform(code, id) {
    if (!/katex[^/]*\.css/.test(id)) return null;
    return { code: code.replace(/,\s*url\([^)]*\.(?:woff|ttf)\)\s*format\([^)]*\)/g, ""), map: null };
  },
};

/** The fonts for notes come with every script they have. Letters of European languages stay,
 * and the others are left to the system's fonts. */
const latinFonts: Plugin = {
  name: "latin-fonts",
  enforce: "pre",
  transform(code, id) {
    if (!/@fontsource-variable\/[^/]+\/[^/]*\.css/.test(id)) return null;
    const faces = code.match(/@font-face\s*{[^}]*}/g) ?? [];
    return { code: faces.filter((face) => /-latin(-ext)?-wght-/.test(face)).join("\n"), map: null };
  },
};

// Vite config tuned for Tauri:
// - fixed port 1420 (matches `tauri.conf.json` -> build.devUrl)
// - strictPort so a port clash fails loudly instead of silently shifting
// - don't watch the Rust side (cargo/tauri handles that)
export default defineConfig({
  clearScreen: false,
  plugins: [smallestFonts, latinFonts],
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  // Produce a build Tauri can embed; Tauri sets this env in CI/release.
  build: {
    target: "es2021",
    minify: "esbuild",
    sourcemap: false,
    // The app may load fonts only from its own files, not from within a stylesheet.
    assetsInlineLimit: (path) => (path.endsWith(".woff2") ? false : undefined),
    // Mermaid is dynamically imported and code-split into large per-diagram
    // chunks that only load on demand — they never touch the initial bundle,
    // so the default 500 kB warning is noise here.
    chunkSizeWarningLimit: 700,
  },
});
