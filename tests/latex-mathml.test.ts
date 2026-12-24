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

// A PDF can hold anything. What follows is not what a program would write, but what somebody could.

test("deeply nested MathML takes no longer than flat MathML", () => {
  const nested = (tag: string, depth: number) => `<math>${`<${tag}>`.repeat(depth)}<mi>x</mi>${`<mi>a</mi></${tag}>`.repeat(depth)}</math>`;
  const start = performance.now();
  for (const tag of ["msub", "msup", "munder", "mover"]) assert.match(mathmlToLatex(nested(tag, 40)) ?? "", /x/u, tag);
  // Deeper than any formula: not read, and no stack overflow either
  assert.equal(mathmlToLatex(nested("msub", 20_000)), null);
  assert.ok(performance.now() - start < 1000, `took ${Math.round(performance.now() - start)} ms`);
});

test("broken MathML of any length is given up quickly", () => {
  const start = performance.now();
  for (const text of ["<a".repeat(100_000), `<${"a".repeat(200_000)}`, "<!--".repeat(50_000), "<a b=\"".repeat(40_000), `<math ${"a".repeat(150_000)}>`, "<!DOCTYPE".repeat(20_000)]) assert.equal(mathmlToLatex(text), null);
  assert.ok(performance.now() - start < 1000, `took ${Math.round(performance.now() - start)} ms`);
});

test("names that every JavaScript object has mean nothing in MathML", () => {
  assert.equal(mathmlToLatex("<math><mi>&toString;</mi></math>"), null);
  assert.equal(mathmlToLatex("<math><mi>&constructor;</mi></math>"), null);
  assert.equal(mathmlToLatex('<math><mi mathvariant="constructor">x</mi></math>'), "x");
  assert.equal(mathmlToLatex("<math><mi>&#x110000;</mi></math>"), null);
});

test("one broken formula leaves the others of its page alone", () => {
  const formula = (mathML: string, mark: number) => ({ role: "Formula", mathML, children: [{ type: "content", id: `p1R_mc${mark}` }] });
  const found = givenFormulas({ children: [formula("<math><mi>x</mi></math>", 1), formula("<math><mi>&#x110000;</mi></math>", 2), formula("<math><mi>y</mi></math>", 3)] });
  assert.deepEqual(found.map((f) => f.tex), ["x", "y"]);
});

test("a style around letters holds for the letters", () => {
  assert.equal(mathmlToLatex('<math><mstyle mathvariant="double-struck"><mi>R</mi></mstyle></math>'), "\\mathbb{R}");
  assert.equal(mathmlToLatex('<math mathvariant="bold"><mrow><mi>x</mi><mi mathvariant="italic">y</mi></mrow></math>'), "\\mathbf{x}y");
});

test("only a line without any thickness is no line", () => {
  const fraction = (thickness: string) => mathmlToLatex(`<math><mfrac linethickness="${thickness}"><mi>a</mi><mi>b</mi></mfrac></math>`);
  for (const none of ["0", "0pt", "0.0em", " 0 "]) assert.equal(fraction(none), "\\genfrac{}{}{0pt}{}{a}{b}", none);
  for (const some of ["0.5pt", ".4pt", "thin", "2", ""]) assert.equal(fraction(some), "\\frac{a}{b}", some);
});

test("a bracket inside the index of a root does not end it", () => {
  assert.equal(mathmlToLatex("<math><mroot><mi>x</mi><mrow><mi>a</mi><mo>[</mo><mi>b</mi><mo>]</mo></mrow></mroot></math>"), "\\sqrt[{a[b]}]{x}");
});

test("a table with lines is given up, since its lines would be lost", () => {
  for (const array of ["{c|c} a & b \\\\ c & d", "{cc} a & b \\\\ \\hline c & d"]) assert.equal(thereAndBack(`\\left(\\begin{array}${array} \\end{array}\\right)`), null, array);
  assert.equal(mathmlToLatex('<math><mtable frame="solid"><mtr><mtd><mi>a</mi></mtd></mtr></mtable></math>'), null);
  assert.ok(mathmlToLatex('<math><mo>(</mo><mtable columnlines="none none" rowlines="none"><mtr><mtd><mi>a</mi></mtd></mtr></mtable><mo>)</mo></math>'));
});

test("letters in a style that LaTeX has no command for are given up", () => {
  for (const style of ["bold-sans-serif", "bold-fraktur", "bold-script", "sans-serif-italic", "sans-serif-bold-italic", "looped"]) assert.equal(mathmlToLatex(`<math><mi mathvariant="${style}">x</mi></math>`), null, style);
});

test("no sign of a broken formula is skipped", () => {
  for (const broken of ["<mi>x</mi><mo><</mo><mi>y</mi>", "<mi>x</mi><mi>y</mi><", "<mi>x</mi><![CDATA[+]]><mi>y</mi>", "<mi>x</mi><1><mi>y</mi>"]) assert.equal(mathmlToLatex(`<math>${broken}</math>`), null, broken);
});
