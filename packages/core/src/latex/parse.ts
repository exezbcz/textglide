/**
 * Finds the structure of formulas from where things stand: fractions, roots, limits, brackets with
 * rows, accents and scripts. Whatever is not clear is marked as an error instead of being guessed.
 */
import type { Glyph, Shape } from "./glyphs.ts";
import { lean, least, most, option, root, rowSize, symbolOf, texRows, unclear, Unsure, write, type Box, type Elem, type Kind } from "./write.ts";

const BIG = /^[∑∏∐⋃⋂⨄⋀⋁⨆⨀⨁⨂∫∬∭∮]$/u;
const FENCE = /^[()[\]{}⟨⟩⌊⌋⌈⌉|‖∣∥]$/u;
const OPENING = /^[([{⟨⌊⌈|‖∣∥]$/u;
const CLOSING = /^[)\]}⟩⌋⌉|‖∣∥]$/u;

const kindOf = (char: string): Kind => symbolOf(char)?.kind ?? "ord";
const middle = (b: { x0: number; x1: number }) => (b.x0 + b.x1) / 2;
type Area = { x0: number; x1: number; top: number; bottom: number };
/** The area that all of them take up together. */
export function spread(boxes: Iterable<Area>): Area {
  let [x0, x1, top, bottom] = [Infinity, -Infinity, -Infinity, Infinity];
  for (const b of boxes) {
    if (b.x0 < x0) x0 = b.x0;
    if (b.x1 > x1) x1 = b.x1;
    if (b.top > top) top = b.top;
    if (b.bottom < bottom) bottom = b.bottom;
  }
  return { x0, x1, top, bottom };
}

const UNKNOWN = "unknown glyph";
function boxOf(glyph: Glyph): Box {
  const { char, alphabet, x0, x1, y, size, top, bottom, centred, spaced } = glyph;
  return {
    char, alphabet, kind: kindOf(char), x0, x1, y: centred ? (top + bottom) / 2 : y, centred, size, top, bottom,
    glyphs: [glyph], math: glyph.font.math, spaced, error: char && !glyph.unknown ? undefined : UNKNOWN,
  };
}

function merge(boxes: readonly Box[], change: Partial<Box>): Box {
  const sized = boxes.reduce((a, b) => (b.size > a.size ? b : a));
  return {
    ...sized,
    ...spread(boxes),
    glyphs: boxes.flatMap((b) => b.glyphs),
    math: boxes.some((b) => b.math),
    spaced: boxes[0].spaced,
    error: boxes.find((b) => b.error)?.error,
    ...change,
  };
}

/** Symbols TeX prints as several overlapping glyphs. */
const OVERLAID: Record<string, string> = {
  "=⇒": "⟹", "⇐=": "⟸", "−→": "⟶", "←−": "⟵", "←→": "⟷", "⇐⇒": "⟺", "↦→": "↦", "↦−": "↦−", "↦−→": "⟼", "↦⟶": "⟼",
  "↪→": "↪", "←↩": "↩", "∣=": "⊨", "|=": "⊨", "∈/": "∉", "/∈": "∉", "∫∫": "∬", "∬∫": "∭", "∼=": "≅", "≃−": "≅", "=\ue020": "≠", "\ue020=": "≠",
};

/** Letters that can stand in a word. Greek ones are symbols. */
const wordy = (char: string) => /^[a-zA-Z]+$/.test(char) || (/^\p{L}+$/u.test(char) && !/[Γ-ω]/u.test(char));

/** Letters into words, digits into numbers, and overprinted parts into one symbol. */
export function atoms(glyphs: readonly Glyph[]): Box[] {
  const out: Box[] = [];
  for (const [i, glyph] of glyphs.entries()) {
    if (!glyph.size) continue;
    const last = out.at(-1);
    const before = last?.glyphs.at(-1);
    if (last && before!.font === glyph.font && last.alphabet === glyph.alphabet && (!glyph.font.math || /^(rm|bf|sf|tt)$/.test(glyph.alphabet)) && !glyph.spaced) {
      // Most letters just go on with their word
      const y = glyph.centred ? (glyph.top + glyph.bottom) / 2 : glyph.y;
      const gap = (glyph.x0 - last.x1) / glyph.size;
      if (gap > -0.2 && gap < 0.13 && Math.abs(last.y - y) < 0.02 * glyph.size + 0.02 && Math.abs(last.size - glyph.size) < 0.02 * glyph.size && wordy(glyph.char) && wordy(last.char)) {
        if (glyph.size > last.size) Object.assign(last, { y, size: glyph.size, centred: glyph.centred });
        last.x0 = Math.min(last.x0, glyph.x0);
        last.x1 = Math.max(last.x1, glyph.x1);
        last.top = Math.max(last.top, glyph.top);
        last.bottom = Math.min(last.bottom, glyph.bottom);
        last.char += glyph.char;
        last.glyphs.push(glyph);
        if (glyph.unknown) last.error ??= UNKNOWN;
        continue;
      }
    }
    const box = boxOf(glyph);
    // TeX has no sign for "congruent". It prints a tilde over an equals sign
    if (last?.char === "∼" && box.char === "=" && Math.abs(last.x0 - box.x0) < 0.05 * box.size && last.y - box.y > 0.2 * box.size && last.y - box.y < 0.45 * box.size) {
      out[out.length - 1] = merge([last, box], { char: "≅", kind: "rel", y: box.y + 0.05 * box.size, math: true });
      continue;
    }
    if (last && Math.abs(last.y - box.y) < 0.02 * box.size + 0.02 && Math.abs(last.size - box.size) < 0.02 * box.size && !box.spaced) {
      const gap = (box.x0 - last.x1) / box.size;
      if (/^[\d.,]$/u.test(box.char) && /^\d/u.test(last.char) && gap > -0.1 && gap < 0.09) {
        const next = glyphs[i + 1];
        const digitNext = next && /^\d$/u.test(next.char) && Math.abs(next.y - box.y) < 0.02 && next.x0 - box.x1 < 0.09 * box.size && next.size === box.size;
        if ((/\d/u.test(box.char) && last.alphabet === box.alphabet) || (!/\d/u.test(box.char) && digitNext && !/[.,]$/u.test(last.char))) {
          out[out.length - 1] = merge([last, box], { char: last.char + box.char, kind: "ord", alphabet: last.alphabet });
          continue;
        }
      }
      // Two integral signs set closer than two integrals would be
      const close = (box.x0 - last.x0) / box.size < (box.top - box.bottom > 1.5 * box.size ? 0.9 : 0.65);
      if (gap < -0.02 || last.x1 === last.x0 || (box.char === "∫" && close)) {
        const char = OVERLAID[last.char + box.char] ?? (last.char === "\u0338" ? (box.char + "\u0338").normalize("NFC") : undefined);
        if (char) {
          out[out.length - 1] = merge([last, box], { char, kind: kindOf(char) });
          continue;
        }
      }
    }
    out.push(box);
  }
  for (const box of out) if (box.glyphs.length > 1 && wordy(box.char)) box.kind = box.alphabet === "rm" ? kindOf(box.char) : "ord";
  // Rows and columns of three dots
  for (let i = 0; i + 2 < out.length; i++) {
    const [a, b, c] = out.slice(i, i + 3);
    if (a.char !== b.char || b.char !== c.char || !/^[.⋅·]$/u.test(a.char) || a.size !== c.size) continue;
    const [dx, dy] = [b.x0 - a.x0, b.y - a.y];
    if (Math.abs(c.x0 - b.x0 - dx) > 0.1 * a.size || Math.abs(c.y - b.y - dy) > 0.1 * a.size || Math.abs(dx) > 0.8 * a.size) continue;
    const flat = Math.abs(dy) < 0.05 * a.size;
    if (flat && (dx <= 0 || (a.char === "." && !a.math && dx < 0.3 * a.size))) continue;
    if (!flat && Math.abs(dy) > 0.6 * a.size) continue;
    const char = flat ? (a.char === "." ? "…" : "⋯") : Math.abs(dx) < 0.05 * a.size ? "⋮" : "⋱";
    // Dots typed in a text are only a formula when they stand in one
    const box = merge([a, b, c], { char, kind: kindOf(char), math: char !== "…" || a.math || b.math || c.math });
    if (!flat) Object.assign(box, { centred: true, y: (a.y + c.y) / 2 - 0.15 * a.size });
    out.splice(i, 3, box);
  }
  for (const box of out) if (/^[⋮⋱]$/u.test(box.char) && !box.centred) Object.assign(box, { centred: true, y: box.y + 0.25 * box.size });
  return out;
}

const PIECES: Array<[RegExp, string]> = [
  [/[⎛⎝]/u, "("], [/[⎞⎠]/u, ")"], [/[⎨⎧⎩]/u, "{"], [/[⎬⎫⎭]/u, "}"],
  [/⎡.*⎣|⎣.*⎡/u, "["], [/⎤.*⎦|⎦.*⎤/u, "]"], [/⎡/u, "⌈"], [/⎤/u, "⌉"], [/⎣/u, "⌊"], [/⎦/u, "⌋"],
  [/√/u, "√"], [/‖/u, "‖"], [/[|∣]/u, "|"], [/⏞/u, "⏞"], [/⏟/u, "⏟"],
];
const PIECE = /^[⎛⎜⎝⎞⎟⎠⎡⎢⎣⎤⎥⎦⎧⎨⎩⎫⎬⎭⎪|‖√∣]$/u;

/** Symbols KaTeX draws as outlines, by the first point of the outline. */
export const DRAWN: Record<string, string> = {
  "863,9": "(", "76,0": ")", "403,1759": "[", "347,1759": "]", "145,15": "|",
  "95,702": "√", "263,681": "√", "983,90": "√", "424,2478": "√", "473,2793": "√", "702,80": "√", "983,10": "√", "1001,80": "√",
  "377,20": "\u20d7", "529,0": "\u0302", "1181,0": "\u0302", "200,55": "\u0303", "200,56": "\u0303", "344,55": "\u0303", "786,59": "\u0303", "786,58": "\u0303",
  "529,159": "\u030c", "1181,220": "\u030c", "1181,280": "\u030c", "1181,340": "\u030c",
  "6,548": "⏞", "200428,334": "⏞", "400000,542": "⏞", "0,6": "⏟", "199572,214": "⏟", "399994,0": "⏟",
  "0,241": "⟶", "400000,241": "⟵",
};

export const ACCENTS: Record<string, string> = {
  "ˆ": "hat", "^": "hat", "\u0302": "hat", "˜": "tilde", "~": "tilde", "\u0303": "tilde", "¯": "bar", "ˉ": "bar", "\u0304": "bar", "\u0305": "bar",
  "˙": "dot", "\u0307": "dot", "¨": "ddot", "\u0308": "ddot", "\u20d7": "vec", "ˇ": "check", "\u030c": "check", "˘": "breve", "\u0306": "breve",
  "´": "acute", "ˊ": "acute", "\u0301": "acute", "`": "grave", "ˋ": "grave", "\u0300": "grave", "˚": "mathring", "\u030a": "mathring",
};

/** No limit and no label is made of more parts. */
const LONGEST_LABEL = 200;
/** Names that carry their subscript below. In prose, a script of the next line can stand under any word. */
const LIMIT_WORDS = /^(lim|limsup|liminf|sup|inf|max|min|arg|argmax|argmin|det|gcd|Pr|plim|ess|esssup|essinf|colim)$/u;

export class Reader {
  boxes: Box[];
  shapes: Shape[];
  /** How far a baseline may be off, in points. */
  slack: number;

  constructor(glyphs: readonly Glyph[], shapes: readonly Shape[]) {
    this.slack = glyphs.some((g) => g.font.snapped) ? 0.85 : 0.12;
    this.shapes = [...shapes];
    this.boxes = this.#stack(this.#stems(atoms(glyphs)));
    this.#drawn();
    this.#overprinted();
    this.#tips();
    this.#accents();
    this.#arrows();
    this.#limits();
    this.#rules();
    this.#bars();
    this.#braces();
    this.#limits();
    this.boxes = this.brackets(this.boxes);
  }

  #replace(old: readonly Box[], box: Box): Box {
    const gone = new Set(old);
    this.boxes = this.boxes.filter((b) => !gone.has(b));
    this.boxes.push(box);
    return box;
  }

  /** The straight parts of a tall brace. KaTeX draws them, and Latin Modern Math prints them as a glyph called "{". */
  #stems(boxes: Box[]): Box[] {
    const tips = boxes.filter((b) => /^[⎧⎨⎩⎫⎬⎭]$/u.test(b.char));
    if (!tips.length) return boxes;
    const stem = (tip: Box, bottom: number, top: number, glyphs: Glyph[]): Box => ({ ...tip, char: "⎪", glyphs, bottom, top, y: (top + bottom) / 2, centred: true });
    const drawn = this.shapes.flatMap((s) => {
      const tip = s.start === "384,0" && tips.find((t) => t.x0 < middle(s) && t.x1 > middle(s));
      if (!tip) return [];
      this.shapes = this.shapes.filter((other) => other !== s);
      return s.y1 - s.y0 > 0.1 * tip.size ? [stem(tip, s.y0, s.y1, [])] : [];
    });
    return [
      ...boxes.map((b) => {
        const tip = /^[{}]$/u.test(b.char) && tips.find((t) => Math.abs(t.x0 - b.x0) < 0.02 * b.size && t.glyphs[0].font === b.glyphs[0].font);
        return tip ? stem(tip, b.y, b.y + 0.748 * b.size, b.glyphs) : b;
      }),
      ...drawn,
    ];
  }

  /** Tall brackets and roots are stacked from pieces. */
  #stack(boxes: Box[]): Box[] {
    const pieces = boxes.filter((b) => PIECE.test(b.char) && b.centred);
    const used = new Set<Box>();
    const out: Box[] = [];
    pieces.sort((a, b) => b.top - a.top);
    for (const first of pieces) {
      if (used.has(first)) continue;
      const pile = [first];
      used.add(first);
      for (const next of pieces) {
        if (used.has(next) || Math.abs(next.x0 - first.x0) > 0.12 * first.size) continue;
        const last = pile.at(-1)!;
        if (next.top > last.bottom + 0.5 * first.size || next.top < last.bottom - 0.35 * first.size) continue;
        pile.push(next);
        used.add(next);
      }
      if (pile.length === 1 && /^[|‖√∣]$/u.test(first.char)) {
        out.push(first);
        continue;
      }
      const all = pile.map((b) => b.char).join("");
      const char = PIECES.find(([re]) => re.test(all))?.[1] ?? "";
      const box = merge(pile, { char, kind: kindOf(char), error: char ? undefined : "bracket piece" });
      box.y = (box.top + box.bottom) / 2;
      out.push(box);
    }
    return [...boxes.filter((b) => !used.has(b)), ...out];
  }

  /** A horizontal brace is made of tips with lines between them. The leftmost tip tells which way it points. */
  #tips() {
    const tips = this.boxes.filter((b) => /^[⏞⏟]$/u.test(b.char)).sort((a, b) => a.x0 - b.x0);
    const used = new Set<Box>();
    for (const tip of tips) {
      if (used.has(tip)) continue;
      const drawn = !tip.glyphs.length;
      if (!drawn && tip.glyphs[0].font.codes !== "OMX") {
        // Pieces of one brace overlap, two braces don't
        const row = [tip];
        for (const next of tips) if (next.x0 > tip.x0 && !used.has(next) && Math.abs(next.y - tip.y) < 0.05 && next.x0 < row.at(-1)!.x1 - 0.01 && row.push(next)) used.add(next);
        if (row.length > 1) this.#replace(row, merge(row, {}));
        continue;
      }
      const row = [tip];
      used.add(tip);
      let top = tip.top;
      for (const next of tips) {
        if (used.has(next) || row.length === (drawn ? 3 : 4) || Math.abs(next.y - tip.y) > (drawn ? 0.4 : 0.05) * tip.size) continue;
        const from = row.at(-1)!.x1;
        const line = drawn ? undefined : this.shapes.find((s) => s.rule && Math.abs(s.x0 - from) < 0.5 && Math.abs(s.x1 - next.x0) < 0.5 && s.y1 > tip.bottom - 1 && s.y0 < tip.top + 1);
        if (!line && Math.abs(next.x0 - from) > 1.5) continue;
        if (line) {
          this.shapes = this.shapes.filter((s) => s !== line);
          top = Math.max(top, line.y1);
        }
        row.push(next);
        used.add(next);
      }
      this.#replace(row, merge(row, { char: tip.char, top }));
    }
  }

  /** Signs that are printed on top of each other, but not one right after the other. */
  #overprinted() {
    for (const slash of this.boxes.filter((b) => b.char === "\ue020" || (b.char === "/" && b.math))) {
      const level = this.boxes.filter((b) => b !== slash && !b.tex && Math.abs(b.y - slash.y) < 0.1 * b.size);
      const sign = level.find((b) => (slash.char === "/" ? b.kind === "rel" && b.x0 < slash.x0 && b.x1 > slash.x1 : Math.abs(b.x0 - slash.x0) < 0.1 * b.size));
      if (!sign) continue;
      const char = sign.char === "=" ? "≠" : (sign.char + "\u0338").normalize("NFC");
      this.#replace([sign, slash], merge([sign, slash], { char, kind: "rel", error: undefined }));
    }
  }

  /** Bars look the same at every height in some fonts. What stands beside them tells how tall they are. */
  #bars() {
    const bars = this.boxes.filter((b) => /^[|‖∣∥]$/u.test(b.char) && !b.centred && !b.tex && b.math && b.glyphs.length && b.top - b.bottom < 1.1 * b.size && !b.glyphs[0].font.codes && !b.glyphs[0].font.snapped);
    bars.sort((a, b) => a.x0 - b.x0);
    const grow = (bar: Box, boxes: readonly Box[]) => {
      const axis = bar.y + 0.25 * bar.size;
      const half = Math.max(...boxes.map((b) => Math.max(b.top - axis, axis - b.bottom)));
      if (half > 0.6 * bar.size) Object.assign(bar, { top: axis + half, bottom: axis - half });
    };
    // A script far above or below shows that the bar before it is tall, and so is its partner
    for (const bar of bars) {
      const axis = bar.y + 0.25 * bar.size;
      const script = this.boxes.find((b) => !b.tex && b.size < 0.8 * bar.size && b.x0 - bar.x1 > -0.05 * bar.size && b.x0 - bar.x1 < 0.15 * bar.size && (b.y > bar.y + 0.6 * bar.size || b.y < bar.y - 0.4 * bar.size) && Math.abs(b.y - bar.y) < 3 * bar.size);
      if (!script) continue;
      const half = script.y > axis ? script.y - axis + 0.2 * script.size : axis - script.y - 0.1 * script.size;
      const reach = { ...bar, top: axis + half, bottom: axis - half };
      const partner = [...bars].reverse().find((b) => b.x1 < bar.x0 && b.char === bar.char && Math.abs(b.y - bar.y) < 0.02 * bar.size);
      const tall = partner && this.boxes.some((b) => b.x0 > partner.x0 && b.x1 < bar.x1 && b.top - axis > 0.7 * bar.size && b.top < reach.top + bar.size);
      if (tall) grow(partner, [reach]);
      grow(bar, [reach]);
    }
    for (const bar of bars) {
      const next = bars.find((b) => b.x0 > bar.x1 && b.char === bar.char && Math.abs(b.y - bar.y) < 0.02 * bar.size);
      const between = next ? this.boxes.filter((b) => b.x0 >= bar.x1 - 0.1 && b.x1 <= next.x0 + 0.1 && Math.abs(b.y - bar.y) < 3 * bar.size) : [];
      const size = Math.max(0, most(between, "size"));
      const rows = between.filter((b) => b.size > 0.87 * size && !b.centred);
      if (next && rows.length > 1 && rows.every((b) => Math.abs(b.y - bar.y) > 0.3 * bar.size)) {
        grow(bar, between);
        grow(next, between);
        continue;
      }
      const beside = this.boxes.filter((b) => b.tex && b.centred && Math.abs(b.y - bar.y - 0.25 * bar.size) < 0.05 * bar.size && (Math.abs(bar.x0 - b.x1) < 0.35 * bar.size || Math.abs(b.x0 - bar.x1) < 0.35 * bar.size));
      if (beside.length) grow(bar, beside);
    }
  }

  /** Take over what KaTeX draws as outlines. */
  #drawn() {
    this.shapes = this.shapes.filter((shape) => {
      if (shape.rule) return true;
      let char = DRAWN[shape.start];
      if (!char || char === "√") return !!char || shape.x1 - shape.x0 < 400;
      if (char === "|" && shape.x1 - shape.x0 > 0.15 * (this.boxes.find((b) => b.math)?.size ?? 10)) char = "‖";
      const size = this.boxes.find((b) => b.math && b.x0 < shape.x1 + 30 && b.x1 > shape.x0 - 30 && b.bottom < shape.y1 && b.top > shape.y0 - 10)?.size ?? 10;
      const mark = /\p{M}|[⏞⏟]/u.test(char);
      this.boxes.push({
        char, alphabet: "rm", kind: kindOf(char), x0: shape.x0, x1: shape.x1, y: mark ? shape.y0 : (shape.y0 + shape.y1) / 2,
        centred: !mark, size, top: shape.y1, bottom: shape.y0, glyphs: [], math: true, spaced: false,
      });
      return false;
    });
  }

  #accents() {
    // The lowest first: another accent goes over the accented letter
    const marks = this.boxes.filter((b) => ACCENTS[b.char] && !b.tex).sort((a, b) => a.y - b.y);
    for (const mark of marks) {
      const wide = mark.x1 - mark.x0;
      const under = this.boxes.filter(
        (b) =>
          b.top > mark.bottom - 0.75 * mark.size && b.top < mark.top + 0.4 * mark.size && mark.y - b.y < 1.1 * mark.size && b.y <= mark.y + 0.05 * mark.size + this.slack &&
          b !== mark && b.kind !== "punct" && !b.centred && b.size >= mark.size * 0.95 && !ACCENTS[b.char],
      );
      let bases = under.filter((b) => middle(b) > mark.x0 - 0.05 * mark.size && middle(b) < mark.x1 + 0.05 * mark.size);
      const drawn = !mark.glyphs.length || mark.glyphs[0].font.codes === "OMX" || (/\p{M}/u.test(mark.char) && wide > 0.6 * mark.size);
      // A wide accent is centred over all it covers, and leans to the right only over a single letter
      const covers = (row: readonly Box[]) => {
        const off = (middle(mark) - middle(spread(row))) / mark.size;
        const depth = row.reduce((d, b) => d + (/^[([{]$/u.test(b.char) ? 1 : /^[)\]}]$/u.test(b.char) ? -1 : 0), 0);
        return !depth && Math.abs(off) < 0.04 + this.slack / mark.size;
      };
      if (drawn && bases.length > 1 && !covers(bases)) {
        const row = [...bases].sort((a, b) => a.x0 - b.x0);
        const shorter = [row.slice(0, -1), row.slice(1)].find((part) => part.length > 1 && covers(part));
        if (shorter) bases = shorter;
        else if (wide < 0.7 * mark.size) bases = [];
      }
      if (!drawn || bases.length < 2) {
        const at = middle(mark);
        // A sign that can be typed is an accent only right over a letter. Beside it, as in x^2, it is itself
        const typed = /^[\^~`]$/u.test(mark.char);
        const best = under
          .filter((b) => b.x0 - (typed ? 0 : 0.15) * b.size <= at && b.x1 + (typed ? 0 : 0.35) * b.size >= at)
          .sort((a, b) => Math.abs(middle(a) - at) - Math.abs(middle(b) - at))[0];
        bases = best ? [best] : [];
      }
      if (!bases.length || (!mark.math && !bases[0].math && !/^\p{L}$/u.test(bases[0].char))) continue;
      // An accented letter of a word in the text belongs to the word
      if (!mark.math && !bases[0].math && this.boxes.some((b) => b !== bases[0] && b !== mark && !b.math && Math.abs(b.y - bases[0].y) < 0.02 && b.x1 > bases[0].x0 - 0.12 * b.size && b.x0 < bases[0].x1 + 0.12 * b.size && /^\p{L}/u.test(b.char))) continue;
      // A bar as low as this doesn't lie over the letter but goes through it
      const through = ACCENTS[mark.char] === "bar" && mark.glyphs.length > 0 && bases.length === 1 && /^[bdfhklt]$/u.test(bases[0].char) && mark.y - bases[0].y < 0.1 * bases[0].size;
      this.#build([mark, ...bases], bases, (inner) => {
        if (through && inner !== "h") throw new Unsure("a line through a letter");
        if (through) return "\\hbar";
        const name = drawn && /hat|tilde/u.test(ACCENTS[mark.char]) ? `wide${ACCENTS[mark.char]}` : ACCENTS[mark.char];
        const dotless = inner.replace(/^\\imath$/u, "i").replace(/^\\jmath$/u, "j");
        return `\\${name}{${dotless}}`;
      }, { x0: least(bases, "x0"), x1: most(bases, "x1"), y: bases[0].y, size: bases[0].size, kind: "ord", centred: false });
    }
  }

  /** An arrow right on top of the letters below it, and with nothing beside it, is drawn over them. */
  #arrows() {
    for (const arrow of this.boxes.filter((b) => /^[⟶⟵⟷]$/u.test(b.char) && !b.tex)) {
      const under = this.boxes.filter((b) => b !== arrow && b.y < arrow.y && b.size > 0.95 * arrow.size && middle(b) > arrow.x0 && middle(b) < arrow.x1);
      const line = most(under, "y");
      const bases = under.filter((b) => line - b.y < 0.04 * b.size + this.slack && !b.centred);
      if (!bases.length || bases.some((b) => b.kind === "rel") || Math.abs(middle(spread(bases)) - middle(arrow)) > 0.15 * arrow.size) continue;
      const near = 0.6 * arrow.size;
      if (this.boxes.some((b) => b !== arrow && !/^[⟶⟵⟷]$/u.test(b.char) && Math.abs(b.y - arrow.y) < 0.1 * arrow.size && b.x0 < arrow.x1 + near && b.x1 > arrow.x0 - near)) continue;
      const above = arrow.y - most(bases, "top");
      if (above < -0.15 * arrow.size || above > 0.3 * arrow.size) continue;
      const name = { "⟶": "right", "⟵": "left", "⟷": "leftright" }[arrow.char];
      this.#build([arrow, ...bases], bases, (inner) => `\\over${name}arrow{${inner}}`, { y: line, size: bases[0].size, kind: "ord", centred: false });
    }
  }

  /** Make a structure out of boxes, keeping the reason when its inside can't be read. */
  #build(all: readonly Box[], inside: readonly Box[] | readonly Box[][], tex: (...inner: string[]) => string, change: Partial<Box>): Box {
    const groups = (Array.isArray(inside[0]) ? inside : [inside]) as Box[][];
    const box = merge(all, { char: "", kind: "ord", alphabet: "rm", math: true, ...change });
    // It has the error of the first part that has one
    box.error ??= unclear(() => {
      box.rows = groups.map((g) => this.row(g));
      box.tex = tex(...box.rows.map((r) => write(r, false)));
    });
    if (box.error) box.tex = "";
    return this.#replace(all, box);
  }

  /** Everything directly above or below a line, up to the next line. */
  #beside(rule: { x0: number; x1: number; y: number }, above: boolean, reach = 1): Box[] {
    const barriers = this.shapes.filter((s) => s.rule && s.x1 > rule.x0 + 0.5 && s.x0 < rule.x1 - 0.5 && Math.abs((s.y0 + s.y1) / 2 - rule.y) > 0.5);
    const inRange = this.boxes.filter((b) => {
      if (middle(b) < rule.x0 - 0.05 * b.size || middle(b) > rule.x1 + 0.05 * b.size) return false;
      const y = (b.top + b.bottom) / 2;
      if (above ? b.bottom < rule.y - 0.35 * b.size || y < rule.y : b.top > rule.y + 0.35 * b.size || y > rule.y) return false;
      return !barriers.some((s) => {
        const by = (s.y0 + s.y1) / 2;
        return s.x0 < middle(b) && s.x1 > middle(b) && (above ? by > rule.y && by < y : by < rule.y && by > y);
      });
    });
    if (!inRange.length) return [];
    const distance = (b: Box) => (above ? b.bottom - rule.y : rule.y - b.top);
    const first = inRange.reduce((a, b) => (distance(b) < distance(a) ? b : a));
    if (distance(first) > reach * first.size) return [];
    const taken = new Set([first]);
    let { top, bottom } = first;
    const size = Math.max(...inRange.map((b) => (b.centred ? 0 : b.size)));
    const large = (b: Box) => !b.centred && b.size > 0.87 * size;
    // Formulas take four rounds at most. What takes many more is made up
    for (let grown = true, round = 0; grown && round < 20; round++) {
      grown = false;
      for (const b of inRange) {
        if (taken.has(b) || b.top < bottom + 0.03 * b.size) continue;
        // Large letters at another height are the line of text above or below
        if (large(b) && [...taken].some((t) => large(t) && Math.abs(t.y - b.y) > 0.6 * size)) continue;
        // A raised script can start right where its letter ends, but then it isn't over it
        const over = [...taken].some((t) => t.x0 < b.x1 - 0.02 && t.x1 > b.x0 + 0.02);
        if (b.bottom > top + (over ? -0.03 : 0.1) * b.size) continue;
        taken.add(b);
        top = Math.max(top, b.top);
        bottom = Math.min(bottom, b.bottom);
        grown = true;
      }
    }
    return [...taken];
  }

  /** Whether the boxes stand alone, not inside a longer line of text. The next fraction has a line of its own. */
  #alone(boxes: readonly Box[], y: number): boolean {
    const mine = new Set(boxes);
    const s = spread(boxes);
    const next = this.shapes.filter((r) => r.rule && Math.abs((r.y0 + r.y1) / 2 - y) < 0.05 + this.slack && (r.x0 >= s.x1 || r.x1 <= s.x0));
    return !this.boxes.some(
      (b) =>
        b.x0 < s.x1 + 0.45 * b.size && b.x1 > s.x0 - 0.45 * b.size && !b.centred && !mine.has(b) &&
        boxes.some((m) => !m.centred && m.size > 0.8 * b.size && Math.abs(m.y - b.y) < 0.03 * m.size + 0.05) && !next.some((r) => r.x0 < middle(b) && r.x1 > middle(b)),
    );
  }

  /** Lines of one length close below each other: the line of a fraction, and one under its numerator or over its denominator. */
  #twins(shape: Shape, lines: Shape[]) {
    const y = (s: Shape) => (s.y0 + s.y1) / 2;
    const same = lines.filter((s) => s.rule && shape.rule && Math.abs(s.x0 - shape.x0) < 0.5 && Math.abs(s.x1 - shape.x1) < 0.5 && y(s) <= y(shape)).sort((a, b) => y(b) - y(a));
    if (same.length < 2) return;
    const em = Math.max(0, most(this.boxes.filter((b) => b.x0 < shape.x1 && b.x1 > shape.x0 && Math.abs(b.y - y(shape)) < 1.5 * b.size), "size"));
    // One letter fits between two of them, and no more
    const far = same.findIndex((s, i) => i > 0 && y(same[i - 1]) - y(s) > 1.3 * em);
    const group = far < 0 ? same : same.slice(0, far);
    if (group.length < 2 || group[0] !== shape) return;
    const [first, last] = [group[0], group.at(-1)!];
    const parts = [...this.#beside({ ...first, y: y(first) }, true), ...this.#beside({ ...last, y: y(last) }, false)];
    const between = parts.some((b) => b.y > y(first)) && parts.some((b) => b.y < y(last));
    // The line of a fraction is as high as the middle of the signs beside it
    const level = (s: Shape) => this.boxes.some((b) => !b.centred && !parts.includes(b) && Math.abs(b.y + 0.25 * b.size - y(s)) < 0.04 * b.size + this.slack && b.x0 < s.x1 + 3 * b.size && b.x1 > s.x0 - 3 * b.size);
    const bars = group.length === 3 ? [group[1]] : group.filter(level);
    if (!between && bars.length !== 1) return;
    for (const s of bars.length === 1 ? bars : group) lines.splice(lines.indexOf(s), 1);
    if (bars.length === 1) lines.splice(Math.max(...group.map((s) => lines.indexOf(s))) + 1, 0, bars[0]);
  }

  /** Roots, fractions and lines over or under something, the shortest line first. */
  #rules() {
    const hangs = (b: Box) => b.char === "√" && Math.abs(b.top - b.y - 0.04 * b.size) < 0.01;
    const lines = this.shapes.filter((s) => s.rule || DRAWN[s.start] === "√").sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0));
    for (const shape of [...lines]) this.#twins(shape, lines);
    for (const shape of lines) {
      const done = () => (this.shapes = this.shapes.filter((s) => s !== shape));
      const drawnRoot = !shape.rule;
      const y = drawnRoot ? shape.y1 : (shape.y0 + shape.y1) / 2;
      const sign = drawnRoot
        ? undefined
        : this.boxes.find((b) => b.char === "√" && Math.abs(b.x1 - shape.x0) < 0.04 * b.size + 0.05 && (b.centred || hangs(b) ? Math.abs(b.top - y) < 0.15 * b.size : y > b.y && y < b.y + 5 * b.size));
      // A sign centred on the axis reaches as far below it as its line is above it
      if (sign && !sign.centred && !hangs(sign) && !sign.glyphs[0].font.snapped) Object.assign(sign, { top: y, bottom: 2 * sign.y + 0.5 * sign.size - y });

      if (sign || drawnRoot) {
        const em = Math.max(0, most(this.boxes.filter((b) => !b.centred && middle(b) > shape.x0 && middle(b) < shape.x1 && b.y < y && b.y > shape.y0 - 1), "size"));
        const from = drawnRoot ? shape.x0 + 0.72 * em : shape.x0;
        const inside = this.#beside({ x0: from, x1: shape.x1, y }, false).filter((b) => b !== sign);
        const depth = drawnRoot ? shape.y0 : sign!.glyphs[0]?.font.snapped ? -Infinity : sign!.bottom;
        // Limits below a sum hang free of the row, but not of the root
        for (const b of this.boxes) if (b !== sign && !inside.includes(b) && b.x0 > from && b.x1 < shape.x1 + 0.5 && b.top < y && b.bottom > depth) inside.push(b);
        if (!inside.length) continue;
        const size = most(inside, "size");
        const signBox = sign ?? { x0: shape.x0, x1: shape.x0 + 0.8 * size, top: y, bottom: shape.y0 };
        const index = this.boxes.filter(
          (b) => b !== sign && !inside.includes(b) && b.size < 0.8 * size && b.x1 > signBox.x0 + 0.12 * size && b.x1 < signBox.x1 && b.x0 > signBox.x0 - 1.5 * size && b.y > (drawnRoot ? shape.y0 : inside[0].y) && b.y < y - 0.05 * size,
        );
        // A long one starts before the sign. Letters that lean over, such as V, have up to a quarter of their size of room behind them
        let first: Box | undefined = index.sort((a, b) => a.x0 - b.x0)[0];
        while (first) {
          const { x0, y: level, size: em }: Box = first;
          first = this.boxes.find((b) => b.x0 < x0 && Math.abs(x0 - b.x1) < 0.25 * em && Math.abs(b.y - level) < 0.6 * em && b.size < 1.2 * em && b.size > 0.6 * em && !b.centred && !inside.includes(b) && !index.includes(b));
          if (first) index.unshift(first);
        }
        const main = this.#baseline(inside);
        this.#build([...(sign ? [sign] : []), ...inside, ...index], index.length ? [inside, index] : [inside], root, {
          // TeX leaves a little room before the index
          x0: Math.min(signBox.x0, ...index.map((b) => b.x0 - 0.28 * size)), x1: shape.x1, top: y, y: main.y, centred: main.centred, size,
        });
        done();
        continue;
      }

      const above = this.#beside({ ...shape, y }, true);
      const below = this.#beside({ ...shape, y }, false);
      const width = shape.x1 - shape.x0;
      const fits = (boxes: Box[], size: number, loose = 0.14) => {
        const s = spread(boxes);
        return Math.abs(middle(s) - middle(shape)) < 0.12 * size + this.slack && s.x1 - s.x0 < width + loose * size + this.slack;
      };
      const size = Math.max(0, ...above.map((b) => b.size), ...below.map((b) => b.size));
      const wide = (boxes: Box[]) => boxes.length && spread(boxes).x1 - spread(boxes).x0 > width - 0.45 * size - this.slack;
      const em = (boxes: Box[]) => most(boxes, "size");
      // Both parts of a fraction have the same size. An index of the line above doesn't fit a letter below
      const alike = above.length > 0 && below.length > 0 && em(above) > 0.8 * em(below) && em(below) > 0.8 * em(above);
      if (alike && this.#alone(above, y) && this.#alone(below, y) && fits(above, size) && fits(below, size) && (wide(above) || wide(below))) {
        const box = this.#build([...above, ...below], [above, below], (n, d) => `\\frac{${n}}{${d}}`, { kind: "inner", centred: true, y, size });
        Object.assign(box, { x0: shape.x0 - 0.12 * size, x1: shape.x1 + 0.12 * size });
        done();
        continue;
      }
      for (const [boxes, name] of [[below, "overline"], [above, "underline"]] as const) {
        if (!boxes.length || !fits(boxes, size) || !wide(boxes)) continue;
        // With something centred on its other side it looks like a fraction that was not understood
        const other = boxes === below ? above : below;
        if (alike && fits(other, size)) continue;
        const s = spread(boxes);
        if ((name === "overline" ? y - s.top : s.bottom - y) > 0.4 * size) continue;
        // The line above a footnote or in a table
        const flat = boxes.filter((b) => b.size > 0.87 * size).sort((a, b) => a.x0 - b.x0);
        if (boxes.filter((b) => !b.math && /^\p{L}{2,}$/u.test(b.char)).length > 1 || flat.some((b, i) => i && b.x0 - most(flat.slice(0, i), "x1") > 1.5 * size)) continue;
        const main = this.#baseline(boxes);
        // A word or number of the text with a line under it, such as a link, is not a formula by itself
        const math = name === "overline" || boxes.some((b) => b.math || (b.char.length === 1 && b.alphabet !== "rm"));
        this.#build(boxes, [boxes], (inner) => `\\${name}{${inner}}`, { ...main, math, size, ...(name === "overline" ? { top: y } : { bottom: y }) });
        done();
        break;
      }
    }
  }

  #baseline(boxes: readonly Box[]): { y: number; centred: boolean } {
    const size = Math.max(...boxes.map((b) => (b.centred ? 0 : b.size)));
    const main = [...boxes].sort((a, b) => a.x0 - b.x0).find((b) => (size ? !b.centred && b.size > 0.87 * size : true))!;
    return { y: main.y, centred: main.centred };
  }

  /** The boxes that are small beside letters of this size. The signs of a page ask for the same ones again and again. */
  #small(size: number): Box[] {
    if (this.#asked.boxes !== this.boxes || this.#asked.size !== size) this.#asked = { boxes: this.boxes, size, small: this.boxes.filter((b) => b.size < 0.85 * size && !BIG.test(b.char)) };
    return this.#asked.small;
  }
  #asked: { boxes?: Box[]; size?: number; small: Box[] } = { small: [] };

  /** The small row centred right above or below a box, and a second one behind it. Null when it is far too long for one. */
  #label(op: { x0: number; x1: number; top: number; bottom: number }, size: number, above: boolean, skip: ReadonlySet<Box>, { reach = 0.42, whole = false } = {}): Box[] | null {
    const rows: Box[] = [];
    let edge = above ? op.top : op.bottom;
    for (let n = 0; n < 3; n++) {
      const free = (b: Box) => !skip.has(b) && !rows.includes(b);
      // What keeps its distance is the row: a low letter right below a sign can have a bracket beside it
      const gap = (b: Box) => {
        const row = !rows.length && !b.centred;
        return above ? (row ? Math.min(b.bottom, b.y - 0.25 * b.size) : b.bottom) - edge : edge - (row ? Math.max(b.top, b.y + 0.75 * b.size) : b.top);
      };
      const seeds = this.#small(size).filter((b) => b.x1 > op.x0 && b.x0 < op.x1 && gap(b) > -0.25 * size && gap(b) < (rows.length ? 0.42 : reach) * size && free(b) && !this.#claimed(b, gap(b), op, above));
      if (!seeds.length) break;
      const near = this.#small(size).filter(free);
      const row = [seeds.reduce((a, b) => (Math.abs(middle(b) - middle(op)) < Math.abs(middle(a) - middle(op)) ? b : a))];
      for (let grown = true; grown; ) {
        grown = false;
        if (row.length > LONGEST_LABEL) return null;
        const s = spread(row);
        for (const b of near) {
          if (row.includes(b) || b.bottom > s.top - 0.02 || b.top < s.bottom + 0.02) continue;
          if (b.x0 - s.x1 > 0.55 * b.size || s.x0 - b.x1 > 0.55 * b.size) continue;
          // The space before a word is wider than those of a formula
          const space = row.some((r) => r.char.length > 1 && r.alphabet === "rm") || (b.char.length > 1 && b.alphabet === "rm") ? 0.55 : 0.42;
          if (b.x0 - s.x1 > space * b.size || s.x0 - b.x1 > space * b.size) continue;
          row.push(b);
          grown = true;
          break;
        }
      }
      // Limits of two sums side by side can touch: keep the part centred on this one
      const tolerance = 0.13 * size + this.slack;
      if (Math.abs(middle(spread(row)) - middle(op)) > tolerance) {
        if (whole) break;
        row.sort((a, b) => a.x0 - b.x0);
        const at = Math.max(row.findIndex((b) => b.x1 > middle(op)), 0);
        const longest = (off: number, trimmed?: readonly Box[]) => {
          let [from, to] = [0, 0];
          for (let i = 0; i <= at; i++) {
            let x1 = -Infinity;
            for (let j = i; j < row.length; j++) {
              x1 = Math.max(x1, row[j].x1);
              if (j < at || j + 1 - i <= to - from || (trimmed && row[i] !== trimmed[0] && row[j] !== trimmed.at(-1))) continue;
              if (Math.abs(middle({ x0: row[i].x0, x1 }) - middle(op)) <= off) [from, to] = [i, j + 1];
            }
          }
          return row.slice(from, to);
        };
        let best = longest(tolerance);
        // TeX centres limits exactly, so a letter too many at one end belongs to the next sign
        const exact = best.length ? longest(0.02 * size + this.slack, best) : best;
        if (exact.length > 1) best = exact;
        if (!best.length) break;
        row.splice(0, row.length, ...best);
      }
      if (this.#hangsOn(row, size, skip)) break;
      rows.push(...row);
      edge = above ? spread(row).top : spread(row).bottom;
    }
    return rows;
  }

  /** Whether another operator is closer to a label than this one. */
  #claimed(label: Box, distance: number, op: { top: number; bottom: number }, above: boolean): boolean {
    return this.boxes.some((b) => {
      if (!BIG.test(b.char) || b.tex || b.x0 > label.x1 || b.x1 < label.x0) return false;
      if (above ? b.bottom < op.top : b.top > op.bottom) return false;
      return (above ? b.bottom - label.top : label.bottom - b.top) < distance;
    });
  }

  /** Whether a small row is the script of a larger letter right before it. */
  #hangsOn(row: readonly Box[], size: number, skip: ReadonlySet<Box>): boolean {
    const first = row.reduce((a, b) => (b.x0 < a.x0 ? b : a));
    return this.boxes.some((b) => !skip.has(b) && !row.includes(b) && !b.centred && !BIG.test(b.char) && b.size > 0.87 * size && first.x0 - b.x1 > -0.15 * size && first.x0 - b.x1 < 0.2 * size && Math.abs(first.y - b.y) < 0.6 * size);
  }

  #labelTex(boxes: Box[]): { rows: Elem[][]; tex: string } {
    if (!boxes.length) return { rows: [], tex: "" };
    const lines = this.#lines(boxes, most(boxes, "size"));
    const rows = lines.map((line) => this.row(line));
    const tex = rows.map((r) => write(r, true));
    return { rows, tex: tex.length > 1 ? `\\substack{${texRows(tex)}}` : tex[0] };
  }

  /** Limits above and below sums, products and words such as lim, and labels on arrows. */
  #limits() {
    const words = this.boxes.filter((b) => !b.tex && b.alphabet === "rm" && LIMIT_WORDS.test(b.char));
    const bases = this.boxes.filter((b) => !b.tex && (BIG.test(b.char) || (b.kind === "rel" && b.math) || b.char === "="));
    for (const op of [...bases, ...words]) {
      if (!this.boxes.includes(op)) continue;
      let parts = [op];
      const isWord = words.includes(op);
      const size = op.size;
      // An operator name can be two words: arg max, lim sup. Then the limits are centred below both, and not a part below each
      if (isWord) {
        const next = words.find((w) => this.boxes.includes(w) && Math.abs(w.y - op.y) < 0.02 && w.x0 - op.x1 > 0 && w.x0 - op.x1 < 0.25 * size);
        const label = (next && this.#label(merge([op, next], {}), size, false, new Set([op, next]))) ?? [];
        const under = (w: Box) => label.filter((b) => (middle(b) < (op.x1 + next!.x0) / 2) === (w === op));
        const apart = next && [op, next].every((w) => under(w).length && Math.abs(middle(spread(under(w))) - middle(w)) < 0.06 * size + this.slack);
        if (next && label.length && !apart) parts = [op, next];
      }
      const box = merge(parts, {});
      const skip = new Set(parts);
      // Only limits can touch those of the next sign. What reaches out from below a relation belongs to another line
      const fit = { whole: !isWord && !BIG.test(op.char) };
      const below = this.#label(box, size, false, skip, fit);
      const above = isWord ? [] : this.#label(box, size, true, skip, fit);
      if (!below || !above) {
        op.error = "a label too long";
        continue;
      }
      if (!below.length && !above.length) continue;
      // Scripts beside a symbol in running text can reach under it, but then they aren't centred
      if (!BIG.test(op.char) && ![below, above].every((l) => !l.length || l.every((b) => this.#clear(b, box, size)))) continue;
      // The limits of an integral stand beside it. A letter can lie under the sign by chance, but its own index doesn't
      if (/[∫∬∭∮]/u.test(op.char) && [below, above].some((l) => this.#torn(l, size))) continue;
      const all = [...parts, ...below, ...above];
      let tex = "";
      let error = all.find((b) => b.error)?.error;
      if (/^[⟶⟵→←]$/u.test(op.char) && this.boxes.some((b) => b !== op && /^[⟶⟵→←−]$/u.test(b.char) && Math.abs(b.y - op.y) < 0.02 * size && b.x0 < op.x1 + 0.05 * size && b.x1 > op.x0 - 0.05 * size)) error = "an arrow of several pieces";
      let rows: Elem[][] = [];
      try {
        const low = this.#labelTex(below);
        const high = this.#labelTex(above);
        rows = [...low.rows, ...high.rows];
        const symbol = symbolOf(op.char)?.name ?? "";
        const limits = `${low.tex && `_{${low.tex}}`}${high.tex && `^{${high.tex}}`}`;
        if (BIG.test(op.char)) tex = symbol + (/[∫∬∭∮]/u.test(op.char) ? "\\limits" : "") + limits;
        else if (isWord) {
          const name = parts.map((p) => p.char).join("\\,");
          tex = (parts.length === 1 && symbol ? symbol : name === "lim\\,sup" ? "\\limsup" : name === "lim\\,inf" ? "\\liminf" : `\\operatorname*{${name}}`) + limits;
        } else if (op.char === "⟶" && high.tex) tex = `\\xrightarrow${option(low.tex)}{${high.tex}}`;
        else if (op.char === "⟵" && high.tex) tex = `\\xleftarrow${option(low.tex)}{${high.tex}}`;
        else {
          tex = symbol;
          if (high.tex) tex = `\\overset{${high.tex}}{${tex}}`;
          if (low.tex) tex = `\\underset{${low.tex}}{${tex}}`;
        }
      } catch (reason) {
        if (!(reason instanceof Unsure)) throw reason;
        error = reason.message;
      }
      const whole = merge(all, { char: "", tex, rows, error, kind: isWord || BIG.test(op.char) ? "op" : "rel", y: op.y, centred: op.centred, size, math: true });
      this.#replace(all, whole);
    }
  }

  /** Whether small letters go on right after a label. */
  #torn(label: readonly Box[], size: number): boolean {
    return this.boxes.some((b) => !label.includes(b) && !b.centred && b.size < 0.87 * size && label.some((l) => b.x0 > l.x0 && Math.abs(b.x0 - l.x1) < 0.12 * size && Math.abs(b.y - l.y) < 0.5 * l.size));
  }

  /** A label belongs to nothing else: no letter of the line stands right before it. */
  #clear(label: Box, op: Box, size: number): boolean {
    return label.bottom > op.top - 0.2 * size || label.top < op.bottom + 0.2 * size;
  }

  /** Braces lying over or under a row. */
  #braces() {
    for (const brace of this.boxes.filter((b) => /^[⏞⏟]$/u.test(b.char))) {
      const over = brace.char === "⏞";
      const content = this.#beside({ x0: brace.x0, x1: brace.x1, y: over ? brace.bottom : brace.top }, !over).filter((b) => b !== brace);
      if (!content.length) continue;
      const size = most(content, "size");
      const label = this.#label(brace, size, over, new Set([brace, ...content]), { reach: 0.8 });
      if (!label) {
        brace.error = "a label too long";
        continue;
      }
      const main = this.#baseline(content);
      this.shapes = this.shapes.filter((s) => !(s.rule && s.x0 > brace.x0 - 1 && s.x1 < brace.x1 + 1 && s.y0 > brace.bottom - 0.4 * size && s.y1 < brace.top + 0.4 * size));
      this.#build([brace, ...content, ...label], label.length ? [content, label] : [content], (inner, text) => `\\${over ? "over" : "under"}brace{${inner}}${text ? `${over ? "^" : "_"}{${text}}` : ""}`, {
        ...main, x0: brace.x0, x1: brace.x1, size, kind: "ord",
      });
    }
  }

  /** Where a box stands on a row of this size: its baseline, or the one its axis belongs to. */
  #stand = (b: Box, size: number) => (b.centred ? b.y - 0.25 * size : b.y);

  /** Split boxes into rows by their baselines. Small ones go to the row they are scripts of. */
  #lines(boxes: readonly Box[], size: number): Box[][] {
    const rows: Array<{ y: number; boxes: Box[] }> = [];
    const small: Box[] = [];
    for (const b of [...boxes].sort((p, q) => Number(p.centred) - Number(q.centred) || p.x0 - q.x0)) {
      const y = this.#stand(b, size);
      // In the smallest size an index is as large as its letter, but rows are further apart
      if (!b.centred && (b.size < 0.87 * size || rows.some((r) => Math.abs(r.y - y) > 0.1 * size && Math.abs(r.y - y) < 0.55 * size))) {
        small.push(b);
        continue;
      }
      const row = rows.find((r) => Math.abs(r.y - y) < (b.centred ? 0.16 : 0.06) * size + this.slack);
      if (row) row.boxes.push(b);
      else rows.push({ y, boxes: [b] });
    }
    if (!rows.length) return [small];
    for (const b of small) {
      const nearest = rows.reduce((p, q) => (Math.abs(b.y - 0.1 * size - q.y) < Math.abs(b.y - 0.1 * size - p.y) ? q : p));
      nearest.boxes.push(b);
    }
    return rows.sort((a, b) => b.y - a.y).map((r) => r.boxes);
  }

  /** Several rows between brackets are a matrix, or cases after a single brace. */
  brackets(boxes: readonly Box[]): Box[] {
    let current = [...boxes];
    const openers = current.filter((b) => !b.tex && OPENING.test(b.char) && this.#tall(b)).sort((a, b) => b.x0 - a.x0);
    const used = new Set<Box>();
    for (const open of openers) {
      if (used.has(open) || !current.includes(open)) continue;
      const level = (b: Box) => Math.abs(b.top - open.top) < 0.2 * open.size + this.slack && Math.abs(b.bottom - open.bottom) < 0.2 * open.size + this.slack;
      const close = current
        .filter((b) => b !== open && !b.tex && !used.has(b) && CLOSING.test(b.char) && b.x0 >= open.x1 - 0.1 * open.size && this.#tall(b) && level(b))
        .sort((a, b) => a.x0 - b.x0)[0];
      if (!close && open.char !== "{") continue;
      const right = close ? close.x0 : Infinity;
      let inside = current.filter((b) => b !== open && b !== close && middle(b) > open.x1 - 0.1 * b.size && middle(b) < right && b.y > open.bottom - 0.2 * open.size && b.y < open.top - 0.1 * open.size);
      if (!inside.length) continue;
      if (!close) inside = this.#withoutTail(open, inside);
      const box = this.#matrix(open, close, inside);
      if (!box) {
        if (close) used.add(close);
        continue;
      }
      const gone = new Set([open, close, ...inside]);
      current = [...current.filter((b) => !gone.has(b)), box];
    }
    return current;
  }

  /** What follows cases stands on the axis of the brace, behind a gap that runs through all rows. */
  #withoutTail(open: Box, inside: readonly Box[]): Box[] {
    const size = Math.max(0, ...inside.map((b) => (b.centred ? 0 : b.size)));
    const axis = (open.top + open.bottom) / 2 - 0.25 * size;
    const main = (boxes: readonly Box[]) => boxes.filter((b) => !b.centred && b.size > 0.87 * size);
    const onAxis = (b: Box) => Math.abs(b.y - axis) < 0.08 * size + this.slack;
    const sorted = [...inside].sort((a, b) => a.x0 - b.x0);
    let end = sorted[0].x1;
    for (let i = 1; i < sorted.length; end = Math.max(end, sorted[i++].x1)) {
      const gap = (sorted[i].x0 - end) / size;
      const [rows, tail] = [sorted.slice(0, i), sorted.slice(i)];
      const kind = (b: Box) => (b.char === "." ? "punct" : b.kind);
      const [middle, sign] = [main(rows).some(onAxis), kind(sorted[i])];
      // The middle one of three rows is on the axis too, but its cells are only 1 em apart
      let least = middle ? 1.25 : 0.72;
      // Cases end with an empty space of 1.2 pt, so a sign after them stands that much further off than one in a row.
      // In the row on the axis, a space that somebody typed is wider than that. A row can also end with a comma when the
      // others do
      if (/^(bin|rel|punct)$/u.test(sign)) {
        const rightmost = (boxes: readonly Box[]) => boxes.reduce((p, b) => (b.x1 > p.x1 ? b : p));
        const lasts = this.#lines(rows, size).map(rightmost);
        const ends = sign === "punct" && middle && lasts.some((b) => kind(b) === "punct");
        // A letter that leans and an index have some room behind them
        const reach = Math.max(end, ...lasts.map((b) => b.x1 + (b.size > 0.87 * size ? lean(b) : 0.05) * size));
        const extra = (sorted[i].x0 - reach) / size - (sign === "punct" ? 0 : sign === "bin" ? 0.22 : 0.28);
        const own = middle && sign !== "punct" && extra > Math.min(Math.max(0.12, 1.2 / size), 0.15) + 0.013 + this.slack / size;
        if (!ends && extra > (own ? 0.36 : Math.max(0.07, this.slack / size))) least = 0;
      }
      if (gap < least || !main(tail).length || !main(tail).every(onAxis) || this.#lines(rows, size).length < 2) continue;
      return rows;
    }
    return sorted;
  }

  #tall = (b: Box) => b.centred || !b.glyphs.length || b.top - b.bottom > 1.1 * b.size || (b.math && /Math/u.test(b.glyphs[0].font.name) && (b.x1 - b.x0 > 0.45 * b.size || b.top - b.bottom > 1.05 * b.size));

  #matrix(open: Box, close: Box | undefined, inside: Box[]): Box | null {
    const size = Math.max(0, ...inside.map((b) => (b.centred ? 0 : b.size))) || inside[0].size;
    const lines = this.#lines(inside, size);
    if (lines.length < 2) return null;
    const all = [open, ...inside, ...(close ? [close] : [])];
    const box = merge(all, { char: "", kind: "inner", y: (open.top + open.bottom) / 2, centred: true, size, math: true, alphabet: "rm" });
    try {
      const main = lines.map((line) => {
        const flat = line.filter((b) => !b.centred && b.size > 0.87 * size);
        return flat.length ? flat[0].y : this.#stand(line[0], size);
      });
      const steps = main.slice(1).map((y, i) => (main[i] - y) / size);
      const table = this.#table(lines, size, !close);
      const ruled = close ? this.#ruled(open, close, table.cuts, size) : new Set<number>();
      const pair = `${open.char}${close?.char ?? ""}`;
      if (steps.some((s) => s < 0.7)) throw new Unsure("rows too close");
      // TeX sets a matrix with 1.2 em between its rows, and a binomial with 1.36 em, or small beside other text
      const small = open.glyphs.length > 0 && size < 0.87 * open.size;
      if (pair === "()" && lines.length === 2 && table.columns === 1 && (small ? steps[0] > 1.02 : steps[0] > 1.29) && steps[0] < 1.5) {
        box.tex = `\\binom{${table.cells[0][0]}}{${table.cells[1][0]}}`;
      } else {
        const body = texRows(table.cells.map((row) => row.join(" & ")));
        const env = { "()": "pmatrix", "[]": "bmatrix", "||": "vmatrix", "‖‖": "Vmatrix", "{}": "Bmatrix", "{": "cases" }[pair.replace(/∣/gu, "|").replace(/∥/gu, "‖")];
        if (ruled.size) {
          const columns = Array.from({ length: table.columns }, (_, i) => (ruled.has(i - 1) ? "|c" : "c")).join("");
          box.tex = `\\left${symbolOf(open.char)!.name}\\begin{array}{${columns}} ${body} \\end{array}\\right${symbolOf(close!.char)!.name}`;
        } else if (env) box.tex = `\\begin{${env}} ${body} \\end{${env}}`;
        else if (close) box.tex = `\\left${symbolOf(open.char)!.name}\\begin{matrix} ${body} \\end{matrix}\\right${symbolOf(close.char)!.name}`;
        else throw new Unsure("rows after a bracket");
      }
      box.rows = table.rows;
      box.error = all.find((b) => b.error)?.error;
    } catch (error) {
      if (!(error instanceof Unsure)) throw error;
      box.error = error.message;
      box.tex = "";
    }
    return box;
  }

  /** Columns are the gaps that run through every row. */
  #table(lines: Box[][], size: number, cases = false) {
    // The wide space before (mod n) is part of it
    const spans = lines
      .flatMap((line) => {
        const row = [...line].sort((a, b) => a.x0 - b.x0);
        return row.map((b, i) => [i && b.char === "(" && row[i + 1]?.char === "mod" ? row[i - 1].x1 : b.x0, b.x1]);
      })
      .sort((a, b) => a[0] - b[0]);
    const cuts: number[] = [];
    let end = spans[0][1];
    // An implication has as much space around it as a narrow column
    const lone = (b: Box) => /^(bin|rel)$/u.test(b.kind) && !/^[⟹⟸⟺]$/u.test(b.char);
    // Columns can be closer than usual, but then no row has a sign beside the gap, with something on its other side
    const free = (x: number) =>
      lines.length > 1 && lines.every((line) => {
        const row = [...line].filter((b) => b.centred || b.size > 0.87 * size).sort((a, b) => a.x0 - b.x0);
        const at = row.findIndex((b) => b.x0 > x);
        if (at < 1) return false;
        const [a, b, c] = row.slice(at - 1, at + 2);
        const sign = b.kind === "bin" && c && c.x0 - b.x1 < 0.1 * size;
        // With nothing there, the sign is all there is in its cell. One right before a number is its minus
        const alone = (at === 1 && lone(a)) || (at === row.length - 1 && lone(b)) || (lone(a) && lone(b) && c.x0 - b.x1 > 0.2 * size);
        return alone || (!/^(bin|rel|punct|op|open)$/u.test(a.kind) && (sign || !/^(bin|rel|punct|close)$/u.test(b.kind)) && b.char !== "mod");
      });
    for (const [x0, x1] of spans) {
      if (x0 - end > 0.72 * size || (!cases && x0 - end > 0.35 * size && free((x0 + end) / 2))) cuts.push((x0 + end) / 2);
      // Narrow columns, or a wide space that every row has
      else if (!cases && x0 - end > 0.2 * size && free((x0 + end) / 2)) throw new Unsure("columns too close");
      end = Math.max(end, x1);
    }
    // Cases have a formula and a condition. Another gap is a space that somebody put there
    if (cases) cuts.splice(1);
    const rows: Elem[][] = [];
    const cells = lines.map((line) => {
      const row: Box[][] = Array.from({ length: cuts.length + 1 }, () => []);
      for (const b of line) row[cuts.filter((c) => c < middle(b)).length].push(b);
      return row.map((cell) => {
        if (!cell.length) return "";
        rows.push(this.row(cell));
        return write(rows.at(-1)!);
      });
    });
    return { cells, rows, cuts, columns: cuts.length + 1 };
  }

  /** The columns of a matrix that end at a line drawn from its top to its bottom. */
  #ruled(open: Box, close: Box, cuts: readonly number[], size: number): Set<number> {
    const out = new Set<number>();
    cuts.forEach((cut, i) => {
      const rules = this.shapes.filter((s) => s.x0 > open.x1 && s.x1 < close.x0 && s.x1 - s.x0 < 0.12 * size && Math.abs(middle(s) - cut) < 0.6 * size && s.y1 < open.top + 0.3 * size && s.y0 > open.bottom - 0.3 * size);
      if (rules.reduce((sum, s) => sum + s.y1 - s.y0, 0) < 0.75 * (open.top - open.bottom)) return;
      this.shapes = this.shapes.filter((s) => !rules.includes(s));
      out.add(i);
    });
    return out;
  }

  /** Read boxes that stand on one row, with their scripts. Throws when they don't. */
  row(boxes: readonly Box[], strict = true): Elem[] {
    const sorted = this.brackets(boxes).sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1);
    if (!sorted.length) return [];
    const flat = sorted.filter((b) => !b.centred);
    let size = Math.max(0, most(flat, "size")) || sorted[0].size;
    // Only scripts beside a bracket or fraction: then that is the row
    const tall = sorted.filter((b) => b.centred);
    if (tall.length && tall[0] === sorted[0] && flat.length && !flat.some((b) => b.size > 0.87 * size && tall.some((c) => Math.abs(this.#stand(c, size) - b.y) < 0.16 * size + this.slack))) {
      size = Math.max(size, ...tall.map((b) => b.size));
    }
    const big = flat.filter((b) => b.size > 0.87 * size);
    const levels: Array<{ y: number; n: number }> = [];
    for (const b of big) {
      const level = levels.find((l) => Math.abs(l.y - b.y) < 0.045 * size + this.slack);
      if (level) level.n += b.x1 - b.x0;
      else levels.push({ y: b.y, n: b.x1 - b.x0 });
    }
    // Several baselines at one size: scripts of scripts don't get smaller any more, so the first one leads
    const centred = sorted.filter((b) => b.centred);
    let y = strict ? levels[0]?.y : [...levels].sort((a, b) => b.n - a.n)[0]?.y;
    if (y === undefined) y = centred.length ? centred[0].y - 0.25 * size : sorted[0].y;
    else if (centred.length && centred[0] === sorted[0] && !centred.some((c) => Math.abs(this.#stand(c, size) - y!) < 0.14 * size + this.slack)) {
      // Letters beside a bracket or fraction that is the real row: (a/b)^2
      if (flat.every((b) => Math.abs(b.y - centred[0].y) > 0.1 * b.size)) y = centred[0].y - 0.25 * Math.max(size, centred[0].char ? centred[0].size : size);
    }

    const elems: Elem[] = [];
    let small: Box[] = [];
    const flush = (next?: Box) => {
      if (!small.length) return;
      let owner = elems.at(-1);
      // After the space around a sign, and touching the next letter: an index before it, as in f = ₂F
      const off = owner ? least(small, "x0") - owner.x1 : 0;
      if (next && owner?.base && (next.math || owner.base.math) && /^(bin|rel)$/u.test(owner.base.kind) && off > 0.15 * size && next.x0 - most(small, "x1") < 0.4 * off) owner = undefined;
      if (!owner) elems.push((owner = { base: null, sub: [], sup: [], x0: small[0].x0, x1: small[0].x0 }));
      const reason = unclear(() => {
        // Its scripts would be this very row again
        if (!owner.base && small.length === sorted.length) throw new Unsure("scripts of nothing");
        this.#scripts(owner, small, y!, size);
      });
      if (reason) {
        if (strict) throw new Unsure(reason);
        owner.error = reason;
        this.lost.push(...small);
        lostOf(owner).push(...small);
      }
      small = [];
    };
    const minimal = levels.length > 1 && strict;
    for (const b of sorted) {
      const stands = Math.abs(this.#stand(b, size) - y) < (b.centred ? 0.16 : 0.045) * size + this.slack;
      const main = stands && (b.centred || b.size > 0.87 * size || !elems.length);
      if (main || (b.size > 0.87 * size && !b.centred && !(minimal && Math.abs(b.y - y) > 0.12 * size && Math.abs(b.y - y) < 0.8 * size))) {
        flush(b);
        if (!main && strict) throw new Unsure("letters off the line");
        elems.push({ base: b, sub: [], sup: [], x0: b.x0, x1: b.x1, error: main ? b.error : "letters off the line" });
      } else if (stands && !b.centred && b.size > 0.75 * size) {
        flush();
        elems.push({ base: b, sub: [], sup: [], x0: b.x0, x1: b.x1, error: b.error });
      } else small.push(b);
    }
    flush();
    return elems;
  }

  /** Boxes that no element could take, so that nothing gets lost silently. */
  lost: Box[] = [];

  /** Sort the small boxes after a base into subscript and superscript. */
  #scripts(owner: Elem, small: Box[], y: number, size: number) {
    const base = owner.base;
    const start = owner.x1;
    const reach = Math.max(...small.map((b) => (b.centred ? 0 : b.size))) || most(small, "size");
    const up: Box[] = [];
    const down: Box[] = [];
    const height = (b: Box, s: number) => this.#stand(b, s);
    for (const b of small) {
      const off = (height(b, b.centred ? size : reach) - y) / size;
      if (b.centred || b.size > 0.87 * reach) {
        if (Math.abs(off) < (this.slack > 0.5 ? 0.04 : 0.08)) throw new Unsure("script or not");
        (off > 0 ? up : down).push(b);
        continue;
      }
      // A script of a script: the letter it hangs on has to be right before it, at a fitting height
      const fits = [up, down].filter((side) => {
        const p = side.filter((q) => q.x0 < b.x0 && q.size > b.size * 1.1 || (q.x0 < b.x0 && q.centred)).at(-1);
        if (!p) return false;
        const last = most(side, "x1");
        const d = (b.y - height(p, p.size)) / p.size;
        const tall = p.centred || !!p.tex;
        return d < (tall ? 1.6 : 0.8) && d > (tall ? -1.2 : -0.5) && b.x0 - last < 0.4 * p.size;
      });
      if (!fits.length) {
        // No larger letter around: all scripts are this small
        (off > 0.08 ? up : down).push(b);
        continue;
      }
      if (fits.length > 1) {
        const near = fits.map((side) => {
          const p = side.filter((q) => q.x0 < b.x0).at(-1)!;
          const d = (b.y - p.y) / p.size;
          // Scripts go up by about 0.36 em and down by 0.15 to 0.25 em
          return Math.min(Math.abs(d - 0.38), Math.abs(d + 0.2)) + Math.max(0, b.x0 - most(side, "x1")) / p.size;
        });
        if (Math.abs(near[0] - near[1]) < 0.08) throw new Unsure("script of which letter");
        fits.sort((s, t) => near[fits.indexOf(s)] - near[fits.indexOf(t)]);
      }
      fits[0].push(b);
    }
    const bar = base && !base.tex && /^[∫∮∬∭]$/u.test(base.char);
    for (const side of [up, down]) {
      if (!side.length) continue;
      const first = least(side, "x0");
      if (base && first - start > (bar ? 0.75 : 0.42) * size) throw new Unsure("script far from its letter");
      if (base && start - first > (bar ? 0.9 : 0.6) * size) throw new Unsure("script under its letter");
    }
    owner.sup = this.row(up);
    owner.sub = this.row(down);
    owner.x1 = Math.max(owner.x1, ...small.map((b) => b.x1));
  }
}

const lostBoxes = new WeakMap<Elem, Box[]>();
/** Boxes near an element that could not be read as its scripts. */
export function lostOf(elem: Elem): Box[] {
  let list = lostBoxes.get(elem);
  if (!list) lostBoxes.set(elem, (list = []));
  return list;
}

/** Every glyph of an element, scripts and insides included. */
export function glyphsOf(elem: Elem): Glyph[] {
  return [...(elem.base?.glyphs ?? []), ...elem.sub.flatMap(glyphsOf), ...elem.sup.flatMap(glyphsOf), ...lostOf(elem).flatMap((b) => b.glyphs)];
}

export { rowSize, FENCE };
