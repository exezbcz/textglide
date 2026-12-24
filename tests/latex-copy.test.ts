import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { latexCopy } from "../packages/core/src/latex/index.ts";
import { Unsure, write, type Elem } from "../packages/core/src/latex/write.ts";
import { readCases } from "./latex/cases.mjs";
import { copyPage, find, layoutOf, openPdf } from "./latex/copy.mjs";
import { taggedPdf } from "./latex/tagged.mjs";

const here = new URL("./latex/", import.meta.url).pathname;
const cases = readCases(fs.readFileSync(`${here}formulas.txt`, "utf8"));
let cm: Awaited<ReturnType<typeof openPdf>>;
before(async () => void (cm = await openPdf(`${here}pdf/cm.pdf`)));
after(() => cm.loadingTask.destroy());

const pageOf = (source: string) => {
  const found = cases.find((c) => c.source === source);
  assert.ok(found, `no such case: ${source}`);
  return found.page;
};
const all = (layout: any) => {
  const last = layout.runs.length - 1;
  return { startRun: 0, startOffset: 0, endRun: last, endOffset: layout.runs[last].text.length };
};

const slope = `<math xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mrow><mi>d</mi><mi>y</mi></mrow><mrow><mi>d</mi><mi>x</mi></mrow></mfrac></math>`;

for (const how of ["lua", "word"]) {
  test(`takes the MathML a tagged PDF brings along (${how})`, async () => {
    const pdf = await openPdf(taggedPdf(slope, how));
    assert.equal(await copyPage(pdf, 1), "The slope is dy dx at every point of the curve.");
    assert.equal(await copyPage(pdf, 1, { latex: true }), "The slope is $\\frac{dy}{dx}$ at every point of the curve.");
    await pdf.loadingTask.destroy();
  });
}

test("a part of a formula copies as that part, never as more", async () => {
  const page = pageOf("E = mc^2");
  const layout = await layoutOf(cm, page);
  const part = (from: any, to: any) => copyPage(cm, page, { latex: true, layout, from, to });
  assert.equal(await part(find(layout, "mc"), find(layout, "after it", { after: true })), "$$mc^2$$\n\nand some words come after it");
  assert.equal(await part(find(layout, "before"), find(layout, "=")), "before the formula:\n\n$$E$$");
  assert.equal(await part(find(layout, "c", { nth: 1 }), find(layout, "2", { after: true })), "$$c^2$$");
});

test("cutting through a fraction copies plain characters", async () => {
  const page = pageOf("\\frac{x+1}{y-1}");
  const layout = await layoutOf(cm, page);
  // The layout reads x, y, −, +, 1, 1: a selection from the top can hold a part of the bottom
  const x = find(layout, "x");
  assert.equal(await copyPage(cm, page, { latex: true, layout, from: x, to: find(layout, "x", { after: true }) }), "$x$");
  const cut = await copyPage(cm, page, { latex: true, layout, from: x, to: find(layout, "+", { after: true }) });
  assert.doesNotMatch(cut, /\$|\\/u);
  assert.match(cut, /x.*y/u);
});

test("has nothing to say before a page is ready, then the same text every time", async () => {
  const page = pageOf("\\frac{x+1}{y-1}");
  const layout = await layoutOf(cm, page);
  const writer = latexCopy({ getPage: (n) => cm.getPage(n) });
  const ready = writer.prepare([layout]);
  assert.equal(writer.write(layout, all(layout), {}), undefined);
  await ready;
  const text = writer.write(layout, all(layout), {});
  assert.match(text!, /\$\\frac\{x \+ 1\}\{y - 1\}\$/u);
  assert.equal(writer.write(layout, all(layout), {}), text);
  writer.reset();
  assert.equal(writer.write(layout, all(layout), {}), undefined);
});

test("reads the text the way the host did, with ligatures split or not", async () => {
  const pdf = await openPdf(new URL("../demo/public/samples/latex-paper.pdf", import.meta.url).pathname);
  const [split, whole] = [await layoutOf(pdf, 1, {} as any), await layoutOf(pdf, 1)];
  assert.equal(await copyPage(pdf, 1, { latex: true, layout: split }), await copyPage(pdf, 1, { latex: true, layout: whole }));
  await pdf.loadingTask.destroy();
});

test("leaves the text alone when PDF.js was not asked for the fonts' details", async () => {
  const pdf = await openPdf(`${here}pdf/cm.pdf`, { fontExtraProperties: false });
  const page = pageOf("\\frac{x+1}{y-1}");
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (text: string) => void warnings.push(text);
  try {
    assert.equal(await copyPage(pdf, page, { latex: true }), await copyPage(pdf, page));
  } finally {
    console.warn = warn;
  }
  assert.match(warnings.join(), /fontExtraProperties: true/u);
  await pdf.loadingTask.destroy();
});

test("a page that cannot be read stays plain", async () => {
  const writer = latexCopy({ getPage: () => Promise.reject(new Error("closed")) });
  const layout = await layoutOf(cm, 1);
  await writer.prepare([layout]);
  assert.equal(writer.write(layout, all(layout), {}), null);
});

test("keeps only so many pages, the selected ones first", async () => {
  const [first, second, third] = [await layoutOf(cm, 1), await layoutOf(cm, 2), await layoutOf(cm, 3)];
  let reads = 0;
  const writer = latexCopy({ getPage: (n) => (reads++, cm.getPage(n)), maxPages: 2 });
  await writer.prepare([first, second, third]);
  assert.equal(reads, 2);
  assert.equal(writer.write(third, all(third), {}), undefined);
  await writer.prepare([third]);
  await writer.prepare([third]);
  assert.equal(reads, 3);
  assert.equal(writer.write(first, all(first), {}), undefined);
});

test("never writes two scripts in one place, which LaTeX refuses", () => {
  const box = { alphabet: "it", x0: 0, x1: 10, y: 0, centred: false, size: 10, top: 7, bottom: 0, glyphs: [], math: true, spaced: false } as const;
  const elem = (base: object, sub: Elem[] = [], sup: Elem[] = []): Elem => ({ base: { ...box, ...base } as Elem["base"], sub, sup, x0: 0, x1: 10 });
  const one = elem({ char: "n", kind: "ord" });
  const integral = { char: "", kind: "op", tex: "\\int\\limits_{x}^{y}" };
  assert.throws(() => write([elem(integral, [one])]), Unsure);
  assert.throws(() => write([elem(integral, [], [one])]), Unsure);
  assert.equal(write([elem({ char: "", kind: "op", tex: "\\sum_{i}" }, [], [one])]), "\\sum_{i}^n");
});
