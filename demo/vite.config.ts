import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const coreSrc = path.resolve(root, "../packages/core/src");

export default defineConfig({
  root,
  // GitHub Pages hosts the site under /textglide/, and ondrejpulc.com/textglide passes through to it.
  base: "/textglide/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "textglide/styles.css": path.join(coreSrc, "styles.css"),
      "textglide/latex": path.join(coreSrc, "latex/index.ts"),
      textglide: path.join(coreSrc, "index.ts"),
    },
  },
  server: { port: 5179, strictPort: true },
  build: { outDir: path.resolve(root, "../dist"), emptyOutDir: true },
});
