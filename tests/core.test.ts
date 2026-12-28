import test from "node:test";
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  buildHighlightSilhouette,
  buildPageLayout,
  buildPageLayoutFromTextContent,
  caretInRun,
  computePageHighlightRects,
  computeUtf16Ranges,
  expandCaretToBlock,
  expandCaretToLine,
  expandCaretToParagraph,
  expandCaretToWord,
  extractSliceText,
  groupHighlightRects,
  joinMultiPageText,
  normalizePdfText,
  resolveCaretOnPage,
  unrotateRect,
  type PageLayout,
  type RawPositionedRun,
} from "../packages/core/src/index.ts";
import { PageRegistry } from "../packages/core/src/registry.ts";

test("XY-Cut recovers 2-column reading order even from interleaved PDF streams", () => {
  // Simulate a PDF stream that emits row 1 left, row 1 right, row 2 left, row 2 right...
  // plus a full-width abstract above the two columns.
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "Full width title and abstract text", rect: { x: 0.1, y: 0.08, width: 0.8, height: 0.02 } },
    // Interleaved left & right columns
    { itemIndex: 1, text: "Left column line one", rect: { x: 0.08, y: 0.2, width: 0.36, height: 0.018 } },
    { itemIndex: 2, text: "Right column line one", rect: { x: 0.56, y: 0.2, width: 0.36, height: 0.018 } },
    { itemIndex: 3, text: "Left column line two", rect: { x: 0.08, y: 0.23, width: 0.36, height: 0.018 } },
    { itemIndex: 4, text: "Right column line two", rect: { x: 0.56, y: 0.23, width: 0.36, height: 0.018 } },
    { itemIndex: 5, text: "Left column line three", rect: { x: 0.08, y: 0.26, width: 0.36, height: 0.018 } },
    { itemIndex: 6, text: "Right column line three", rect: { x: 0.56, y: 0.26, width: 0.36, height: 0.018 } },
    { itemIndex: 7, text: "Left column short.", rect: { x: 0.08, y: 0.29, width: 0.18, height: 0.018 } },
    { itemIndex: 8, text: "Right column line four", rect: { x: 0.56, y: 0.29, width: 0.36, height: 0.018 } },
  ];

  const layout = buildPageLayout(1, raw);
  const order = layout.runs.map((r) => r.text);

  assert.deepEqual(order, [
    "Full width title and abstract text",
    "Left column line one",
    "Left column line two",
    "Left column line three",
    "Left column short.",
    "Right column line one",
    "Right column line two",
    "Right column line three",
    "Right column line four",
  ]);

  // Dragging into the whitespace to the right of "Left column short." (still left of gutter midpoint 0.50)
  // MUST stay locked in Column 1, never jumping into Column 2!
  const leftBlockId = layout.runs[1].blockId;
  const hit = resolveCaretOnPage(layout, { x: 0.45, y: 0.299 }, { preferredBlockId: leftBlockId });
  assert.ok(hit);
  assert.equal(layout.runs[hit.caret.runIndex].text, "Left column short.");
  assert.equal(hit.caret.offset, "Left column short.".length);
});

test("Spanning-band XY-Cut splits 2-column body even with tight abstract gap and bottom footer", () => {
  const raw: RawPositionedRun[] = [
    // Abstract right above columns with a tiny vertical gap (only 0.008)
    { itemIndex: 0, text: "Abstract spanning across the entire width of the page.", rect: { x: 0.1, y: 0.14, width: 0.8, height: 0.016 } },
    { itemIndex: 1, text: "Second line of spanning abstract.", rect: { x: 0.1, y: 0.16, width: 0.72, height: 0.016 } },
    // Columns start immediately below at y=0.184
    { itemIndex: 2, text: "Col1 row1 text", rect: { x: 0.08, y: 0.184, width: 0.37, height: 0.015 } },
    { itemIndex: 3, text: "Col2 row1 text", rect: { x: 0.55, y: 0.184, width: 0.37, height: 0.015 } },
    { itemIndex: 4, text: "Col1 row2 text", rect: { x: 0.08, y: 0.205, width: 0.37, height: 0.015 } },
    { itemIndex: 5, text: "Col2 row2 text", rect: { x: 0.55, y: 0.205, width: 0.37, height: 0.015 } },
    { itemIndex: 6, text: "Col1 row3 text", rect: { x: 0.08, y: 0.226, width: 0.37, height: 0.015 } },
    { itemIndex: 7, text: "Col2 row3 text", rect: { x: 0.55, y: 0.226, width: 0.37, height: 0.015 } },
    { itemIndex: 8, text: "Col1 row4 text", rect: { x: 0.08, y: 0.247, width: 0.20, height: 0.015 } },
    { itemIndex: 9, text: "Col2 row4 text", rect: { x: 0.55, y: 0.247, width: 0.37, height: 0.015 } },
    // Full-width footer at bottom
    { itemIndex: 10, text: "Page 1 — Full width footer spanning both columns", rect: { x: 0.15, y: 0.92, width: 0.7, height: 0.012 } },
  ];

  const layout = buildPageLayout(1, raw);
  const texts = layout.runs.map((r) => r.text);
  assert.deepEqual(texts, [
    "Abstract spanning across the entire width of the page.",
    "Second line of spanning abstract.",
    "Col1 row1 text",
    "Col1 row2 text",
    "Col1 row3 text",
    "Col1 row4 text",
    "Col2 row1 text",
    "Col2 row2 text",
    "Col2 row3 text",
    "Col2 row4 text",
    "Page 1 — Full width footer spanning both columns",
  ]);
});

test("Cross-span word stitching handles kerned LaTeX words and Czech accents", () => {
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "Kubický", rect: { x: 0.1, y: 0.2, width: 0.09, height: 0.02 } },
    // Word "splinu" split into 3 kerned spans with zero gap
    { itemIndex: 1, text: "spl", rect: { x: 0.21, y: 0.2, width: 0.03, height: 0.02 } },
    { itemIndex: 2, text: "i", rect: { x: 0.24, y: 0.2, width: 0.01, height: 0.02 } },
    { itemIndex: 3, text: "nu", rect: { x: 0.25, y: 0.2, width: 0.025, height: 0.02 } },
    { itemIndex: 4, text: "řeší", rect: { x: 0.295, y: 0.2, width: 0.05, height: 0.02 } },
  ];

  const layout = buildPageLayout(1, raw);
  // Click in the middle of the "i" span
  const caret = { page: 1, runIndex: 2, offset: 0, itemIndex: 2 };
  const word = expandCaretToWord(layout, caret);
  const extracted = extractSliceText(layout, word.start.runIndex, word.start.offset, word.end.runIndex, word.end.offset);
  assert.equal(extracted.text, "splinu");

  const line = expandCaretToLine(layout, caret);
  const lineText = extractSliceText(layout, line.start.runIndex, line.start.offset, line.end.runIndex, line.end.offset);
  assert.equal(lineText.text, "Kubický splinu řeší");

  const block = expandCaretToBlock(layout, caret);
  assert.equal(block.start.runIndex, 0);
  assert.equal(block.end.runIndex, 4);
});

test("Diagonal watermarks are isolated and never hijack prose drags", () => {
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "CONFIDENTIAL", rect: { x: 0.12, y: 0.3, width: 0.75, height: 0.18 }, angle: 325 },
    { itemIndex: 1, text: "Normal prose line over watermark.", rect: { x: 0.1, y: 0.35, width: 0.5, height: 0.018 } },
    { itemIndex: 2, text: "Second line of normal prose.", rect: { x: 0.1, y: 0.38, width: 0.45, height: 0.018 } },
  ];

  const layout = buildPageLayout(1, raw);
  const wm = layout.runs.find((r) => r.text === "CONFIDENTIAL");
  assert.ok(wm?.isWatermark, "giant diagonal text should be flagged as watermark");

  // Pointer directly in whitespace over watermark box still snaps to prose, not watermark
  const hit = resolveCaretOnPage(layout, { x: 0.72, y: 0.36 });
  assert.ok(hit);
  assert.equal(layout.runs[hit.caret.runIndex].text, "Normal prose line over watermark.");
});

test("Wide LaTeX fractions merge cleanly across vector fraction bar without covering unselected obstacles", () => {
  // Numerator and denominator wider than 3*em (e.g. 120px wide on 600px page) separated by fraction bar gap
  const numerator = { x: 0.3, y: 0.4, width: 0.22, height: 0.018 };
  const denominator = { x: 0.31, y: 0.428, width: 0.2, height: 0.018 };

  const grouped = groupHighlightRects([numerator, denominator], { width: 600, height: 800 }, []);
  assert.equal(grouped.length, 1, "wide centered fraction should unify into 1 equation highlight box");
  assert.ok(grouped[0].height >= 0.045);

  // If an unselected obstacle lies right between two boxes, they must NOT merge over it
  const obstacle = { x: 0.35, y: 0.419, width: 0.1, height: 0.008 };
  const guarded = groupHighlightRects([numerator, denominator], { width: 600, height: 800 }, [obstacle]);
  assert.equal(guarded.length, 2, "must never merge across an unselected obstacle");
});

test("Highlight silhouette handles touching/degenerate boxes without emitting NaN", () => {
  const rects = [
    { x: 0.1, y: 0.2, width: 0.6, height: 0.02 },
    { x: 0.1, y: 0.220001, width: 0.6, height: 0.02 },
    { x: 0.7, y: 0.24, width: 0.0001, height: 0.02 },
  ];
  const shape = buildHighlightSilhouette(rects, { width: 612, height: 792, scale: 1 });
  assert.ok(shape.path.length > 0);
  assert.equal(shape.path.includes("NaN"), false, "SVG path must never contain NaN");
  assert.equal(shape.path.includes("Infinity"), false, "SVG path must never contain Infinity");
});

test("Clean text extraction normalizes ligatures, split accents, de-hyphenates wraps, and joins pages", () => {
  assert.equal(normalizePdfText("ef\uFB01cient work\uFB02ow v\u00B4yhody"), "efficient workflow výhody");

  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "Cubic inter-", rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.018 } },
    { itemIndex: 1, text: "polation works", rect: { x: 0.1, y: 0.222, width: 0.32, height: 0.018 } },
    { itemIndex: 2, text: "reliably.", rect: { x: 0.44, y: 0.222, width: 0.15, height: 0.018 } },
  ];
  const layout = buildPageLayout(1, raw);
  const { text } = extractSliceText(layout, 0, 0, 2, "reliably.".length);
  assert.equal(text, "Cubic interpolation works reliably.");

  const multi = joinMultiPageText(["End of page one contin-", "ues smoothly on page two.", "New paragraph on page three."]);
  assert.equal(multi, "End of page one continues smoothly on page two.\n\nNew paragraph on page three.");
  // A formula on its own line, as textglide/latex writes it, stays on its own line at a page break
  assert.equal(joinMultiPageText(["we get", "$$x = 1$$", "and so on"]), "we get\n\n$$x = 1$$\n\nand so on");
});

test("a hyphen after a single letter is a real one, so it stays when the line is rejoined", () => {
  const wrapped = (first: string, second: string) => {
    const layout = buildPageLayout(1, [first, second].map((text, i) => ({ itemIndex: i, text, rect: { x: 0.1, y: 0.2 + i * 0.022, width: 0.5, height: 0.018 } })));
    return extractSliceText(layout, 0, 0, 1, second.length).text;
  };
  // No typesetter breaks a word after its first letter
  assert.equal(wrapped("we report the p-", "value of the test"), "we report the p-value of the test");
  assert.equal(wrapped("clusters found by k-", "means on the data"), "clusters found by k-means on the data");
  assert.equal(wrapped("n-", "dimensional space"), "n-dimensional space");
  assert.equal(wrapped("a word like in-", "terpolation"), "a word like interpolation");
  assert.equal(joinMultiPageText(["we report the p-", "value"]), "we report the p-value");
  assert.equal(joinMultiPageText(["End of page one contin-", "ues here."], false), "End of page one contin- ues here.");
  // Nor does a hyphen that stays get a space after it
  assert.equal(wrapped("between 1990-", "1995 and"), "between 1990-1995 and");
  assert.equal(wrapped("the COVID-", "19 data"), "the COVID-19 data");
  assert.equal(wrapped("a non-", "Euclidean space"), "a non-Euclidean space");
  assert.equal(wrapped("a dash -", "like this"), "a dash - like this");
  // One that waits for a later word is no compound
  assert.equal(wrapped("the T-", "and D-optimality"), "the T- and D-optimality");
  assert.equal(wrapped("both pre-", "and post-training"), "both pre- and post-training");
});

test("a hyphen at the end of a line stays when the text shows elsewhere that it belongs to the word", () => {
  const lines = (...texts: string[]) => {
    const layout = buildPageLayout(1, texts.map((text, i) => ({ itemIndex: i, text, rect: { x: 0.1, y: 0.2 + i * 0.022, width: 0.5, height: 0.018 } })));
    return extractSliceText(layout, 0, 0, texts.length - 1, texts.at(-1)!.length).text;
  };
  // The same word stands in the middle of a line
  assert.match(lines("Entities may use third-party data.", "They also buy from third-", "party vendors."), /from third-party vendors/u);
  assert.match(lines("Third-party data is common, and third-", "party software too."), /and third-party software/u);
  // Both of its halves are words of the text
  assert.match(lines("The cost of a model that is effective", "is low, and cost-", "effective ways exist."), /and cost-effective ways/u);
  // A word that was broken is written without it elsewhere, or its halves are no words
  assert.match(lines("We learn that learning helps, and that learn-", "ing is slow."), /that learning is slow/u);
  assert.match(lines("The input is put in", "a table, and the in-", "put is read."), /the input is read/u);
  assert.match(lines("It was made to be a cause, be-", "cause Mary asked for a sum-", "mary of it."), /because Mary asked for a summary of it/u);
  assert.match(lines("They follow what they were leav-", "ing, and the follow-", "ing part."), /leaving, and the following part/u);
  // One letter or a capital before the hyphen is no broken word, whatever else stands there
  assert.match(lines("The k-", "means algorithm (KMeans) works."), /The k-means algorithm/u);
  assert.match(lines("The DNA-", "based tests of DNAbased things."), /The DNA-based tests/u);
  assert.match(lines("The variable pvalue holds it. The p-", "value is small."), /The p-value is/u);
  // Unless the text has the whole word more than once: some programs do break after one letter
  assert.match(lines("The stack is full, so the stack grows, and the s-", "tack ends."), /the stack ends/u);
  // "Under" and the like begin many words that have no hyphen
  assert.match(lines("They stood under the tree, standing still.", "A better under-", "standing of it."), /better understanding of/u);
  assert.match(lines("The long-standing rule falls under this.", "A better under-", "standing of it."), /better understanding of/u);
  // Old TeX fonts draw the accent on its own. The word is broken all the same
  assert.match(lines("On voit que le r\u00B4e-", "sultat est bon."), /le résultat est/u);
  assert.equal(lines("po-", "\u02C7cet"), "po\u010Det");
  assert.equal(lines("Mu\u00A8-", "ller"), "M\u00FCller");
  assert.equal(lines("Mu\u00A8- ", "ller"), "M\u00FCller");
  // The page itself always counts, also when it is not among the pages that were read
  const alone = buildPageLayout(9, ["Some third-party data.", "They buy from third-", "party vendors."].map((text, i) => ({ itemIndex: i, text, rect: { x: 0.1, y: 0.2 + i * 0.022, width: 0.5, height: 0.018 } })));
  assert.match(extractSliceText(alone, 0, 0, 2, 14, { pages: [] }).text, /from third-party/u);
  // A page that is added to the same list counts from then on
  const [one, two, three] = [["They buy from third-", "party vendors."], ["Nothing here."], ["Some third-party data."]].map((texts, p) => buildPageLayout(p + 1, texts.map((text, i) => ({ itemIndex: i, text, rect: { x: 0.1, y: 0.2 + i * 0.022, width: 0.5, height: 0.018 } }))));
  const pages = [one, two];
  const read = () => extractSliceText(one, 0, 0, 1, 14, { pages }).text;
  assert.match(read(), /from thirdparty/u);
  pages.push(three);
  assert.match(read(), /from third-party/u);
  // The halves at the ends of lines are no evidence, they may be broken as well
  assert.match(lines("the com-", "pile step and the com-", "pile time"), /the compile step and the compile time/u);
});

test("a compound that the text has only once keeps its hyphen when one of its halves hardly ever stands in a solid word", () => {
  const lines = (...texts: string[]) => {
    const layout = buildPageLayout(1, texts.map((text, i) => ({ itemIndex: i, text, rect: { x: 0.1, y: 0.2 + i * 0.022, width: 0.5, height: 0.018 } })));
    return extractSliceText(layout, 0, 0, texts.length - 1, texts.at(-1)!.length).text;
  };
  for (const word of ["sampling-based", "non-blocking", "self-defeating", "second-order", "two-character", "low-level", "user-supplied", "so-called", "space-separated", "Non-zero", "fixed-size", "medium-sized", "two-sided", "fully-connected"]) {
    const [first, second] = word.split("-");
    assert.equal(lines(`It is a ${first}-`, `${second} thing.`), `It is a ${word} thing.`);
  }
  // These begin or end words that have none
  for (const [first, second] of [["cor", "related"], ["inter", "dependent"], ["in", "dependent"], ["multi", "dimensional"], ["second", "ary"], ["non", "sense"], ["non", "sensical"], ["four", "some"], ["six", "ties"], ["single", "tons"], ["non", "plussed"], ["empha", "size"], ["synthe", "sized"], ["sub", "sided"], ["self", "less"], ["self", "ishness"], ["decor", "related"], ["autocor", "related"], ["non", "chalant"], ["double", "ment"], ["dis", "order"], ["ar", "range"], ["well", "ness"], ["seven", "teen"], ["cataly", "zed"], ["family", "ties"]]) {
    assert.equal(lines(`It is a ${first}-`, `${second} thing.`), `It is a ${first}${second} thing.`);
  }
  // And what the text says counts for more
  assert.equal(lines("A nonlinear map is a non-", "linear thing."), "A nonlinear map is a nonlinear thing.");
});

test("copying a whole document takes time in step with its pages, however many hyphens they have", () => {
  const letter = (n: number) => "abcdefghijklmnopqrstuvwxyz"[n % 26];
  const make = (count: number, first: number, textOf: (page: number, line: number) => string) =>
    Array.from({ length: count }, (_, p) => buildPageLayout(p + first, Array.from({ length: 40 }, (_, i) => ({ itemIndex: i, text: textOf(p, i), rect: { x: 0.1, y: 0.05 + i * 0.022, width: 0.5, height: 0.018 } }))));
  const timeOf = (copies: PageLayout[], pages: PageLayout[]) => {
    const from = process.cpuUsage();
    joinMultiPageText(copies.map((layout) => extractSliceText(layout, 0, 0, 39, layout.runs[39].text.length, { pages }).text), { pages });
    const { user, system } = process.cpuUsage(from);
    return user + system;
  };
  const copied = (count: number) => {
    const pages = make(count, 1, (p) => `went on as page${letter(p % 10)}word-`);
    return timeOf(pages, pages);
  };
  copied(20);
  // Five times the pages. In step with their square it would be twenty-five times the time
  assert.ok([1, 2, 3].some(() => copied(500) / copied(100) < 11));
  // A selection that was kept can be read when other pages have taken the place of its own
  const others = (count: number) => {
    const words = (p: number, i: number) => Array.from({ length: 8 }, (_, k) => letter(p) + letter(i) + letter(k * 7 + i) + letter(p + k)).join(" ");
    return timeOf(make(count, 1, (p) => `went on as page${letter(p % 10)}word-`), make(count, count + 1, words));
  };
  assert.ok([1, 2, 3].some(() => others(500) / others(100) < 11));
});

test("the pages that were asked about a hyphen are not kept", async () => {
  const make = (n: number, texts: string[]) => buildPageLayout(n, texts.map((text, itemIndex) => ({ text, itemIndex, rect: { x: 0.1, y: 0.2 + itemIndex * 0.022, width: 0.6, height: 0.018 } })));
  const first = make(1, ["They buy from third-", "party vendors."]);
  const refs = (() => {
    const pages = [first, ...Array.from({ length: 40 }, (_, i) => make(i + 2, ["Some third-party data."]))];
    assert.match(extractSliceText(first, 0, 0, 1, 14, { pages }).text, /third-party/u);
    return pages.slice(1).map((layout) => new WeakRef(layout));
  })();
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  for (let i = 0; i < 8; i++) {
    await new Promise(setImmediate);
    gc();
  }
  assert.equal(refs.filter((ref) => ref.deref()).length, 0);
  assert.equal(first.page, 1);
});

test("computePageHighlightRects respects partial endpoint runs as unselected obstacles", () => {
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "Unselected prefix selected tail", rect: { x: 0.1, y: 0.2, width: 0.6, height: 0.02 } },
    { itemIndex: 1, text: "Full second line selected here", rect: { x: 0.1, y: 0.225, width: 0.6, height: 0.02 } },
  ];
  const layout = buildPageLayout(1, raw);
  const startOffset = "Unselected prefix ".length;
  const rects = computePageHighlightRects(layout, 0, startOffset, 1, raw[1].text.length, { width: 600, height: 800 });

  // Line 1 is partially selected on the right half; Line 2 is full width -> must remain 2 stepped rects, not 1 slab!
  assert.equal(rects.length, 2);
  assert.ok(rects[0].x > rects[1].x + 0.15, "first line highlight must stay stepped past unselected prefix");
});

test("P0-1: 2-column layout with figures in both columns keeps L1, L2, R1, R2 reading order", () => {
  // Left column split into L1 (0.08..0.40) and L2 (0.60..0.90); Right column split into R1 (0.08..0.28) and R2 (0.42..0.90)
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "L1a", rect: { x: 0.08, y: 0.1, width: 0.36, height: 0.016 } },
    { itemIndex: 1, text: "L1b", rect: { x: 0.08, y: 0.14, width: 0.36, height: 0.016 } },
    { itemIndex: 2, text: "L1c", rect: { x: 0.08, y: 0.38, width: 0.36, height: 0.016 } },
    { itemIndex: 3, text: "L2a", rect: { x: 0.08, y: 0.62, width: 0.36, height: 0.016 } },
    { itemIndex: 4, text: "L2b", rect: { x: 0.08, y: 0.66, width: 0.36, height: 0.016 } },
    { itemIndex: 5, text: "L2c", rect: { x: 0.08, y: 0.88, width: 0.36, height: 0.016 } },
    { itemIndex: 6, text: "R1a", rect: { x: 0.56, y: 0.1, width: 0.36, height: 0.016 } },
    { itemIndex: 7, text: "R1b", rect: { x: 0.56, y: 0.14, width: 0.36, height: 0.016 } },
    { itemIndex: 8, text: "R1c", rect: { x: 0.56, y: 0.26, width: 0.36, height: 0.016 } },
    { itemIndex: 9, text: "R2a", rect: { x: 0.56, y: 0.44, width: 0.36, height: 0.016 } },
    { itemIndex: 10, text: "R2b", rect: { x: 0.56, y: 0.48, width: 0.36, height: 0.016 } },
    { itemIndex: 11, text: "R2c", rect: { x: 0.56, y: 0.88, width: 0.36, height: 0.016 } },
  ];
  const layout = buildPageLayout(1, raw);
  assert.deepEqual(
    layout.runs.map((r) => r.text),
    ["L1a", "L1b", "L1c", "L2a", "L2b", "L2c", "R1a", "R1b", "R1c", "R2a", "R2b", "R2c"],
  );
});

test("P0-2: double-click at end of mid-line span & comma-glued words selects exact single word", () => {
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "official,", rect: { x: 0.1, y: 0.2, width: 0.09, height: 0.018 } },
    { itemIndex: 1, text: "efficient,", rect: { x: 0.191, y: 0.2, width: 0.09, height: 0.018 } },
    { itemIndex: 2, text: "workflow", rect: { x: 0.282, y: 0.2, width: 0.09, height: 0.018 } },
    { itemIndex: 3, text: "tailword", rect: { x: 0.42, y: 0.2, width: 0.09, height: 0.018 } },
  ];
  const layout = buildPageLayout(1, raw);

  // Clicking at offset === text.length of span 1 ("efficient,") must NOT jump to "tailword"!
  const w1 = expandCaretToWord(layout, { page: 1, runIndex: 1, offset: 5, itemIndex: 1 });
  const t1 = extractSliceText(layout, w1.start.runIndex, w1.start.offset, w1.end.runIndex, w1.end.offset).text;
  assert.equal(t1, "efficient");

  // Clicking at the right edge of span 2 ("workflow") selects "workflow", never "tailword"
  const w2 = expandCaretToWord(layout, { page: 1, runIndex: 2, offset: "workflow".length, itemIndex: 2 });
  const t2 = extractSliceText(layout, w2.start.runIndex, w2.start.offset, w2.end.runIndex, w2.end.offset).text;
  assert.equal(t2, "workflow");
});

test("P0-3: rotated 90° and 180° pages preserve forward reading order via unrotation", () => {
  // Screen-space boxes of a 180°-rotated page (line 1 is at bottom-right in screen space!)
  const screen180: RawPositionedRun[] = [
    { itemIndex: 0, text: "First line", rect: unrotateRect({ x: 0.5, y: 0.8, width: 0.4, height: 0.02 }, 180) },
    { itemIndex: 1, text: "Second line", rect: unrotateRect({ x: 0.5, y: 0.76, width: 0.4, height: 0.02 }, 180) },
  ];
  const layout180 = buildPageLayout(1, screen180, undefined, { mainRotation: 180 });
  assert.deepEqual(
    layout180.runs.map((r) => r.text),
    ["First line", "Second line"],
  );
});

test("P1-1: TeX OT1 Czech split accents combine with following letter & dotless ı", () => {
  assert.equal(normalizePdfText("po\u02C7cet"), "počet");
  assert.equal(normalizePdfText("m\u00B4\u0131sto"), "místo");
  assert.equal(normalizePdfText("ef\uFB01cient"), "efficient");
});

test("P1-2 & P1-5: arXiv left-margin stamp is excluded and column continuations join cleanly", () => {
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "arXiv:2401.12345v1 [cs.CL]", rect: { x: 0.02, y: 0.2, width: 0.015, height: 0.4 }, angle: 270 },
    { itemIndex: 1, text: "Left col line one", rect: { x: 0.1, y: 0.15, width: 0.35, height: 0.016 } },
    { itemIndex: 2, text: "Left col line two", rect: { x: 0.1, y: 0.18, width: 0.35, height: 0.016 } },
    { itemIndex: 3, text: "Left col inter-", rect: { x: 0.1, y: 0.21, width: 0.35, height: 0.016 } },
    { itemIndex: 4, text: "polation continues", rect: { x: 0.55, y: 0.15, width: 0.35, height: 0.016 } },
    { itemIndex: 5, text: "Right col line two", rect: { x: 0.55, y: 0.18, width: 0.35, height: 0.016 } },
    { itemIndex: 6, text: "Right col line three.", rect: { x: 0.55, y: 0.21, width: 0.35, height: 0.016 } },
  ];
  const layout = buildPageLayout(1, raw);
  const stamp = layout.runs.find((r) => r.text.startsWith("arXiv"));
  assert.ok(stamp?.isWatermark, "arXiv margin stamp should be excluded as watermark/marginal");

  const { text } = extractSliceText(layout, 0, 0, 5, "Right col line three.".length);
  assert.ok(!text.includes("arXiv"), "margin stamp must not leak into body copy");
  assert.ok(text.includes("interpolation continues"), "hyphenated column continuation must rejoin cleanly");
});

test("P0-6: dense 5,000-span page layout + highlight grouping + silhouette runs fast", () => {
  const raw: RawPositionedRun[] = [];
  let idx = 0;
  for (let row = 0; row < 100; row++) {
    for (let col = 0; col < 50; col++) {
      raw.push({
        itemIndex: idx++,
        text: "x",
        rect: { x: 0.05 + col * 0.018, y: 0.05 + row * 0.009, width: 0.015, height: 0.007 },
      });
    }
  }
  // Best of five: a busy machine slows single runs, a slower algorithm slows all of them
  let elapsed = Infinity;
  for (let attempt = 0; attempt < 5; attempt++) {
    const t0 = performance.now();
    const layout = buildPageLayout(1, raw);
    const rects = computePageHighlightRects(layout, 0, 0, 499, 1, { width: 612, height: 792 });
    const shape = buildHighlightSilhouette(rects, { width: 612, height: 792, scale: 1 });
    elapsed = Math.min(elapsed, performance.now() - t0);
    assert.ok(shape.path.length > 0);
  }
  assert.ok(elapsed < 250, `Dense 5,000-span benchmark took ${elapsed.toFixed(1)}ms (expected < 250ms)`);
});

test("Silhouette bridges normal section gaps into 1 contour/rail, but splits across large figure voids", () => {
  // Normal 14px section gap between paragraph and next heading -> 1 connected contour + 1 thin rail
  const normalGap = [
    { x: 0.1, y: 0.1, width: 0.4, height: 0.02 },
    { x: 0.1, y: 0.125, width: 0.4, height: 0.02 },
    // ~14px gap at 792px height (0.0177)
    { x: 0.1, y: 0.163, width: 0.35, height: 0.02 },
    { x: 0.1, y: 0.188, width: 0.4, height: 0.02 },
  ];
  const connected = buildHighlightSilhouette(normalGap, { width: 612, height: 792, scale: 1 });
  assert.equal((connected.path.match(/M /g) ?? []).length, 1, "normal section gap should merge into 1 contour");
  assert.equal(connected.markers.length, 1, "normal section gap should have 1 continuous left rail");

  // Large 120px figure void between two paragraphs -> 2 separate contours + 2 separate rails
  const largeVoid = [
    { x: 0.1, y: 0.1, width: 0.4, height: 0.02 },
    { x: 0.1, y: 0.125, width: 0.4, height: 0.02 },
    // ~120px gap (0.15)
    { x: 0.1, y: 0.3, width: 0.4, height: 0.02 },
    { x: 0.1, y: 0.325, width: 0.4, height: 0.02 },
  ];
  const separated = buildHighlightSilhouette(largeVoid, { width: 612, height: 792, scale: 1 });
  assert.equal((separated.path.match(/M /g) ?? []).length, 2, "large figure void must stay 2 separate contours");
  assert.equal(separated.markers.length, 2, "large figure void must not draw a rail across the empty figure");

  // Narrow protruding integral subscript (~14px wide) 20px above a heading (whose main equation is 35px above)
  // must NOT draw a skinny vertical leg!
  const integralStilt = [
    { x: 0.25, y: 0.2, width: 0.5, height: 0.02 },
    { x: 0.35, y: 0.22, width: 0.022, height: 0.018 }, // skinny subscript "a" sticking down under integral
    { x: 0.1, y: 0.266, width: 0.7, height: 0.02 }, // heading below (~20px below subscript, ~35px below main eq)
  ];
  const noStilt = buildHighlightSilhouette(integralStilt, { width: 612, height: 792, scale: 1 });
  assert.equal((noStilt.path.match(/M /g) ?? []).length, 2, "skinny integral subscript must not bridge down as a vertical leg");
});

test("Codex P1-1 & Opus P1-3: chapter headings, tall integrals, and diagram labels are NOT flagged as watermarks", () => {
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "Body line one", rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.016 } },
    { itemIndex: 1, text: "Architecture", rect: { x: 0.2, y: 0.3, width: 0.5, height: 0.08 } },
    { itemIndex: 2, text: "∫", rect: { x: 0.2, y: 0.45, width: 0.02, height: 0.075 } },
    { itemIndex: 3, text: "Diagram Label", rect: { x: 0.3, y: 0.6, width: 0.25, height: 0.02 }, angle: 20 },
    { itemIndex: 4, text: "Body line two", rect: { x: 0.1, y: 0.9, width: 0.3, height: 0.016 } },
  ];
  const layout = buildPageLayout(1, raw);
  assert.deepEqual(
    layout.runs.filter((r) => r.isBackground).map((r) => r.text),
    [],
  );
});

test("Codex P1-2: fragmented multi-span spanning heading still lets 2-column XY-Cut split cleanly", () => {
  const raw: RawPositionedRun[] = [
    // Fragmented heading crossing the center gutter (x=0.50) in tiny word spans
    { itemIndex: 0, text: "A", rect: { x: 0.18, y: 0.08, width: 0.04, height: 0.022 } },
    { itemIndex: 1, text: "Fragmented", rect: { x: 0.24, y: 0.08, width: 0.14, height: 0.022 } },
    { itemIndex: 2, text: "Multi-Span", rect: { x: 0.40, y: 0.08, width: 0.14, height: 0.022 } },
    { itemIndex: 3, text: "Paper", rect: { x: 0.56, y: 0.08, width: 0.09, height: 0.022 } },
    { itemIndex: 4, text: "Title", rect: { x: 0.67, y: 0.08, width: 0.09, height: 0.022 } },
    // Interleaved 2-column body
    { itemIndex: 5, text: "L0", rect: { x: 0.08, y: 0.15, width: 0.36, height: 0.016 } },
    { itemIndex: 6, text: "R0", rect: { x: 0.56, y: 0.15, width: 0.36, height: 0.016 } },
    { itemIndex: 7, text: "L1", rect: { x: 0.08, y: 0.18, width: 0.36, height: 0.016 } },
    { itemIndex: 8, text: "R1", rect: { x: 0.56, y: 0.18, width: 0.36, height: 0.016 } },
    { itemIndex: 9, text: "L2", rect: { x: 0.08, y: 0.21, width: 0.36, height: 0.016 } },
    { itemIndex: 10, text: "R2", rect: { x: 0.56, y: 0.21, width: 0.36, height: 0.016 } },
  ];
  const layout = buildPageLayout(1, raw);
  const bodyOrder = layout.runs.slice(5).map((r) => r.text);
  assert.deepEqual(bodyOrder, ["L0", "L1", "L2", "R0", "R1", "R2"]);
});

test("Codex P1-3: tall matrix delimiter keeps 3 matrix rows in row-major order", () => {
  const raw: RawPositionedRun[] = [
    { itemIndex: 0, text: "(", rect: { x: 0.28, y: 0.3, width: 0.015, height: 0.075 } },
    { itemIndex: 1, text: "1", rect: { x: 0.31, y: 0.302, width: 0.015, height: 0.016 } },
    { itemIndex: 2, text: "2", rect: { x: 0.36, y: 0.302, width: 0.015, height: 0.016 } },
    { itemIndex: 3, text: "3", rect: { x: 0.31, y: 0.33, width: 0.015, height: 0.016 } },
    { itemIndex: 4, text: "4", rect: { x: 0.36, y: 0.33, width: 0.015, height: 0.016 } },
    { itemIndex: 5, text: "5", rect: { x: 0.31, y: 0.358, width: 0.015, height: 0.016 } },
    { itemIndex: 6, text: "6", rect: { x: 0.36, y: 0.358, width: 0.015, height: 0.016 } },
  ];
  const layout = buildPageLayout(1, raw);
  assert.equal(layout.lines.length, 3, "tall delimiter must NOT collapse 3 matrix rows into 1 line");
  const digits = layout.runs.map((r) => r.text).filter((t) => /\d/.test(t));
  assert.deepEqual(digits, ["1", "2", "3", "4", "5", "6"]);
});

test("Codex P1-4 & Opus P1-2: silhouette respects obstacles and never bridges past a short paragraph-end line", () => {
  const boxes = [
    { x: 0.1, y: 0.1, width: 0.5, height: 0.016 },
    { x: 0.1, y: 0.14, width: 0.5, height: 0.016 },
  ];
  const obstacleBetween = [{ x: 0.15, y: 0.12, width: 0.3, height: 0.014 }];
  const guarded = buildHighlightSilhouette(boxes, { width: 612, height: 792, scale: 1 }, obstacleBetween);
  assert.equal((guarded.path.match(/M /g) ?? []).length, 2, "silhouette must NEVER bridge across an unselected obstacle");

  // Short paragraph-ending line (x: 0.1..0.25) between two full-width lines (x: 0.1..0.7)
  // Line 1 must bridge ONLY to Line 2 (0.1..0.25), NOT jump over Line 2 to fill the empty space above Line 3 (0.25..0.7)!
  const steppedPara = [
    { x: 0.1, y: 0.2, width: 0.6, height: 0.015 },
    { x: 0.1, y: 0.22, width: 0.15, height: 0.015 },
    { x: 0.1, y: 0.24, width: 0.6, height: 0.015 },
  ];
  const shape = buildHighlightSilhouette(steppedPara, { width: 612, height: 792, scale: 1 });
  // A 4-corner slab has 4 Q commands; a stepped contour around the short middle line has 8 corners!
  assert.ok((shape.path.match(/Q /g) ?? []).length >= 8, "short paragraph end must remain stepped");
});

test("Codex P2-15, P2-16, P1-12, P2-14 & Opus P2: punctuation double-click, numeric comma, apostrophe, RTL, utf16Ranges & paragraphs", () => {
  // Clicking right half of 'o' in "hello," selects "hello", never ","
  const wordLayout = buildPageLayout(1, [{ itemIndex: 0, text: "hello,", rect: { x: 0.1, y: 0.2, width: 0.06, height: 0.018 } }]);
  const caret = caretInRun(1, wordLayout.runs[0], { x: 0.148, y: 0.209 });
  const w = expandCaretToWord(wordLayout, caret);
  assert.equal(extractSliceText(wordLayout, w.start.runIndex, w.start.offset, w.end.runIndex, w.end.offset).text, "hello");

  // Numeric comma stays "1,000" & English acute-apostrophe stays "it's"
  const numLayout = buildPageLayout(1, [
    { itemIndex: 0, text: "1,", rect: { x: 0.1, y: 0.2, width: 0.02, height: 0.018 } },
    { itemIndex: 1, text: "000", rect: { x: 0.12, y: 0.2, width: 0.03, height: 0.018 } },
  ]);
  assert.equal(extractSliceText(numLayout, 0, 0, 1, 3).text, "1,000");
  assert.equal(normalizePdfText("it\u00B4s working"), "it's working");

  // Exact utf16Ranges[] on interleaved 2-column stream never covers unselected right-column items
  const items = [
    { str: "L0", hasEOL: true },
    { str: "R0", hasEOL: true },
    { str: "L1", hasEOL: true },
    { str: "R1", hasEOL: true },
    { str: "L2", hasEOL: true },
    { str: "R2", hasEOL: true },
  ];
  const colLayout = buildPageLayout(
    1,
    [
      { itemIndex: 0, text: "L0", rect: { x: 0.08, y: 0.1, width: 0.35, height: 0.016 } },
      { itemIndex: 1, text: "R0", rect: { x: 0.56, y: 0.1, width: 0.35, height: 0.016 } },
      { itemIndex: 2, text: "L1", rect: { x: 0.08, y: 0.13, width: 0.35, height: 0.016 } },
      { itemIndex: 3, text: "R1", rect: { x: 0.56, y: 0.13, width: 0.35, height: 0.016 } },
      { itemIndex: 4, text: "L2", rect: { x: 0.08, y: 0.16, width: 0.35, height: 0.016 } },
      { itemIndex: 5, text: "R2", rect: { x: 0.56, y: 0.16, width: 0.35, height: 0.016 } },
    ],
    items,
  );
  const { ranges } = computeUtf16Ranges(colLayout, 0, 0, 2, 2);
  assert.equal(ranges.length, 3, "interleaved column selection must return 3 disjoint exact UTF-16 ranges");

  // Quad-click paragraph expansion selects only paragraph 1 (not whole column!)
  const paraLayout = buildPageLayout(1, [
    { itemIndex: 0, text: "Para one line one.", rect: { x: 0.1, y: 0.1, width: 0.4, height: 0.016 } },
    { itemIndex: 1, text: "Para one line two.", rect: { x: 0.1, y: 0.122, width: 0.4, height: 0.016 } },
    { itemIndex: 2, text: "Para two line one.", rect: { x: 0.1, y: 0.18, width: 0.4, height: 0.016 } },
  ]);
  const para = expandCaretToParagraph(paraLayout, { page: 1, runIndex: 0, offset: 2, itemIndex: 0 });
  assert.equal(para.start.runIndex, 0);
  assert.equal(para.end.runIndex, 1);
});

test("Codex P2-19: full 5,000-span selection (all 5,000 spans!) groups and builds silhouette fast", () => {
  const raw: RawPositionedRun[] = [];
  let idx = 0;
  for (let row = 0; row < 100; row++) {
    for (let col = 0; col < 50; col++) {
      raw.push({
        itemIndex: idx++,
        text: "x",
        rect: { x: 0.05 + col * 0.018, y: 0.05 + row * 0.009, width: 0.015, height: 0.007 },
      });
    }
  }
  const layout = buildPageLayout(1, raw);
  // The best of three, so that a busy computer doesn't count
  const elapsed = Math.min(...[1, 2, 3].map(() => {
    const t0 = performance.now();
    const rects = computePageHighlightRects(layout, 0, 0, 4999, 1, { width: 612, height: 792 });
    const shape = buildHighlightSilhouette(rects, { width: 612, height: 792, scale: 1 });
    assert.ok(shape.path.length > 0);
    return performance.now() - t0;
  }));
  assert.ok(elapsed < 80, `Full 5,000-span selection took ${elapsed.toFixed(1)}ms (expected < 80ms)`);
});

test("Codex sign-off: split-span caret remap preserves suffix, and headless 90° rotated layout matches itemIndex parity", () => {
  // 1. Split-span caret remap (e.g. search highlight splits "hello world" into "hello " + "world" under itemIndex 0)
  const splitLayout = buildPageLayout(1, [
    { itemIndex: 0, sourceOffset: 0, text: "hello ", rect: { x: 0.1, y: 0.2, width: 0.08, height: 0.018 } },
    { itemIndex: 0, sourceOffset: 6, text: "world", rect: { x: 0.18, y: 0.2, width: 0.08, height: 0.018 } },
  ]);
  const reg = new PageRegistry({ maxCachedPages: 8, renderOverlay: false, marginMarkers: false });
  const suffixCaret = { page: 1, runIndex: 1, offset: 3, itemIndex: 0 };
  const remapped = reg.remapCaret(suffixCaret, splitLayout, splitLayout);
  assert.equal(remapped.runIndex, 1, "suffix caret must remap onto the second fragment, not fragment 0");
  assert.equal(remapped.offset, 3);

  // 2. Headless 90°-rotated page with marked-content entry preserves original itemIndex and forward reading order
  const tc = {
    items: [
      { type: "beginMarkedContent" },
      { str: "First line", hasEOL: true, transform: [12, 0, 0, 12, 72, 700], width: 100, height: 12 },
      { str: "Second line", hasEOL: true, transform: [12, 0, 0, 12, 72, 680], width: 110, height: 12 },
    ],
  };
  // Standard PDF.js 90° clockwise viewport transform for 612x792 page -> viewport 792x612: [0, 1, 1, 0, 0, 0]
  const layout90 = buildPageLayoutFromTextContent(1, tc, {
    width: 792,
    height: 612,
    rotation: 90,
    transform: [0, 1, 1, 0, 0, 0],
  });
  assert.deepEqual(
    layout90.runs.map((r) => r.text),
    ["First line", "Second line"],
  );
  assert.equal(layout90.runs[0].itemIndex, 1, "marked-content entry at index 0 must keep First line at itemIndex 1");
});

test("line-transition stability: moving to a second line never shifts prior lines, corner radii, or left rail", () => {
  const page = { width: 1000, height: 1000, scale: 1, lineEm: 14 };
  const heading = { x: 0.1, y: 0.1, width: 0.5, height: 0.022 };
  const eq = { x: 0.25, y: 0.14, width: 0.5, height: 0.046 };
  const line1 = { x: 0.1, y: 0.2, width: 0.8, height: 0.015 };
  const line2 = { x: 0.1, y: 0.222, width: 0.35, height: 0.015 };

  // 1. Heading + tall equation + 1 line vs + 2 lines -> left rail X and top-edge path prefix must not move at all
  const before = buildHighlightSilhouette([heading, eq, line1], page);
  const after = buildHighlightSilhouette([heading, eq, line1, line2], page);
  assert.equal(before.markers.length, 1);
  assert.equal(after.markers.length, 1);
  assert.equal(
    after.markers[0].x,
    before.markers[0].x,
    `Left rail jumped horizontally from ${before.markers[0].x} to ${after.markers[0].x}`,
  );
  assert.equal(
    after.markers[0].top,
    before.markers[0].top,
    `Left rail top shifted from ${before.markers[0].top} to ${after.markers[0].top}`,
  );

  // 2. Single line -> two lines must keep identical top-left and top-right rounded corner geometry
  const single = buildHighlightSilhouette([line1], page);
  const twoLines = buildHighlightSilhouette([line1, line2], page);
  // Extract first Q command (top-right corner) and opening M point (top edge after top-left radius)
  const firstSegment = (d: string) => d.split(" ").slice(0, 12).join(" ");
  assert.equal(
    firstSegment(twoLines.path),
    firstSegment(single.path),
    `Top-edge corner shifted when adding line 2:\n  1-line: ${firstSegment(single.path)}\n  2-line: ${firstSegment(twoLines.path)}`,
  );

  // 3. Caret resolution switches immediately when pointer enters line 2 without lagging on line 1
  const layout = buildPageLayout(1, [
    { itemIndex: 0, text: "First line text", rect: { x: 0.1, y: 0.2, width: 0.6, height: 0.016 } },
    { itemIndex: 1, text: "Second line text", rect: { x: 0.1, y: 0.224, width: 0.6, height: 0.016 } },
  ]);
  const line1Id = layout.runs[0].lineId;
  const line2Id = layout.runs[1].lineId;
  // Pointer just past the midpoint toward line 2 (in the gap above line 2's glyph box)
  const hit = resolveCaretOnPage(layout, { x: 0.15, y: 0.222 }, { previousLineId: line1Id });
  assert.ok(hit);
  assert.equal(
    layout.runs[hit.caret.runIndex].lineId,
    line2Id,
    "Pointer past midpoint toward line 2 should transition cleanly to line 2 instead of sticking to line 1",
  );
});
