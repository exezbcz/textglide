import assert from "node:assert/strict";
import { test } from "node:test";
import { expand, formulasOf } from "./latex/source.mjs";

/** The formulas of a LaTeX text, displays in double dollars. */
const math = (tex: string) => formulasOf(expand(tex)).map((f: { display: boolean; tex: string }) => (f.display ? `$$${f.tex.trim()}$$` : `$${f.tex.trim()}$`));

test("finds inline and display formulas in every spelling", () => {
  assert.deepEqual(math(String.raw`a $x$ b \(y\) c $$z$$ d \[w\] e \begin{equation}\label{a} v \end{equation} f \begin{math}u\end{math}`), ["$x$", "$y$", "$$z$$", "$$w$$", "$$v$$", "$u$"]);
  assert.deepEqual(math(String.raw`\begin{align} a &= b \\ c &= d \end{align}`), [String.raw`$$\begin{aligned} a &= b \\ c &= d \end{aligned}$$`]);
  assert.deepEqual(math(String.raw`\begin{alignat*}{2} a &= b \end{alignat*}`), [String.raw`$$\begin{aligned} a &= b \end{aligned}$$`]);
});

test("keeps dollars inside the text of a formula, and prices out of it", () => {
  assert.deepEqual(math(String.raw`$$a \text{ if $n$ is odd}$$ costs \$5 and $b$`), [String.raw`$$a \text{ if $n$ is odd}$$`, "$b$"]);
});

test("cuts a display at the words between its lines", () => {
  assert.deepEqual(math(String.raw`\begin{align*} a &= b \\ \intertext{and $q$} c &= d \end{align*}`), [String.raw`$$\begin{aligned} a &= b \\ \end{aligned}$$`, "$q$", String.raw`$$\begin{aligned} c &= d \end{aligned}$$`]);
});

test("expands the author's own commands", () => {
  assert.deepEqual(math(String.raw`\newcommand{\R}{\mathbb{R}}\newcommand\half[1][x]{\frac{#1}{2}}$\R \half \half[y]$`), [String.raw`$\mathbb{R} \frac{x}{2} \frac{y}{2}$`]);
  assert.deepEqual(math(String.raw`\def\til{\widetilde}\def\pair#1#2{(#1,#2)}$\til{x}\pair a{b}$`), [String.raw`$\widetilde{x}(a,b)$`]);
  assert.deepEqual(math(String.raw`\DeclareMathOperator{\im}{im}\DeclareMathOperator*{\argmin}{arg\,min}$\im f \argmin_x$`), [String.raw`$\operatorname{im} f \operatorname*{arg\,min}_x$`]);
  assert.deepEqual(math(String.raw`\DeclarePairedDelimiter{\abs}{\lvert}{\rvert}$\abs{x}\abs*{y}$`), [String.raw`$\lvert x\rvert\left\lvert y\right\rvert$`]);
  assert.deepEqual(math(String.raw`\newcommand{\be}{\begin{equation}}\newcommand{\ee}{\end{equation}}\be x \ee`), ["$$x$$"]);
  assert.deepEqual(math(String.raw`\newenvironment{eq}{\begin{equation}}{\end{equation}}\begin{eq} x \end{eq}`), ["$$x$$"]);
});

test("a command that keeps its old meaning under a new name", () => {
  assert.deepEqual(math(String.raw`\let\oldeps\epsilon\renewcommand{\epsilon}{\varepsilon}$\epsilon\oldeps$`), [String.raw`$\varepsilon\epsilon$`]);
  assert.deepEqual(math(String.raw`\let\oldphi\phi\renewcommand{\phi}{\hat{\oldphi}}$\phi$`), [String.raw`$\hat{\phi}$`]);
});

test("math that a command brings along itself", () => {
  assert.deepEqual(math(String.raw`\newcommand{\N}{\ensuremath{\mathbb{N}}} in \N{} and $x\in\N$`), [String.raw`$\mathbb{N}$`, String.raw`$x\in{\mathbb{N}}$`]);
});

test("leaves out what isn't printed", () => {
  assert.deepEqual(math("% $a$\n$b$ \\% $c$"), ["$b$", "$c$"]);
  assert.deepEqual(math(String.raw`\iffalse $a$ \else $b$ \fi \begin{comment} $c$ \end{comment} \verb|$d$| \if0 $e$ \fi`), ["$b$"]);
  assert.deepEqual(math(String.raw`\newif\iflong \longtrue \iflong $a$ \else $b$ \fi`), ["$a$"]);
  assert.deepEqual(math(String.raw`\newcommand{\unused}{$q$} $a$`), ["$a$"]);
});

test("knows the commands of a few packages", () => {
  assert.deepEqual(math(String.raw`$\dyad{x}{y}_A \dyad{z}$`), [String.raw`$|x\rangle\langle y|_A |z\rangle\langle z|$`]);
  assert.deepEqual(math(String.raw`\def\ul{\underline}$\widehat\ul{x} I\indices{_a^{b}}$ see $(\ref{x})$`), [String.raw`$\widehat{\underline{x}} I_a{}^{b}$`]);
  assert.deepEqual(math(String.raw`\newcommand{\bx}{\mathbf{x}}$\hat\bx \frac\bx2 \sqrt[3]\bx$`), [String.raw`$\hat{\mathbf{x}} \frac{\mathbf{x}}{2} \sqrt[3]{\mathbf{x}}$`]);
  assert.deepEqual(math(String.raw`$\widehat\underline{{x}} \mbox{ if } \vspace{1cm}y$`), [String.raw`$\widehat{\underline{{x}}} \text{ if } y$`]);
});

test("commands that mean something else with the package physics", () => {
  const physics = String.raw`\usepackage[italicdiff]{amsmath, physics}`;
  assert.deepEqual(math(`${physics}${String.raw`$\braket{a}{b} \braket{c} \exp{(x)} \exp x$`}`), [String.raw`$\langle a|b\rangle \langle c|c\rangle \exp\{(x)\} \exp x$`]);
  assert.deepEqual(math(String.raw`$\braket{a|b} \exp{(x)}$`), [String.raw`$\braket{a|b} \exp{(x)}$`]);
});

test("a font size set by its own name ends", () => {
  assert.deepEqual(math(String.raw`\def\LARGE{\@setsize\LARGE{17pt}\xivpt\@xivpt}\LARGE $x$`), ["$x$"]);
  assert.deepEqual(math(String.raw`\renewcommand{\normalsize}{\@setfontsize\normalsize\@xpt\@xipt \abovedisplayskip 7pt}\normalsize $y$`), ["$y$"]);
});

test("a space may stand before the name that is defined", () => {
  assert.deepEqual(math(String.raw`\newcommand{\I}{_i}\def \I {\mathcal{I}}\let \J \I $\I + \J$`), [String.raw`$\mathcal{I} + \mathcal{I}$`]);
});
