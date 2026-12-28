import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { buildPageLayout } from "../packages/core/src/layout.ts";
import {
  classifyInkPixels,
  expandRectsToVectorInk,
  getVectorInkMask,
  inkMaskState,
} from "../packages/core/src/inkProbe.ts";

type Rgb = [number, number, number];
type Box = { x: number; y: number; width: number; height: number };

const W = 400;
const H = 500;
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const BLUE: Rgb = [30, 80, 210];
const RED: Rgb = [200, 30, 40];

/** Minimal stand-in for a page canvas: an RGBA buffer the OffscreenCanvas stub can copy. */
class FakeCanvas {
  width = W;
  height = H;
  reads = 0;
  pixels = new Uint8ClampedArray(W * H * 4);

  fill(color: Rgb, box: Box = { x: 0, y: 0, width: W, height: H }): this {
    for (let y = box.y; y < box.y + box.height; y++) {
      for (let x = box.x; x < box.x + box.width; x++) this.pixels.set([...color, 255], (y * W + x) * 4);
    }
    return this;
  }

  /** Vertical strokes with an antialiased right edge, roughly what glyphs look like at 1x. */
  text(color: Rgb, box: Box, paper: Rgb = WHITE): this {
    for (let x = box.x + 1; x < box.x + box.width - 2; x += 5) {
      this.fill(color, { x, y: box.y + 2, width: 2, height: box.height - 4 });
      const mix = color.map((c, i) => Math.round((c + paper[i]) / 2)) as Rgb;
      this.fill(mix, { x: x + 2, y: box.y + 2, width: 1, height: box.height - 4 });
    }
    return this;
  }

  /** `[` drawn as vector strokes. */
  bracket(color: Rgb, x: number, y: number, height: number): this {
    return this.fill(color, { x, y, width: 2, height })
      .fill(color, { x, y, width: 6, height: 2 })
      .fill(color, { x, y: y + height - 2, width: 6, height: 2 });
  }

  get el(): HTMLCanvasElement {
    return this as unknown as HTMLCanvasElement;
  }
}

class FakeOffscreenCanvas {
  source: FakeCanvas | null = null;
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return {
      drawImage: (source: FakeCanvas) => {
        this.source = source;
      },
      /** The page at the size that is asked for, each pixel from the nearest one of the page. */
      getImageData: () => {
        const { pixels } = this.source!;
        this.source!.reads++;
        largestRead = Math.max(largestRead, this.width * this.height);
        if (this.width === W && this.height === H) return { data: pixels.slice() };
        const data = new Uint8ClampedArray(this.width * this.height * 4);
        for (let y = 0; y < this.height; y++) {
          for (let x = 0; x < this.width; x++) {
            const from = (Math.floor((y / this.height) * H) * W + Math.floor((x / this.width) * W)) * 4;
            data.set(pixels.subarray(from, from + 4), (y * this.width + x) * 4);
          }
        }
        return { data };
      },
    };
  }
}

const scope = globalThis as { OffscreenCanvas?: unknown };
const realOffscreen = scope.OffscreenCanvas;
let clock = 1000;
let largestRead = 0;

beforeEach(() => {
  clock = 1000;
  largestRead = 0;
  scope.OffscreenCanvas = FakeOffscreenCanvas;
  mock.method(performance, "now", () => clock);
});
afterEach(() => {
  mock.restoreAll();
  scope.OffscreenCanvas = realOffscreen;
});

const SIZE = { width: W, height: H };
const norm = (b: Box): Box => ({ x: b.x / W, y: b.y / H, width: b.width / W, height: b.height / H });
const layoutOf = (boxes: Box[]) =>
  buildPageLayout(1, boxes.map((b, itemIndex) => ({ itemIndex, text: `run ${itemIndex}`, rect: norm(b) })));

const PROSE: Box = { x: 40, y: 40, width: 300, height: 14 };
const MATH: Box = { x: 100, y: 200, width: 80, height: 24 };
const BRACKET_X = 90;

/** Left growth in px of a highlight over MATH. */
function leftGrowth(canvas: FakeCanvas, boxes: Box[] = [PROSE, MATH]): number {
  const [out] = expandRectsToVectorInk([norm(MATH)], canvas.el, SIZE, layoutOf(boxes));
  return Math.round(MATH.x - out.x * W);
}

test("black on white: hugs the bracket", () => {
  const canvas = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(BLACK, MATH);
  assert.equal(leftGrowth(canvas), 0);

  const withBracket = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(BLACK, MATH);
  withBracket.bracket(BLACK, BRACKET_X, 200, 24);
  assert.ok(leftGrowth(withBracket) >= MATH.x - BRACKET_X);
});

test("at a high zoom the page is read no finer than it has to be, and the bracket is found just the same", () => {
  for (const zoom of [1, 3, 8]) {
    const canvas = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(BLACK, MATH).bracket(BLACK, BRACKET_X, 200, 24);
    const [out] = expandRectsToVectorInk([norm(MATH)], canvas.el, { width: W * zoom, height: H * zoom }, layoutOf([PROSE, MATH]));
    const growth = MATH.x - out.x * W;
    assert.ok(growth >= MATH.x - BRACKET_X && growth < MATH.x - BRACKET_X + 8, `${growth} px at ${zoom}×`);
    assert.ok(largestRead <= 1_010_000, `${largestRead} pixels at ${zoom}×`);
  }
});

test("black on white: the mask matches the fixed dark-neutral rule exactly", () => {
  const canvas = new FakeCanvas().fill(WHITE);
  // Every grey level plus a spread of tints around both thresholds.
  for (let i = 0; i < 256; i++) canvas.fill([i, i, i], { x: i, y: 300, width: 1, height: 4 });
  for (let i = 0; i < 60; i++) canvas.fill([150, 150 - i, 150], { x: i, y: 310, width: 1, height: 4 });
  const { bits } = classifyInkPixels(canvas.pixels, W, H, []);
  for (let p = 0; p < bits.length; p++) {
    const rgb = canvas.pixels.subarray(p * 4, p * 4 + 3);
    const max = Math.max(...rgb);
    assert.equal(bits[p], max < 190 && max - Math.min(...rgb) < 45 ? 1 : 0, `rgb(${rgb})`);
  }
});

test("rules at any even distance are not taken for the paper", () => {
  for (const every of [5, 7, 11, 13, 17, 19, 23, 33]) {
    const [w, h] = [every * 20, 340];
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let i = 0; i < w * h; i += every) data.set([0, 0, 0, 255], i * 4);
    assert.deepEqual(classifyInkPixels(data, w, h, []).paper, [255, 255, 255], `every ${every} pixels`);
  }
});

test("white on dark: hugs the bracket and leaves paper empty", () => {
  const paper: Rgb = [24, 26, 32];
  const ink: Rgb = [236, 236, 236];
  const canvas = new FakeCanvas().fill(paper).text(ink, PROSE, paper).text(ink, MATH, paper);
  assert.equal(leftGrowth(canvas), 0);

  const withBracket = new FakeCanvas().fill(paper).text(ink, PROSE, paper).text(ink, MATH, paper);
  withBracket.bracket(ink, BRACKET_X, 200, 24);
  assert.ok(leftGrowth(withBracket) >= MATH.x - BRACKET_X);
});

test("coloured bracket: hugged next to text of the same colour", () => {
  const canvas = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(BLUE, MATH);
  canvas.bracket(BLUE, BRACKET_X, 200, 24);
  assert.ok(leftGrowth(canvas) >= MATH.x - BRACKET_X);
});

test("coloured border: ignored without text of that colour beside it", () => {
  const bar: Box = { x: BRACKET_X, y: 200, width: 3, height: 24 };
  const canvas = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(BLACK, MATH).fill(BLUE, bar);
  assert.equal(leftGrowth(canvas), 0);

  // Blue text elsewhere on the page (a link, say) does not make the border count here.
  const linked = new FakeCanvas().fill(WHITE).text(BLUE, PROSE).text(BLACK, MATH).fill(BLUE, bar);
  assert.equal(leftGrowth(linked), 0);

  // Nor does text in some other colour.
  const mismatched = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(RED, MATH).fill(BLUE, bar);
  assert.equal(leftGrowth(mismatched), 0);
});

test("half-painted page: provisional, then hugs once painting completes", () => {
  const canvas = new FakeCanvas().fill(WHITE).text(BLACK, PROSE);
  assert.deepEqual(inkMaskState(canvas.el), { revision: 0, retryAt: Infinity });
  assert.equal(leftGrowth(canvas), 0);
  assert.deepEqual(inkMaskState(canvas.el), { revision: 1, retryAt: clock + 120 });

  canvas.text(BLACK, MATH).bracket(BLACK, BRACKET_X, 200, 24);
  const layout = layoutOf([PROSE, MATH]);
  // The layout version is part of the cache key, so reuse one layout to test the retry itself.
  getVectorInkMask(canvas.el, SIZE, layout);
  const { revision } = inkMaskState(canvas.el);
  assert.equal(inkMaskState(canvas.el).retryAt, Infinity);
  clock += 60_000;
  getVectorInkMask(canvas.el, SIZE, layout);
  assert.equal(inkMaskState(canvas.el).revision, revision, "a complete mask is final");
  assert.ok(leftGrowth(canvas) >= MATH.x - BRACKET_X);
});

test("half-painted page: rebuilds are throttled between attempts", () => {
  const canvas = new FakeCanvas().fill(WHITE).text(BLACK, PROSE);
  const layout = layoutOf([PROSE, MATH]);
  const rect = [norm(MATH)];
  expandRectsToVectorInk(rect, canvas.el, SIZE, layout);
  canvas.text(BLACK, MATH).bracket(BLACK, BRACKET_X, 200, 24);

  clock += 50;
  assert.equal(expandRectsToVectorInk(rect, canvas.el, SIZE, layout)[0], rect[0]);
  assert.equal(canvas.reads, 1, "no readback inside the retry window");

  clock += 100;
  const [out] = expandRectsToVectorInk(rect, canvas.el, SIZE, layout);
  assert.ok(MATH.x - out.x * W >= MATH.x - BRACKET_X);
  assert.deepEqual(inkMaskState(canvas.el), { revision: 2, retryAt: Infinity });
});

test("unpainted canvas is provisional", () => {
  const canvas = new FakeCanvas();
  getVectorInkMask(canvas.el, SIZE, layoutOf([PROSE, MATH]));
  assert.equal(inkMaskState(canvas.el).retryAt, clock + 120);
});

test("text without ink is read ever more rarely, and a page painted late is still found", () => {
  // An invisible OCR layer looks like a page that is not painted yet: text runs everywhere, no ink under any of them.
  const canvas = new FakeCanvas().fill(WHITE);
  const layout = layoutOf([PROSE, MATH]);
  const pass = (ms: number) => {
    for (const until = clock + ms; clock < until; clock += 100) getVectorInkMask(canvas.el, SIZE, layout);
  };
  pass(100_000);
  assert.ok(canvas.reads > 1 && canvas.reads <= 11, `${canvas.reads} readbacks`);
  assert.ok(inkMaskState(canvas.el).retryAt < Infinity);

  canvas.text(BLACK, PROSE).text(BLACK, MATH).bracket(BLACK, BRACKET_X, 200, 24);
  pass(110_000);
  assert.equal(inkMaskState(canvas.el).retryAt, Infinity);
  const [out] = expandRectsToVectorInk([norm(MATH)], canvas.el, SIZE, layout);
  assert.ok(MATH.x - out.x * W >= MATH.x - BRACKET_X);
});

test("one ink-less run early on a finished page does not look unfinished", () => {
  const boxes = Array.from({ length: 12 }, (_, i): Box => ({ x: 40, y: 40 + i * 30, width: 300, height: 14 }));
  const canvas = new FakeCanvas().fill(WHITE);
  boxes.forEach((b, i) => i !== 2 && canvas.text(BLACK, b));
  getVectorInkMask(canvas.el, SIZE, layoutOf(boxes));
  assert.equal(inkMaskState(canvas.el).retryAt, Infinity);
});

test("inkMaskState tolerates a missing canvas", () => {
  assert.deepEqual(inkMaskState(null), { revision: 0, retryAt: Infinity });
  assert.deepEqual(inkMaskState(undefined), { revision: 0, retryAt: Infinity });
});
