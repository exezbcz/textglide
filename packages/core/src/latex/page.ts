/** Finds the formulas of a page and puts them, as LaTeX, into the text that is copied. */
import { buildPageLayout, type RawPositionedRun } from "../layout.ts";
import { extractSliceText, forEachRunSlice, type ExtractTextOptions } from "../text.ts";
import type { PageLayout, PageTextRange } from "../types.ts";
import { SHORT_WORDS, type Glyph, type PageInk, type Shape } from "./glyphs.ts";
import type { GivenFormula } from "./mathml.ts";
import { DRAWN, glyphsOf, lostOf, Reader, spread } from "./parse.ts";
import { FUNCTIONS, join, kindsOf, least, most, rowSize, texRows, unclear, Unsure, write, type Box, type Elem, type Kind } from "./write.ts";

export type Formula = {
  tex: string;
  display: boolean;
  glyphs: ReadonlySet<Glyph>;
  /** Its rows, for copying a part of it. Empty when the PDF itself says what the formula is. */
  rows: Elem[][];
  /** Where it stands in the text, in points. */
  x0: number;
  x1: number;
  y: number;
  size: number;
  /** An operation or relation is waiting for what comes on the next or previous line. */
  opens: boolean;
  continues: boolean;
};

export type PageFormulas = {
  formulas: Formula[];
  /** Formulas that were found but not understood, with the reason. */
  unsure: Array<{ reason: string; glyphs: Glyph[] }>;
  owner: Map<Glyph, Formula>;
};

const baseChar = (e: Elem) => (e.base && !e.base.tex ? e.base.char : "");
const hasScripts = (e: Elem) => e.sub.length + e.sup.length > 0;
const isLetters = (text: string) => /^[A-Za-z]+$/.test(text) || /^\p{L}[\p{L}\p{M}]*$/u.test(text);
/** Symbols that also stand alone in prose: bullets, footnote marks, arrows. */
const STRAY = /^[•∙∗*†‡§¶|∣‖{}<>=+−~∼©®✓■□▪▲△▽★◦∘⋅·◯°±×→←↑↓⇒⇐⇔↔⟶⟹/\\]$/u;

type Sort = "math" | "word" | "function" | "letter" | "number" | "operator" | "open" | "close" | "other";

const sorts = new WeakMap<Elem, Sort>();
function sortOf(e: Elem): Sort {
  let sort = sorts.get(e);
  if (!sort) sorts.set(e, (sort = findSort(e)));
  return sort;
}

function findSort(e: Elem): Sort {
  const { base } = e;
  if (!base) return "math";
  // A symbol that nobody knows belongs to the formula too, and spoils it
  if (base.math && (base.tex !== undefined || !base.error || !base.char)) return "math";
  if (base.tex !== undefined) {
    const number = /^\d/u.test(base.glyphs[0]?.char ?? "");
    // A raised number after a word is the mark of a footnote
    if (hasScripts(e) && (number || base.glyphs.length === 1)) return "math";
    return number ? "number" : "word";
  }
  const char = base.char;
  if (isLetters(char)) {
    if (char.length === 1 && hasScripts(e) && !e.error) return "math";
    if (char.length === 1 && /^(it|bi|bf|sf)$/u.test(base.alphabet)) return "letter";
    if (/[Γ-Ωα-ω]/u.test(char) && char.length === 1) return "letter";
    return base.alphabet === "rm" && FUNCTIONS.has(char) ? "function" : "word";
  }
  if (/^\d/u.test(char)) return hasScripts(e) && !e.error ? "math" : "number";
  if (/^[([{]$/u.test(char)) return "open";
  if (/^[)\]}]$/u.test(char)) return hasScripts(e) && !e.error ? "math" : "close";
  if (/^[=+<>:−±×÷≤≥≠≈∼→]$/u.test(char)) return "operator";
  return "other";
}

/** The bullet of a list, with room between it and the text. */
const isItem = (elems: readonly Elem[], size: number) =>
  elems.length > 1 && /^[•∙■▪]$/u.test(baseChar(elems[0])) && !hasScripts(elems[0]) && elems[1].x0 - elems[0].x1 > 0.25 * size && !/^(rel|bin)$/u.test(elems[1].base?.kind ?? "");

/** Mark which elements of a line of text belong to formulas. Some may be known already. */
function mathOf(elems: readonly Elem[], size: number, known: readonly number[] = []): boolean[] {
  const sorts = elems.map(sortOf);
  const kinds = elems.map((e) => (e.base?.kind ?? "ord") as Kind);
  const gap = (i: number) => (i <= 0 || i >= elems.length ? Infinity : (elems[i].x0 - elems[i - 1].x1) / size);
  if (isItem(elems, size)) sorts[0] = "word";
  // The upright d of a differential touches the letter after it
  sorts.forEach((sort, i) => {
    if (sort === "word" && baseChar(elems[i]).length === 1 && elems[i].base!.alphabet === "rm" && /^(math|letter)$/u.test(sorts[i + 1]) && gap(i + 1) < 0.06 && (gap(i) > 0.06 || sorts[i - 1] === "open")) sorts[i] = "letter";
  });
  // In a text without other Greek words, a Greek letter is a symbol wherever it stands
  const greek = elems.some((e) => /[α-ω]{2}/u.test(baseChar(e)));
  // Dots typed in a text are only a formula beside a part of one, and not in a row of dots
  const beside = (i: number, step: number) => (/^[,;]$/u.test(baseChar(elems[i + step] ?? elems[i])) ? i + 2 * step : i + step);
  const dots = (i: number, formula: (k: number) => boolean) => baseChar(elems[i]) === "…" && [beside(i, -1), beside(i, 1)].every((k) => sorts[k] !== "word" && !/^[.…]$/u.test(elems[k] ? baseChar(elems[k]) : "")) && [beside(i, -1), beside(i, 1)].some(formula);
  const math = sorts.map((s, i) => s === "math" || known.includes(i) || dots(i, (k) => /^(math|letter)$/u.test(sorts[k])) || (!greek && s === "letter" && /[Γ-Ωα-ω]/u.test(baseChar(elems[i])) && gap(i) > 0.15 && gap(i + 1) > 0.15));
  const binds = (i: number) => math[i] && (kinds[i] === "rel" || kinds[i] === "bin") && !hasScripts(elems[i]);

  const partner = new Map<number, number>();
  const open: number[] = [];
  elems.forEach((e, i) => {
    const char = baseChar(e);
    if (/^[([{⟨⌊⌈]$/u.test(char)) open.push(i);
    else if (/^[)\]}⟩⌋⌉]$/u.test(char) && open.length) {
      const from = open.pop()!;
      partner.set(from, i).set(i, from);
    }
  });
  const mod = (i: number) => baseChar(elems[i]) === "(" && i > 0 && math[i - 1] && baseChar(elems[i + 1] ?? elems[i]) === "mod" && gap(i) < 1.6;
  const inside = (from: number, to: number) => {
    if (mod(from)) return true;
    // Brackets of a math font, or right after a letter of a formula, may hold words: P(rain)
    const own = (sorts[from] === "math" && sorts[to] === "math") || (from > 0 && math[from - 1] && gap(from) < 0.2 && to - from < 5);
    const name = (k: number) => k + 1 < to && /^[([{]$/u.test(baseChar(elems[k + 1])) && gap(k + 1) < 0.06;
    // In |x⟩⟨x|, since |y⟩ the brackets in the middle look like a pair
    const between = (k: number) => baseChar(elems[from]) === "⟨" && gap(k) > 0.2 && gap(k + 1) > 0.2;
    for (let k = from + 1; k < to; k++) if ((sorts[k] === "word" && (!own || between(k)) && !name(k)) || (gap(k) > 0.85 && k > from + 1)) return false;
    return to > from + 1;
  };
  const include = (from: number, to: number) => {
    let changed = false;
    for (let k = from; k <= to; k++) {
      if (!math[k]) changed = true;
      math[k] = true;
    }
    return changed;
  };

  // Bold names around a sign: Ax = b
  const bold = (i: number) => elems[i]?.base?.alphabet === "bf" && baseChar(elems[i]).length < 4 && /^\p{L}+$/u.test(baseChar(elems[i]));
  for (let i = 1; i + 1 < elems.length; i++) {
    if ((sorts[i] === "operator" || kinds[i] === "rel") && baseChar(elems[i]) !== ":" && bold(i - 1) && bold(i + 1) && Math.abs(gap(i) - gap(i + 1)) < 0.05 && gap(i) < 0.5) include(i - 1, i + 1);
  }
  // Everything below grows from what is known to be math
  for (let changed = math.includes(true), round = 0; changed; round++) {
    // Real lines take 14 rounds at most. One that takes many more is made up
    if (round > 50) return math.fill(false);
    changed = false;
    for (let i = 0; i < elems.length; i++) {
      const to = partner.get(i);
      if (to !== undefined && to > i && math[i] && !math[i - 1] && i > 0 && gap(i) < (elems[i].base!.centred ? 0.19 : 0.06) && ["word", "function"].includes(sorts[i - 1]) && elems[i - 1].base!.alphabet === "rm" && math.slice(i, to).every(Boolean)) {
        changed = include(i - 1, to) || changed;
      }
      if (to !== undefined && to > i && inside(i, to) && !(math[i] && math[to] && math.slice(i, to).every(Boolean))) {
        const some = math.slice(i, to + 1).some(Boolean);
        const before = i > 0 && math[i - 1] && (gap(i) < 0.2 || binds(i - 1));
        const after = to + 1 < elems.length && math[to + 1] && (gap(to + 1) < 0.12 || binds(to + 1));
        const name = i > 0 && some && gap(i) < (hasScripts(elems[i - 1]) ? 0.09 : 0.06) && (sorts[i - 1] === "word" || sorts[i - 1] === "function");
        const pair = elems.slice(i + 1, to).some((e, k) => math[i + 1 + k] && baseChar(e) === ",");
        if (mod(i) || math[i] || math[to] || before || after || name || (some && pair && math[i + 1] && math[to - 1])) {
          changed = include(name ? i - 1 : i, to) || changed;
        }
      }
      if (math[i]) continue;
      const left = i > 0 && math[i - 1];
      const right = i + 1 < elems.length && math[i + 1];
      const near = (limit: number) => (left && (gap(i) < limit || (binds(i - 1) && gap(i) < 0.6))) || (right && (gap(i + 1) < limit || (binds(i + 1) && gap(i + 1) < 0.6)));
      const free = (k: number) => k >= 0 && k < elems.length && sorts[k] !== "word" && sorts[k] !== "other" && !(sorts[k] === "close" && k > i) && !(sorts[k] === "open" && k < i);
      let yes = false;
      switch (sorts[i]) {
        case "number":
          yes = near(0.2);
          break;
        case "letter":
          // "a C¹ function": a word space away, these are words
          yes = near(/^[aAI]$/u.test(baseChar(elems[i])) && !elems[i].base!.math ? 0.12 : 0.27);
          break;
        case "function":
          yes = (right && gap(i + 1) < 0.27) || (left && binds(i - 1) && gap(i) < 0.6) || (left && gap(i) < 0.2);
          break;
        case "operator":
          // The space around a relation grows with the spaces of a line of text, on both sides alike
          yes = left && right && kinds[i] === "rel" && baseChar(elems[i]) !== ":" && gap(i) < 1.2 && Math.abs(gap(i) - gap(i + 1)) < (elems[i + 1].base?.tex ? 0.25 : 0.12);
          yes ||= (left && gap(i) < 0.6 && ((free(i + 1) && gap(i + 1) < 0.6) || i + 1 === elems.length)) || (right && gap(i + 1) < 0.6 && ((free(i - 1) && gap(i) < 0.6) || i === 0));
          // After a colon of the text comes a space, and in formulas only a map is written that way
          if (baseChar(elems[i]) === ":" && gap(i) < 0.1 && gap(i + 1) > 0.15 && !elems.slice(i + 1, i + 12).some((e, k) => math[i + 1 + k] && /^[→↦⟶⟼↪⇉]$/u.test(baseChar(e)))) yes = false;
          if (baseChar(elems[i]) === ":" && !(right && sorts[i + 1] === "math") && baseChar(elems[i + 1] ?? elems[i]) !== "=") yes = false;
          // f: [a, b] → R
          if (baseChar(elems[i]) === ":" && left && right && partner.has(i + 1) && baseChar(elems[partner.get(i + 1)! + 1] ?? elems[i]) === "→") yes = true;
          break;
        case "word":
          // "e.g. = Var" is a name only when an argument follows, which the bracket rule takes care of
          // Units: 5 m s⁻², 1 μF. And names after a relation: x = Re z
          yes = (left && right && !SHORT_WORDS.has(baseChar(elems[i])) && /\d$/u.test(baseChar(elems[i - 1])) && gap(i) < 0.5 && gap(i + 1) < 0.25 && elems[i + 1].base?.alphabet === "rm" && baseChar(elems[i]).length < 4) ||
            (left && baseChar(elems[i - 1]) === "μ" && gap(i) < 0.06 && baseChar(elems[i]).length < 3);
          // Bold letters of a formula stand together like a word: zᵀBz
          yes ||= bold(i) && near(0.2);
          // A name with a thin space on both sides, before a tall bracket: ½ Tr [ … ]
          yes ||= left && right && elems[i + 1].base!.centred && /^[([{]$/u.test(baseChar(elems[i + 1])) && gap(i) < 0.22 && gap(i + 1) < 0.22 && !SHORT_WORDS.has(baseChar(elems[i]));
          if (right && i > 0 && (i === 1 || math[i - 2]) && kinds[i - 1] === "rel" && gap(i) < 0.6 && gap(i - 1) < 0.6 && gap(i + 1) > 0.1 && gap(i + 1) < 0.22) yes = math[i - 1] = true;
          break;
        case "other":
          yes = dots(i, (k) => math[k]) || (/^[!'%]$/u.test(baseChar(elems[i])) && left && gap(i) < 0.05) || (baseChar(elems[i]) === "#" && right && gap(i + 1) < 0.1) || (baseChar(elems[i]) === "/" && left && gap(i) < 0.1 && gap(i + 1) < 0.1 && free(i + 1));
          break;
      }
      if (yes) changed = math[i] = true;
    }
  }
  return math;
}

/** Brackets around a formula that is broken at an operation, with one of them on each line. */
function bridge(above: Line, below: Line) {
  const lone = ({ elems }: Line, own: RegExp, other: RegExp, order: number[]) => {
    let depth = 0;
    for (const i of order) {
      if (other.test(baseChar(elems[i]))) depth++;
      if (own.test(baseChar(elems[i])) && depth-- === 0) return i;
    }
    return -1;
  };
  const [n, m] = [above.elems.length, below.elems.length];
  if (!["rel", "bin", "punct"].includes(above.elems[n - 1].base?.kind ?? "")) return;
  const open = lone(above, /^[([{]$/u, /^[)\]}]$/u, Array.from({ length: n }, (_, i) => n - 1 - i));
  const close = lone(below, /^[)\]}]$/u, /^[([{]$/u, Array.from({ length: m }, (_, i) => i));
  if (open < 0 || close < 0 || !above.math.slice(open + 1).every(Boolean) || !below.math.slice(0, close).every(Boolean)) return;
  above.math = mathOf(above.elems, above.size, [open]);
  below.math = mathOf(below.elems, below.size, [close]);
}

/**
 * Lines of text keep their distance. Where two of them lie on each other, or a few small letters float
 * right above or below a formula, a structure was not understood, and nothing around it can be trusted.
 */
function findClashes(lines: Line[]) {
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const [a, b] = [lines[i], lines[j]];
      const size = Math.max(a.size, b.size);
      if (a.y - b.y > 5 * size) break;
      const small = [a, b].some((l) => l.size < 0.86 * size && !l.words && l.elems.length < 12);
      const least = (small ? 0.35 : -0.15) * size;
      if (a.bottom - b.top > least) continue;
      for (const p of a.elems) {
        for (const q of b.elems) {
          if (!p.base || !q.base || p.x0 - q.x1 > 0.3 * size || q.x0 - p.x1 > 0.3 * size) continue;
          const apart = p.base.bottom - q.base.top;
          if (apart > least) continue;
          a.clashes.push([p.x0, p.x1]);
          b.clashes.push([q.x0, q.x1]);
        }
      }
    }
  }
}

type Line = { elems: Elem[]; size: number; x0: number; x1: number; top: number; bottom: number; y: number; math: boolean[]; words: number; clashes: Array<[number, number]> };
type Placed = { x0: number; x1: number; top: number; bottom: number; size?: number };
type Display = { line: Line; elems: Elem[]; tag: string; glyphs: Glyph[] };

/** Add to one of the lists of a map. */
function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Boxes that touch or continue each other form a line. */
function linesOf(boxes: readonly Box[], slack: number): Box[][] {
  const parent = boxes.map((_, i) => i);
  const find = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const order = boxes.map((box, i) => ({ box, i })).sort((a, b) => b.box.y - a.box.y);
  const large = most(boxes, "size");
  let up = 0;
  for (const { top, y } of boxes) up = Math.max(up, top - y);
  order.forEach(({ box: a, i }, p) => {
    // Nothing further down reaches up to this one
    const reach = 1.6 * large + slack + Math.max(up, a.y - a.bottom);
    for (let q = p + 1; q < order.length; q++) {
      const { box: b, i: j } = order[q];
      const size = a.size > b.size ? a.size : b.size;
      if (a.y - b.y > reach) break;
      if (a.y - b.y > 40 && a.y - b.y > 1.6 * size + (a.centred ? (a.top - a.bottom) / 2 : 0) + (b.centred ? (b.top - b.bottom) / 2 : 0)) break;
      // Nothing is linked over more than this
      if (a.x0 - b.x1 > 3 * size || b.x0 - a.x1 > 3 * size) continue;
      if (find(i) !== find(j) && linked(a, b, slack)) parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, Box[]>();
  boxes.forEach((b, i) => push(groups, find(i), b));
  // A long exponent keeps two letters of a line far apart: what counts is where the whole parts end
  const parts = [...groups.values()].map((group) => {
    const flat = group.filter((b) => !b.centred);
    const size = Math.max(0, most((flat.length ? flat : group), "size"));
    // A fraction on its own has no baseline, but its line is 0.25 em above the one it stands on
    return { group, size, loose: flat.length ? 0 : 0.08 * size, y: flat.find((b) => b.size > 0.87 * size)?.y ?? group[0].y - 0.25 * size, x0: least(group, "x0"), x1: most(group, "x1") };
  });
  parts.sort((a, b) => a.x0 - b.x0);
  const out: typeof parts = [];
  for (const part of parts) {
    const before = out.find((p) => Math.abs(p.size - part.size) < 0.05 * p.size && Math.abs(p.y - part.y) < 0.04 * p.size + slack + p.loose + part.loose && part.x0 - p.x1 < 3 * p.size);
    if (before) Object.assign(before, { group: [...before.group, ...part.group], x1: Math.max(before.x1, part.x1) });
    else out.push(part);
  }
  return out.map((p) => p.group);
}

/** Scripts are at most three quarters of the size of their letter. Prose beside KaTeX's formulas is 0.83 of theirs. */
const SMALL = 0.8;

/** Scripts of something tall: a bracket, a fraction, an integral sign, which leans to the right. */
function beside(tall: Box, small: Box): boolean {
  const height = (tall.top - tall.bottom) / tall.size;
  if (height < (tall.centred ? 0.95 : 1.05) || small.size > (tall.centred ? 0.86 : SMALL) * Math.max(tall.size, 1) || small.x0 < tall.x0) return false;
  const gap = (small.x0 - tall.x1) / tall.size;
  const leans = /^[∫∬∭∮]$/u.test(tall.char);
  return gap < (leans ? 0.6 : 0.35) && gap > (leans ? -1 : -0.6) && small.y < tall.top + 0.1 * small.size && small.y > tall.bottom - 0.6 * small.size;
}

function linked(a: Box, b: Box, slack: number): boolean {
  const [l, r] = a.x0 <= b.x0 ? [a, b] : [b, a];
  const gap = r.x0 - l.x1;
  if (a.centred && b.centred) return Math.abs(a.y - b.y) < 0.1 * Math.max(a.size, b.size) + slack && gap < 2.5 * Math.max(a.size, b.size);
  if (a.centred !== b.centred) {
    const [c, p] = a.centred ? [a, b] : [b, a];
    const off = c.y - (p.y + 0.25 * p.size);
    if (beside(c, p)) return true;
    if (Math.abs(off) < 0.12 * p.size + slack && p.size > 0.85 * Math.min(c.size, p.size / 0.9) && gap < 2.5 * p.size && (p.size > 0.95 * c.size || gap < 0.5 * p.size)) return true;
    // A small fraction as a script
    return l === p && c.size < 0.85 * p.size && gap < 0.3 * p.size && off > -0.8 * p.size && off < 0.85 * p.size;
  }
  const [big, small] = a.size >= b.size ? [a, b] : [b, a];
  if (Math.abs(a.y - b.y) < 0.04 * big.size + slack && gap < 3 * big.size) return true;
  if (small.size > SMALL * big.size) return false;
  const off = (small.y - big.y) / big.size;
  const near = small.x0 - big.x1 < 0.4 * big.size && small.x0 > big.x0 - 0.1 * big.size && small.x0 - big.x1 > -0.6 * big.size;
  if (big.tex) return near && small.y < Math.max(big.top, big.y + 0.5 * big.size) + 0.1 * small.size && small.y > Math.min(big.bottom - 0.4 * small.size, big.y - 0.5 * big.size);
  if (beside(big, small)) return true;
  return near && off < (small.char === "′" ? 0.8 : 0.66) && off > -0.58;
}

/** Words of prose: words that aren't names of functions. */
const isProse = (e: Elem) => sortOf(e) === "word" && !e.base!.math;

export function findFormulas(ink: PageInk, layout: PageLayout, given: readonly GivenFormula[] = []): PageFormulas {
  const found: PageFormulas = { formulas: [], unsure: [], owner: new Map() };
  const runOf = runFinder(layout);

  const marked = new Map<number, GivenFormula>();
  for (const g of given) for (const mark of g.marks) marked.set(mark, g);
  const byGiven = new Map<GivenFormula, Glyph[]>();
  const blocks = new Map<number, Glyph[]>();
  const blockOf = joinBlocks(layout, ink);
  // What is drawn before the first text belongs to the first block
  let block = layout.blocks.length && blockOf(0);
  for (const glyph of ink.glyphs) {
    if (!glyph.size) continue;
    const exact = marked.get(glyph.mcid);
    if (exact) {
      push(byGiven, exact, glyph);
      continue;
    }
    const run = glyph.item < 0 ? undefined : runOf(glyph);
    if (run?.isBackground || run?.rotated || run?.vertical) continue;
    block = run ? blockOf(run.blockId) : block;
    push(blocks, block, glyph);
  }
  /** Formulas the PDF itself gave, and those in a line with hardly any words. */
  const exact = new Set<Formula>();
  const bare = new Set<Formula>();
  for (const [formula, glyphs] of byGiven) exact.add(add(formula.tex, formula.display ?? standsAlone(glyphs), glyphs, []));

  /** Formulas that were not understood, and whether they stand alone, outside a line of text. */
  const failed: Array<{ glyphs: Iterable<Placed>; alone: boolean }> = [];
  const all: Line[][] = [];
  /** Lines and drawings that no formula could explain. */
  const leftover = new Set<Shape>();
  const explained = new Set<Shape>();
  for (const glyphs of blocks.values()) {
    const em = most(glyphs, "size");
    const { x0, x1, top, bottom } = spread(glyphs);
    const shapes = ink.shapes.filter((s) => s.x1 > x0 - em && s.x0 < x1 + em && s.y1 > bottom - em && s.y0 < top + em);
    const reader = new Reader(glyphs, shapes);
    const lines = linesOf(reader.boxes, reader.slack).map((boxes): Line => {
      const elems = reader.row(boxes, false);
      const size = rowSize(elems);
      const math = mathOf(elems, size);
      return {
        elems, size, math, ...spread(boxes), x0: elems[0].x0, x1: most(elems, "x1"),
        y: elems.find((e) => e.base && !e.base.centred)?.base!.y ?? (elems[0].base?.y ?? 0) - 0.25 * size,
        words: elems.filter((e, i) => isProse(e) && !math[i]).length,
        clashes: [],
      };
    });
    lines.sort((a, b) => b.y - a.y);
    lines.slice(1).forEach((line, i) => bridge(lines[i], line));
    findClashes(lines);
    all.push(lines);
    for (const shape of shapes) if (!reader.shapes.includes(shape)) explained.add(shape);
    for (const shape of reader.shapes) if (shape.x1 - shape.x0 < ink.width * 0.9) leftover.add(shape);
  }
  // Blocks reach into each other a little, and only one of them understands a line
  for (const shape of explained) leftover.delete(shape);
  const every = all.flat();
  function columnOf(line: Line) {
    let best: Line | null = null;
    let near = Infinity;
    for (const other of every) {
      if (other === line || other.words < 3 || other.x1 < line.x0 || other.x0 > line.x1) continue;
      const d = Math.abs(other.y - line.y);
      if (d < near) [best, near] = [other, d];
    }
    if (!best) return null;
    const mates = all.find((lines) => lines.includes(best!))!.filter((l) => l.words >= 3);
    return { x0: least(mates, "x0"), x1: most(mates, "x1") };
  }

  /** Where the lines of the text end, when they end at the same place. */
  const ends = every.flatMap((l) => (l.words > 3 ? [l.x1] : []));
  const margins = ends.filter((x) => ends.filter((other) => Math.abs(other - x) < 0.6).length > 2);
  for (const lines of all) {
    let stack: Display[] = [];
    for (const line of lines) {
      const display = line.math.some(Boolean) ? displayOf(line, columnOf(line)) : null;
      if (display) {
        stack.push(display);
        continue;
      }
      flush(stack);
      stack = [];
      inline(line);
    }
    flush(stack);
  }
  distrust();
  return found;

  /** What touches a formula that was not understood may be a piece of it, and is not written either. */
  function distrust() {
    const placed = (glyphs: Iterable<Placed>, alone: boolean) => {
      const list = [...glyphs];
      return { alone, size: Math.max(...list.map((g) => g.size ?? 0)), ...spread(list) };
    };
    const open = failed.map((f) => placed(f.glyphs, f.alone));
    for (let bad = open.pop(); bad; bad = open.pop()) {
      for (const formula of [...found.formulas]) {
        if (exact.has(formula)) continue;
        const own = placed(formula.glyphs, formula.display || bare.has(formula));
        // Parts of a display can be far apart, but in a line of text the next formula is another one
        const [dx, dy] = (bad.alone && own.alone ? [3, 0.6] : [0.3, -0.05]).map((d) => d * Math.max(own.size, bad!.size));
        if (own.x0 > bad.x1 + dx || own.x1 < bad.x0 - dx || own.bottom > bad.top + dy || own.top < bad.bottom - dy) continue;
        found.formulas.splice(found.formulas.indexOf(formula), 1);
        for (const glyph of formula.glyphs) found.owner.delete(glyph);
        found.unsure.push({ reason: "beside a formula that was not understood", glyphs: [...formula.glyphs] });
        open.push(own);
      }
    }
  }

  /** Whether there is clearly more room above and below a line than between lines of text. */
  function setApart(line: Line): boolean {
    return !every.some((other) => {
      if (other === line || other.x1 < line.x0 || other.x0 > line.x1 || !other.words) return false;
      const room = other.y > line.y ? other.bottom - line.top : line.bottom - other.top;
      // Around something tall TeX leaves next to nothing, unless it is a display
      return room < (line.top - line.bottom > 1.7 * line.size ? 0.3 : 0.55) * line.size;
    });
  }

  /** Whether no other text shares the lines of a formula. Word's MathML does not say if it is a display. */
  function standsAlone(glyphs: Glyph[]): boolean {
    const own = new Set(glyphs);
    const size = most(glyphs, "size");
    const main = glyphs.filter((g) => g.size > 0.87 * size);
    const [x0, x1] = [least(glyphs, "x0") - 3 * size, most(glyphs, "x1") + 3 * size];
    return !ink.glyphs.some((g) => !own.has(g) && g.x1 > x0 && g.x0 < x1 && main.some((m) => Math.abs(m.y - g.y) < 0.2 * size));
  }

  /** The number of an equation, with its prime or index, or null when that can't be read. */
  function numberOf(inside: Elem[]): string | null {
    return inside.some(hasScripts) ? attempt(() => `$${(check(inside), write(inside))}$`, []) : inside.map(baseChar).join("");
  }

  /** The whole line as one display formula, or null when it is a line of text. */
  function displayOf(line: Line, column: { x0: number; x1: number } | null, numbered?: { tag: string; glyphs: Glyph[] }): Display | null {
    let { elems } = line;
    const { size } = line;
    if (isItem(elems, size)) return null;
    const kinds = kindsOf(elems);
    let tag = numbered?.tag ?? "";
    const last = elems.length - 1;
    // An equation number stands alone at the margin
    if (baseChar(elems[0]) === "(") {
      const to = elems.findIndex((e) => baseChar(e) === ")");
      const inner = elems.slice(1, to).map(baseChar).join("");
      // Close to the formula, it could also be a line of the text that begins with a reference
      const room = to > 0 && to < last ? elems[to + 1].x0 - elems[to].x1 : 0;
      if (room && /^[A-Z]?[\d.]+[a-z′']?$/u.test(inner) && !hasScripts(elems[to]) && (room > 1.5 * size || (room > 0.25 * size && inner.includes(".") && !elems.slice(to + 1).some(isProse) && setApart(line))) && (!column || Math.abs(line.x0 - column.x0) < 0.3 * size)) {
        const own = numberOf(elems.slice(1, to));
        if (!own) return null;
        elems = elems.slice(to + 1);
        return displayOf({ ...line, elems, math: line.math.slice(to + 1), x0: elems[0].x0 }, column, { tag: own, glyphs: line.elems.flatMap(glyphsOf) });
      }
    }
    if (baseChar(elems[last]) === ")") {
      let from = last;
      while (from > 0 && baseChar(elems[from]) !== "(") from--;
      const inner = elems.slice(from + 1, last).map(baseChar).join("");
      const apart = from > 0 ? elems[from].x0 - elems[from - 1].x1 : 0;
      if (/^[A-Z]?[\d.]+[a-z′']?$/u.test(inner) && (apart > 2 * size || (apart > 0.27 * size && margins.some((x) => Math.abs(line.x1 - x) < 0.3 * size)))) {
        const own = numberOf(elems.slice(from + 1, last));
        if (!own) return null;
        tag = own;
        elems = elems.slice(0, from);
      }
    }
    const x1 = most(elems, "x1");
    const gapAt = (i: number) => (i <= 0 || i >= elems.length ? Infinity : (elems[i].x0 - elems[i - 1].x1) / size);
    // Names of functions, words in brackets and words set far apart belong to the formula
    let depth = 0;
    const prose = elems.filter((e, i) => {
      if (/^[([{]$/u.test(baseChar(e))) depth++;
      if (/^[)\]}]$/u.test(baseChar(e))) depth--;
      if (!isProse(e) || line.math[i] || depth > 0) return false;
      if (/^[([{]$/u.test(baseChar(elems[i + 1] ?? e)) && gapAt(i + 1) < 0.2) return false;
      if (i > 0 && /\d$/u.test(baseChar(elems[i - 1])) && gapAt(i) < 0.5 && !(elems[i + 1] && isProse(elems[i + 1]))) return false;
      const alone = (from: number, step: number) => {
        let k = from;
        while (elems[k + step] && isProse(elems[k + step])) k += step;
        const next = kinds[k + step];
        return Math.abs(k - from) < 3 && (!next || next === "rel" || (step < 0 ? gapAt(k) : gapAt(k + 1)) > 0.7);
      };
      return !(alone(i, -1) && alone(i, 1));
    });
    // A row of a table has many parts, and most of them say nothing about how things relate
    const kindAt = (i: number) => (isProse(elems[i]) ? "word" : kinds[i]);
    const parts = elems.reduce<Array<Array<Kind | "word">>>((all, e, i) => (gapAt(i) > 0.9 && !(baseChar(e) === "(" && baseChar(elems[i + 1] ?? e) === "mod") ? [...all, [kindAt(i)]] : (all.at(-1)!.push(kindAt(i)), all)), []);
    const formulas = parts.filter((part) => !(part.length === 1 && part[0] === "word"));
    const signs = formulas.filter((part) => part.includes("rel"));
    if (parts.length > 3 && signs.length < formulas.length / 2 && !signs.some((part) => part.length === 1)) return null;
    if (parts.length > 2 && elems.every((e) => /^([\d.,]+|[−+±%()])$/u.test(baseChar(e)) && !hasScripts(e))) return null;
    const seeds = elems.filter((e) => sortOf(e) === "math" && !(STRAY.test(baseChar(e)) && !hasScripts(e)));
    if (!seeds.length) return null;
    // A line of text with formulas in it, no wider apart than other lines
    if (prose.length && !tag && !setApart(line)) return null;
    // The lines of a short paragraph don't show how wide the column is, but the page may
    const onPage = Math.abs((line.x0 + x1) / 2 - (ink.left + ink.width / 2)) < 0.02 * ink.width;
    // A display as wide as the column has no room beside it, but above and below
    const proseWidth = prose.reduce((sum, e) => sum + e.x1 - e.x0, 0);
    const quad = elems.some((_, i) => i > 0 && gapAt(i) > 0.9);
    const named = isProse(elems[0]) && !prose.includes(elems[0]) && /^[([{]$/u.test(baseChar(elems[1] ?? elems[0]));
    const filling = (line.math[0] || named) && elems.length > 4 && kinds.includes("rel") && (!prose.length || (quad && proseWidth < 0.3 * (x1 - line.x0))) && setApart(line);
    if (filling) {
      // Nothing more to ask
    } else if (!column) {
      if (prose.length || (line.words && !(onPage && x1 - line.x0 < 0.6 * ink.width))) return null;
    } else {
      const [left, right] = [line.x0 - column.x0, column.x1 - x1];
      // The last line of a paragraph that is set in, such as an item of a list
      const follows = every.some((o) => o.words > 1 && o.elems.slice(0, 3).some((e) => Math.abs(e.x0 - line.x0) < 0.2 * size) && o.y > line.y && o.y - line.y < 1.6 * size);
      if (follows && !tag) return null;
      // The words of a line of text can be far apart, but it starts with one, right at the margin
      if (!tag && left < 0.3 * size && isProse(elems[0]) && !line.math[0] && !named) return null;
      const centred = Math.abs(left - right) < 0.06 * (column.x1 - column.x0) + size || (onPage && left > 1.8 * size);
      if (tag ? left < 0.5 * size : left < 1.2 * size && !(x1 - line.x0 > 0.85 * (column.x1 - column.x0) && !prose.length && centred)) return null;
      if (prose.length && !tag && (!centred || left < 1.8 * size)) return null;
      if (!prose.length && !tag && !centred && left < 1.9 * size && right > 6 * size && elems.length < 3) return null;
    }
    // A heading with a symbol in it is still a heading
    if (prose.length > 2 && proseWidth > 0.55 * (x1 - line.x0)) return null;
    return { line: { ...line, x1 }, elems, tag, glyphs: numbered?.glyphs ?? line.elems.flatMap(glyphsOf) };
  }

  function flush(stack: Display[]) {
    while (stack.length) {
      let n = 1;
      while (n < stack.length && stack[n - 1].line.y - stack[n].line.y < 4.5 * stack[n].line.size) n++;
      const group = stack.splice(0, n);
      if (group.length > 1 && !group.some((d) => d.tag) ) {
        const tex = attempt(() => (group.forEach((d) => clear(d.line, d.elems)), together(group)), group.flatMap((d) => d.glyphs));
        if (tex) {
          const main = group[Math.floor(group.length / 2)];
          add(tex, true, group.flatMap((d) => d.glyphs), group.map((d) => d.elems), main.line);
          continue;
        }
      }
      for (const { elems, tag, glyphs, line } of group) {
        const tex = attempt(() => clear(line, elems) ?? check(elems) ?? balanced(elems) ?? write(elems), glyphs, true);
        if (tex) add(tex + (tag ? ` \\tag{${tag}}` : ""), true, glyphs, [elems], line);
      }
    }
  }

  /** Lines that are aligned with each other become one formula. */
  function together(group: Display[]): string | null {
    const size = group[0].line.size;
    const isRel = (e: Elem) => e.base?.kind === "rel";
    const firstRel = group.map(({ elems }) => elems.findIndex(isRel));
    const at = group.map(({ elems }, i) => (firstRel[i] < 0 ? null : elems[firstRel[i]].x0));
    group.forEach(({ elems }) => check(elems));
    if (at.every((x) => x !== null && Math.abs(x - at[0]!) < 0.12 * size + 0.8)) {
      const rows = group.map(({ elems }, i) => {
        const [left, right] = [elems.slice(0, firstRel[i]), elems.slice(firstRel[i])];
        return `${left.length ? `${write(left)} ` : ""}&${write(right)}`;
      });
      return `\\begin{aligned} ${texRows(rows)} \\end{aligned}`;
    }
    const step = group[0].line.y - group[1].line.y;
    if (step > 1.45 * size) return null;
    const boxes = group.flatMap((d) => d.elems);
    const spans = boxes.map((e) => [e.x0, e.x1]).sort((a, b) => a[0] - b[0]);
    const cuts: number[] = [];
    let end = spans[0][1];
    for (const [x0, x1] of spans) {
      if (x0 - end > 0.72 * size) cuts.push((x0 + end) / 2);
      end = Math.max(end, x1);
    }
    if (!cuts.length) return null;
    const cell = (elems: Elem[], c: number) => elems.filter((e) => cuts.filter((x) => x < (e.x0 + e.x1) / 2).length === c);
    // Two formulas that happen to follow each other leave holes
    if (group.some(({ elems }) => Array.from({ length: cuts.length + 1 }, (_, c) => cell(elems, c)).some((c) => !c.length))) return null;
    const rows = group.map(({ elems }) =>
      Array.from({ length: cuts.length + 1 }, (_, c) => write(cell(elems, c))).join(" & "),
    );
    return `\\begin{matrix} ${texRows(rows)} \\end{matrix}`;
  }

  function inline(line: Line) {
    const { elems, math, size } = line;
    if (!math.includes(true)) return;
    const kinds = elems.map((e) => e.base?.kind ?? "ord");
    for (let i = 0; i < elems.length; i++) {
      if (!math[i]) continue;
      let end = i + 1;
      while (end < elems.length && math[end]) {
        const gap = (elems[end].x0 - elems[end - 1].x1) / size;
        const bar = [end - 1, end].some((k) => /^[|∣‖∥]$/u.test(baseChar(elems[k])));
        // A number and its unit: 9 h⁻¹
        const unit = /\d$/u.test(baseChar(elems[end - 1])) && !hasScripts(elems[end - 1]) && elems[end].base?.alphabet === "rm" && isLetters(baseChar(elems[end]));
        const mod = [end, end - 1].some((k) => baseChar(elems[k]) === "mod" || (baseChar(elems[k]) === "(" && baseChar(elems[k + 1] ?? elems[k]) === "mod"));
        const loose = bar || mod || ["rel", "bin"].includes(kinds[end]) || ["rel", "bin", "punct"].includes(kinds[end - 1]);
        // A sign that stands apart from what comes before it, but not from what comes after: the next cell of a table
        if (kinds[end] === "bin" && gap > 0.5 && end + 1 < elems.length && elems[end + 1].x0 - elems[end].x1 < 0.12 * size) break;
        // What a sum or an integral is taken of stands a little further off
        if (gap > (loose ? 1.2 : unit ? 0.5 : kinds[end - 1] === "op" || kinds[end - 1] === "inner" ? 0.45 : hasScripts(elems[end - 1]) ? 0.35 : 0.29)) break;
        end++;
      }
      const part = elems.slice(i, end);
      i = end - 1;
      while (part.length && !part[0].base?.math && !part[0].base?.tex && /^[,.;:]$/u.test(baseChar(part[0]))) part.shift();
      while (part.length && !part.at(-1)!.base?.math && /^[,.;:]$/u.test(baseChar(part.at(-1)!))) part.pop();
      if (!part.length || part.every((e) => STRAY.test(baseChar(e)) && !hasScripts(e))) continue;
      const glyphs = part.flatMap(glyphsOf);
      // Only at the edge of a line can the other bracket be on the next one
      const edge = elems[0] === part[0] || elems.at(-1) === part.at(-1);
      const tex = attempt(() => clear(line, part) ?? check(part) ?? (edge ? null : balanced(part)) ?? write(part), glyphs, line.words < 3);
      if (!tex) continue;
      const formula = add(tex, false, glyphs, [part], { ...line, x0: part[0].x0, x1: most(part, "x1") });
      if (line.words < 3) bare.add(formula);
    }
  }

  /** Refuse a formula that lies on something else. */
  function clear(line: Line, elems: readonly Elem[]): null {
    const [x0, x1] = [elems[0].x0 - 0.5 * line.size, most(elems, "x1") + 0.5 * line.size];
    if (line.clashes.some(([from, to]) => from < x1 && to > x0)) throw new Unsure("pieces that lie on each other");
    return null;
  }

  /** Refuse a formula with a bracket that is never closed or never opened. In |x⟩ and ⟨x| a bar takes its place. */
  function balanced(elems: readonly Elem[]): null {
    let [depth, angles, bars] = [0, 0, 0];
    for (const e of elems) {
      const char = baseChar(e);
      if (/^[([{⌊⌈]$/u.test(char)) depth++;
      if (/^[)\]}⌋⌉]$/u.test(char)) depth--;
      if (/^[⟨⟩]$/u.test(char)) angles += char === "⟨" ? 1 : -1;
      if (/^[|∣]$/u.test(char)) bars++;
    }
    if (depth || Math.abs(angles) > bars) throw new Unsure("a bracket without its partner");
    return null;
  }

  /** Refuse a formula with something left over inside or around it. */
  function check(elems: readonly Elem[]): null {
    for (const e of elems) if (e.error || lostOf(e).length) throw new Unsure(e.error ?? "left over");
    const boxes = elems.flatMap((e) => (e.base ? [e.base] : []));
    const { top, bottom } = spread(boxes);
    const [x0, x1] = [least(elems, "x0"), most(elems, "x1")];
    for (const s of leftover) {
      // A line just as wide as something in the formula can lie further off than the lines of a table
      const over = s.rule && s.x0 > x0 - 1 && s.x1 < x1 + 1 ? 0.3 * most(boxes, "size") : 1;
      if (s.x0 < x1 && s.x1 > x0 && s.y0 < top + over && s.y1 > bottom - over) {
        failed.push({ glyphs: [{ x0: s.x0, x1: s.x1, top: s.y1, bottom: s.y0 }], alone: true });
        throw new Unsure("a line or drawing that was not understood");
      }
    }
    return null;
  }

  /** Null when a formula could not be read. What stands alone is remembered, unless it gets another try. */
  function attempt(make: () => string | null, glyphs: Glyph[], alone?: boolean): string | null {
    let tex: string | null = null;
    const reason = unclear(() => (tex = make()));
    if (reason && alone !== undefined) {
      found.unsure.push({ reason, glyphs });
      failed.push({ glyphs, alone });
    }
    return tex;
  }

  function add(tex: string, display: boolean, glyphs: Glyph[], rows: Elem[][], line?: { x0: number; x1: number; y: number; size: number }): Formula {
    const size = line?.size ?? most(glyphs, "size");
    const kinds = rows.length === 1 ? kindsOf(rows[0]) : [];
    const raw = rows.length === 1 ? rows[0].map((e) => e.base?.kind) : [];
    const formula: Formula = {
      tex: tex.trim(), display, glyphs: new Set(glyphs), rows, size,
      x0: line?.x0 ?? least(glyphs, "x0"),
      x1: line?.x1 ?? most(glyphs, "x1"),
      y: line?.y ?? glyphs[0].y,
      opens: ["rel", "bin"].includes(raw.at(-1) ?? "") || kinds.at(-1) === "punct",
      // A minus that touches its number is a sign, and starts a formula
      continues: raw[0] === "rel" || (raw[0] === "bin" && !(rows[0][1] && rows[0][1].x0 - rows[0][0].x1 < 0.12 * size)),
    };
    found.formulas.push(formula);
    for (const glyph of glyphs) found.owner.set(glyph, formula);
    return formula;
  }
}

/** The layout splits text for reading order, which cuts formulas up. Blocks that touch are one here, columns aren't. */
function joinBlocks(layout: PageLayout, ink: PageInk): (id: number) => number {
  const parent = layout.blocks.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (a: number, b: number) => (parent[find(a)] = find(b));
  const em: number[] = [];
  for (const run of layout.runs) em[run.blockId] = Math.max(em[run.blockId] ?? 0, run.rect.height * ink.height);
  // From top to bottom, so that each one meets only its neighbours
  const rects = layout.blocks
    .map(({ rect }, id) => ({ id, em: em[id] ?? 10, x0: rect.x * ink.width, x1: (rect.x + rect.width) * ink.width, y0: rect.y * ink.height, y1: (rect.y + rect.height) * ink.height }))
    .sort((a, b) => a.y0 - b.y0);
  rects.forEach((a, i) => {
    for (let k = i + 1; k < rects.length && rects[k].y0 - a.y1 < 0.3 * a.em; k++) {
      const b = rects[k];
      const size = Math.min(a.em, b.em);
      if (Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1) < 0.8 * size && b.y0 - Math.min(a.y1, b.y1) < 0.3 * size) unite(a.id, b.id);
    }
  });
  // Everything between two tall brackets of the same height belongs together, however wide the gaps of a matrix are
  const tall = [
    ...ink.glyphs.filter((g) => /^[()[\]{}|‖⟨⟩⎛⎜⎝⎞⎟⎠⎡⎢⎣⎤⎥⎦⎧⎨⎩⎫⎬⎭⎪]$/u.test(g.char) && (g.centred || g.top - g.bottom > 1.3 * g.size)).map((g) => ({ char: g.char, x0: g.x0, x1: g.x1, top: g.top, bottom: g.bottom, size: g.size })),
    ...ink.shapes.filter((s) => /^[()[\]|]$/u.test(DRAWN[s.start] ?? "")).map((s) => ({ char: DRAWN[s.start], x0: s.x0, x1: s.x1, top: s.y1, bottom: s.y0, size: 10 })),
  ].sort((a, b) => a.x0 - b.x0);
  const at = layout.runs.filter((run) => run.text.trim()).map(({ blockId, rect: r }) => ({
    blockId, x0: ink.left + r.x * ink.width, x1: ink.left + (r.x + r.width) * ink.width,
    y0: ink.bottom + (1 - r.y - r.height) * ink.height, y1: ink.bottom + (1 - r.y) * ink.height,
  })).sort((a, b) => a.y0 - b.y0);
  tall.forEach((open, i) => {
    if (/^[)\]}⟩⎞⎟⎠⎤⎥⎦⎫⎬⎭]$/u.test(open.char)) return;
    const close = tall.slice(i + 1).find((c) => !/^[([{⟨⎛⎜⎝⎡⎢⎣⎧⎨⎩]$/u.test(c.char) && c.x0 > open.x1 - 0.1 && Math.abs(c.top - open.top) < 0.3 * open.size && Math.abs(c.bottom - open.bottom) < 0.3 * open.size);
    if (!close) return;
    const inside = at.flatMap((p) => (p.x1 > open.x0 && p.x0 < close.x1 && Math.min(p.y1, open.top) - Math.max(p.y0, open.bottom) > 0.6 * (p.y1 - p.y0) ? [p.blockId] : []));
    for (const k of inside) unite(k, inside[0]);
  });
  // So does what stands right over and right under the line of a fraction
  for (const s of ink.shapes) {
    if (!s.rule) continue;
    const near = at.filter((p) => (p.x0 + p.x1) / 2 > s.x0 && (p.x0 + p.x1) / 2 < s.x1 && p.y0 < s.y1 + 0.5 * (p.y1 - p.y0) && p.y1 > s.y0 - 0.5 * (p.y1 - p.y0));
    const [over, under] = [near.filter((p) => p.y0 + p.y1 > 2 * s.y1), near.filter((p) => p.y0 + p.y1 < 2 * s.y0)];
    // A line that long is one of a table, unless something stands right in the middle of it
    const long = s.x1 - s.x0 > 0.4 * ink.width && ![over, under].some((side) => side.length > 0 && Math.abs(least(side, "x0") + most(side, "x1") - s.x0 - s.x1) < 2 && most(side, "x1") - least(side, "x0") < 0.5 * (s.x1 - s.x0));
    if (over.length && under.length && !long) for (const p of near) unite(p.blockId, near[0].blockId);
  }
  // So do small letters that touch a large one
  at.forEach((a, i) => {
    for (let k = i + 1; k < at.length && at[k].y0 < a.y1; k++) {
      const b = at[k];
      if (a.blockId === b.blockId) continue;
      const [p, q] = a.y1 - a.y0 < b.y1 - b.y0 ? [a, b] : [b, a];
      const [small, large] = [p.y1 - p.y0, q.y1 - q.y0];
      if (small > 0.87 * large || p.x0 - q.x1 > 0.15 * large || p.x0 - q.x1 < -0.1 * large) continue;
      if (Math.min(p.y1, q.y1) - b.y0 > 0.3 * small) unite(p.blockId, q.blockId);
    }
  });
  // So do an operator, what stands beside it and its limits
  for (const op of ink.glyphs) {
    if (!op.centred || !/^[∑∏∐⋃⋂⨄⋀⋁⨆⨀⨁⨂∫∬∭∮]$/u.test(op.char)) continue;
    const mid = (op.top + op.bottom) / 2;
    const own = at.flatMap((p) => {
      const beside = p.y0 < mid && p.y1 > mid && p.x0 < op.x1 + 0.5 * op.size && p.x1 > op.x0 - 0.5 * op.size;
      const limit = p.y1 - p.y0 < 0.87 * op.size && p.x0 < op.x1 && p.x1 > op.x0 && p.y0 < op.top + 0.4 * op.size && p.y1 > op.bottom - 0.4 * op.size;
      return beside || limit ? [p.blockId] : [];
    });
    const home = layout.runs.find((run) => run.itemIndex === op.item)?.blockId;
    for (const k of home === undefined ? own : [...own, home]) unite(k, own[0] ?? k);
  }
  return (id) => (id >= 0 && id < parent.length ? find(id) : id);
}

function runFinder(layout: PageLayout) {
  const byItem = new Map<number, PageLayout["runs"]>();
  for (const run of layout.runs) push(byItem, run.itemIndex, run);
  return ({ item, offset }: Pick<Glyph, "item" | "offset">) => byItem.get(item)?.find((run) => offset >= run.sourceOffset && offset < run.sourceOffset + run.text.length);
}

/** The LaTeX of the selected part of a row, when whole symbols and structures were selected. */
function partOf(elems: readonly Elem[], chosen: (g: Glyph) => boolean): string | null {
  const share = elems.map((e) => {
    const glyphs = glyphsOf(e).filter((g) => g.item >= 0);
    const n = glyphs.filter(chosen).length;
    return !glyphs.length ? null : n === 0 ? 0 : n === glyphs.length ? 1 : 0.5;
  });
  const first = share.findIndex((s) => s);
  let last = share.length - 1;
  while (last >= 0 && !share[last]) last--;
  if (first < 0) return null;
  const middle = share.slice(first, last + 1);
  if (middle.every((s) => s === 1 || s === null)) return write(elems.slice(first, last + 1));
  if (first !== last) return null;
  const e = elems[first];
  const rows = [...(e.base?.rows ?? []), e.sub, e.sup, ...(e.base && !e.base.tex && (e.sub.length || e.sup.length) ? [[{ ...e, sub: [], sup: [] }]] : [])];
  const hit = rows.filter((row) => row.some((r) => glyphsOf(r).some(chosen)));
  // The sign of a root and the brackets of a matrix are in none of the rows, and have no LaTeX of their own
  return hit.length === 1 && placesOf(hit[0], chosen) === placesOf([e], chosen) ? partOf(hit[0], chosen) : null;
}

/** How many characters of the page were selected in these elements. */
const placesOf = (elems: readonly Elem[], chosen: (g: Glyph) => boolean) => new Set(elems.flatMap(glyphsOf).filter((g) => g.item >= 0 && chosen(g)).map((g) => g.at)).size;

/** Formulas stand in the text as private characters until it is joined. A document can have some of its own, for its icons. */
const HOLD = 0xf0000;
const HOLD_RE = /[\u{F0000}-\u{FFFFD}]/gu;

export type Copier = (range: PageTextRange, options: ExtractTextOptions) => string | null;
/** The page that was laid out last for a copy. One is enough: a selection changes on one page at a time. */
export type LaidOut = { by?: Copier; list: Formula[]; page: PageLayout; texts: Array<{ text: string; at: number }>; held: Map<string, Formula> };

/** An element without what only the reader needed to know about its glyphs, which is most of the memory of a page. */
const slim = (e: Elem): Elem => ({
  ...e,
  base: e.base && { ...e.base, glyphs: e.base.glyphs.map(({ item, at, length }) => ({ item, at, length }) as Glyph), rows: e.base.rows?.map((row) => row.map(slim)) },
  sub: e.sub.map(slim),
  sup: e.sup.map(slim),
});

/**
 * Gets a page ready to be copied, and keeps only what that takes. The copier gives the selected text
 * with its formulas as LaTeX, or null when it has none.
 */
export function copierOf(layout: PageLayout, ink: PageInk, found: PageFormulas, last: LaidOut): Copier {
  const { left, bottom, width, height } = ink;
  const px = (x: number) => (x - left) / width;
  // Every character of the page has a number: that of the first one of its run, and its place in the run
  const starts: number[] = [];
  let length = 0;
  for (const run of layout.runs) length = starts.push(length) && length + run.text.length;
  const runOf = runFinder(layout);
  const kept = new Map(found.formulas.map((f) => [f, { ...f, glyphs: new Set<Glyph>() }]));
  const theirs = new Set(layout.runs.flatMap(({ text }) => text.match(HOLD_RE) ?? []));
  /** Symbols whose characters in the PDF say nothing, such as TeX's bullet. */
  const better = new Map<number, string>();
  /** Dollars, which would open a formula. */
  const dollars: number[] = [];
  /** The glyphs of the runs that formulas stand in. */
  const cut = new Map<number, Array<{ from: number; to: number; x0: number; x1: number; owner?: Formula }>>();
  for (const g of found.owner.keys()) {
    const run = runOf(g);
    if (run) cut.set(run.runIndex, []);
  }
  /** How high the run of a formula is: like the text around it, or like its letters. */
  const lines = new Map<Formula, { run: number; y: number; height: number }>();
  for (const g of ink.glyphs) {
    const run = runOf(g);
    if (!run) continue;
    const { runIndex, rect } = run;
    const from = g.offset - run.sourceOffset;
    const owner = kept.get(found.owner.get(g)!);
    g.at = starts[runIndex] + from;
    cut.get(runIndex)?.push({ from, to: from + Math.max(1, g.length), x0: g.x0, x1: g.x1, owner });
    if (owner) {
      const { size, y } = owner;
      if (!g.centred && Math.abs(g.size - size) < 0.1 * size && Math.abs(g.y - y) < 0.1 * size && !(lines.get(owner)!?.run > runIndex)) lines.set(owner, { run: runIndex, y: rect.y, height: rect.height });
    } else if (g.char) {
      const text = run.text.slice(from, from + g.length);
      // PDF.js takes the code of a sign without a name for a character
      const coded = g.font.codes === "OMS" && /^[!-~]$/u.test(text) && !/^[|*]$/u.test(text) && /^[^\p{ASCII}\p{M}]$/u.test(g.char);
      if (coded || (/^[\p{Cc}\p{Co}]$/u.test(text) && text !== g.char)) {
        better.set(g.at, g.char === "∙" ? "•" : g.char);
        // The other half of a private character far up in Unicode
        if (text.length > 1) better.set(g.at + 1, "");
      } else if (text === "$") dollars.push(g.at);
    }
  }
  const formulas = [...kept].map(([{ glyphs, rows }, formula]) => {
    const { x0, x1, y, size } = formula;
    const line = lines.get(formula) ?? { y: 1 - (y + 0.75 * size - bottom) / height, height: size / height };
    const rect = { x: px(x0), y: line.y, width: Math.max(1e-3, (x1 - x0) / width), height: line.height };
    // Only now all glyphs know their place
    formula.rows = rows.map((row) => row.map(slim));
    return { formula, rect, own: [...glyphs].flatMap(({ item, at, length }) => (item >= 0 ? [{ at, length }] : [])) };
  });

  /** The page laid out with these formulas as single runs, so that prose around them reads as usual. */
  function layOut(wanted: ReadonlyMap<Formula, string>): Omit<LaidOut, "by" | "list"> {
    const raw: RawPositionedRun[] = [];
    for (const [i, run] of layout.runs.entries()) {
      const { itemIndex, sourceOffset, text, hasEOL, rect, angle, rtl, hanging, font } = run;
      const common = { itemIndex, angle, rtl, hanging, font };
      const spans = cut.get(i) ?? [];
      const taken = spans.filter((g) => g.owner && wanted.has(g.owner)).sort((a, b) => a.from - b.from);
      if (!taken.length) {
        raw.push({ ...common, sourceOffset, text, hasEOL, rect });
        continue;
      }
      let at = 0;
      const keep = (to: number) => {
        const piece = text.slice(at, to);
        const inside = spans.filter((g) => g.from >= at && g.from < to);
        if (piece.trim() && inside.length) {
          const [x0, x1] = [px(least(inside, "x0")), px(most(inside, "x1"))];
          raw.push({ ...common, sourceOffset: sourceOffset + at, text: piece, hasEOL: hasEOL && to === text.length, rect: { ...rect, x: x0, width: Math.max(1e-4, x1 - x0) } });
        }
      };
      for (const g of taken) {
        if (g.from > at) keep(g.from);
        at = Math.max(at, g.to);
      }
      if (at < text.length) keep(text.length);
    }
    const held: LaidOut["held"] = new Map();
    let code = HOLD;
    for (const { formula, rect } of formulas) {
      if (!wanted.has(formula)) continue;
      while (theirs.has(String.fromCodePoint(code))) code++;
      const text = String.fromCodePoint(code++);
      held.set(text, formula);
      raw.push({ itemIndex: -held.size, text, rect });
    }
    const page = buildPageLayout(layout.page, raw, undefined, { mainRotation: layout.mainRotation, viewportSize: layout.viewportSize });
    const runOf = runFinder(layout);
    const texts = page.runs.map(({ text, itemIndex: item, sourceOffset: offset }) => {
      const own = runOf({ item, offset });
      return { text, at: own ? starts[own.runIndex] + offset - own.sourceOffset : -1 };
    });
    return { page, texts, held };
  }

  const copy: Copier = ({ startRun, startOffset, endRun, endOffset }, options) => {
    const picked: Array<[number, number]> = [];
    forEachRunSlice(layout, startRun, startOffset, endRun, endOffset, ({ runIndex }, start, end) => {
      const [from, to] = [starts[runIndex] + start, starts[runIndex] + end];
      const before = picked.at(-1);
      if (before?.[1] === from) before[1] = to;
      else picked.push([from, to]);
    });
    const holds = (at: number) => picked.some(([from, to]) => at >= from && at < to);
    /** One glyph can stand for several letters, as in "fi". */
    const chosen = ({ at, length }: Pick<Glyph, "at" | "length">) => holds(at) && (length < 2 || holds(at + length - 1));
    const cutUp = (g: Pick<Glyph, "at" | "length">) => !chosen(g) && Array.from({ length: g.length }, (_, i) => g.at + i).some(holds);

    const wanted = new Map<Formula, string>();
    for (const { formula, own } of formulas) {
      const n = own.filter(chosen).length;
      if (!n || own.some(cutUp)) continue;
      let tex: string | null = formula.tex;
      if (n < own.length) {
        const rows = formula.rows.filter((row) => row.some((e) => glyphsOf(e).some(chosen)));
        tex = null;
        // The number of an equation is in none of its rows
        if (rows.length === 1 && placesOf(rows[0], chosen) === new Set(own.filter(chosen).map((g) => g.at)).size) unclear(() => (tex = partOf(rows[0], chosen)));
      }
      if (tex) wanted.set(formula, tex);
    }
    const swaps = new Map([...better].filter(([at]) => holds(at)));
    if (wanted.size) for (const at of dollars) if (holds(at)) swaps.set(at, "\\$");
    if (!wanted.size && !swaps.size) return null;

    const list = [...wanted.keys()];
    // While a selection grows over prose, its formulas stay the same
    if (last.by !== copy || last.list.length !== list.length || last.list.some((f, i) => f !== list[i])) Object.assign(last, { by: copy, list, ...layOut(wanted) });
    const { page, texts, held } = last;
    page.runs.forEach((run, i) => {
      const { text, at } = texts[i];
      if (at < 0) return;
      if (swaps.size) run.text = text.split("").map((ch, k) => (holds(at + k) ? (swaps.get(at + k) ?? ch) : "")).join("");
      else run.text = picked.map(([from, to]) => text.slice(Math.max(0, from - at), Math.max(0, to - at))).join("");
    });
    const end = page.runs.length - 1;
    return place(extractSliceText(page, 0, 0, end, page.runs[end].text.length, options).text, held, wanted);
  };
  return copy;
}

/** Put the LaTeX where its placeholders are. A formula broken over two lines becomes one again. */
function place(text: string, held: ReadonlyMap<string, Formula>, wanted: ReadonlyMap<Formula, string>): string {
  const at = (ch: string) => held.get(ch);
  const joined = new Map<Formula, string>(wanted);
  /** The line that a joined formula starts on. */
  const lines = new Map([...held.values()].map((f) => [f, f.y]));
  let out = text;
  for (;;) {
    const pair = [...out.matchAll(/([\u{F0000}-\u{FFFFD}]) (?=([\u{F0000}-\u{FFFFD}]))/gu)].find((m) => {
      const [a, b] = [at(m[1]), at(m[2])];
      return a && b && !a.display && !b.display && (a.opens || b.continues) && lines.get(b)! < lines.get(a)! - 0.5 * a.size;
    });
    if (!pair) break;
    const [a, b] = [at(pair[1])!, at(pair[2])!];
    joined.set(b, join(`${joined.get(a)} `, joined.get(b)!));
    lines.set(b, Math.max(lines.get(a)!, lines.get(b)!));
    out = out.slice(0, pair.index) + out.slice(pair.index + pair[0].length);
  }
  return out
    .replace(/\s*([\u{F0000}-\u{FFFFD}])\s*/gu, (whole, ch: string) => (at(ch)?.display ? `\n\n${ch}\n\n` : whole))
    .replace(HOLD_RE, (ch) => {
      const formula = at(ch);
      const mark = formula?.display ? "$$" : "$";
      return formula ? mark + joined.get(formula) + mark : ch;
    })
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
