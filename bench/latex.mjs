/**
 * How often a copied formula is right: correct, fell back to plain characters, or wrong.
 *
 *   node --experimental-strip-types bench/latex.mjs [--list tests/latex/formulas.txt] [--pdfs tests/latex/pdf]
 *                                                  [--setup cm] [--show wrong|fallback|all] [--group roots] [--plain]
 *
 * Each PDF holds one case per page, made by scripts/generate-formulas.mjs. Every page is selected whole.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { printed, readCases } from "../tests/latex/cases.mjs";
import { copyPage, openPdf } from "../tests/latex/copy.mjs";
import { verdict } from "../tests/latex/score.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { values: args } = parseArgs({
  options: {
    list: { type: "string", default: path.join(ROOT, "tests/latex/formulas.txt") },
    pdfs: { type: "string", default: path.join(ROOT, "tests/latex/pdf") },
    setup: { type: "string" },
    show: { type: "string", default: "" },
    group: { type: "string" },
    plain: { type: "boolean", default: false },
  },
});

const cases = readCases(fs.readFileSync(args.list, "utf8"));
const files = fs.readdirSync(args.pdfs).filter((f) => f.endsWith(".pdf") && (!args.setup || args.setup.split(",").includes(f.slice(0, -4))));
const table = [];
const reasons = {};
for (const file of files) {
  const pdf = await openPdf(path.join(args.pdfs, file));
  const count = { correct: 0, fallback: 0, wrong: 0 };
  for (const c of cases) {
    if (args.group && c.group !== args.group) continue;
    let unsure = [];
    const copied = await copyPage(pdf, c.page, { latex: !args.plain, report: (found) => (unsure = found.unsure.map((u) => u.reason)) });
    const result = verdict(printed(c.tex, file.slice(0, -4)), copied);
    count[result]++;
    for (const reason of new Set(unsure)) reasons[reason] = (reasons[reason] ?? 0) + 1;
    if (args.show === "all" || args.show === result) console.log(`${file} p${c.page} ${result}\n   source ${JSON.stringify(c.tex)}\n   copied ${JSON.stringify(copied)}${unsure.length ? `\n   unsure ${unsure.join(", ")}` : ""}`);
  }
  await pdf.loadingTask.destroy();
  const n = count.correct + count.fallback + count.wrong;
  const share = (k) => `${count[k]} (${((100 * count[k]) / n).toFixed(1)}%)`;
  table.push({ setup: file.slice(0, -4), cases: n, correct: share("correct"), "fell back": share("fallback"), wrong: share("wrong") });
}
console.table(table);
if (Object.keys(reasons).length) console.log("Pages where a formula was left as characters, by reason:", reasons);
