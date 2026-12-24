import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { printed, readCases } from "./latex/cases.mjs";
import { copyDocument, copyPage, openPdf } from "./latex/copy.mjs";
import { scoreDocument, verdict } from "./latex/score.mjs";

const here = new URL("./latex/", import.meta.url).pathname;
const setups = ["cm", "lm", "times", "mathptmx", "unicode", "katex"];
const lists = [["formulas.txt", "pdf"], ["formulas-2.txt", "pdf-2"], ["formulas-3.txt", "pdf-3"]];
const cases = lists.flatMap(([list, folder]) => readCases(fs.readFileSync(`${here}${list}`, "utf8")).map((c) => ({ ...c, folder })));
const pdfs: Record<string, Awaited<ReturnType<typeof openPdf>>> = {};

before(async () => {
  for (const [, folder] of lists) for (const setup of setups) pdfs[`${folder}/${setup}`] = await openPdf(`${here}${folder}/${setup}.pdf`);
});
after(async () => {
  for (const pdf of Object.values(pdfs)) await pdf.loadingTask.destroy();
});

async function copies(source: string, only = setups) {
  const found = cases.find((c) => c.source === source);
  assert.ok(found, `no such case: ${source}`);
  for (const setup of only) {
    const copied = await copyPage(pdfs[`${found.folder}/${setup}`], found.page, { latex: true });
    assert.equal(verdict(printed(found.tex, setup), copied), "correct", `${setup}: ${source} came out as ${copied}`);
  }
}

const groups: Record<string, string[]> = {
  "scripts, also nested and both at once": ["x^2", "x^{n+1}_{k-1}", "x_{a^b}^{c_d}", "a_{n_{k+1}}^{(m)}", "f''(x_0)"],
  fractions: ["\\frac{x}{y}", "\\frac{1}{1+\\frac{1}{x}}", "\\frac{\\frac{a}{b}}{\\frac{c}{d}}", "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}"],
  roots: ["\\sqrt{x}", "\\sqrt[3]{x}", "\\sqrt{1 + \\sqrt{1 + x}}"],
  "limits of sums and integrals": ["\\sum_{i=1}^n a_i", "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}", "\\int_0^1 f(x)\\,dx", "\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e"],
  "Greek letters and alphabets": ["\\alpha + \\beta", "\\varphi(\\xi) \\chi", "\\mathbb{R}^n", "\\mathcal{F}_t", "\\mathbf{A}\\mathbf{x} = \\mathbf{b}"],
  matrices: ["\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "\\begin{bmatrix} 1 & 0 \\\\ 0 & 1 \\end{bmatrix}"],
  cases: ["\\delta_{ij} = \\begin{cases} 1 & i = j \\\\ 0 & i \\neq j \\end{cases}"],
  "aligned lines": ["\\begin{aligned} a &= b + c \\\\ &= d + e \\end{aligned}"],
  accents: ["\\hat{x}", "\\bar{X}_n", "\\overline{AB}"],
  "words inside a formula": ["P(\\text{rain}) = 0.3", "x_{\\text{max}} = 10"],
  "an upright d of a differential": [
    "\\mathrm{d}f(t, X_t) = \\frac{\\partial f}{\\partial t} \\, \\mathrm{d}t + \\frac{\\partial f}{\\partial x} \\, \\mathrm{d}X_t + \\frac{1}{2} \\frac{\\partial^2 f}{\\partial x^2} \\, \\mathrm{d}\\langle X \\rangle_t",
    "\\int_a^b f(x) \\, \\mathrm{d}x \\approx \\frac{h}{3} \\left[ f(x_0) + 4 \\sum_{i=1}^{n/2} f(x_{2i-1}) + 2 \\sum_{i=1}^{n/2 - 1} f(x_{2i}) + f(x_n) \\right]",
  ],
  "limits under a name of two words": [
    "\\limsup_{n \\to \\infty} a_n = \\inf_{n \\geq 1} \\sup_{k \\geq n} a_k",
    "\\frac{1}{R} = \\limsup_{n \\to \\infty} \\sqrt[n]{|a_n|}",
  ],
  "what follows cases": ["s(x) = \\begin{cases} s_0(x), & x \\in [x_0, x_1], \\\\ s_1(x), & x \\in [x_1, x_2], \\\\ \\quad \\vdots \\\\ s_{n-1}(x), & x \\in [x_{n-1}, x_n], \\end{cases} \\qquad s_i \\in \\mathcal{P}_3, \\quad s \\in C^2[x_0, x_n]"],
  "displays as wide as the column": [
    "p_A(\\lambda) = \\det(\\lambda I - A) = \\lambda^n - \\operatorname{tr}(A) \\, \\lambda^{n-1} + \\cdots + (-1)^n \\det A",
    "\\sum_{i=1}^{n} \\left( W_{t_i} - W_{t_{i-1}} \\right)^2 \\longrightarrow T \\quad \\text{in } L^2 \\text{ as } \\max_{i} |t_i - t_{i-1}| \\to 0",
  ],
  "scripts of tall bars": ["\\left| \\sum_{k=1}^{n} a_k b_k \\right|^2 \\leq \\left( \\sum_{k=1}^{n} |a_k|^2 \\right) \\left( \\sum_{k=1}^{n} |b_k|^2 \\right)"],
  "a binomial in a line of text": ["\\binom{n}{k} p^k (1-p)^{n-k}"],
  "integrals with an index in their limits": ["y_{k+1}(t) = y_0 + \\int_{t_0}^{t} f\\bigl(s, y_k(s)\\bigr)\\,ds"],
  "numbers of a congruence": ["a \\equiv b \\pmod{n}", "\\begin{cases} x \\equiv 2 \\pmod{3}, \\\\ x \\equiv 3 \\pmod{5}, \\\\ x \\equiv 2 \\pmod{7} \\end{cases} \\quad \\Longleftrightarrow \\quad x \\equiv 23 \\pmod{105}"],
  "a matrix with a line between its columns": ["\\left[\\begin{array}{ccc|c} 1 & 2 & -1 & 3 \\\\ 0 & 1 & 4 & -2 \\\\ 0 & 0 & 1 & 5 \\end{array}\\right]"],
  "a sign made of two others": ["G/\\ker\\varphi \\cong \\operatorname{im}\\varphi"],
  "a fraction behind a long index": ["\\bar{x} \\pm t_{n-1,\\,1-\\alpha/2} \\frac{s}{\\sqrt{n}}"],
  "a letter with a line through it": ["\\hbar", "[\\hat{x}, \\hat{p}] = i\\hbar"],
  "prose with symbols that are not math": [
    "The k-means method (see Section 2) is a well-known idea.",
    "\\textbullet{} First point of the list, with a dash --- like this one.",
  ],
};
for (const [name, sources] of Object.entries(groups)) {
  test(`copies ${name}`, async () => {
    for (const source of sources) await copies(source);
  });
}

test("writes almost nothing wrong, on every formula there is", async () => {
  const wrong: string[] = [];
  let correct = 0;
  for (const c of cases) {
    for (const setup of setups) {
      const copied = await copyPage(pdfs[`${c.folder}/${setup}`], c.page, { latex: true });
      const result = verdict(printed(c.tex, setup), copied);
      if (result === "correct") correct++;
      if (result === "wrong") wrong.push(`${c.folder}/${setup} p${c.page}: ${c.source} came out as ${copied}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(correct >= 0.97 * cases.length * setups.length, `only ${correct} of ${cases.length * setups.length} are right`);
});

test("documents: no formula is wrong, and none is made up", async () => {
  for (const name of ["doc1", "doc2", "doc3", "doc4", "doc5", "doc6", "doc7", "doc8", "doc9"]) {
    const { source, copied } = await copyDocument(`${here}documents/${name}.tex`);
    const score = scoreDocument(source, copied);
    assert.deepEqual([score.wrong, score.extra, score.style, score.repeated], [0, 0, 0, 0], JSON.stringify(score.problems.filter((p: { kind: string }) => p.kind !== "fallback"), null, 1));
    assert.ok(score.correct >= 0.9 * score.formulas, `${name}: ${score.correct} of ${score.formulas}`);
  }
});
