import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { drawingOf } from "../packages/core/src/latex/glyphs.ts";
import { latexCopy } from "../packages/core/src/latex/index.ts";
import { root, texRows, Unsure, write, type Elem } from "../packages/core/src/latex/write.ts";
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
  // The layout reads x + 1, then y − 1: a selection from the top can end in the bottom
  const x = find(layout, "x");
  assert.equal(await copyPage(cm, page, { latex: true, layout, from: x, to: find(layout, "x", { after: true }) }), "$x$");
  assert.equal(await copyPage(cm, page, { latex: true, layout, from: x, to: find(layout, "+", { after: true }) }), "$x+$");
  const cut = await copyPage(cm, page, { latex: true, layout, from: x, to: find(layout, "y", { after: true }) });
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

test("other pages than before are asked again about the hyphens", async () => {
  const page = pageOf("\\frac{x+1}{y-1}");
  const layout = await layoutOf(cm, page);
  const writer = latexCopy({ getPage: (n) => cm.getPage(n) });
  await writer.prepare([layout]);
  const other = { ...layout, page: page + 1 };
  const write = (...pages: any[]) => {
    // Read once to see whether anything changed, and again when the text is put together
    let reads = 0;
    writer.write(layout, all(layout), { pages, get dehyphenate() { return void reads++; } });
    return reads > 1;
  };
  assert.ok(write(layout), "the first time");
  assert.ok(!write(layout), "the same page");
  assert.ok(write(layout, other), "one more page");
  assert.ok(!write(layout, other), "the same two");
  assert.ok(write(layout, { ...other }), "another page of the same number");
});

test("reads the text the way the host did, with ligatures split or not", async () => {
  const pdf = await openPdf(new URL("../demo/public/samples/latex-paper.pdf", import.meta.url).pathname);
  const [split, whole] = [await layoutOf(pdf, 1, {} as any), await layoutOf(pdf, 1)];
  assert.equal(await copyPage(pdf, 1, { latex: true, layout: split }), await copyPage(pdf, 1, { latex: true, layout: whole }));
  await pdf.loadingTask.destroy();
});

test("leaves the text alone when PDF.js was not asked for the fonts' details", async (t) => {
  const pdf = await openPdf(`${here}pdf/cm.pdf`, { fontExtraProperties: false });
  const page = pageOf("\\frac{x+1}{y-1}");
  if ((await drawingOf(await pdf.getPage(page))).named) {
    // Older versions of PDF.js tell the names of the fonts to everybody
    assert.match(await copyPage(pdf, page, { latex: true }), /\\frac\{x ?\+ ?1\}\{y ?- ?1\}/u);
    await pdf.loadingTask.destroy();
    return t.diagnostic("this version of PDF.js needs no option");
  }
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

test("a page that never arrives does not hold up the next document", async () => {
  const layout = await layoutOf(cm, 1);
  let stuck = true;
  const writer = latexCopy({ getPage: (n) => (stuck ? new Promise(() => {}) : cm.getPage(n)) });
  void writer.prepare([layout]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  writer.reset();
  stuck = false;
  const ready = await Promise.race([writer.prepare([layout]).then(() => true), new Promise((resolve) => setTimeout(resolve, 3000, false))]);
  assert.equal(ready, true);
  assert.notEqual(writer.write(layout, all(layout), {}), undefined);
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

/** A writer that counts how often it reads a page, and what one that never saw another layout would copy. */
function counted() {
  let reads = 0;
  const writer = latexCopy({ getPage: (n) => (reads++, cm.getPage(n)) });
  const fresh = async (layout: any, options = {}, range = all(layout)) => {
    const other = latexCopy({ getPage: (n) => cm.getPage(n) });
    await other.prepare([layout]);
    return other.write(layout, range, options);
  };
  return { writer, fresh, reads: () => reads };
}

test("a page is read once, however often it is laid out again at another zoom", async () => {
  const page = pageOf("\\frac{x+1}{y-1}");
  const { writer, fresh, reads } = counted();
  const layout = await layoutOf(cm, page);
  await writer.prepare([layout]);
  const text = writer.write(layout, all(layout), {});
  assert.match(text!, /\\frac/u);
  const larger = await layoutOf(cm, page, undefined, { scale: 2.5 });
  assert.notEqual(larger, layout);
  assert.equal(writer.write(larger, all(larger), {}), text, "at once, without a new prepare");
  await writer.prepare([larger]);
  assert.equal(writer.write(larger, all(larger), {}), text);
  assert.equal(await fresh(larger), text);
  assert.equal(reads(), 1);
});

test("measured letters move a little with every zoom", async () => {
  const page = pageOf("\\frac{x+1}{y-1}");
  const { writer } = counted();
  const layout = await layoutOf(cm, page);
  await writer.prepare([layout]);
  const text = writer.write(layout, all(layout), {});
  const moved = (by: number) => ({ ...layout, runs: layout.runs.map((run, i) => ({ ...run, rect: { ...run.rect, x: run.rect.x + (i % 2 ? by : -by) } })) });
  const formulas: unknown[] = [];
  const watched = latexCopy({ getPage: (n) => cm.getPage(n), onPage: (found) => void formulas.push(found) });
  await watched.prepare([layout]);
  assert.equal(watched.write(moved(0.003), all(layout), {}), text);
  assert.equal(formulas.length, 1, "nothing to find again");
  watched.write(moved(0.05), all(layout), {});
  assert.equal(formulas.length, 2, "this is another page");
});

test("a page that was read has an answer for every layout at once", async () => {
  const page = pageOf("\\frac{x+1}{y-1}");
  const { writer, fresh, reads } = counted();
  await writer.prepare([await layoutOf(cm, page)]);
  for (const rotation of [90, 180, 270, 0]) {
    const turned = await layoutOf(cm, page, undefined, { scale: 1, rotation });
    const text = writer.write(turned, all(turned), {});
    assert.notEqual(text, undefined, `turned by ${rotation}`);
    assert.equal(text, await fresh(turned));
  }
  assert.equal(reads(), 1);
});

test("layouts of a page that follow each other faster than it is read", async () => {
  const page = pageOf("\\frac{x+1}{y-1}");
  const { writer, fresh } = counted();
  const turns = await Promise.all([0, 90, 180, 270].map((rotation) => layoutOf(cm, page, undefined, { scale: 1, rotation })));
  await Promise.all(turns.map((layout) => writer.prepare([layout])));
  for (const layout of [...turns].reverse()) {
    assert.notEqual(writer.write(layout, all(layout), {}), undefined);
    assert.equal(writer.write(layout, all(layout), {}), await fresh(layout));
  }
});

test("the text copied last is only used again for the same selection and options", async () => {
  const pdf = await openPdf(new URL("../demo/public/samples/latex-paper.pdf", import.meta.url).pathname);
  const layout = await layoutOf(pdf, 1);
  const last = all(layout);
  const ranges = [last, { ...last, endRun: last.endRun >> 1, endOffset: 1 }, { ...last, startRun: 3 }, last];
  const choices = [{}, { dehyphenate: false }, { normalizeUnicode: false }];
  const writer = latexCopy({ getPage: (n) => pdf.getPage(n) });
  await writer.prepare([layout]);
  const texts = new Set<string>();
  for (const range of ranges) {
    for (const options of choices) {
      const alone = latexCopy({ getPage: (n) => pdf.getPage(n) });
      await alone.prepare([layout]);
      const text = writer.write(layout, range, options);
      assert.equal(text, alone.write(layout, range, options));
      texts.add(text!);
    }
  }
  assert.ok(texts.size > 3, "the options and ranges make a difference here");
  await pdf.loadingTask.destroy();
});

const box = { alphabet: "it", x0: 0, x1: 10, y: 0, centred: false, size: 10, top: 7, bottom: 0, glyphs: [], math: true, spaced: false } as const;
const elem = (base: object, sub: Elem[] = [], sup: Elem[] = []): Elem => ({ base: { ...box, ...base } as Elem["base"], sub, sup, x0: 0, x1: 10 });

test("never writes two scripts in one place, which LaTeX refuses", () => {
  const one = elem({ char: "n", kind: "ord" });
  const integral = { char: "", kind: "op", tex: "\\int\\limits_{x}^{y}" };
  assert.throws(() => write([elem(integral, [one])]), Unsure);
  assert.throws(() => write([elem(integral, [], [one])]), Unsure);
  assert.equal(write([elem({ char: "", kind: "op", tex: "\\sum_{i}" }, [], [one])]), "\\sum_{i}^n");
});

test("a prime with more behind it leaves the primes inside its base alone", () => {
  const prime = elem({ char: "′", kind: "ord" });
  const two = elem({ char: "2", kind: "ord", alphabet: "rm" });
  assert.equal(write([elem({ char: "f", kind: "ord" }, [], [prime, two])]), "f^{\\prime2}");
  assert.equal(write([elem({ char: "f", kind: "ord" }, [two], [prime])]), "f'_2");
  assert.equal(write([elem({ char: "", kind: "inner", tex: "\\frac{f'}{g}" }, [], [prime, two])]), "\\frac{f'}{g}^{\\prime2}");
  assert.equal(write([elem({ char: "", kind: "inner", tex: "\\frac{f'}{g}" }, [two], [prime, two])]), "\\frac{f'}{g}_2^{\\prime2}");
});

test("a number holds digits and nothing else", () => {
  const number = (char: string) => write([elem({ char, kind: "ord", alphabet: "rm" })]);
  assert.equal(number("1,024.5"), "1{,}024.5");
  for (const text of ["1%comment", "1\\input{x}", "2}", "3$", "4 5"]) assert.throws(() => number(text), Unsure, text);
});

test("a row that starts with a bracket or a star is not an option of the line break before it", () => {
  assert.equal(texRows(["a", "[b]", "*", "\\left[c\\right]", "*d"]), "a \\\\ {}[b] \\\\ {*} \\\\ \\left[c\\right] \\\\ {*}d");
  assert.equal(root("x", "a[b]"), "\\sqrt[{a[b]}]{x}");
  assert.equal(root("x", "3"), "\\sqrt[3]{x}");
  assert.equal(root("x"), "\\sqrt{x}");
});
