import {
  isValidRect,
  normalizeCardinalRotation,
  overlap1d,
  rectBottom,
  rectRight,
  unionRect,
  unionRects,
  unrotateRect,
} from "./geometry.ts";
import { hangingGlyph, placeHangingGlyphs, type BracketSide, type HangingGlyph } from "./hangingGlyphs.ts";
import { buildUtf16Prefixes } from "./text.ts";
import type {
  LayoutBlock,
  LayoutParagraph,
  LayoutRun,
  LogicalLine,
  NormalizedRect,
  PageLayout,
  PdfTextItemLike,
  PdfTextStyles,
} from "./types.ts";

export type RawPositionedRun = {
  itemIndex: number;
  sourceOffset?: number;
  text: string;
  hasEOL?: boolean;
  rect: NormalizedRect;
  /** Span's own rotation angle in degrees (excluding page mainRotation). */
  angle?: number;
  rtl?: boolean;
  /** True for a TeX math-extension glyph whose `rect` was already moved onto its ink. */
  hanging?: boolean;
  /** The PDF's own font for the run and the run's width in em. */
  font?: LayoutRun["font"];
  /** Side of its contents on which such a glyph stands when it is a bracket. */
  bracket?: BracketSide;
};

let layoutVersionCounter = 1;

function median(values: number[], fallback: number): number {
  if (!values.length) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

type InternalRun = Omit<
  LayoutRun,
  "runIndex" | "blockId" | "paragraphId" | "lineId" | "spaceBefore" | "isWatermark"
> & {
  hanging: boolean;
  bracket?: BracketSide;
  /** Rows of runs that this stand-in for a group (see groupBracketedRows) replaces while lines are formed. */
  rows?: InternalRun[][];
  /** Vertical centre that decides the stand-in's line when its box is lopsided. */
  axis?: number;
};

const SINGLE_MATH_DELIM_RE = /^[\s()[\]{}|⟨⟩∫∑∏√⌈⌉⌊⌋]+$/u;

/**
 * Detect genuine background watermarks without falsely flagging chapter headings,
 * cover titles, rotated diagram labels, or tall math delimiters (`(`, `∫`):
 * - Must be angled (`rotated`) AND large (`maxDim > 0.30` or `em > 3.5 * medianEm`) AND
 *   either huge (`maxDim > 0.38`) or overlapping normal prose body runs behind text;
 * - Never flags single-delimiter/operator glyphs.
 */
function classifyBackgroundRuns(runs: InternalRun[], medianEm: number): void {
  const normalHorizontal = runs.filter((r) => !r.vertical && !r.rotated);
  const verticalNormal = runs.filter((r) => r.vertical && !r.rotated);
  const isVerticalBodyPage = verticalNormal.length > normalHorizontal.length * 1.5;
  const bodyBox = normalHorizontal.length ? unionRects(normalHorizontal.map((r) => r.rect)) : null;

  for (const run of runs) {
    if (SINGLE_MATH_DELIM_RE.test(run.text)) {
      run.isBackground = false;
      continue;
    }

    const maxDim = Math.max(run.rect.width, run.rect.height);
    const em = run.vertical ? run.rect.width : run.rect.height;

    // 1. Large diagonal watermark (e.g. tilted "CONFIDENTIAL" behind body prose)
    if (run.rotated && (maxDim > 0.34 || em > medianEm * 3.5)) {
      let overlapsBodyCount = 0;
      for (const other of normalHorizontal) {
        if (maxDim > 0.42 || overlapsBodyCount >= 2) break;
        const ovX = overlap1d(run.rect.x, rectRight(run.rect), other.rect.x, rectRight(other.rect));
        const ovY = overlap1d(run.rect.y, rectBottom(run.rect), other.rect.y, rectBottom(other.rect));
        if (ovX > 0 && ovY > 0) overlapsBodyCount++;
      }
      if (maxDim > 0.42 || overlapsBodyCount >= 2) {
        run.isBackground = true;
        continue;
      }
    }

    // 2. Giant horizontal watermark sitting directly behind multiple normal body lines
    if (!run.vertical && !run.rotated && em > medianEm * 3.8 && run.text.trim().length <= 24) {
      let overlapsBodyCount = 0;
      for (const other of normalHorizontal) {
        if (overlapsBodyCount >= 2) break;
        if (other === run || other.rect.height > medianEm * 2) continue;
        const ovX = overlap1d(run.rect.x, rectRight(run.rect), other.rect.x, rectRight(other.rect));
        const ovY = overlap1d(run.rect.y, rectBottom(run.rect), other.rect.y, rectBottom(other.rect));
        if (ovX > other.rect.width * 0.2 && ovY > other.rect.height * 0.3) overlapsBodyCount++;
      }
      if (overlapsBodyCount >= 2) {
        run.isBackground = true;
        continue;
      }
    }

    // 3. Narrow marginal stamp outside horizontal body extent (e.g. arXiv left-margin stamp),
    //    never triggered on vertical CJK body pages.
    if (
      !isVerticalBodyPage &&
      run.vertical &&
      bodyBox &&
      (rectRight(run.rect) < bodyBox.x - medianEm * 0.5 || run.rect.x > rectRight(bodyBox) + medianEm * 0.5)
    ) {
      run.isBackground = true;
      continue;
    }

    run.isBackground = false;
  }
}

function findHorizontalCut(runs: readonly InternalRun[], medianEm: number): number | null {
  if (runs.length < 2) return null;
  const intervals = runs
    .map((r) => [r.rect.y, rectBottom(r.rect)] as const)
    .sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const [s, e] of intervals) {
    const last = merged.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  if (merged.length < 2) return null;

  const minGap = Math.max(medianEm * 1.45, 0.014);
  let bestCut: number | null = null;
  let bestGap = minGap;
  for (let i = 0; i < merged.length - 1; i++) {
    const gap = merged[i + 1][0] - merged[i][1];
    if (gap > bestGap) {
      bestGap = gap;
      bestCut = (merged[i][1] + merged[i + 1][0]) / 2;
    }
  }
  return bestCut;
}

const lettersOf = (text: string) => text.replace(/[^\p{L}]/gu, "").length;

/** An amount, a year or a share, maybe with a unit: "1,234 CZK", "(12.5%)", "–", but not an exercise: "3. 4 + 5 =". */
const isFigure = ({ text }: InternalRun) =>
  /^(?:(?:\p{Lu}{3}\s)?[^\p{L}\p{N}]*\p{Nd}|[-–—]$)/u.test(text.trim()) && !/\d\s*=|\d\s+[+×÷]\s+\d|__/u.test(text) && lettersOf(text) <= 4;

/** The currency or the unit of an amount, in a run of its own. */
const isUnit = ({ text }: InternalRun) => /^\s*(?:[\p{Sc}%‰]|\p{Lu}{3}|Kč|zł|Ft|kr\.?)\s*$/u.test(text);

/**
 * Whether one side holds figures that belong to the words beside them, as in a balance sheet. That is a table, not two
 * columns. Prose beside a table of numbers is two columns: its lines are long and fill their side. Labels don't, or
 * each of them has its figures at its own height.
 */
function holdsFigures(side: readonly InternalRun[], words: readonly InternalRun[], medianEm: number): boolean {
  const figures = side.filter(isFigure).sort((a, b) => a.rect.y - b.rect.y);
  const needed = Math.max(1, (side.length - Math.min(figures.length, side.filter(isUnit).length)) * 0.75);
  if (figures.length < needed) return false;
  const bands: Array<[number, number]> = [];
  for (const { rect } of [...words].sort((a, b) => a.rect.y - b.rect.y)) {
    const last = bands.at(-1);
    if (last && rect.y <= last[1]) last[1] = Math.max(last[1], rectBottom(rect));
    else bands.push([rect.y, rectBottom(rect)]);
  }
  let band = 0;
  const matched = figures.filter(({ rect }) => {
    while (band < bands.length - 1 && bands[band][1] <= rect.y) band++;
    return bands.slice(band, band + 2).some(([from, to]) => overlap1d(from, to, rect.y, rectBottom(rect)) > rect.height * 0.5);
  });
  if (matched.length < needed) return false;
  const { width } = unionRects(words.map((run) => run.rect));
  if (width < medianEm * 20) return true;
  const lines = buildProvisionalLines(words, medianEm);
  const full = lines.filter((line) => {
    const prose = line.runs.filter((run) => !isFigure(run) && !/(?:\.\s?){4}/u.test(run.text));
    return prose.reduce((sum, run) => sum + run.rect.width, 0) > width * 0.8;
  });
  if (full.length <= lines.length * 0.5) return true;
  // Labels start with a capital or a number, and most lines of a sentence don't
  const labels = full.filter(({ runs }) => /^\s*[\p{Lu}\p{N}]/u.test(runs.reduce((a, b) => (b.rect.x < a.rect.x ? b : a)).text));
  if (labels.length <= full.length * 0.5) return false;
  const middle = ({ y, height }: NormalizedRect) => y + height / 2;
  let next = 0;
  return full.every(({ box }) => {
    while (next < figures.length && middle(figures[next].rect) < middle(box) - medianEm * 0.3) next++;
    return next < figures.length && middle(figures[next].rect) < middle(box) + medianEm * 0.3;
  });
}

function findColumnCut(runs: readonly InternalRun[], medianEm: number): number | null {
  if (runs.length < 6) return null;
  const bounds = unionRects(runs.map((r) => r.rect));
  if (bounds.height < medianEm * 3.8 || bounds.width < 0.42) return null;

  const intervals = runs
    .map((r) => [r.rect.x, rectRight(r.rect)] as const)
    .sort((a, b) => a[0] - b[0]);

  const merged: Array<[number, number]> = [];
  for (const [s, e] of intervals) {
    const last = merged.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  if (merged.length < 2) return null;

  const minGutter = Math.max(medianEm * 1.35, 0.016);
  let bestCut: number | null = null;
  let bestScore = 0;

  for (let i = 0; i < merged.length - 1; i++) {
    const gutterLeft = merged[i][1];
    const gutterRight = merged[i + 1][0];
    const gap = gutterRight - gutterLeft;
    if (gap < minGutter) continue;

    const cutX = (gutterLeft + gutterRight) / 2;
    const leftRuns = runs.filter((r) => rectRight(r.rect) <= cutX);
    const rightRuns = runs.filter((r) => r.rect.x >= cutX);
    if (leftRuns.length < 3 || rightRuns.length < 3) continue;

    const leftBox = unionRects(leftRuns.map((r) => r.rect));
    const rightBox = unionRects(rightRuns.map((r) => r.rect));

    if (leftBox.width < 0.16 || rightBox.width < 0.16) continue;
    if (leftBox.height < medianEm * 2.5 || rightBox.height < medianEm * 2.5) continue;

    const yOverlap = overlap1d(leftBox.y, rectBottom(leftBox), rightBox.y, rectBottom(rightBox));
    if (yOverlap < medianEm * 2.0) continue;
    if (holdsFigures(rightRuns, leftRuns, medianEm) || holdsFigures(leftRuns, rightRuns, medianEm)) continue;

    const balance = Math.min(leftBox.width, rightBox.width) / Math.max(leftBox.width, rightBox.width);
    const score = gap * (0.5 + balance);
    if (score > bestScore) {
      bestScore = score;
      bestCut = cutX;
    }
  }

  return bestCut;
}

/**
 * Group runs into provisional horizontal visual lines (ignoring tall delimiters) so
 * fragmented multi-span headings spanning across a 2-column gutter are recognized as
 * spanning bands before column discovery!
 */
function buildProvisionalLines(runs: readonly InternalRun[], medianEm: number): Array<{ box: NormalizedRect; runs: InternalRun[] }> {
  const sorted = [...runs].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const lines: Array<{ y0: number; y1: number; runs: InternalRun[] }> = [];

  for (const run of sorted) {
    const y0 = run.rect.y;
    const y1 = rectBottom(run.rect);
    const mid = (y0 + y1) / 2;
    let matched: (typeof lines)[number] | null = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (y0 > l.y1 + medianEm * 0.5) break;
      const ov = overlap1d(l.y0, l.y1, y0, y1);
      const minH = Math.min(y1 - y0, l.y1 - l.y0);
      if (ov >= minH * 0.45 || Math.abs(mid - (l.y0 + l.y1) / 2) <= medianEm * 0.35) {
        matched = l;
        break;
      }
    }
    if (matched) {
      matched.runs.push(run);
      if (y1 - y0 <= medianEm * 2) {
        matched.y0 = Math.min(matched.y0, y0);
        matched.y1 = Math.max(matched.y1, y1);
      }
    } else {
      lines.push({ y0, y1, runs: [run] });
    }
  }

  return lines.map((l) => ({ box: unionRects(l.runs.map((r) => r.rect)), runs: l.runs }));
}

/**
 * Check if a provisional line continuously spans across `cutX` (either via a single wide run
 * OR via multiple small fragments with inter-word gaps smaller than a column gutter).
 */
function lineSpansAcross(lineRuns: readonly InternalRun[], cutX: number, medianEm: number): boolean {
  const sortedX = [...lineRuns].sort((a, b) => a.rect.x - b.rect.x);
  const maxIntraLineGap = Math.max(medianEm * 1.4, 0.016);
  let curLeft = sortedX[0].rect.x;
  let curRight = rectRight(sortedX[0].rect);

  for (let i = 1; i < sortedX.length; i++) {
    const r = sortedX[i].rect;
    if (r.x - curRight <= maxIntraLineGap) {
      curRight = Math.max(curRight, rectRight(r));
    } else {
      if (curLeft < cutX && curRight > cutX) return true;
      curLeft = r.x;
      curRight = rectRight(r);
    }
  }
  return curLeft < cutX && curRight > cutX;
}

/**
 * Recursive XY-Cut with provisional-line spanning-band discovery.
 * Emits blocks in exact visual reading order (never re-sorted afterward).
 */
function xyCutPartition(runs: InternalRun[], medianEm: number, depth = 0): InternalRun[][] {
  if (runs.length <= 1 || depth > 8) return runs.length ? [runs] : [];

  // 1. Direct column cut when columns run cleanly across the entire region
  const directColCut = findColumnCut(runs, medianEm);
  if (directColCut !== null) {
    const left = runs.filter((r) => rectRight(r.rect) <= directColCut);
    const rightSide = runs.filter((r) => r.rect.x >= directColCut);
    if (left.length && rightSide.length && left.length + rightSide.length === runs.length) {
      return [
        ...xyCutPartition(left, medianEm, depth + 1),
        ...xyCutPartition(rightSide, medianEm, depth + 1),
      ];
    }
  }

  // 2. Provisional-line spanning discovery: handles both single-span AND fragmented
  //    multi-span full-width titles, abstracts, spanning figures, and footers!
  const regionBox = unionRects(runs.map((r) => r.rect));
  const provLines = buildProvisionalLines(runs, medianEm);
  const approxCenter = regionBox.x + regionBox.width / 2;

  // Exclude lines that continuously span across the middle of the region before probing column gutters
  const nonSpanningRuns: InternalRun[] = [];
  for (const pl of provLines) {
    if (!lineSpansAcross(pl.runs, approxCenter, medianEm)) {
      for (const run of pl.runs) nonSpanningRuns.push(run);
    }
  }

  const latentColCut = findColumnCut(nonSpanningRuns, medianEm);
  if (latentColCut !== null) {
    const spanningLines = provLines.filter((pl) => lineSpansAcross(pl.runs, latentColCut, medianEm));
    if (spanningLines.length > 0 && spanningLines.length < provLines.length) {
      const spanBands: Array<[number, number]> = [];
      for (const sl of spanningLines.sort((a, b) => a.box.y - b.box.y)) {
        const last = spanBands.at(-1);
        if (last && sl.box.y <= last[1] + medianEm * 0.9) {
          last[1] = Math.max(last[1], rectBottom(sl.box));
        } else {
          spanBands.push([sl.box.y, rectBottom(sl.box)]);
        }
      }

      const zones: InternalRun[][] = [];
      let cursorY = -Infinity;
      for (const [bandTop, bandBottom] of spanBands) {
        const before = runs.filter((r) => {
          const cy = r.rect.y + r.rect.height / 2;
          return cy >= cursorY && cy < bandTop;
        });
        if (before.length) zones.push(before);

        const inside = runs.filter((r) => {
          const cy = r.rect.y + r.rect.height / 2;
          return cy >= bandTop && cy <= bandBottom;
        });
        if (inside.length) zones.push(inside);
        cursorY = bandBottom + 1e-6;
      }
      const after = runs.filter((r) => r.rect.y + r.rect.height / 2 >= cursorY);
      if (after.length) zones.push(after);

      if (zones.length > 1) {
        return zones.flatMap((zone) => xyCutPartition(zone, medianEm, depth + 1));
      }
    }
  }

  // 3. Fallback horizontal cut for cleanly separated stacked sections
  const hCut = findHorizontalCut(runs, medianEm);
  if (hCut !== null) {
    const top = runs.filter((r) => r.rect.y + r.rect.height / 2 < hCut);
    const bot = runs.filter((r) => r.rect.y + r.rect.height / 2 >= hCut);
    if (top.length && bot.length) {
      const topHasCol = findColumnCut(top, medianEm) !== null;
      const botHasCol = findColumnCut(bot, medianEm) !== null;
      if (topHasCol || botHasCol || depth < 2) {
        return [
          ...xyCutPartition(top, medianEm, depth + 1),
          ...xyCutPartition(bot, medianEm, depth + 1),
        ];
      }
    }
  }

  return [runs];
}

/** Numbers and signs have no direction of their own, so they don't count. */
function isRtlLine(runs: readonly InternalRun[]): boolean {
  const rtl = runs.filter((r) => r.rtl).length;
  return rtl > 0 && rtl > runs.filter((r) => r.rtl || /\p{L}/u.test(r.text)).length / 2;
}

/**
 * Numbers and foreign words inside of a line from right to left run from left to right, also when they come in pieces.
 * Takes the runs of such a line from the right.
 */
function turnForeignParts(runs: readonly InternalRun[], medianEm: number): InternalRun[] {
  // Any other sign at either end belongs to the text around it: a full stop, a bracket, the hyphen of "ב-2024"
  const isPart = (run: InternalRun) => /[\p{L}\p{N}%‰°$€£]/u.test(run.text);
  const out: InternalRun[] = [];
  for (let from = 0, end = 0; from < runs.length; from = end) {
    end = from + 1;
    if (runs[from].rtl) {
      out.push(runs[from]);
      continue;
    }
    // What follows a foreign word goes with it, as in "iPhone 15". Numbers alone only do without a space
    let to = end;
    while (end < runs.length && !runs[end].rtl) end++;
    for (let k = from; k < end; k++) if (/\p{L}/u.test(runs[k].text)) to = k + 1;
    for (let start = from; start < end; start = to, to++) {
      while (to < end && runs[to - 1].rect.x - rectRight(runs[to].rect) < medianEm * 0.12) to++;
      let [first, last] = [start, to];
      while (first < last && !isPart(runs[first])) first++;
      while (last > first && !isPart(runs[last - 1])) last--;
      for (const part of [runs.slice(start, first), runs.slice(first, last).reverse(), runs.slice(last, to)]) for (const run of part) out.push(run);
    }
  }
  return out;
}

const LONE_ACCENT_RE = /^\s*[ˇ´˚¨ˆ˜`¯]\s*$/u;

/** About how wide the first letter of a run is, or 0 when it starts with something else. Kept, because every accent of a line asks. */
const firstLetters = new WeakMap<InternalRun, number>();
function firstLetterOf(run: InternalRun): number {
  let width = firstLetters.get(run);
  if (width === undefined) {
    // Letters are about as wide as each other, capitals, "m" and "w" wider, and signs and spaces half as wide
    const letters = /^\p{L}/u.test(run.text) ? [...run.text].reduce((sum, sign) => sum + (/\p{L}/u.test(sign) ? 1 : 0.5), 0) : Infinity;
    width = Math.min(run.rect.width, (run.rect.width / letters) * (/^[\p{Lu}mw]/u.test(run.text) ? 1.4 : 1.2));
    firstLetters.set(run, width);
  }
  return width;
}

/**
 * Where a run starts for the order of a line. TeX prints Č from two glyphs when its font has none, and the
 * accent of a wide capital starts further right than the word does. It still comes before that word.
 */
function startInLine(run: InternalRun, line: readonly InternalRun[]): number {
  const { x, width } = run.rect;
  if (!LONE_ACCENT_RE.test(run.text)) return x;
  let base = -Infinity;
  for (const other of line) {
    const from = other.rect.x;
    if (from > base && from < x && x + width / 2 < from + firstLetterOf(other)) base = from;
  }
  return base > -Infinity ? base - 1e-9 : x;
}

/**
 * Baseline-first line clustering:
 * 1. Cluster normal-sized runs first so tall matrix parentheses/integrals NEVER collapse
 *    a 3-row matrix into one column-major line!
 * 2. Attach tall delimiters/operators afterward to the single closest baseline cluster
 *    (or top/middle row of the matrix).
 */
function clusterBlockLines(
  blockRuns: InternalRun[],
  medianEm: number,
  vertical: boolean,
): InternalRun[][] {
  if (!blockRuns.length) return [];

  const crossSize = (r: InternalRun) => (vertical ? r.rect.width : r.rect.height);
  // Hanging glyphs are centred on their line, so they wait for the nearest centreline like tall ones.
  const isTall = (r: InternalRun) => r.hanging || crossSize(r) > medianEm * 2.1;
  const normalRuns = blockRuns.filter((r) => !isTall(r));
  const tallRuns = blockRuns.filter(isTall);

  const primary = normalRuns.length ? normalRuns : blockRuns;
  const deferred = normalRuns.length ? tallRuns : [];

  const sorted = [...primary].sort((a, b) =>
    vertical ? a.rect.x - b.rect.x || a.rect.y - b.rect.y : a.rect.y - b.rect.y || a.rect.x - b.rect.x,
  );

  type LineCluster = {
    runs: InternalRun[];
    crossStart: number;
    crossEnd: number;
    anchorHeight: number;
  };

  const clusters: LineCluster[] = [];

  for (const run of sorted) {
    const cStart = vertical ? run.rect.x : run.rect.y;
    const cEnd = vertical ? rectRight(run.rect) : rectBottom(run.rect);
    const cSize = Math.max(1e-5, cEnd - cStart);
    const cMid = (cStart + cEnd) / 2;

    let bestCluster: LineCluster | null = null;
    let bestOverlap = 0;

    for (let idx = clusters.length - 1; idx >= 0; idx--) {
      const cluster = clusters[idx];
      if (cStart > cluster.crossEnd + medianEm * 1.2) break;

      const ov = overlap1d(cluster.crossStart, cluster.crossEnd, cStart, cEnd);
      const minSize = Math.min(cSize, cluster.crossEnd - cluster.crossStart);
      const ratio = ov / Math.max(1e-5, minSize);
      const clusterMid = (cluster.crossStart + cluster.crossEnd) / 2;
      const centerDelta = Math.abs(cMid - clusterMid);

      const sameLine = ratio >= 0.42 || centerDelta <= Math.max(medianEm * 0.32, cluster.anchorHeight * 0.35);

      const isSmallScript =
        cSize < medianEm * 0.85 && (vertical ? run.rect.height : run.rect.width) < medianEm * 4.5;
      let isAttachedScript = false;
      if (!sameLine && isSmallScript && centerDelta <= Math.max(medianEm * 0.85, cluster.anchorHeight * 0.88)) {
        const inlineStart = vertical ? run.rect.y : run.rect.x;
        const inlineEnd = vertical ? rectBottom(run.rect) : rectRight(run.rect);
        isAttachedScript = cluster.runs.some((existing) => {
          const eStart = vertical ? existing.rect.y : existing.rect.x;
          const eEnd = vertical ? rectBottom(existing.rect) : rectRight(existing.rect);
          return Math.max(eStart - inlineEnd, inlineStart - eEnd, 0) <= medianEm * 0.75;
        });
      }

      if ((sameLine || isAttachedScript) && ov + (sameLine ? 1 : 0) > bestOverlap) {
        bestOverlap = ov + (sameLine ? 1 : 0);
        bestCluster = cluster;
      }
    }

    if (bestCluster) {
      bestCluster.runs.push(run);
      if (cSize <= medianEm * 1.8) {
        bestCluster.crossStart = Math.min(bestCluster.crossStart, cStart);
        bestCluster.crossEnd = Math.max(bestCluster.crossEnd, cEnd);
      }
    } else {
      clusters.push({
        runs: [run],
        crossStart: cStart,
        crossEnd: cEnd,
        anchorHeight: Math.min(cSize, medianEm * 1.8),
      });
    }
  }

  // Attach deferred tall delimiters/operators to the overlapping row with closest centerline
  // (never merging separate matrix rows together!). A row's centerline is the median of its
  // full-size runs, so numerators and scripts sharing the row do not pull it off the main text.
  const centerlines = deferred.length
    ? clusters.map((cluster) => {
        const full = cluster.runs.filter((r) => crossSize(r) >= medianEm * 0.85);
        return median(
          (full.length ? full : cluster.runs).map((r) => (vertical ? r.rect.x : r.rect.y) + crossSize(r) / 2),
          0,
        );
      })
    : [];
  for (const tall of deferred) {
    const cStart = vertical ? tall.rect.x : tall.rect.y;
    const cEnd = vertical ? rectRight(tall.rect) : rectBottom(tall.rect);
    const cMid = tall.axis ?? (cStart + cEnd) / 2;
    let best: LineCluster | null = null;
    let bestDist = Infinity;

    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[i];
      if (overlap1d(cluster.crossStart, cluster.crossEnd, cStart, cEnd) <= 0) continue;
      const dist = Math.abs(centerlines[i] - cMid);
      if (dist < bestDist) {
        bestDist = dist;
        best = cluster;
      }
    }

    if (best) {
      best.runs.push(tall);
    } else {
      clusters.push({ runs: [tall], crossStart: cStart, crossEnd: cEnd, anchorHeight: medianEm });
      centerlines.push(cMid);
    }
  }

  const readsUpward = (runs: InternalRun[]) => vertical && runs.filter((r) => Math.round(r.angle / 90) % 4 === 3).length > runs.length / 2;
  // Text turned to the right has its first line on the right, and so has vertical Chinese or Japanese
  const fromRight = vertical && !readsUpward(blockRuns);
  clusters.sort((a, b) => (fromRight ? b.crossStart - a.crossStart : a.crossStart - b.crossStart));
  return clusters.map((cluster) => {
    const rtlMajority = isRtlLine(cluster.runs);
    const is270 = readsUpward(cluster.runs);
    const starts = new Map(cluster.runs.map((r) => [r, startInLine(r, cluster.runs)]));
    const sorted = cluster.runs.sort((a, b) => {
      if (vertical) {
        return is270 ? b.rect.y - a.rect.y || a.rect.x - b.rect.x : a.rect.y - b.rect.y || a.rect.x - b.rect.x;
      }
      return rtlMajority ? b.rect.x - a.rect.x || a.rect.y - b.rect.y : starts.get(a)! - starts.get(b)! || a.rect.y - b.rect.y;
    });
    return rtlMajority && !vertical ? turnForeignParts(sorted, medianEm) : sorted;
  });
}

type BracketStack = { rect: NormalizedRect; runs: InternalRun[] };

/** Join the pieces TeX stacks into one tall bracket. */
function stackBrackets(runs: readonly InternalRun[], side: BracketSide, medianEm: number): BracketStack[] {
  const stacks: BracketStack[] = [];
  const pieces = runs.filter((r) => r.bracket === side).sort((a, b) => a.rect.y - b.rect.y);
  for (const run of pieces) {
    const { rect } = run;
    const below = stacks.find(
      (s) =>
        Math.abs(s.rect.x - rect.x) < rect.width * 0.25 && Math.abs(rect.y - rectBottom(s.rect)) < medianEm * 0.4,
    );
    if (below) {
      below.rect = unionRects([below.rect, rect]);
      below.runs.push(run);
    } else {
      stacks.push({ rect, runs: [run] });
    }
  }
  return stacks;
}

/**
 * Replace a fraction or matrix between two tall TeX brackets, brackets included, with one
 * stand-in run. Its rows then read inside the line that holds the brackets instead of
 * turning into lines above and below it.
 */
function groupBracketedRows(runs: InternalRun[], medianEm: number): InternalRun[] {
  const closers = stackBrackets(runs, "close", medianEm);
  // Rightmost opener first, so an inner pair is grouped before the pair around it.
  const openers = closers.length ? stackBrackets(runs, "open", medianEm).sort((a, b) => b.rect.x - a.rect.x) : [];
  let current = runs;
  const taken = new Set<InternalRun>();

  for (const open of openers) {
    if (open.runs.some((r) => taken.has(r))) continue;
    let close: BracketStack | null = null;
    for (const c of closers) {
      if (c.runs.some((r) => taken.has(r)) || c.rect.x < rectRight(open.rect) - medianEm * 0.3) continue;
      if (Math.abs(c.rect.y - open.rect.y) > medianEm * 0.3) continue;
      if (Math.abs(c.rect.height - open.rect.height) > medianEm * 0.3) continue;
      if (!close || c.rect.x < close.rect.x) close = c;
    }
    if (!close) continue;
    closers.splice(closers.indexOf(close), 1);

    const box = unionRects([open.rect, close.rect]);
    const ends = new Set([...open.runs, ...close.runs]);
    const inside = current.filter((r) => {
      const cx = r.rect.x + r.rect.width / 2;
      const cy = r.rect.y + r.rect.height / 2;
      return !ends.has(r) && cx > box.x && cx < rectRight(box) && cy > box.y && cy < rectBottom(box);
    });
    const rows = clusterBlockLines(inside, medianEm, false);
    if (rows.length < 2) continue;

    const members = new Set([...ends, ...inside]);
    for (const r of members) taken.add(r);
    const group: InternalRun = {
      ...open.runs[0],
      bracket: undefined,
      rect: unionRects([...members].map((r) => r.rect)),
      rows: [open.runs, ...rows, close.runs],
    };
    current = [...current.filter((r) => !members.has(r)), group];
  }
  return current;
}

/** Sum-like operators, which carry limits above and below. The letters are raw cmex10 codes, see hangingGlyphs.ts. */
const LIMIT_OPERATOR_RE = /^[∑∏∐⋂⋃⋀⋁⨄⨆⨀⨁⨂FGJ-QS-Y[-a]/u;

/** Collect the script-size rows centred right above or below an operator, nearest row first. */
function limitsBeside(
  operator: NormalizedRect,
  side: "above" | "below",
  small: ReadonlySet<InternalRun>,
  runs: readonly InternalRun[],
  medianEm: number,
): InternalRun[] {
  const limits: InternalRun[] = [];
  const spread = (a: NormalizedRect, b: NormalizedRect) => Math.max(a.x - rectRight(b), b.x - rectRight(a));
  let edge = operator;
  for (;;) {
    const row = new Set([...small].filter(
      ({ rect }) =>
        spread(rect, operator) < 0 &&
        Math.abs(side === "below" ? rect.y - rectBottom(edge) : edge.y - rectBottom(rect)) < medianEm * 0.45,
    ));
    if (!row.size) return limits;
    // Take in the parts of a limit wider than its operator. Any text it touches is the line it belongs to.
    let box = unionRects([...row].map((r) => r.rect));
    // Forth and back until nothing is added, so that a long row takes two rounds and not one for each part.
    // What takes many more is no limit
    for (let size = 0, step = 1, round = 0; size !== row.size; step = -step) {
      size = row.size;
      if (++round > 20) return limits;
      for (let i = step > 0 ? 0 : runs.length - 1; i >= 0 && i < runs.length; i += step) {
        const { rect } = runs[i];
        if (row.has(runs[i]) || runs[i].hanging) continue;
        if (overlap1d(rect.y, rectBottom(rect), box.y, rectBottom(box)) < rect.height * 0.3) continue;
        if (spread(rect, box) > operator.width * 0.1) continue;
        if (!small.has(runs[i])) return limits;
        row.add(runs[i]);
        box = unionRect(box, rect);
      }
    }
    if (Math.abs(box.x + box.width / 2 - operator.x - operator.width / 2) > operator.width * 0.25) return limits;
    for (const r of row) limits.push(r);
    edge = box;
    small = new Set([...small].filter((r) => !row.has(r)));
  }
}

/**
 * Replace each big operator that has limits with one stand-in run, so the limits read right
 * after it (lower one first) instead of turning into tiny lines above and below the equation.
 *
 * Skipped when another row of the same equation is level with a limit, such as the numerator of
 * a plain fraction. That row stays a line of its own, and a drag would hop between the two.
 */
function groupOperatorLimits(runs: InternalRun[], medianEm: number): InternalRun[] {
  const operators = runs.filter((r) => r.hanging && !r.bracket && LIMIT_OPERATOR_RE.test(r.text));
  if (!operators.length) return runs;

  const small = new Set(runs.filter((r) => !r.hanging && r.rect.height < medianEm * 0.85));
  const found = operators.map((operator) => {
    const below = limitsBeside(operator.rect, "below", small, runs, medianEm);
    for (const r of below) small.delete(r);
    const above = limitsBeside(operator.rect, "above", small, runs, medianEm);
    for (const r of above) small.delete(r);
    return { operator, below, above, limits: [...below, ...above] };
  });
  const allLimits = new Set(found.flatMap((f) => f.limits));
  const matrices = groupBracketedRows(runs, medianEm).filter((r) => r.rows).map((r) => r.rect);

  const holds = (box: NormalizedRect, { x, y, width, height }: NormalizedRect) =>
    x + width / 2 > box.x && x + width / 2 < rectRight(box) && y + height / 2 > box.y && y + height / 2 < rectBottom(box);

  const groups = new Map<InternalRun, InternalRun>();
  const grouped = new Set<InternalRun>();
  for (const { operator, below, above, limits } of found) {
    if (!limits.length) continue;
    const axis = operator.rect.y + operator.rect.height / 2;

    // Follow the equation left and right along its axis, then look for other rows level with the limits.
    let [left, right] = [operator.rect.x, rectRight(operator.rect)];
    const onAxis = [...runs.map((r) => r.rect), ...matrices].filter((r) => r.y < axis && rectBottom(r) > axis);
    for (const r of onAxis.sort((a, b) => a.x - b.x)) if (r.x < right + medianEm * 1.4) right = Math.max(right, rectRight(r));
    for (const r of onAxis.sort((a, b) => rectRight(b) - rectRight(a))) if (rectRight(r) > left - medianEm * 1.4) left = Math.min(left, r.x);
    const others = matrices.filter((m) => !holds(m, operator.rect));
    const interleaves = runs.some(
      (r) =>
        !r.hanging &&
        !allLimits.has(r) &&
        r.rect.x < right + medianEm &&
        rectRight(r.rect) > left - medianEm &&
        limits.some(
          ({ rect }) =>
            overlap1d(r.rect.y, rectBottom(r.rect), rect.y, rectBottom(rect)) >
            Math.min(r.rect.height, rect.height) * 0.4,
        ) &&
        !others.some((m) => holds(m, r.rect)),
    );
    if (interleaves) continue;

    for (const r of limits) grouped.add(r);
    groups.set(operator, {
      ...operator,
      rect: unionRects([operator.rect, ...limits.map((r) => r.rect)]),
      axis,
      rows: [[operator], ...clusterBlockLines(below, medianEm, false), ...clusterBlockLines(above, medianEm, false)],
    });
  }
  return runs.filter((r) => !grouped.has(r)).map((r) => groups.get(r) ?? r);
}

/** Put the runs of groups back in reading order and note where their rows start. */
function expandGroups(runs: readonly InternalRun[], rowStarts: Set<InternalRun>): InternalRun[] {
  return runs.flatMap((run) => {
    if (!run.rows) return [run];
    // The first row of a matrix follows its bracket without a space, a limit is set apart from its operator.
    const first = run.rows[0][0].bracket ? 2 : 1;
    return run.rows.flatMap((row, i) => {
      const expanded = expandGroups(row, rowStarts);
      if (i >= first && expanded[0].bracket !== "close") rowStarts.add(expanded[0]);
      return expanded;
    });
  });
}

const SENTENCE_END_SET = new Set([".", "!", "?", ":", '"', "'", ")", "]"]);
const BREAK_PUNCT_SET = new Set([",", ";", ":", "!", "?", ")", "]", "}"]);

/**
 * Build a pure, immutable, DOM-free PageLayout from normalized positioned runs
 * already in the unrotated logical page frame.
 */
export function buildPageLayout(
  page: number,
  rawRuns: readonly RawPositionedRun[],
  items?: readonly PdfTextItemLike[],
  options: { mainRotation?: number; viewportSize?: { width: number; height: number } } = {},
): PageLayout {
  const mainRotation = normalizeCardinalRotation(options.mainRotation ?? 0);
  const viewportSize = options.viewportSize ?? { width: 612, height: 792 };

  const usable: InternalRun[] = [];
  const rawHeights: number[] = [];
  const turnedHeights: number[] = [];

  for (const raw of rawRuns) {
    if (!raw.text.length || !raw.text.trim()) continue;
    if (!isValidRect(raw.rect)) continue;
    const angle = Number.isFinite(raw.angle) ? ((raw.angle! % 360) + 360) % 360 : 0;
    const vertical = Math.round(angle / 90) % 2 !== 0;
    const rotated = angle % 90 !== 0;
    const em = vertical ? raw.rect.width : raw.rect.height;
    if (!rotated && !raw.hanging) (vertical ? turnedHeights : rawHeights).push(em);
    usable.push({
      itemIndex: raw.itemIndex,
      sourceOffset: raw.sourceOffset ?? 0,
      text: raw.text,
      hasEOL: Boolean(raw.hasEOL),
      rect: raw.rect,
      angle,
      vertical,
      rotated,
      isBackground: false,
      rtl: Boolean(raw.rtl),
      hanging: Boolean(raw.hanging),
      font: raw.font,
      bracket: raw.bracket,
    });
  }

  const medianEm = median(rawHeights.length ? rawHeights : turnedHeights, 0.016);
  classifyBackgroundRuns(usable, medianEm);

  const horizontalRuns = usable.filter((r) => !r.vertical && !r.isBackground);
  const verticalRuns = usable.filter((r) => r.vertical && !r.isBackground);
  const backgroundRuns = usable.filter((r) => r.isBackground);

  const foreground = groupBracketedRows(groupOperatorLimits(horizontalRuns, medianEm), medianEm);
  const orderedBlocks: Array<{ runs: InternalRun[]; vertical: boolean }> = [];
  for (const part of xyCutPartition(foreground, medianEm)) {
    orderedBlocks.push({ runs: part, vertical: false });
  }
  if (verticalRuns.length) {
    orderedBlocks.push({ runs: verticalRuns, vertical: true });
  }
  if (backgroundRuns.length) {
    orderedBlocks.push({ runs: backgroundRuns, vertical: false });
  }

  const finalRuns: LayoutRun[] = [];
  const lines: LogicalLine[] = [];
  const paragraphs: LayoutParagraph[] = [];
  const blocks: LayoutBlock[] = [];
  const itemToRun = new Map<number, number>();

  for (const block of orderedBlocks) {
    const blockId = blocks.length;
    const rowStarts = new Set<InternalRun>();
    const lineGroups = clusterBlockLines(block.runs, medianEm, block.vertical).map((line) =>
      expandGroups(line, rowStarts),
    );
    const blockLineIds: number[] = [];
    const blockParagraphIds: number[] = [];
    const blockRunIndices: number[] = [];
    const blockBox = unionRects(block.runs.map((r) => r.rect));
    const blockLeft = blockBox.x;

    let curParaLineIds: number[] = [];
    let curParaRunIndices: number[] = [];
    let prevLineRect: NormalizedRect | null = null;
    let prevLineText = "";
    let prevLineTall = false;

    const flushParagraph = () => {
      if (!curParaLineIds.length) return;
      const paragraphId = paragraphs.length;
      for (const lid of curParaLineIds) lines[lid].paragraphId = paragraphId;
      for (const ridx of curParaRunIndices) finalRuns[ridx].paragraphId = paragraphId;
      paragraphs.push({
        paragraphId,
        blockId,
        rect: unionRects(curParaRunIndices.map((idx) => finalRuns[idx].rect)),
        lineIds: curParaLineIds,
        runIndices: curParaRunIndices,
      });
      blockParagraphIds.push(paragraphId);
      curParaLineIds = [];
      curParaRunIndices = [];
    };

    for (const lineRuns of lineGroups) {
      const lineId = lines.length;
      const runIndices: number[] = [];
      const runStarts = new Int32Array(lineRuns.length);
      let stitchedText = "";
      let prevRunRect: NormalizedRect | null = null;
      const rtlLine = isRtlLine(lineRuns);
      /** Where the part before starts, which is several runs when they run from left to right. */
      let partLeft = lineRuns[0].rect.x;

      for (let k = 0; k < lineRuns.length; k++) {
        const r = lineRuns[k];
        const runIndex = finalRuns.length;
        const em = block.vertical ? r.rect.width : r.rect.height;

        // Reading-direction gap calculation (supports both LTR and RTL!)
        let gap = 0;
        if (prevRunRect) {
          if (block.vertical) {
            const is270 = Math.round(r.angle / 90) % 4 === 3;
            gap = is270 ? prevRunRect.y - rectBottom(r.rect) : r.rect.y - rectBottom(prevRunRect);
          } else {
            // An accent and the letter below it are one letter
            const x = LONE_ACCENT_RE.test(r.text) ? Math.min(r.rect.x, lineRuns[k + 1]?.rect.x ?? 1) : r.rect.x;
            gap = x - rectRight(prevRunRect);
            if (rtlLine && r.rect.x <= prevRunRect.x) {
              let last = k;
              while (last + 1 < lineRuns.length && lineRuns[last + 1].rect.x > lineRuns[last].rect.x) last++;
              gap = partLeft - rectRight(lineRuns[last].rect);
              partLeft = r.rect.x;
            }
          }
        }

        const lastChar = stitchedText.length ? stitchedText[stitchedText.length - 1] : "";
        const firstChar = r.text[0] ?? "";
        const prevEndsWs = lastChar === " " || lastChar === "\t" || lastChar === "\u00A0";
        const nextStartsWs = firstChar === " " || firstChar === "\t" || firstChar === "\u00A0";

        // Numeric comma guard: never turn "1," + "000" into "1, 000"
        const isNumericComma =
          lastChar === "," &&
          stitchedText.length >= 2 &&
          /\d/u.test(stitchedText[stitchedText.length - 2]) &&
          /\d/u.test(firstChar);

        const prevEndsBreakPunct = !isNumericComma && BREAK_PUNCT_SET.has(lastChar);
        const spaceBefore =
          stitchedText.length > 0 &&
          !prevEndsWs &&
          !nextStartsWs &&
          (gap > Math.max(medianEm * 0.1, em * 0.11) ||
            rowStarts.has(r) ||
            (prevEndsBreakPunct && /^\p{L}/u.test(r.text)));

        if (spaceBefore) {
          stitchedText += " ";
        }

        runStarts[k] = stitchedText.length;
        stitchedText += r.text;

        const placed: LayoutRun = {
          itemIndex: r.itemIndex,
          sourceOffset: r.sourceOffset,
          text: r.text,
          hasEOL: r.hasEOL,
          rect: r.rect,
          angle: r.angle,
          vertical: r.vertical,
          rotated: r.rotated,
          isBackground: r.isBackground,
          isWatermark: r.isBackground,
          rtl: r.rtl,
          runIndex,
          blockId,
          paragraphId: 0,
          lineId,
          spaceBefore,
        };
        if (r.hanging) placed.hanging = true;
        if (r.font) placed.font = r.font;
        finalRuns.push(placed);
        if (!itemToRun.has(placed.itemIndex)) itemToRun.set(placed.itemIndex, runIndex);
        runIndices.push(runIndex);
        blockRunIndices.push(runIndex);
        prevRunRect = !rtlLine && k > 0 && LONE_ACCENT_RE.test(lineRuns[k - 1].text) ? unionRect(lineRuns[k - 1].rect, r.rect) : r.rect;
      }

      const lineRect = unionRects(runIndices.map((idx) => finalRuns[idx].rect));
      const lineTall = lineRuns.some((r) => r.hanging);

      // Decide paragraph boundary once (shared between quad-click and clean text extraction!)
      if (prevLineRect) {
        // A tall bracket stretches its line's box, but not the leading around a display equation.
        const tallLine = prevLineTall || lineTall;
        const across = (rect: NormalizedRect) => (tallLine ? 0 : block.vertical ? rect.width : rect.height);
        const lineHeight = Math.max(medianEm, across(prevLineRect), across(lineRect), 0.006);
        const verticalGap = block.vertical
          ? Math.max(lineRect.x - rectRight(prevLineRect), prevLineRect.x - rectRight(lineRect))
          : lineRect.y - rectBottom(prevLineRect);
        const indentOf = (rect: NormalizedRect) => (rtlLine ? rectRight(blockBox) - rectRight(rect) : rect.x - blockLeft);
        const trimmedPrev = prevLineText.trimEnd();
        const indentStart =
          !block.vertical &&
          indentOf(lineRect) >= medianEm * 0.95 &&
          indentOf(prevLineRect) < medianEm * 0.5 &&
          trimmedPrev.length > 0 &&
          SENTENCE_END_SET.has(trimmedPrev[trimmedPrev.length - 1]);

        // The brackets of a displayed equation reach down to the next line and hide the space between
        // them. A capital letter back at the margin is a new sentence there, "where x is" is not.
        const afterDisplay =
          !block.vertical &&
          prevLineTall &&
          !lineTall &&
          prevLineRect.x - blockLeft > medianEm * 3 &&
          lineRect.x - blockLeft < medianEm * 0.5 &&
          /^\s*\p{Lu}/u.test(stitchedText);

        if (verticalGap > lineHeight * 0.78 || indentStart || afterDisplay) {
          flushParagraph();
        }
      }

      lines.push({
        lineId,
        blockId,
        paragraphId: 0,
        vertical: block.vertical,
        rect: lineRect,
        runIndices,
        stitchedText,
        runStarts,
      });
      blockLineIds.push(lineId);
      curParaLineIds.push(lineId);
      for (const idx of runIndices) curParaRunIndices.push(idx);
      prevLineRect = lineRect;
      prevLineText = stitchedText;
      prevLineTall = lineTall;
    }

    flushParagraph();

    blocks.push({
      blockId,
      rect: unionRects(blockRunIndices.map((idx) => finalRuns[idx].rect)),
      lineIds: blockLineIds,
      paragraphIds: blockParagraphIds,
      runIndices: blockRunIndices,
    });
  }

  return {
    page,
    mainRotation,
    viewportSize,
    runs: finalRuns,
    lines,
    paragraphs,
    blocks,
    itemToRun,
    medianEm,
    utf16Prefixes: items ? buildUtf16Prefixes(items) : undefined,
    version: layoutVersionCounter++,
  };
}

/**
 * Headless layout builder directly from PDF.js `page.getTextContent()` and `page.getViewport({ scale })`.
 * Enables `loadPageLayout` for unvisited virtualized pages in 3 lines of consumer code!
 */
export function buildPageLayoutFromTextContent(
  page: number,
  textContent: { items: readonly unknown[]; styles?: PdfTextStyles },
  viewport: { width: number; height: number; rotation?: number; transform?: readonly number[] },
): PageLayout {
  const vpW = viewport.width || 612;
  const vpH = viewport.height || 792;
  const vt = viewport.transform ?? [1, 0, 0, -1, 0, vpH];
  const mainRotation = normalizeCardinalRotation(viewport.rotation ?? 0);

  const items: PdfTextItemLike[] = [];
  const rawRuns: RawPositionedRun[] = [];
  const hanging = new Map<RawPositionedRun, HangingGlyph & { em: number }>();
  const [logicalW, logicalH] = mainRotation % 180 === 0 ? [vpW, vpH] : [vpH, vpW];

  for (let i = 0; i < textContent.items.length; i++) {
    const it = textContent.items[i] as {
      str?: string;
      hasEOL?: boolean;
      transform?: number[];
      width?: number;
      height?: number;
      dir?: string;
      fontName?: string;
    };
    // Preserve exact 1:1 original index parity with `textContent.items` (matching domMeasure.ts!)
    if (typeof it?.str !== "string") {
      items.push({ str: "", hasEOL: false });
      continue;
    }
    const itemIndex = i;
    items.push({ str: it.str, hasEOL: Boolean(it.hasEOL) });

    if (!it.str.trim() || !Array.isArray(it.transform) || it.transform.length < 6) continue;
    const [a, b, c, d, e, f] = it.transform;

    // Compose viewport transform * text item transform to get exact screen-space basis vectors
    const m0 = vt[0] * a + vt[2] * b;
    const m1 = vt[1] * a + vt[3] * b;
    const m2 = vt[0] * c + vt[2] * d;
    const m3 = vt[1] * c + vt[3] * d;
    const tx = vt[0] * e + vt[2] * f + vt[4];
    const ty = vt[1] * e + vt[3] * f + vt[5];

    const basisXLen = Math.hypot(m0, m1) || 1;
    const basisYLen = Math.hypot(m2, m3) || 1;
    const vpScaleX = Math.hypot(vt[0], vt[1]) || 1;
    const vpScaleY = Math.hypot(vt[2], vt[3]) || 1;
    const hPx = Math.max(1, (it.height ?? 0) * vpScaleY || basisYLen);
    const advancePx = Number.isFinite(it.width) ? it.width! * vpScaleX : 0;
    const glyph = hangingGlyph(it.str, advancePx / hPx || undefined, it.fontName ? textContent.styles?.[it.fontName] : undefined);
    const wPx = Math.max(1, advancePx || (glyph ? glyph.sizes[0].width * hPx : basisXLen * it.str.length * 0.5));

    // Transform the 4 corners of the glyph box along its true rotated axes (exact at 0°/90°/180°/270° and arbitrary angles!)
    const ux = (m0 / basisXLen) * wPx;
    const uy = (m1 / basisXLen) * wPx;
    const vx = (m2 / basisYLen) * hPx;
    const vy = (m3 / basisYLen) * hPx;

    const xs = [tx, tx + ux, tx + vx, tx + ux + vx];
    const ys = [ty, ty + uy, ty + vy, ty + uy + vy];
    const minX = Math.max(0, Math.min(vpW, Math.min(...xs)));
    const maxX = Math.max(0, Math.min(vpW, Math.max(...xs)));
    const minY = Math.max(0, Math.min(vpH, Math.min(...ys)));
    const maxY = Math.max(0, Math.min(vpH, Math.max(...ys)));
    if (!(maxX > minX && maxY > minY)) continue;

    const screenAngle = (Math.atan2(m1, m0) * 180) / Math.PI;
    const ownAngle = (((screenAngle - mainRotation) % 360) + 360) % 360;

    const screenRect: NormalizedRect = {
      x: minX / vpW,
      y: minY / vpH,
      width: (maxX - minX) / vpW,
      height: (maxY - minY) / vpH,
    };

    const raw: RawPositionedRun = {
      itemIndex,
      text: it.str,
      hasEOL: Boolean(it.hasEOL),
      rect: unrotateRect(screenRect, mainRotation),
      angle: ownAngle,
      rtl: it.dir === "rtl",
    };
    rawRuns.push(raw);
    if (glyph) {
      const sideways = Math.round(ownAngle / 90) % 2 !== 0;
      hanging.set(raw, { ...glyph, em: hPx / (sideways ? logicalW : logicalH) });
    }
  }

  if (hanging.size) placeHangingGlyphs(rawRuns, hanging, 1, logicalH / logicalW);

  return buildPageLayout(page, rawRuns, items, {
    mainRotation,
    viewportSize: { width: vpW, height: vpH },
  });
}
