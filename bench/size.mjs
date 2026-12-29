/**
 * What textglide adds to a bundle, next to PDF.js itself.
 *
 *   npm run bench:size
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import { writeTable } from "./table.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CORE = path.join(ROOT, "packages/core/src");
const PDFJS = path.join(ROOT, "node_modules/pdfjs-dist");
const read = (file) => fs.readFileSync(file, "utf8");
const minified = async (file, loader) => (await transform(read(file), { minify: true, loader, legalComments: "none" })).code;

const from = (file) => JSON.stringify(path.join(CORE, file));
const bundled = async (contents) => {
  const options = { bundle: true, minify: true, format: "esm", target: "es2022", tsconfigRaw: "{}", write: false };
  return (await build({ ...options, stdin: { contents, resolveDir: ROOT, loader: "ts" } })).outputFiles[0].text;
};
const main = `export { attachTextglide } from ${from("index.ts")};`;

const { version } = JSON.parse(read(path.join(PDFJS, "package.json")));
const files = {
  "textglide (attachTextglide)": await bundled(main),
  "textglide (styles.css)": await minified(path.join(CORE, "styles.css"), "css"),
  [`PDF.js ${version} core`]: read(path.join(PDFJS, "build/pdf.min.mjs")),
  [`PDF.js ${version} worker`]: read(path.join(PDFJS, "build/pdf.worker.min.mjs")),
  [`PDF.js ${version} viewer`]: await minified(path.join(PDFJS, "web/pdf_viewer.mjs"), "js"),
};
const kb = (n) => `${(n / 1000).toFixed(1)} KB`;
const measure = (name, code) => {
  const bytes = Buffer.from(code);
  return { name, min: bytes.length, gzip: zlib.gzipSync(bytes, { level: 9 }).length };
};
const measured = Object.entries(files).map(([name, code]) => measure(name, code));
// What the option costs on top, since it shares code with the rest
const both = measure("textglide/latex, if you import it", await bundled(`${main} export { latexCopy } from ${from("latex/index.ts")};`));
const latex = { ...both, min: both.min - measured[0].min, gzip: both.gzip - measured[0].gzip };
const total = (name, rows) => ({ name, min: rows.reduce((n, r) => n + r.min, 0), gzip: rows.reduce((n, r) => n + r.gzip, 0) });
const rows = [
  ...measured.slice(0, 2),
  total("**textglide in total**", measured.slice(0, 2)),
  latex,
  ...measured.slice(2),
  total("**PDF.js in total**", measured.slice(2)),
];
writeTable("size", ["File", "Minified", "Gzipped"], rows.map((r) => [r.name, kb(r.min), kb(r.gzip)]));
