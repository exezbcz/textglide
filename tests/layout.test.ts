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
/** Milliseconds of work, not of waiting, so a busy computer doesn't fail a test. */
const took = (run: () => unknown) => {
  const from = process.cpuUsage();
  run();
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1000;
};

test("a table of figures reads row by row, and two columns of words do not", () => {
  const rows: Array<[string, string]> = [["Revenue from sales", "1,234,567 CZK"], ["Costs of the year", "(934,100) CZK"], ["Profit before tax", "300,467 CZK"], ["Tax", "57,088 CZK"]];
  const table = rows.flatMap(([name, amount], i): Place[] => [[name, 0.1, 0.2 + i * 0.024, 0.25], [amount, 0.6, 0.2 + i * 0.024, 0.18]]);
  assert.equal(copy(page(table)), rows.map((row) => row.join(" ")).join(" "));
  // Labels of one length fill their side as prose does, but no sentence fits in it
  const models = [..."ABCD"].flatMap((name, i): Place[] => [[`Model ${name}`, 0.1, 0.2 + i * 0.024, 0.17], [`0.9${i}`, 0.5, 0.2 + i * 0.024, 0.05], [`0.8${i}`, 0.65, 0.2 + i * 0.024, 0.05]]);
  assert.match(copy(page(models)), /^Model A 0.90 0.80 Model B 0.91 0.81/);
  // Long ones look like prose, but each has its figures beside it
  const long = ["Operating profit before taxation", "Income tax expense for the year", "Profit from discontinued parts", "Total comprehensive income now"];
  const report = long.flatMap((name, i): Place[] => [[name, 0.1, 0.2 + i * 0.024, 0.37], [`1,23${i}`, 0.6, 0.2 + i * 0.024, 0.06], [`4,56${i}`, 0.75, 0.2 + i * 0.024, 0.06]]);
  assert.equal(copy(page(report)), long.map((name, i) => `${name} 1,23${i} 4,56${i}`).join(" "));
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

test("many accents beside a very long text take no time", () => {
  const accents = (n: number) => page([["x".repeat(200_000), 0.1, 0.2, 0.8], ...Array.from({ length: n }, (_, i): Place => ["´", 0.101 + (i * 0.7) / n, 0.196, 0.0005])]);
  accents(10);
  assert.ok(took(() => accents(400)) < 400);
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
  // One that opens inside of the other, almost at the same place
  const nested = page([
    tall("(", "open", 0.104, 0.28, 0.08), tall("{", "open", 0.1, 0.3, 0.04), ["a1", 0.2, 0.302, 0.03], ["a2", 0.2, 0.322, 0.03],
    tall(")", "close", 0.6, 0.28, 0.08), ["b1", 0.65, 0.302, 0.03], ["b2", 0.65, 0.322, 0.03], tall("}", "close", 0.7, 0.3, 0.04),
  ]);
  assert.equal(nested.runs.length, 8);
});

test("a very full page is read, not refused, and in little time", () => {
  const many = Array.from({ length: 140_000 }, (_, i): Place => ["x", (i % 400) / 400, Math.floor(i / 400) / 360, 0.0024, 0.0026]);
  assert.doesNotThrow(() => page(many));
  // All small signs in a row below a sum, each on the other side of the list than the one it touches
  const sign = (i: number): Place => ["i", 0.49 + i * 0.000011, 0.24, 0.000006, 0.008];
  const limits = Array.from({ length: 8000 }, (_, i) => i);
  const sum = { hanging: true } as Partial<RawPositionedRun>;
  const body = Array.from({ length: 9000 }, (_, i): Place => ["body text", (i % 90) / 90, 0.3 + Math.floor(i / 90) * 0.0068, 0.01]);
  const time = took(() => page([["∑", 0.49, 0.2, 0.0001, 0.04, sum], ...limits.filter((i) => i % 2).map(sign), ...body, ...limits.filter((i) => !(i % 2)).map(sign)]));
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

test("the outline of four times the boxes takes sixteen times the work, not sixty-four", () => {
  // Each box is as tall as the others are many, so every edge cuts nearly all of them
  const outline = (n: number) => {
    const boxes = Array.from({ length: n }, (_, i) => ({ x: i / 1000, y: 0.1 + (i % 997) * 0.0004, width: 0.0004, height: 0.4 }));
    return took(() => buildHighlightSilhouette(boxes, { width: 20_000, height: 800, scale: 1, lineEm: 12 }));
  };
  outline(100);
  // Compared with itself, so a slow or busy computer passes too. The fastest of the small ones is only luck
  const growth = () => outline(1000) / ((outline(250) + outline(250) + outline(250)) / 3);
  const measured = growth();
  assert.ok(measured < 28 || growth() < 28, `${measured.toFixed(1)} times`);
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

test("a table of numbers in one column does not mix with the prose in the other", () => {
  const prose = Array.from({ length: 9 }, (_, i): Place => [`prose ${"abcdefghi"[i]} goes on`, 0.08, 0.2 + i * 0.0165, i === 8 ? 0.2 : 0.4, 0.013]);
  for (const pitch of [0.0165, 0.019, 0.022]) {
    const table = Array.from({ length: 6 }, (_, i) => [0.56, 0.68, 0.8].map((x, k): Place => [`0.${i}${k}`, x, 0.2 + i * pitch, 0.04, 0.013])).flat();
    const text = copy(page([...prose, ...table]));
    assert.ok(text.indexOf("prose i") < text.indexOf("0.00"), `${pitch}: ${text}`);
  }
  // Also when each line has a row of the table at its height
  const said = ["The effect holds for every", "sample in the cohort that we", "looked at, and it is larger", "than the one that others had", "reported for it before this"];
  const level = (lines: string[]) => copy(page(lines.flatMap((line, i): Place[] => [[line, 0.08, 0.2 + i * 0.0165, 0.4, 0.013], [`1${i}.4`, 0.6, 0.2 + i * 0.0165, 0.04, 0.013], [`3${i}.1`, 0.75, 0.2 + i * 0.0165, 0.04, 0.013]])));
  assert.ok(level(said).startsWith(said.join(" ")));
  const chinese = ["研究结果表明该方法能够提高", "系统的整体性能并且减少了计", "算所需的时间因此我们认为这", "种方法在实际应用中具有很大", "的价值值得进一步研究和推广"];
  assert.ok(level(chinese).startsWith(chinese.join("")), "there are no capitals to tell by");
  // Dots that lead from a title to its page fill the line too, but belong together with it
  const contents = Array.from({ length: 6 }, (_, i): Place[] => [[`Chapter ${"abcdef"[i]} . . . . . . . . . . . . .`, 0.1, 0.2 + i * 0.022, 0.5], [`${i * 7 + 1}`, 0.66, 0.2 + i * 0.022, 0.01]]).flat();
  assert.match(copy(page(contents)), /Chapter a [. ]+ 1 Chapter b [. ]+ 8 Chapter c/);
});

test("an accent goes to the letter it stands over, not to the first of its word", () => {
  assert.equal(copy(page([["ab", 0.1, 0.2, 0.02], ["ˆ", 0.113, 0.196, 0.006]])), "ab̂");
  assert.equal(copy(page([["ab", 0.1, 0.2, 0.02], ["ˆ", 0.102, 0.196, 0.006]])), "âb");
  assert.equal(copy(page([["se", 0.1, 0.2, 0.02], ["´", 0.113, 0.196, 0.004]])), "sé");
  assert.equal(copy(page([["Me", 0.1, 0.2, 0.02], ["´", 0.115, 0.196, 0.004]])), "Mé");
  assert.equal(copy(page([["f ,", 0.1, 0.2, 0.02], ["ˆ", 0.107, 0.196, 0.006]])), "f̂ ,");
  assert.equal(copy(page([["𝜋𝑘", 0.1, 0.2, 0.02], ["ˆ", 0.105, 0.196, 0.006]])), "ˆ𝜋𝑘");
  assert.equal(copy(page([["ko", 0.1, 0.2, 0.02], ["¨", 0.113, 0.196, 0.004]])), "kö");
});

test("numbers and foreign words inside of Arabic keep their own direction", () => {
  const rtl = { rtl: true };
  const arabic: Place = ["مرحبا", 0.65, 0.2, 0.05, 0.016, rtl];
  const more: Place = ["يا", 0.4, 0.2, 0.04, 0.016, rtl];
  assert.equal(copy(page([arabic, ["1", 0.6, 0.2, 0.008], ["2", 0.608, 0.2, 0.008], ["3", 0.616, 0.2, 0.008]])), "مرحبا 123");
  assert.equal(copy(page([arabic, ["50", 0.6, 0.2, 0.016], ["%", 0.616, 0.2, 0.01]])), "مرحبا 50%");
  assert.equal(copy(page([arabic, ["سلام", 0.72, 0.2, 0.05, 0.016, rtl], ["Hello", 0.5, 0.2, 0.05], ["World", 0.555, 0.2, 0.05], more])), "سلام مرحبا Hello World يا");
  assert.equal(copy(page([arabic, ["iPhone", 0.5, 0.2, 0.06], ["15", 0.57, 0.2, 0.016], more])), "مرحبا iPhone 15 يا");
  assert.equal(copy(page([arabic, ["3", 0.6, 0.2, 0.008], ["D", 0.608, 0.2, 0.012], more])), "مرحبا 3D يا");
  // A sign at the end of a number is a part of the text around it: ב-2024
  assert.equal(copy(page([["ב", 0.7, 0.2, 0.01, 0.016, rtl], ["-", 0.695, 0.2, 0.005], ["2024", 0.663, 0.2, 0.032]])), "ב-2024");
  assert.equal(copy(page([["ب", 0.7, 0.2, 0.01, 0.016, rtl], ["1", 0.67, 0.2, 0.008], ["-", 0.678, 0.2, 0.005], ["2", 0.683, 0.2, 0.008]])), "ب 1-2");
  // No space where there is none on the page
  const digits = (x: number): Place[] => ["2", "0", "2", "4"].map((digit, i) => [digit, x + i * 0.008, 0.2, 0.008]);
  assert.equal(copy(page([...digits(0.6), ["م", 0.59, 0.2, 0.01, 0.016, rtl]])), "2024م");
  assert.equal(copy(page([["في", 0.632, 0.2, 0.02, 0.016, rtl], ...digits(0.6)])), "في2024");
  assert.equal(copy(page([["في", 0.64, 0.2, 0.02, 0.016, rtl], ...digits(0.6), ["عام", 0.56, 0.2, 0.03, 0.016, rtl]])), "في 2024 عام");
  // Two numbers with a space between them are read one after the other, from the right
  assert.equal(copy(page([arabic, ["12", 0.6, 0.2, 0.016], ["34", 0.57, 0.2, 0.016]])), "مرحبا 12 34");
});

test("a contraction stays one when a name nearby has its accent apart", () => {
  assert.equal(normalizePdfText("it´s Jos´e, they´re here"), "it's José, they're here");
  assert.equal(normalizePdfText("by´c, co´s: I´m, he´d, don´t, she´ll"), "być, coś: I'm, he'd, don't, she'll");
  assert.equal(normalizePdfText("i´s´c dalej, I´s´c"), "iść dalej, Iść", "a word with two accents is no contraction");
});

test("exercises with numbers in two columns read column by column", () => {
  const sheet = [1, 2, 3, 4].flatMap((i): Place[] => [[`${i}. 2 + 3 = ____`, 0.1, 0.2 + i * 0.04, 0.3], [`${i + 4}. 4 + 5 = ____`, 0.55, 0.2 + i * 0.04, 0.3]]);
  assert.match(copy(page(sheet)), /4\. 2 \+ 3 = ____\s+5\. 4 \+ 5/);
});

test("an amount and its currency in two pieces are still one row of a table", () => {
  for (const unit of ["CZK", "Kč", "€", "%"]) {
    const rows = ["Sales", "Costs", "Profit", "Tax"].flatMap((name, i): Place[] => [[name, 0.1, 0.2 + i * 0.024, 0.2], [`${1234 + i}`, 0.6, 0.2 + i * 0.024, 0.06], [unit, 0.68, 0.2 + i * 0.024, 0.09]]);
    assert.equal(copy(page(rows)), `Sales 1234 ${unit} Costs 1235 ${unit} Profit 1236 ${unit} Tax 1237 ${unit}`);
  }
});

test("a hyphen that waits for a later word is seen however the next line is cut", () => {
  assert.equal(copy(page([["the pre-", 0.1, 0.2, 0.5], ["and", 0.1, 0.222, 0.04], ["post-training", 0.145, 0.222, 0.2]])), "the pre- and post-training");
  assert.equal(copy(page([["a thou-", 0.1, 0.2, 0.5], ["sand", 0.1, 0.222, 0.04], ["times", 0.145, 0.222, 0.2]])), "a thousand times");
  const wrap = (before: string, next: string) => copy(page([[before, 0.1, 0.2, 0.5], [next, 0.1, 0.222, 0.3]]));
  assert.equal(wrap("a pota-", "to recipe"), "a potato recipe");
  assert.equal(wrap("the posteri-", "or distribution"), "the posterior distribution");
  assert.equal(wrap("walk in-", "to the room"), "walk into the room");
  assert.equal(wrap("the first-", "or second-order method"), "the first- or second-order method");
  assert.equal(wrap("the mid-", "to late-stage"), "the mid- to late-stage");
  assert.equal(wrap("a 5-", "or 10 year"), "a 5- or 10 year");
  assert.equal(wrap("the pre-", "and"), "the pre- and");
  assert.equal(wrap("an over-", "or underestimation"), "an over- or underestimation");
  assert.equal(wrap("before pre-", "or postprocessing"), "before pre- or postprocessing");
  assert.equal(wrap("a uni-", "or bidirectional link"), "a uni- or bidirectional link");
  assert.equal(wrap("in the mid-", "to late nineties"), "in the mid- to late nineties");
  assert.equal(wrap("a two-", "to threefold rise"), "a two- to threefold rise");
  assert.equal(wrap("a sub-", "or supercritical flow"), "a sub- or supercritical flow");
  for (const word of ["superior", "mayor", "rigor", "endeavor", "tenor", "meteor", "peor"]) assert.equal(wrap(`the ${word.slice(0, -2)}-`, "or in it"), `the ${word} in it`);
  assert.equal(wrap("è sta-", "to detto"), "è stato detto");
  assert.equal(wrap("io ten-", "to di"), "io tento di");
});

test("looking for tables takes time in step with the page, whatever its text is", () => {
  const spaces = (n: number) => page([1, 2, 3, 4].flatMap((i): Place[] => [["word word", 0.1, 0.2 + i * 0.03, 0.3], [`${" ".repeat(n)}X`, 0.55, 0.2 + i * 0.03, 0.3]]));
  assert.ok(took(() => spaces(60_000)) < 1500, "spaces");
  const rows = (n: number) => page(Array.from({ length: n }, (_, i): Place[] => [["label", 0.1, i / n, 0.2, 0.6 / n], [`${i}`, 0.6, i / n, 0.2, 0.6 / n]]).flat());
  // Four times the page, against the time of the smaller one. In step with its square it would be sixteen
  const growth = (make: (n: number) => unknown) => took(() => make(12_000)) / (took(() => [1, 2, 3].map(() => make(3000))) / 3);
  rows(500);
  assert.ok([1, 2, 3].some(() => growth(rows) < 9), "rows");
  const numbers = (n: number) => page([["مرحبا", 0.97, 0.2, 0.02, 0.0002, { rtl: true }], ...Array.from({ length: n }, (_, i): Place => ["7", 0.01 + (i * 0.95) / n, 0.2, 0.3 / n, 0.0002])]);
  numbers(500);
  assert.ok([1, 2, 3].some(() => growth(numbers) < 9), "numbers in Arabic");
});

test("a press past the end of Arabic that ends in a number takes the number too", () => {
  // عام 2024: the number stands at the left end, and reads from left to right
  const layout = page([["عام 2024", 0.4, 0.2, 0.08, 0.016, { rtl: true }]]);
  const run = layout.runs[0];
  const at = (x: number) => ({ x, y: 0.2, width: 0.01, height: 0.016 });
  const [offsets, rects] = [[0, 1, 2, 3, 4, 5, 6, 7, 8], [at(0.47), at(0.46), at(0.45), at(0.44), at(0.4), at(0.41), at(0.42), at(0.43)]];
  Object.assign(run, { graphemeOffsets: offsets, graphemeRects: rects });
  assert.equal(caretInRun(1, run, { x: 0.39, y: 0.208 }).offset, 8);
  assert.equal(caretInRun(1, run, { x: 0.49, y: 0.208 }).offset, 0);
  assert.equal(caretInRun(1, run, { x: 0.412, y: 0.208 }).offset, 5);
});
