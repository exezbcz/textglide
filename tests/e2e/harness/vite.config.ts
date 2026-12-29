import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(root, "../../..");

// Point TEXTGLIDE_CORE at another checkout's `packages/core/src` to run the same
// specs against it (e.g. an older version, to prove a spec catches the bug it guards).
const coreSrc = path.resolve(process.env.TEXTGLIDE_CORE ?? path.join(repo, "packages/core/src"));

export default defineConfig({
  root,
  publicDir: path.join(repo, "demo/public"),
  cacheDir: path.join(repo, "node_modules/.vite-e2e"),
  resolve: {
    alias: {
      "textglide/styles.css": path.join(coreSrc, "styles.css"),
      "textglide/latex": path.join(coreSrc, "latex/index.ts"),
      "textglide": path.join(coreSrc, "index.ts"),
    },
  },
  // Found up front: a dependency discovered mid-run would make vite reload the page under a test.
  optimizeDeps: { include: ["pdfjs-dist", "pdfjs-dist/web/pdf_viewer.mjs"] },
  server: {
    port: Number(process.env.E2E_PORT ?? 5189),
    strictPort: true,
    // A source edit halfway through a run must never reload the page under a test.
    hmr: false,
    watch: null,
    fs: { allow: [repo, coreSrc] },
  },
});
