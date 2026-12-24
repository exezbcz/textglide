/** Reads what a PDF page draws: every glyph with its font and exact place, and every rule. */
import { MSAM, MSBM, OML, OMS } from "./symbols.ts";
import type { PdfTextItemLike } from "../types.ts";

/** The part of a PDF.js page that is read here. */
export type PdfPageLike = {
  view: number[];
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[] }>;
  commonObjs: { get(id: string, callback?: (value: unknown) => void): unknown };
};

/** The style of a letter: italic, upright, bold, bold italic, blackboard, calligraphic and so on. */
export type Alphabet = "it" | "rm" | "bf" | "bi" | "bb" | "cal" | "scr" | "frak" | "sf" | "tt";

export type Font = {
  name: string;
  alphabet: Alphabet;
  /** Set only in formulas, never in prose. */
  math: boolean;
  /** TeX's own code table, when the codes in the PDF are TeX's. */
  codes?: "OML" | "OMS" | "OMX" | "MSAM" | "MSBM";
  /** Chrome moves every letter onto whole pixels. */
  snapped: boolean;
};

export type Glyph = {
  /** The character it prints, "" when unknown. */
  char: string;
  alphabet: Alphabet;
  font: Font;
  /** Font size, left and right end, baseline and rough ink, in points with y pointing up. */
  size: number;
  x0: number;
  x1: number;
  y: number;
  top: number;
  bottom: number;
  /** Centred on the math axis instead of standing on the baseline. */
  centred: boolean;
  /** Place in the page's text items. */
  item: number;
  offset: number;
  length: number;
  /** A space was drawn right before it. */
  spaced: boolean;
  /** Marked content it belongs to, -1 for none. */
  mcid: number;
};

export type Shape = {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** A straight horizontal line. */
  rule: boolean;
  /** Where its outline starts in its own coordinates, which tells KaTeX's drawn symbols apart. */
  start: string;
};

export type PageInk = {
  glyphs: Glyph[];
  shapes: Shape[];
  width: number;
  height: number;
  left: number;
  bottom: number;
  /** False when PDF.js kept the names of the fonts to itself. */
  named: boolean;
};

/** Numbers of the drawing commands, which PDF.js has never changed. */
const OP = {
  setGState: 9, save: 10, restore: 11, transform: 12, stroke: 20, endPath: 28, clip: 29, eoClip: 30, beginText: 31,
  setCharSpacing: 33, setWordSpacing: 34, setHScale: 35, setLeading: 36, setFont: 37, setTextRise: 39, moveText: 40,
  setLeadingMoveText: 41, setTextMatrix: 42, nextLine: 43, showText: 44, beginMarkedContent: 69, beginMarkedContentProps: 70,
  endMarkedContent: 71, formBegin: 74, formEnd: 75, groupBegin: 76, groupEnd: 77, annotationBegin: 80, annotationEnd: 81, constructPath: 91,
};

type Matrix = [number, number, number, number, number, number];
const times = (m: Matrix, n: ArrayLike<number>): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

const FONTS: Array<[RegExp, Partial<Font>]> = [
  [/^(CMMIB|LMMathItalic\d+-Bold|KaTeX_Math-BoldItalic|MathJax_Math-BoldItalic|TXMI.*Bold|PXBMI|TXBMI)/iu, { alphabet: "bi", math: true, codes: "OML" }],
  [/^(CMMI|LMMathItalic|KaTeX_Math|MathJax_Math|r?txmi|r?pxmi|NewTXMI|NewPXMI)/iu, { alphabet: "it", math: true, codes: "OML" }],
  [/^(CMSY|CMBSY|LMMathSymbols|txsys|pxsys|MdSymbol)/iu, { alphabet: "cal", math: true, codes: "OMS" }],
  [/^(CMEX|LMMathExtension|txex|pxex)/iu, { alphabet: "rm", math: true, codes: "OMX" }],
  [/^MSAM/iu, { alphabet: "rm", math: true, codes: "MSAM" }],
  [/^MSBM/iu, { alphabet: "bb", math: true, codes: "MSBM" }],
  [/^(EUFM|EUFB|KaTeX_Fraktur|MathJax_Fraktur)/iu, { alphabet: "frak", math: true }],
  [/^(rsfs|KaTeX_Script|MathJax_Script)/iu, { alphabet: "scr", math: true }],
  [/^(KaTeX|MathJax)_Caligraphic/iu, { alphabet: "cal", math: true }],
  [/^(KaTeX|MathJax)_AMS/iu, { alphabet: "bb", math: true }],
  [/^(KaTeX|MathJax)_SansSerif/iu, { alphabet: "sf", math: true }],
  [/^(KaTeX|MathJax)_Typewriter/iu, { alphabet: "tt", math: true }],
  [/^(KaTeX|MathJax)_Main-BoldItalic/iu, { alphabet: "bi", math: true }],
  [/^(KaTeX|MathJax)_Main-Bold/iu, { alphabet: "bf", math: true }],
  [/^(KaTeX|MathJax)_Main-Italic/iu, { alphabet: "it", math: true }],
  [/^(KaTeX|MathJax)_/iu, { alphabet: "rm", math: true }],
  [/Math(-|$|Regular)/iu, { alphabet: "rm", math: true }],
  [/(CMSS|Sans|Helvetica|Arial)/iu, { alphabet: "sf" }],
  [/(CMTT|Mono|Courier|Typewriter)/iu, { alphabet: "tt" }],
  [/(CMBXTI|Bold(Italic|Oblique)|-BoldIt)/iu, { alphabet: "bi" }],
  [/(CMBX|CMB\d|Bold|-Medi$)/iu, { alphabet: "bf" }],
  [/(CMTI|CMSL|Italic|Oblique|-It$|-Ital$|Slanted)/iu, { alphabet: "it" }],
];

export function readFont(name: string): Font {
  const bare = name.replace(/^[A-Z]{6}\+/u, "");
  const known = FONTS.find(([re]) => re.test(bare))?.[1];
  return { name: bare, alphabet: "rm", math: false, snapped: /^(KaTeX|MathJax)_/u.test(bare), ...known };
}

/** Unicode's styled letters (𝑥, 𝐀, ℝ) as a plain letter and its alphabet. */
const STYLES: Alphabet[] = ["bf", "it", "bi", "scr", "scr", "frak", "bb", "frak", "sf", "sf", "sf", "sf", "tt"];
const GREEK = "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ";
const LETTERLIKE: Record<string, [string, Alphabet]> = { ℎ: ["h", "it"] };
for (const [alphabet, plain, styled] of [["bb", "CHNPQRZ", "ℂℍℕℙℚℝℤ"], ["scr", "BEFHILMRego", "ℬℰℱℋℐℒℳℛℯℊℴ"], ["frak", "CHZ", "ℭℌℨ"]] as const) {
  [...styled].forEach((ch, i) => (LETTERLIKE[ch] = [plain[i], alphabet]));
}
export function unstyle(ch: string): [string, Alphabet] | null {
  const cp = ch.codePointAt(0)!;
  if (LETTERLIKE[ch]) return LETTERLIKE[ch];
  if (cp < 0x1d400 || cp > 0x1d7ff) return null;
  if (cp < 0x1d6a4) {
    const i = (cp - 0x1d400) % 52;
    return [String.fromCharCode(i < 26 ? 65 + i : 71 + i), STYLES[Math.floor((cp - 0x1d400) / 52)]];
  }
  if (cp < 0x1d6a8) return [cp === 0x1d6a4 ? "ı" : "ȷ", "it"];
  if (cp < 0x1d7ce) {
    const letter = GREEK[(cp - 0x1d6a8) % 58];
    return [letter === "ϴ" ? "Θ" : letter, (["bf", "it", "bi", "sf", "sf"] as const)[Math.floor((cp - 0x1d6a8) / 58)]];
  }
  return [String((cp - 0x1d7ce) % 10), (["bf", "bb", "sf", "sf", "tt"] as const)[Math.floor((cp - 0x1d7ce) / 10)]];
}

/** TeX's extension font: the character at each code, and how far it reaches down from its origin in em. */
const OMX: Array<[string, number]> = [];
{
  const put = (from: number, chars: string, depth: number) => [...chars].forEach((ch, i) => (OMX[from + i] = [ch, depth]));
  put(0x00, "()[]⌊⌋⌈⌉{}⟨⟩|‖/\\", 1.2);
  put(0x0c, "|‖", 0.6);
  put(0x10, "()", 1.8);
  put(0x12, "()[]⌊⌋⌈⌉{}⟨⟩/\\", 2.4);
  put(0x20, "()[]⌊⌋⌈⌉{}⟨⟩/\\", 3);
  put(0x2e, "/\\", 1.8);
  put(0x30, "⎛⎞⎡⎤⎣⎦", 1.8);
  put(0x36, "⎢⎥", 0.6);
  put(0x38, "⎧⎫⎩⎭", 0.9);
  put(0x3c, "⎨⎬", 1.8);
  put(0x3e, "⎪", 0.3);
  put(0x3f, "|", 0.6);
  put(0x40, "⎝⎠", 1.8);
  put(0x42, "⎜⎟", 0.6);
  put(0x44, "⟨⟩", 1.8);
  for (const [code, ch] of [[0x46, "⨆"], [0x4a, "⨀"], [0x4c, "⨁"], [0x4e, "⨂"], [0x60, "∐"]] as const) {
    OMX[code] = [ch, 1];
    OMX[code + 1] = [ch, 1.4];
  }
  OMX[0x48] = ["∮", 1.11];
  OMX[0x49] = ["∮", 2.22];
  put(0x50, "∑∏∫⋃⋂⨄⋀⋁", 1);
  put(0x58, "∑∏∫⋃⋂⨄⋀⋁", 1.4);
  OMX[0x52][1] = 1.11;
  OMX[0x5a][1] = 2.22;
  put(0x62, "\u0302\u0302\u0302\u0303\u0303\u0303", -0.55);
  put(0x68, "[]⌊⌋⌈⌉{}", 1.8);
  put(0x70, "√", 1.2);
  put(0x71, "√", 1.8);
  put(0x72, "√", 2.4);
  put(0x73, "√", 3);
  put(0x74, "√√√", 1.8);
  OMX[0x75][1] = 0.6;
  OMX[0x76][1] = 0.56;
  put(0x7a, "⏞⏞⏟⏟", 0.1);
}

const TALL = /[A-Zbdfhklt0-9ijβδζθλξϕψϑΓ-Ω∂ℓ∇∀∃ℏ!?/]/u;
const DEEP = /[gjpqyβγηζμξρςφϕχψϱQ,;]/u;
/** Roughly how high and how deep a character's ink goes, in em. */
function ink(char: string): [number, number] {
  if (/[()[\]{}|⟨⟩⌊⌋⌈⌉‖∣∥/\\]/u.test(char)) return [0.75, -0.25];
  if (/[∑∏∐⋃⋂⨄⋀⋁⨆⨀⨁⨂]/u.test(char)) return [0.75, -0.25];
  if (/[∫∬∭∮]/u.test(char)) return [0.8, -0.31];
  if (char === "⏞") return [0.85, 0.55];
  if (char === "⏟") return [-0.1, -0.41];
  if (/\p{L}|\d|[∂∇∀∃]/u.test(char)) return [TALL.test(char) ? 0.69 : 0.44, DEEP.test(char) ? -0.2 : 0];
  if (/[.,:;…]/u.test(char)) return [0.12, -0.05];
  return [0.55, -0.05];
}

const DRAWN_HEIGHTS: Record<string, number> = { KaTeX_Size1: 1.2, KaTeX_Size2: 1.8, KaTeX_Size3: 2.4, KaTeX_Size4: 3 };
/** Widths of the brackets of Latin Modern Math from small to tall, and the heights that go with them. */
const HEIGHTS = [1, 1.1, 1.2, 1.45, 1.8, 2.1, 2.4, 3];
const WIDTHS: Array<[RegExp, number[]]> = [
  [/[()]/u, [0.389, 0.422, 0.458, 0.523, 0.597, 0.663, 0.736, 0.875]],
  [/[[\]]/u, [0.278, 0.34, 0.417, 0.444, 0.472, 0.498, 0.528, 0.667]],
  [/[{}]/u, [0.5, 0.54, 0.583, 0.623, 0.667, 0.707, 0.75, 0.902]],
  [/[⟨⟩]/u, [0.389, 0.428, 0.472, 0.537, 0.611, 0.677, 0.75, 0.908]],
  [/[⌊⌋⌈⌉]/u, [0.444, 0.458, 0.472, 0.498, 0.528, 0.555, 0.583, 0.623]],
];
/** How tall an operator or bracket of a math font is, in em. Its middle is always on the axis. */
function heightOf(char: string, em: number, font: Font): number {
  const drawn = DRAWN_HEIGHTS[font.name.replace(/-.*/u, "")];
  if (/[∫∬∭∮]/u.test(char)) return drawn ? (drawn > 1.5 ? 2.22 : 1.11) : em > 0.8 ? 2.22 : 1.11;
  if (BIG.test(char)) return drawn ? (drawn > 1.5 ? 1.4 : 1) : em > 1.1 ? 1.4 : 1;
  if (drawn || font.snapped) return drawn ?? 1;
  const widths = WIDTHS.find(([re]) => re.test(char))?.[1];
  if (!widths) return 1;
  return HEIGHTS[widths.reduce((best, w, i) => (Math.abs(w - em) < Math.abs(widths[best] - em) ? i : best), 0)];
}
const BIG = /[∑∏∐⋃⋂⨄⋀⋁⨆⨀⨁⨂∫∬∭∮]/u;
const FENCE = /[()[\]{}⟨⟩⌊⌋⌈⌉|‖∣∥/\\]/u;

type FontObject = { name?: string; vertical?: boolean; isType3Font?: boolean; fontMatrix?: number[] };
type PdfGlyph = { unicode: string; width: number; originalCharCode?: number; isSpace?: boolean };

/** Which character a glyph prints. The PDF's own mapping is a poor guide for TeX's symbol fonts. */
function decode(g: PdfGlyph, font: Font): { char: string; alphabet: Alphabet; reach?: number } {
  const code = g.originalCharCode ?? -1;
  let char = g.unicode.replace(/[\ufe00-\ufe0f]/gu, "");
  char = { "∶": ":", "⟂": "⊥", "\u0088": "•", "∆": "Δ", "µ": "μ" }[char] ?? char.normalize("NFC");
  if (font.codes === "OMX") {
    const entry = OMX[code];
    return entry ? { char: entry[0], alphabet: "rm", reach: entry[1] } : { char: "", alphabet: "rm" };
  }
  if (font.codes && !font.snapped && code >= 0 && code < 128 && !/^[A-Za-z0-9]$/u.test(char)) {
    const table = { OML, OMS, MSAM, MSBM }[font.codes];
    const known = table[code];
    // A letter means its own code in every one of these fonts, so a mismatch shows foreign codes
    if (known && known !== " ") char = known;
    else if (!/^\p{L}$/u.test(char)) char = "";
  }
  const plain = [...char].length === 1 ? unstyle(char) : null;
  if (plain) return { char: plain[0], alphabet: plain[1] };
  char = char.replace(/[\ufb00-\ufb06]/gu, (c) => c.normalize("NFKC"));
  // Capital Greek is upright in TeX's text fonts, and symbols have no alphabet of their own
  const letter = /[\p{L}\d]/u.test(char);
  let alphabet: Alphabet = letter ? font.alphabet : "rm";
  if (letter && font.math && (font.alphabet === "bb" || font.alphabet === "cal") && !/^[A-Za-z]$/u.test(char)) alphabet = "rm";
  if (/\d/u.test(char) && (alphabet === "it" || alphabet === "cal")) alphabet = "rm";
  return { char, alphabet };
}

export async function readInk(page: PdfPageLike): Promise<PageInk> {
  const { fnArray, argsArray } = await page.getOperatorList();
  const args = argsArray as any[][];
  const fonts = new Map<string, FontObject>();
  await Promise.all(
    [...new Set(fnArray.flatMap((fn, i) => (fn === OP.setFont ? [args[i][0] as string] : [])))].map(
      (id) => new Promise<void>((done) => page.commonObjs.get(id, (font) => (fonts.set(id, (font ?? {}) as FontObject), done()))),
    ),
  );
  const known = new Map<string, Font>();

  type State = { ctm: Matrix; clip: number[]; font: string; size: number; charSpace: number; wordSpace: number; scale: number; rise: number; leading: number };
  let state: State = { ctm: [1, 0, 0, 1, 0, 0], clip: [-Infinity, -Infinity, Infinity, Infinity], font: "", size: 0, charSpace: 0, wordSpace: 0, scale: 1, rise: 0, leading: 0 };
  const stack: State[] = [];
  const save = () => stack.push({ ...state });
  const restore = () => (state = stack.pop() ?? state);
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  let [x, y, lineX, lineY] = [0, 0, 0, 0];
  const move = (dx: number, dy: number) => ([x, y] = [(lineX += dx), (lineY += dy)]);
  let clipping = false;
  let hidden = 0;
  let spaced = false;
  const marks: number[] = [];
  const glyphs: Glyph[] = [];
  const shapes: Shape[] = [];

  for (let i = 0; i < fnArray.length; i++) {
    const a = args[i];
    switch (fnArray[i]) {
      case OP.annotationBegin:
        hidden++;
        break;
      case OP.annotationEnd:
        hidden--;
        break;
      case OP.save:
        save();
        break;
      case OP.restore:
      case OP.formEnd:
      case OP.groupEnd:
        restore();
        break;
      case OP.transform:
        state.ctm = times(state.ctm, a as unknown as number[]);
        break;
      case OP.formBegin:
        save();
        if (a[0]) state.ctm = times(state.ctm, a[0]);
        break;
      case OP.groupBegin:
        save();
        if (a[0]?.matrix) state.ctm = times(state.ctm, a[0].matrix);
        break;
      case OP.setGState:
        for (const [key, value] of (a[0] ?? []) as [string, any][]) if (key === "Font") [state.font, state.size] = value;
        break;
      case OP.beginText:
        matrix = [1, 0, 0, 1, 0, 0];
        [x, y, lineX, lineY] = [0, 0, 0, 0];
        break;
      case OP.setCharSpacing:
        state.charSpace = a[0];
        break;
      case OP.setWordSpacing:
        state.wordSpace = a[0];
        break;
      case OP.setHScale:
        state.scale = a[0] > 10 ? a[0] / 100 : a[0];
        break;
      case OP.setLeading:
        state.leading = -a[0];
        break;
      case OP.setTextRise:
        state.rise = a[0];
        break;
      case OP.setFont:
        [state.font, state.size] = a as unknown as [string, number];
        break;
      case OP.setLeadingMoveText:
        state.leading = a[1];
        move(a[0] as any, a[1] as any);
        break;
      case OP.moveText:
        move(a[0] as any, a[1] as any);
        break;
      case OP.nextLine:
        move(0, state.leading);
        break;
      case OP.setTextMatrix:
        matrix = [...((typeof a[0] === "number" ? a : a[0]) as unknown as number[])] as Matrix;
        [x, y, lineX, lineY] = [0, 0, 0, 0];
        break;
      case OP.beginMarkedContent:
        marks.push(-1);
        break;
      case OP.beginMarkedContentProps:
        marks.push(typeof a[1] === "number" ? a[1] : -1);
        break;
      case OP.endMarkedContent:
        marks.pop();
        break;
      case OP.clip:
      case OP.eoClip:
        clipping = true;
        break;
      case OP.constructPath: {
        const [paint, data, box] = a as unknown as [number, ArrayLike<number>[] | null, ArrayLike<number> | null];
        if (box && Number.isFinite(box[0])) {
          const m = state.ctm;
          const xs = [m[0] * box[0] + m[2] * box[1] + m[4], m[0] * box[2] + m[2] * box[3] + m[4]].sort((p, q) => p - q);
          const ys = [m[1] * box[0] + m[3] * box[1] + m[5], m[1] * box[2] + m[3] * box[3] + m[5]].sort((p, q) => p - q);
          const c = state.clip;
          const seen = [Math.max(xs[0], c[0]), Math.max(ys[0], c[1]), Math.min(xs[1], c[2]), Math.min(ys[1], c[3])];
          if (clipping) state.clip = seen;
          else if (paint !== OP.endPath && !hidden && seen[2] >= seen[0] && seen[3] >= seen[1]) {
            const path = data?.[0];
            const points = path?.length ?? 0;
            shapes.push({
              x0: seen[0],
              y0: seen[1],
              x1: seen[2],
              y1: seen[3],
              rule: points <= 16 && seen[3] - seen[1] < 2.5 && seen[2] - seen[0] > 2 * (seen[3] - seen[1]),
              start: path ? `${Math.round(path[1])},${Math.round(path[2])}` : "",
            });
          }
        }
        clipping = false;
        break;
      }
      case OP.showText: {
        const raw = fonts.get(state.font) ?? {};
        let font = known.get(state.font);
        if (!font) known.set(state.font, (font = readFont(raw.name ?? "")));
        const em = raw.fontMatrix?.[0] ?? 0.001;
        const m = times(state.ctm, matrix);
        const upright = Math.abs(m[1]) + Math.abs(m[2]) < 1e-3 * (Math.abs(m[0]) + Math.abs(m[3])) && m[0] > 0 && m[3] * state.size > 0;
        const size = Math.abs(state.size * m[3]);
        for (const g of a[0] as Array<PdfGlyph | number | null>) {
          if (typeof g === "number") {
            x -= (g * state.size * state.scale) / 1000;
            continue;
          }
          if (!g) continue;
          const advance = (g.width * em * state.size + state.charSpace + (g.isSpace ? state.wordSpace : 0)) * state.scale;
          const from = x;
          x += advance;
          if (hidden) continue;
          if (g.isSpace || /^\s*$/u.test(g.unicode)) {
            spaced = true;
            if (!g.originalCharCode || !font.codes) continue;
          }
          const { char, alphabet, reach } = decode(g, font);
          let px = m[0] * from + m[4];
          const py = m[3] * (y + state.rise) + m[5];
          let width = m[0] * g.width * em * state.size * state.scale;
          let [up, down] = ink(char);
          let centred = false;
          if (reach !== undefined) {
            [up, down] = reach < 0 ? [0.75, -reach] : [0.04, -reach];
            centred = !/[\u0300-\u036f]/u.test(char);
          } else if (char === "√" && font.codes === "OMS") {
            [up, down] = [0.04, -0.96];
          } else if (char === "√" && !font.snapped) {
            // The smallest one hangs from its line, the taller ones are centred on the axis
            [up, down] = width < 0.9 * size ? [0.04, -0.96] : [0.85, -0.35];
          } else if (font.snapped && /[⎧⎫⎨⎬⎩⎭]/u.test(char)) {
            // The pieces of KaTeX's braces do not all stand on their baseline
            [up, down, centred] = /[⎧⎫]/u.test(char) ? [0.9, 0, true] : /[⎨⎬]/u.test(char) ? [1.15, -0.65, true] : [0, -0.9, true];
          } else if (/[⎛⎞⎝⎠⎡⎤⎣⎦⎨⎬]/u.test(char)) {
            [up, down, centred] = [1.5, 0, true];
          } else if (/[⎜⎟⎢⎥⎪⎧⎩⎫⎭]/u.test(char)) {
            [up, down, centred] = [/[⎢⎥]/u.test(char) ? 1 : /[⎜⎟]/u.test(char) ? 0.5 : 0.75, 0, true];
          } else if (font.math && (BIG.test(char) || FENCE.test(char))) {
            const tall = heightOf(char, width / size, font);
            if (tall > 1.05) [up, down] = [0.25 + tall / 2, 0.25 - tall / 2];
          } else if (/^\p{M}$/u.test(char) && char !== "\u0338" && width < 0.01 * size) {
            // Accents without a width are drawn over the letter on their left
            [px, width] = [px - 0.5 * size, 0.5 * size];
          }
          glyphs.push({
            char: raw.vertical || !upright ? "" : char,
            alphabet,
            font,
            size,
            x0: px,
            x1: px + width,
            y: py,
            top: py + up * size,
            bottom: py + down * size,
            centred,
            item: upright ? glyphs.length : -2,
            offset: 0,
            length: 0,
            spaced,
            mcid: marks.filter((id) => id >= 0).at(-1) ?? -1,
          });
          rawText.set(glyphs[glyphs.length - 1], g.unicode);
          spaced = false;
        }
        break;
      }
    }
  }
  const [left, bottom, right, top] = page.view;
  const named = !fonts.size || [...fonts.values()].some((font) => font.name);
  return { glyphs, shapes, width: right - left, height: top - bottom, left, bottom, named };
}

/** What PDF.js reads a glyph as, which is what its text items are made of. */
const rawText = new WeakMap<Glyph, string>();

const strip = (text: string) => text.normalize("NFKC").replace(/[\s\u00ad\ufe00-\ufe0f]/gu, "");

/** Tie every glyph to its place in the text items. False when the two don't tell the same story. */
export function alignItems(glyphs: Glyph[], items: readonly PdfTextItemLike[]): boolean {
  let at = 0;
  const wanted = glyphs.map((g) => strip(rawText.get(g) ?? ""));
  for (const g of glyphs) g.item = -1;
  let missed = 0;
  let done = 0;
  for (let item = 0; item < items.length; item++) {
    const str = items[item].str ?? "";
    let offset = 0;
    for (const ch of str) {
      const from = offset;
      offset += ch.length;
      const plain = strip(ch);
      if (!plain) continue;
      if (done > 0 && wanted[at - 1].startsWith(plain, done)) {
        // The next part of a ligature or of a letter with its accent
        done += plain.length;
        glyphs[at - 1].length = offset - glyphs[at - 1].offset;
        continue;
      }
      let k = at;
      while (k < glyphs.length && k < at + 60 && (!wanted[k] || !(wanted[k].startsWith(plain) || plain.startsWith(wanted[k])))) k++;
      if (k >= glyphs.length || k >= at + 60) {
        if (++missed > 8) return false;
        continue;
      }
      Object.assign(glyphs[k], { item, offset: from, length: offset - from });
      done = plain.length;
      at = k + 1;
    }
  }
  return true;
}
