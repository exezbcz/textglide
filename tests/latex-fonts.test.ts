import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPageLayoutFromTextContent, extractSliceText } from "../packages/core/src/index.ts";
import { decode, readFont, readInk } from "../packages/core/src/latex/glyphs.ts";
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

/** What is copied from a page with these letters, and with lines given as [x0, x1, y]. The text `apart` gets a block of its own. */
async function copied(letters: Letter[], lines: Array<[number, number, number]> = [], apart?: string) {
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
  const range = { startRun: 0, startOffset: 0, endRun: layout.runs.length - 1, endOffset: layout.runs.at(-1)!.text.length };
  const writer = latexCopy({ getPage: async () => ink });
  await writer.prepare([layout]);
  return writer.write(layout, range, {}) ?? extractSliceText(layout, 0, 0, range.endRun, range.endOffset).text;
}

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
