/**
 * Sets every case of a formula list, one per page, with several typesetters. The PDFs are what
 * tests/latex.test.ts and bench/latex.mjs read back.
 *
 *   node scripts/generate-formulas.mjs [list.txt] [outDir] [setup ...]
 *
 * Needs pdflatex and lualatex on the PATH (amsmath, amssymb, lmodern, unicode-math) and Chrome.
 * Working files stay in the system's temp folder.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import katex from "katex";
import { readCases, splitMath } from "../tests/latex/cases.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const [list = path.join(ROOT, "tests/latex/formulas.txt"), outDir = path.join(ROOT, "tests/latex/pdf"), ...only] =
  process.argv.slice(2);

const geometry = "\\usepackage[paperwidth=420pt,paperheight=260pt,margin=36pt]{geometry}";
const TEX = {
  cm: ["pdflatex", `\\documentclass[10pt]{article}${geometry}\\usepackage{amsmath,amssymb}`],
  lm: ["pdflatex", `\\documentclass[11pt]{article}${geometry}\\usepackage[T1]{fontenc}\\usepackage{lmodern,amsmath,amssymb}`],
  times: ["pdflatex", `\\documentclass[10pt]{article}${geometry}\\usepackage{amsmath,amssymb}\\usepackage{times}`],
  mathptmx: ["pdflatex", `\\documentclass[10pt]{article}${geometry}\\usepackage{amsmath,amssymb}\\usepackage{mathptmx}${[10, 7, 5].map((n) => `\\pdfmapline{+rsfs${n} CMSY${n} <cmsy${n}.pfb}`).join("")}`],
  unicode: ["lualatex", `\\documentclass[10pt]{article}${geometry}\\usepackage{amsmath}\\usepackage{unicode-math}\\renewcommand{\\boldsymbol}[1]{\\symbfit{#1}}`],
};

const cases = readCases(fs.readFileSync(list, "utf8"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "textglide-formulas-"));
fs.mkdirSync(outDir, { recursive: true });

for (const [name, [engine, preamble]] of Object.entries(TEX)) {
  if (only.length && !only.includes(name)) continue;
  const pages = cases.map((c) => `${c.tex}\n\\newpage`).join("\n");
  const source = `${preamble}\n\\pagestyle{empty}\\setlength{\\parindent}{0pt}\n\\begin{document}\n${pages}\n\\end{document}\n`;
  fs.writeFileSync(path.join(tmp, `${name}.tex`), source);
  // mathptmx takes its script letters from a font that a small TeX doesn't have. Those of cmsy stand in
  if (name === "mathptmx") for (const n of [10, 7, 5]) fs.copyFileSync(execFileSync("kpsewhich", [`cmsy${n}.tfm`], { encoding: "utf8" }).trim(), path.join(tmp, `rsfs${n}.tfm`));
  try {
    execFileSync(engine, ["-interaction=nonstopmode", "-halt-on-error", `${name}.tex`], { cwd: tmp, stdio: "pipe" });
  } catch (error) {
    console.error(String(error.stdout).split("\n").filter((l) => /^(!|l\.)/.test(l)).join("\n"));
    console.error(`${engine} could not set ${name}`);
    continue;
  }
  fs.copyFileSync(path.join(tmp, `${name}.pdf`), path.join(outDir, `${name}.pdf`));
}

if (!only.length || only.includes("katex")) {
  const css = fs
    .readFileSync(path.join(ROOT, "node_modules/katex/dist/katex.min.css"), "utf8")
    .replace(/url\(fonts\//g, `url(file://${path.join(ROOT, "node_modules/katex/dist/fonts")}/`);
  const prose = (tex) =>
    tex
      .replace(/\\textbullet\{\}/g, "•")
      .replace(/\\emph\{([^}]*)\}/g, "<em>$1</em>")
      .replace(/---/g, "—")
      .replace(/--/g, "–")
      .replace(/\\%/g, "%");
  const html = cases
    .map((c) => {
      const parts = splitMath(c.tex).map((part) =>
        part.math
          ? katex.renderToString(part.tex, { displayMode: part.display, output: "html", throwOnError: true, strict: false })
          : prose(part.tex),
      );
      return `<section><p>${parts.join("")}</p></section>`;
    })
    .join("\n");
  const file = path.join(tmp, "katex.html");
  fs.writeFileSync(
    file,
    `<!doctype html><meta charset="utf-8"><style>${css}
@page{size:760px 420px;margin:48px}body{margin:0;font:15px/1.6 Georgia,serif}section{break-after:page;height:300px;overflow:hidden}p{margin:0;padding-top:16px}</style>${html}`,
  );
  const out = path.join(outDir, "katex.pdf");
  execFileSync(
    CHROME,
    ["--headless=new", "--disable-gpu", "--allow-file-access-from-files", "--no-pdf-header-footer", `--print-to-pdf=${out}`, `file://${file}`],
    { stdio: "pipe" },
  );
}
for (const f of fs.readdirSync(outDir)) console.log(f, `${Math.round(fs.statSync(path.join(outDir, f)).size / 1000)} KB`);
