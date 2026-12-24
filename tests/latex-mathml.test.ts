import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import katex from "katex";
import { givenFormulas, mathmlToLatex } from "../packages/core/src/latex/mathml.ts";
import { readCases, splitMath } from "./latex/cases.mjs";
import { formulaKey } from "./latex/score.mjs";

/** Turn LaTeX into MathML with KaTeX and back with ours. */
function thereAndBack(tex: string, displayMode = false) {
  const html = katex.renderToString(tex, { output: "mathml", displayMode, throwOnError: true, strict: false });
  return mathmlToLatex(/<math[\s\S]*<\/math>/u.exec(html)![0].replace(/<annotation[\s\S]*?<\/annotation>/u, ""));
}

/** The meaning has to survive. */
function roundTrip(tex: string) {
  const back = thereAndBack(tex);
  assert.ok(back, `nothing came back for ${tex}`);
  assert.deepEqual(formulaKey(back), formulaKey(tex), `${tex} came back as ${back}`);
}

test("turns MathML into LaTeX", () => {
  for (const tex of [
    "x^2 + y_i^{n+1}",
    "\\frac{x}{y}",
    "\\sqrt{x} + \\sqrt[3]{y}",
    "\\sum_{i=1}^{n} a_i \\le \\int_0^1 f(x)\\,dx",
    "\\alpha\\beta \\in \\mathbb{R}^n",
    "\\mathbf{A}\\mathbf{x} = \\mathbf{b}",
    "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}",
    "\\hat{x} + \\bar{y} + \\vec{v}",
    "\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e",
    "\\binom{n}{k}",
    "P(\\text{rain}) = 0.3",
    "\\{x \\mid x > 0\\}",
  ]) {
    roundTrip(tex);
  }
});

test("never changes what a formula says, over the whole formula list", () => {
  const list = readCases(fs.readFileSync(new URL("./latex/formulas.txt", import.meta.url), "utf8"));
  const formulas = list.flatMap((c) => splitMath(c.tex).filter((p) => p.math));
  const lost: string[] = [];
  for (const { tex, display } of formulas) {
    const back = thereAndBack(tex, display);
    if (back === null) lost.push(tex);
    else assert.deepEqual(formulaKey(back), formulaKey(tex), `${tex} came back as ${back}`);
  }
  assert.ok(lost.length <= 0.03 * formulas.length, `${lost.length} of ${formulas.length} not converted: ${lost.join("  ")}`);
});

test("reads MathML as Word and LuaLaTeX write it", () => {
  const word = `<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:mfrac><mml:mi>x</mml:mi><mml:mrow><mml:mi>y</mml:mi><mml:mo>&#x2212;</mml:mo><mml:mn>1</mml:mn></mml:mrow></mml:mfrac></mml:math>`;
  assert.equal(mathmlToLatex(word), "\\frac{x}{y - 1}");
  const lua = `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><mrow><mi>𝑎</mi><mo>=</mo><msup><mi>𝑏</mi><mn>2</mn></msup></mrow></math>`;
  assert.equal(mathmlToLatex(lua), "a = b^2");
});

test("gives up on MathML it does not know, instead of dropping a part", () => {
  assert.equal(mathmlToLatex("<math><mi>x</mi><mlongdiv><mn>3</mn></mlongdiv></math>"), null);
  assert.equal(mathmlToLatex("<math><mfrac><mi>x</mi></mfrac></math>"), null);
  assert.equal(mathmlToLatex("not math"), null);
});

test("finds the formulas a tagged PDF spells out, with the marks they cover", () => {
  const math = "<math display=\"block\"><mi>x</mi></math>";
  const tree = {
    role: "Root",
    children: [
      { role: "P", children: [{ type: "content", id: "p5R_mc0" }, { role: "Formula", mathML: math, children: [{ type: "content", id: "p5R_mc1" }, { role: "Span", children: [{ type: "content", id: "p5R_mc2" }] }] }] },
      { role: "Formula", alt: "x squared", children: [{ type: "content", id: "p5R_mc3" }] },
      { role: "Formula", mathML: "<math><mlongdiv/></math>", children: [{ type: "content", id: "p5R_mc4" }] },
    ],
  };
  const found = givenFormulas(tree);
  assert.equal(found.length, 1);
  assert.equal(found[0].tex, "x");
  assert.equal(found[0].display, true);
  assert.deepEqual([...found[0].marks], [1, 2]);
});
