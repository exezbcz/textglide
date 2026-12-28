import { ObstacleGrid, overlap1d, rectBottom, rectRight, rotateRectToScreen } from "./geometry.ts";
import type { NormalizedRect, PageLayout } from "./types.ts";

/** Integer pixel box of one text run inside the mask (inclusive bounds). */
export type InkTextBox = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** PDF stream position. PDF.js paints in this order, so late boxes fill in last. */
  order: number;
  /** False for watermarks and tilted runs, whose boxes mostly cover other content. */
  sample: boolean;
};

export type InkClassification = {
  /**
   * 0 = paper or erased text, 1 = neutral ink (black on light paper, white on dark),
   * 2+ = ink in a colour learned from this page's own text.
   */
  bits: Uint8Array;
  /** Estimated paper colour. */
  paper: [number, number, number];
  /** Learned colour label per text box: 0 for neutral or unknown, otherwise a `bits` label. */
  boxLabels: Uint8Array;
  /** True when text that should be visible has not been painted yet. */
  unfinished: boolean;
};

type CachedInkMask = {
  width: number;
  height: number;
  layoutVersion: number;
  canvasWidth: number;
  canvasHeight: number;
  /** Increases on every rebuild for the same canvas. */
  revision: number;
  /** True while the canvas still looks unfinished and the mask is rebuilt. */
  provisional: boolean;
  /** Builds so far for this exact canvas size and layout. */
  attempts: number;
  /** Earliest time a provisional mask may be rebuilt. */
  retryAt: number;
  bits: Uint8Array;
  boxes: InkTextBox[];
  boxLabels: Uint8Array;
};

const maskCache = new WeakMap<HTMLCanvasElement, CachedInkMask>();

/**
 * A canvas that looks unfinished is read again after 120 ms, 240 ms, 480 ms and so on. A page is found painted at most
 * about as long after it as the painting took, and text that never shows ink (invisible OCR layers, white on white)
 * costs 16 rebuilds in the first hour and then next to nothing.
 */
const FIRST_RETRY_MS = 120;

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Revision of the cached mask for `canvas` (0 when none exists), and the time when an unfinished one is due to be read
 * again (`Infinity` for a finished one). Include `revision` in any cache key derived from the mask.
 */
export function inkMaskState(canvas: HTMLCanvasElement | null | undefined): {
  revision: number;
  retryAt: number;
} {
  const existing = canvas ? maskCache.get(canvas) : undefined;
  return { revision: existing?.revision ?? 0, retryAt: existing?.provisional ? existing.retryAt : Infinity };
}

/** Per-channel contrast from white that counts as ink; scaled down for darker or tinted paper. */
const INK_CONTRAST = 65;
/** Channel spread below which a pixel counts as neutral (grey) rather than coloured. */
const NEUTRAL_CHROMA = 45;
/** Squared cosine between a pixel's and a text colour's offset from paper (cos 0.97). */
const COLOR_MATCH_COS2 = 0.97 * 0.97;
const MAX_LEARNED_COLORS = 14;
/** A bracket needs no more detail than a page has at about 150 %, whatever the zoom is. */
const MAX_MASK_PIXELS = 1_000_000;

/** Most common colour on the page, or white when no single colour dominates. */
function estimatePaper(data: Uint8ClampedArray): [number, number, number] {
  const counts = new Uint32Array(4096);
  const sums = new Float64Array(4096 * 3);
  // Uneven steps of 1 to 32 pixels: even ones can land on every line of a grid.
  const isLarge = data.length > 400_000;
  let total = 0;
  for (let i = 0, step = 0; i < data.length; i += isLarge ? 4 * (step + 1) : 4) {
    step = (step * 5 + 3) & 31;
    // Unpainted canvas is transparent and shows the white page behind it.
    const clear = data[i + 3] < 40;
    const r = clear ? 255 : data[i];
    const g = clear ? 255 : data[i + 1];
    const b = clear ? 255 : data[i + 2];
    const bin = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    counts[bin]++;
    sums[bin * 3] += r;
    sums[bin * 3 + 1] += g;
    sums[bin * 3 + 2] += b;
    total++;
  }
  let best = 4095;
  for (let bin = 0; bin < 4096; bin++) if (counts[bin] > counts[best]) best = bin;
  const n = counts[best];
  if (n < total * 0.12) return [255, 255, 255];
  const paper: [number, number, number] = [sums[best * 3] / n, sums[best * 3 + 1] / n, sums[best * 3 + 2] / n];
  // Off-white scans and JPEG paper behave exactly like white.
  return Math.min(...paper) >= 244 ? [255, 255, 255] : paper;
}

/** Decide from per-run ink whether painting stopped partway through the content stream. */
function looksUnfinished(boxes: readonly InkTextBox[], inked: Uint8Array): boolean {
  const order: number[] = [];
  for (let i = 0; i < boxes.length; i++) if (boxes[i].sample) order.push(i);
  if (!order.length) return false;
  order.sort((a, b) => boxes[a].order - boxes[b].order);
  if (!inked[order[order.length - 1]]) return true;

  let missing = 0;
  let total = 0;
  for (let rank = 0; rank < order.length; rank++) {
    total += rank + 1;
    if (!inked[order[rank]]) missing += rank + 1;
  }
  return missing >= total * 0.1;
}

/**
 * Classify an RGBA page image into a text-erased ink mask. No canvas or DOM, but the text is erased in `data` itself.
 *
 * Paper is read from the page, and each text run teaches the mask its own ink colour, so
 * brackets in dark-themed PDFs and coloured equations are found. Coloured rules and callout
 * borders stay invisible unless some text shares their colour.
 */
export function classifyInkPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  boxes: readonly InkTextBox[],
): InkClassification {
  const paper = estimatePaper(data);
  const [pr, pg, pb] = paper;
  const lightPaper = pr * 0.299 + pg * 0.587 + pb * 0.114 >= 128;
  // On white paper this is exactly "every channel below 190".
  const limit = (p: number) =>
    lightPaper ? p - (INK_CONTRAST * p) / 255 : p + (INK_CONTRAST * (255 - p)) / 255;
  const lr = limit(pr);
  const lg = limit(pg);
  const lb = limit(pb);

  const isNeutralInk = (r: number, g: number, b: number): boolean => {
    if (lightPaper ? !(r < lr && g < lg && b < lb) : !(r > lr && g > lg && b > lb)) return false;
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    return maxC - minC < NEUTRAL_CHROMA;
  };

  // Unit offsets from paper. Antialiased pixels are blends of ink and paper, so they keep
  // the direction of the full ink colour and only get shorter.
  const dirs: Array<[number, number, number]> = [];
  const matchColor = (vr: number, vg: number, vb: number): number => {
    const len2 = vr * vr + vg * vg + vb * vb;
    for (let k = 0; k < dirs.length; k++) {
      const dot = vr * dirs[k][0] + vg * dirs[k][1] + vb * dirs[k][2];
      if (dot > 0 && dot * dot >= COLOR_MATCH_COS2 * len2) return k + 2;
    }
    return 0;
  };
  const contrastAt = (i: number): number => {
    if (data[i + 3] < 40) return 0;
    const dr = Math.abs(data[i] - pr);
    const dg = Math.abs(data[i + 1] - pg);
    const db = Math.abs(data[i + 2] - pb);
    return dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
  };

  // Whole pixels as single integers: neighbours are usually identical, so the loops below
  // reuse the previous answer instead of recomputing it.
  const words = new Uint32Array(data.buffer, data.byteOffset, width * height);
  /** No pixel stands out from the paper more than this. */
  const mostContrast = Math.max(pr, pg, pb, 255 - pr, 255 - pg, 255 - pb);

  const boxLabels = new Uint8Array(boxes.length);
  const inked = new Uint8Array(boxes.length);

  for (let bi = 0; bi < boxes.length; bi++) {
    const box = boxes[bi];
    if (!box.sample) continue;
    const x0 = Math.max(0, box.x0);
    const x1 = Math.min(width - 1, box.x1);
    const y0 = Math.max(0, box.y0);
    const y1 = Math.min(height - 1, box.y1);
    let peak = 0;
    let peakAt = 0;
    let covered = 0;
    let lastWord = -1;
    let lastContrast = 0;
    // The strongest pixel is a glyph core, so a neutral one settles the common case. Nothing is stronger than black on white.
    let neutral = false;
    for (let y = y0; y <= y1 && !(neutral && peak === mostContrast); y++) {
      for (let p = y * width + x0, end = y * width + x1; p <= end; p++) {
        if (words[p] !== lastWord) {
          lastWord = words[p];
          lastContrast = contrastAt(p * 4);
          if (lastContrast > peak) {
            peak = lastContrast;
            peakAt = p * 4;
            neutral = isNeutralInk(data[peakAt], data[peakAt + 1], data[peakAt + 2]);
          }
        }
        if (lastContrast >= 32) covered++;
      }
    }
    if (covered) inked[bi] = 1;
    // Mostly filled boxes are text on a coloured panel: the fill is not an ink colour.
    if (neutral || peak < INK_CONTRAST || covered > (x1 - x0 + 1) * (y1 - y0 + 1) * 0.65) continue;

    // Averaging the glyph cores cancels the red/blue fringes of subpixel antialiasing.
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let n = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * width + x) * 4;
        if (contrastAt(i) < peak * 0.7) continue;
        sr += data[i];
        sg += data[i + 1];
        sb += data[i + 2];
        n++;
      }
    }
    const r = sr / n;
    const g = sg / n;
    const b = sb / n;
    if (isNeutralInk(r, g, b)) continue;
    const vr = r - pr;
    const vg = g - pg;
    const vb = b - pb;
    // Two colours can cancel out to that of the paper
    if (Math.hypot(vr, vg, vb) < 1e-3) continue;
    let label = matchColor(vr, vg, vb);
    if (!label && dirs.length < MAX_LEARNED_COLORS) {
      const len = Math.hypot(vr, vg, vb);
      dirs.push([vr / len, vg / len, vb / len]);
      label = dirs.length + 1;
    }
    boxLabels[bi] = label;
  }

  // Erase every text box (padded by 1px) so only vector graphics remain. What is left is nearly all paper.
  for (const box of boxes) {
    const x0 = Math.max(0, box.x0 - 1);
    const x1 = Math.min(width - 1, box.x1 + 1);
    const y1 = Math.min(height - 1, box.y1 + 1);
    if (x1 < x0) continue;
    for (let y = Math.max(0, box.y0 - 1); y <= y1; y++) words.fill(0, y * width + x0, y * width + x1 + 1);
  }

  const bits = new Uint8Array(width * height);
  for (let p = 0, end = 0; p < bits.length; p = end) {
    const word = words[p];
    while (++end < bits.length && words[end] === word);
    const i = p * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (data[i + 3] < 40) continue;
    if (isNeutralInk(r, g, b)) bits.fill(1, p, end);
    else if (dirs.length && contrastAt(i) >= INK_CONTRAST) bits.fill(matchColor(r - pr, g - pg, b - pb), p, end);
  }

  return { bits, paper, boxLabels, unfinished: looksUnfinished(boxes, inked) };
}

/** Read the canvas once, scaled to the given size; null when it cannot be read. */
function readCanvasPixels(canvas: HTMLCanvasElement, w: number, h: number): Uint8ClampedArray | null {
  try {
    let offCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
    if (typeof OffscreenCanvas !== "undefined") {
      offCtx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
    } else if (canvas.ownerDocument) {
      const off = canvas.ownerDocument.createElement("canvas");
      off.width = w;
      off.height = h;
      offCtx = off.getContext("2d", { willReadFrequently: true });
    }
    if (!offCtx) return null;
    offCtx.drawImage(canvas, 0, 0, w, h);
    return offCtx.getImageData(0, 0, w, h).data;
  } catch {
    return null;
  }
}

/**
 * Build (or retrieve) the cached vector-only ink mask for `canvas`.
 *
 * The canvas is copied and read back once per canvas size and layout, at CSS-pixel resolution or less, so dragging does no
 * GPU readbacks. All text-run boxes are erased up front, which leaves only vector graphics
 * (stretched `( )`, `[ ]`, `{ }`, `√`, fraction bars) and means a highlight can never grow
 * over unselected glyphs.
 *
 * PDF.js finishes the text layer before the canvas, so an early call can see a half-painted
 * page. Such a mask is provisional and is rebuilt on later calls, less and less often.
 */
export function getVectorInkMask(
  canvas: HTMLCanvasElement,
  pageSize: { width: number; height: number },
  layout: PageLayout,
): CachedInkMask | null {
  const scale = Math.min(1, Math.sqrt(MAX_MASK_PIXELS / (pageSize.width * pageSize.height)));
  const w = Math.max(1, Math.round(pageSize.width * scale));
  const h = Math.max(1, Math.round(pageSize.height * scale));
  if (!(canvas.width > 0 && canvas.height > 0 && w > 2 && h > 2)) return null;

  const cached = maskCache.get(canvas);
  const existing =
    cached &&
    cached.width === w &&
    cached.height === h &&
    cached.layoutVersion === layout.version &&
    cached.canvasWidth === canvas.width &&
    cached.canvasHeight === canvas.height
      ? cached
      : null;
  if (existing && (!existing.provisional || now() < existing.retryAt)) return existing;

  // A canvas that can't be read, such as one with an image from elsewhere, counts as empty.
  // Then it is tried again a few times like one that isn't painted yet, and not on every move of the pointer.
  const data = readCanvasPixels(canvas, w, h) ?? new Uint8ClampedArray(w * h * 4);

  const boxes =
    existing?.boxes ??
    layout.runs.map((run): InkTextBox => {
      const sr = layout.mainRotation === 0 ? run.rect : rotateRectToScreen(run.rect, layout.mainRotation);
      return {
        x0: Math.floor(sr.x * w),
        y0: Math.floor(sr.y * h),
        x1: Math.ceil(rectRight(sr) * w),
        y1: Math.ceil(rectBottom(sr) * h),
        order: run.itemIndex,
        sample: !run.isBackground && !run.rotated,
      };
    });

  const { bits, boxLabels, unfinished } = classifyInkPixels(data, w, h, boxes);
  const attempts = (existing?.attempts ?? 0) + 1;
  const mask: CachedInkMask = {
    width: w,
    height: h,
    layoutVersion: layout.version,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    revision: (cached?.revision ?? 0) + 1,
    provisional: unfinished,
    attempts,
    retryAt: now() + FIRST_RETRY_MS * 2 ** (attempts - 1),
    bits,
    boxes,
    boxLabels,
  };
  maskCache.set(canvas, mask);
  return mask;
}

/**
 * Expand highlight rects horizontally to hug adjacent vector-drawn math brackets
 * (`( )`, `[ ]`, `{ }`, `√`) using the cached text-erased `InkMask`.
 *
 * Validates the FULL expanded footprint (including padding) against `ObstacleGrid`,
 * and checks cluster bounds so tall table/page borders extending outside the selection
 * are rejected. Runs in <0.1ms with 0 GPU readbacks per drag frame.
 */
export function expandRectsToVectorInk(
  rects: readonly NormalizedRect[],
  canvas: HTMLCanvasElement | null | undefined,
  pageSize: { width: number; height: number },
  layout: PageLayout,
  unselectedObstacles: readonly NormalizedRect[] = [],
): NormalizedRect[] {
  // On a page lying on its side the brackets are above and below, and what is beside a line is a fraction bar.
  // A selection in thousands of pieces is a drawing.
  if (!rects.length || rects.length > 2000 || !canvas || layout.mainRotation % 180 !== 0) return rects as NormalizedRect[];

  const mask = getVectorInkMask(canvas, pageSize, layout);
  if (!mask) return rects as NormalizedRect[];

  const { width: w, height: h, bits, boxes, boxLabels } = mask;
  const emPx = Math.max(8, layout.medianEm * h);
  // Safe to reach generously for curved matrix parentheses because all text glyphs are erased from `bits`!
  const maxGapPx = Math.round(Math.max(18, emPx * 1.7));
  const maxReachPx = Math.round(Math.max(30, emPx * 2.8));
  const padPx = Math.max(2, Math.round(emPx * 0.24));
  const boundCheckPx = Math.max(4, Math.round(emPx * 0.45));
  const whiteStopCols = Math.max(2, Math.round(emPx * 0.25));

  // Build spatial obstacle grid in normalized space for O(local) footprint validation
  const obstacleGrid = new ObstacleGrid(unselectedObstacles, Math.max(layout.medianEm * 2, 0.02));

  // Cluster vertically adjacent rects (sorted sweep, O(n log n)) for border-leak bounds
  const sortedIndices = rects.map((_, i) => i).sort((a, b) => rects[a].y - rects[b].y);
  const clusterGapNorm = (emPx * 2.0) / h;
  const clusterId = new Int32Array(rects.length).fill(-1);
  const clusterBounds: Array<{ top: number; bottom: number }> = [];

  for (let si = 0; si < sortedIndices.length; si++) {
    const idx = sortedIndices[si];
    if (clusterId[idx] !== -1) continue;
    const cid = clusterBounds.length;
    const queue = [idx];
    clusterId[idx] = cid;
    let cTop = rects[idx].y;
    let cBot = rectBottom(rects[idx]);

    while (queue.length) {
      const cur = rects[queue.pop()!];
      for (let sj = 0; sj < sortedIndices.length; sj++) {
        const j = sortedIndices[sj];
        if (clusterId[j] !== -1) continue;
        const other = rects[j];
        if (other.y > cBot + clusterGapNorm) break;
        const yGap = Math.max(cur.y - rectBottom(other), other.y - rectBottom(cur), 0);
        if (yGap <= clusterGapNorm && overlap1d(cur.x, rectRight(cur), other.x, rectRight(other)) > 0) {
          clusterId[j] = cid;
          cTop = Math.min(cTop, other.y);
          cBot = Math.max(cBot, rectBottom(other));
          queue.push(j);
        }
      }
    }
    clusterBounds.push({ top: cTop, bottom: cBot });
  }

  /** Learned colours used by the text inside `box`, as a bit set of mask labels. */
  const textColorsIn = (box: NormalizedRect): number => {
    const x0 = box.x * w;
    const x1 = rectRight(box) * w;
    const y0 = box.y * h;
    const y1 = rectBottom(box) * h;
    let set = 0;
    for (let i = 0; i < boxes.length; i++) {
      const t = boxes[i];
      if (boxLabels[i] && t.x1 > x0 && t.x0 < x1 && t.y1 > y0 && t.y0 < y1) set |= 1 << boxLabels[i];
    }
    return set;
  };

  const probeSide = (box: NormalizedRect, cid: number, side: "left" | "right"): number => {
    const rowTop = Math.max(0, Math.floor(box.y * h));
    const rowBot = Math.min(h - 1, Math.ceil(rectBottom(box) * h));
    const rowSpan = rowBot - rowTop + 1;
    if (rowSpan < 6) return 0;

    const edgeX = side === "left" ? Math.floor(box.x * w) : Math.ceil(rectRight(box) * w);
    const maxStep = side === "left" ? Math.min(maxReachPx, edgeX) : Math.min(maxReachPx, w - 1 - edgeX);
    if (maxStep < 2) return 0;

    const cluster = clusterBounds[cid];
    const aboveRow = Math.max(0, Math.floor(cluster.top * h) - boundCheckPx);
    const belowRow = Math.min(h - 1, Math.ceil(cluster.bottom * h) + boundCheckPx);

    // Coloured ink counts only next to text of the same colour. Looked up on first contact.
    let colors = -1;
    const isInk = (p: number): boolean => {
      const label = bits[p];
      if (label <= 1) return label === 1;
      if (colors < 0) colors = textColorsIn(box);
      return (colors & (1 << label)) !== 0;
    };

    let foundInk = false;
    let firstInk = 0;
    let lastInk = 0;
    let whiteRun = 0;
    let inkMinRow = h;
    let inkMaxRow = -1;
    let leaksAbove = 0;
    let leaksBelow = 0;

    for (let step = 1; step <= maxStep; step++) {
      const x = side === "left" ? edgeX - step : edgeX + step;
      let colHasInk = false;
      for (let y = rowTop; y <= rowBot; y++) {
        if (isInk(y * w + x)) {
          colHasInk = true;
          if (y < inkMinRow) inkMinRow = y;
          if (y > inkMaxRow) inkMaxRow = y;
        }
      }

      if (colHasInk) {
        if (aboveRow < rowTop && isInk(aboveRow * w + x)) leaksAbove++;
        if (belowRow > rowBot && isInk(belowRow * w + x)) leaksBelow++;
        if (!foundInk) {
          foundInk = true;
          firstInk = step;
        }
        lastInk = step;
        whiteRun = 0;
      } else if (!foundInk) {
        if (step > maxGapPx) break;
      } else {
        whiteRun++;
        if (whiteRun >= whiteStopCols) break;
      }
    }

    if (!foundInk || inkMaxRow < inkMinRow) return 0;
    const inkCols = Math.max(1, lastInk - firstInk + 1);
    if (leaksAbove > inkCols * 0.5 && leaksBelow > inkCols * 0.5) return 0;
    if (inkMaxRow - inkMinRow + 1 < rowSpan * 0.42) return 0;

    return Math.min(maxReachPx, lastInk + padPx);
  };

  return rects.map((r, i) => {
    const cid = clusterId[i];
    const leftPx = probeSide(r, cid, "left");
    const rightPx = probeSide(r, cid, "right");
    if (!leftPx && !rightPx) return r;

    let newX = r.x;
    let newRight = rectRight(r);

    // Validate the FULL expanded footprint (including padding!) against ObstacleGrid
    if (leftPx > 0) {
      const candX = Math.max(0, r.x - leftPx / w);
      const expansionSlice: NormalizedRect = { x: candX, y: r.y, width: r.x - candX, height: r.height };
      if (obstacleGrid.isClear(expansionSlice, 1e-4)) {
        newX = candX;
      }
    }
    if (rightPx > 0) {
      const candRight = Math.min(1, newRight + rightPx / w);
      const expansionSlice: NormalizedRect = { x: newRight, y: r.y, width: candRight - newRight, height: r.height };
      if (obstacleGrid.isClear(expansionSlice, 1e-4)) {
        newRight = candRight;
      }
    }

    if (newX === r.x && newRight === rectRight(r)) return r;
    return { x: newX, y: r.y, width: newRight - newX, height: r.height };
  });
}
