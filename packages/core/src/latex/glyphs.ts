/** Reads what a PDF page draws: every glyph with its font and exact place, and every rule. */
import { MSAM, MSBM, OML, OMS } from "./symbols.ts";
import type { PdfTextItemLike } from "../types.ts";
import { FUNCTIONS } from "./write.ts";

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
  codes?: "OML" | "OMS" | "OMX" | "MSAM" | "MSBM" | "ESINT" | "MATHA" | "MATHB" | "MATHX";
  /** A symbol font with codes of its own that are not known here, so letters and digits in it are something else. */
  foreign?: boolean;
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
  /** Its place among all characters of the page's runs, -1 when it is in none. */
  at: number;
  /** A space was drawn right before it. */
  spaced: boolean;
  /** Marked content it belongs to, -1 for none. */
  mcid: number;
  /** What PDF.js reads it as, which is what its text items are made of. */
  text: string;
  /** Its font has no name, so the character is only what the PDF says about it. */
  unknown?: boolean;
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
  /** False when the PDF has only pictures of its letters, as old TeX files do. */
  readable: boolean;
};

/** Numbers of the drawing commands, which PDF.js has never changed. */
const OP = {
  setGState: 9, save: 10, restore: 11, transform: 12, stroke: 20, endPath: 28, clip: 29, eoClip: 30, beginText: 31,
  setCharSpacing: 33, setWordSpacing: 34, setHScale: 35, setLeading: 36, setFont: 37, setTextRise: 39, moveText: 40,
  setLeadingMoveText: 41, setTextMatrix: 42, nextLine: 43, showText: 44, beginMarkedContent: 69, beginMarkedContentProps: 70,
  endMarkedContent: 71, formBegin: 74, formEnd: 75, groupBegin: 76, groupEnd: 77, annotationBegin: 80, annotationEnd: 81, imageMask: 90, constructPath: 91,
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
  [/^(txmia|pxmia|LibertineMathMI)/iu, { alphabet: "it", math: true }],
  [/^LibertineMathBMI/iu, { alphabet: "bi", math: true }],
  [/^LibertineMathRM/iu, { alphabet: "rm", math: true }],
  [/^(CMMI|LMMathItalic|KaTeX_Math|MathJax_Math|r?txmi|r?pxmi|NewTXMI|NewPXMI|Fourier-Math-Letters-Italic)/iu, { alphabet: "it", math: true, codes: "OML" }],
  [/^Fourier-Math-Letters/iu, { alphabet: "rm", math: true, codes: "OML" }],
  [/^(CMSY|CMBSY|LMMathSymbols|txsys|pxsys|Fourier-Math-Symbols)/iu, { alphabet: "cal", math: true, codes: "OMS" }],
  [/^(CMEX|LMMathExtension|txex|pxex|Fourier-Math-Extension)/iu, { alphabet: "rm", math: true, codes: "OMX" }],
  [/^(MSAM|txsya)/iu, { alphabet: "rm", math: true, codes: "MSAM" }],
  [/^(MSBM|txsyb)/iu, { alphabet: "bb", math: true, codes: "MSBM" }],
  [/^esint/iu, { alphabet: "rm", math: true, codes: "ESINT" }],
  [/^(txsym|Fourier-Math-BlackBoard|bbm|dsrom|dsfont|bbold)/iu, { alphabet: "bb", math: true }],
  [/^Fourier-Math-Cal/iu, { alphabet: "cal", math: true }],
  [/^(StandardSym|Symbol).*(Slant|Obli|Ital)/iu, { alphabet: "it", math: true }],
  [/^(StandardSym|Symbol(MT|PS|Std|-|$))/iu, { alphabet: "rm", math: true }],
  [/^TeX-matha/iu, { alphabet: "rm", math: true, codes: "MATHA" }],
  [/^TeX-mathb/iu, { alphabet: "rm", math: true, codes: "MATHB" }],
  [/^TeX-mathx/iu, { alphabet: "rm", math: true, codes: "MATHX" }],
  [/^(TeX-math|mathabx|stmary|wasy|MnSymbol|MdSymbol|fdsymbol|Fourier-)/iu, { alphabet: "rm", math: true, foreign: true }],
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
  [/(CMSS|Sans|NimbusSan|Helvetica|Arial)/iu, { alphabet: "sf" }],
  [/(CMTT|Mono|NimbusMon|Courier|Typewriter)/iu, { alphabet: "tt" }],
  [/(CMBXTI|Bold(Italic|Oblique)|-BoldIt|-MediItal)/iu, { alphabet: "bi" }],
  [/(CMBX|CMB\d|Bold|-Medi$)/iu, { alphabet: "bf" }],
  [/(CMTI|CMSL|Italic|Oblique|-It$|Ital$|Slanted)/iu, { alphabet: "it" }],
];

export function readFont(name: string): Font {
  const bare = name.replace(/^[A-Z]{6}\+/u, "");
  const known = FONTS.find(([re]) => re.test(bare))?.[1];
  return { name: bare, alphabet: "rm", math: false, snapped: /^(KaTeX|MathJax)_/u.test(bare), ...known };
}

/** Unicode's styled letters (𝑥, 𝐀, ℝ) as a plain letter and its alphabet. Null for bold script and the like, which LaTeX would show as another letter. */
const STYLES: Array<Alphabet | null> = ["bf", "it", "bi", "scr", null, "frak", "bb", null, "sf", null, null, null, "tt"];
const GREEK = "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ";
const LETTERLIKE: Record<string, [string, Alphabet]> = { ℎ: ["h", "it"] };
for (const [alphabet, plain, styled] of [["bb", "CHNPQRZ", "ℂℍℕℙℚℝℤ"], ["scr", "BEFHILMRego", "ℬℰℱℋℐℒℳℛℯℊℴ"], ["frak", "CHZ", "ℭℌℨ"]] as const) {
  [...styled].forEach((ch, i) => (LETTERLIKE[ch] = [plain[i], alphabet]));
}
export function unstyle(ch: string): [string, Alphabet | null] | null {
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
    return [letter === "ϴ" ? "Θ" : letter, (["bf", "it", "bi", null, null] as const)[Math.floor((cp - 0x1d6a8) / 58)]];
  }
  return [String((cp - 0x1d7ce) % 10), (["bf", "bb", "sf", null, "tt"] as const)[Math.floor((cp - 0x1d7ce) / 10)]];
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

/** The fonts of mathabx, from its mathabx.dcl. A space is a sign that Unicode or LaTeX has no name for. */
const MATHA = "+−×÷⋅∘* ±∓⋉⋊⋄∙⋆ =≡∼≈≃≅≍∣≠≢≁≉≄≇ ∤¬≪≫ ⊢⊣⊬ ⊨ ⊭ ⊩ ⊮  ′″‴ ♭♮♯∞∝†‡  ⨿√∀∁∂ ∃∄Ⅎ⅁∅ ⊤⊥  ⋏⋎∈∋∉∌    ∩∪⊎⊓⊔ ∧∨⊕⊖⊗ ⊙⊚⊛      ⊘  ()[]{}  ⟨⟩∖/|‖ \u0338⊂⊃⊄⊅⊆⊇⊈⊉⊊⊋  ⫅⫆  ⫋⫌  ⋐⋑  ⊲⊳⋪⋫⊴⊵⋬⋭<>≮≯≤≥≰≱    ⪇⪈≦≧  ≨≩  ⪕⪖  ≶≷⋚⋛⪋⪌≲≳  ⋦⋧⪅⪆  ⪉⪊⋖⋗⋘⋙←→↑↓↖↗↙↘↔↕↚↛↮−↦ ↼⇀↽⇁↿⇃↾⇂⇋⇌      ⇐⇒⇑⇓⇔⇕⇍⇏⇎=";
const MATHB = "∔    □     ⋇   ★  ≑≓≒≔≕≏ ≎≗≖≜   ≬⌣⌢ ⋋⋌⋔⋈    ⊪         ∴∵˚˙¨  ∠∡∢                            ⋒⋓  ⊞⊟⊠ ⊡             ⌈⌉⌊⌋          ⊏⊐  ⊑⊒                          ≺≻⊀⊁≼≽    ⪯⪰                    ≾≿  ⋨⋩          ⇇⇉⇈⇊⇆⇄             ↪    ↰↱  ↫↬  ↶↷       ⇝↭";
const MATHX: Array<[string, number]> = [];
{
  const put = (from: number, chars: string, depth: number) => [...chars].forEach((ch, i) => (MATHX[from + i] = [ch, depth]));
  // Each bracket comes in four sizes. The larger ones are stacked from the pieces after them
  for (const [from, ch] of [[0x00, "("], [0x08, ")"], [0x10, "["], [0x18, "]"], [0x20, "{"], [0x28, "}"], [0x40, "⟨"], [0x44, "⟩"], [0x48, "\\"], [0x4c, "/"], [0x50, "⌈"], [0x54, "⌉"], [0x58, "⌊"], [0x5c, "⌋"], [0x61, "√"]] as const) {
    [1.2, 1.8, 2.4, 3].forEach((depth, i) => (MATHX[from + i] = [ch, depth]));
  }
  put(0x04, "⎛⎝", 1.8);
  put(0x06, "⎜|", 0.6);
  put(0x0c, "⎞⎠", 1.8);
  put(0x0e, "⎟‖", 0.6);
  put(0x14, "⎡⎣", 1.8);
  put(0x16, "⎢", 0.6);
  put(0x1c, "⎤⎦", 1.8);
  put(0x1e, "⎥", 0.6);
  put(0x24, "⎧⎩", 0.9);
  put(0x26, "⎨", 1.8);
  put(0x27, "⎪", 0.3);
  put(0x2c, "⎫⎭", 0.9);
  put(0x2e, "⎬", 1.8);
  put(0x2f, "⎪", 0.3);
  put(0x70, "\u0302\u030c\u0303\u0304", -0.55);
  put(0xb0, "∑∏∐", 1);
  put(0xb3, "∫∬∭∮∯", 1.11);
  put(0xb8, "∑∏∐", 1.4);
  put(0xbb, "∫∬∭∮∯", 2.22);
  for (const [code, ch] of [[0x93, "⋂"], [0x94, "⋃"], [0x95, "⨄"], [0x97, "⨆"], [0x99, "⋀"], [0x9a, "⋁"]] as const) {
    MATHX[code] = [ch, 1];
    MATHX[code + 0x10] = [ch, 1.4];
  }
  for (const [code, ch] of [[0xc0, "⨁"], [0xc2, "⨂"], [0xc4, "⨀"]] as const) MATHX[code] = [ch, 1];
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

type FontObject = { name?: string; vertical?: boolean; fontMatrix?: number[] };
type PdfGlyph = { unicode: string; width: number; originalCharCode?: number; isSpace?: boolean };

/** The letters that TeX's fonts really have. At the code of any other letter stands a symbol. */
const LETTERS = { OML: /^[A-Za-z0-9]$/u, OMS: /^[A-Z]$/u, MSAM: /^$/u, MSBM: /^[A-Zk]$/u };
/** The integrals of the esint package, each in the size for a line and for a display. */
const ESINT = " ∫∫∬∬∭∭    ∮∮∯∯";

/** Most TeX fonts repeat their first 32 symbols further up, since some programs can't print the low codes. */
const lowCode = (code: number) => (code >= 0xa1 && code <= 0xaa ? code - 0xa1 : code >= 0xad && code <= 0xc3 ? code - 0xa3 : code === 0xc4 ? 0x7f : code);

const SYMBOL_FONT = /^(StandardSym|Symbol)/u;

/** Which character a glyph prints. The PDF's own mapping is a poor guide for TeX's symbol fonts. */
export function decode(g: PdfGlyph, font: Font): { char: string; alphabet: Alphabet; reach?: number } {
  let code = g.originalCharCode ?? -1;
  let char = g.unicode.replace(/[\ufe00-\ufe0f]/gu, "");
  // Without a name for the glyph, PDF.js takes the code itself for the character
  const unnamed = char === String.fromCharCode(code);
  char = { "∶": ":", "⟂": "⊥", "\u0088": "•", "∆": "Δ", "µ": "μ" }[char] ?? char.normalize("NFC");
  if (font.codes === "MATHA" || font.codes === "MATHB") return { char: { MATHA, MATHB }[font.codes][code]?.trim() ?? "", alphabet: "rm" };
  if (font.codes === "MATHX") return { char: MATHX[code]?.[0] ?? "", alphabet: "rm", reach: MATHX[code]?.[1] };
  if (font.codes && !font.snapped) {
    const { codes } = font;
    const at = (c: number) => (codes === "OMX" ? OMX[c]?.[0] : codes === "ESINT" ? ESINT[c] : { OML, OMS, MSAM, MSBM }[codes][c]);
    if (code > 0x7f && (unnamed || at(lowCode(code)) === char || char === "ǫ")) code = lowCode(code);
  }
  if (font.codes === "OMX") {
    const entry = OMX[code];
    if (entry) return { char: entry[0], alphabet: "rm", reach: entry[1] };
    const wide = g.width > 1100;
    return BIG.test(char) ? { char, alphabet: "rm", reach: /[∫∬∭∮]/u.test(char) ? (wide ? 2.22 : 1.11) : wide ? 1.4 : 1 } : { char: "", alphabet: "rm", reach: 1 };
  }
  if (font.codes === "ESINT") {
    char = ESINT[code]?.trim() ?? "";
    return { char, alphabet: "rm", reach: code % 2 ? 1.11 : 2.22 };
  }
  if (font.foreign && /^[\u0000-\u036f]*$/u.test(char)) char = "";
  if (font.codes && !font.snapped && code >= 0) {
    const letter = /^[A-Za-z0-9]$/u.test(char);
    if (code > 0x7f) char = unnamed ? "" : char;
    else if (!letter || (unnamed && !LETTERS[font.codes].test(char))) {
      const table = { OML, OMS, MSAM, MSBM }[font.codes];
      const known = table[code];
      // A letter means its own code in every one of these fonts, so a mismatch shows foreign codes
      if (known && known !== " ") char = known;
      else if (unnamed || !/^\p{L}$/u.test(char)) char = "";
    }
  }
  // Adobe's Symbol font calls TeX's \phi and \varphi the other way round
  if (SYMBOL_FONT.test(font.name)) char = { "φ": "ϕ", "ϕ": "φ", "ϒ": "Υ" }[char] ?? char;
  const plain = [...char].length === 1 ? unstyle(char) : null;
  if (plain) return plain[1] ? { char: plain[0], alphabet: plain[1] } : { char: "", alphabet: "rm" };
  char = char.replace(/[\ufb00-\ufb06]/gu, (c) => c.normalize("NFKC"));
  // Capital Greek is upright in TeX's text fonts, and symbols have no alphabet of their own
  const letter = /[\p{L}\d]/u.test(char);
  let alphabet: Alphabet = letter ? font.alphabet : "rm";
  if (letter && font.math && (font.alphabet === "bb" || font.alphabet === "cal") && !/^[A-Za-z]$/u.test(char)) alphabet = "rm";
  if (/\d/u.test(char) && (alphabet === "it" || alphabet === "cal")) alphabet = "rm";
  return { char, alphabet };
}

/** What a glyph prints and where its ink is, in em. */
type Print = {
  font: Font;
  text: string;
  /** A space, and one that is nothing else. */
  blank: boolean;
  empty: boolean;
  char: string;
  alphabet: Alphabet;
  up: number;
  down: number;
  centred: boolean;
  /** What its height or place depends on the printed width for. */
  sized?: "root" | "tall" | "accent";
};

function printOf(g: PdfGlyph, font: Font): Print {
  // A font can keep a letter at the code of the space, and PDF.js calls it one
  const blank = /^\s*$/u.test(g.unicode);
  const { char, alphabet, reach } = decode(g, font);
  let [up, down] = ink(char);
  let centred = false;
  let sized: Print["sized"];
  if (SYMBOL_FONT.test(font.name) && BIG.test(char)) {
    [up, down, centred] = /[∫∮]/u.test(char) ? [0.92, -0.11, true] : [0.82, -0.18, true];
  } else if (reach !== undefined) {
    [up, down] = reach < 0 ? [0.75, -reach] : [0.04, -reach];
    centred = !/[\u0300-\u036f]/u.test(char);
  } else if (char === "√" && (font.codes === "OMS" || font.codes === "MATHA")) {
    [up, down] = [0.04, -0.96];
  } else if (char === "√" && !font.snapped) {
    sized = "root";
  } else if (font.snapped && /[⎧⎫⎨⎬⎩⎭]/u.test(char)) {
    // The pieces of KaTeX's braces do not all stand on their baseline
    [up, down, centred] = /[⎧⎫]/u.test(char) ? [0.9, 0, true] : /[⎨⎬]/u.test(char) ? [1.15, -0.65, true] : [0, -0.9, true];
  } else if (/[⎛⎞⎝⎠⎡⎤⎣⎦⎨⎬]/u.test(char)) {
    [up, down, centred] = [1.5, 0, true];
  } else if (/[⎜⎟⎢⎥⎪⎧⎩⎫⎭]/u.test(char)) {
    [up, down, centred] = [/[⎢⎥]/u.test(char) ? 1 : /[⎜⎟]/u.test(char) ? 0.5 : 0.75, 0, true];
  } else if (font.math && (BIG.test(char) || FENCE.test(char))) {
    sized = "tall";
  } else if (/^\p{M}$/u.test(char) && char !== "\u0338") {
    sized = "accent";
  }
  return { font, text: strip(g.unicode), blank, empty: blank && (!g.originalCharCode || !font.codes), char, alphabet, up, down, centred, sized };
}

/** TeX's math italics have every letter at a known code. A font that has a 𝑉 or a 𝜃 elsewhere numbers its letters in its own way. */
function renumbered(g: PdfGlyph | number | null) {
  if (!g || typeof g === "number" || !g.originalCharCode || g.originalCharCode > 0x7f) return false;
  if (g.unicode === "ℓ") return OML[g.originalCharCode] !== "ℓ";
  const letter = (/^[^\u0000-\uffff]$/u.test(g.unicode) && unstyle(g.unicode)?.[0]) || "";
  if (/^[A-Za-z]$/u.test(letter)) return letter.charCodeAt(0) !== g.originalCharCode;
  // The Greek ones come first. Names mix up the two forms of ε and φ, so which of them it is says nothing
  return /^\p{Script=Greek}$/u.test(letter) && g.originalCharCode > 0x27;
}

/** What a page draws. It takes far less room than its glyphs, which can be read from it at any time. */
export type Drawing = Pick<PageInk, "named" | "readable"> & { read: () => PageInk };

export async function drawingOf(page: PdfPageLike): Promise<Drawing> {
  const list = await page.getOperatorList();
  const fnArray: number[] = [];
  const args: any[][] = [];
  const known = new Set<number>(Object.values(OP));
  const fonts = new Map<string, FontObject>();
  list.fnArray.forEach((fn, i) => {
    if (!known.has(fn)) return;
    let a = list.argsArray[i] as any[];
    if (fn === OP.setFont) fonts.set(a[0], {});
    if (fn === OP.setGState) for (const [key, value] of a[0] ?? []) if (key === "Font") fonts.set(value[0], {});
    // Of a long path only its start matters, and that it is long
    if (fn === OP.constructPath && a[1]?.[0]?.length > 17) a = [a[0], [a[1][0].slice(0, 17)], a[2]];
    fnArray.push(fn);
    args.push(a);
  });
  await Promise.all(
    [...fonts.keys()].map(
      (id) =>
        new Promise<void>((done) =>
          page.commonObjs.get(id, (font) => {
            const { name, vertical, fontMatrix } = (font ?? {}) as FontObject;
            fonts.set(id, { name, vertical, fontMatrix });
            done();
          }),
        ),
    ),
  );
  return kept(fnArray, args, fonts, page.view);
}

/** Apart from the function above, since a function made in there would keep the page and the whole list of PDF.js in memory. */
function kept(fnArray: readonly number[], args: readonly any[][], fonts: ReadonlyMap<string, FontObject>, view: readonly number[]): Drawing {
  const any = (test: (font: FontObject) => unknown) => !fonts.size || [...fonts.values()].some(test);
  const about = { named: any((font) => font.name), readable: any((font) => font.name !== NAMELESS) };
  return { ...about, read: () => ({ ...inkOf(fnArray, args, fonts, view), ...about }) };
}

export const readInk = async (page: PdfPageLike): Promise<PageInk> => (await drawingOf(page)).read();

function inkOf(fnArray: readonly number[], args: readonly any[][], fonts: ReadonlyMap<string, FontObject>, view: readonly number[]) {
  const known = new Map<string, Font>();
  // A letter is the same object wherever it is printed
  const prints = new Map<PdfGlyph, Print>();
  const inUse = [""];
  const family = (font: Font) => font.name.replace(/\d+$/u, "");
  const own = new Set<string>();
  fnArray.forEach((fn, i) => {
    if (fn === OP.save || fn === OP.formBegin || fn === OP.groupBegin) inUse.push(inUse.at(-1)!);
    else if (fn === OP.restore || fn === OP.formEnd || fn === OP.groupEnd) inUse.length = Math.max(1, inUse.length - 1);
    else if (fn === OP.setFont) inUse[inUse.length - 1] = args[i][0];
    else if (fn === OP.setGState) for (const [key, value] of args[i][0] ?? []) key === "Font" && (inUse[inUse.length - 1] = value[0]);
    else if (fn === OP.showText) {
      const id = inUse.at(-1)!;
      if (!known.has(id)) known.set(id, readFont(fonts.get(id)?.name ?? ""));
      const font = known.get(id)!;
      if (font.codes === "OML" && !font.snapped && args[i][0].some(renumbered)) own.add(family(font));
    }
  });
  for (const font of known.values()) if (own.has(family(font))) font.codes = undefined;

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

  /** Where a box of the current coordinates lies on the page, as far as it isn't clipped. */
  const seen = (box: ArrayLike<number>) => {
    const { ctm: m, clip: c } = state;
    const xs = [m[0] * box[0] + m[2] * box[1] + m[4], m[0] * box[2] + m[2] * box[3] + m[4]].sort((p, q) => p - q);
    const ys = [m[1] * box[0] + m[3] * box[1] + m[5], m[1] * box[2] + m[3] * box[3] + m[5]].sort((p, q) => p - q);
    return [Math.max(xs[0], c[0]), Math.max(ys[0], c[1]), Math.min(xs[1], c[2]), Math.min(ys[1], c[3])];
  };
  const draw = ([x0, y0, x1, y1]: number[], path?: ArrayLike<number>) => {
    if (hidden || x1 < x0 || y1 < y0) return;
    const flat = y1 - y0 < 2.5 && x1 - x0 > 2 * (y1 - y0);
    shapes.push({ x0, y0, x1, y1, rule: (path?.length ?? 0) <= 16 && flat, start: path ? `${Math.round(path[1])},${Math.round(path[2])}` : "" });
  };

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
      case OP.imageMask:
        // dvips draws a line as one black pixel, stretched
        draw(seen([0, 0, 1, 1]));
        break;
      case OP.constructPath: {
        const [paint, data, box] = a as unknown as [number, ArrayLike<number>[] | null, ArrayLike<number> | null];
        if (box && Number.isFinite(box[0])) {
          const area = seen(box);
          if (clipping) state.clip = area;
          else if (paint !== OP.endPath) draw(area, data?.[0]);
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
        const mcid = marks.filter((id) => id >= 0).at(-1) ?? -1;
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
          let print = prints.get(g);
          if (print?.font !== font) prints.set(g, (print = printOf(g, font)));
          if (print.blank) spaced = true;
          if (print.empty) continue;
          const { text, char, alphabet, centred, sized } = print;
          let { up, down } = print;
          let px = m[0] * from + m[4];
          const py = m[3] * (y + state.rise) + m[5];
          let width = m[0] * g.width * em * state.size * state.scale;
          if (sized === "root") {
            // The smallest one hangs from its line, the taller ones are centred on the axis
            [up, down] = width < 0.9 * size ? [0.04, -0.96] : [0.85, -0.35];
          } else if (sized === "tall") {
            const tall = heightOf(char, width / size, font);
            if (tall > 1.05) [up, down] = [0.25 + tall / 2, 0.25 - tall / 2];
          } else if (sized && width < 0.01 * size) {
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
            at: -1,
            spaced,
            mcid,
            text,
          });
          spaced = false;
        }
        break;
      }
    }
  }
  nameless(glyphs);
  rowSizes(glyphs);
  mathItalics(glyphs, shapes);
  const [left, bottom, right, top] = view;
  return { glyphs, shapes, width: right - left, height: top - bottom, left, bottom };
}

/** What PDF.js calls a font that is only a set of pictures. */
const NAMELESS = "Type3";

/** Nothing is known about a font without a name. But one with nothing in it but a 1 is made for \\mathbb{1}. */
function nameless(glyphs: readonly Glyph[]) {
  for (const font of new Set(glyphs.flatMap((g) => (g.font.name === NAMELESS ? [g.font] : [])))) {
    const own = glyphs.filter((g) => g.font === font);
    const one = own.every((g) => g.char === "1");
    if (one) Object.assign(font, { alphabet: "bb", math: true });
    for (const g of own) Object.assign(g, one ? { alphabet: "bb" } : { unknown: true });
  }
}

/** mathptmx takes the sum of a display from a larger font. It still belongs to a row of the usual size. */
function rowSizes(glyphs: readonly Glyph[]) {
  for (const g of glyphs) {
    if (!g.centred || !SYMBOL_FONT.test(g.font.name)) continue;
    const usual = glyphs.find((o) => !o.centred && Math.abs(o.size * 1.44 - g.size) < 0.02 * g.size && Math.abs(o.y - g.y) < g.size && o.x1 > g.x0 - 3 * g.size && o.x0 < g.x1 + 3 * g.size);
    if (usual) g.size = usual.size;
  }
}

/**
 * With mathptmx, the letters of formulas come from the italics of the text. On a page that has the signs of
 * formulas but no letters made for them, a letter on its own is a symbol, and so are a few beside a sign.
 */
export const SHORT_WORDS = new Set("all an and any are as at be but by can for has if in is it its let no not of on one or set so the to two via was we".split(" "));
function mathItalics(glyphs: readonly Glyph[], shapes: readonly Shape[]) {
  const letter = /^[A-Za-z]$/u;
  if (glyphs.some((g) => g.font.math && /^(it|bi)$/u.test(g.alphabet) && letter.test(g.char))) return;
  if (!glyphs.some((g) => (g.font.math ? g.char && !/^[•∙∗*†‡§¶]$/u.test(g.char) : /^(CMR|LMRoman)/iu.test(g.font.name) && /^[=+]$/u.test(g.char)))) return;
  const words: Array<{ from: number; to: number }> = [];
  const next = (i: number) => {
    const [a, b] = [glyphs[i], glyphs[i + 1]];
    return b && Math.abs(a.y - b.y) < 0.02 * a.size + 0.02 && Math.abs(a.size - b.size) < 0.02 * a.size ? (b.x0 - a.x1) / a.size : Infinity;
  };
  glyphs.forEach((g, i) => {
    // Computer Modern has other letters for formulas, so its italics are always words
    if (g.font.math || !/^(it|bi)$/u.test(g.alphabet) || !letter.test(g.char) || /^(CM|LM|SF)/iu.test(g.font.name)) return;
    const last = words.at(-1);
    if (last?.to === i - 1 && !g.spaced && glyphs[i - 1].font === g.font && Math.abs(next(i - 1)) < 0.13) last.to = i;
    else words.push({ from: i, to: i });
  });
  const italics = new Map<Font, Font>();
  words.forEach(({ from, to }, k) => {
    const [first, last] = [glyphs[from], glyphs[to]];
    const [before, after] = [glyphs[from - 1], glyphs[to + 1]];
    // Signs of a formula never come from the italics, so (a) or i.e. are words
    const touches = (o: Glyph | undefined, gap: number) => o && Math.abs(gap) < 0.13 && o.font === first.font && !letter.test(o.char);
    if (touches(before, next(from - 1)) || touches(after, next(to))) return;
    const prose = (o: { from: number; to: number } | undefined, gap: number) => o && o.to > o.from && glyphs[o.from].font === first.font && gap > 0.13 && gap < 0.7;
    const among = (words[k - 1]?.to === from - 1 && prose(words[k - 1], next(from - 1))) || (words[k + 1]?.from === to + 1 && prose(words[k + 1], next(to)));
    const sided = (o: Glyph | undefined, gap: number) => !o || gap > 0.2 && (o.font === first.font || !/^[=<>≤≥+−×⊂∈→,(]$/u.test(o.char));
    const apart = sided(before, next(from - 1)) && sided(after, next(to));
    if (from === to ? /^[aAI]$/u.test(first.char) && (among || apart) : among || to - from > 2) return;
    if (from < to && SHORT_WORDS.has(glyphs.slice(from, to + 1).map((g) => g.char).join("").toLowerCase())) return;
    if (from < to) {
      const sign = (o: Glyph | undefined) =>
        o && (o.font.math || /^(CMR|LMRoman)/iu.test(o.font.name) || Math.abs(o.size - first.size) > 0.1 * first.size) &&
        Math.max(first.x0 - o.x1, o.x0 - last.x1) < 0.35 * Math.max(o.size, first.size) &&
        (o.centred ? o.top > first.y && o.bottom < first.y : Math.abs(o.y - first.y) < Math.max(o.size, first.size));
      // The line of a fraction is not much wider than the letters over or under it
      const barred = shapes.some((s) => s.rule && s.x0 < first.x0 + 1 && s.x1 > last.x1 - 1 && s.x1 - s.x0 < last.x1 - first.x0 + 2 * first.size && s.y0 < first.y + 1.2 * first.size && s.y1 > first.y - 0.8 * first.size);
      // So does cos x dx, where the letters of the name stand in the font of the text
      let name = "";
      for (let i = from - 1; i >= 0 && /^[a-z]$/u.test(glyphs[i].char) && glyphs[i].alphabet === "rm" && (i === from - 1 ? next(i) < 0.35 : !glyphs[i + 1].spaced && Math.abs(next(i)) < 0.13); i--) name = glyphs[i].char + name;
      if (!sign(before) && !sign(after) && !barred && !FUNCTIONS.has(name)) return;
    }
    for (let i = from; i <= to; i++) {
      const { font } = glyphs[i];
      if (!italics.has(font)) italics.set(font, { ...font, math: true });
      glyphs[i].font = italics.get(font)!;
    }
  });
}

const strip = (text: string) => (text > " " && text < "\x7f" && text.length === 1 ? text : text.normalize("NFKC").replace(/[\s\u00ad\ufe00-\ufe0f]/gu, ""));

/** Tie every glyph to its place in the text items. False when the two don't tell the same story. */
export function alignItems(glyphs: Glyph[], items: readonly PdfTextItemLike[]): boolean {
  let at = 0;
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
      if (done > 0 && glyphs[at - 1].text.startsWith(plain, done)) {
        // The next part of a ligature or of a letter with its accent
        done += plain.length;
        glyphs[at - 1].length = offset - glyphs[at - 1].offset;
        continue;
      }
      let k = at;
      const end = Math.min(glyphs.length, at + 60);
      const fits = ({ text }: Glyph) => text && (text.startsWith(plain) || plain.startsWith(text));
      while (k < end && !fits(glyphs[k])) k++;
      if (k >= end) {
        if (++missed > 8) return false;
        continue;
      }
      const glyph = glyphs[k];
      [glyph.item, glyph.offset, glyph.length] = [item, from, offset - from];
      done = plain.length;
      at = k + 1;
    }
  }
  return true;
}
