/**
 * How whole documents copy, formula by formula. Every page is selected whole and the pages are joined
 * as in a selection over all of them.
 *
 *   node --experimental-strip-types bench/latex-documents.mjs [--show] file.tex [more.tex …]
 *
 * The PDF of a source stands beside it: paper.tex and paper.pdf.
 */
import path from "node:path";
import { copyDocument } from "../tests/latex/copy.mjs";
import { scoreDocument } from "../tests/latex/score.mjs";

const args = process.argv.slice(2);
const show = args.includes("--show");
const table = [];
for (const file of args.filter((a) => a.endsWith(".tex"))) {
  const { source, copied, pages } = await copyDocument(file);
  const { problems, ...score } = scoreDocument(source, copied);
  table.push({ document: path.basename(file), pages, ...score });
  if (show) for (const p of problems) console.log(`${path.basename(file)} ${p.kind}\n   source ${p.source.join("\n          ")}\n   copied ${p.copied.join("\n          ")}`);
}
const sum = (key) => table.reduce((n, row) => n + row[key], 0);
if (table.length > 1) table.push({ document: "total", ...Object.fromEntries(["pages", "formulas", "correct", "fallback", "wrong", "extra", "style", "repeated", "unread"].map((k) => [k, sum(k)])) });
console.table(table);
