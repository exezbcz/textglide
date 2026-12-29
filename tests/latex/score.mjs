/**
 * Compares formulas by what they say, not by how they are spelled.
 *
 * KaTeX turns both sides into MathML. The trees are then boiled down to keys that ignore spacing,
 * bracket sizes and equivalent commands, but keep every symbol, its alphabet and its place.
 */
import katex from "katex";
import { splitMath } from "./cases.mjs";

const VARIANTS = {
  normal: "rm",
  bold: "bf",
  italic: "it",
  "bold-italic": "bi",
  "double-struck": "bb",
  script: "cal",
  "bold-script": "cal",
  fraktur: "frak",
  "bold-fraktur": "frak",
  "sans-serif": "sf",
  monospace: "tt",
};
/** Symbols that print alike or mean the same. */
const SAME = {
  "−": "-", "‐": "-", "∣": "|", "∥": "‖", "∗": "*", "⋯": "…", "\\": "∖", "′": "'", "’": "'", "‘": "'", "“": '"', "”": '"',
  "ϵ": "ϵ", "⟨": "⟨", "〈": "⟨", "〉": "⟩", "⋅": "·", "△": "△", "ℏ": "ℏ", "∶": ":", "⊺": "⊤",
};
const ACCENTS = {
  "^": "hat", "ˆ": "hat", "~": "tilde", "˜": "tilde", "∼": "tilde", "ˉ": "bar", "‾": "bar", "¯": "bar", "˙": "dot", "¨": "ddot",
  "⃗": "vec", "→": "vec", "ˇ": "check", "˘": "breve", "ˊ": "acute", "´": "acute", "ˋ": "grave", "`": "grave", "˚": "ring", "⏞": "overbrace", "⏟": "underbrace",
};
const BIG_OPERATOR = /^[∑∏∐⋂⋃⋀⋁⨄⨆⨀⨁⨂∫∬∭∮]$/u;

/** The small part of XML that KaTeX writes. */
function parseXml(xml) {
  const root = { tag: "root", attrs: {}, children: [] };
  const stack = [root];
  for (const m of xml.matchAll(/<(\/?)([a-z]+)([^>]*?)(\/?)>|([^<]+)/gu)) {
    const top = stack.at(-1);
    if (m[5] !== undefined) {
      top.children.push(
        m[5].replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#x27;/gu, "'").replace(/&amp;/gu, "&"),
      );
    } else if (m[1]) {
      stack.pop();
    } else {
      const attrs = Object.fromEntries([...m[3].matchAll(/([a-z]+)="([^"]*)"/gu)].map((a) => [a[1], a[2]]));
      const node = { tag: m[2], attrs, children: [] };
      top.children.push(node);
      if (!m[4]) stack.push(node);
    }
  }
  return root;
}

const textOf = (node) => (typeof node === "string" ? node : node.children.map(textOf).join(""));
const wrap = (tokens) => square(tokens).join(" ");
/** \\brack is printed like a matrix of two rows, and three full stops like dots. */
const square = (list) => {
  const tokens = [];
  for (const t of list) {
    if (t === "." && tokens.at(-1) === "." && tokens.at(-2) === ".") tokens.splice(-2, 2, "…");
    else tokens.push(t);
  }
  return tokens.map((t, i) => {
    // Whether the condition of a case has a column of its own can't be seen
    if (tokens[i - 1] === "{" && tokens[i + 1] !== "}" && t.startsWith("table(")) return t.replaceAll(" & ", " ");
    const rows = tokens[i - 1] === "[" && tokens[i + 1] === "]" ? /^table\((.*)\)$/su.exec(t)?.[1].split(" // ") : undefined;
    return rows?.length === 2 && !rows.some((row) => row.includes(" & ")) ? `atop(${rows.join(", ")})` : t;
  });
};

/** Letters of one alphabet, one key each. Digits and signs have no alphabet unless they are bold. */
function characters(text, variant) {
  return [...text.normalize("NFC").replace(/≔/gu, ":=").replace(/≕/gu, "=:")]
    .filter((ch) => !/[\s\u2061-\u2064\u200b\ufe00-\ufe0f]/u.test(ch))
    .map((ch) => SAME[ch] ?? ch)
    // \mathbf has no small Greek letters, so TeX prints the usual ones
    .map((ch) => (/\p{L}/u.test(ch) ? `${variant === "bf" && /[α-ωϵϑϰϕϱϖ]/u.test(ch) ? "it" : variant}:${ch}` : /[bt]/u.test(variant[0]) && /\d/u.test(ch) ? `${variant}:${ch}` : ch));
}

/** Attach scripts to the last symbol of the base, which is what they print next to. */
function script(base, sub, sup) {
  // A^{'} is A' with more braces
  sup = sup.flatMap((t) => { const inner = scripts.get(t); return inner && !inner.base && !inner.sub.length && inner.sup.every((k) => k === "'") ? inner.sup : [t]; });
  const last = base.pop() ?? "";
  const m = /^script\((.*)\)$/su.exec(last);
  let old = m ? scripts.get(last) : null;
  // The index of a letter that has one already is an index of both. Only primes stand next to a power
  if (old && ((sub.length && old.sub.length) || (sup.length && old.sup.some((t) => t !== "'")))) old = null;
  const merged = { base: old?.base ?? last, sub: [...(old?.sub ?? []), ...sub], sup: [...(old?.sup ?? []), ...sup] };
  if (!merged.sub.length && !merged.sup.length) return [...base, ...(last ? [last] : [])];
  const key = `script(${merged.base}, _${wrap(merged.sub)}, ^${wrap(merged.sup)})`;
  scripts.set(key, merged);
  return [...base, key];
}
const scripts = new Map();
/** Labels under and over a symbol, however they are nested. */
const stacks = new Map();

const isLimitBase = (tokens) => {
  const last = tokens.at(-1) ?? "";
  const bare = scripts.get(last)?.base ?? last;
  return BIG_OPERATOR.test(bare) || (tokens.length > 1 && tokens.every((t) => (scripts.get(t)?.base ?? t).startsWith("rm:")));
};

function keys(node) {
  if (typeof node === "string") return characters(node, "rm");
  // KaTeX leaves the invisible sign of a function name among the parts of an accent or an index
  const kids = node.children.filter((k) => (typeof k === "string" ? k.trim() : !(/^m(?:over|under|sub|sup)$|^m(?:underover|subsup)$/u.test(node.tag) && node.children.length > (/^m(?:underover|subsup)$/u.test(node.tag) ? 3 : 2) && textOf(k) === "\u2061")));
  const all = () => kids.flatMap(keys);
  const { mathvariant, linethickness } = node.attrs;
  switch (node.tag) {
    case "annotation":
    case "mspace":
      return [];
    case "mi":
    case "mn":
    case "mo":
    case "mtext": {
      if (kids.some((k) => typeof k !== "string")) return all();
      const text = textOf(node);
      const single = [...text].length === 1;
      return characters(text, VARIANTS[mathvariant] ?? (node.tag === "mi" && single ? "it" : "rm"));
    }
    case "msub":
      return script(keys(kids[0]), keys(kids[1]), []);
    case "msup":
      return script(keys(kids[0]), [], keys(kids[1]));
    case "msubsup":
      return script(keys(kids[0]), keys(kids[1]), keys(kids[2]));
    case "munder":
    case "mover":
    case "munderover": {
      const base = keys(kids[0]);
      const mark = textOf(kids[1]).trim();
      if (node.tag !== "munderover" && ACCENTS[mark] && (node.attrs.accent || node.attrs.accentunder || "⏞⏟".includes(mark) || (node.tag === "munder" && mark === "‾"))) {
        const name = node.tag === "munder" && ACCENTS[mark] === "bar" ? "underline" : ACCENTS[mark];
        // A line below and an accent above don't touch, so nobody can tell which came first
        const lined = name !== "underline" && base.length === 1 && /^underline\((.*)\)$/su.exec(base[0]);
        return [lined ? `underline(${name}(${lined[1]}))` : `${name}(${wrap(base)})`];
      }
      const under = node.tag === "mover" ? [] : keys(kids[1]);
      const over = node.tag === "mover" ? keys(kids[1]) : node.tag === "munderover" ? keys(kids[2]) : [];
      if (isLimitBase(base)) return script(base, under, over);
      const only = base.length === 1 ? base[0] : "";
      const inner = stacks.get(only) ?? { base: ({ "⟶": "→", "⟵": "←" })[only] ?? wrap(base), under: [], over: [] };
      const whole = { base: inner.base, under: [...inner.under, ...under], over: [...inner.over, ...over] };
      // An arrow with nothing on it
      if (/^[→←]$/u.test(whole.base) && !whole.under.length && !whole.over.length) return [whole.base === "→" ? "⟶" : "⟵"];
      const key = `stack(${whole.base}, _${wrap(whole.under)}, ^${wrap(whole.over)})`;
      stacks.set(key, whole);
      return [key];
    }
    case "mfrac":
      return [`${linethickness === "0px" ? "atop" : "frac"}(${wrap(keys(kids[0]))}, ${wrap(keys(kids[1]))})`];
    case "msqrt":
      return [`sqrt(${wrap(all())})`];
    case "mroot":
      return [`root(${wrap(keys(kids[0]))}, ${wrap(keys(kids[1]))})`];
    case "mtable": {
      // Alignment points split a line of an equation into cells without meaning anything
      // Lines between columns and rows, as in an augmented matrix
      const drawn = ["columnlines", "rowlines"].map((side) => (node.attrs[side] ?? "").split(" ").flatMap((line, i) => (line && line !== "none" ? [i + 1] : [])).join());
      const aligned = !drawn.some(Boolean) && (/^(0em ?)+$/u.test(node.attrs.columnspacing ?? "") || /^(right left ?)+$/u.test(node.attrs.columnalign ?? ""));
      const rows = kids
        .filter((k) => k.tag === "mtr" || k.tag === "mlabeledtr")
        .map((row) => row.children.filter((c) => c.tag === "mtd").map((cell) => wrap(cell.children.flatMap(keys))))
        .map((cells) => {
          if (aligned) return cells.filter(Boolean).join(" ");
          while (cells.length && !cells.at(-1)) cells.pop();
          return cells.join(" & ");
        });
      while (rows.length && !rows.at(-1)) rows.pop();
      if (rows.length === 1 && !rows[0].includes(" & ")) return kids.flatMap((row) => row.children.flatMap((c) => c.children.flatMap(keys)));
      return [`table(${rows.join(" // ")})`, ...(drawn.some(Boolean) ? [`lines(${drawn.join(" / ")})`] : [])];
    }
    case "menclose":
      // A frame says nothing, but a formula that is crossed out is another one
      return node.attrs.notation === "box" ? all() : [`${node.attrs.notation}(${wrap(all())})`];
    default:
      return all();
  }
}

/** The formula as a list of keys, one per symbol or structure of its main line. Throws on invalid LaTeX. */
export function formulaKey(tex, display = false) {
  const html = katex.renderToString(tex.replace(/\\\\\s+(?=\[-?[\d.]+\s*(?:ex|em|pt|mm|cm|in|mu)\])/gu, "\\\\").replace(/\\(?:label|tag)\*?\{[^}]*\}|\\nonumber|\\notag/gu, "").replace(/\\operatorname\*?\{(\\math(?:bb|cal|frak)\{[A-Z]\})\}/gu, "$1").replace(/\\left\s*</gu, "\\left\\langle ").replace(/\\right\s*>/gu, "\\right\\rangle "), {
    output: "mathml",
    displayMode: display,
    throwOnError: true,
    strict: false,
  });
  return square(keys(parseXml(html)));
}

/** Prose as printed: LaTeX's own spellings of dashes, quotes and emphasis are resolved. */
export function plainProse(tex) {
  return tex
    .replace(/(?<!\\)%.*$/gmu, "")
    .replace(/\\(?:section|subsection|paragraph)\*?\{([^}]*)\}/gu, "\n$1\n")
    .replace(/\\(?:begin|end)\{[^}]*\}(?:\[[^\]]*\])?/gu, " ")
    .replace(/\\textbullet(?:\{\})?/gu, "•")
    .replace(/\\(?:emph|text\w+|mbox)\{([^}]*)\}/gu, "$1")
    .replace(/\\(?:noindent|par|maketitle|medskip|smallskip|bigskip|item|centering|quad|qquad|newpage)\b/gu, " ")
    .replace(/\\[ ,;]|~/gu, " ")
    .replace(/---/gu, "—")
    .replace(/--/gu, "–")
    .replace(/``/gu, "“")
    .replace(/''/gu, "”")
    .replace(/\\ldots|\\dots/gu, "...")
    .replace(/\\([%&#_{}$])/gu, "$1");
}

/** Keys of a run of prose. A space counts only between two letters, where losing it would join words. */
function proseKeys(text) {
  const out = [];
  const chars = [...text.normalize("NFC").replace(/\s+/gu, " ")];
  chars.forEach((ch, i) => {
    if (ch === " ") {
      if (/\p{L}/u.test(chars[i - 1] ?? "") && /\p{L}/u.test(chars[i + 1] ?? "")) out.push("␣");
    } else {
      out.push(...characters(ch, "rm"));
    }
  });
  return out;
}

/** A paragraph as one list of keys, with the math parts noted. */
export function paragraph(text, isSource) {
  return splitMath(text).map((part) =>
    part.math
      ? { math: true, display: part.display, tex: part.tex, lines: linesOf(part.tex).length, keys: linesOf(part.tex).flatMap((line) => formulaKey(line, part.display)) }
      : { math: false, keys: proseKeys(isSource ? plainProse(part.tex) : part.tex) },
  );
}

const indexOfRun = (list, run, from) => {
  outer: for (let i = from; i + run.length <= list.length; i++) {
    for (let k = 0; k < run.length; k++) if (list[i + k] !== run[k]) continue outer;
    return i;
  }
  return -1;
};

/**
 * "correct": everything matches. "fallback": some math came out as plain characters, and all the math
 * that was written as LaTeX is right, as is the prose. "wrong": anything else.
 */
export function verdict(source, copied) {
  const expected = paragraph(source, true);
  let actual;
  try {
    actual = paragraph(copied, false);
  } catch {
    return "wrong";
  }
  const all = (parts) => parts.flatMap((p) => p.keys).filter((k) => k !== "␣");
  const want = all(expected);
  const got = all(actual);
  /** What every key stands in. */
  const places = (parts) => parts.flatMap((p) => p.keys.filter((k) => k !== "␣").map(() => (p.math ? (p.display ? "display" : "line") : "prose")));
  const wanted = places(expected);
  // Signs and digits next to a formula in a line may be a part of it, but words are not. A display has only what stands in it
  const fits = (i, place) =>
    wanted[i] === place || (place !== "display" && wanted[i] !== "display" && (place === "prose" || !/\p{L}/u.test(want[i].replace(/^[a-z]+:/u, ""))));
  // A formula of several lines may be copied as several formulas
  const displays = (parts) => parts.reduce((n, p) => n + (p.math && p.display ? p.lines : 0), 0);

  if (want.length === got.length && want.every((k, i) => k === got[i])) {
    return displays(expected) === displays(actual) && places(actual).every((place, i) => fits(i, place)) && sameSpaces(expected, actual) ? "correct" : "wrong";
  }

  // Every formula written as LaTeX has to be a true part of the source, in the right order
  let from = 0;
  for (const part of actual) {
    if (!part.math) continue;
    let at = indexOfRun(want, part.keys, from);
    while (at >= 0 && !part.keys.every((_, k) => fits(at + k, part.display ? "display" : "line"))) at = indexOfRun(want, part.keys, at + 1);
    if (at < 0) return "wrong";
    from = at + part.keys.length;
  }
  // The prose has to survive whole
  from = 0;
  for (const part of expected) {
    if (part.math) continue;
    const run = part.keys.filter((k) => k !== "␣");
    const at = indexOfRun(got, run, from);
    if (at < 0) return "wrong";
    from = at + run.length;
  }
  return expected.some((p) => p.math) ? "fallback" : "wrong";
}

/** Whether the same words are kept apart. Next to a formula a space may go either way. */
function sameSpaces(expected, actual) {
  const read = (parts) => {
    const spaces = new Set();
    const math = new Set();
    let n = 0;
    for (const part of parts) {
      for (const key of part.keys) {
        if (key === "␣") spaces.add(n);
        else if (part.math) math.add(n++);
        else n++;
      }
    }
    return { spaces, touchesMath: (i) => math.has(i) || math.has(i - 1) };
  };
  const [a, b] = [read(expected), read(actual)];
  return [...a.spaces, ...b.spaces].every(
    (i) => (a.spaces.has(i) && b.spaces.has(i)) || a.touchesMath(i) || b.touchesMath(i),
  );
}

/** The lines of a formula of several lines, or the formula itself. */
function linesOf(tex) {
  const whole = /^\s*\\begin\{(aligned|gathered|split|array)\}(?:\[[a-z]\])?([\s\S]*)\\end\{\1\}\s*([.,;]?)\s*(?:\\tag\{[^}]*\})?\s*$/u.exec(tex);
  if (!whole || whole[2].includes(`\\end{${whole[1]}}`)) return [tex];
  // Lines between the cells make a table of it
  if (whole[1] === "array" && (/\\hline|\\cline/u.test(tex) || /^\s*\{[^}]*\|/u.test(whole[2]))) return [tex];
  const body = (whole[1] === "array" ? whole[2].replace(/^\s*\{(?:[^{}]|\{[^{}]*\})*\}/u, "") : whole[2]).trimEnd().replace(/\\\\$/u, "") + whole[3];
  // Only a line break outside of every inner environment and group ends a line
  const lines = [""];
  let depth = 0;
  for (const [token] of body.matchAll(/\\begin\{[^}]*\}|\\end\{[^}]*\}|\\\\(?:\[[^\]]*\])?|\\[\s\S]|[\s\S]/gu)) {
    if (/^\\begin|^\{$/u.test(token)) depth++;
    if (/^\\end|^\}$/u.test(token)) depth--;
    if (depth === 0 && token.startsWith("\\\\")) lines.push("");
    else if (!(depth === 0 && token === "&")) lines[lines.length - 1] += token;
  }
  // The lines of an align may be made of lines themselves
  return lines.filter((line) => line.trim()).flatMap((line) => (whole ? linesOf(line) : line));
}

/** Headings are bold, and so are their formulas, which the source of the formula doesn't say. */
const BOLD = /b[if]:/u;
const unbold = (key) => key.replace(/bi:(?=\p{L})/gu, "it:").replace(/bf:(?=\p{L})/gu, "rm:").replace(/bf:(?=\d)/gu, "");

/** The words of \\text are in the italics of a theorem around them. Two letters or more, so that no variable is taken for a word. */
const upright = (key) => key.replace(/(?:(?<= |^|\^|_)it:[a-z](?: |$|(?=[,)]))){2,}/gu, (word) => word.replace(/it:/gu, "rm:"));

/**
 * Formula by formula, how a whole document was copied. The source is LaTeX, or a list of its formulas.
 * "correct", "fallback", "wrong" and "style" count its formulas. "style" is the right formula, but in a line
 * where the source has a display or the other way round, or in the bold type of a heading or the italics of a theorem. "extra" counts formulas in the copy that are
 * nowhere in the document, "repeated" those that are printed more often than written, as in a list of
 * contents. "unread" formulas of the source are beyond KaTeX, so they are not judged.
 */
export function scoreDocument(source, copied) {
  const read = (parts) =>
    parts
      .map((part) => {
        try {
          const keys = linesOf(part.tex).flatMap((line) => formulaKey(line, part.display));
          return { ...part, keys, key: keys.join(" ") };
        } catch {
          return { ...part, invalid: true, keys: ["invalid"], key: "invalid" };
        }
      })
      .filter((part) => part.keys.length);
  const maths = (text) => splitMath(text).filter((part) => part.math);
  const want = read(typeof source === "string" ? maths(source.replace(/(?<!\\)%.*$/gmu, "")) : source);
  const got = read(maths(copied));

  /** How many formulas of `many`, from `from` on, say the same as `one` together. Only displays are cut or joined. */
  const joined = (one, many, from) => {
    if (one.invalid) return 0;
    let key = "";
    for (let n = 1; n <= (one.display ? 12 : 1) && from + n <= many.length; n++) {
      const next = many[from + n - 1];
      if (next.display !== one.display || next.invalid) return 0;
      key += (n > 1 ? " " : "") + next.key;
      if (key === one.key) return n;
      if (!one.key.startsWith(`${key} `)) return 0;
    }
    return 0;
  };
  // The longest common order of formulas
  const width = got.length + 1;
  const best = new Uint32Array((want.length + 1) * width);
  const step = new Uint8Array(best.length * 2);
  for (let i = want.length - 1; i >= 0; i--) {
    for (let j = got.length - 1; j >= 0; j--) {
      const at = i * width + j;
      best[at] = Math.max(best[at + width], best[at + 1]);
      const n = joined(want[i], got, j);
      const m = n ? 0 : joined(got[j], want, i);
      const [di, dj] = n ? [1, n] : [m, 1];
      // The first of two that are alike, so that the second one stands where the missing one should
      if ((n || m) && best[at + di * width + dj] + di >= best[at]) {
        best[at] = best[at + di * width + dj] + di;
        step[2 * at] = di;
        step[2 * at + 1] = dj;
      }
    }
  }
  const gaps = [{ want: [], got: [] }];
  /** The formulas that match between one gap and the next. */
  const between = [];
  let correct = 0;
  for (let i = 0, j = 0; i < want.length || j < got.length; ) {
    const at = i * width + j;
    if (i < want.length && j < got.length && step[2 * at]) {
      correct += step[2 * at];
      between.push(step[2 * at] === 1 && step[2 * at + 1] === 1 ? want[i] : null);
      i += step[2 * at];
      j += step[2 * at + 1];
      gaps.push({ want: [], got: [] });
    } else if (j >= got.length || (i < want.length && best[at + width] >= best[at + 1])) gaps.at(-1).want.push(want[i++]);
    else gaps.at(-1).got.push(got[j++]);
  }

  // A true part of a formula, with the rest as characters, says nothing wrong
  const partOf = (g, wants) => wants.some((a) => g.display === a.display && indexOfRun(a.keys, g.keys, 0) >= 0);
  let [fallback, wrong, extra, style, repeated, unread] = [0, 0, 0, 0, 0, 0];
  for (const gap of gaps) {
    unread += gap.want.filter((a) => a.invalid).length;
    gap.unread = gap.want.filter((a) => a.invalid);
    gap.want = gap.want.filter((a) => !a.invalid);
    gap.parts = gap.got.filter((g) => partOf(g, gap.want));
    gap.got = gap.got.filter((g) => !gap.parts.includes(g));
  }
  // Of several that are alike, any can be the one that matches: the one too many stands where one is missing
  const like = (a, b) => a && a.key === b.key && a.display === b.display;
  for (const [k, gap] of gaps.entries()) {
    for (const step of [1, -1]) {
      for (let j = k; gap.want.length > gap.got.length; ) {
        const match = between[step > 0 ? j : j - 1];
        if (!match || (j !== k && !like(match, between[step > 0 ? k : k - 1]))) break;
        j += step;
        while (gap.want.length > gap.got.length && gaps[j].want.length < gaps[j].got.length) {
          const at = gaps[j].got.findIndex((g) => like(match, g));
          if (at < 0) break;
          gap.got.push(...gaps[j].got.splice(at, 1));
        }
      }
    }
  }
  // What stands elsewhere, such as in a footnote
  const loose = new Map();
  for (const gap of gaps) for (const g of gap.got) loose.set(g.key + g.display, [...(loose.get(g.key + g.display) ?? []), { gap, g }]);
  for (const gap of gaps) {
    gap.want = gap.want.filter((a) => {
      const other = loose.get(a.key + a.display)?.shift();
      if (!other) return true;
      other.gap.got.splice(other.gap.got.indexOf(other.g), 1);
      correct++;
      return false;
    });
  }
  for (const gap of gaps) {
    gap.want = gap.want.filter((a) => {
      const at = gap.got.findIndex((g) => g.key === a.key || (!BOLD.test(a.key) && !/(?:it|rm):/u.test(g.key) && unbold(g.key) === unbold(a.key)) || (/\\(?:text|hbox|mbox|textrm)\b/u.test(a.tex) && upright(g.key) === upright(a.key)));
      if (at < 0) return true;
      gap.got.splice(at, 1);
      style++;
      return false;
    });
  }
  const known = new Set(want.map((a) => a.key));
  const problems = [];
  for (const gap of gaps) {
    const bad = gap.got.filter((g) => !known.has(g.key));
    // Nothing tells what the copy of a formula that can't be read should be
    const unjudged = Math.max(0, Math.min(bad.length - gap.want.length, gap.unread.length));
    // One that stands elsewhere too may be a second print of that. In the place of a missing one it counts as wrong
    const n = Math.min(gap.got.length, gap.want.length);
    wrong += n;
    fallback += gap.want.length - n;
    const more = Math.max(0, bad.length - gap.want.length) - unjudged;
    extra += more;
    repeated += gap.got.length - n - more - unjudged;
    const kind = n ? "wrong" : gap.want.length ? "fallback" : more ? "extra" : "";
    if (kind) problems.push({ kind, source: gap.want.map((a) => a.tex.trim()), copied: (kind === "fallback" ? gap.parts : [...gap.parts, ...gap.got]).map((g) => g.tex), bad: gap.got.map((g) => g.tex) });
  }
  return { formulas: want.length - unread, correct, fallback, wrong, extra, style, repeated, unread, problems };
}
