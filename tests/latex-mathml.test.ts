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

/** What comes out has to be LaTeX that compiles. */
function given(inside: string) {
  const tex = mathmlToLatex(`<math>${inside}</math>`);
  if (tex) katex.renderToString(tex, { throwOnError: true, strict: false });
  return tex;
}

test("bars around a determinant between other bars keep their partners", () => {
  const table = "<mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable>";
  const tex = given(`<mo>|</mo><mfrac><mn>1</mn><mn>2</mn></mfrac><mo>+</mo><mo>|</mo>${table}<mo>|</mo><mo>|</mo>`);
  assert.equal(tex, "\\left|\\frac{1}{2} + \\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}\\right|");
});

test("two bars written as one sign are not the two sides of a table", () => {
  const table = "<mtable><mtr><mtd><mi>a</mi></mtd></mtr><mtr><mtd><mi>b</mi></mtd></mtr></mtable>";
  const half = "<mfrac><mn>1</mn><mn>2</mn></mfrac>";
  assert.match(given(`${half}${table}<mo>||</mo>`) ?? "\\frac", /\\frac/u);
  assert.match(given(`<mo>||</mo>${table}${half}`) ?? "\\frac", /\\frac/u);
});

test("text around an element inside of a symbol is not dropped", () => {
  assert.equal(given("<mi>x</mi><mo>=</mo><mn>12<malignmark/>.3</mn>"), null);
  assert.equal(given("<mtext>for <mi>x</mi> positive</mtext>"), null);
});

test("limits on top of limits stay where they are", () => {
  const mo = (sign: string) => `<mo>${sign}</mo>`;
  assert.equal(given(`<munder><munder>${mo("∑")}<mi>i</mi></munder><mi>j</mi></munder>`), "\\underset{j}{\\sum_i}");
  assert.equal(given(`<munder><msub>${mo("∫")}<mi>A</mi></msub><mi>B</mi></munder>`), "\\underset{B}{\\int_A}");
  assert.equal(given(`<mover><munder>${mo("∑")}<mi>i</mi></munder><mi>n</mi></mover>`), "\\sum_i^n", "one of each has its place");
  assert.equal(given(`<mover><mover><mover><mi>a</mi>${mo("⏞")}</mover><mi>x</mi></mover><mi>y</mi></mover>`), "\\overset{y}{\\overbrace{a}^x}");
  assert.equal(given(`<mover><msub><msup>${mo("∑")}${mo("′")}</msup><mi>i</mi></msub><mi>n</mi></mover>`), "\\overset{n}{\\sum'_i}", "a prime is one too");
  assert.equal(given(`<munder><msup><munder>${mo("∑")}<mi>i</mi></munder><mi>n</mi></msup><mi>j</mi></munder>`), "\\underset{j}{{\\sum_i}^n}");
  assert.equal(given(`<mover><mrow><mover><mi>a</mi>${mo("⏞")}</mover>${mo("+")}<mi>b</mi></mrow><mi>n</mi></mover>`), "\\overset{n}{\\overbrace{a} + b}", "a label over more than the brace");
});

test("signs in the name of an operator are not read as LaTeX", () => {
  for (const [name, sign] of [["a%b", "\\%"], ["a&amp;b", "\\&"], ["a{b", "\\{"], ["a_b", "\\_"]]) {
    const tex = given(`<munder><mi mathvariant="normal">${name}</mi><mi>x</mi></munder>`);
    assert.ok(tex?.includes(`\\mathrm{a}${sign}\\mathrm{b}`), `${name}: ${tex}`);
  }
  assert.equal(given('<munder><mi mathvariant="normal">argmax</mi><mi>x</mi></munder>'), "\\operatorname*{argmax}_x");
});

test("bars with space around them are a relation, one or two of them", () => {
  const between = (sign: string, space: string) => given(`<mi>a</mi><mo lspace="${space}" rspace="${space}">${sign}</mo><mi>b</mi>`);
  for (const sign of ["‖", "∥"]) assert.equal(between(sign, "0.2778em"), "a \\parallel b");
  assert.equal(between("|", "thickmathspace"), "a \\mid b");
  for (const none of ["0", "0em", "0.0em"]) assert.equal(given(`<mo lspace="${none}" rspace="${none}">|</mo><mi>x</mi><mo lspace="${none}" rspace="${none}">|</mo>`), "|x|", none);
});

test("bars that are a relation are not the two sides of the table between them", () => {
  const table = "<mtable><mtr><mtd><mi>x</mi></mtd></mtr><mtr><mtd><mi>y</mi></mtd></mtr></mtable>";
  const bar = (sign: string) => `<mo lspace="0.2778em" rspace="0.2778em">${sign}</mo>`;
  assert.equal(given(`<mi>a</mi>${bar("‖")}${table}${bar("‖")}<mi>b</mi>`), "a \\parallel \\begin{matrix} x \\\\ y \\end{matrix} \\parallel b");
});

test("small bars of the letters around a table are not its two sides", () => {
  const table = "<mtable><mtr><mtd><mi>x</mi></mtd></mtr><mtr><mtd><mi>y</mi></mtd></mtr></mtable>";
  const size = (letter: string) => `<mo stretchy="false">|</mo><mi>${letter}</mi><mo stretchy="false">|</mo>`;
  assert.equal(given(`${size("A")}${table}${size("B")}`), "|A|\\begin{matrix} x \\\\ y \\end{matrix}|B|");
  assert.equal(given(`<mo>|</mo>${table}<mo>|</mo>`), "\\begin{vmatrix} x \\\\ y \\end{vmatrix}");
});

test("what LaTeX would show as something else is not given", () => {
  // Two letters that differ only in their weight or their slant would come out as one
  for (const letter of ["𝗔", "𝘈", "𝘼", "𝓐", "𝕬", "𝝖", "𝟬"]) assert.equal(mathmlToLatex(`<math><mi>${letter}</mi><mo>=</mo><mi>x</mi></math>`), null, letter);
  for (const [letter, tex] of [["𝖠", "\\mathsf{A}"], ["𝒜", "\\mathscr{A}"], ["𝔄", "\\mathfrak{A}"], ["𝐀", "\\mathbf{A}"]]) assert.equal(mathmlToLatex(`<math><mi>${letter}</mi></math>`), tex);
  const cells = (first: string) => `<math><mtable><mtr><mtd ${first}><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd></mtr></mtable></math>`;
  assert.equal(mathmlToLatex(cells('rowspan="2"')), null);
  assert.equal(mathmlToLatex(cells('columnspan="2"')), null);
  assert.ok(mathmlToLatex(cells('rowspan="1" columnspan="1"')));
  const lines = (between: string) => mathmlToLatex(`<math><mi>x</mi><mo>=</mo><mn>1</mn>${between}<mi>y</mi><mo>=</mo><mn>2</mn></math>`);
  assert.equal(lines('<mspace linebreak="newline"/>'), null);
  assert.equal(lines('<mspace linebreak="indentingnewline"/>'), null);
  assert.equal(lines('<mo linebreak="newline">,</mo>'), null);
  assert.equal(lines('<mo linebreak="nobreak">,</mo>'), "x = 1, y = 2");
});

test("what hangs on a letter with a prime goes around both", () => {
  const prime = "<msup><mi>f</mi><mo>′</mo></msup>";
  assert.equal(given(`<msup>${prime}<mn>2</mn></msup>`), "{f'}^2");
  assert.equal(given(`<msubsup>${prime}<mi>i</mi><mn>2</mn></msubsup>`), "{f'}_i^2");
  assert.equal(given(`<msub>${prime}<mi>i</mi></msub>`), "f'_i");
  assert.equal(given(`<msup>${prime}<mo>′</mo></msup>`), "f''");
});

test("cases with something after them", () => {
  const table = "<mrow><mo>{</mo><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mi>x</mi></mtd></mtr><mtr><mtd><mn>2</mn></mtd><mtd><mi>y</mi></mtd></mtr></mtable></mrow>";
  const cases = "f = \\begin{cases} 1 & x \\\\ 2 & y \\end{cases}";
  const f = "<mi>f</mi><mo>=</mo>";
  assert.equal(given(`${f}${table}`), cases);
  assert.equal(given(`${f}${table}<mo>.</mo>`), `${cases}.`);
  assert.equal(given(`${f}${table}<mo>+</mo><mn>1</mn>`), `${cases} + 1`);
  // Brackets around them close with each other, not with the brace
  const tall = table.replace("<mn>1</mn>", "<mfrac><mn>1</mn><mn>2</mn></mfrac>");
  assert.equal(given(`<mo>(</mo>${table}<mo>)</mo>`), "(\\begin{cases} 1 & x \\\\ 2 & y \\end{cases})");
  assert.equal(given(`<mo>(</mo>${tall}<mo>)</mo>`), "\\left(\\begin{cases} \\frac{1}{2} & x \\\\ 2 & y \\end{cases}\\right)");
  assert.equal(given(`<mo>{</mo>${table}<mo>,</mo><mn>1</mn><mo>}</mo>`), "\\{\\begin{cases} 1 & x \\\\ 2 & y \\end{cases}, 1\\}");
  assert.equal(given(`<mo>|</mo>${tall}<mo>|</mo>`), "\\left|\\begin{cases} \\frac{1}{2} & x \\\\ 2 & y \\end{cases}\\right|");
  assert.equal(given(`<mo>(</mo>${table}<mo>,</mo><mn>1</mn><mo>]</mo>`), "(\\begin{cases} 1 & x \\\\ 2 & y \\end{cases}, 1]");
});
