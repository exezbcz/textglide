/**
 * Regressions found by running the core over a few hundred real PDFs (papers, slides, books, forms,
 * reports). Every page here is synthetic: only the geometry that caused the defect is kept.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHighlightSilhouette,
  buildPageLayoutFromTextContent,
  computePageHighlightGeometry,
  extractSliceText,
  groupHighlightRects,
  resolveCaretOnPage,
  type NormalizedRect,
  type PageLayout,
} from "../packages/core/src/index.ts";
import { letterStops } from "../packages/core/src/letters.ts";

type Item = {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
  dir: string;
  fontName: string;
};

/** One pdf.js text item: `x`, `y` is its baseline start in PDF points, y pointing up. */
function item(str: string, x: number, y: number, options: Partial<{ size: number; width: number; font: string; angle: number }> = {}): Item {
  const { size = 10, width = str.length * size * 0.5, font = "body", angle = 0 } = options;
  const cos = Math.cos((angle * Math.PI) / 180) * size;
  const sin = Math.sin((angle * Math.PI) / 180) * size;
  return { str, transform: [cos, sin, -sin, cos, x, y], width, height: size, hasEOL: false, dir: "ltr", fontName: font };
}

/** Metrics as pdf.js reports them for Computer Modern: text, symbols and the math extension font. */
const styles = {
  body: { ascent: 0.69, descent: -0.19 },
  cmsy: { ascent: 0.75, descent: -0.96 },
  cmex: { ascent: 0.04, descent: -0.6 },
};

const page = (items: Item[], size = { width: 612, height: 792 }, withStyles = true): PageLayout =>
  buildPageLayoutFromTextContent(1, withStyles ? { items, styles } : { items }, size);

const wholeText = (layout: PageLayout): string => {
  const last = layout.runs.length - 1;
  return extractSliceText(layout, 0, 0, last, layout.runs[last].text.length).text;
};

const selectAll = (layout: PageLayout, size: { width: number; height: number }) => {
  const last = layout.runs.length - 1;
  return computePageHighlightGeometry(layout, 0, 0, last, layout.runs[last].text.length, size);
};

const subpaths = (path: string): number => path.match(/M /gu)?.length ?? 0;

/** softmax( QK / √dk ) V (1), set the way pdfTeX sets it: the 2.36em brackets hang from y = 416. */
const fraction = (): Item[] => [
  item("softmax", 200, 400, { width: 36 }),
  item("(", 236, 414.1, { font: "cmex", width: 7.36 }),
  item("QK", 246, 407, { width: 16 }),
  item("√", 244, 400.6, { font: "cmsy", width: 8.33 }),
  item("d", 252.3, 393, { width: 5 }),
  item("k", 257.5, 391.5, { size: 7, width: 4 }),
  item(")", 264, 414.1, { font: "cmex", width: 7.36 }),
  item("V", 273, 400, { width: 6 }),
  item("(1)", 300, 400, { width: 13 }),
];

test("a tall TeX bracket covers its ink and reads inside its equation line", () => {
  for (const withStyles of [true, false]) {
    const layout = page([item("the values:", 100, 428, { width: 48 }), ...fraction()], undefined, withStyles);
    const open = layout.runs.find((r) => r.text === "(")!;
    const softmax = layout.runs.find((r) => r.text === "softmax")!;
    assert.equal(open.lineId, softmax.lineId);
    // Ink runs from 0.04em above the glyph's baseline to 2.36em below it.
    assert.ok(Math.abs(open.rect.y - (792 - 414.5) / 792) < 1e-3);
    assert.ok(Math.abs(open.rect.height - 24 / 792) < 1e-3);
  }
});

test("a fraction between tall brackets is selected and copied with its equation", () => {
  const layout = page([item("the values:", 100, 428, { width: 48 }), ...fraction(), item("Without the scaling", 100, 372)]);
  assert.equal(wholeText(layout), "the values:\n\nsoftmax(QK √dk) V (1)\n\nWithout the scaling");

  const first = layout.runs.findIndex((r) => r.text === "softmax");
  const last = layout.runs.findIndex((r) => r.text === "(1)");
  const size = { width: 1591, height: 2059 };
  const { rects, obstacles } = computePageHighlightGeometry(layout, first, 0, last, 3, size);
  const numerator = layout.runs.find((r) => r.text === "QK")!.rect;
  const covered = rects.some(
    (r) =>
      r.x <= numerator.x &&
      r.y <= numerator.y &&
      r.x + r.width >= numerator.x + numerator.width &&
      r.y + r.height >= numerator.y + numerator.height,
  );
  assert.ok(covered, "the numerator lies inside the highlight");
  assert.equal(subpaths(buildHighlightSilhouette(rects, { ...size, lineEm: 26 }, obstacles).path), 1);
});

test("rows of a bracketed matrix stay in row order after the text before them", () => {
  const rows = [
    ["a", "b", "c"],
    ["d", "e", "f"],
  ].flatMap((row, i) => row.map((s, j) => item(s, 146 + j * 20, 407 - i * 14, { width: 5 })));
  const layout = page([
    item("A =", 116, 400, { width: 16 }),
    item("(", 136, 414.1, { font: "cmex", width: 7.36 }),
    ...rows,
    item(")", 196, 414.1, { font: "cmex", width: 7.36 }),
    item(", so", 205, 400, { width: 16 }),
  ]);
  assert.equal(wholeText(layout), "A = (a b c d e f), so");
});

const px = (x: number, y: number, right: number, bottom: number): NormalizedRect => ({
  x: x / 1000,
  y: y / 1000,
  width: (right - x) / 1000,
  height: (bottom - y) / 1000,
});

test("edges a fraction of a pixel apart leave no slit or step in the outline", () => {
  const size = { width: 1000, height: 1000, lineEm: 20 };
  // Padding is 2.8px a side, so these boxes end up 0.1px apart, and 0.2px out of line on the right.
  const slit = buildHighlightSilhouette([px(100, 100, 200, 120), px(205.7, 100, 300, 120)], size).path;
  assert.equal(subpaths(slit), 1);
  assert.equal(slit.match(/Q /gu)?.length, 4);
  const step = buildHighlightSilhouette([px(100, 100, 300, 120), px(100, 122, 300.2, 142)], size).path;
  assert.equal(step.match(/Q /gu)?.length, 4);
});

test("closing a slit never grows the highlight over unselected text", () => {
  const size = { width: 1000, height: 1000, lineEm: 20 };
  const obstacle = px(202.85, 100, 206, 120);
  const { path } = buildHighlightSilhouette([px(100, 100, 200, 120), px(100, 122, 200.3, 142)], size, [obstacle]);
  const beside = [...path.matchAll(/([\d.]+) ([\d.]+)/gu)].filter((m) => Number(m[2]) < 117).map((m) => Number(m[1]));
  assert.ok(Math.max(...beside) <= 202.85);
});

test("a short last line stays short when the padded lines touch", () => {
  // Line boxes 1.1em tall on 1.2em leading, as measured in a browser.
  const lines = [px(100, 100, 600, 122), px(100, 124, 250, 146), px(100, 148, 600, 170)];
  const { path } = buildHighlightSilhouette(lines, { width: 1000, height: 1000, lineEm: 20 });
  assert.equal(subpaths(path), 1);
  assert.equal(path.match(/Q /gu)?.length, 8);
});

test("the first words of an indented line are not stacked under the short line above", () => {
  const words = [px(70, 124, 109, 144), px(120, 124, 170, 144), px(182, 124, 260, 144), px(272, 124, 410, 144)];
  const boxes = [px(52, 100, 308, 120), ...words].map((r) => ({ ...r, blockId: 0 }));
  const rects = groupHighlightRects(boxes, { width: 1000, height: 1000 }, [], false, 20);
  assert.equal(rects.length, 2);
  assert.ok(Math.abs(rects[0].x + rects[0].width - 0.308) < 1e-9);
});

/**
 * "A = (4-row matrix), Σ aᵢ = 1" between two prose lines, set like pdfTeX sets it. The limits of the
 * sum are level with the gaps between matrix rows. Without the sum they stay two tiny lines of their own.
 */
const matrixEquation = (operator: boolean): Item[] => {
  const bracket = (pieces: string, x: number) =>
    [429.4, 411.7, 405.6, 399.5, 393.4].map((y, i) => item(pieces[i], x, y, { font: "cmex", width: 8.75 }));
  const row = (text: string, y: number) => [...text].map((s, i) => item(s, 144 + i * 22, y, { width: 6 }));
  return [
    item("how much each token looks at the others in one head", 100, 450, { width: 250 }),
    item("A =", 116, 400, { width: 16 }),
    ...bracket("⎛⎜⎜⎜⎝", 135),
    ...row("abc", 420),
    ...row("def", 407),
    ...row("ghi", 393),
    ...row("jkl", 380),
    ...bracket("⎞⎟⎟⎟⎠", 197),
    item(",", 208, 400, { width: 3 }),
    item("n", 235, 412.7, { size: 7, width: 4.5 }),
    ...(operator ? [item("∑", 230, 409.7, { font: "cmex", width: 14.4 })] : []),
    item("m", 231, 387.8, { size: 7, width: 3 }),
    item("=1", 234.2, 387.8, { size: 7, width: 9 }),
    item("x", 247, 400, { width: 6 }),
    item("= 1", 256, 400, { width: 16 }),
    item("(2)", 320, 400, { width: 14 }),
    item("Every row sums to one, so the output is an average", 100, 350, { width: 250 }),
  ];
};

/** Caret under a point given in PDF points. */
const caretAt = (layout: PageLayout, x: number, y: number) => {
  const { caret } = resolveCaretOnPage(layout, { x: x / 612, y: (792 - y) / 792 })!;
  return { ...caret, text: layout.runs[caret.runIndex].text };
};

test("between matrix rows the cursor stays in the matrix, not in a limit level with it", () => {
  for (const operator of [true, false]) {
    const layout = page(matrixEquation(operator));
    assert.match(caretAt(layout, 169, 418.5).text, /^[be]$/u, "level with the upper limit");
    assert.match(caretAt(layout, 169, 391.5).text, /^[hk]$/u, "level with the lower limit");
    assert.match(caretAt(layout, 120, 391.5).text, /^A =$/u, "left of the matrix");
    // Close to them the limits can still be reached.
    assert.equal(caretAt(layout, 236, 414).text, "n");
    assert.equal(caretAt(layout, 239, 390).text, "=1");
  }
});

test("dragging straight down through a matrix never moves the reading position back", () => {
  for (const operator of [true, false]) {
    const layout = page(matrixEquation(operator));
    for (let x = 104; x <= 205; x += 1) {
      let previous = { runIndex: -1, offset: 0, text: "" };
      for (let y = 460; y >= 345; y -= 0.5) {
        const caret = caretAt(layout, x, y);
        const back = caret.runIndex - previous.runIndex || caret.offset - previous.offset;
        assert.ok(back >= 0, `x ${x}, y ${y}: ${previous.text} then ${caret.text}`);
        previous = caret;
      }
    }
  }
});

test("following the rows of a matrix with uneven entries only ever extends the selection", () => {
  const rows: Array<[number, Array<[string, number, number]>]> = [
    [420, [["long entry", 144, 40], ["b", 189, 5]]],
    [407, [["c", 161, 5], ["d", 189, 5]]],
    [393, [["e", 161, 5], ["wide", 180, 22]]],
    [380, [["another one", 144, 42], ["h", 189, 5]]],
  ];
  const bracket = (pieces: string, x: number) =>
    [429.4, 411.7, 405.6, 399.5, 393.4].map((y, i) => item(pieces[i], x, y, { font: "cmex", width: 8.75 }));
  const layout = page([
    item("A =", 116, 400, { width: 16 }),
    ...bracket("⎛⎜⎜⎜⎝", 135),
    ...rows.flatMap(([y, entries]) => entries.map(([text, x, width]) => item(text, x, y, { width }))),
    ...bracket("⎞⎟⎟⎟⎠", 203),
    item(", so", 214, 400, { width: 14 }),
  ]);
  let previous = { runIndex: -1, offset: 0, text: "" };
  for (const [baseline] of rows) {
    for (let x = 145; x <= 201; x += 1) {
      const caret = caretAt(layout, x, baseline + 4);
      const back = caret.runIndex - previous.runIndex || caret.offset - previous.offset;
      assert.ok(back >= 0, `row ${baseline}, x ${x}: ${previous.text} then ${caret.text}`);
      previous = caret;
    }
  }
});

test("the limits of a big operator read right after it, lower limit first", () => {
  const layout = page(matrixEquation(true));
  assert.equal(
    wholeText(layout),
    "how much each token looks at the others in one head\n\n" +
      "A = ⎛⎜⎜⎜⎝a b c d e f g h i j k l ⎞⎟⎟⎟⎠, ∑ m=1 n x = 1 (2)\n\n" +
      "Every row sums to one, so the output is an average",
  );
  // A subscript in the line above a sum is not its limit.
  const inline = page([
    item("where", 100, 421, { width: 26 }),
    item("x", 130, 421, { width: 5 }),
    item("i", 135.5, 419.5, { size: 7, width: 3 }),
    item("is known and", 142, 421, { width: 60 }),
    item("so", 100, 400, { width: 10 }),
    item("∑", 131, 409.7, { font: "cmex", width: 14.4 }),
    item("y", 148, 400, { width: 5 }),
  ]);
  assert.match(wholeText(inline), /^where xi is known and\s+so ∑ ?y$/u);
});

test("a sentence after a displayed equation starts a paragraph, its continuation does not", () => {
  // The equation's brackets hang low, so the next line of text sits right under its box.
  const after = (text: string) =>
    wholeText(page([item("These are the scaled scores of the model we use here:", 72, 440, { width: 420 }), ...fraction(), item(text, 72, 378, { width: 420 })]));
  assert.match(after("Every row sums to one, so the output is an average."), /\(1\)\n\nEvery row/u);
  assert.match(after("where the root keeps the softmax away from its flat ends."), /\(1\) where the root/u);
});

test("a short last line still owns the blank space to its right", () => {
  const prose = (text: string, y: number, width = 300) => item(text, 100, y, { width });
  const paragraph = page([
    prose("a full line of ordinary text that reaches the margin", 460),
    prose("ends here.", 448, 48),
    prose("The next paragraph starts with another full line of text", 436),
  ]);
  for (const x of [160, 250, 395]) {
    const caret = caretAt(paragraph, x, 452);
    assert.deepEqual([caret.text, caret.offset], ["ends here.", 10]);
  }
  const beforeEquation = page([prose("the values:", 442, 48), ...matrixEquation(true).slice(1)]);
  for (const x of [160, 250, 330]) assert.equal(caretAt(beforeEquation, x, 447).text, "the values:");
});

test("a highlight that stops inside a line may use the space beside it, up to the next word", () => {
  const layout = page([item("aaaa bbbb cccc", 100, 700, { width: 140 })]);
  // Every character is 10pt wide: "bbbb" covers 150 to 190
  const { rects, obstacles } = computePageHighlightGeometry(layout, 0, 5, 0, 9, { width: 612, height: 792 });
  assert.equal(Math.round(rects[0].x * 612), 150);
  const [before, after] = obstacles.map((o) => [Math.round(o.x * 612), Math.round((o.x + o.width) * 612)]);
  assert.deepEqual(before, [100, 140]);
  assert.deepEqual(after, [200, 240]);
});

const rounded = (stops: number[], total: number) => stops.map((stop) => Math.round(stop * total * 100) / 100);

test("letters keep their own width and the spaces take up what is left of the line", () => {
  // 0.5 + 1 + space + 0.5 = 3em leaves 1em for the space of a stretched line
  assert.deepEqual(rounded(letterStops(["i", "m", " ", "i"], [0.5, 1, 0, 0.5], 3), 3), [0, 0.5, 1.5, 2.5, 3]);
});

test("a condensed line shrinks its letters instead of losing its spaces", () => {
  const stops = letterStops(["m", " ", "m"], [1, 0, 1], 1.15);
  assert.deepEqual(rounded(stops, 1.15), [0, 0.5, 0.65, 1.15]);
});

test("a line without spaces is filled by its letters alone", () => {
  assert.deepEqual(rounded(letterStops(["a", "b"], [0.5, 1], 3), 3), [0, 1, 3]);
});
