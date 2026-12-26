import {
  normalizeCardinalRotation,
  overlap1d,
  rectBottom,
  rectRight,
  unrotateRect,
  unionRects,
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
      const overlapsBodyCount = normalHorizontal.reduce((acc, other) => {
        if (other === run) return acc;
        const ovX = overlap1d(run.rect.x, rectRight(run.rect), other.rect.x, rectRight(other.rect));
        const ovY = overlap1d(run.rect.y, rectBottom(run.rect), other.rect.y, rectBottom(other.rect));
        return acc + (ovX > 0 && ovY > 0 ? 1 : 0);
      }, 0);
      if (maxDim > 0.42 || overlapsBodyCount >= 2) {
        run.isBackground = true;
        continue;
      }
    }

    // 2. Giant horizontal watermark sitting directly behind multiple normal body lines
    if (!run.vertical && !run.rotated && em > medianEm * 3.8 && run.text.trim().length <= 24) {
      let overlapsBodyCount = 0;
      for (const other of normalHorizontal) {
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

/** A column gutter too narrow for the gap limits below, and the stretch of the page it runs down. */
type Gutter = { x: number; minWidth: number; top: number; bottom: number };

/** The narrow gutter that runs through the blank from `left` to `right`, in text that fills `box`. */
function gutterAt(gutters: readonly Gutter[], left: number, right: number, box: NormalizedRect): Gutter | undefined {
  return gutters.find((g) => left < g.x && right > g.x && box.y < g.bottom && rectBottom(box) > g.top);
}

/** The text from `row[from]` outwards up to the first blank of `limit`, and where the rest begins. */
function textBeside(row: readonly InternalRun[], from: number, step: 1 | -1, limit: number) {
  let left = row[from].rect.x;
  let right = rectRight(row[from].rect);
  let chars = 0;
  let text = "";
  let next = from;
  for (; next >= 0 && next < row.length; next += step) {
    const { rect } = row[next];
    if (Math.max(rect.x - right, left - rectRight(rect)) >= limit) break;
    left = Math.min(left, rect.x);
    right = Math.max(right, rectRight(rect));
    chars += row[next].text.length;
    text += ` ${row[next].text}`;
  }
  return { x: left, width: right - left, chars, text, next };
}

/** How a trailing comment starts in a code listing. The next column of a page never does, row after row. */
const COMMENT_RE = /^\s*(#|\/\/|\/\*|;|%|--|▷|⊳)/u;

/**
 * Find gutters about one em wide, such as LaTeX's default 10pt \columnsep. One blank that narrow can be
 * a loose word space, so it takes several rows: long text on both sides of the same x, with the
 * right-hand text starting at one edge. Cells of a table and labels of a list are too short for that.
 * `em` is the text size as a share of the page width, `medianEm` as a share of its height.
 */
function findNarrowGutters(runs: readonly InternalRun[], medianEm: number, em: number): Gutter[] {
  const minWidth = em * 0.5;
  // A gutter from about this width up gets through the limits below without help.
  const wide = Math.max(medianEm * 1.4, 0.016) * 1.25;

  type Side = ReturnType<typeof textBeside>;
  /** A blank in a line: the text on both sides of it, and whatever else the line holds. */
  type Split = { from: number; to: number; left: Side; right: Side; others: Side[]; text: string; box: NormalizedRect };
  const splits: Split[] = [];
  const lines = buildProvisionalLines(runs, medianEm);
  for (const line of lines) {
    const row = [...line.runs].sort((a, b) => a.rect.x - b.rect.x);
    let from = rectRight(row[0].rect);
    for (let i = 1; i < row.length; i++) {
      const to = row[i].rect.x;
      if (to - from >= minWidth) {
        // The text beside a blank ends at the next one nearly as wide, as between the cells of a table.
        // A ragged line leaves a blank much wider than a gutter, so the limit stays under an em. That
        // takes some room: boxes measured from a text layer are a little taller than the font size.
        const limit = Math.min((to - from) * 0.9, em * 0.75);
        const left = textBeside(row, i - 1, -1, limit);
        const right = textBeside(row, i, 1, limit);
        const others: Side[] = [];
        // Only asked of rows with long text on both sides.
        if (Math.min(left.chars, right.chars) >= 20) {
          for (let j = left.next; j >= 0; j = others[others.length - 1].next) others.push(textBeside(row, j, -1, limit));
          for (let j = right.next; j < row.length; j = others[others.length - 1].next) others.push(textBeside(row, j, 1, limit));
        }
        splits.push({ from, to, left, right, others, text: row[i].text, box: line.box });
      }
      from = Math.max(from, rectRight(row[i].rect));
    }
  }
  // Most pages have no such rows and stop here.
  if (splits.filter((r) => Math.min(r.left.chars, r.right.chars) >= 20).length < 5) return [];
  splits.sort((a, b) => a.to - b.to);

  const gutters: Gutter[] = [];
  for (let start = 0, end = 0; start < splits.length; start = end) {
    while (end < splits.length && splits[end].to - splits[start].to <= em * 0.3) end++;
    // The left edge of a column: where the text after several blanks starts.
    if (end - start < 5) continue;
    const edge = splits[(start + end) >> 1].to;
    const probe = edge - minWidth / 2;
    if (gutters.some((g) => Math.abs(g.x - probe) < em)) continue;

    const rows = splits.filter((r) => r.from < probe && r.to > probe);
    const widest = (side: "left" | "right") =>
      rows.map((r) => r[side].width).sort((a, b) => a - b)[Math.floor((rows.length - 1) * 0.9)];
    const left = widest("left");
    const right = widest("right");
    // Columns of text are wide, and about as wide as each other.
    if (Math.min(left, right) < Math.max(0.15, Math.max(left, right) * 0.6)) continue;
    // Rows with a long line on both sides, the right one at the edge or a paragraph indent from it.
    const full = rows.filter(
      (r) =>
        r.to - edge <= em * 2.5 &&
        Math.min(r.left.chars, r.right.chars) >= 20 &&
        r.left.width >= left * 0.75 &&
        r.right.width >= right * 0.75,
    );
    if (full.length < 5 || full.filter((r) => COMMENT_RE.test(r.text)).length * 2 >= full.length) continue;
    // Row labels lined up in a column of their own, where no long line ever starts, make this a table.
    const others = full.flatMap((r) => r.others);
    const column = Math.max(left, right);
    const starts = others.filter((o) => o.chars >= 20 && o.width <= column * 1.25).map((o) => o.x);
    const labels = others.filter(
      (o) => o.chars < 20 && /\p{L}{3}/u.test(o.text) && !starts.some((x) => Math.abs(x - o.x) < em * 0.5),
    );
    if (labels.some((o) => labels.filter((p) => Math.abs(p.x - o.x) < em * 0.5).length > full.length * 0.2)) continue;
    // Justified columns have many long lines ending at their right edge, and few beyond it.
    // Ragged ones are measured from the longest line, and need long lines to be common.
    const ends = full.map((r) => r.from).sort((a, b) => a - b);
    let last = ends.length - 1;
    while (last >= 4 && ends[last] - ends[last - 4] > em * 0.15) last--;
    const flush = ends.filter((x) => x <= ends[last] && ends[last] - x <= em * 0.15).length;
    const justified = flush >= Math.max(5, ends.length * 0.4) && ends.length - 1 - last <= ends.length * 0.25;
    const corridor = edge - ends[justified ? last : ends.length - 1];
    if (corridor >= wide || (!justified && full.length < rows.length * 0.4)) continue;

    const x = edge - Math.min(Math.max(corridor, minWidth), em) / 2;
    // A loose word space is narrower than the gutter it happens to line up with.
    const width = Math.max(minWidth, Math.min(corridor, em) * 0.7);
    const body = rows.filter((r) => r.to - r.from >= width && (r.to - edge <= em * 0.3 || full.includes(r)));
    const top = Math.min(...body.map((r) => r.box.y));
    const bottom = Math.max(...body.map((r) => rectBottom(r.box)));
    // Lines of this stretch that run across it. A few are headings or overlong lines. With many, this is
    // no gutter, or cutting there would chop the columns up, so the page is left as it was.
    const parted = new Set(rows.map((r) => r.box));
    const across = lines.filter(
      ({ box }) => !parted.has(box) && box.x < x && rectRight(box) > x && box.y >= top && rectBottom(box) <= bottom,
    );
    if (across.length > full.length * 0.25) continue;
    gutters.push({ x, minWidth: width, top, bottom });
  }
  return gutters;
}

function findColumnCut(runs: readonly InternalRun[], medianEm: number, gutters: readonly Gutter[]): number | null {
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
    const cutX = (gutterLeft + gutterRight) / 2;
    // At a narrow gutter, what counts is that no line holds together across the blank. The blank itself
    // runs from the furthest reach on one side to the furthest on the other, narrower than in any line.
    if (
      gap < minGutter &&
      !(
        gutterAt(gutters, gutterLeft, gutterRight, bounds) &&
        buildProvisionalLines(runs, medianEm).every((l) => !lineSpansAcross(l.runs, cutX, medianEm, gutters))
      )
    ) {
      continue;
    }

    const leftRuns = runs.filter((r) => rectRight(r.rect) <= cutX);
    const rightRuns = runs.filter((r) => r.rect.x >= cutX);
    if (leftRuns.length < 3 || rightRuns.length < 3) continue;

    const leftBox = unionRects(leftRuns.map((r) => r.rect));
    const rightBox = unionRects(rightRuns.map((r) => r.rect));

    if (leftBox.width < 0.16 || rightBox.width < 0.16) continue;
    if (leftBox.height < medianEm * 2.5 || rightBox.height < medianEm * 2.5) continue;

    const yOverlap = overlap1d(leftBox.y, rectBottom(leftBox), rightBox.y, rectBottom(rightBox));
    if (yOverlap < medianEm * 2.0) continue;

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
function lineSpansAcross(
  lineRuns: readonly InternalRun[],
  cutX: number,
  medianEm: number,
  gutters: readonly Gutter[],
): boolean {
  const sortedX = [...lineRuns].sort((a, b) => a.rect.x - b.rect.x);
  const box = unionRects(sortedX.map((r) => r.rect));
  const maxIntraLineGap = Math.max(medianEm * 1.4, 0.016);
  let curLeft = sortedX[0].rect.x;
  let curRight = rectRight(sortedX[0].rect);

  for (let i = 1; i < sortedX.length; i++) {
    const r = sortedX[i].rect;
    const gutter = gutterAt(gutters, curRight, r.x, box);
    if (r.x - curRight <= maxIntraLineGap && !(gutter && r.x - curRight >= gutter.minWidth)) {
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
function xyCutPartition(runs: InternalRun[], medianEm: number, gutters: readonly Gutter[], depth = 0): InternalRun[][] {
  if (runs.length <= 1 || depth > 8) return runs.length ? [runs] : [];

  // 1. Direct column cut when columns run cleanly across the entire region
  const directColCut = findColumnCut(runs, medianEm, gutters);
  if (directColCut !== null) {
    const left = runs.filter((r) => rectRight(r.rect) <= directColCut);
    const rightSide = runs.filter((r) => r.rect.x >= directColCut);
    if (left.length && rightSide.length && left.length + rightSide.length === runs.length) {
      return [
        ...xyCutPartition(left, medianEm, gutters, depth + 1),
        ...xyCutPartition(rightSide, medianEm, gutters, depth + 1),
      ];
    }
  }

  // 2. Provisional-line spanning discovery: handles both single-span AND fragmented
  //    multi-span full-width titles, abstracts, spanning figures, and footers!
  const regionBox = unionRects(runs.map((r) => r.rect));
  const provLines = buildProvisionalLines(runs, medianEm);
  // Where columns would part: at the narrow gutters inside the region, else at its middle.
  const probes = gutters
    .filter((g) => g.x > regionBox.x && g.x < rectRight(regionBox))
    .filter((g) => g.top < rectBottom(regionBox) && g.bottom > regionBox.y)
    .map((g) => g.x);
  if (!probes.length) probes.push(regionBox.x + regionBox.width / 2);

  // Exclude lines that continuously span across a probe before looking for column gutters
  const nonSpanningRuns: InternalRun[] = [];
  for (const pl of provLines) {
    if (!probes.some((x) => lineSpansAcross(pl.runs, x, medianEm, gutters))) {
      nonSpanningRuns.push(...pl.runs);
    }
  }

  const latentColCut = findColumnCut(nonSpanningRuns, medianEm, gutters);
  if (latentColCut !== null) {
    const spanningLines = provLines.filter((pl) => lineSpansAcross(pl.runs, latentColCut, medianEm, gutters));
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
        return zones.flatMap((zone) => xyCutPartition(zone, medianEm, gutters, depth + 1));
      }
    }
  }

  // 3. Fallback horizontal cut for cleanly separated stacked sections
  const hCut = findHorizontalCut(runs, medianEm);
  if (hCut !== null) {
    const top = runs.filter((r) => r.rect.y + r.rect.height / 2 < hCut);
    const bot = runs.filter((r) => r.rect.y + r.rect.height / 2 >= hCut);
    if (top.length && bot.length) {
      const topHasCol = findColumnCut(top, medianEm, gutters) !== null;
      const botHasCol = findColumnCut(bot, medianEm, gutters) !== null;
      if (topHasCol || botHasCol || depth < 2) {
        return [
          ...xyCutPartition(top, medianEm, gutters, depth + 1),
          ...xyCutPartition(bot, medianEm, gutters, depth + 1),
        ];
      }
    }
  }

  return [runs];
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

  clusters.sort((a, b) => a.crossStart - b.crossStart);
  return clusters.map((cluster) => {
    const rtlMajority = cluster.runs.filter((r) => r.rtl).length > cluster.runs.length / 2;
    const is270 =
      vertical && cluster.runs.filter((r) => Math.round(r.angle / 90) % 4 === 3).length > cluster.runs.length / 2;
    return cluster.runs.sort((a, b) => {
      if (vertical) {
        return is270 ? b.rect.y - a.rect.y || a.rect.x - b.rect.x : a.rect.y - b.rect.y || a.rect.x - b.rect.x;
      }
      return rtlMajority ? b.rect.x - a.rect.x || a.rect.y - b.rect.y : a.rect.x - b.rect.x || a.rect.y - b.rect.y;
    });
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

  for (const open of openers) {
    let close: BracketStack | null = null;
    for (const c of closers) {
      if (c.rect.x < rectRight(open.rect) - medianEm * 0.3) continue;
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
    const row = [...small].filter(
      ({ rect }) =>
        spread(rect, operator) < 0 &&
        Math.abs(side === "below" ? rect.y - rectBottom(edge) : edge.y - rectBottom(rect)) < medianEm * 0.45,
    );
    if (!row.length) return limits;
    // Take in the parts of a limit wider than its operator. Any text it touches is the line it belongs to.
    let box = unionRects(row.map((r) => r.rect));
    for (let i = 0; i < runs.length; i++) {
      const { rect } = runs[i];
      if (row.includes(runs[i]) || runs[i].hanging) continue;
      if (overlap1d(rect.y, rectBottom(rect), box.y, rectBottom(box)) < rect.height * 0.3) continue;
      if (spread(rect, box) > operator.width * 0.1) continue;
      if (!small.has(runs[i])) return limits;
      row.push(runs[i]);
      box = unionRects([box, rect]);
      i = -1;
    }
    if (Math.abs(box.x + box.width / 2 - operator.x - operator.width / 2) > operator.width * 0.25) return limits;
    limits.push(...row);
    edge = box;
    small = new Set([...small].filter((r) => !row.includes(r)));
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

  for (const raw of rawRuns) {
    if (!raw.text.length || !raw.text.trim()) continue;
    if (!(raw.rect.width > 0 && raw.rect.height > 0)) continue;
    const angle = (((raw.angle ?? 0) % 360) + 360) % 360;
    const vertical = Math.round(angle / 90) % 2 !== 0;
    const rotated = angle % 90 !== 0;
    const em = vertical ? raw.rect.width : raw.rect.height;
    if (!rotated && !vertical && !raw.hanging && em > 0) rawHeights.push(em);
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

  const medianEm = median(rawHeights, 0.016);
  classifyBackgroundRuns(usable, medianEm);

  const horizontalRuns = usable.filter((r) => !r.vertical && !r.isBackground);
  const verticalRuns = usable.filter((r) => r.vertical && !r.isBackground);
  const backgroundRuns = usable.filter((r) => r.isBackground);

  const foreground = groupBracketedRows(groupOperatorLimits(horizontalRuns, medianEm), medianEm);
  // The text size as a share of the page width: rect heights are shares of its height.
  const [logicalWidth, logicalHeight] =
    mainRotation % 180 === 0
      ? [viewportSize.width, viewportSize.height]
      : [viewportSize.height, viewportSize.width];
  const gutters = findNarrowGutters(foreground, medianEm, (medianEm * logicalHeight) / logicalWidth);
  const orderedBlocks: Array<{ runs: InternalRun[]; vertical: boolean }> = [];
  for (const part of xyCutPartition(foreground, medianEm, gutters)) {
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
    const blockLeft = Math.min(...block.runs.map((r) => r.rect.x));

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
      const rtlLine = lineRuns.filter((r) => r.rtl).length > lineRuns.length / 2;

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
            gap = rtlLine ? prevRunRect.x - rectRight(r.rect) : r.rect.x - rectRight(prevRunRect);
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
            (prevEndsBreakPunct && /\p{L}/u.test(firstChar)));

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
        prevRunRect = r.rect;
      }

      const lineRect = unionRects(runIndices.map((idx) => finalRuns[idx].rect));
      const lineTall = lineRuns.some((r) => r.hanging);

      // Decide paragraph boundary once (shared between quad-click and clean text extraction!)
      if (prevLineRect) {
        // A tall bracket stretches its line's box, but not the leading around a display equation.
        const tallLine = prevLineTall || lineTall;
        const lineHeight = Math.max(medianEm, tallLine ? 0 : prevLineRect.height, tallLine ? 0 : lineRect.height, 0.006);
        const verticalGap = block.vertical
          ? lineRect.x - rectRight(prevLineRect)
          : lineRect.y - rectBottom(prevLineRect);
        const trimmedPrev = prevLineText.trimEnd();
        const indentStart =
          !block.vertical &&
          lineRect.x - blockLeft >= medianEm * 0.95 &&
          prevLineRect.x - blockLeft < medianEm * 0.5 &&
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
      curParaRunIndices.push(...runIndices);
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
    const advancePx = (it.width ?? 0) * vpScaleX;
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
    if (maxX <= minX || maxY <= minY) continue;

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
