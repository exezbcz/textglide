/** Reading order and joined lines: pages that once read wrong, and pages made to be hard. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHighlightSilhouette,
  buildPageLayout,
  buildPageLayoutFromTextContent,
  caretInRun,
  expandCaretToWord,
  extractSliceText,
  groupHighlightRects,
  normalizePdfText,
  resolveCaretOnPage,
  type RawPositionedRun,
} from "../packages/core/src/index.ts";
import { placeHangingGlyphs } from "../packages/core/src/hangingGlyphs.ts";

type Place = [text: string, x: number, y: number, width: number, height?: number, more?: Partial<RawPositionedRun>];
const page = (places: Place[]) =>
  buildPageLayout(1, places.map(([text, x, y, width, height = 0.016, more], itemIndex) => ({ itemIndex, text, rect: { x, y, width, height }, ...more })));
const copy = (layout: ReturnType<typeof page>) => extractSliceText(layout, 0, 0, layout.runs.length - 1, layout.runs.at(-1)!.text.length).text;
const took = (run: () => unknown) => {
  const from = performance.now();
  run();
  return performance.now() - from;
};

test("a table of figures reads row by row, and two columns of words do not", () => {
  const rows: Array<[string, string]> = [["Revenue from sales", "1,234,567 CZK"], ["Costs of the year", "(934,100) CZK"], ["Profit before tax", "300,467 CZK"], ["Tax", "57,088 CZK"]];
  const table = rows.flatMap(([name, amount], i): Place[] => [[name, 0.1, 0.2 + i * 0.024, 0.25], [amount, 0.6, 0.2 + i * 0.024, 0.18]]);
  assert.equal(copy(page(table)), rows.map((row) => row.join(" ")).join(" "));
  const words = [1, 2, 3, 4].flatMap((i): Place[] => [[`left words ${i}`, 0.1, 0.2 + i * 0.024, 0.35], [`right words ${i}`, 0.55, 0.2 + i * 0.024, 0.35]]);
  assert.match(copy(page(words)), /left words 4 right words 1/);
});

test("an accent set over a wide capital stays with it", () => {
  // The way TeX prints it with a font that has no Č: the accent first, a little to the right of the edge
  assert.equal(copy(page([["ˇ", 0.1025, 0.196, 0.006], ["Ceskoslovensko", 0.1, 0.2, 0.12]])), "Československo");
  assert.equal(copy(page([["zem", 0.1, 0.2, 0.03], ["ˇ", 0.13, 0.2, 0.006], ["e", 0.1305, 0.2, 0.006], ["ˇ", 0.1465, 0.196, 0.006], ["Skoda", 0.145, 0.2, 0.04]])), "země Škoda");
});

test("an accent and its letter take the space of one letter", () => {
  const before = copy(page([["R", 0.1, 0.2, 0.01], ["¨", 0.113, 0.196, 0.006], ["OCKNER", 0.1101, 0.2, 0.06]]));
  assert.equal(before, "RÖCKNER");
  // The accent of a slanted letter leans over what follows
  assert.equal(copy(page([["f", 0.1, 0.2, 0.006], ["¯", 0.102, 0.198, 0.007], ["(x)", 0.1095, 0.2, 0.02]])), "f̄(x)");
  assert.equal(copy(page([["β", 0.1, 0.2, 0.008], ["˜", 0.1015, 0.197, 0.006], ["is small", 0.115, 0.2, 0.06]])), "β̃ is small");
});

test("a line of Arabic with a number in it starts at the right", () => {
  const rtl = { rtl: true };
  assert.equal(copy(page([["123", 0.6, 0.2, 0.03], ["مرحبا", 0.65, 0.2, 0.05, 0.016, rtl]])), "مرحبا 123");
  assert.equal(copy(page([["Hello", 0.1, 0.2, 0.05], ["123", 0.16, 0.2, 0.03]])), "Hello 123");
});

test("the short last line of an Arabic paragraph stays in it", () => {
  const rtl = { rtl: true };
  const layout = page([["هذا سطر طويل.", 0.1, 0.2, 0.8, 0.016, rtl], ["نهاية", 0.75, 0.222, 0.15, 0.016, rtl]]);
  assert.equal(layout.paragraphs.length, 1);
  // One that starts further in, after the end of a sentence, is a new one
  assert.equal(page([["هذا سطر طويل.", 0.1, 0.2, 0.8, 0.016, rtl], ["نهاية", 0.1, 0.222, 0.77, 0.016, rtl]]).paragraphs.length, 2);
});

test("wrapped Chinese and Japanese get no space at the line break, Korean and English do", () => {
  const wrapped = (a: string, b: string) => copy(page([[a, 0.1, 0.2, 0.5], [b, 0.1, 0.222, 0.5]]));
  assert.equal(wrapped("这是一个", "测试。"), "这是一个测试。");
  assert.equal(wrapped("これは、", "テストです"), "これは、テストです");
  assert.equal(wrapped("한국어 문장", "입니다"), "한국어 문장 입니다");
  assert.equal(wrapped("使用 PDF", "文件"), "使用 PDF 文件");
});

test("lines of text turned to the right read from right to left, and turned to the left from left to right", () => {
  const turned = (angle: number, xs: number[]) => copy(page(xs.map((x, i): Place => [`line ${i + 1}`, x, 0.1, 0.016, 0.6, { angle }])));
  assert.equal(turned(90, [0.7, 0.678, 0.656]), "line 1 line 2 line 3");
  assert.equal(turned(270, [0.6, 0.622, 0.644]), "line 1 line 2 line 3");
  // The space between two paragraphs counts there too
  assert.equal(turned(90, [0.7, 0.678, 0.6]), "line 1 line 2\n\nline 3");
});

test("text that stands on its head starts at its right end", () => {
  const layout = page([["ABC", 0.4, 0.2, 0.06, 0.016, { angle: 180 }]]);
  assert.equal(caretInRun(1, layout.runs[0], { x: 0.459, y: 0.208 }).offset, 0);
  assert.equal(caretInRun(1, layout.runs[0], { x: 0.401, y: 0.208 }).offset, 3);
});

test("a double-click beside a comma takes the word when it ends in an accent or a rare letter", () => {
  for (const word of ["cafe\u0301", "𝑓𝑥", "𠮷"]) {
    const layout = page([[`${word}, then`, 0.1, 0.2, 0.2]]);
    const { start, end } = expandCaretToWord(layout, { page: 1, runIndex: 0, offset: word.length, itemIndex: 0 });
    assert.equal(layout.runs[0].text.slice(start.offset, end.offset), word);
  }
});

test("a letter outside of the basic plane gets its space after a comma", () => {
  assert.equal(copy(page([["f(x),", 0.1, 0.2, 0.04], ["𝑦", 0.1405, 0.2, 0.008]])), "f(x), 𝑦");
});

test("an acute between letters makes it an accent everywhere, and an apostrophe otherwise", () => {
  assert.equal(normalizePdfText("it´s what they don´t say"), "it's what they don't say");
  assert.equal(normalizePdfText("co´s, kto´s i by´c sp´o´zniony"), "coś, ktoś i być spóźniony");
});

test("numbers that are none in a PDF do no harm", () => {
  const item = (str: string, transform: number[], width = 60, height = 12) => ({ str, transform, width, height, hasEOL: false });
  const layout = buildPageLayoutFromTextContent(
    1,
    { items: [item("good", [12, 0, 0, 12, 100, 700]), item("(", [NaN, 0, 0, 12, 100, 600]), item("wide", [12, 0, 0, 12, 100, 500], Infinity), item("up", [0, 12, -12, 0, 300, 100], Infinity)] },
    { width: 600, height: 800 },
  );
  for (const run of layout.runs) assert.ok(Object.values(run.rect).every(Number.isFinite), run.text);
  assert.ok(layout.medianEm > 0);
  const direct = page([["good", 0.1, 0.2, 0.1], ["bad", NaN, 0.2, 0.1], ["worse", 0.1, 0.3, Infinity], ["angle", 0.1, 0.25, 0.1, 0.016, { angle: NaN }]]);
  assert.deepEqual(direct.runs.map((run) => run.text), ["good", "angle"]);
});

test("a bracket is never read twice", () => {
  const tall = (text: string, bracket: "open" | "close", x: number, y: number, height: number): Place => [text, x, y, 0.01, height, { hanging: true, bracket } as Partial<RawPositionedRun>];
  const layout = page([
    tall("\u00a0{", "open", 0.1, 0.3, 0.04), ["a1", 0.12, 0.302, 0.03], ["a2", 0.12, 0.322, 0.03],
    tall("(", "open", 0.3, 0.28, 0.08), ["b1", 0.32, 0.29, 0.03], ["b2", 0.32, 0.33, 0.03],
    tall("}", "close", 0.45, 0.3, 0.04), ["c1", 0.5, 0.29, 0.03], ["c2", 0.5, 0.33, 0.03], tall(")", "close", 0.6, 0.28, 0.08),
  ]);
  assert.equal(new Set(layout.runs.map((run) => run.itemIndex)).size, layout.runs.length);
});

test("a very full page is read, not refused, and in little time", () => {
  const many = Array.from({ length: 140_000 }, (_, i): Place => ["x", (i % 400) / 400, Math.floor(i / 400) / 360, 0.0024, 0.0026]);
  assert.doesNotThrow(() => page(many));
  // All small signs in a row below a sum
  const limits = Array.from({ length: 2500 }, (_, i): Place => ["i", 0.1 + i * 0.0003, 0.24, 0.0003, 0.008]);
  const sum = { hanging: true } as Partial<RawPositionedRun>;
  const time = took(() => page([["∑", 0.45, 0.2, 0.05, 0.04, sum], ["body text", 0.1, 0.5, 0.3], ["body text", 0.1, 0.55, 0.3], ...limits]));
  assert.ok(time < 1000, `the limits took ${Math.round(time)} ms`);
});

test("text printed many times over itself is highlighted in little time", () => {
  const at = (n: number, spread: number) => Array.from({ length: n }, (_, i) => ({ x: 0.3 + i * spread, y: 0.3 + i * spread, width: 0.05, height: 0.02, blockId: 0 }));
  const blocked = [{ x: 0.31, y: 0.305, width: 0.02, height: 0.01 }];
  assert.equal(groupHighlightRects(at(50, 0), { width: 600, height: 800 }, blocked).length, 1);
  for (const spread of [0, 1e-7]) {
    const time = took(() => groupHighlightRects(at(6000, spread), { width: 600, height: 800 }, blocked));
    assert.ok(time < 500, `${spread}: ${Math.round(time)} ms`);
  }
});

test("a highlight of a thousand separate boxes is outlined in little time", () => {
  const boxes = Array.from({ length: 1250 }, (_, i) => ({ x: (i % 1000) / 1000, y: 0.1 + (i % 997) * 0.0004 + Math.floor(i / 1000) * 0.0001, width: 0.0004, height: 0.4 }));
  const time = took(() => buildHighlightSilhouette(boxes, { width: 20_000, height: 800, scale: 1, lineEm: 12 }));
  assert.ok(time < 3500, `${Math.round(time)} ms`);
});

test("an accent printed after its letter goes back to that letter", () => {
  assert.equal(normalizePdfText("fu¨r Mu¨ller, Go¨del, nai¨ve, Universita¨t"), "für Müller, Gödel, naïve, Universität");
  // One before it still goes forward, and a degree sign to none
  assert.equal(normalizePdfText("f¨ur sch¨on pr˚uvodce ˇCech na¨ıve"), "für schön průvodce Čech naïve");
  assert.equal(normalizePdfText("at 25˚C"), "at 25˚C");
  assert.equal(normalizePdfText("ˆp ˜β ¯ρ ˜ℓ ˆá"), "p̂ β̃ ρ̄ ℓ̃ ˆá");
});

test("a word broken at the end of a line is whole again, however the break is written", () => {
  const wrapped = (a: string, b: string) => copy(page([[a, 0.1, 0.2, 0.5], [b, 0.1, 0.222, 0.3]]));
  assert.equal(wrapped("INTER\u00AD", "NATIONAL"), "INTERNATIONAL");
  assert.equal(wrapped("Mc\u00AD", "Donald"), "McDonald");
  assert.equal(wrapped("cafe\u0301-", "teria"), "caféteria");
  assert.equal(wrapped("algo- ", "rithm"), "algorithm");
  assert.equal(wrapped("one - ", "two"), "one - two");
});

test("a click takes the nearer side of the letter under it", () => {
  const boxes = (text: string, at: Array<[left: number, right: number]>, more: Partial<RawPositionedRun> = {}) => {
    const run = page([[text, 0.1, 0.2, 0.5, 0.016, more]]).runs[0];
    return Object.assign(run, {
      graphemeOffsets: Array.from({ length: text.length + 1 }, (_, i) => i),
      graphemeRects: at.map(([left, right]) => ({ x: left / 1000, y: 0.2, width: (right - left) / 1000, height: 0.016 })),
    });
  };
  const click = (run: ReturnType<typeof boxes>, x: number) => caretInRun(1, run, { x: x / 1000, y: 0.208 }).offset;
  const wide = boxes("m.", [[100, 120], [120, 124]]);
  assert.deepEqual([101, 109, 111, 120.5, 123.5].map((x) => click(wide, x)), [0, 0, 1, 1, 2]);
  // A number in Arabic or Hebrew runs the other way: the end of the text is after its last figure
  const hebrew = boxes("אב 12", [[140, 150], [130, 140], [125, 130], [105, 115], [115, 125]], { rtl: true });
  assert.deepEqual([149, 131, 106, 114, 124].map((x) => click(hebrew, x)), [0, 2, 3, 4, 5]);
});

test("a watermark can be asked for on a page of several blocks", () => {
  const layout = page([["left one", 0.1, 0.1, 0.3], ["left two", 0.1, 0.12, 0.3], ["DRAFT", 0.3, 0.3, 0.45, 0.4, { angle: 45 }], ["foot", 0.1, 0.9, 0.3], ["foot b", 0.1, 0.92, 0.3]]);
  const at = (allowBackground: boolean) => layout.runs[resolveCaretOnPage(layout, { x: 0.5, y: 0.5 }, { allowBackground })!.caret.runIndex].text;
  assert.notEqual(at(false), "DRAFT");
  assert.equal(at(true), "DRAFT");
});

test("a page full of brackets is placed in little time", () => {
  const runs = Array.from({ length: 16_000 }, (_, i) => ({ text: i % 2 ? "(" : "x1", rect: { x: (i % 100) / 100, y: Math.floor(i / 100) / 165, width: 0.005, height: 0.005 } }));
  const sizes = [{ depth: 1.2, width: 0.6 }, { depth: 1.8, width: 0.7 }] as any;
  const found = new Map(runs.filter((run) => run.text === "(").map((run) => [run, { sizes, certain: false, centred: true, em: 0.005, bracket: "open" } as any]));
  const time = took(() => placeHangingGlyphs(runs as any, found as any, 0.8, 1.4));
  assert.ok(time < 400, `${Math.round(time)} ms`);
});
