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
  joinMultiPageText,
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
  // With a gutter, so the lines on each side of it are compared
  const [x0, height] = [0.01, 0.002];
  const sides = Array.from({ length: 350 }, (_, row) => [...Array.from({ length: 399 }, (_, k): Place => ["x", x0 + k * 0.0017, (row + 1) / 360, 0.0015, height]), ["x", 0.75, (row + 1) / 360, 0.2, height] as Place]).flat();
  assert.equal(page([["x", x0, 0, 0.98, height], ...sides]).runs.length, 140_001);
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

test("a Hebrew quote that is stored letter by letter turns neither its line nor its page around", () => {
  const rtl = { rtl: true };
  const letters = (word: string, right: number, y: number): Place[] => [...word].map((c, i) => [c, right - (i + 1) * 0.009, y, 0.009, 0.016, rtl]);
  assert.equal(copy(page([["The word", 0.1, 0.2, 0.08], ...letters("שלום", 0.225, 0.2), ["means peace and hello", 0.235, 0.2, 0.2]])), "The word שלום means peace and hello");
  const column = (name: string, x: number, lines: number[]): Place[] => lines.map((i) => [`${name} column line ${i}`, x, 0.2 + i * 0.024, 0.36]);
  assert.match(copy(page([...column("Left", 0.08, [0, 1, 2, 3]), ...column("Right", 0.56, [0, 2, 3]), ...letters("שלוםלכולם", 0.73, 0.224)])), /^Left column line 0.*Right column line 3$/);
  // Nor does one that is stored word by word
  const words = [..."אבגדהוזחטי"].map((c, i): Place => [c + "ם", 0.9 - i * 0.03, 0.224, 0.018, 0.016, rtl]);
  assert.match(copy(page([...column("Left", 0.08, [0, 1, 2, 3]), ...column("Right", 0.56, [0, 2, 3]), ...words])), /^Left column line 0/);
  // Two words and a number, each on its own: the quote is read from its right end, with a space on either side
  assert.equal(copy(page([["See", 0.1, 0.2, 0.03], ["לכולם", 0.14, 0.2, 0.045, 0.016, rtl], ["1", 0.19, 0.2, 0.008], ["2", 0.198, 0.2, 0.008], ["שלום", 0.211, 0.2, 0.036, 0.016, rtl], [", it says", 0.247, 0.2, 0.08]])), "See שלום 12 לכולם, it says");
  // A sign inside of a word doesn't make two of it
  const [choose, now]: Place[] = [["בחר", 0.8, 0.2, 0.05, 0.016, rtl], ["כעת", 0.3, 0.2, 0.05, 0.016, rtl]];
  assert.equal(copy(page([choose, ["A", 0.5, 0.2, 0.014], ["-", 0.514, 0.2, 0.007], ["B", 0.521, 0.2, 0.014], now])), "בחר A-B כעת");
  // Hebrew itself, letter by letter, still starts at the right
  assert.equal(copy(page([...letters("שלום", 0.5, 0.2), ...letters("לכולם", 0.455, 0.2)])), "שלום לכולם");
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

test("a table whose decimals are stored in pieces reads row by row", () => {
  const rows = [["first", "-37.21%", "0.989%"], ["second", "-38.03%", "0.965%"], ["third", "-37.32%", "1.057%"]];
  const pieces = (figure: string, x: number, y: number): Place[] => {
    const [, sign, whole, rest] = /^(-?)(\d+)\.(.+)$/u.exec(figure)!;
    let at = x;
    return [sign, whole, ".", rest].filter(Boolean).map((text) => [text, (at += text.length * 0.008) - text.length * 0.008, y, text.length * 0.008]);
  };
  const table = rows.flatMap(([name, ...figures], i): Place[] => [[name, 0.1, 0.2 + i * 0.024, 0.2], ...figures.flatMap((figure, k) => pieces(figure, 0.5 + k * 0.14, 0.2 + i * 0.024))]);
  assert.equal(copy(page(table)), rows.map((row) => row.join(" ")).join(" "));
});

test("words in full-width letters keep the space at a line break", () => {
  assert.equal(joinMultiPageText(["Ｈｅｌｌｏ", "Ｗｏｒｌｄ"]), "Ｈｅｌｌｏ Ｗｏｒｌｄ");
  assert.equal(joinMultiPageText(["研究Ａ", "方法"]), "研究Ａ方法");
  assert.equal(joinMultiPageText(["研究、", "Ａ方法"]), "研究、Ａ方法");
});

test("a contraction stays one when a name nearby has its accent apart", () => {
  assert.equal(normalizePdfText("it´s Jos´e, they´re here"), "it's José, they're here");
  assert.equal(normalizePdfText("by´c, co´s: I´m, he´d, don´t, she´ll"), "być, coś: I'm, he'd, don't, she'll");
  assert.equal(normalizePdfText("i´s´c dalej, I´s´c"), "iść dalej, Iść", "a word with two accents is no contraction");
  // Names with accents don't make a text Polish
  assert.equal(normalizePdfText("John´s friend Jos´e and Erd´os´s Kova´c"), "John's friend José and Erdós's Kovać");
  assert.equal(normalizePdfText("co´s m´owi, kto´s p´o´zniej"), "coś mówi, ktoś później");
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
  // A gap in every line, never at the same place for long
  const stairs = (n: number) => page(Array.from({ length: n }, (_, i): Place[] => [["some words", 0.05, i / n, 0.2 + ((i * 7) % 300) / 1000, 0.6 / n], ["more words", 0.29 + ((i * 7) % 300) / 1000, i / n, 0.3, 0.6 / n]]).flat());
  stairs(500);
  assert.ok([1, 2, 3].some(() => growth(stairs) < 9), "stairs");
  // Two boxes, one of them far longer than the other
  const long = (n: number) => page([...Array.from({ length: n }, (_, i): Place[] => [["word word", 0.1, (i * 0.95) / n, 0.35, 0.73 / n], ...(i < 4 ? [["word word", 0.55, (i * 0.95) / n, 0.35, 0.73 / n] as Place] : [])]).flat(), ["word word", 0.1, 0.99, 0.8, 0.73 / n]]);
  long(500);
  assert.ok([1, 2, 3].some(() => growth(long) < 9), "a long box");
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

test("the outline of a line printed hundreds of times over itself is drawn", () => {
  const row = (y: number) => Array.from({ length: 400 }, (_, i) => ({ x: 0.1 + i * 0.0005, y, width: 0.3, height: 0.015 }));
  const { path } = buildHighlightSilhouette([...row(0.1), ...row(0.125)], { width: 600, height: 800, scale: 1, lineEm: 12 });
  assert.match(path, /^M/u);
});

test("an accent of its own printed after the word it stands in leaves no space behind it", () => {
  assert.equal(copy(page([["Mu", 0.1, 0.2, 0.022], ["¨", 0.1155, 0.196, 0.004], ["ller", 0.122, 0.2, 0.024]])), "Müller");
  assert.equal(copy(page([["Mu", 0.1, 0.2, 0.022], ["¨", 0.1155, 0.196, 0.004], ["am", 0.128, 0.2, 0.024]])), "Mü am", "a real space stays");
});

test("a horizontal title over vertical columns does not decide how large their letters are", () => {
  const turned = { angle: 90 };
  const columns = [0.8, 0.775, 0.75, 0.725, 0.7, 0.675].flatMap((x, i): Place[] => [[`列${i}上`, x, 0.2, 0.016, 0.15, turned], [`列${i}下`, x, 0.4, 0.016, 0.15, turned]]);
  assert.match(copy(page([["第一章", 0.2, 0.02, 0.4, 0.08], ...columns])).replace(/\s/gu, ""), /列0上列0下列1上列1下列2上列2下/u);
});

test("two columns of Arabic or Hebrew start with the right one", () => {
  const rtl = { rtl: true };
  const rows = (left: string, right: string) => [0, 1, 2, 3].flatMap((i): Place[] => [[`${right} ${i + 1}`, 0.56, 0.2 + i * 0.022, 0.36, 0.016, rtl], [`${left} ${i + 1}`, 0.08, 0.2 + i * 0.022, 0.36, 0.016, rtl]]);
  // The sentence goes on in the other column, so there is no new paragraph
  assert.equal(copy(page(rows("בית", "עיר"))), "עיר 1 עיר 2 עיר 3 עיר 4 בית 1 בית 2 בית 3 בית 4");
  // Also letter by letter, and with a foreign word in every line
  const letters = (text: string, right: number, y: number): Place[] => [...text].flatMap((c, i): Place[] => (c === " " ? [] : [[c, right - (i + 1) * 0.009, y, 0.009, 0.016, rtl]]));
  const labelled = (n: number, ...ends: number[]) => [0.06, 0.56].flatMap((x) => [1, 2, 3].flatMap((i): Place[] => [...letters("שלום לקוראי המאמר", x + 0.3, 0.12 + i * 0.03), ...ends.slice(0, n).map((end): Place => [`${x < 0.5 ? "L" : "R"}${i}`, x + end, 0.12 + i * 0.03, 0.03])]));
  for (const n of [1, 2]) assert.match(copy(page(labelled(n, 0.1, 0.31))), /R1[\s\S]*R3[\s\S]*L1[\s\S]*L3/u, `${n} in every line`);
  // Under a title as wide as both
  assert.match(copy(page([["כותרת", 0.08, 0.1, 0.84, 0.016, rtl], ...rows("בית", "עיר")])), /^כותרת\s+עיר 1 [\s\S]*עיר 4\s+בית 1/u);
});

test("a word that runs the other way at the top of a column does not end the sentence", () => {
  const rtl = { rtl: true };
  const rest = (x: number, word: string, more?: Partial<RawPositionedRun>) => [1, 2, 3].map((i): Place => [`${word} ${i}`, x, 0.2 + i * 0.022, 0.36, 0.016, more]);
  const english: Place[] = [["The old word for a", 0.08, 0.2, 0.36], ...rest(0.08, "house is"), ["בית", 0.56, 0.2, 0.04, 0.016, rtl], ["in the text", 0.61, 0.2, 0.15], ...rest(0.56, "and more")];
  assert.match(copy(page(english)), /house is 3 בית in the text and more 1/u);
  const hebrew: Place[] = [["עיר גדולה", 0.56, 0.2, 0.36, 0.016, rtl], ...rest(0.56, "בשנת", rtl), ["2024", 0.4, 0.2, 0.04], ["הייתה שנה", 0.08, 0.2, 0.31, 0.016, rtl], ...rest(0.08, "טובה", rtl)];
  assert.match(copy(page(hebrew)), /בשנת 3 2024 הייתה שנה טובה 1/u);
});

test("three columns from right to left keep their order when the last is in English", () => {
  const rtl = { rtl: true };
  const column = (x: number, words: string[]) => words.map((word, i): Place => [word, x, 0.2 + i * 0.022, 0.22, 0.016, /[א-ת]/u.test(word) ? rtl : undefined]);
  const places = [...column(0.7, ["א 1", "א 2", "א 3", "א 4", "א 5", "א 6"]), ...column(0.38, ["ב 1", "ב 2", "ב 3", "ב 4", "Note 1", "Note 2"]), ...column(0.08, ["Ref 1", "Ref 2", "Ref 3", "Ref 4", "Ref 5", "Ref 6"])];
  assert.match(copy(page(places)), /א 6\s+ב 1[\s\S]*Note 2\s+Ref 1/u);
});

test("the turned labels of a chart do not decide how large the letters of the text are", () => {
  const labels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct"].map((name, i): Place => [name, 0.1 + i * 0.08, 0.5, 0.008, 0.04, { angle: 90 }]);
  const prose = [0, 1, 2, 3, 4, 5].map((i): Place => [`the text of the page in line ${i}`, 0.1, 0.7 + i * 0.035, 0.8, 0.02]);
  assert.match(copy(page([...labels, ...prose])), /line 0 the text of the page in line 1 the text of the page in line 2 the text /u);
});

test("a raised number right below another line stays on its own", () => {
  const lines = page([["First line", 0.1, 0.2, 0.15], ["continues here.", 0.26, 0.2, 0.2], ["Second line", 0.1, 0.217, 0.14], ["1", 0.2405, 0.215, 0.008, 0.01], ["and more text.", 0.255, 0.217, 0.2]]);
  assert.equal(copy(lines), "First line continues here. Second line1 and more text.");
  // PDF.js can count the room of the mark to the words before it
  const wide = page([["First line", 0.1, 0.2, 0.15], ["continues here.", 0.26, 0.2, 0.2], ["Second line", 0.1, 0.217, 0.1485], ["1", 0.2405, 0.215, 0.008, 0.01], ["and more text.", 0.255, 0.217, 0.2]]);
  assert.equal(copy(wide), "First line continues here. Second line1 and more text.");
  // An index of the line above lies closer to it, and over the words of the next line
  const water = (index: number, ...below: Place[]) => copy(page([["CO", 0.1, 0.2, 0.025], ["2", 0.125, index, 0.008, 0.01], ["emissions rose.", 0.138, 0.2, 0.25], ...below]));
  const next: Place = ["The next line follows.", 0.1, 0.217, 0.3];
  assert.equal(water(0.2085, next), "CO2 emissions rose. The next line follows.");
  assert.equal(water(0.212, next), "CO2 emissions rose. The next line follows.");
  assert.equal(water(0.2085, ["The", 0.1, 0.217, 0.024], ["next line follows.", 0.134, 0.217, 0.25]), "CO2 emissions rose. The next line follows.");
});

test("vertical Japanese is read from top to bottom, and its lines from right to left", () => {
  const styles = { v: { ascent: 0.88, descent: -0.12, vertical: true, fontFamily: "sans-serif" } };
  const item = (str: string, x: number, hasEOL = false) => ({ str, dir: "ttb", transform: [12, 0, 0, 12, x, 700], width: 12, height: 12 * str.length, fontName: "v", hasEOL });
  const layout = buildPageLayoutFromTextContent(1, { items: [item("第一章", 500, true), item("吾輩は猫", 482)], styles }, { width: 600, height: 800 });
  assert.equal(copy(layout), "第一章吾輩は猫");
  const [first] = layout.runs;
  assert.ok(first.vertical);
  // Where PDF.js puts the text of its text layer: turned to the right, and its ascent to the right of the line
  const { x, y, width, height } = first.rect;
  assert.deepEqual([x * 600, y * 800, width * 600, height * 800].map((n) => Math.round(n * 100) / 100), [498.56, 100, 12, 36]);
});

/** Box 3a of a W-9 with box 4 beside it, from its first line to the end of its note. Most of its lines cross the middle of the page. */
const boxed = (() => {
  const line = (text: string, x: number, y: number, width: number): Place => [text, x, y, width, 0.0101];
  const left: Place[] = [
    line("3a", 0.101, 0.2915, 0.0135),
    line("Check the appropriate box for federal tax classification of the entity/individual whose name is entered on line 1. Check", 0.121, 0.2915, 0.6027),
    line("only one of the following seven boxes.", 0.121, 0.3023, 0.1965),
    ...["Individual/sole proprietor", "C corporation", "S corporation", "Partnership", "Trust/estate"].map((text, i) => line(text, [0.142, 0.317, 0.434, 0.552, 0.6577][i], 0.3205, [0.1274, 0.0701, 0.0694, 0.0586, 0.0612][i])),
    line("LLC. Enter the tax classification (C = C corporation, S = S corporation, P = Partnership)", 0.142, 0.3373, 0.4452),
    ...[0.608, 0.628, 0.648, 0.668].map((x) => line(".", x, 0.3373, 0.003)),
    line("Note: Check the “LLC” box above and, in the entry space, enter the appropriate code (C, S, or P) for the tax", 0.142, 0.3496, 0.5458),
    line("classification of the LLC, unless it is a disregarded entity. A disregarded entity should instead check the appropriate", 0.142, 0.3594, 0.584),
    line("box for the tax classification of its owner.", 0.142, 0.3693, 0.207),
    line("Other (see instructions)", 0.142, 0.3831, 0.119),
    line("3b", 0.101, 0.4038, 0.0135),
    line("If on line 3a you checked “Partnership” or “Trust/estate,” or checked “LLC” and entered “P” as its tax classification,", 0.1196, 0.4038, 0.59),
    line("and you are providing this form to a partnership, trust, or estate in which you have an ownership interest, check", 0.121, 0.4141, 0.589),
  ];
  const right: Place[] = [
    line("4", 0.7476, 0.293, 0.0065), line("Exemptions (codes apply only to", 0.761, 0.293, 0.1662), line("certain entities, not individuals;", 0.761, 0.3033, 0.1579), line("see instructions on page 3):", 0.761, 0.3142, 0.1414),
    line("Exempt payee code (if any)", 0.7476, 0.3363, 0.1344), line("Exemption from Foreign Account Tax", 0.7476, 0.359, 0.1905), line("Compliance Act (FATCA) reporting", 0.7476, 0.3698, 0.1758), line("code (if any)", 0.749, 0.3816, 0.0618),
    line("(Applies to accounts maintained", 0.7597, 0.4096, 0.1637), line("outside the United States.)", 0.7738, 0.42, 0.1357),
  ];
  const above: Place[] = [
    line("1", 0.095, 0.24, 0.0065), line("Name of entity. An entry is required. (For a sole proprietor, enter the owner’s name on line 1, and enter the business name on line 2.)", 0.11, 0.24, 0.81),
    line("2", 0.095, 0.266, 0.0065), line("Business name, if different from above.", 0.11, 0.266, 0.24),
  ];
  const below: Place[] = [
    line("5 Address (number, street, and apt. or suite no.). See instructions.", 0.095, 0.4402, 0.4), line("Requester’s name and address (optional)", 0.65, 0.4402, 0.24),
    line("Enter your number in the box. The number provided must match the name given on line 1 to avoid backup withholding.", 0.095, 0.47, 0.8),
  ];
  return { above, left, right, below };
})();

test("a box of a form is read on its own, also when it is wider than half of the page", () => {
  const { above, left, right, below } = boxed;
  // As the file has them: PDF.js gives the boxes in any order
  for (const places of [[...above, ...left, ...right, ...below], [...above, ...right, ...left, ...below]]) {
    const layout = page(places);
    const at = (text: string) => layout.runs.findIndex((run) => run.text.startsWith(text));
    const last = at("box for the tax");
    const { text } = extractSliceText(layout, at("Check the appropriate"), 0, last, layout.runs[last].text.length);
    assert.doesNotMatch(text, /Exempt|certain|see instructions on|Compliance|code \(if/u);
    assert.match(text, /line 1\. Check only one of the following seven boxes\./u);
    assert.match(text, /for the tax classification of the LLC, unless .* check the appropriate box for the tax classification of its owner\.$/u);
    const all = copy(layout);
    assert.match(all, /4 Exemptions \(codes apply only to certain entities, not individuals; see instructions on page 3\):/u);
    assert.match(all, /Exemption from Foreign Account Tax Compliance Act \(FATCA\) reporting code \(if any\)/u);
    assert.ok(at("2") < at("3a") && at("outside the") < at("5 Address"), "what is above and below stays there");
  }
});

test("boxes of different heights keep all of their lines", () => {
  const line = (text: string, x: number, y: number, width: number): Place => [text, x, y, width, 0.0101];
  const wide = ["Write down everything that you bought for the office in this year, and add the date and the", "price of each thing. Keep the bills in a safe place, because we may ask for them later when", "we check the form. You can leave out what cost less than ten pounds, but then write how many", "of such things there were and what they cost together. Do not send any of the bills with the", "form. If you need more space, go on with a sheet of your own and write your name on it."];
  const narrow = ["For our office only, please", "leave this part of the form", "empty and do not fold it in", "the middle of the box here."];
  const step = 0.0115;
  const [left, right] = [wide.map((text, i) => line(text, 0.1, 0.3 + i * step, 0.55)), narrow.map((text, i) => line(text, 0.68, 0.3 + i * step, 0.2))];
  // No free space above and below, so nothing else tells where the boxes start and end
  const around = (rows: number) => [line("Every line of this form has to be filled in with a black pen, and the letters have to be capital ones, please.", 0.1, 0.3 - 1.3 * step, 0.78), line("Send the form to the address on the next page before the end of the month, and keep a copy of it for yourself.", 0.1, 0.3 + (rows + 0.3) * step, 0.78)];
  const down = (lines: Place[], by: number) => lines.map(([text, x, y, width, height]): Place => [text, x, y + by * step, width, height]);
  for (const [l, r] of [[left, right], [left, down(right, 1)], [left, down(right, 2)], [down(left, 1), right], [left.slice(0, 4), down(right, 1)]]) {
    const rows = Math.round((Math.max(...[...l, ...r].map((place) => place[2])) - 0.3) / step) + 1;
    const text = copy(page([...around(rows), ...l, ...r])).replace(/\s+/g, " ");
    assert.ok(text.includes(l.map((place) => place[0]).join(" ")), text);
    assert.ok(text.includes(r.map((place) => place[0]).join(" ")), text);
  }
});

test("the gutter of a page does not go up through a wide table that has a gap there", () => {
  // Between the two halves of the table is no more room than between its columns, but for its last row
  const row = (i: number): Place[] => Array.from({ length: 22 }, (_, k): Place => [k ? `.${100 + 37 * i + k}` : `Model ${i}`, k < 11 ? 0.1 + k * 0.0365 : 0.503 + (k - 11) * 0.0365 + (i === 7 ? 0.006 : 0), 0.15 + i * 0.0105, k === 10 ? 0.024 : 0.026, 0.0095]);
  const words = "the numbers of the table show that a larger model is not always the better one and that the smaller ones".split(" ");
  const column = (x: number, y: number, lines: number): Place[] => Array.from({ length: lines }, (_, i): Place => [Array.from({ length: 7 }, (_, k) => words[(i * 7 + k) % words.length]).join(" "), x, y + i * 0.0145, 0.38, 0.0115]);
  const title: Place = ["Table 3: How far each of the models is from the numbers that were measured, for all of the tests in both cities", 0.1, 0.105, 0.8, 0.0115];
  const rows = Array.from({ length: 8 }, (_, i) => row(i));
  const text = copy(page([title, ...rows.flat(), ...column(0.52, 0.27, 40), ...column(0.1, 0.6, 18)])).replace(/\s/gu, "");
  // The last row has a gap as wide as the gutter right above it, and may go with the columns
  for (const cells of rows.slice(0, -1)) assert.ok(text.includes(cells.map(([cell]) => cell).join("").replace(/\s/gu, "")), text.slice(0, 1500));
});

test("a paragraph whose lines happen to have a wide space at the same place is no pair of boxes", () => {
  const rows = [["The committee reviewed each application", "and returned the forms to the applicants"], ["who had supplied all the required papers", "before the deadline given in the notice"], ["and sent a copy of every approved request", "to the office for the final assessment."]];
  const text = copy(page(rows.flatMap(([a, b], i): Place[] => [[a, 0.1, 0.2 + i * 0.016, 0.36, 0.012], [b, 0.48, 0.2 + i * 0.016, 0.38, 0.012]])));
  assert.equal(text, rows.flat().join(" "));
});

test("three boxes of a Hebrew form are read from the right, whatever is written in each", () => {
  const rtl = { rtl: true };
  const hebrew = ["מתחיל כאן הטקסט", "ממשיך בשורה הבאה", "ועוד שורה אחת", "וגם שורה נוספת"];
  const lines = (texts: string[], x: number): Place[] => texts.map((text, i) => [text, x, 0.184 + i * 0.02, i === texts.length - 1 ? 0.2 : 0.22, 0.016, /[a-z]/u.test(text) ? {} : rtl]);
  const middle = [...hebrew, "with some more words", "in English at the end"];
  const left = ["This box is in English", "and its lines go on in", "the next one until the", "text has come to an", "end here."];
  const all = (y: number): Place => ["שורה ארוכה מאוד לכל הרוחב", 0.08, y, 0.84, 0.016, rtl];
  const text = copy(page([all(0.16), ...lines([...hebrew, "עוד שורה בסוף", "זה הסוף"], 0.7), ...lines(middle, 0.39), ...lines(left, 0.08), all(0.312)]));
  assert.ok(text.indexOf("with some more") < text.indexOf("This box is"), text);
});

test("the later paragraphs of the longer box are read before the box beside it", () => {
  const line = (text: string, x: number, y: number, width: number): Place => [text, x, y, width, 0.0115];
  const [step, space] = [0.0146, 0.0204];
  const long = ["Write down what you bought for the office in this year, and add", "the date and the price of each thing. Keep the bills in a safe", "place, because we may ask for them."];
  const later = ["You can leave out what cost less than ten pounds, but then you", "write how many of such things there were and what they cost", "together."];
  const short = ["For our office only, please", "leave this part of the form", "empty and do not fold it."];
  const put = (texts: string[], x: number, y: number, width: number) => texts.map((text, i) => line(text, x, y + i * step, (width * text.length) / Math.max(...texts.map((t) => t.length))));
  for (const mirror of [false, true]) {
    const [wide, narrow] = mirror ? [0.4, 0.1] : [0.1, 0.68];
    const top = put(["Every line of this form has to be filled in with a black pen, and the letters have to be capital ones, please."], 0.1, 0.27, 0.78);
    const boxes = [...put(long, wide, 0.3, 0.48), ...put(short, narrow, 0.3, 0.22)];
    const item = 0.3 + 2 * step + space;
    const below = item + space;
    const text = (rest: Place[]) => copy(page([...top, ...boxes, line("□ I have none", wide, item, 0.1), ...rest])).replace(/\s+/g, " ");
    const all = [...long, "□ I have none", ...later].join(" ");
    assert.ok(text(put(later, wide, below, 0.48)).includes(all));
    assert.ok(text([...put(later, wide, below, 0.48), line("Send the form to the address on the next page before the end of the month, and keep a copy of it for yourself.", 0.1, below + 2 * step + space, 0.78)]).includes(all));
    // Also when the next line follows closely
    assert.ok(text([...put(later, wide, below, 0.48), line("Send the form to the address on the next page before the end of the month, and keep a copy of it for yourself.", 0.1, below + 2 * step + 0.0165, 0.78)]).includes(all));
    // Text below the boxes is wider than they are, also when its first line is short
    if (!mirror) assert.ok(text([line("Where to send it, and when", 0.1, below, 0.2), ...put(["The address is on the next page, and the form has to be there before the end of the month. Please keep a copy", "of it for yourself."], 0.1, below + step, 0.78)]).includes(`${short.join(" ")} □ I have none Where to send it`));
  }
});
test("columns end where a table or other columns begin, also when their gutter goes on through a gap there", () => {
  const words = "the paper was put in a box with the other ones and nobody has looked at it for a long time since then".split(" ");
  const column = (name: string, x: number, y: number, width: number, lines: number): Place[] =>
    Array.from({ length: lines }, (_, i): Place => [[i ? "" : name, ...Array.from({ length: Math.round(width * 20) }, (_, k) => words[(i * 7 + k) % words.length])].join(" ").trim(), x, y + i * 0.0158, i === lines - 1 ? width * 0.6 : width, 0.0125]);
  const above = [column("Title", 0.1, 0.03, 0.79, 3), column("One", 0.1, 0.1, 0.24, 6), column("Two", 0.375, 0.1, 0.24, 7), column("Three", 0.65, 0.1, 0.24, 6)];
  const letters = (text: string) => text.replace(/\s/gu, "");
  const isWhole = (parts: Place[][]) => {
    const text = copy(page(parts.flat()));
    for (const part of parts) assert.ok(letters(text).includes(letters(part.map(([piece]) => piece).join(""))), `${part[0][0]} is not whole in: ${text}`);
  };
  isWhole([...above, ...[0, 1, 2, 3, 4].map((i): Place[] => [[`Row ${i}`, 0.1, 0.2386 + i * 0.018, 0.06, 0.0125], ...[0.35, 0.475, 0.6, 0.725].map((x, k): Place => [`${100 + i * 7 + k}.5`, x, 0.2386 + i * 0.018, 0.032, 0.0125])])]);
  // The last lines of the three are short, and leave the gutter of the two below them free
  isWhole([...above, column("Narrow", 0.1, 0.2306, 0.2, 7), column("Wide", 0.335, 0.2306, 0.555, 9)]);
  const uneven = [column("Title", 0.1, 0.03, 0.79, 3), column("One", 0.1, 0.1, 0.24, 9), column("Two", 0.375, 0.1, 0.24, 6), column("Three", 0.65, 0.1, 0.24, 7)];
  isWhole([...uneven, column("Wide", 0.1, 0.2622, 0.45, 9), column("Narrow", 0.585, 0.2622, 0.305, 6)]);
});

test("a row of labels or an indented quotation belongs to the boxes it stands in", () => {
  const column = (texts: string[], x: number, y: number, width: number): Place[] => texts.map((text, i) => [text, x, y + i * 0.02, width, 0.016]);
  const all = (text: string, y: number): Place => [text, 0.08, y, 0.84, 0.016];
  const inOrder = (text: string, ...parts: string[]) => {
    const found = parts.map((part) => text.indexOf(part));
    assert.ok(found.every((at, i) => at > (found[i - 1] ?? -1)), text);
  };
  const names = [["Sender: Alice Smith", 0.08, 0.104, 0.2, 0.016], ["Receiver: Bob Jones", 0.365, 0.104, 0.2, 0.016]] as Place[];
  const sender = ["The sender must pack the items", "and give them to the courier", "before noon on the agreed day."];
  const receiver = ["The receiver must check the goods on arrival", "and contact the sender if anything is missing", "before accepting the items and signing."];
  const form = [all("Please read the sender and receiver details below before signing this delivery form.", 0.08), ...names, ...column(sender, 0.08, 0.14, 0.25), ...column(receiver, 0.365, 0.14, 0.55), all("By signing below, the sender and the receiver confirm the details of this shipment.", 0.216)];
  inOrder(copy(page(form)), "Alice Smith", "The sender must", "agreed day", "Bob Jones", "The receiver must");
  const said = ["The sender explained the delay", "and described how the goods", "were packed before delivery", "to the buyer on Tuesday."];
  const quoted = ["\"We packed every item", "and sealed every box", "before the courier came", "to collect the parcels.\""];
  const seen = ["The receiver described the inspection of the parcel", "and explained how the delivery was accepted", "after the contents had been checked carefully", "by the warehouse staff on Wednesday."];
  const checked = ["\"We checked every item against the delivery note", "and reported any damage directly to the sender", "before signing the paperwork for the shipment", "and passing the goods to the warehouse staff.\""];
  const statements = [all("Witness statements and notes on the shipment of goods from the sender to the receiver", 0.08), ...column(said, 0.08, 0.104, 0.25), ...column(seen, 0.365, 0.104, 0.55), ...column(quoted, 0.1, 0.204, 0.2), ...column(checked, 0.405, 0.204, 0.51), all("The signatures below confirm that these statements accurately describe the delivery.", 0.304)];
  inOrder(copy(page(statements)), "on Tuesday", "We packed", "collect the parcels", "The receiver described", "on Wednesday", "We checked");
});

test("the short last lines of columns are told by where they start", () => {
  const column = (texts: string[], x: number, y: number, width: number): Place[] => texts.map((text, i) => [text, x, y + i * 0.02, width, 0.016]);
  const isWhole = (places: Place[], ...parts: string[][]) => {
    const text = copy(page(places)).replace(/\s+/gu, " ");
    for (const part of parts) assert.ok(text.includes(part.join(" ")), `${part[0]} is not whole in: ${text}`);
  };
  // Above the labels, two texts stand side by side by chance
  const sender = ["The sender must pack the items", "and give them to the courier", "before noon on the agreed day", "so they arrive before Friday."];
  const receiver = ["The receiver must check the goods on arrival", "and contact the sender if anything is missing", "before accepting the items and signing", "to confirm delivery of the shipment."];
  isWhole([
    ["Dispatch information", 0.08, 0.08, 0.23, 0.016], ["Please read these receipt instructions before signing", 0.37, 0.08, 0.55, 0.016],
    ["Sender: Alice Smith", 0.08, 0.104, 0.27, 0.016], ["Receiver: Bob Jones", 0.425, 0.104, 0.25, 0.016],
    ...column(sender, 0.08, 0.14, 0.24), ...column(receiver, 0.385, 0.14, 0.53),
    ["By signing below, the sender and the receiver confirm the shipment.", 0.08, 0.236, 0.84, 0.016],
  ], ["Sender: Alice Smith", ...sender], ["Receiver: Bob Jones", ...receiver]);
  // The line right above the last ones has text in one column only
  const report = ["The report describes the method", "and explains how the samples were", "prepared so that every result"];
  const notes = ["The detailed notes describe each", "step of the preparation process", "and list the materials needed", "to reproduce the measurements."];
  const analysis = ["The final analysis of the measurements shows the improvement", "and compares these results with the earlier baseline method", "so that readers can evaluate the reliability of the procedure", "before applying the method to their own experimental data."];
  isWhole([
    ...column(report, 0.08, 0.1, 0.36), ["can be reproduced.", 0.08, 0.16, 0.16, 0.016],
    ...column(["The comparison uses the same samples", "and reports the error in each case."], 0.56, 0.1, 0.36), ["The results agree.", 0.56, 0.16, 0.17, 0.016],
    ...column(notes, 0.08, 0.2, 0.22), ...column(analysis, 0.335, 0.2, 0.58),
  ], [...report, "can be reproduced."], notes, analysis);
});

test("boxes of a form stay apart when the page has columns further down as well", () => {
  const column = (texts: string[], x: number, y: number, width: number): Place[] => texts.map((text, i) => [text, x, y + i * 0.0125, width, 0.0088]);
  const at = (rows: Array<[string, number, number]>, x: number): Place[] => rows.map(([text, y, width]) => [text, x, y, width, 0.0088]);
  // Rows with air between them, and the ones on the right a little lower, as on the form of the tax office
  const kind: Array<[string, number, number]> = [["Tick the kind of company that the person named on line 1 has for the tax office. Tick", 0.198, 0.603], ["only one of the following boxes.", 0.2088, 0.197], ["One person   Company   Partners   Family", 0.2273, 0.577], ["Another one. Write the letter of its kind on the line.", 0.2443, 0.445], ["Note: Tick the box above and write the letter that belongs to the kind of company that", 0.2568, 0.546], ["it is, unless it is one of those that count as one with their owner. These should tick", 0.2666, 0.584], ["the box for the kind of company of its owner.", 0.2764, 0.208]];
  const codes: Array<[string, number, number]> = [["Exemptions (codes only for", 0.1995, 0.167], ["companies and not people;", 0.2101, 0.158], ["see the notes on page 3):", 0.2207, 0.141], ["Code for payments (if any)", 0.2431, 0.134], ["Exemption from the Foreign Tax", 0.2659, 0.191], ["reporting of accounts abroad", 0.2765, 0.176], ["code (if any)", 0.2879, 0.062]];
  const left = ["This part of the form is about the changes that were made", "to it since the last year. The first line was changed so that", "it is clear who has to write a name there, and what a company", "with one owner has to do about it when it is asked", "for the form by somebody who has to send a report", "to the office at the end of the year."];
  const right = ["A company that has partners in other countries has to tick", "the new box on the third line, so that the one who asked for", "the form knows about them and can write it in the report", "that is sent to the office, together with the names", "of the partners and the share that each of them has", "in the company at the end of the year."];
  const text = copy(page([
    ["Name of the person or company. It has to be there, and has to be the name on the tax return.", 0.12, 0.12, 0.8, 0.0088],
    ...at(kind, 0.12), ...at(codes, 0.7477),
    ["Under penalties of perjury, I certify that the number on this form is mine and that all of it is true.", 0.06, 0.4, 0.88, 0.0088],
    ...column(left, 0.06, 0.6, 0.42), ...column(right, 0.518, 0.6, 0.42),
  ])).replace(/\s+/gu, " ");
  for (const part of [kind.map(([row]) => row.replace(/\s+/gu, " ")), codes.map(([row]) => row), left, right]) assert.ok(text.includes(part.join(" ")), `${part[0]} is not whole in: ${text}`);
});

test("short last lines of two columns are not taken for the first line of three columns below", () => {
  const column = (texts: string[], x: number, y: number, width: number, last: number): Place[] => texts.map((text, i) => [text, x, y + i * 0.0158, i === texts.length - 1 ? last : width, 0.0125]);
  const two = [["This column is one of two that stand above the other three and", "it goes on for a few lines, so that everybody can see that it is", "one, and then it ends with a line that is not as", "long as they are, but a good deal shorter"], ["The second one says about the same as the first, only with other", "words, and it goes on for as many lines as the first one did, so", "that both of them end on the same line of the page, with a word", "or two."]];
  const three = [["Here the first of three", "columns begins, which are", "all a good deal narrower", "than the two above them."], ["The second one stands in", "the middle of the page and", "goes on for a little longer", "than the one before it did,", "as columns often do."], ["And the last one is there", "to make the page full and", "to show that all of them", "are read one by one."]];
  const text = copy(page([
    ...column(two[0], 0.1, 0.3, 0.38, 0.24), ...column(two[1], 0.517, 0.3, 0.383, 0.05),
    ...column(three[0], 0.1, 0.387, 0.247, 0.22), ...column(three[1], 0.377, 0.387, 0.246, 0.18), ...column(three[2], 0.653, 0.387, 0.247, 0.2),
  ])).replace(/\s+/gu, " ");
  for (const part of [...two, ...three]) assert.ok(text.includes(part.join(" ")), `${part[0]} is not whole in: ${text}`);
});

test("a narrow cell of a table is read apart from the long one beside it", () => {
  const column = (texts: string[], x: number, y: number, width: number): Place[] => texts.map((text, i) => [text, x, y + i * 0.0182, width, 0.0151]);
  const cells = [
    ["Step 1: The place is", "described and", "understood."],
    ["What the machine is for, who may use it, and which rules it has to", "keep are written down, together with the people that it can help", "or harm, and with everything that is not known about it yet, so", "that nobody has to guess it later."],
  ];
  const text = copy(page([["Table 2: Steps and what belongs to them", 0.26, 0.0859, 0.46, 0.0151], ...column(cells[0], 0.1568, 0.1372, 0.145), ...column(cells[1], 0.3385, 0.1372, 0.5047)])).replace(/\s+/gu, " ");
  for (const cell of cells) assert.ok(text.includes(cell.join(" ")), `${cell[0]} is not whole in: ${text}`);
});

test("the last lines of columns are found from right to left too, and a whole paragraph is none", () => {
  const order = (columns: Array<[count: number, x: number, y: number, width: number, last?: number]>, letters: string, rtl: boolean) => {
    const runs = columns.flatMap(([count, x, y, width, last = width]) => Array.from({ length: count }, (_, i) => {
      const w = i === count - 1 ? last : width;
      return { text: Array.from({ length: Math.round(w / 0.03) }, () => letters).join(" ") + (i === count - 1 ? "." : ""), rtl, rect: { x: rtl ? x + width - w : x, y: y + i * 0.017, width: w, height: 0.012 } };
    }));
    return buildPageLayout(1, runs.map((run, itemIndex) => ({ ...run, itemIndex }))).runs.map((run) => run.itemIndex);
  };
  // Two columns that end with a word, above two others with their gutter somewhere else
  assert.deepEqual(order([[4, 0.08, 0.15, 0.38, 0.05], [4, 0.52, 0.15, 0.38, 0.05], [4, 0.08, 0.235, 0.52], [4, 0.63, 0.235, 0.29]], "מדידה", true), [4, 5, 6, 7, 0, 1, 2, 3, 12, 13, 14, 15, 8, 9, 10, 11]);
  assert.deepEqual(order([[4, 0.08, 0.15, 0.38, 0.05], [4, 0.52, 0.15, 0.38, 0.05], [4, 0.08, 0.235, 0.29], [4, 0.4, 0.235, 0.52]], "words", false), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  // Also when a short paragraph comes first below, alone or with a longer one after it
  assert.deepEqual(order([[4, 0.08, 0.15, 0.38, 0.05], [4, 0.52, 0.15, 0.38, 0.05], [3, 0.08, 0.235, 0.29], [3, 0.4, 0.235, 0.52]], "words", false), Array.from({ length: 14 }, (_, i) => i));
  assert.deepEqual(
    order([[4, 0.08, 0.15, 0.38, 0.05], [4, 0.52, 0.15, 0.38, 0.05], [3, 0.08, 0.235, 0.29], [4, 0.08, 0.296, 0.29], [3, 0.4, 0.235, 0.52], [4, 0.4, 0.296, 0.52]], "words", false),
    Array.from({ length: 22 }, (_, i) => i),
  );
  // Or when the columns above end with a paragraph of one line that is indented another way
  assert.deepEqual(
    order([[4, 0.08, 0.15, 0.38, 0.19], [1, 0.08, 0.227, 0.19], [4, 0.54, 0.15, 0.36, 0.32], [1, 0.52, 0.227, 0.21], [5, 0.1, 0.255, 0.3], [5, 0.45, 0.255, 0.46]], "words", false),
    Array.from({ length: 20 }, (_, i) => i),
  );
  // Two boxes with a paragraph and an indented quotation each, under two labels
  assert.deepEqual(order([[1, 0.08, 0.1, 0.2], [1, 0.68, 0.1, 0.24], [1, 0.08, 0.117, 0.84], [4, 0.08, 0.134, 0.55], [4, 0.1, 0.212, 0.5], [4, 0.68, 0.134, 0.24], [4, 0.705, 0.212, 0.195], [1, 0.08, 0.29, 0.84]], "words", false), Array.from({ length: 20 }, (_, i) => i));
  // Only one of the boxes has a quotation, and a line as wide as the page stands between them and the labels
  assert.deepEqual(order([[1, 0.08, 0.1, 0.2], [1, 0.68, 0.1, 0.24], [1, 0.08, 0.117, 0.84], [4, 0.08, 0.134, 0.55], [4, 0.08, 0.212, 0.55], [4, 0.68, 0.134, 0.24], [4, 0.705, 0.212, 0.195], [1, 0.08, 0.29, 0.84]], "words", false), Array.from({ length: 20 }, (_, i) => i));
});

test("a sign in the very middle of the gutter between two boxes is not lost", () => {
  // It stands so close to the line above that it doesn't close the gutter
  const boxes = [0, 1, 2, 3].flatMap((i): Place[] => [["left box prose words filling every line here", 0.0625, 0.2 + i * 0.017, 0.5625, 0.012], ["right box prose words filling line", 0.6875, 0.2 + i * 0.017, 0.25, 0.012]]);
  const { runs } = page([["Header text spanning the full width of the page", 0.0625, 0.19, 0.875, 0.012], ["2", 0.65625, 0.197, 0.01, 0.008], ...boxes]);
  assert.deepEqual(runs.map((run) => run.itemIndex).sort((a, b) => a - b), Array.from({ length: 10 }, (_, i) => i));
});

test("a sign that ends a hair below a line as wide as the page is not lost", () => {
  // Its middle is where the zone of that line ends, give or take the rounding of the numbers
  for (const by of [0, 4e-8, 9e-7, 2e-6]) {
    const { runs } = page([
      ["words of a column", 0.6875, 0.125, 0.25, 0.0078], ["words of a column", 0.0625, 0.1562, 0.28, 0.0078], ["words", 0.6875, 0.1562, 0.125, 0.0078], ["2", 0.3594, 0.0703, 0.0078, 0.0026],
      ["2", 0.34375, 0.26953125, 0.0026, 0.0078125], ["words that go from one side of the page to the other", 0.0625, 0.265625, 0.875, 0.0046875], ["2", 0.8359, 0.26953125 + by, 0.0078, 0.0015625],
    ]);
    assert.equal(runs.length, 7, `${by} below`);
  }
});

test("the short last line of a paragraph stays with it on a page with formulas", () => {
  // The two sides of the equations look like two columns that every full line goes across
  const equations = (y: number): Place[] => [0, 1, 2, 3].flatMap((i): Place[] => [["A(u) + B(v)", 0.25, y + i * 0.03, 0.2], ["= F(w) in X", 0.6, y + i * 0.03, 0.2]]);
  const text = (last: string): Place[] => [
    ["The first of the two results is stated here so that what follows can use the", 0.1, 0.2, 0.8],
    ["system of equations in which every term is known. To that end, we see that the kernel", 0.1, 0.222, 0.8],
    [last, 0.1, 0.244, 0.3],
    ...equations(0.3),
    ["This is where the next one begins, and it is as wide as the page is, so it goes over it.", 0.1, 0.45, 0.8],
  ];
  assert.match(copy(page(text("of the operator is small."))), /we see that the kernel of the operator is small\.\n\n/);
  assert.match(copy(page(text("(the null space) is small."))), /we see that the kernel \(the null space\) is small\.\n\n/);
  // A heading is none, and neither is what stands further down or is written larger
  assert.match(copy(page(text("Another heading"))), /the kernel\n\nAnother heading/);
  assert.match(copy(page(text("of the operator is small.").map(([t, x, y, w]): Place => (t.startsWith("of the") ? [t, x, y + 0.016, w] : [t, x, y, w])))), /the kernel\n\nof the operator/);
  // It ends the paragraph, also when the next one follows with no more space than there is between its lines
  const close = text("of the operator is small.").concat([["The next paragraph is as wide as the page is, and it follows right below the last one", 0.1, 0.266, 0.8]]);
  assert.match(copy(page(close)), /the kernel of the operator is small\.\n\nThe next paragraph/);
  // From right to left the line ends on the other side
  const hebrew: Place[] = [
    ["התוצאה הראשונה מבין השתיים מובאת כאן כדי שמה שבא אחריה יוכל להשתמש", 0.1, 0.2, 0.8],
    ["במערכת המשוואות שבה כל איבר ידוע ולשם כך אנו רואים כי הגרעין", 0.1, 0.222, 0.8],
    ["של האופרטור הוא קטן.", 0.6, 0.244, 0.3],
    ...equations(0.3),
    ["כאן מתחילה התוצאה הבאה והיא רחבה כמו העמוד ולכן היא עוברת מעליו", 0.1, 0.45, 0.8],
  ].map(([t, x, y, w]) => [t, x, y, w, 0.016, /\p{Script=Hebrew}/u.test(t as string) ? { rtl: true } : {}] as Place);
  assert.match(copy(page(hebrew)), /כי הגרעין של האופרטור הוא קטן\.\n\n/);
});

test("an accent without a width goes to the letter below it, and a line of thousands of them is no work", () => {
  const em = 0.012;
  const lines: Place[] = [["whenever its width exceeds the", 0.1, 0.2, 0.3, em], ["width h", 0.1, 0.216, 0.05, em], ["~", 0.147, 0.2075, 0, em], ["and both of them span", 0.16, 0.216, 0.2, em]];
  assert.equal(copy(page(lines)).normalize("NFD").replace(/[~\u0303]/gu, ""), "whenever its width exceeds the width h and both of them span");
  // Nothing is below it
  const alone: Place[] = [["whenever its width exceeds the", 0.1, 0.2, 0.3, em], ["~", 0.45, 0.2075, 0, em], ["and both of them span", 0.16, 0.216, 0.2, em]];
  assert.match(copy(page(alone)), /^whenever its width exceeds the ?~? and both of them span ?~?$/);
  const many = Array.from({ length: 12_000 }, (_, i): Place => [i % 2 ? "~" : "a", 0.1 + (i >> 1) * 0.0001, i % 2 ? 0.294 : 0.3, 0.0001, em]);
  const from = process.cpuUsage().user;
  assert.equal(page(many).runs.length, 12_000);
  assert.ok(process.cpuUsage().user - from < 1_000_000);
});

test("a sign between words of small print stays on its line, however large the rest of the page is", () => {
  const body = Array.from({ length: 5 }, (_, i): Place => [`body text of the page in line ${i}`, 0.1, 0.1 + i * 0.02, 0.4, 0.016]);
  for (const sign of ["~", "^"]) {
    const layout = page([...body, ["Let X", 0.1, 0.8, 0.035, 0.0107], [sign, 0.14, 0.8, 0.008, 0.0107], ["N(0, 1) be independent", 0.152, 0.8, 0.14, 0.0107], ["and identically distributed.", 0.1, 0.8128, 0.18, 0.0107]]);
    assert.ok(copy(layout).endsWith(`Let X ${sign} N(0, 1) be independent and identically distributed.`), copy(layout).slice(-70));
  }
});

test("two lines that a raised sign ties together are still read one after the other", () => {
  const em = 0.0101;
  const upper: Place[] = [["map", 0.2655, 0.3698, 0.0261, em], ["\u02DC", 0.3006, 0.3674, 0.0069, em], ["X", 0.2967, 0.3698, 0.0114, em], ["\u2192", 0.3133, 0.3698, 0.0138, em], ["Y", 0.3316, 0.3698, 0.0114, em], ["is a map whose fibers are isomorphic to", 0.3712, 0.3698, 0.3632, em]];
  const lower: Place[] = [["a smooth variety", 0.2655, 0.383, 0.1357, em], ["F", 0.4059, 0.383, 0.0088, em], ["with nef", 0.4212, 0.383, 0.0495, em], ["\u2227", 0.4755, 0.3754, 0.0115, em], ["2", 0.4871, 0.3809, 0.006, 0.0075], ["T", 0.4961, 0.383, 0.008, em], [". As a product, we see that", 0.5141, 0.383, 0.182, em], ["T", 0.701, 0.383, 0.008, em], ["X", 0.709, 0.3871, 0.0098, 0.0075], ["is", 0.7251, 0.383, 0.0094, em]];
  assert.match(copy(page([...upper, ...lower])).normalize("NFD"), /^map X\u0303 \u2192 Y is a map whose fibers are isomorphic to a smooth variety F with nef \u2227 ?2 ?T ?\. As a product, we see that ?T ?X is$/);
});

test("a raised sign over the words of the line above belongs to the line in which it has its place", () => {
  // 2011.01427, page 2: the sign is nearer to the upper line, and the index beside it reaches the lower one
  const em = 0.0126;
  const upper: Place[] = [["Meanwhile, following [", 0.2363, 0.4109, 0.1604, em], ["5", 0.3967, 0.4109, 0.0094, em], ["], Campana and Peternell classified smooth projective", 0.4061, 0.4109, 0.3872, em]];
  const lower: Place[] = [["3-folds with nef", 0.2071, 0.4273, 0.1103, em], ["\u2227", 0.3227, 0.4179, 0.0136, em], ["2", 0.3365, 0.4247, 0.0065, 0.0088], ["T", 0.3465, 0.4273, 0.0095, em], ["X", 0.3561, 0.4329, 0.0107, 0.0088], [":", 0.3682, 0.4273, 0.0045, em]];
  assert.match(copy(page([...upper, ...lower])), /^Meanwhile, following \[5\], Campana and Peternell classified smooth projective 3-folds with nef \u2227 ?2 ?T ?X ?:$/);
});

test("a sign that starts where the text behind it does stays in front of it when an index ties its line to the one above", () => {
  // 2011.01427, page 15: TeX strikes the equals sign out with a sign of its own, which the PDF calls a 6
  const em = 0.0126;
  const upper: Place[] = [["By the extremality of", 0.2071, 0.6248, 0.1532, em], ["R", 0.3655, 0.6248, 0.0124, em], ["k", 0.3778, 0.6304, 0.0069, 0.0088], [", without loss of generality, we can assume that", 0.3859, 0.6248, 0.3383, em], ["a", 0.7294, 0.6248, 0.0086, em], ["1", 0.738, 0.6304, 0.0065, 0.0088], ["<", 0.75, 0.6248, em, em], ["0.", 0.7671, 0.6248, 0.0127, em]];
  const lower: Place[] = [["For any", 0.2363, 0.64, 0.0572, em], ["i", 0.3012, 0.64, 0.0056, em], ["6", 0.3153, 0.64, 0.0081, em], ["= 1, we take a family of rational curves", 0.3153, 0.64, 0.3035, em], ["M", 0.6265, 0.64, 0.0195, em], ["i", 0.6461, 0.6456, 0.0046, 0.0088], ["\u2282", 0.66, 0.64, em, em], ["RatCurves", 0.6814, 0.64, 0.0756, em], ["n", 0.7567, 0.6383, 0.008, 0.0088], ["(", 0.7657, 0.64, 0.0063, em], ["X", 0.772, 0.64, 0.0135, em], [")", 0.7869, 0.64, 0.0063, em]];
  assert.match(copy(page([...upper, ...lower])), /< 0\.\s+For any i 6= 1, we take a family of rational curves M ?i \u2282/);
});

test("a heading and a paragraph stand apart by their distance to the usual lines, however high the browser makes the boxes", () => {
  // Measured in two-column-paper.pdf. Chromium, WebKit and the PDF itself give the same lines boxes of different heights
  const lines = ["Scientific papers are overwhelmingly distributed in", "Portable Document Format files compiled from LaTeX.", "semantic HTML, a PDF page is a sequence of low-level", "interleaved arbitrarily inside the content stream."];
  const next = ["When a reader drags across lines in the left column", "often strays into the whitespace beside a paragraph", "or equation, where no text is under the pointer."];
  for (const em of [0.0149, 0.0147, 0.0124]) {
    const at = (text: string, middle: number, height = em): Place => [text, 0.07, middle - height / 2, 0.4, height];
    const places = [at("1. INTRODUCTION", 0.248, em * 1.08), ...lines.map((text, i) => at(text, 0.2717 + i * 0.01705)), ...next.map((text, i) => at(text, 0.3484 + i * 0.01705))];
    assert.equal(copy(page(places)), `1. INTRODUCTION\n\n${lines.join(" ")}\n\n${next.join(" ")}`, `boxes of ${em}`);
  }
});

test("a heading stands apart on a short page with a displayed equation as well", () => {
  // Measured in latex-paper.pdf in Chromium: half of the lines are further apart than usual
  const at = (text: string, y: number, height: number, x = 0.0909, w = 0.8182): Place => [text, x, y, w, height];
  const layout = page([at("3.2 Scaled dot-product attention", 0.0597, 0.0299, 0.0909, 0.61), at("Each query is compared with every key. We divide the", 0.1053, 0.0285), at("scores by the root and apply a softmax to get the", 0.1342, 0.0287), at("the values:", 0.1631, 0.0285, 0.0909, 0.1541), at("Attention(Q, K, V) = softmax(QK)V (1)", 0.2072, 0.0663, 0.1993, 0.7099), at("Without the scaling, large d pushes the softmax into", 0.2942, 0.0287), at("regions where its gradient is close to zero.", 0.3233, 0.0285, 0.0909, 0.6067)]);
  assert.match(copy(layout), /^3\.2 Scaled dot-product attention\n\nEach query .* get the the values:\n\nAttention/);
});

test("a sentence that goes on below a displayed equation stays in one paragraph", () => {
  // The space around the equation is more than usual, but "where" goes on with the sentence
  const em = 0.0124;
  const at = (text: string, y: number, x = 0.07, w = 0.4): Place => [text, x, y, w, em];
  const layout = page([at("We describe the gates of the network by the output", 0.1), at("of the cell and the state, as it was shown before in", 0.117), at("the work on which this one is built, so that it is", 0.134), at("h = o tanh(c), (18)", 0.1559, 0.2, 0.27), at("where s is the sigmoid function and c is the state", 0.1778), at("of the cell at the time that is given by the index.", 0.1948)]);
  assert.match(copy(layout), /\(18\) where s is/);
  // 2011.01467, page 9: neither does an equation over several lines end where a line does
  const sum = page([at("The first of the polynomials that we have found by the", 0.1), at("same way is the one that belongs to the smallest of", 0.117), at("all of the values, and it can be written as the sum", 0.134), at("7q + 11r + 15s + 23t + 31u", 0.1559, 0.2, 0.27), at("+ 47v + 64w + 86x + 113y", 0.1778, 0.2, 0.27), at("of its parts, as the reader can see at once from it.", 0.1997)]);
  assert.match(copy(sum), /31u \+ 47v/);
});

test("a table of words is read row by row", () => {
  const em = 0.0114;
  const rows = [["Name of the department", "Person who is responsible"], ["Public transport and roads", "Eleanor Whitfield"], ["Parks and open spaces", "Jonathan Mercer"], ["Housing and planning", "Priscilla Adeyemi"], ["Libraries and museums", "Theodore Lindqvist"], ["Schools and training", "Marguerite Dubois"]];
  const table = (pitch: number, cells = rows, height = em) => page(cells.flatMap(([a, b], i): Place[] => [[a, 0.0817, 0.1619 + i * pitch, a.length * 0.0066, height], [b, 0.5392, 0.1619 + i * pitch, b.length * 0.0068, height]]));
  const byRow = /Public transport and roads Eleanor Whitfield\s+Parks and open spaces Jonathan Mercer/;
  assert.match(copy(table(0.018)), byRow);
  // A browser rounds the box of a letter to whole pixels: up to a sixth higher than the font, depending on the zoom
  for (const height of [0.0119, 0.0126, 0.0133]) assert.match(copy(table(0.0171, rows, height)), byRow);

  // Two lists or two authors side by side are set as closely as any other text
  for (const height of [em, 0.0119, 0.0133]) assert.match(copy(table(0.0138, rows, height)), /Schools and training\s+Person who is responsible/);
  // Sentences that go on in the next line are columns, however far the lines are apart
  const prose = [["The committee met in the spring", "Whoever wants to know more of it"], ["and agreed that the plan should", "can ask at the office, which is"], ["be shown to the public before", "open on every day of the week"], ["the summer, with all the costs", "from nine in the morning until"], ["that will follow in the autumn", "five in the afternoon, but not"], ["and in the winter of the year.", "on the days before a holiday."]];
  assert.match(copy(table(0.018, prose)), /winter of the year\.\s+Whoever wants/);
  // The same words on both sides are two forms to sign
  const signatures = [["For the first company", "For the second company"], ["Name of the person:", "Name of the person:"], ["Title of the person:", "Title of the person:"], ["Date of the signature:", "Date of the signature:"], ["Place where the form is signed:", "Place where the form is signed:"]];
  assert.match(copy(table(0.018, signatures)), /Place where the form is signed:\s+For the second company/);
});

test("the caption of a table whose cells overlap is no list of paragraphs", () => {
  // 2011.01639, page 7
  const caption = ["Summary of the methods employed, natural visibility", "graph and the horizontal visibility graph, nearest", "neighbours and the convection of the walls."].map((t, i): Place => [t, 0.0952, 0.0763 + i * 0.0146, 0.8, 0.0095]);
  const cells = Array.from({ length: 14 }, (_, i): Place => [i % 2 ? "points in a grid" : "Nodes of the flow", i % 2 ? 0.55 : 0.19, 0.1251 + i * 0.0062, 0.15, 0.0083]);
  assert.match(copy(page([...caption, ...cells])), /natural visibility graph and the horizontal visibility graph, nearest neighbours and/);
});

test("a line that a fraction or an index pushes down is still in its paragraph", () => {
  const em = 0.0124;
  const text = ["We divide the sum of all the weights by the number", "of its parts, which is", "of the whole, and the rest", "follows from the rule that we have shown before for", "every part of it, as the reader can see at once and", "without any more words."];
  const tops = [0.1, 0.117, 0.1405, 0.1645, 0.1815, 0.1985];
  const fraction: Place[] = [["1", 0.27, 0.1335, 0.007, 0.0095], ["2", 0.27, 0.1465, 0.007, 0.0095]];
  const layout = page([...text.map((t, i): Place => [t, 0.07, tops[i], i === 2 ? 0.19 : 0.4, em]), ...fraction]);
  assert.doesNotMatch(copy(layout), /\n/);
});

test("an accent that is larger than its letter goes to it as well", () => {
  const layout = page([["The", 0.1, 0.3, 0.03, 0.012], ["first line", 0.14, 0.3, 0.07, 0.012], ["ends.", 0.22, 0.3, 0.04, 0.012], ["We take", 0.1, 0.314, 0.04, 0.014], ["y", 0.145, 0.317, 0.008, 0.011], ["as given.", 0.16, 0.314, 0.07, 0.014], ["ˆ", 0.147, 0.3068, 0.006, 0.015]]);
  assert.equal(copy(layout), "The first line ends. We take ŷ as given.");
});

test("a letter with an accent high above it is no fraction", () => {
  const letter = (accent: string, base: string): Place[] => [[accent, 0.102, 0.19, 0.006], [base, 0.1, 0.2, 0.01]];
  assert.equal(copy(page(letter("ˇ", "C"))), "Č");
  assert.equal(copy(page(letter("ˆ", "y"))), "ŷ");
  // It is part of one all the same: ŷ over 2n
  assert.equal(copy(page([["ˆ", 0.142, 0.1815, 0.006], ["y", 0.14, 0.1915, 0.01], ["2", 0.135, 0.2085, 0.01], ["n", 0.1455, 0.2085, 0.01], ["is less", 0.17, 0.2, 0.05], ["Here", 0.08, 0.2, 0.04]])), "Here ŷ 2n is less");
});

test("signs above signs, wide lines and lines close to each other are no more work than others", () => {
  const n = 12_000;
  const pages: Record<string, Place[]> = {
    "wide lines and one accent": [...Array.from({ length: n }, (_, i): Place => ["x", 0.1, i / n, 0.8, 0.6 / n]), ["~", 0.1, 0, 0.005, 0.6 / n]],
    "accents on top of each other": Array.from({ length: n }, (_, i): Place[] => [["x", 0.1, i / n, 0.01, 0.6 / n], ["ˆ", 0.102, (i - 0.3) / n, 0.005, 0.6 / n]]).flat(),
    "two rows": [...Array.from({ length: n }, (_, i): Place[] => [["x", 0.05 + (i * 0.9) / n, 0.2, 0.4 / n, 0.01], ["y", 0.05 + (i * 0.9) / n, 0.207, 0.4 / n, 0.01]]).flat(), ["-", 0.01, 0.2035, 0.01, 0.008]],
    "headings above two columns": Array.from({ length: n }, (_, i): Place[] => [["x", 0.1, 0.01 + (i * 0.48) / n, 0.8, 0.4 / n], ["l", 0.1, 0.5 + (i * 0.48) / n, 0.35, 0.4 / n], ["r", 0.55, 0.5 + (i * 0.48) / n, 0.35, 0.4 / n]]).flat(),
  };
  for (const [name, places] of Object.entries(pages)) {
    const small = took(() => page(places.slice(0, places.length / 4)));
    const time = took(() => page(places));
    assert.ok(time < 1000 || time < small * 7, `${name}: ${Math.round(small)} and ${Math.round(time)} ms`);
  }
});

test("an accent above a letter does not tie its line to the one above", () => {
  // Measured in a browser: the tilde that KaTeX prints over the h reaches as high as the middle of the line above
  for (const accent of ["~", "^", "\u02DC", "\u02C6", "\u00AF"]) {
    const layout = page([
      ["splits a region into independent columns whenever its", 0.1374, 0.6646, 0.3468, 0.0142],
      ["width exceeds", 0.0699, 0.6842, 0.0937, 0.0142],
      ["max(1.35", 0.1701, 0.6809, 0.0781, 0.017],
      ["h", 0.2514, 0.6812, 0.0108, 0.017],
      [accent, 0.2521, 0.6717, 0.0113, 0.017],
      [", 0.016)", 0.2626, 0.6809, 0.0603, 0.017],
      ["and both resulting parts", 0.3294, 0.6842, 0.1548, 0.0142],
      ["span at least three prose lines of comparable height.", 0.0699, 0.7015, 0.3768, 0.0142],
    ]);
    assert.match(copy(layout), /^splits a region into independent columns whenever its width exceeds max\(1\.35 \S{1,3}, 0\.016\) and both resulting parts span/, JSON.stringify(accent));
    assert.equal(layout.lines.length, 3);
  }
  // One that is on its letter already has nothing to do with the line below, and neither has a sign that stands alone
  const close: Place[] = [["probl", 0.1, 0.3, 0.05, 0.012], ["\u00B4", 0.151, 0.299, 0.008, 0.012], ["eme", 0.15, 0.3, 0.03, 0.012], ["of", 0.19, 0.3, 0.02, 0.012], ["`", 0.215, 0.303, 0.005, 0.009], ["lines", 0.225, 0.3, 0.05, 0.012], ["is set very close to the next line here", 0.1, 0.3125, 0.3, 0.012]];
  assert.equal(copy(page(close)), "probl\u00E9me of ` lines is set very close to the next line here");
  // Between two words it is a sign of its own
  assert.equal(copy(page([["a", 0.1, 0.3, 0.01], ["~", 0.12, 0.3, 0.01], ["b", 0.14, 0.3, 0.01]])), "a ~ b");
});

test("a fraction in a line is read one row after the other, not across both", () => {
  const em = 0.012;
  const line = (rest: Place[]) => copy(page([["The value of the first one is then", 0.1, 0.3, 0.3, em], ...rest, ["as was said before.", 0.6, 0.3, 0.2, em]]));
  const [up, down] = [0.3 - em * 0.55, 0.3 + em * 0.55];
  // (n³ − 7n) / 6
  assert.equal(line([["n", 0.42, up, 0.007, em], ["3", 0.427, up - em * 0.3, 0.005, em * 0.7], ["− 7", 0.435, up, 0.02, em], ["n", 0.456, up, 0.007, em], ["6", 0.438, down, 0.006, em], [", ", 0.466, 0.3, 0.004, em]]), "The value of the first one is then n3 − 7n 6, as was said before.");
  // 1 / 2μ, smaller than the text
  assert.equal(line([["1", 0.424, 0.3 - em * 0.35, 0.004, em * 0.7], ["2", 0.42, 0.3 + em * 0.65, 0.004, em * 0.7], ["μ", 0.4245, 0.3 + em * 0.65, 0.005, em * 0.7]]), "The value of the first one is then 1 2μ as was said before.");
  // Indices right above each other, and a single one of each, which stays as it is
  assert.equal(line([["x", 0.42, 0.3, 0.007, em], ["a", 0.4272, 0.3 - em * 0.2, 0.004, em * 0.7], ["i", 0.4273, 0.3 + em * 0.7, 0.0035, em * 0.7], ["b", 0.4313, 0.3 - em * 0.2, 0.004, em * 0.7], ["j", 0.4314, 0.3 + em * 0.7, 0.003, em * 0.7]]), "The value of the first one is then xab ij as was said before.");
  assert.equal(line([["x", 0.42, 0.3, 0.007, em], ["i", 0.428, 0.3 + em * 0.7, 0.003, em * 0.7], ["2", 0.4285, 0.3 - em * 0.2, 0.004, em * 0.7]]), "The value of the first one is then xi2 as was said before.");
  // The index of the letter before is no part of the fraction, and the numerator can have one as well
  assert.equal(line([["σ", 0.42, 0.3, 0.007, em], ["8", 0.427, 0.3 + em * 0.5, 0.004, em * 0.7], ["L", 0.4335, up, 0.007, em], ["1", 0.4405, up + em * 0.45, 0.004, em * 0.7], ["δ", 0.445, up, 0.006, em], ["2", 0.4345, down, 0.006, em], ["ε", 0.4406, down, 0.006, em]]), "The value of the first one is then σ8 L1δ 2ε as was said before.");
  // An index and a power of two letters that follow each other
  assert.equal(line([["x", 0.42, 0.3, 0.007, em], ["1", 0.427, 0.3 + em * 0.5, 0.004, em * 0.7], ["y", 0.432, 0.3, 0.007, em], ["2", 0.439, 0.3 - em * 0.2, 0.004, em * 0.7], ["z", 0.444, 0.3, 0.007, em], ["3", 0.451, 0.3 + em * 0.5, 0.004, em * 0.7]]), "The value of the first one is then x1y2z3 as was said before.");
  // On a page that is mostly small print, the large letters still tell where the middle of their line is
  const small = Array.from({ length: 30 }, (_, i): Place => [`note ${i}`, 0.1, 0.5 + i * 0.012, 0.05, em * 0.7]);
  const large: Place[] = [["∂W", 0.1, up, 0.02, em], ["∂Φ", 0.1, down, 0.016, em], ["i", 0.1162, down + em * 0.6, 0.003, em * 0.7], [" = Q", 0.125, 0.3, 0.02, em], ["n", 0.1452, 0.3 + em * 0.5, 0.004, em * 0.7], ["m", 0.1494, 0.3 + em * 0.5, 0.004, em * 0.7], ["k", 0.1536, 0.3 + em * 0.5, 0.004, em * 0.7]];
  assert.match(copy(page([...large, ...small])), /^∂W ∂Φi = Qnmk/);
  // The lower row can start before the upper one, in letters of the text and in smaller ones, and there may be nothing beside them
  assert.equal(line([["1", 0.4235, up, 0.005, em], ["2μ", 0.42, down, 0.012, em]]), "The value of the first one is then 1 2μ as was said before.");
  assert.equal(line([["1", 0.4225, 0.3 - em * 0.35, 0.004, em * 0.7], ["2μ", 0.42, 0.3 + em * 0.65, 0.009, em * 0.7]]), "The value of the first one is then 1 2μ as was said before.");
  assert.equal(copy(page([["1", 0.1235, up, 0.005, em], ["2", 0.12, down, 0.005, em], ["μ", 0.1255, down, 0.0065, em]])), "1 2μ");
  // A denominator whose numerator is on a line of its own stays where it stands
  assert.equal(copy(page([["M =", 0.1, 0.3, 0.03, em], ["3", 0.133, 0.3 + em * 0.68, 0.006, em], ["|ψ", 0.142, 0.3, 0.013, em], ["k", 0.155, 0.3 + em * 0.45, 0.005, em * 0.7], ["⟩ + 1", 0.1605, 0.3, 0.03, em]])), "M = 3 |ψk⟩ + 1");
});
