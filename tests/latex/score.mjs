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
const wrap = (tokens) => tokens.join(" ");

/** Letters of one alphabet, one key each. Digits and signs have no alphabet unless they are bold. */
function characters(text, variant) {
  return [...text.normalize("NFC")]
    .filter((ch) => !/[\s\u2061-\u2064\u200b\ufe00-\ufe0f]/u.test(ch))
    .map((ch) => SAME[ch] ?? ch)
    .map((ch) => (/\p{L}/u.test(ch) ? `${variant}:${ch}` : /[bt]/u.test(variant[0]) && /\d/u.test(ch) ? `${variant}:${ch}` : ch));
}

/** Attach scripts to the last symbol of the base, which is what they print next to. */
function script(base, sub, sup) {
  const last = base.pop() ?? "";
  const m = /^script\((.*)\)$/su.exec(last);
  let old = null;
  if (m) old = scripts.get(last);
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
  // KaTeX leaves the invisible sign of a function name among the parts of an accent
  const kids = node.children.filter((k) => (typeof k === "string" ? k.trim() : !(/^m(over|under)$/u.test(node.tag) && node.children.length > 2 && textOf(k) === "\u2061")));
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
        return [`${node.tag === "munder" && ACCENTS[mark] === "bar" ? "underline" : ACCENTS[mark]}(${wrap(base)})`];
      }
      const under = node.tag === "mover" ? [] : keys(kids[1]);
      const over = node.tag === "mover" ? keys(kids[1]) : node.tag === "munderover" ? keys(kids[2]) : [];
      if (isLimitBase(base)) return script(base, under, over);
      const inner = stacks.get(base[0]) ?? { base: ({ "⟶": "→", "⟵": "←" })[base[0]] ?? wrap(base), under: [], over: [] };
      const whole = { base: inner.base, under: [...inner.under, ...under], over: [...inner.over, ...over] };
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
      const aligned = /^(0em ?)+$/u.test(node.attrs.columnspacing ?? "") || /^(right left ?)+$/u.test(node.attrs.columnalign ?? "");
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
      return [`table(${rows.join(" // ")})`];
    }
    default:
      return all();
  }
}

/** The formula as a list of keys, one per symbol or structure of its main line. Throws on invalid LaTeX. */
export function formulaKey(tex, display = false) {
  const html = katex.renderToString(tex.replace(/\\(?:label|tag)\*?\{[^}]*\}|\\nonumber|\\notag/gu, ""), {
    output: "mathml",
    displayMode: display,
    throwOnError: true,
    strict: false,
  });
  return keys(parseXml(html));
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
  // A formula of several lines may be copied as several formulas
  const displays = (parts) => parts.reduce((n, p) => n + (p.math && p.display ? p.lines : 0), 0);

  if (want.length === got.length && want.every((k, i) => k === got[i])) {
    return displays(expected) === displays(actual) && sameSpaces(expected, actual) ? "correct" : "wrong";
  }

  // Every formula written as LaTeX has to be a true part of the source, in the right order
  let from = 0;
  for (const part of actual) {
    if (!part.math) continue;
    const at = indexOfRun(want, part.keys, from);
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
  const whole = /^\s*\\begin\{(aligned|gathered|split)\}([\s\S]*)\\end\{\1\}\s*(?:\\tag\{[^}]*\})?\s*$/u.exec(tex);
  if (!whole) return [tex];
  // Only a line break outside of every inner environment and group ends a line
  const lines = [""];
  let depth = 0;
  for (const [token] of whole[2].matchAll(/\\begin\{[^}]*\}|\\end\{[^}]*\}|\\\\(?:\[[^\]]*\])?|\\[\s\S]|[\s\S]/gu)) {
    if (/^\\begin|^\{$/u.test(token)) depth++;
    if (/^\\end|^\}$/u.test(token)) depth--;
    if (depth === 0 && token.startsWith("\\\\")) lines.push("");
    else if (!(depth === 0 && token === "&")) lines[lines.length - 1] += token;
  }
  return lines.filter((line) => line.trim());
}

/**
 * Formula by formula, how a whole document was copied. "correct", "fallback" and "wrong" count its
 * formulas; "extra" counts formulas in the copy that are prose in the document.
 */
export function scoreDocument(source, copied) {
  const read = (text) =>
    splitMath(text)
      .filter((part) => part.math)
      .map((part) => {
        try {
          return { ...part, keys: linesOf(part.tex).flatMap((line) => formulaKey(line, part.display)) };
        } catch {
          return { ...part, keys: ["invalid"] };
        }
      })
      .filter((part) => part.keys.length);
  const want = read(source.replace(/(?<!\\)%.*$/gmu, ""));
  const got = read(copied);

  // The longest common order of formulas. One formula may be copied as several displays in a row.
  const same = (a, from, to) => {
    const keys = got.slice(from, to).flatMap((g) => g.keys);
    return keys.length === a.keys.length && keys.every((k, i) => k === a.keys[i]) && got.slice(from, to).every((g) => g.display === a.display);
  };
  const best = Array.from({ length: want.length + 1 }, () => new Array(got.length + 1).fill(0));
  const step = Array.from({ length: want.length + 1 }, () => new Array(got.length + 1).fill(0));
  for (let i = want.length - 1; i >= 0; i--) {
    for (let j = got.length - 1; j >= 0; j--) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1]);
      for (let n = 1; n <= (want[i].display ? 12 : 1) && j + n <= got.length; n++) {
        if (best[i + 1][j + n] + 1 > best[i][j] && same(want[i], j, j + n)) [best[i][j], step[i][j]] = [best[i + 1][j + n] + 1, n];
      }
    }
  }
  const gaps = [{ want: [], got: [] }];
  let correct = 0;
  for (let i = 0, j = 0; i < want.length || j < got.length; ) {
    if (i < want.length && j < got.length && step[i][j]) {
      correct++;
      j += step[i++][j];
      gaps.push({ want: [], got: [] });
    } else if (j >= got.length || (i < want.length && best[i + 1][j] >= best[i][j + 1])) gaps.at(-1).want.push(want[i++]);
    else gaps.at(-1).got.push(got[j++]);
  }
  // What stands elsewhere, such as in a footnote
  for (const gap of gaps) {
    gap.want = gap.want.filter((a) => {
      for (const other of gaps) {
        const at = other.got.findIndex((g) => g.display === a.display && g.keys.join(" ") === a.keys.join(" "));
        if (at < 0) continue;
        other.got.splice(at, 1);
        correct++;
        return false;
      }
      return true;
    });
  }
  const problems = [];
  let [fallback, wrong, extra] = [0, 0, 0];
  for (const gap of gaps) {
    // A true part of a formula, with the rest as characters, says nothing wrong
    const bad = gap.got.filter((g) => !gap.want.some((a) => g.display === a.display && indexOfRun(a.keys, g.keys, 0) >= 0));
    const n = Math.min(bad.length, gap.want.length);
    wrong += n;
    fallback += gap.want.length - n;
    extra += bad.length - n;
    if (gap.want.length || bad.length) problems.push({ kind: bad.length ? (gap.want.length ? "wrong" : "extra") : "fallback", source: gap.want.map((a) => a.tex.trim()), copied: gap.got.map((g) => g.tex) });
  }
  return { formulas: want.length, correct, fallback, wrong, extra, problems };
}
