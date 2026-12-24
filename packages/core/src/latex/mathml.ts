/** Formulas that a tagged PDF spells out itself, as MathML. Nothing has to be guessed there. */
import { unstyle, type Alphabet } from "./glyphs.ts";
import { ACCENTS } from "./parse.ts";
import { character, commandOf, FUNCTIONS, join, sub, sup, symbolOf, Unsure, type Kind } from "./write.ts";

/** A formula the PDF spells out: its LaTeX and the marked content it covers. */
export type GivenFormula = { tex: string; display: boolean | undefined; marks: ReadonlySet<number> };

type Node = { tag: string; attrs: Record<string, string>; children: Array<Node | string> };

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" };
const decode = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/giu, (_, hex, dec, name) => {
    if (name && !ENTITIES[name]) throw new Unsure(`entity ${name}`);
    return name ? ENTITIES[name] : String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10));
  });

function parse(xml: string): Node {
  const root: Node = { tag: "", attrs: {}, children: [] };
  const stack = [root];
  const clean = xml.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/giu, "");
  for (const [, closing, name, attributes, empty, text] of clean.matchAll(/<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/gu)) {
    const top = stack.at(-1)!;
    if (text !== undefined) {
      if (text.trim()) top.children.push(decode(text));
    } else if (closing) {
      if (stack.length < 2 || stack.pop()!.tag !== name.replace(/^.*:/u, "")) throw new Unsure("broken MathML");
    } else {
      const attrs: Node["attrs"] = {};
      for (const [, key, a, b] of attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) attrs[key] = decode(a ?? b);
      const node: Node = { tag: name.replace(/^.*:/u, ""), attrs, children: [] };
      top.children.push(node);
      if (!empty) stack.push(node);
    }
  }
  if (stack.length > 1) throw new Unsure("broken MathML");
  return root;
}

const VARIANTS: Record<string, Alphabet> = {
  normal: "rm", italic: "it", bold: "bf", "bold-italic": "bi", "double-struck": "bb", script: "cal", "bold-script": "cal", fraktur: "frak", "bold-fraktur": "frak", "sans-serif": "sf", monospace: "tt",
};
const OPENING = "([{⟨⌊⌈";
const CLOSING = ")]}⟩⌋⌉";

/** A piece of a row: its LaTeX, what kind of symbol it is, and the plain character if it is one. */
type Piece = { tex: string; kind: Kind; char: string; node?: Node };

const elements = (node: Node) => node.children.filter((c): c is Node => typeof c !== "string");
const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(""));
/** Characters that only steer spacing or reading aloud. */
const tidy = (text: string) => text.replace(/[\u2061-\u2064\u200b\ufe00-\ufe0f]/gu, "").trim();

function letters(text: string, alphabet: Alphabet): string {
  return [...text].reduce((out, ch) => {
    const styled = unstyle(ch);
    const char = ({ "∶": ":", "⟂": "⊥", "∆": "Δ", "µ": "μ", "\u00a0": " ", "‾": "¯" } as Record<string, string>)[ch] ?? ch;
    return char === " " ? `${out}\\ ` : join(out, styled ? character(...styled) : character(char, alphabet));
  }, "");
}

function pieces(node: Node): Piece[] {
  const kids = elements(node);
  const need = (n: number) => {
    if (kids.length !== n) throw new Unsure(`${node.tag} with ${kids.length} parts`);
    return kids.map((k) => row([k]));
  };
  const one = (tex: string, kind: Kind = "ord", char = ""): Piece[] => [{ tex, kind, char, node }];
  const token = /^(?:mi|mn|mo|mtext)$/u.test(node.tag);
  if (!token && node.children.length > kids.length) throw new Unsure("text outside of a symbol");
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
      const variant = VARIANTS[node.attrs.mathvariant] ?? (node.tag === "mi" && single ? "it" : "rm");
      if (/^[a-zA-Z]{2,}(?:\s[a-zA-Z]{2,})*$/u.test(text) && variant === "rm") {
        const name = text.replace(/\s/gu, "\\,");
        return FUNCTIONS.includes(text) ? one(commandOf(text), "op", text) : one(`\\mathrm{${name}}`, "ord", name);
      }
      const kind = single ? (symbolOf(text)?.kind ?? "ord") : "ord";
      if (node.tag === "mo" && single && "|∣‖∥".includes(text) && node.attrs.stretchy !== "true" && node.attrs.fence !== "true" && (node.attrs.lspace || text === "∣")) return one(text === "∥" ? "\\parallel" : "\\mid", "rel", text);
      return one(letters(text, variant), kind, text);
    }
    case "mtext": {
      const text = textOf(node).replace(/\u00a0/gu, " ");
      if (/[\\{}$%#&_^~]/u.test(text)) throw new Unsure("text with signs");
      return text.trim() ? one(`\\text{${text}}`) : [];
    }
    case "mfrac": {
      const [a, b] = need(2);
      return /^0(\D|$)/u.test(node.attrs.linethickness ?? "") ? one(`\\genfrac{}{}{0pt}{}{${a}}{${b}}`, "inner", "atop") : one(`\\frac{${a}}{${b}}`, "inner");
    }
    case "msqrt":
      return one(`\\sqrt{${row(kids)}}`);
    case "mroot": {
      const [body, index] = need(2);
      return one(`\\sqrt[${index}]{${body}}`);
    }
    case "msub": case "msup": case "msubsup": {
      const parts = need(node.tag === "msubsup" ? 3 : 2);
      const [low, high] = node.tag === "msup" ? ["", parts[1]] : [parts[1], parts[2] ?? ""];
      const base = pieces(kids[0]);
      const tex = base.length === 1 && !/[_^]/u.test(parts[0]) ? parts[0] : `{${parts[0]}}`;
      const primes = /^(?:\\prime ?)+$/u.test(high) ? "'".repeat(high.match(/prime/gu)!.length) : "";
      return one(`${tex}${primes}${sub(low)}${primes ? "" : sup(high)}`, base.length === 1 ? base[0].kind : "ord");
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
        if (accent && !(mark === "→" && node.attrs.accent === undefined && base.length > 1)) {
          const wide = base.length > 1 || base[0]?.char.length > 1;
          return one(`\\${wide ? ({ bar: "overline", hat: "widehat", tilde: "widetilde", vec: "overrightarrow" }[accent] ?? accent) : accent}{${inner}}`);
        }
      }
      const parts = [inner, ...kids.slice(1).map((k) => row([k]))];
      const [low, high] = node.tag === "mover" ? ["", parts[1]] : [parts[1], parts[2] ?? ""];
      const kind = base.length === 1 ? base[0].kind : "ord";
      if ((base.length === 1 && kind === "op") || /^\\(?:over|under)brace\{/u.test(parts[0])) {
        return one(`${parts[0]}${sub(low)}${sup(high)}`, kind);
      }
      if (base.length && base.every((b) => /^\\mathrm\{/u.test(b.tex) && b.char)) return one(`\\operatorname*{${base.map((b) => b.char).join("\\,")}}${sub(low)}${sup(high)}`, "op");
      let tex = parts[0];
      if (high) tex = `\\overset{${high}}{${tex}}`;
      if (low) tex = `\\underset{${low}}{${tex}}`;
      return one(tex, kind);
    }
    case "mfenced": {
      const [open, close] = [node.attrs.open ?? "(", node.attrs.close ?? ")"];
      const commas = [...(node.attrs.separators ?? ",").replace(/\s/gu, "")];
      const mo = (text: string): Node => ({ tag: "mo", attrs: {}, children: [text] });
      const inner = kids.flatMap((k, i) => [...(i && commas.length ? [mo(commas[Math.min(i - 1, commas.length - 1)])] : []), k]);
      return [...(open ? pieces(mo(open)) : []), ...inner.flatMap(pieces), ...(close ? pieces(mo(close)) : [])];
    }
    case "mtable": {
      const rows = kids.map((tr) => {
        if (tr.tag !== "mtr") throw new Unsure(tr.tag);
        return elements(tr).map((td) => (td.tag === "mtd" ? row([td]) : fail(td.tag)));
      });
      return one(rows.map((r) => r.join(" & ")).join(" \\\\ "), "inner", "table");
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
  const list = nodes.flatMap(pieces);
  const table = (i: number, env: string) => `\\begin{${env}} ${list[i].tex} \\end{${env}}`;
  const pairs = new Map<number, string>();
  const open: number[] = [];
  list.forEach(({ char }, i) => {
    const bar = char && "|‖∣∥".includes(char) && list[i].kind !== "rel";
    if (char && (OPENING.includes(char) || (bar && list[open.at(-1) ?? -1]?.char !== char))) open.push(i);
    else if (char && (CLOSING.includes(char) || bar) && open.length) {
      const from = open.pop()!;
      if (list.slice(from + 1, i).some((p) => /\\(?:frac|genfrac|sum|prod|int|begin|binom|sqrt)/u.test(p.tex))) pairs.set(from, "\\left").set(i, "\\right");
    }
  });
  const ENVIRONMENTS: Record<string, string> = { "()": "pmatrix", "[]": "bmatrix", "{}": "Bmatrix", "||": "vmatrix", "‖‖": "Vmatrix" };
  let out = "";
  for (let i = 0; i < list.length; i++) {
    const { tex, kind, char } = list[i];
    const [inside, after] = [list[i + 1], list[i + 2]];
    if (inside?.char === "table" && (OPENING.includes(char || "?") || "|‖∣∥".includes(char || "?"))) {
      const env = ENVIRONMENTS[char + (after?.char ?? "")];
      if (env) {
        out = join(out, table(i + 1, env));
        i += 2;
        continue;
      }
      if (char === "{" && !after) return join(out, table(i + 1, "cases"));
    }
    if (char === "(" && inside?.char === "atop" && after?.char === ")") {
      out = join(out, inside.tex.replace("\\genfrac{}{}{0pt}{}", "\\binom"));
      i += 2;
      continue;
    }
    if (char === "table") {
      const aligned = /right\s+left/u.test(list[i].node?.attrs.columnalign ?? "") || list[i].node?.attrs.displaystyle === "true";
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

/** MathML as LaTeX, or null when a part of it is unknown. */
export function mathmlToLatex(xml: string): string | null {
  try {
    const math = elements(parse(xml)).find((n) => n.tag === "math");
    return math ? row([math]) || null : null;
  } catch (error) {
    if (error instanceof Unsure) return null;
    throw error;
  }
}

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
      const tex = mathmlToLatex(node.mathML);
      const covered = new Set(marks(node));
      if (tex && covered.size) {
        out.push({ tex, marks: covered, display: /<[^>]*math\b[^>]*display\s*=\s*["']block/u.test(node.mathML) || undefined });
        return;
      }
    }
    node.children?.forEach(visit);
  };
  if (tree) visit(tree);
  return out;
}
