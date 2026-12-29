/**
 * Writes packages/core/src/latex/symbols.ts: which command prints which character, and which
 * character sits at which code of TeX's math fonts. Read from the lists LaTeX, amssymb and KaTeX
 * ship themselves, so nothing in it is typed by hand.
 *
 *   node scripts/generate-symbols.mjs <path to texmf-dist/tex/latex>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEX = process.argv[2];
const katexSource = fs.readFileSync(path.join(ROOT, "node_modules/katex/src/symbols.ts"), "utf8");

/** command -> { ch, group } from KaTeX */
const known = new Map();
for (const m of katexSource.matchAll(/defineSymbol\(math, (main|ams), ([\w]+), "((?:\\u[0-9a-f]{4}|\\?.)+?)", "\\\\([a-zA-Z]+)"/gu)) {
  const ch = JSON.parse(`"${m[3]}"`);
  if (m[2] === "spacing" || m[2] === "accent") continue;
  known.set(m[4], { ch, group: m[2] });
}
const extra = {
  ne: ["≠", "rel"], notin: ["∉", "rel"], sum: ["∑", "op"], prod: ["∏", "op"], coprod: ["∐", "op"], int: ["∫", "op"], iint: ["∬", "op"],
  iiint: ["∭", "op"], oint: ["∮", "op"], bigcup: ["⋃", "op"], bigcap: ["⋂", "op"], bigvee: ["⋁", "op"], bigwedge: ["⋀", "op"],
  biguplus: ["⨄", "op"], bigsqcup: ["⨆", "op"], bigodot: ["⨀", "op"], bigoplus: ["⨁", "op"], bigotimes: ["⨂", "op"], sqrt: ["√", "root"],
  longrightarrow: ["⟶", "rel"], longleftarrow: ["⟵", "rel"], Longrightarrow: ["⟹", "rel"], Longleftarrow: ["⟸", "rel"],
  longleftrightarrow: ["⟷", "rel"], iff: ["⟺", "rel"], longmapsto: ["⟼", "rel"], hbar: ["ℏ", "textord"],
};
for (const [name, [ch, group]] of Object.entries(extra)) known.set(name, { ch, group });
for (let i = 0; i < 26; i++) known.delete(String.fromCharCode(65 + i));

const codes = { letters: [], symbols: [], AMSa: [], AMSb: [] };
const read = (file) => fs.readFileSync(path.join(TEX, file), "utf8");
for (const m of (read("base/fontmath.ltx") + read("amsfonts/amssymb.sty") + read("amsfonts/amsfonts.sty")).matchAll(
  /\\DeclareMathSymbol\{?\\?([a-zA-Z@]+|.)\}?\s*\{?\\math\w+\}?\s*\{(letters|symbols|AMSa|AMSb)\}\s*\{?"([0-9A-F]{2})\}?/gu,
)) {
  const [, name, font, code] = m;
  const ch = name.length === 1 ? name : known.get(name)?.ch;
  if (ch) codes[font][parseInt(code, 16)] ??= ch;
}
const delimiters = { "⟨": 0x68, "⟩": 0x69, "{": 0x66, "}": 0x67, "⌊": 0x62, "⌋": 0x63, "⌈": 0x64, "⌉": 0x65, "|": 0x6a, "‖": 0x6b, "√": 0x70, "↑": 0x22, "↓": 0x23, "↕": 0x6c, "∖": 0x6e };
for (const [ch, code] of Object.entries(delimiters)) codes.symbols[code] ??= ch;
codes.symbols[0] = "−";
// Overlays that LaTeX builds longer symbols from, and the vector accent
Object.assign(codes.symbols, { 0x36: "\u0338", 0x37: "\u21a6", 0x0d: "◯", 0x0f: "∙" });
Object.assign(codes.letters, { 0x7e: "\u20d7", 0x7b: "ı", 0x7c: "ȷ", 0x2c: "\u21aa", 0x2d: "\u21a9" });

/** The plainest name of each character. */
const PREFER = ["approx", "triangle", "le", "ge", "to", "in", "ni", "ne", "land", "lor", "neg", "mid", "parallel", "perp", "top", "setminus", "ast", "cdot", "emptyset", "epsilon", "gets", "wedge", "vee", "dagger", "ddagger", "bullet", "star", "backslash"];
const LAST = ["land", "lor", "lnot", "bot", "rightarrow", "leftarrow", "leq", "geq", "owns", "vert", "Vert", "lvert", "rvert", "lVert", "rVert", "lbrace", "rbrace", "lbrack", "rbrack", "backslash", "cdotp", "ldotp", "mathellipsis", "doublecap", "doublecup"];
const best = new Map();
const rank = (name) => (LAST.includes(name) ? 2 : PREFER.includes(name) ? 0 : 1);
for (const [name, { ch, group }] of known) {
  if ([...ch].length !== 1 || ch.codePointAt(0) < 0x80) continue;
  const old = best.get(ch);
  if (!old || rank(name) < rank(old.name)) best.set(ch, { name, group });
}
const GROUPS = { rel: "rel", bin: "bin", op: "op", open: "open", close: "close", inner: "inner", punct: "punct" };
const byGroup = {};
for (const [ch, { name, group }] of best) (byGroup[GROUPS[group] ?? "ord"] ??= []).push(`${ch}${name}`);

const quote = (s) => JSON.stringify(s).replace(/[\u0300-\u036f\u20d0-\u20ff]/gu, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, "0")}`);
const encoding = (list) => quote(Array.from({ length: 128 }, (_, i) => list[i] ?? " ").join("").trimEnd());
const out = `// Written by scripts/generate-symbols.mjs from the symbol lists of LaTeX, amssymb and KaTeX. Do not edit.

/** Each character is followed by the command that prints it, grouped by TeX's kind of symbol. */
export const COMMANDS = {
${Object.entries(byGroup).filter(([g]) => g !== "op").map(([g, list]) => `  ${g}: ${quote(list.join(" "))},`).join("\n")}
  op: ${quote(byGroup.op.join(" "))},
};

/** The character at each code of a font: Computer Modern math italic and symbols, and the two AMS fonts. */
export const OML = ${encoding(codes.letters)};
export const OMS = ${encoding(codes.symbols)};
export const MSAM = ${encoding(codes.AMSa)};
export const MSBM = ${encoding(codes.AMSb)};
`;
fs.writeFileSync(path.join(ROOT, "packages/core/src/latex/symbols.ts"), out);
for (const [name, list] of Object.entries(codes)) console.log(name, Array.from({ length: 128 }, (_, i) => i).filter((i) => list[i] === undefined).map((i) => i.toString(16)).join(" "));
