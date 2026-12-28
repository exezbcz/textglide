/** Formulas that a tagged PDF spells out itself, as MathML. Nothing has to be guessed there. */
import { unstyle, type Alphabet } from "./glyphs.ts";
import { ACCENTS } from "./parse.ts";
import { character, commandOf, FUNCTIONS, join, root, sub, sup, symbolOf, texRows, unclear, Unsure, type Kind } from "./write.ts";

/** A formula the PDF spells out: its LaTeX and the marked content it covers. */
export type GivenFormula = { tex: string; display: boolean | undefined; marks: ReadonlySet<number> };

type Node = { tag: string; attrs: Map<string, string>; children: Array<Node | string>; pieces?: Piece[] };

/** No formula is written that long, or in brackets that deep. What a PDF holds can be made up to stall the page. */
const LONGEST = 200_000;
const DEEPEST = 200;

const ENTITIES = new Map(Object.entries({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" }));
const decode = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/giu, (_, hex, dec, name) => {
    const code = parseInt(hex ?? dec, hex ? 16 : 10);
    const char = name ? ENTITIES.get(name) : code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
    if (!char) throw new Unsure(`entity ${name ?? code}`);
    return char;
  });

/** The text without what stands between two marks, such as comments. */
function without(text: string, open: string, close: string): string {
  let out = "";
  for (let at = 0; ; ) {
    const from = text.indexOf(open, at);
    if (from < 0) return out + text.slice(at);
    const to = text.indexOf(close, from + open.length);
    if (to < 0) throw new Unsure("broken MathML");
    out += text.slice(at, from);
    at = to + close.length;
  }
}

function parse(xml: string): Node {
  if (xml.length > LONGEST) throw new Unsure("too long");
  const root: Node = { tag: "", attrs: new Map(), children: [] };
  const stack = [root];
  const clean = without(without(without(xml, "<!--", "-->"), "<?", "?>"), "<!DOCTYPE", ">");
  let end = 0;
  for (const { index, 0: found, 1: closing, 2: name, 3: attributes, 4: empty, 5: text } of clean.matchAll(/<(\/?)([\w:.-]+)(?![\w:.-])((?:[^<>"']|"[^"<]*"|'[^'<]*')*?)(\/?)>|([^<]+)/gu)) {
    // Nothing is skipped, such as a "<" that starts no tag
    if (index !== end) throw new Unsure("broken MathML");
    end += found.length;
    const top = stack.at(-1)!;
    if (text !== undefined) {
      if (text.trim()) top.children.push(decode(text));
    } else if (closing) {
      if (stack.length < 2 || stack.pop()!.tag !== name.replace(/^.*:/u, "")) throw new Unsure("broken MathML");
    } else {
      const attrs: Node["attrs"] = new Map();
      for (const [, key, a, b] of attributes.matchAll(/(?<![\w:.-])([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) attrs.set(key, decode(a ?? b));
      // A style given to a group holds for its letters
      const style = top.attrs.get("mathvariant");
      if (style && !attrs.has("mathvariant")) attrs.set("mathvariant", style);
      const node: Node = { tag: name.replace(/^.*:/u, ""), attrs, children: [] };
      top.children.push(node);
      if (!empty && stack.push(node) > DEEPEST) throw new Unsure("too deep");
    }
  }
  if (stack.length > 1 || end < clean.length) throw new Unsure("broken MathML");
  return root;
}

const VARIANTS = new Map<string | undefined, Alphabet>(Object.entries({
  normal: "rm", italic: "it", bold: "bf", "bold-italic": "bi", "double-struck": "bb", script: "cal", fraktur: "frak", "sans-serif": "sf", monospace: "tt",
}));
/** Styles there are in MathML and not here. Without them the letter would be another one. */
const OTHER_VARIANTS = /^(?:bold-(?:script|fraktur|sans-serif)|sans-serif-(?:bold-)?italic|initial|tailed|looped|stretched)$/u;
const OPENING = "([{⟨⌊⌈";
const CLOSING = ")]}⟩⌋⌉";

/** A piece of a row: its LaTeX, what kind of symbol it is, and the plain character if it is one. `low` and `high`: what stands there already. */
type Piece = { tex: string; kind: Kind; char: string; node?: Node; low?: string; high?: string };

const elements = (node: Node) => node.children.filter((c): c is Node => typeof c !== "string");
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));
/** Characters that only steer spacing or reading aloud. */
const tidy = (text: string) => text.replace(/[\u2061-\u2064\u200b\ufe00-\ufe0f]/gu, "").trim();

function letters(text: string, alphabet: Alphabet): string {
  return [...text].reduce((out, ch) => {
    const styled = unstyle(ch);
    const char = ({ "∶": ":", "⟂": "⊥", "∆": "Δ", "µ": "μ", "\u00a0": " ", "‾": "¯" } as Record<string, string>)[ch] ?? ch;
    if (styled && !styled[1]) throw new Unsure(`the style of ${ch}`);
    return char === " " ? `${out}\\ ` : join(out, styled ? character(styled[0], styled[1]!) : character(char, alphabet));
  }, "");
}

/** Kept on the node: a base is asked for twice, and in nested ones that would double with every level. */
const pieces = (node: Node): Piece[] => (node.pieces ??= readPieces(node));

function readPieces(node: Node): Piece[] {
  const kids = elements(node);
  const need = (n: number) => {
    if (kids.length !== n) throw new Unsure(`${node.tag} with ${kids.length} parts`);
    return kids.map((k) => row([k]));
  };
  const one = (tex: string, kind: Kind = "ord", char = ""): Piece[] => [{ tex, kind, char, node }];
  const token = /^(?:mi|mn|mo|mtext)$/u.test(node.tag);
  if (/newline$/u.test(node.attrs.get("linebreak") ?? "")) throw new Unsure("two lines");
  if ((!token || kids.length) && node.children.length > kids.length) throw new Unsure("text outside of a symbol");
  if (token && kids.length) return kids.flatMap(pieces);
  switch (node.tag) {
    case "math": case "mrow": case "mstyle": case "mpadded": case "mtd":
      return kids.flatMap(pieces);
    case "semantics":
      return kids.slice(0, 1).flatMap(pieces);
    case "mspace": case "malignmark": case "maligngroup":
      return [];
    case "mn": case "mi": case "mo": {
      const text = tidy(textOf(node));
      if (!text) return [];
      const single = [...text].length === 1;
      const style = node.attrs.get("mathvariant");
      if (style && OTHER_VARIANTS.test(style)) throw new Unsure(`the style ${style}`);
      const variant = VARIANTS.get(style) ?? (node.tag === "mi" && single ? "it" : "rm");
      if (/^[a-zA-Z]{2,}(?:\s[a-zA-Z]{2,})*$/u.test(text) && variant === "rm") {
        const name = text.replace(/\s/gu, "\\,");
        return FUNCTIONS.has(text) ? one(commandOf(text), "op", text) : one(`\\mathrm{${name}}`, "ord", name);
      }
      const kind = single ? (symbolOf(text)?.kind ?? "ord") : "ord";
      if (node.tag === "mo" && single && "|∣‖∥".includes(text) && node.attrs.get("stretchy") !== "true" && node.attrs.get("fence") !== "true" && ((node.attrs.get("lspace") && parseFloat(node.attrs.get("lspace")!) !== 0) || text === "∣")) return one("‖∥".includes(text) ? "\\parallel" : "\\mid", "rel", text);
      return one(letters(text, variant), kind, text);
    }
    case "mtext": {
      const text = textOf(node).replace(/\u00a0/gu, " ");
      if (/[\\{}$%#&_^~]/u.test(text)) throw new Unsure("text with signs");
      return text.trim() ? one(`\\text{${text}}`) : [];
    }
    case "mfrac": {
      const [a, b] = need(2);
      return parseFloat(node.attrs.get("linethickness") ?? "") === 0 ? one(`\\genfrac{}{}{0pt}{}{${a}}{${b}}`, "inner", "atop") : one(`\\frac{${a}}{${b}}`, "inner");
    }
    case "msqrt":
      return one(root(row(kids)));
    case "mroot": {
      const [body, index] = need(2);
      return one(root(body, index));
    }
    case "msub": case "msup": case "msubsup": {
      const parts = need(node.tag === "msubsup" ? 3 : 2);
      const [low, high] = node.tag === "msup" ? ["", parts[1]] : [parts[1], parts[2] ?? ""];
      const base = pieces(kids[0]);
      const primes = /^(?:\\prime ?)+$/u.test(high) ? "'".repeat(high.match(/prime/gu)!.length) : "";
      // A prime is an exponent too, and there can only be one. More primes just follow it
      const taken = /[_^]/u.test(parts[0]) || (parts[0].endsWith("'") && high && !primes);
      const tex = base.length === 1 && !taken ? parts[0] : `{${parts[0]}}`;
      return [{ ...one(`${tex}${primes}${sub(low)}${primes ? "" : sup(high)}`, base.length === 1 ? base[0].kind : "ord")[0], low: low || base[0]?.low, high: high || base[0]?.high }];
    }
    case "munder": case "mover": case "munderover": {
      if (kids.length !== (node.tag === "munderover" ? 3 : 2)) fail(node.tag);
      const mark = tidy(textOf(kids[1]));
      const base = pieces(kids[0]);
      const inner = row([kids[0]]);
      if (node.tag !== "munderover" && mark.length <= 2) {
        if (mark === "⏞" || mark === "⏟") return one(`\\${mark === "⏞" ? "over" : "under"}brace{${inner}}`);
        if (node.tag === "munder" && /^[_‾¯ˍ\u0332]$/u.test(mark)) return one(`\\underline{${inner}}`);
        const accent = node.tag === "mover" ? (mark === "→" ? "vec" : mark === "‾" ? "bar" : ACCENTS[mark]) : undefined;
        if (accent && !(mark === "→" && node.attrs.get("accent") === undefined && base.length > 1)) {
          const wide = base.length > 1 || base[0]?.char.length > 1;
          return one(`\\${wide ? ({ bar: "overline", hat: "widehat", tilde: "widetilde", vec: "overrightarrow" }[accent] ?? accent) : accent}{${inner}}`);
        }
      }
      const parts = [inner, ...kids.slice(1).map((k) => row([k]))];
      const [low, high] = node.tag === "mover" ? ["", parts[1]] : [parts[1], parts[2] ?? ""];
      const kind = base.length === 1 ? base[0].kind : "ord";
      // There is one place on each side. What comes on top of a label goes around both
      const taken = base.some((b) => (b.low && low) || (b.high && high));
      const labelled = (tex: string, kind: Kind) => [{ ...one(`${tex}${sub(low)}${sup(high)}`, kind)[0], low: low || base[0]?.low, high: high || base[0]?.high }];
      if (!taken && base.length === 1 && (kind === "op" || /^\\(?:over|under)brace\{/u.test(parts[0]))) return labelled(parts[0], kind);
      if (base.length && base.every((b) => /^\\mathrm\{(?:[a-zA-Z]|\\,)+\}$/u.test(b.tex))) return labelled(`\\operatorname*{${base.map((b) => b.tex.slice(8, -1)).join("\\,")}}`, "op");
      let tex = parts[0];
      if (high) tex = `\\overset{${high}}{${tex}}`;
      if (low) tex = `\\underset{${low}}{${tex}}`;
      return one(tex, kind === "op" ? "ord" : kind);
    }
    case "mfenced": {
      const [open, close] = [node.attrs.get("open") ?? "(", node.attrs.get("close") ?? ")"];
      const commas = [...(node.attrs.get("separators") ?? ",").replace(/\s/gu, "")];
      const mo = (text: string): Node => ({ tag: "mo", attrs: new Map(), children: [text] });
      const inner = kids.flatMap((k, i) => [...(i && commas.length ? [mo(commas[Math.min(i - 1, commas.length - 1)])] : []), k]);
      return [...(open ? pieces(mo(open)) : []), ...inner.flatMap(pieces), ...(close ? pieces(mo(close)) : [])];
    }
    case "mtable": {
      if (["columnlines", "rowlines", "frame"].some((name) => /solid|dashed/u.test(node.attrs.get(name) ?? ""))) throw new Unsure("a table with lines");
      const rows = kids.map((tr) => {
        if (tr.tag !== "mtr") throw new Unsure(tr.tag);
        return elements(tr).map((td) => {
          if (td.tag !== "mtd" || ["rowspan", "columnspan", "colspan"].some((name) => (td.attrs.get(name) ?? "1").trim() !== "1")) fail(td.tag);
          return row([td]);
        });
      });
      return one(texRows(rows.map((r) => r.join(" & "))), "inner", "table");
    }
    default:
      return fail(node.tag);
  }
}

function fail(tag: string): never {
  throw new Unsure(`MathML ${tag}`);
}

/** Pieces side by side, with their brackets matched to tables and tall contents. */
function row(nodes: readonly Node[]): string {
  const ENVIRONMENTS: Record<string, string> = { "()": "pmatrix", "[]": "bmatrix", "{}": "Bmatrix", "||": "vmatrix", "‖‖": "Vmatrix" };
  const list = nodes.flatMap(pieces);
  const table = (i: number, env: string) => `\\begin{${env}} ${list[i].tex} \\end{${env}}`;
  // First the brackets of the tables, which are no partners for the ones around them
  for (let i = 1; i + 1 < list.length; i++) {
    const [before, after] = [list[i - 1].char, list[i + 1].char];
    // A relation, or a bar as small as the letter beside it, belongs to something else
    const other = [list[i - 1], list[i + 1]].some((p) => p.kind === "rel" || ("|‖".includes(p.char) && p.node?.attrs.get("stretchy") === "false"));
    const env = list[i].char === "table" && before && after && !other && ENVIRONMENTS[before + after];
    if (env) list.splice(--i, 3, { tex: table(i + 1, env), kind: "inner", char: "" });
  }
  const pairs = new Map<number, string>();
  const open: number[] = [];
  // Braces before a table that nothing closes
  const cases = new Set<number>();
  list.forEach(({ char }, i) => {
    const bar = char && "|‖∣∥".includes(char) && list[i].kind !== "rel";
    // They stay open: a bracket closes the one around them
    let from = open.filter((k) => !cases.has(k)).at(-1) ?? -1;
    if (char === "}" && list[from]?.char !== "{") from = open.filter((k) => cases.has(k)).at(-1) ?? from;
    if (char && (OPENING.includes(char) || (bar && list[from]?.char !== char))) {
      open.push(i);
      if (char === "{" && list[i + 1]?.char === "table") cases.add(i);
    } else if (char && (CLOSING.includes(char) || bar) && from >= 0) {
      open.splice(open.indexOf(from));
      if (char === "}") cases.delete(from);
      if (list.slice(from + 1, i).some((p) => /\\(?:frac|genfrac|sum|prod|int|begin|binom|sqrt)/u.test(p.tex))) pairs.set(from, "\\left").set(i, "\\right");
    }
  });
  let out = "";
  for (let i = 0; i < list.length; i++) {
    const { tex, kind, char } = list[i];
    const [inside, after] = [list[i + 1], list[i + 2]];
    if (cases.has(i)) {
      out = join(out, table(++i, "cases"));
      continue;
    }
    if (char === "(" && inside?.char === "atop" && after?.char === ")") {
      out = join(out, inside.tex.replace("\\genfrac{}{}{0pt}{}", "\\binom"));
      i += 2;
      continue;
    }
    if (char === "table") {
      const aligned = /right\s+left/u.test(list[i].node?.attrs.get("columnalign") ?? "") || list[i].node?.attrs.get("displaystyle") === "true";
      out = join(out, table(i, aligned ? "aligned" : "matrix"));
      continue;
    }
    const before = list[i - 1]?.kind;
    const sign = kind === "bin" && (!i || i === list.length - 1 || ["bin", "op", "rel", "open", "punct"].includes(before));
    if ((kind === "rel" || (kind === "bin" && !sign)) && i && nodes.length) out = `${out.trimEnd()} ${tex} `;
    else out = join(out, `${pairs.get(i) ?? ""}${tex}${kind === "punct" && i < list.length - 1 ? " " : ""}`);
  }
  return out.trim();
}

function read(xml: string): { tex: string; display: boolean } | null {
  let found: ReturnType<typeof read> = null;
  unclear(() => {
    const math = elements(parse(xml)).find((n) => n.tag === "math");
    const tex = math && row([math]);
    if (tex) found = { tex, display: math.attrs.get("display") === "block" };
  });
  return found;
}

/** MathML as LaTeX, or null when a part of it is unknown. */
export const mathmlToLatex = (xml: string): string | null => read(xml)?.tex ?? null;

/** A node of what PDF.js returns from page.getStructTree(). */
export type StructNode = { role?: string; type?: string; id?: string; mathML?: string; children?: StructNode[] };

/** All formulas of a page that come with MathML. */
export function givenFormulas(tree: StructNode | null | undefined): GivenFormula[] {
  const out: GivenFormula[] = [];
  const marks = (node: StructNode): number[] => {
    const own = node.type === "content" && /_mc(\d+)$/u.exec(node.id ?? "");
    return [...(own ? [Number(own[1])] : []), ...(node.children ?? []).flatMap(marks)];
  };
  const visit = (node: StructNode) => {
    if (node.role === "Formula" && node.mathML) {
      const given = read(node.mathML);
      const covered = new Set(marks(node));
      if (given && covered.size) {
        out.push({ tex: given.tex, marks: covered, display: given.display || undefined });
        return;
      }
    }
    node.children?.forEach(visit);
  };
  if (tree) visit(tree);
  return out;
}
