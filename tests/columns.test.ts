/**
 * Columns parted by about one em, such as LaTeX's default `twocolumn`, and pages that only look like
 * them. Every page here is synthetic.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buildPageLayoutFromTextContent, type PageLayout } from "../packages/core/src/index.ts";

/** One pdf.js text item of a US letter page: `y` is its baseline, counted down from the top. */
function item(str: string, x: number, y: number, width: number, size = 10) {
  return { str, transform: [size, 0, 0, size, x, 792 - y], width, height: size, hasEOL: false, dir: "ltr", fontName: "body" };
}
type Item = ReturnType<typeof item>;

const page = (items: Item[]): PageLayout => buildPageLayoutFromTextContent(1, { items }, { width: 612, height: 792 });
const lines = (layout: PageLayout): string[] => layout.lines.map((l) => l.stitchedText);
const strings = (items: Item[]): string[] => items.map((i) => i.str);

/** A column of text, one item a line. Widths repeat from the list: one width means justified text. */
function column(name: string, x: number, top: number, widths: number[], rows = 12, size = 10): Item[] {
  return Array.from({ length: rows }, (_, i) =>
    item(`${name} column, line ${i + 1} of the text`, x, top + i * size * 1.2, widths[i % widths.length], size),
  );
}
/** Items as a file may hold them, a row of the page at a time. */
const byRow = (...columns: Item[][]): Item[] => columns[0].flatMap((_, i) => columns.map((c) => c[i]));

// LaTeX's article class on US letter: columns 228.65pt wide, parted by 9.96pt.
const [LEFT, RIGHT, WIDTH] = [72, 310.6, 228.65];
const title = item("A title set across both columns of the page", 150, 60, 312, 17);
const folio = item("1", 303.5, 740, 5);

test("two columns a 10pt gutter apart are read one after the other", () => {
  for (const size of [10, 12]) {
    const left = column("Left", LEFT, 100, [WIDTH], 12, size);
    const right = column("Right", RIGHT, 102, [WIDTH], 12, size);
    const layout = page([title, ...byRow(left, right), folio]);
    assert.deepEqual(lines(layout), strings([title, ...left, ...right, folio]), `${size}pt type`);
  }
});

test("ragged columns a narrow gutter apart are read one after the other", () => {
  const left = column("Left", LEFT, 100, [228, 205, 214, 228.5, 190, 227, 210, 218, 228, 199]);
  const right = column("Right", RIGHT, 100, [217, 228, 196, 224, 209, 228, 181]);
  assert.deepEqual(lines(page([title, ...byRow(left, right), folio])), strings([title, ...left, ...right, folio]));
});

test("three columns an em apart are read one by one, with a heading or without", () => {
  const columns = [57.6, 226.5, 395.4].map((x, i) => column(["First", "Second", "Third"][i], x, 100, [158.9]));
  for (const heading of [[title], []]) {
    assert.deepEqual(lines(page([...heading, ...byRow(...columns)])), strings([...heading, ...columns.flat()]));
  }
});

test("six lines a column under full-width text, as on a last page, are read by column", () => {
  const above = Array.from({ length: 30 }, (_, i) => item(`Full-width line ${i + 1}, above both columns`, 66, 52 + i * 12, 480));
  const left = column("Left", 61, 420, [240], 6);
  const right = column("Right", 311, 420, [240], 6);
  assert.deepEqual(lines(page([...above, ...byRow(left, right)])), strings([...above, ...left, ...right]));
});

test("uneven columns under a close heading are parted at the gutter, not at the middle of the page", () => {
  // The middle of this text lies inside the wider column, and no blank row sets the heading apart.
  const left = column("Left", LEFT, 100, [WIDTH]);
  const right = column("Right", RIGHT, 100, [160]);
  const heading = item("A heading set close over both of the columns", LEFT, 87, 398);
  assert.deepEqual(lines(page([heading, ...byRow(left, right)])), strings([heading, ...left, ...right]));
});

test("narrow columns full of displayed equations are still parted", () => {
  // Six paragraphs a column: an indented full line, a short one, a tagged equation and another short one.
  const paragraphs = (name: string, x: number): Item[] =>
    Array.from({ length: 6 }, (_, i) => {
      const y = 100 + i * 70;
      return [
        item(`${name} paragraph ${i + 1} opens with a full line`, x + 10, y, WIDTH - 10),
        item("and then comes to its end.", x, y + 12, 118),
        item(`a = b + c`, x + 70, y + 34, 60),
        item("(1)", x + WIDTH - 13, y + 34, 13),
        item("where a is the total here.", x, y + 54, 120),
      ];
    }).flat();
  const left = paragraphs("Left", LEFT);
  const right = paragraphs("Right", RIGHT);
  const read = lines(page(byRow(left, right))).join("\n");
  assert.ok(read.indexOf("Left paragraph 6") < read.indexOf("Right paragraph 1"));
  assert.ok(!/Left.*Right/u.test(read), "no line runs across the gutter");
});

// The pages below look like two columns a narrow gutter apart and are not.

test("a listing with trailing comments stays a row at a time", () => {
  // Two spaces of an 8pt typewriter font before each comment: 9.6pt.
  const rows = Array.from({ length: 8 }, (_, i) => i);
  const code = rows.map((i) => item(`total = total + depth[${i}]`, LEFT, 100 + i * 12, 183.6));
  const comments = rows.map((i) => item(`// add what day ${i + 1} collected`, 265.2, 100 + i * 12, 168));
  assert.deepEqual(lines(page(byRow(code, comments))), rows.map((i) => `${code[i].str} ${comments[i].str}`));
});

test("a table with row labels keeps its rows", () => {
  const first = column("Wrapped cell of the first", 130, 100, [200]);
  const second = column("Wrapped cell of the other", 340, 100, [200]);
  const label = (i: number) => (i % 3 ? [] : [item("Gauge", LEFT, 100 + i * 12, 30)]);
  const layout = page(first.flatMap((cell, i) => [...label(i), cell, second[i]]));
  const rows = first.map((cell, i) => [...label(i), cell, second[i]].map((c) => c.str).join(" "));
  assert.deepEqual(lines(layout), rows);
});

test("a table with long text in only some rows keeps its rows", () => {
  const widths = [198, 202, 200, 203, 199, 201];
  const rows = Array.from({ length: 16 }, (_, i) => i);
  const long = (i: number) => i % 3 === 0;
  const left = rows.map((i) => item(long(i) ? `A longer note on reading ${i}` : "yes", LEFT, 100 + i * 14, long(i) ? widths[i / 3] : 16));
  const right = rows.map((i) => item(long(i) ? `and what was done about it, ${i}` : "no", 280, 100 + i * 14, long(i) ? widths[i / 3] : 12));
  assert.deepEqual(lines(page(byRow(left, right))), rows.map((i) => `${left[i].str} ${right[i].str}`));
});

test("a table of short cells in large type keeps its rows", () => {
  // Cells as wide as columns, but a few words each.
  const rows = Array.from({ length: 6 }, (_, i) => i);
  const before = rows.map((i) => item(`Slow build ${i + 1}`, LEFT, 100 + i * 30, 130, 20));
  const after = rows.map((i) => item(`Fast build ${i + 1}`, 213, 100 + i * 30, 130, 20));
  assert.deepEqual(lines(page(byRow(before, after))), rows.map((i) => `${before[i].str} ${after[i].str}`));
});

test("monospaced labels before their sentences stay on their lines", () => {
  const labels = column("Good English output:", LEFT, 100, [108], 8);
  const sentences = column("The requested changes have been made to", 186, 100, [330], 8);
  const read = lines(page(byRow(labels, sentences)));
  assert.deepEqual(read, labels.map((l, i) => `${l.str} ${sentences[i].str}`));
});

test("a loose word space in a full-width line near narrow columns does not split it", () => {
  const left = column("Left", LEFT, 100, [WIDTH]);
  const right = column("Right", RIGHT, 100, [WIDTH]);
  // A caption over both columns: its justified line happens to have a 0.6em space in the middle.
  const caption = [item("Figure 1. The gauge on its post by the", LEFT, 250, 230.6), item("shed, seen from the path in winter.", 308.6, 250, 230.6)];
  const read = lines(page([...byRow(left, right), ...caption]));
  assert.deepEqual(read, [...strings(left), ...strings(right), strings(caption).join(" ")]);
});

test("a page whose lines often run into the narrow gutter is left as it was", () => {
  // As PDF.js reports full-width punctuation: some lines reach to 3pt short of the next column.
  const left = column("Left", LEFT, 100, [WIDTH, 235.4]);
  const right = column("Right", RIGHT, 100, [WIDTH]);
  const layout = page(byRow(left, right));
  assert.equal(layout.blocks.length, 1, "cutting the other rows would chop both columns up");
});
