/** Writes parsed rows of a formula as LaTeX. */
import { COMMANDS } from "./symbols.ts";
import type { Alphabet, Glyph } from "./glyphs.ts";

export type Kind = "ord" | "op" | "bin" | "rel" | "open" | "close" | "punct" | "inner";

/** One thing on a row: a character, a word, a number, or a finished structure such as a fraction. */
export type Box = {
  /** The characters it prints, "" for a structure. */
  char: string;
  alphabet: Alphabet;
  kind: Kind;
  x0: number;
  x1: number;
  /** Baseline, or the axis of a box that is centred on it. */
  y: number;
  centred: boolean;
  size: number;
  top: number;
  bottom: number;
  glyphs: Glyph[];
  /** LaTeX of a structure. */
  tex?: string;
  /** Rows inside a structure, so that a part of it can be copied. */
  rows?: Elem[][];
  /** Drawn in a font that is only used for formulas. */
  math: boolean;
  /** A space was drawn before it. */
  spaced: boolean;
  /** Why this could not be read. */
  error?: string;
};

/** A box with its scripts. */
export type Elem = { base: Box | null; sub: Elem[]; sup: Elem[]; x0: number; x1: number; error?: string };

/** The largest and the smallest of one measure. */
export function most<K extends string>(list: Iterable<{ [k in K]: number }>, key: K): number {
  let out = -Infinity;
  for (const item of list) if (item[key] > out) out = item[key];
  return out;
}
export function least<K extends string>(list: Iterable<{ [k in K]: number }>, key: K): number {
  let out = Infinity;
  for (const item of list) if (item[key] < out) out = item[key];
  return out;
}

/** Raised when the page does not say clearly enough what the formula is. */
export class Unsure extends Error {}

/** What keeps this from being read, if anything does. */
export function unclear(read: () => void): string | undefined {
  try {
    read();
  } catch (error) {
    if (!(error instanceof Unsure)) throw error;
    return error.message;
  }
}

type Symbol = { name: string; kind: Kind };
let table: Map<string, Symbol> | null = null;
export function symbolOf(char: string): Symbol | undefined {
  if (!table) {
    table = new Map();
    for (const [kind, list] of Object.entries(COMMANDS)) {
      for (const entry of list.split(" ")) table.set(entry[0], { name: `\\${entry.slice(1)}`, kind: kind as Kind });
    }
    const plain = (kind: Kind, chars: string, names: string[] = [...chars]) =>
      [...chars].forEach((ch, i) => table!.set(ch, { name: names[i], kind }));
    plain("bin", "+−-*∗·•", ["+", "-", "-", "*", "*", "\\cdot", "\\bullet"]);
    plain("rel", "=<>:");
    plain("punct", ",;");
    plain("open", "([{", ["(", "[", "\\{"]);
    plain("close", ")]}!?", [")", "]", "\\}", "!", "?"]);
    plain("ord", "/.|‖∥%&#$_@§¶'’\"\\", ["/", ".", "|", "\\|", "\\|", "\\%", "\\&", "\\#", "\\$", "\\_", "@", "\\S", "\\P", "'", "'", '"', "\\backslash"]);
    plain("ord", "ıȷℏ", ["\\imath", "\\jmath", "\\hbar"]);
    plain("inner", "⋯…⋱", ["\\cdots", "\\dots", "\\ddots"]);
    table.set("⋮", { name: "\\vdots", kind: "ord" });
    table.set("∣", { name: "|", kind: "ord" });
    for (const name of FUNCTIONS) table.set(name, { name: commandOf(name), kind: "op" });
  }
  return table.get(char);
}

/** Functions without a command of their own in LaTeX. Only names that are no words of a language. */
const UNNAMED = "arccosh arccot arccsc arcosh arcoth arcsec arcsinh arctanh arsinh artanh csch erf erfc sech sgn".split(" ");
export const FUNCTIONS = new Set((
  "arccos arcsin arctan arg cos cosh cot coth csc deg det dim exp gcd hom inf ker lg lim ln log max min Pr sec sin sinh sup tan tanh"
).split(" ").concat(UNNAMED));
export const commandOf = (name: string) => (UNNAMED.includes(name) ? `\\operatorname{${name}}` : `\\${name}`);

const STYLE: Record<Alphabet, string> = {
  it: "", rm: "\\mathrm", bf: "\\mathbf", bi: "\\boldsymbol", bb: "\\mathbb", cal: "\\mathcal", scr: "\\mathscr", frak: "\\mathfrak", sf: "\\mathsf", tt: "\\mathtt",
};
const UPPER_GREEK = /[Γ-Ω]/u;

export function character(char: string, alphabet: Alphabet): string {
  const symbol = symbolOf(char);
  let out = symbol?.name;
  if (!out) {
    const parts = char.normalize("NFD");
    const bare = symbolOf(parts[0])?.name;
    if (parts.length === 2 && parts[1] === "\u0338" && bare) out = `\\not${bare.startsWith("\\") ? "" : " "}${bare}`;
    else if (/^[A-Za-z0-9]$/u.test(char)) out = char;
    else throw new Unsure(`unknown symbol ${char || "?"}`);
  }
  if (!/\p{L}|\d/u.test(char) || alphabet === "it") return out;
  if (alphabet === "rm") return /\d/u.test(char) || UPPER_GREEK.test(char) || !/^[A-Za-z]$/u.test(char) ? out : `\\mathrm{${out}}`;
  return `${alphabet === "bf" && !/^[A-Za-z0-9]$/u.test(char) ? "\\boldsymbol" : STYLE[alphabet]}{${out}}`;
}

/** Looking further back than this would make a long row slow. */
const LONGEST_COMMAND = 40;

/** Put two pieces of LaTeX side by side, with a space where a command would swallow the letter after it. */
export const join = (a: string, b: string) => (/^[a-zA-Z]/u.test(b) && /\\[a-zA-Z]+$/u.test(a.slice(-LONGEST_COMMAND)) ? `${a} ${b}` : a + b);

const isWord = (box: Box) => !box.tex && box.char.length > 1 && /^\p{L}+$/u.test(box.char);

function boxTex(box: Box): string {
  if (box.error) throw new Unsure(box.error);
  if (box.tex !== undefined) return box.tex;
  if (/^\d[\d.,]*$/u.test(box.char)) {
    const digits = box.char.replace(/,/gu, "{,}");
    return box.alphabet === "rm" ? digits : `${STYLE[box.alphabet]}{${digits}}`;
  }
  if (isWord(box)) {
    const symbol = box.alphabet === "rm" ? symbolOf(box.char) : undefined;
    if (symbol) return symbol.name;
    if (!/^[A-Za-z]+$/u.test(box.char)) return `\\text{${box.char}}`;
    return `${STYLE[box.alphabet] || "\\mathit"}{${box.char}}`;
  }
  return character(box.char, box.alphabet);
}

const braces = (tex: string) => (/^([^\\{}]|\\[a-zA-Z]+)$/u.test(tex) && tex !== "'" ? tex : `{${tex}}`);
export const sub = (tex: string) => (tex ? `_${/^\\/u.test(tex) ? `{${tex}}` : braces(tex)}` : "");
export const sup = (tex: string) => (tex ? `^${/^\\/u.test(tex) ? `{${tex}}` : braces(tex)}` : "");
/** Rows of LaTeX. A bracket or star right after a line break would be an option of it, whatever space is between them. */
export const texRows = (rows: readonly string[]) => rows.map((row, i) => (i ? row.replace(/^\[/u, "{}[").replace(/^\*/u, "{*}") : row)).join(" \\\\ ");
/** The option of a command. The first closing bracket would end it. */
export const option = (tex: string) => tex && `[${tex.includes("]") ? `{${tex}}` : tex}]`;
export const root = (body: string, index = "") => `\\sqrt${option(index)}{${body}}`;

/** Space TeX itself puts between two kinds of symbols, in em. */
function naturalSpace(a: Kind, b: Kind): number {
  if (a === "open" || b === "close" || b === "punct") return a === "inner" && b === "punct" ? 1 / 6 : 0;
  if (a === "punct") return 1 / 6;
  if (a === "rel" || b === "rel") return a === b ? 0 : 5 / 18;
  if (a === "bin" || b === "bin") return 4 / 18;
  if (a === "op") return b === "open" ? 0 : 1 / 6;
  if (b === "op" || a === "inner" || b === "inner") return 1 / 6;
  return 0;
}

/** The kind each element has in this row: a minus with nothing on its left is a sign, not an operation. */
export function kindsOf(elems: readonly Elem[]): Kind[] {
  const kinds = elems.map((e) => (e.base ? e.base.kind : "ord") as Kind);
  kinds.forEach((kind, i) => {
    if (kind === "bin" && (i === 0 || i === kinds.length - 1 || ["bin", "op", "rel", "open", "punct"].includes(kinds[i - 1]))) kinds[i] = "ord";
    if (kinds[i] === "rel" && kinds[i - 1] === "bin") kinds[i - 1] = "ord";
  });
  return kinds;
}

const OPEN = "([{⟨⌊⌈";
const CLOSE = ")]}⟩⌋⌉";
const isTall = (box: Box | null, size: number) => !!box && !box.tex && box.top - box.bottom > size * 1.15 && /[()[\]{}⟨⟩⌊⌋⌈⌉|‖∣∥]/u.test(box.char);

/** Pair the tall brackets of a row. Their size then follows from their contents. */
function tallPairs(elems: readonly Elem[], size: number): Map<number, string> {
  const out = new Map<number, string>();
  const open: number[] = [];
  elems.forEach(({ base }, i) => {
    if (!isTall(base, size)) return;
    const { char } = base!;
    const bar = "|‖∣∥".includes(char);
    const top = open.at(-1);
    const matches = top !== undefined && Math.abs(elems[top].base!.top - base!.top) < size * 0.2;
    if (OPEN.includes(char) || (bar && !(matches && "|‖∣∥".includes(elems[top!].base!.char)))) {
      if (!bar || elems.slice(i + 1).some((e) => isTall(e.base, size) && e.base!.char === char)) open.push(i);
      else if (matches) pair(open.pop()!, i);
      else out.set(i, "\\left.");
    } else if (matches) pair(open.pop()!, i);
  });
  function pair(a: number, b: number) {
    out.set(a, "\\left");
    out.set(b, "\\right");
  }
  return out;
}

/** How far slanted letters lean over what follows, in hundredths of an em. TeX leaves this much room. */
const LEAN: Record<string, string> = {
  it: "B5C7D3E6F14H8I8J10K7M11N11O3P14S6T14U11V22W14X8Y22Z7f11g4j6k3q4r3v4w3y4z4Γ14Θ3Ξ8Π8Σ6Υ14Ψ11α1β5δ4ζ7η4θ3ν6ο4σ4τ11φ1ψ4",
  cal: "B3C6D3E9F10G6I7J19N15O3P8S8T25U10V8W8X15Y8Z8",
};
export function lean({ alphabet, char, tex }: Box): number {
  const list = LEAN[alphabet === "bi" ? "it" : alphabet];
  const at = list && !tex && char.length === 1 ? list.indexOf(char) : -1;
  return at < 0 ? 0 : parseInt(list.slice(at + 1), 10) / 100;
}
const overhang = ({ base, sub, sup }: Elem): number => (!base || sub.length || sup.length ? 0 : lean(base));

export function rowSize(elems: readonly Elem[]): number {
  let size = 0;
  for (const { base } of elems) if (base && !base.centred) size = Math.max(size, base.size);
  return size || Math.max(0, ...elems.map((e) => e.base?.size ?? 0));
}

/** The words of a theorem are in italics, which says nothing about a formula. */
const italicWord = (box: Box) => box.alphabet === "it" && isWord(box) && !box.math;

/** The words of a row that stand together as text: "if", "for all", "otherwise". */
function textRun(elems: readonly Elem[], from: number, size: number): number {
  let end = from;
  const plain = (i: number) => {
    const e = elems[i];
    const box = e?.base;
    return !!box && !e.sub.length && !e.sup.length && !box.tex && (/^(rm|bf|sf|tt)$/u.test(box.alphabet) || italicWord(box)) && (isWord(box) || /^[a-zA-Z.,;:'’-]$/u.test(box.char)) && !box.centred;
  };
  while (plain(end)) {
    if (end > from) {
      const gap = elems[end].x0 - elems[end - 1].x1;
      if (gap > size * 0.8) break;
      // A single letter in another style than the word beside it is a symbol
      const [last, next] = [elems[end - 1].base!, elems[end].base!];
      if (last.alphabet !== next.alphabet && [last, next].some((b) => /^[a-zA-Z]$/u.test(b.char) && b.alphabet !== "rm")) break;
    }
    end++;
  }
  while (end > from && !isWord(elems[end - 1].base!) && !/[a-zA-Z.]/u.test(elems[end - 1].base!.char)) end--;
  return end;
}

/** One row as LaTeX. Throws Unsure when a part of it could not be read. */
export function write(elems: readonly Elem[], inScript = false): string {
  const size = rowSize(elems);
  const kinds = kindsOf(elems);
  const pairs = tallPairs(elems, size);
  let out = "";
  for (let i = 0; i < elems.length; i++) {
    const e = elems[i];
    if (e.error) throw new Unsure(e.error);
    const gap = i ? e.x0 - elems[i - 1].x1 : 0;

    // (mod n) comes with its own space and brackets
    if (e.base?.char === "(" && elems[i + 1]?.base?.char === "mod") {
      let depth = 0;
      const close = elems.findIndex(({ base }, k) => k >= i && (depth += Number(base?.char === "(") - Number(base?.char === ")")) === 0);
      if (close > 0 && !elems[close].sub.length && !elems[close].sup.length) {
        out = `${out}${out ? " " : ""}\\pmod{${write(elems.slice(i + 2, close))}}`;
        i = close;
        continue;
      }
    }

    const end = textRun(elems, i, size);
    const words = elems.slice(i, end).filter((w) => isWord(w.base!));
    const spaced = elems.slice(i + 1, end).some((w, k) => w.x0 - elems[i + k].x1 > size * 0.2);
    const known = words.length === 1 && symbolOf(words[0].base!.char) && words[0].base!.alphabet === "rm";
    const after = end > i && elems[end] ? elems[end].x0 - elems[end - 1].x1 : 0;
    const before = gap > size * 0.2 && gap < size * 0.8 && kinds[i - 1] !== "rel" && kinds[i - 1] !== "bin" && i > 0;
    if (words.length && !known && (spaced || ((words[0].base!.alphabet === "rm" || italicWord(words[0].base!)) && ((after > size * 0.2 && kinds[end] !== "rel" && kinds[end] !== "bin") || before)))) {
      let text = before ? " " : "";
      for (let k = i; k < end; k++) {
        if (k > i && elems[k].x0 - elems[k - 1].x1 > size * 0.2) text += " ";
        text += elems[k].base!.char;
      }
      if (after > size * 0.2 && after < size * 0.8) text += " ";
      out = join(out + spacing(gap - (before ? gap : 0), i), `\\text{${text}}`);
      i = end - 1;
      continue;
    }

    let tex = e.base ? boxTex(e.base) : "{}";
    // LaTeX refuses a second index in the same place, and the page has no such thing either
    if (e.base?.tex && e.base.kind === "op" && ((e.sub.length && e.base.tex.includes("_{")) || (e.sup.length && e.base.tex.includes("^{")))) throw new Unsure("two scripts in one place");
    // Right after a brace, they would be its label
    if (/^\\(?:over|under)brace/u.test(tex) && (e.sub.length || e.sup.length)) tex = `{${tex}}`;
    const kind = kinds[i];
    if (e.base && !e.base.tex) {
      const { char } = e.base;
      if (pairs.has(i)) tex = `${pairs.get(i)}${pairs.get(i) === "\\left." ? "\\right" : ""}${tex}`;
      else if (isTall(e.base, size)) tex = `\\${OPEN.includes(char) ? "bigl" : CLOSE.includes(char) ? "bigr" : "big"}${tex}`;
      else if ((char === "|" || char === "∣") && gap > size * 0.2 && (elems[i + 1]?.x0 ?? 0) - e.x1 > size * 0.2) tex = "\\mid";
      else if ((char === "∥" || char === "‖") && gap > size * 0.2 && (elems[i + 1]?.x0 ?? 0) - e.x1 > size * 0.2) tex = "\\parallel";
      else if (char === ":" && gap < size * 0.1 && (elems[i + 1]?.x0 ?? 0) - e.x1 > size * 0.12) tex = "\\colon";
    }
    const strokes = (s: Elem) => (s.sub.length || s.sup.length ? 0 : "′″‴".indexOf(s.base?.char || "?") + 1);
    const primes = e.sup.findIndex((s) => !strokes(s));
    const marks = e.sup.slice(0, primes < 0 ? undefined : primes);
    const count = marks.reduce((sum, s) => sum + strokes(s), 0);
    const rest = write(e.sup.slice(marks.length), true);
    const low = e.sub.length ? sub(write(e.sub, true)) : "";
    // With more behind them, primes have to share the one place above
    if (count && rest) tex += `${low}^{${"\\prime".repeat(count)}${/^[a-zA-Z]/u.test(rest) ? " " : ""}${rest}}`;
    else tex += "'".repeat(count) + low + sup(rest);

    // := is one sign
    const defines = kind === "rel" && kinds[i - 1] === "rel" && (e.base?.char === "=" || e.base?.char === ":") && gap < 0.05 * size;
    const loose = (kind === "rel" || kind === "bin") && !inScript && i > 0 && !defines;
    const lead = spacing(gap, i);
    out = lead || loose || ((kinds[i - 1] === "rel" || kinds[i - 1] === "bin") && !inScript && !defines) ? join(`${out}${lead}${/\s$/u.test(out + lead) || !out ? "" : " "}`, tex) : join(out, tex);
    if (kind === "punct" && i < elems.length - 1) out += " ";
  }
  return out;

  function spacing(gap: number, i: number): string {
    if (!i || inScript || !size) return "";
    // TeX treats everything from \left to \right as one thing with a little space around it
    const [a, b] = [pairs.get(i - 1) === "\\right" ? "inner" : kinds[i - 1], pairs.get(i) === "\\left" ? "inner" : kinds[i]] as Kind[];
    const extra = gap / size - naturalSpace(a, b) - overhang(elems[i - 1]);
    // Around operations and relations a small difference is rounding, not somebody's thin space
    const sign = [a, b].some((kind) => kind === "rel" || kind === "bin");
    const pad = /\s$/u.test(out) ? "" : " ";
    if (extra > 1.7) return `${pad}\\qquad`;
    if (extra > 0.75) return `${pad}\\quad`;
    if (sign) return "";
    if (extra > 0.13 && extra < 0.3) return "\\,";
    if (extra >= 0.3) return "\\;";
    return "";
  }
}
