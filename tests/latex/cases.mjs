/** Formula lists (see formulas.txt) and small LaTeX paragraphs, split into prose and math. */

/** Sentences that a single formula is set in, so that every case also tests where math begins and ends. */
const INLINE = (tex) => `Here we write $${tex}$ in the middle of a sentence.`;
const DISPLAY = (tex) => `Some words come before the formula:\n\\[${tex}\\]\nand some words come after it.`;

export function readCases(text) {
  const cases = [];
  let group = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("# ")) group = line.slice(2).trim();
    const [kind, source] = line.split("\t");
    if (!source || !["i", "d", "p"].includes(kind)) continue;
    const tex = kind === "i" ? INLINE(source) : kind === "d" ? DISPLAY(source) : source;
    cases.push({ id: `${kind}:${source}`, group, kind, source, tex, page: cases.length + 1 });
  }
  return cases;
}

/** What a setup can print of a formula: mathptmx has a single epsilon and no bold Greek or bold italic letters. */
export const printed = (tex, setup) =>
  setup === "mathptmx" ? tex.replace(/\\epsilon(?![a-zA-Z])/gu, "\\varepsilon").replace(/\\boldsymbol(?![a-zA-Z])/gu, "") : tex;

/** Display environments whose numbers and alignment marks don't change what the formula says. */
const ENVIRONMENTS = "equation|align|gather|multline|eqnarray|displaymath";
const MATH_RE = new RegExp(
  String.raw`\$\$([\s\S]+?)\$\$|(?<!\\)\\\[([\s\S]+?)\\\]|\\begin\{((?:${ENVIRONMENTS})\*?)\}([\s\S]+?)\\end\{\3\}|(?<!\\)\$((?:\\[\s\S]|(?!\n\s*\n)[^$\\])+?)\$|\\\(([\s\S]+?)\\\)`,
  "gu",
);

/** Split LaTeX or copied text into prose and math, in order. */
export function splitMath(text) {
  const parts = [];
  let end = 0;
  for (const m of text.matchAll(MATH_RE)) {
    if (m.index > end) parts.push({ math: false, tex: text.slice(end, m.index) });
    const env = m[3]?.replace("*", "");
    let tex = m[1] ?? m[2] ?? m[4] ?? m[5] ?? m[6];
    if (env === "align" || env === "eqnarray") tex = `\\begin{aligned}${tex}\\end{aligned}`;
    if (env === "gather" || env === "multline") tex = `\\begin{gathered}${tex}\\end{gathered}`;
    parts.push({ math: true, display: m[5] === undefined && m[6] === undefined, tex });
    end = m.index + m[0].length;
  }
  if (end < text.length) parts.push({ math: false, tex: text.slice(end) });
  return parts;
}
