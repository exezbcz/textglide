/** The scorer decides what "correct" means, so it is tested before anything is measured with it. */
import assert from "node:assert/strict";
import test from "node:test";
import {formulaKey, scoreDocument, verdict} from "./latex/score.mjs";

const same = (a: string, b: string) => assert.deepEqual(formulaKey(a), formulaKey(b), `${a}  should equal  ${b}`);
const differ = (a: string, b: string) => assert.notDeepEqual(formulaKey(a), formulaKey(b), `${a}  should differ from  ${b}`);

test("spelling that prints the same formula counts as the same", () => {
  same("x_i^2", "x^2_i");
  same("{x_i}^2", "x_{i}^{2}");
  same("\\left(a+b\\right)^2", "(a+b)^2");
  same("\\bigl(a\\bigr)", "(a)");
  same("a \\le b", "a\\leq b");
  same("x\\to y", "x \\rightarrow y");
  same("\\mathrm{softmax}(x)", "\\operatorname{softmax}(x)");
  same("\\mathrm{exp}(x)", "\\exp(x)");
  same("\\text{if } x", "\\mathrm{if}\\quad x");
  same("\\int f(x)\\,dx", "\\int f(x) dx");
  same("a_1 + \\dots + a_n", "a_1 + \\cdots + a_n");
  same("\\begin{aligned} a &= b \\\\ &= c \\end{aligned}", "\\begin{gathered} a = b \\\\ = c \\end{gathered}");
  same("\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "\\left(\\begin{matrix} a & b \\\\ c & d \\end{matrix}\\right)");
  same("f'(x)", "f^{\\prime}(x)");
  same("\\hat{x}", "\\widehat{x}");
  same("\\sum\\limits_{i=1}^n x", "\\sum_{i=1}^{n} x");
});

test("a different formula never counts as the same", () => {
  differ("x^2", "x_2");
  differ("x^{ab}", "x^a b");
  differ("\\frac{a}{b}", "\\frac{b}{a}");
  differ("\\frac{a+b}{c}", "a + \\frac{b}{c}");
  differ("\\sqrt{x+1}", "\\sqrt{x}+1");
  differ("\\sqrt[3]{x}", "\\sqrt{x}");
  differ("\\mathbf{x}", "x");
  differ("\\mathcal{N}", "N");
  differ("\\mathbb{R}", "\\mathbf{R}");
  differ("\\mathrm{d}x", "dx");
  differ("\\hat{x}", "x");
  differ("\\hat{x}", "\\bar{x}");
  differ("\\phi", "\\varphi");
  differ("\\epsilon", "\\varepsilon");
  differ("x_{i^2}", "x_i^2");
  differ("\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "\\begin{pmatrix} a & c \\\\ b & d \\end{pmatrix}");
  differ("\\begin{pmatrix} a \\\\ b \\end{pmatrix}", "\\binom{a}{b}");
  differ("x \\neq y", "x = y");
  differ("x \\notin A", "x \\in A");
  differ("\\overset{d}{=}", "=");
});

test("a whole paragraph is correct, fell back or wrong", () => {
  const source = "Here we write $x_i^2$ in a sentence.";
  assert.equal(verdict(source, "Here we write $x_i^{2}$ in a sentence."), "correct");
  assert.equal(verdict(source, "Here we write x2i in a sentence."), "fallback");
  assert.equal(verdict(source, "Here we write $x_i 2$ in a sentence."), "wrong");
  assert.equal(verdict(source, "Here we write $x_i$2 in a sentence."), "wrong");
  assert.equal(verdict(source, "Here we write $x_i^2$ in a a sentence."), "wrong");
  assert.equal(verdict(source, "$Here we write x_i^2$ in a sentence."), "wrong");
});

test("a bracket or full stop may stand on either side of the dollar sign", () => {
  assert.equal(verdict("The point ($x$) is $y = 1$.", "The point $(x)$ is $y = 1.$"), "correct");
});

test("part of a paragraph as plain characters counts as fell back only when the rest is right", () => {
  const source = "If $x > 0$ then $\\frac{a}{b}$ holds.";
  assert.equal(verdict(source, "If $x > 0$ then a b holds."), "fallback");
  assert.equal(verdict(source, "If $x < 0$ then a b holds."), "wrong");
});

test("prose without math is wrong as soon as some of it turns into math", () => {
  assert.equal(verdict("We took 5\\% of them.", "We took 5% of them."), "correct");
  assert.equal(verdict("We took 5\\% of them.", "We took $5\\%$ of them."), "correct");
  assert.equal(verdict("The \\emph{a} here.", "The $a$ here."), "wrong");
});

test("inline and display math must not be mixed up", () => {
  assert.equal(verdict("Then\n\\[x = 1\\]\nfollows.", "Then\n\n$$x = 1$$\n\nfollows."), "correct");
  assert.equal(verdict("Then\n\\[x = 1\\]\nfollows.", "Then $x = 1$ follows."), "wrong");
});

test("words must stay apart, but a space beside a formula is free", () => {
  assert.equal(verdict("Some words here.", "Some wordshere."), "wrong");
  assert.equal(verdict("We write $\\Lambda$ here.", "We write Λ here."), "correct");
  assert.equal(verdict("\\textbullet{} One --- two", "• One — two"), "correct");
});

test("scores a document formula by formula", () => {
  const source = "Let $x$ be real and $y = \\frac{a}{b}$.\n\\[ z^2 \\]\nThen $x$ and $w_1$ hold.";
  const score = (copied: string) => {
    const { correct, fallback, wrong, extra } = scoreDocument(source, copied);
    return [correct, fallback, wrong, extra];
  };
  assert.deepEqual(score("Let $x$ be real and $y = \\frac ab$. $$z^2$$ Then $x$ and $w_1$ hold."), [5, 0, 0, 0]);
  assert.deepEqual(score("Let $x$ be real and y = ab. $$z^2$$ Then $x$ and $w_1$ hold."), [4, 1, 0, 0], "plain characters");
  assert.deepEqual(score("Let $x$ be real and $y =$ ab. $$z^2$$ Then $x$ and $w_1$ hold."), [4, 1, 0, 0], "a true part of the formula");
  assert.deepEqual(score("Let $x$ be real and $y = \\frac ba$. $$z^2$$ Then $x$ and $w_1$ hold."), [4, 0, 1, 0]);
  assert.deepEqual(score("Let $x$ be real and $y = \\frac ab$. $z^2$ Then $x$ and $w_1$ hold."), [4, 0, 0, 0], "in a line instead of on its own, which is counted as style");
  assert.deepEqual(score("Let $x$ be $real$ and $y = \\frac ab$. $$z^2$$ Then $x$ and $w_1$ hold."), [5, 0, 0, 1], "prose taken for a formula");
});

test("several lines of a document's formula may come as one or as many", () => {
  const source = "\\begin{align} a &= b \\label{x} \\\\ c &= d \\end{align} and $e$";
  for (const copied of ["$$\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}$$ and $e$", "$$a = b \\tag{1}$$\n\n$$c = d \\tag{2}$$ and $e$"]) {
    assert.equal(scoreDocument(source, copied).correct, 2, copied);
  }
  assert.equal(scoreDocument(source, "$$a = b$$ and $e$").fallback, 1);
});

test("footnotes may move", () => {
  assert.equal(scoreDocument("One $a$\\footnote{Two $b$} three $c$.", "One $a$ three $c$.\n\nTwo $b$").correct, 3);
});

test("arrows with a label are the same however they are written", () => {
  same("X_n \\overset{\\text{a.s.}}{\\longrightarrow} X", "X_n \\xrightarrow{\\mathrm{a.s.}} X");
  same("\\underset{n}{\\overset{d}{\\longrightarrow}}", "\\xrightarrow[n]{d}");
  differ("X \\xrightarrow{d} Y", "X \\xleftarrow{d} Y");
});

test("an accent over an operator's name is not lost", () => {
  same("\\widehat{\\operatorname{Var}}(X)", "\\widehat{\\mathrm{Var}}(X)");
  differ("\\widehat{\\operatorname{Var}}(X)", "\\operatorname{Var}(X)");
});

test("lines of one formula may be copied as formulas of their own", () => {
  const source = "\\[\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}\\]";
  assert.equal(verdict(source, "$$a = b$$\n\n$$c = d$$"), "correct");
  assert.equal(verdict(source, "$$a = b$$\n\n$$c = e$$"), "wrong");
});

test("a line break with extra space is no formula", () => {
  assert.equal(scoreDocument("Title \\\\[4pt] more $x$ and \\[ y \\]", "Title more $x$ and $$y$$").formulas, 2);
});

test("counts apart what it can't judge in a published paper", () => {
  const score = (source: string, copied: string) => {
    const { formulas, correct, fallback, wrong, extra, style, repeated, unread } = scoreDocument(source, copied);
    return { formulas, correct, fallback, wrong, extra, style, repeated, unread };
  };
  const none = { fallback: 0, wrong: 0, extra: 0, style: 0, repeated: 0, unread: 0 };
  assert.deepEqual(score("a $x$ b $\\nosuchcommand$ c $y$", "a $x$ b $z$ c $y$"), { ...none, formulas: 2, correct: 2, unread: 1 }, "a formula the scorer can't read");
  assert.deepEqual(score("On $x^2$. a $y$", "Contents $x^2$. On $x^2$. a $y$"), { ...none, formulas: 2, correct: 2, repeated: 1 }, "printed twice, as in a list of contents");
  assert.deepEqual(score("\\begin{center}$x = y$\\end{center} $z$", "$$x = y$$ $z$"), { ...none, formulas: 2, correct: 1, style: 1 }, "right, but as a display");
  assert.deepEqual(score("\\[a = b\\] \\[c = d\\]", "$$\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}$$"), { ...none, formulas: 2, correct: 2 }, "two displays in a row, copied as one");
});

test("takes a list of formulas as the source", () => {
  assert.equal(scoreDocument([{ display: false, tex: "x" }, { display: true, tex: "y" }], "$x$ $$y$$").correct, 2);
});

test("what authors write in their own ways and prints the same", () => {
  same("\\left<x, y\\right>", "\\langle x, y\\rangle");
  same("a \\coloneqq b", "a := b");
  same("A^{'}_{B^{'}}", "A'_{B'}");
  same("{n \\brack k}", "\\begin{bmatrix} n \\\\ k \\end{bmatrix}");
  differ("{n \\brack k}", "\\begin{bmatrix} k \\\\ n \\end{bmatrix}");
  differ("A^{'}", "A");
  same("\\begin{array}{l} a \\\\ [1.5ex] b \\end{array}", "\\begin{array}{l} a \\\\ b \\end{array}");
  differ("\\begin{array}{l} a \\\\ [1] b \\end{array}", "\\begin{array}{l} a \\\\ b \\end{array}");
  same("x_1,...,x_n", "x_1, \\dots, x_n");
  differ("x_1..x_n", "x_1 \\dots x_n");
  same("a \\xrightarrow[]{} b", "a \\longrightarrow b");
  differ("a \\xrightarrow{f} b", "a \\longrightarrow b");
  same("\\widehat{\\underline{x}}", "\\underline{\\widehat{x}}");
  differ("\\widehat{\\overline{x}}", "\\overline{\\widehat{x}}");
  same("{\\operatorname*{\\mathbb{R}}}^2_+", "\\mathbb{R}_+^2");
  differ("\\operatorname*{\\mathbb{R}}", "\\mathrm{R}");
});

test("text takes on the italics of a theorem without its source saying so", () => {
  const { correct, style, wrong } = scoreDocument("On $x = 0 \\text{ on } A$", "On $x = 0 \\mathit{on} A$");
  assert.deepEqual([correct, style, wrong], [0, 1, 0]);
  assert.equal(scoreDocument("On $x = 0 \\log A$", "On $x = 0 \\mathit{log} A$").wrong, 1, "not a text");
  assert.equal(scoreDocument("On $x = 0 \\text{ on } A$", "On $x = 0 \\mathit{on} \\mathrm{A}$").wrong, 1, "a letter of the formula");
});

test("an array without brackets is a formula of several lines", () => {
  const source = "\\[\\begin{array}{c} \\displaystyle a = b, \\\\[1ex] \\displaystyle c = d. \\end{array}\\]";
  const { correct } = scoreDocument(source, "$$a = b,$$ $$c = d.$$");
  assert.equal(correct, 1);
  assert.equal(scoreDocument("\\begin{equation} \\begin{aligned} a &= b \\\\ c &= d \\end{aligned}, \\end{equation}", "$$\\begin{aligned} a &= b \\\\ c &= d, \\end{aligned}$$").correct, 1, "a comma after the last line");
});

test("a formula in a bold heading is bold without its source saying so", () => {
  const { correct, style, wrong } = scoreDocument("The case $x_1 = 2$", "The case $\\boldsymbol{x}_{\\mathbf{1}} = \\mathbf{2}$");
  assert.deepEqual([correct, style, wrong], [0, 1, 0]);
  assert.equal(scoreDocument("The case $x_1 = y$", "The case $\\boldsymbol{x}_1 = y$").wrong, 1, "only a part of it is bold");
});

test("a power after an index that is a function name is not lost", () => {
  same("{C_{\\max}}^*", "C_{\\max}^*");
  differ("C_{\\max}^*", "C_{\\max}");
});

test("the columns after an open brace are only space", () => {
  same("\\left\\{\\begin{aligned} &a = b, \\quad t > 0, \\\\ &c = d, \\end{aligned}\\right.", "\\begin{cases} a = b, & t > 0, \\\\ c = d, & \\end{cases}");
  differ("\\begin{cases} a & b \\\\ c & d \\end{cases}", "\\begin{cases} a & c \\\\ b & d \\end{cases}");
  differ("\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "\\begin{pmatrix} ab \\\\ cd \\end{pmatrix}");
});

test("\\mathbf leaves small Greek letters as they are", () => {
  same("\\mathbf{\\theta_0}", "\\theta_{\\mathbf{0}}");
  differ("\\boldsymbol{\\theta}", "\\theta");
});

test("a lone dollar spoils only its own paragraph", () => {
  const { correct, wrong } = scoreDocument("Text $a$ and $b$.\n\nMore $c$ and $d$.", "a figure $ here\n\nText $a$ and $b$.\n\nMore $c$ and $d$.");
  assert.deepEqual([correct, wrong], [4, 0]);
});

test("a crossed out formula is not the formula, and a line in a matrix is a part of it", () => {
  differ("\\cancel{x}", "x");
  differ("\\bcancel{x} + 1", "x + 1");
  same("\\boxed{x}", "x"); // a frame says nothing else
  const matrix = (columns: string, line = "") => `\\left(\\begin{array}{${columns}} a & b \\\\ ${line} c & d \\end{array}\\right)`;
  differ(matrix("c|c"), matrix("cc"));
  differ(matrix("cc", "\\hline"), matrix("cc"));
  same(matrix("c|c"), matrix("r|l"));
});

test("a formula in the place of another one is wrong, wherever else it stands", () => {
  const counts = (source: string, copied: string) => {
    const { correct, fallback, wrong, repeated } = scoreDocument(source, copied);
    return { correct, fallback, wrong, repeated };
  };
  assert.deepEqual(counts("On $x$ and $y$.", "On $x$ and $x$."), { correct: 1, fallback: 0, wrong: 1, repeated: 0 });
  assert.deepEqual(counts("On $x$ and $y$.", "On $x$ and y, again $x$, then"), { correct: 1, fallback: 0, wrong: 1, repeated: 0 }, "nobody can tell these two apart, so it counts against us");
  assert.deepEqual(counts("On $x$ and $y$.", "On $x$ and $y$ and $x$."), { correct: 2, fallback: 0, wrong: 0, repeated: 1 });
  assert.deepEqual(counts("On $y$ and $x$.", "On $x$ and $x$."), { correct: 1, fallback: 0, wrong: 1, repeated: 0 }, "from the other side");
  assert.deepEqual(counts("On $y$, $x$ and $x$.", "On $x$, $x$ and $x$."), { correct: 2, fallback: 0, wrong: 1, repeated: 0 }, "however many stand between");
  assert.deepEqual(counts("On $y$, $z$ and $x$.", "On $x$, $x$ and $x$."), { correct: 1, fallback: 0, wrong: 2, repeated: 0 }, "and however many are wrong");
  assert.deepEqual(counts("On $x$, $y$ and $z$.", "On $x$, $x$ and $x$."), { correct: 1, fallback: 0, wrong: 2, repeated: 0 });
});

test("one copy never stands for two formulas", () => {
  const { correct, style, wrong } = scoreDocument("$x$ $a$ $b$ $$x$$ $c$", "$$x$$ $z$ $a$ $b$ $c$");
  assert.deepEqual([correct, style, wrong].reduce((a, b) => a + b), 5, "five formulas were copied");
  assert.equal(wrong, 1);
});

test("prose inside of a formula is wrong, however it is written there", () => {
  assert.equal(verdict("Here we write $x^2$ in the middle.", "Here we write $x^2 \\text{ in the}$ middle."), "wrong");
  assert.equal(verdict("If $x > 0$ then $y > 0$.", "If $x > 0 \\text{ then } y > 0$."), "wrong", "two formulas made one");
  assert.equal(verdict("We took 5\\% of them.", "$\\text{We took 5\\% of them.}$"), "wrong");
  assert.equal(verdict("If $x > 0$ then $\\frac{a}{b}$ holds.", "If $x > 0 \\text{ then}$ a b holds."), "wrong", "nor does it count as a true part");
});

test("a display and a formula in a line can't change places", () => {
  assert.equal(verdict("Let \\[x = 1\\] and $y = 2$.", "Let $x = 1$ and $$y = 2$$."), "wrong");
  // Nor can figures of the text and one made of figures alone
  assert.equal(verdict("We took 5\\% and\n\\[1 + 1 = 2\\]\nfollows.", "We took $$5\\%$$ and 1 + 1 = 2 follows."), "wrong");
  assert.equal(verdict("We took 5\\% of $\\frac{a}{b}$.", "We took $$5\\%$$ of a b."), "wrong");
  assert.equal(verdict("We took 5\\% of $\\frac{a}{b}$.", "We took 5% of a b."), "fallback");
});

test("what follows a symbol with a label is not lost", () => {
  differ("\\underset{n}{\\overset{d}{x} + y}", "\\underset{n}{\\overset{d}{x}}");
  differ("\\overset{a}{\\longrightarrow y}", "\\xrightarrow{a}");
});

test("an index of a letter that has one is not a longer index", () => {
  differ("{x^2}^3", "x^{23}");
  differ("{x_a}_b", "x_{ab}");
  same("{x'}^2", "x'^2"); // these print the same
});
