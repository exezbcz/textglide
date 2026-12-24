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
  assert.deepEqual(score("Let $x$ be real and $y = \\frac ab$. $z^2$ Then $x$ and $w_1$ hold."), [4, 0, 1, 0], "in a line instead of on its own");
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
