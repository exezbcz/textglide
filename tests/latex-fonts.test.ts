import assert from "node:assert/strict";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { buildPageLayoutFromTextContent, extractSliceText } from "../packages/core/src/index.ts";
import { decode, drawingOf, readFont, readInk } from "../packages/core/src/latex/glyphs.ts";
import { latexCopy } from "../packages/core/src/latex/index.ts";

/** What a glyph is read as: its font, its code in the PDF and what PDF.js takes it for. */
const read = (font: string, code: number, unicode: string, width = 500) => {
  const { char, alphabet } = decode({ originalCharCode: code, unicode, width }, readFont(font));
  return `${alphabet}:${char}`;
};

test("a symbol that PDF.js could not name, and took for a letter or digit", () => {
  assert.equal(read("CMSY10", 0x36, "6"), "rm:\u0338", "the stroke of ≠");
  assert.equal(read("LMMathSymbols10-Regular", 0x37, "7"), "rm:↦");
  assert.equal(read("CMSY10", 0x64, "d"), "rm:⌈");
  assert.equal(read("CMSY10", 0x63, "c"), "rm:⌋");
  assert.equal(read("CMSY10", 0x41, "A"), "cal:A", "script capitals are letters");
  assert.equal(read("CMMI10", 0x64, "d"), "it:d", "so are the letters of math italic");
  assert.equal(read("MSBM10", 0x52, "R"), "bb:R");
});

test("TeX fonts hold their first symbols a second time, further up", () => {
  assert.equal(read("Cmsy10", 0xa1, "¡"), "rm:−");
  assert.equal(read("Fourier-Math-Symbols", 0xb4, "≡"), "rm:≡");
  assert.equal(read("Fourier-Math-Symbols", 0x36, "6"), "rm:\u0338");
  assert.equal(read("Fourier-Math-Letters-Italic", 0xb2, "ǫ"), "it:ϵ");
  assert.equal(read("Fourier-Math-Letters", 0xa1, "Γ"), "rm:Γ");
  assert.equal(read("Fourier-Math-Extension", 0xb5, "("), "rm:(");
  assert.equal(read("Fourier-Math-BlackBoard", 0x52, "R"), "bb:R");
  assert.equal(read("txsys", 0xb8, "+"), "rm:+", "unless the font has something else there");
});

test("math fonts that go with Times and Libertine", () => {
  assert.equal(read("NimbusRomNo9L-ReguItal", 0x78, "x"), "it:x");
  assert.equal(read("NimbusRomNo9L-MediItal", 0x78, "x"), "bi:x");
  assert.equal(read("StandardSymL-Slant_167", 0x61, "α"), "it:α");
  assert.equal(read("StandardSymL", 0x57, "Ω"), "rm:Ω");
  assert.equal(read("StandardSymL-Slant_167", 0x6a, "ϕ"), "it:φ", "\\varphi, which Symbol calls the other phi");
  assert.equal(read("LibertineMathMI", 0x30, "𝑎"), "it:a");
  assert.equal(read("txmiaX", 0x3d, "="), "rm:=");
  assert.equal(read("esint10", 0x02, "ˆ"), "rm:∫");
});

test("mathabx has a code table of its own", () => {
  assert.equal(read("TeX-matha10", 0x00, "`"), "rm:+");
  assert.equal(read("TeX-matha10", 0x10, "“"), "rm:=");
  assert.equal(read("TeX-matha10", 0x70, "p"), "rm:(");
  assert.equal(read("TeX-matha10", 0xa5, "ě"), "rm:≥");
  assert.equal(read("TeX-matha10", 0x54, "T"), "rm:", "a sign that Unicode doesn't have");
  assert.equal(read("TeX-mathb10", 0x72, "r"), "rm:⌈");
  assert.equal(read("TeX-mathx10", 0xb8, "ÿ"), "rm:∑");
  assert.equal(read("TeX-mathx10", 0x09, "¯"), "rm:)");
  assert.equal(read("TeX-mathx10", 0x72, "r"), "rm:\u0303");
  assert.equal(read("TeX-mathx10", 0x44, "D"), "rm:⟩");
});

test("a symbol font that nobody knows says nothing", () => {
  assert.equal(read("TeX-mathb10", 0x4a, "J"), "rm:");
  assert.equal(read("stmary10", 0x4a, "J"), "rm:");
  assert.equal(read("txexs", 0xd6, "Ö"), "rm:");
  assert.equal(read("MnSymbol10", 0x12, "≤"), "rm:≤", "a true math symbol can be trusted");
});

/** A page that draws these letters at (100, 100), each [font, code, character], and then the other operations. */
function page(letters: Array<[string, number, string]>, more: Array<[number, unknown[]]> = []) {
  const fonts = [...new Set(letters.map(([font]) => font))];
  const ops: Array<[number, unknown[]]> = [
    [31, []], [42, [[1, 0, 0, 1, 100, 100]]],
    ...letters.flatMap(([font, code, unicode]): Array<[number, unknown[]]> => [[37, [font, 10]], [44, [[{ originalCharCode: code, unicode, width: 500 }]]]]),
    [32, []], ...more,
  ];
  return {
    view: [0, 0, 600, 800],
    getOperatorList: async () => ({ fnArray: ops.map(([fn]) => fn), argsArray: ops.map(([, args]) => args) }),
    commonObjs: { get: (id: string, done: (font: unknown) => void) => done({ name: id, fontMatrix: [0.001, 0, 0, 0.001, 0, 0] }) },
  } as unknown as Parameters<typeof readInk>[0];
}

test("dvips draws lines as an image of a single pixel", async () => {
  const { shapes } = await readInk(page([["CMMI10", 0x78, "x"]], [[10, []], [12, [30, 0, 0, 0.4, 100, 110]], [90, []], [11, []]]));
  assert.deepEqual(shapes.map((s) => [s.x0, s.x1, s.rule]), [[100, 130, true]]);
  assert.ok(Math.abs(shapes[0].y1 - shapes[0].y0 - 0.4) < 1e-6);
});

test("a drawing that is kept lets go of the page and of PDF.js's own list", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const watched: Record<string, WeakRef<object>> = {};
  const read = async () => {
    const from = page([["CMMI10", 0x78, "x"]]);
    const list = await from.getOperatorList();
    Object.assign(watched, { page: new WeakRef(from), list: new WeakRef(list) });
    return drawingOf(Object.assign(from, { getOperatorList: async () => list }));
  };
  const drawing = await read();
  // What a WeakRef was asked for stays until the end of the task
  await new Promise((done) => setTimeout(done));
  collect();
  assert.deepEqual(Object.keys(watched).filter((name) => watched[name].deref()), []);
  assert.equal(drawing.read().glyphs[0].char, "x");
});

test("a font without a name", async () => {
  const chars = async (letters: Array<[string, number, string]>) => (await readInk(page(letters))).glyphs.map((g) => (g.unknown ? "?" : `${g.alphabet}:${g.char}`));
  assert.deepEqual(await chars([["CMMI10", 0x78, "x"], ["Type3", 0x31, "1"]]), ["it:x", "bb:1"], "the \\mathbb{1} of bbm is only there as a picture");
  assert.deepEqual(await chars([["CMMI10", 0x78, "x"], ["Type3", 0x31, "1"], ["Type3", 0x32, "2"]]), ["it:x", "?", "?"], "the numbers of a figure");
  assert.equal((await readInk(page([["Type3", 0x78, "x"]]))).readable, false);
});

/** A letter at its place: font, code, character, x, y, width, size. */
type Letter = [string, number, string, number, number, number, number?];

/** Upright words, or italic letters of math, one after the other. */
const word = (text: string, x: number, y = 100) => [...text].map((ch, i): Letter => ["NimbusRomNo9L-Regu", ch.charCodeAt(0), ch, x + 5 * i, y, 5]);
const italic = (ch: string, x: number, y: number, width: number, size = 10): Letter => ["CMMI10", ch.charCodeAt(0), ch, x, y, width, size];
const digit = (ch: string, x: number, y: number, size = 10): Letter => ["CMR10", ch.charCodeAt(0), ch, x, y, 0.5 * size, size];

test("a font of TeX's letters that numbers them in its own way", async () => {
  // Newer versions of newtx do. The names in the PDF are right, and one that TeX's table contradicts is enough to see it
  const chars = async (letters: Array<[string, number, string]>) => (await readInk(page(letters) as never)).glyphs.map((g) => `${g.alphabet}:${g.char}`);
  assert.deepEqual(await chars([["NewTXMI", 0x3c, "ℓ"], ["NewTXMI", 0x2b, "𝑉"], ["NewTXMI", 0x5c, "𝜃"], ["NewTXMI", 0x7a, "<"]]), ["it:ℓ", "it:V", "it:θ", "rm:<"]);
  assert.deepEqual(await chars([["NewTXMI7", 0x3c, "ℓ"], ["NewTXMI", 0x2b, "𝑉"]]), ["it:ℓ", "it:V"], "its other sizes do the same");
  assert.deepEqual(await chars([["NewTXMI", 0x5c, "𝜃"], ["NewTXMI", 0x7a, "<"]]), ["it:θ", "rm:<"], "a page with nothing but Greek letters in it");
  assert.deepEqual(await chars([["NewTXMI", 0x3c, "ℓ"]]), ["it:ℓ"]);
  assert.deepEqual(await chars([["CMMI10", 0x0f, "𝜀"], ["CMMI10", 0x3a, ":"], ["CMMI10", 0x60, "ℓ"]]), ["it:ϵ", "rm:.", "it:ℓ"], "a name for the wrong epsilon is no reason to doubt the numbers");
  assert.equal((await chars([["CMMI10", 0x01, "𝛥"], ["CMMI10", 0x0f, "𝜀"]]))[1], "it:ϵ", "nor is a slanted capital, which has a place of its own");
  assert.deepEqual(await chars([["NewTXMI", 0x3a, ":"], ["NewTXMI", 0x56, "𝑉"], ["NewTXMI", 0x12, "𝜃"]]), ["rm:.", "it:V", "it:θ"], "the old numbers");
  const other: Array<[number, unknown[]]> = [[31, []], [9, [[["Font", ["Other", 10]]]]], [44, [[{ originalCharCode: 0x2b, unicode: "𝑉", width: 500 }]]], [32, []]];
  assert.equal((await readInk(page([["CMMI10", 0x0f, "𝜀"]], other))).glyphs[0].char, "ϵ", "a letter of another font, chosen in another way");
});

/** A page with these letters, and with lines given as [x0, x1, y], ready to be copied. The text `apart` gets a block of its own. */
async function written(letters: Letter[], lines: Array<[number, number, number]> = [], apart?: string, without = 0) {
  const ops = letters.flatMap(([font, code, unicode, x, y, width, size = 10]): Array<[number, unknown[]]> => [
    [37, [font, size]], [42, [[1, 0, 0, 1, x, y]]], [44, [[{ originalCharCode: code, unicode, width: (width * 1000) / size, isSpace: code === 32 }]]],
  ]);
  const rules = lines.flatMap(([x0, x1, y]): Array<[number, unknown[]]> => [[10, []], [12, [x1 - x0, 0, 0, 0.4, x0, y - 0.2]], [90, []], [11, []]]);
  const ink = page([], [[31, []], ...ops, [32, []], ...rules]);
  const items = letters.map(([, , str, x, y, width, size = 10]) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size, dir: "ltr", hasEOL: false }));
  const viewport = { width: 600, height: 800, scale: 1, transform: [1, 0, 0, -1, 0, 800], convertToViewportPoint: (x: number, y: number) => [x, 800 - y] };
  const layout = buildPageLayoutFromTextContent(1, { items, styles: {} } as never, viewport as never);
  const alone = layout.runs.findIndex((run) => run.text === apart);
  if (alone >= 0) {
    layout.runs.forEach((run, i) => (run.blockId = Math.sign(i - alone) + 1));
    layout.blocks = [0, 1, 2].map((id) => {
      const rects = layout.runs.filter((run) => run.blockId === id).map((run) => run.rect);
      const [x, y] = [Math.min(...rects.map((b) => b.x)), Math.min(...rects.map((b) => b.y))];
      const rect = { x, y, width: Math.max(...rects.map((b) => b.x + b.width)) - x, height: Math.max(...rects.map((b) => b.y + b.height)) - y };
      return { ...layout.blocks[0], id, rect };
    });
  }
  const endRun = layout.runs.length - 1 - without;
  const range = { startRun: 0, startOffset: 0, endRun, endOffset: layout.runs[endRun].text.length };
  const writer = latexCopy({ getPage: async () => ink });
  await writer.prepare([layout]);
  return { layout, writer, range, copy: (part = range) => writer.write(layout, part, {}) ?? extractSliceText(layout, part.startRun, part.startOffset, part.endRun, part.endOffset).text };
}

/** What is copied from such a page. */
const copied = async (...page: Parameters<typeof written>) => (await written(...page)).copy();

test("a symbol that nobody knows spoils the formula it stands in", async () => {
  const line = (...middle: Letter[]) => copied([...word("space", 50), ["CMMI10", 0x78, "x", 100, 100, 5.7], ...middle, ["CMMI10", 0x79, "y", 125.5, 100, 4.9], ...word("given", 133), ...word("with", 161)]);
  const arrow: Letter = ["CMSY10", 0x21, "→", 110.5, 100, 10];
  assert.match(await line(arrow), /space \$x \\to y\$ given/u);
  assert.match(await line(["TeX-mathb10", 0xe3, "ã", 109.5, 100, 2.8], arrow), /\$x \\hookrightarrow y\$/u);
  assert.doesNotMatch(await line(["TeX-mathb10", 0x4a, "J", 107.5, 100, 2.8], arrow), /\$/u);
  assert.doesNotMatch(await line(["txexs", 0xd6, "Ö", 100, 109, 5], arrow), /\$/u, "a big operator hangs below its place");
});

test("a letter that its font keeps where others have the space", async () => {
  const K: Letter = ["LibertineMathMI", 32, "𝐾", 110, 100, 6.4];
  assert.match(await copied([...word("with", 80), K, ["CMR10", 0x3d, "=", 119, 100, 7.8], digit("4", 129.6, 100), ...word("sets", 138)]), /with \$K = 4\$ sets/u);
});

test("small letters belong to the nearest line", async () => {
  // tr B with a low index, right above a word of the next line
  const low = [...word("so", 60), italic("B", 80, 100, 7.6), italic("A", 88, 103.6, 5.8, 7), italic("Q", 87.6, 94.9, 5.8, 7), italic("i", 93.4, 93.8, 2.4, 5), ...word("but", 101), ...word("arrive", 40, 86.4), ...word("then", 80, 86.4)];
  const index = await copied(low);
  assert.match(index, /so \$B_\{Q_i\}\^A\$ but/u);
  // n = 0, and right below its sign the exponent of w
  const below = await copied([
    ...word("for", 65), italic("n", 85.1, 100, 6), ["CMR10", 0x3d, "=", 93.9, 100, 7.8], digit("0", 104.5, 100), ...word("we", 113),
    ...word("have", 55, 88), italic("w", 80, 88, 7.2), italic("N", 87.4, 91.6, 5.9, 7), ["CMR10", 0x2b, "+", 93.3, 91.6, 5.4, 7], digit("1", 98.7, 91.6, 7), ...word("too", 106, 88),
  ]);
  assert.match(below, /\$n = 0\$/u);
  assert.match(below, /\$w\^\{N\+1\}\$/u);
});

test("a line over a letter, right below an index of the line above", async () => {
  const letters = [...word("so", 60, 113.5), italic("x", 76, 113.5, 5.7), digit("3", 81.7, 110.9, 7), ...word("and", 95, 113.5), ...word("the", 60), italic("B", 80, 100, 7.6), italic("k", 87.6, 98.5, 4.3, 7), ...word("are", 96)];
  assert.match(await copied(letters, [[80, 87.6, 108.7]]), /the \$\\overline\{B\}_k\$ are/u);
});

test("a root sign without a character, drawn before all text", async () => {
  // PDF.js has no text for it, so only the order of drawing says which block it belongs to
  const root: Letter = ["CMSY10", 0x70, "", 80, 108.4, 8.3];
  const letters = [root, italic("x", 88.3, 100, 5.7), ["CMR10", 0x3d, "=", 97, 100, 7.8] as Letter, italic("y", 107.6, 100, 4.9), ...word("holds", 118)];
  const lines: Array<[number, number, number]> = [[88.3, 94, 108.6]];
  assert.match(await copied(letters, lines), /\$\\sqrt\{x\} = y\$ holds/u);
  assert.match(await copied(letters, lines, "="), /\$\\sqrt\{x\} = y\$ holds/u, "in a formula of several blocks");
});

test("letters of a text font before a tall bracket", async () => {
  const letter = (ch: string, x: number): Letter => ["NimbusRomNo9L-ReguItal", ch.charCodeAt(0), ch, x, 100, 5];
  const rest: Letter[] = [["CMEX10", 0x10, "(", 111, 111.1, 5], letter("x", 116), ["CMEX10", 0x11, ")", 121, 111.1, 5], ["CMSY10", 0x14, "≤", 129, 100, 7.8], digit("1", 140, 100)];
  assert.match(await copied([...word("and", 70), letter("n", 100), letter("V", 105), ...rest, ...word("holds", 150)]), /and \$nV\S*\(x\S*\) \\le 1\$ holds/u);
});

test("the letters of an index as small as the letter it hangs on", async () => {
  const small = (ch: string, x: number, y: number): Letter => italic(ch, x, y, 3.6, 6);
  const sum: Letter[] = [["CMEX10", 0x58, "∑", 100, 109, 14.4], small("g", 99.6, 89.4), ["CMSY10", 0x32, "∈", 103.4, 89.4, 4, 6], small("Z", 107.6, 89.4), small("l", 111.2, 87.3), small("h", 99.6, 82), ["CMSY10", 0x32, "∈", 103.4, 82, 4, 6], small("Z", 107.6, 82), small("k", 111.2, 79.9)];
  assert.match(await copied([...sum, italic("x", 116, 100, 5.7), ["CMR10", 0x3d, "=", 125, 100, 7.8], digit("0", 136, 100)]), /\\substack\{g\\in Z_l \\\\ h\\in Z_k\}/u);
});

test("letters of a text font right after the name of a function", async () => {
  const slanted = (ch: string, x: number, y = 100): Letter => ["NimbusRomNo9L-ReguItal", ch.charCodeAt(0), ch, x, y, 5];
  const eq = (x: number, y = 100): Letter => ["CMR10", 0x3d, "=", x, y, 7.8];
  // The next line starts with its sign, so nothing but the name shows that x dx is a formula
  const text = await copied([...word("so", 45), slanted("y", 60), eq(68), ...word("cos", 79), slanted("x", 95.6), slanted("d", 101.7), slanted("x", 106.7), eq(68, 86), digit("1", 79, 86)]);
  assert.match(text, /\\cos xdx/u);
  assert.doesNotMatch(text, /\\text/u);
});

test("one digit over a very long line", async () => {
  // As wide as the page, and the layout of the page keeps the digit apart
  const row = (y: number) => Array.from({ length: 40 }, (_, i): Letter => (i % 39 ? italic("xyzuv"[i % 5], 112 + 9.8 * i, y, 9.5) : ["CMR10", i ? 0x29 : 0x28, i ? ")" : "(", 112 + 9.8 * i, y, 9.5]));
  const text = await copied([italic("F", 80, 147.3, 6.4), ["CMR10", 0x3d, "=", 92, 147.3, 7.8], ...row(154.7), ...row(139.8), digit("1", 305.3, 126.1), ...row(111.2)], [[112, 503.7, 150.3], [112, 503.7, 122.8]], "1");
  assert.doesNotMatch(text, /overline/u);
  assert.match(text, /\\frac\{1\}/u);
});

test("an arrow over letters is not left behind", async () => {
  const arrow = (x: number, y: number): Letter[] => [["CMSY10", 0, "−", x, y, 7.75], ["CMSY10", 0x21, "→", x, y, 9.96]];
  const equals = (x: number, y = 100): Letter => ["CMR10", 0x3d, "=", x, y, 7.8];
  const rest = (x: number): Letter[] => [["CMR10", 0x28, "(", x, 100, 3.9], italic("t", x + 3.9, 100, 3.6), ["CMR10", 0x29, ")", x + 7.5, 100, 3.9]];
  assert.match(await copied([...arrow(245.6, 106.9), italic("f", 247.5, 100, 4.9), ...rest(255.6), equals(270), italic("g", 281, 100, 5)]), /\\overrightarrow\{f\}\(t\) = g/u);
  assert.match(await copied([...arrow(245.6, 106.9), italic("A", 243, 100, 7.5), italic("B", 250.5, 100, 7.6), equals(262), italic("g", 273, 100, 5)]), /\\overrightarrow\{AB\} = g/u);
  const apart = await copied([italic("a", 235, 114, 5), ...arrow(245.6, 114), italic("b", 260, 114, 4.3), italic("f", 247.5, 100, 4.9), ...rest(255.6), equals(270), italic("g", 281, 100, 5)]);
  assert.doesNotMatch(apart, /overrightarrow/u, "an arrow between two letters, on the line above");
  const tight = await copied([italic("x", 236, 109.6, 5.7), ...arrow(245.6, 109.6), italic("y", 259, 109.6, 5), italic("f", 248, 100, 4.9), equals(270), italic("g", 281, 100, 5)]);
  assert.doesNotMatch(tight, /overrightarrow/u, "even when the lines are as close as in a substack");
  const back: Letter[] = [["CMSY10", 0x20, "←", 245.6, 100, 9.96], ["CMSY10", 0, "−", 249.6, 100, 7.75]];
  const stacked = await copied([italic("A", 232, 100, 7.5), ...arrow(246.6, 105.5), ...back, italic("B", 262, 100, 7.6)]);
  assert.doesNotMatch(stacked, /overrightarrow/u, "an arrow over another arrow");
});

test("functions that LaTeX has no command for", async () => {
  const name = (text: string, x: number): Letter[] => [...text].map((ch, i): Letter => ["CMR10", ch.charCodeAt(0), ch, x + 4.5 * i, 100, 4.5]);
  const text = await copied([...name("sech", 100), digit("2", 118.2, 103.6, 7), ["CMMI10", 0x1a, "ρ", 122.5, 100, 5.2], ["CMR10", 0x3d, "=", 130.5, 100, 7.8], ["CMMI10", 0x11, "η", 141, 100, 5]]);
  assert.match(text, /^\$+\\operatorname\{sech\}\^2 ?\\rho = \\eta\$+$/u);
});

/** x = y at this place. */
const equation = (x: number, y = 100): Letter[] => [italic("x", x, y, 5.7), ["CMR10", 0x3d, "=", x + 8.5, y, 7.8], italic("y", x + 19, y, 4.9)];

test("the bullet of a list is not a part of the formula after it", async () => {
  const bullet: Letter = ["CMSY10", 0x0f, "•", 100, 100, 5];
  assert.equal(await copied([bullet, ...equation(110)]), "• $x = y$");
  assert.match(await copied([bullet, ...equation(110), ...word("holds", 140)]), /^• \$x = y\$ holds$/u);
});

test("a number at the left of a display, close to it", async () => {
  const number = [..."(1.2)"].map((ch, i): Letter => ["CMR10", ch.charCodeAt(0), ch, 100 + 4.5 * i, 100, 4.5]);
  const lines = [130, 117, 83, 70].flatMap((y) => word("wordswordswordswordswordswords", 100, y));
  assert.match(await copied([...lines, ...number, ...equation(126.5)]), /\$\$x = y \\tag\{1\.2\}\$\$/u);
  const text = (y: number) => word("wordswordswordswordswordswords", 100, y);
  const inProse = await copied([...text(126), ...text(113), ...number, ...word("if", 122.5), ...equation(136), ["CMMI10", 0x3b, ",", 160, 100, 2.8], ...equation(167), ["CMMI10", 0x3b, ",", 191, 100, 2.8], ...equation(198), ...text(87), ...text(74)]);
  assert.match(inProse, /\(1\.2\) if \$x = y/u, "a line of the text that begins with a reference");
  assert.doesNotMatch(inProse, /tag/u);
  const short = await copied([...text(126), ...text(113), ...number, ...equation(126.5), ...text(87), ...text(74)]);
  assert.doesNotMatch(short, /tag/u, "and one with nothing but a formula after it, no further apart than the lines of the text");
});

test("a line with a bracket that never closes", async () => {
  const text = await copied([["CMR10", 0x28, "(", 100, 100, 3.9], digit("2", 104, 100), ["CMMI10", 0x19, "π", 109, 100, 5.7]]);
  assert.match(text, /\(\s?\$?2/u);
});

test("signs in the text beside formulas", async () => {
  assert.equal(await copied([...word("costs", 100), ["NimbusRomNo9L-Regu", 0x24, "$", 128, 100, 5], ...word("5", 133), ...word("if", 141), ...equation(155)]), "costs \\$5 if $x = y$", "a dollar would open a formula");
  assert.equal(await copied([...word("costs", 100), ["NimbusRomNo9L-Regu", 0x24, "$", 128, 100, 5], ...word("5", 133)]), "costs $5", "but nothing changes without formulas");
  assert.equal(await copied([...word("image", 100), ["CMSY10", 0x21, "!", 128, 100, 10], ...word("text", 141)]), "image → text", "PDF.js takes the code for the character");
  assert.equal(await copied([...word("a", 100), ["CMSY10", 0x6a, "j", 108, 100, 2.8], ...word("b", 114)]), "a ∣ b");
  assert.equal(await copied([...word("a", 100), ["CMSY10", 0x6a, "|", 108, 100, 2.8], ...word("b", 114)]), "a | b", "a sign that has its name stays as it is");
});

test("a selection that ends inside a number of a formula", async () => {
  const letters: Letter[] = [...word("given", 70), ...word("that", 98), ...equation(121), ...word("holds", 148), ...word("with", 176), digit("1", 199, 100), digit("2", 204, 100), ["CMR10", 0x3d, "=", 212, 100, 7.8], italic("z", 223, 100, 4.7)];
  assert.equal(await copied(letters), "given that $x = y$ holds with $12 = z$");
  assert.equal(await copied(letters, [], undefined, 3), "given that $x = y$ holds with 1", "only the formula that is cut in two copies as characters");
});

test("a formula broken over two lines copies the same every time", async () => {
  const equals: Letter = ["CMR10", 0x3d, "=", 176.7, 100, 7.8];
  const letters: Letter[] = [...word("given", 70), ...word("that", 98), ...word("also", 121), ...equation(150), equals, italic("z", 70, 88, 4.7), ...word("holds", 80, 88), ...word("for", 108, 88), ...word("everything", 126, 88)];
  const { copy } = await written(letters);
  assert.equal(copy(), "given that also $x = y = z$ holds for everything");
  assert.equal(copy(), "given that also $x = y = z$ holds for everything");
});

test("a selection that ends inside a ligature copies the letters that are selected", async () => {
  // One sign in the font, two letters in the text
  const { copy, range, layout } = await written([...word("so", 70), italic("y", 88, 100, 4.9), ["CMR7", 0x0c, "fi", 93, 98.5, 4, 7], ["CMR10", 0x3d, "=", 100, 100, 7.8], italic("x", 111, 100, 5.7), ...word("holds", 122)]);
  const at = layout.runs.findIndex((run) => run.text === "fi");
  assert.equal(copy(), "so $y_{\\mathrm{fi}} = x$ holds");
  assert.equal(copy({ ...range, endRun: at, endOffset: 1 }), "so yf", "nothing that is not selected");
  assert.equal(copy({ ...range, startRun: at, startOffset: 1 }), "i = x holds", "and nothing less");
});

/** Rows of single letters between tall brackets, this far apart. */
const matrix = (gap: number, rows = ["ab", "cd"]): Letter[] => {
  const width = Math.max(...rows.map((row) => row.length)) * (5 + gap) - gap;
  return [["CMEX10", 0x12, "(", 100, 114.5, 6], ...rows.flatMap((row, i) => [...row].map((ch, k): Letter => italic(ch, 107 + k * (5 + gap), 106 - 12 * i, 5))), ["CMEX10", 0x13, ")", 108 + width, 114.5, 6]];
};

test("a matrix never loses a column, however close its columns are", async () => {
  assert.match(await copied(matrix(10)), /\\begin\{pmatrix\} a & b \\\\ c & d \\end\{pmatrix\}/u);
  assert.match(await copied(matrix(4)), /\\begin\{pmatrix\} a & b \\\\ c & d \\end\{pmatrix\}/u);
  // Between a thin space and a narrow column nobody can tell
  assert.doesNotMatch(await copied(matrix(3)), /\\/u);
  assert.match(await copied(matrix(0.2)), /\\begin\{pmatrix\} ab \\\\ cd \\end\{pmatrix\}/u);
});

test("signs alone in the cells of a matrix are columns too", async () => {
  const signs = (gap: number) => matrix(gap, ["+-", "-+"]).map((letter): Letter => (/^[+-]$/u.test(letter[2]) ? ["CMSY10", letter[2] === "+" ? 0x06 : 0x00, letter[2] === "+" ? "±" : "−", ...(letter.slice(3) as [number, number, number])] : letter));
  assert.match(await copied(signs(4)), /\\begin\{pmatrix\} \\pm & - \\\\ - & \\pm \\end\{pmatrix\}/u);
  assert.doesNotMatch(await copied(signs(2.6)), /\\/u);
});

test("the wide space around an implication is no column", async () => {
  const row = (y: number, ch: string, sign: boolean): Letter[] => [
    ...(ch ? [italic(ch, 107, y, 5.7)] : []), ["CMR10", 0x3d, "=", 118.3, y, 7.8], ["CMSY10", 0x29, "⇒", 124.4, y, 10],
    ...(sign ? [["CMSY10", 0x00, "−", 140, y, 7.8] as Letter] : []), digit("1", sign ? 147.8 : 140, y),
  ];
  const both = (a: string, b: string, sign = true): Letter[] => [["CMEX10", 0x12, "(", 100, 114.5, 6], ...row(106, a, sign), ...row(94, b, sign), ["CMEX10", 0x13, ")", 155, 114.5, 6]];
  assert.doesNotMatch(await copied(both("x", "y")), /&/u);
  assert.match(await copied(both("x", "y")), /x \\(?:implies|Longrightarrow) ?-1 \\\\ y/u);
  assert.doesNotMatch(await copied(both("", "", false)), /&/u, "also at the start of every row");
});

test("a brace never loses its label", async () => {
  // A label of 300 letters is given up, and so is the brace
  const label = Array.from({ length: 300 }, (_, i): Letter => italic("xyz"[i % 3], 100 + 0.6 * i, 86, 0.55, 7));
  const brace = (letters: Letter[]) => copied([...Array.from({ length: 36 }, (_, i): Letter => italic("abc"[i % 3], 100 + 5 * i, 100, 5)), ...[0x7c, 0x7b, 0x7a, 0x7d].map((code, i): Letter => ["CMEX10", code, "z", 100 + 45 * i, 97, 45]), ...letters, ["CMR10", 0x3d, "=", 284, 100, 7.8], digit("0", 296, 100)]);
  const short = await brace([italic("n", 188, 86, 4, 7)]);
  assert.match(short, /\\underbrace\{.*\}_\{?n\}?/u, short);
  assert.doesNotMatch(await brace(label), /\\underbrace/u);
});

test("a bracket in the label below an arrow does not end it", async () => {
  const small = (ch: string, x: number, y: number): Letter => (/[[\]]/u.test(ch) ? ["CMR7", ch.charCodeAt(0), ch, x, y, 2.5, 7] : italic(ch, x, y, 4, 7));
  const arrow: Letter[] = [["CMSY10", 0x00, "−", 100, 100, 7.8], ["CMSY10", 0x21, "→", 106.1, 100, 10]];
  const text = await copied([italic("x", 91, 100, 5.7), ...arrow, small("f", 106, 105), small("a", 101.5, 91), small("[", 105.5, 91), small("b", 108, 91), small("]", 112, 91), italic("y", 119, 100, 4.9)]);
  assert.match(text, /x \\xrightarrow\[\{a\[b\]\}\]\{f\} ?y/u);
});

test("a page of small letters around sums is read in step with its length", async () => {
  const dense = (n: number): Letter[] => [["CMEX10", 0x58, "∑", 300, 109, 14.4], ...Array.from({ length: n }, (_, i): Letter => italic("xyz"[i % 3], 60 + (480 * i) / n, 89.4, 480 / n, 6)), italic("x", 316, 100, 5.7), ["CMR10", 0x3d, "=", 325, 100, 7.8], digit("0", 336, 100)];
  const { cpuUsage } = process;
  const took = async (n: number) => {
    const start = cpuUsage();
    const text = await copied(dense(n));
    assert.doesNotMatch(text, /\\sum/u, "no sum without its limit");
    const { user, system } = cpuUsage(start);
    return (user + system) / 1000;
  };
  await took(300);
  assert.ok((await took(5000)) < 1200);
});

test("a very long row below a sum takes no time", async () => {
  // Off its centre, so that every part of it could be the limit
  const row = Array.from({ length: 2400 }, (_, i): Letter => italic("xyz"[i % 3], 27 + 0.2 * i, 89.4, 0.19, 6));
  const start = performance.now();
  await copied([["CMEX10", 0x58, "∑", 300, 109, 14.4], ...row, italic("x", 316, 100, 5.7), ["CMR10", 0x3d, "=", 325, 100, 7.8], digit("0", 336, 100)]);
  assert.ok(performance.now() - start < 2500, `took ${Math.round(performance.now() - start)} ms`);
});
