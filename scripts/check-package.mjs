/**
 * Checks the built package the way somebody gets it: every file it points to is in it, both entries
 * load in Node without a browser, their types are found by all three ways TypeScript looks for them,
 * and the examples in the README compile against the types of PDF.js.
 *
 *   npm run build:core && npm run check:package
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CORE = path.join(ROOT, "packages/core");
const pkg = JSON.parse(fs.readFileSync(path.join(CORE, "package.json"), "utf8"));

const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: CORE, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
const inside = new Set(Object.values(packed)[0].files.map((file) => file.path));
const pointedTo = [pkg.main, pkg.module, pkg.types, ...Object.values(pkg.exports).flatMap((entry) => (typeof entry === "string" ? entry : Object.values(entry)))];
for (const file of pointedTo) assert.ok(inside.has(path.posix.normalize(file)), `${file} is not in the package`);

const HOLDS = { textglide: ["attachTextglide", "createPdfSelection"], "textglide/latex": ["latexCopy"] };
for (const [entry, names] of Object.entries(HOLDS)) {
  const module = await import(import.meta.resolve(entry));
  for (const name of names) assert.equal(typeof module[name], "function", `${entry} has no ${name}`);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "textglide-types-"));
try {
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.symlinkSync(CORE, path.join(dir, "node_modules/textglide"), "junction");
  fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }');
  fs.writeFileSync(
    path.join(dir, "use.ts"),
    `import { attachTextglide } from "textglide";
import { latexCopy } from "textglide/latex";
declare const viewer: Parameters<typeof attachTextglide>[0];
attachTextglide(viewer, { textWriter: latexCopy({ getPage: async (page: number) => page }) });
`,
  );
  const compile = (file, resolution, module, ...more) => {
    const options = ["--noEmit", "--strict", "--target", "es2022", "--lib", "es2024,dom,dom.iterable", "--module", module, "--moduleResolution", resolution, ...more];
    try {
      execFileSync(process.execPath, [path.join(ROOT, "node_modules/typescript/bin/tsc"), ...options, path.join(dir, file)], { cwd: dir, encoding: "utf8" });
    } catch (error) {
      assert.fail(`${file} with moduleResolution ${resolution}:\n${error.stdout}`);
    }
  };
  for (const [resolution, module] of [["node10", "es2022"], ["node16", "node16"], ["bundler", "es2022"]]) compile("use.ts", resolution, module);

  // What the examples take from the page around them
  const around = `import * as pdfjsLib from "pdfjs-dist";
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
type TextContent = Awaited<ReturnType<pdfjsLib.PDFPageProxy["getTextContent"]>>;
declare const pdfViewer: PDFViewer, viewer: PDFViewer, pdf: pdfjsLib.PDFDocumentProxy, url: string, pageNumber: number, textContent: TextContent;
declare const scroller: HTMLElement, pageElement: HTMLElement, textLayer: HTMLElement, overlayHost: HTMLElement, textDivs: HTMLElement[], canvas: HTMLCanvasElement;
`;
  fs.symlinkSync(path.join(ROOT, "node_modules/pdfjs-dist"), path.join(dir, "node_modules/pdfjs-dist"), "junction");
  const examples = [...fs.readFileSync(path.join(ROOT, "README.md"), "utf8").matchAll(/^```[jt]s\n(.*?)^```/gmsu)].map(([, code]) => code);
  assert.ok(examples.length >= 3, "the README has lost its examples");
  for (const [i, code] of examples.entries()) {
    const known = code.includes("import { attachTextglide") || !code.includes("attachTextglide(") ? "" : 'import { attachTextglide } from "textglide";\n';
    fs.writeFileSync(path.join(dir, `readme-${i + 1}.ts`), around + known + code);
    compile(`readme-${i + 1}.ts`, "bundler", "es2022", "--skipLibCheck");
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`textglide ${pkg.version}: ${inside.size} files, both entries load, types are found, the README's examples compile`);
