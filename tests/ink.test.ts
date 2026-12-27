import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { buildPageLayout } from "../packages/core/src/layout.ts";
import {
  MAX_PROBE_PIXELS,
  classifyInkPixels,
  expandRectsToVectorInk,
  getVectorInkMask,
  inkMaskState,
  probeDimensions,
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
  width: number;
  height: number;
  source: FakeCanvas | null = null;
  constructor(width = W, height = H) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return {
      drawImage: (source: FakeCanvas) => {
        this.source = source;
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const src = this.source!;
        src.reads++;
        if (w === src.width && h === src.height) return { data: src.pixels.slice() };
        const out = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
          const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / h));
          for (let x = 0; x < w; x++) {
            const sx = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / w));
            const si = (sy * src.width + sx) * 4;
            const di = (y * w + x) * 4;
            out[di] = src.pixels[si];
            out[di + 1] = src.pixels[si + 1];
            out[di + 2] = src.pixels[si + 2];
            out[di + 3] = src.pixels[si + 3];
          }
        }
        return { data: out };
      },
    };
  }
}

const scope = globalThis as { OffscreenCanvas?: unknown };
const realOffscreen = scope.OffscreenCanvas;
let clock = 1000;

beforeEach(() => {
  clock = 1000;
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
  assert.deepEqual(inkMaskState(canvas.el), { revision: 0, provisional: false });
  assert.equal(leftGrowth(canvas), 0);
  assert.deepEqual(inkMaskState(canvas.el), { revision: 1, provisional: true });

  canvas.text(BLACK, MATH).bracket(BLACK, BRACKET_X, 200, 24);
  const layout = layoutOf([PROSE, MATH]);
  // The layout version is part of the cache key, so reuse one layout to test the retry itself.
  getVectorInkMask(canvas.el, SIZE, layout);
  const { revision } = inkMaskState(canvas.el);
  assert.equal(inkMaskState(canvas.el).provisional, false);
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
  assert.deepEqual(inkMaskState(canvas.el), { revision: 2, provisional: false });
});

test("unpainted canvas is provisional", () => {
  const canvas = new FakeCanvas();
  getVectorInkMask(canvas.el, SIZE, layoutOf([PROSE, MATH]));
  assert.equal(inkMaskState(canvas.el).provisional, true);
});

test("ink-less text settles after a bounded number of rebuilds", () => {
  // An invisible OCR layer: text runs everywhere, no ink under any of them.
  const canvas = new FakeCanvas().fill(WHITE);
  const layout = layoutOf([PROSE, MATH]);
  for (let i = 0; i < 1000; i++) {
    getVectorInkMask(canvas.el, SIZE, layout);
    clock += 100;
  }
  assert.ok(canvas.reads > 1 && canvas.reads <= 8, `${canvas.reads} readbacks`);
  assert.deepEqual(inkMaskState(canvas.el), { revision: canvas.reads, provisional: false });
});

test("one ink-less run early on a finished page does not look unfinished", () => {
  const boxes = Array.from({ length: 12 }, (_, i): Box => ({ x: 40, y: 40 + i * 30, width: 300, height: 14 }));
  const canvas = new FakeCanvas().fill(WHITE);
  boxes.forEach((b, i) => i !== 2 && canvas.text(BLACK, b));
  getVectorInkMask(canvas.el, SIZE, layoutOf(boxes));
  assert.equal(inkMaskState(canvas.el).provisional, false);
});

test("inkMaskState tolerates a missing canvas", () => {
  assert.deepEqual(inkMaskState(null), { revision: 0, provisional: false });
  assert.deepEqual(inkMaskState(undefined), { revision: 0, provisional: false });
});

test("probeDimensions leaves normal pages untouched and caps oversized pages to MAX_PROBE_PIXELS", () => {
  assert.deepEqual(probeDimensions({ width: 816, height: 1056 }), { width: 816, height: 1056 });

  const huge = { width: 4762, height: 3368 };
  const capped = probeDimensions(huge);
  assert.ok(capped.width * capped.height <= MAX_PROBE_PIXELS, `${capped.width}x${capped.height} exceeds cap`);
  assert.ok(capped.width < huge.width && capped.height < huge.height);
  const ratioDiff = Math.abs(capped.width / capped.height - huge.width / huge.height);
  assert.ok(ratioDiff < 0.01, `aspect ratio drifted by ${ratioDiff}`);
});

test("expandRectsToVectorInk hugs vector brackets accurately when pageSize exceeds MAX_PROBE_PIXELS", () => {
  const hugeSize = { width: 4762, height: 3368 };
  const layout = layoutOf([PROSE, MATH]);

  const plain = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(BLACK, MATH);
  const [plainOut] = expandRectsToVectorInk([norm(MATH)], plain.el, hugeSize, layout);
  assert.equal(plainOut.x, norm(MATH).x);

  const withBracket = new FakeCanvas().fill(WHITE).text(BLACK, PROSE).text(BLACK, MATH);
  withBracket.bracket(BLACK, BRACKET_X, 200, 24);
  const mask = getVectorInkMask(withBracket.el, hugeSize, layout);
  assert.ok(mask);
  assert.ok(mask.width * mask.height <= MAX_PROBE_PIXELS);

  const [out] = expandRectsToVectorInk([norm(MATH)], withBracket.el, hugeSize, layout);
  assert.ok(out.x <= BRACKET_X / W, `expected highlight x (${out.x}) to reach bracket (${BRACKET_X / W})`);
});
