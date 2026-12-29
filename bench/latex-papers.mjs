/**
 * How the formulas of published papers copy. The papers are the ones in papers.json, from arXiv. They belong
 * to their authors, so they are not in this repo: --download fetches them into a folder, with their sources.
 *
 *   node --experimental-strip-types bench/latex-papers.mjs folder [id …] [--set 2] [--download] [--plain] [--json out.json]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { copyPdf } from "../tests/latex/copy.mjs";
import { scoreDocument } from "../tests/latex/score.mjs";
import { expand, formulasOf, readSource } from "../tests/latex/source.mjs";

const { values: args, positionals: [folder, ...ids] } = parseArgs({
  allowPositionals: true,
  options: { set: { type: "string" }, download: { type: "boolean" }, plain: { type: "boolean" }, json: { type: "string" } },
});
if (!folder) throw new Error("Which folder are the papers in?");
const papers = JSON.parse(fs.readFileSync(new URL("papers.json", import.meta.url), "utf8")).filter((p) => (!args.set || p.set === Number(args.set)) && (!ids.length || ids.some((id) => p.id.startsWith(id))));

/** A paper of several files comes as an archive, and a paper of one file as that file. */
function unpack(file, dir) {
  const data = gunzipSync(fs.readFileSync(file));
  if (data.toString("latin1", 257, 262) === "ustar") execFileSync("tar", ["-xzf", file, "-C", dir, "--no-same-owner"]);
  else fs.writeFileSync(path.join(dir, "paper.tex"), data);
}

/** One file at a time, with a pause, as arXiv asks. */
async function download({ id }) {
  const dir = path.join(folder, id);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  for (const [kind, name] of [["pdf", "paper.pdf"], ["e-print", "source.gz"]]) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) continue;
    const answer = await fetch(`https://export.arxiv.org/${kind}/${id}`);
    if (!answer.ok) throw new Error(`${id}: ${answer.status}`);
    fs.writeFileSync(file, Buffer.from(await answer.arrayBuffer()));
    if (kind === "e-print") unpack(file, path.join(dir, "src"));
    await new Promise((done) => setTimeout(done, 1000));
  }
}

function mainFile(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".tex") && /^[^%\n]*\\begin\{document\}/mu.test(fs.readFileSync(path.join(dir, f), "latin1")));
  return path.join(dir, files[0]);
}

const table = [];
const all = [];
for (const paper of papers) {
  if (args.download) await download(paper);
  const dir = path.join(folder, paper.id);
  const source = formulasOf(expand(readSource(mainFile(path.join(dir, "src")))));
  const { copied, pages } = await copyPdf(path.join(dir, "paper.pdf"), { latex: !args.plain });
  const { problems, ...score } = scoreDocument(source, copied);
  table.push({ paper: `${paper.id} ${paper.field}`, pages, ...score });
  all.push({ ...paper, pages, ...score, problems, copied });
}
if (args.json) fs.writeFileSync(args.json, JSON.stringify(all, null, 1));
const sum = (key) => table.reduce((n, row) => n + row[key], 0);
if (table.length > 1) table.push({ paper: "total", ...Object.fromEntries(Object.keys(table[0]).slice(1).map((k) => [k, sum(k)])) });
console.table(table);
