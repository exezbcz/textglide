import { ensureGraphemeRects, runsBackwards } from "./domMeasure.ts";
import {
  boxAxisDelta,
  clamp,
  overlapLen,
  rectBottom,
  rectRight,
  type CardinalRotation,
  type FrameBounds,
} from "./geometry.ts";
import { getWordSegmenter, graphemeOffsets } from "./text.ts";
import type {
  DocCaret,
  LayoutBlock,
  LayoutRun,
  LogicalLine,
  NormalizedRect,
  PageDomIndex,
  PageLayout,
  Point,
} from "./types.ts";

export function compareCarets(a: DocCaret, b: DocCaret): number {
  if (a.page !== b.page) return a.page - b.page;
  if (a.runIndex !== b.runIndex) return a.runIndex - b.runIndex;
  return a.offset - b.offset;
}

export function caretEquals(a: DocCaret | null, b: DocCaret | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.page === b.page && a.runIndex === b.runIndex && a.offset === b.offset;
}

export function orderCarets(anchor: DocCaret, focus: DocCaret): { start: DocCaret; end: DocCaret; forward: boolean } {
  const forward = compareCarets(anchor, focus) <= 0;
  return forward ? { start: anchor, end: focus, forward: true } : { start: focus, end: anchor, forward: false };
}

function weightedBoxDistance(rect: NormalizedRect, p: Point, crossWeight: number, vertical: boolean): number {
  const { dx, dy } = boxAxisDelta(rect, p);
  return Math.hypot(vertical ? dx * crossWeight : dx, vertical ? dy : dy * crossWeight);
}

/**
 * Find the exact grapheme boundary inside a run closest to unrotated logical point `local`: the nearer
 * side of the letter under it. In Arabic or Hebrew a number runs the other way than the letters around
 * it, so each letter follows the direction of the neighbour next to it.
 */
export function caretInRun(
  page: number,
  run: LayoutRun,
  local: Point,
  node?: Text | null,
  frameBounds?: FrameBounds,
  mainRotation: CardinalRotation = 0,
): DocCaret {
  const { offsets, rects } = ensureGraphemeRects(run, node, frameBounds, mainRotation);
  if (!rects.length) {
    return { page, runIndex: run.runIndex, offset: 0, itemIndex: run.itemIndex };
  }

  const first = rects[0];
  const last = rects[rects.length - 1];
  const fcx = first.x + first.width / 2;
  const fcy = first.y + first.height / 2;
  const lcx = last.x + last.width / 2;
  const lcy = last.y + last.height / 2;
  const spanLen = Math.hypot(lcx - fcx, lcy - fcy);
  const rad = (run.angle * Math.PI) / 180;
  const dir = run.rtl ? -1 : 1;
  const axisX = spanLen > 1e-4 ? (lcx - fcx) / spanLen : Math.cos(rad) * dir;
  const axisY = spanLen > 1e-4 ? (lcy - fcy) / spanLen : Math.sin(rad) * dir;

  const target = local.x * axisX + local.y * axisY;

  const centers = rects.map((r) => (r.x + r.width / 2) * axisX + (r.y + r.height / 2) * axisY);
  let nearest = 0;
  let bestDist = Infinity;
  let [from, to] = [Infinity, -Infinity];
  for (let i = 0; i < rects.length; i++) {
    const half = (Math.abs(axisX) * rects[i].width + Math.abs(axisY) * rects[i].height) / 2;
    const dist = Math.max(0, Math.abs(centers[i] - target) - half);
    from = Math.min(from, centers[i] - half);
    to = Math.max(to, centers[i] + half);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = i;
    }
  }
  const center = centers[nearest];
  const fromPrev = nearest > 0 ? center - centers[nearest - 1] : Infinity;
  const toNext = nearest < centers.length - 1 ? centers[nearest + 1] - center : Infinity;
  const backwards = (Math.abs(fromPrev) < Math.abs(toNext) ? fromPrev : toNext) < 0;
  // Past either end is all of it, also when a number stands there that runs the other way
  const bestIdx = target < from ? 0 : target > to ? rects.length : nearest + (target > center !== backwards ? 1 : 0);

  return {
    page,
    runIndex: run.runIndex,
    offset: offsets[bestIdx],
    itemIndex: run.itemIndex,
  };
}

export type ResolvedCaret = {
  caret: DocCaret;
  distance: number;
  dx: number;
  dy: number;
  em: number;
  vertical: boolean;
  directHit: boolean;
  blockId: number;
};

function candidateBlocksForPoint(layout: PageLayout, local: Point, preferredBlockId?: number): LayoutBlock[] {
  const foregroundBlocks = layout.blocks.filter((b) => {
    const firstRun = layout.runs[b.runIndices[0]];
    return firstRun && !firstRun.isBackground;
  });
  if (foregroundBlocks.length <= 1) return layout.blocks;

  const yPad = layout.medianEm * 2.2;
  const inBand = (b: LayoutBlock) => local.y >= b.rect.y - yPad && local.y <= rectBottom(b.rect) + yPad;

  // Stay in the focus column until the pointer reaches a neighbouring column's text edge
  let candidates = foregroundBlocks;
  const focusBlock = foregroundBlocks.find((b) => b.blockId === preferredBlockId);
  if (focusBlock) {
    const f = focusBlock.rect;
    const inFocusColumn = (b: LayoutBlock) =>
      overlapLen(b.rect.x, b.rect.width, f.x, f.width) >= Math.min(b.rect.width, f.width) * 0.5;
    const others = foregroundBlocks.filter((b) => !inFocusColumn(b));
    const level = others.filter(inBand);
    // Past the end of both columns nothing is level with the pointer, but the column still holds
    const neighbours = level.length ? level : others;
    const reached = neighbours.some((b) =>
      b.rect.x > f.x ? local.x >= b.rect.x : local.x <= rectRight(b.rect),
    );
    if (neighbours.length && !reached) candidates = foregroundBlocks.filter(inFocusColumn);
  }

  const bandBlocks = candidates.filter(inBand);

  if (bandBlocks.length >= 2) {
    let bestBlock = bandBlocks[0];
    let bestScore = Infinity;

    for (const block of bandBlocks) {
      const { dx, dy } = boxAxisDelta(block.rect, local);
      const hysteresis = preferredBlockId === block.blockId ? -layout.medianEm * 0.25 : 0;
      const score = dx * 3.2 + dy + hysteresis;
      if (score < bestScore) {
        bestScore = score;
        bestBlock = block;
      }
    }
    return [bestBlock];
  }

  return candidates;
}

/** True for a line with TeX brackets or operators, whose rows and limits all read as one line. */
const holdsTallMath = (layout: PageLayout, line: LogicalLine) =>
  !line.vertical && line.runIndices.some((i) => layout.runs[i].hanging);

type NearestRun = { run: LayoutRun; distance: number };

/** The run of a line that the pointer belongs to, chosen mostly by horizontal distance. */
function nearestRunInLine(
  layout: PageLayout,
  line: LogicalLine,
  local: Point,
  allowBackground: boolean,
): NearestRun | null {
  const nearest = (accept?: (run: LayoutRun) => boolean, rowWeight = 0.5) => {
    let best: NearestRun | null = null;
    for (const runIndex of line.runIndices) {
      const run = layout.runs[runIndex];
      if (!run || (run.isBackground && !allowBackground) || (accept && !accept(run))) continue;
      const { dx, dy } = boxAxisDelta(run.rect, local);
      const distance = dx + dy * rowWeight;
      if (!best || distance < best.distance) best = { run, distance };
    }
    return best;
  };

  const found = nearest();
  if (!found || !holdsTallMath(layout, line)) return found;
  const middle = (r: LayoutRun) => r.rect.x + r.rect.width / 2;

  // Between two brackets the row under the pointer counts first, then the place in that row.
  let left = -Infinity;
  let right = Infinity;
  for (const i of line.runIndices) {
    const { hanging, rect } = layout.runs[i];
    if (!hanging || local.y < rect.y || local.y > rectBottom(rect)) continue;
    if (rectRight(rect) <= local.x) left = Math.max(left, rectRight(rect));
    else if (rect.x >= local.x) right = Math.min(right, rect.x);
  }
  if (left > -Infinity && right < Infinity) {
    const inside = nearest((r) => middle(r) > left && middle(r) < right, 3);
    if (inside) return { run: inside.run, distance: found.distance };
  }
  if (!found.run.hanging) return found;

  // A tall bracket reads before or after every row beside it. Next to the bracket the pointer
  // belongs to whatever stands on its side, or the selection would jump over all the other rows.
  const { rect } = found.run;
  let beside: NearestRun | null = null;
  if (local.x > rectRight(rect)) beside = nearest((r) => middle(r) > rectRight(rect));
  else if (local.x < rect.x) beside = nearest((r) => middle(r) < rect.x);
  return beside && !beside.run.hanging ? { run: beside.run, distance: found.distance } : found;
}

/**
 * Resolve an unrotated normalized 0..1 page coordinate to the best geometric caret.
 */
export function resolveCaretOnPage(
  layout: PageLayout,
  local: Point,
  options: {
    dom?: PageDomIndex | null;
    pageBounds?: FrameBounds;
    preferredBlockId?: number;
    previousLineId?: number;
    allowBackground?: boolean;
  } = {},
): ResolvedCaret | null {
  if (!layout.runs.length) return null;

  const { dom, pageBounds, preferredBlockId, previousLineId, allowBackground = false } = options;

  // 1. Direct hit inside any foreground tight run box wins immediately (tightest overlapping box wins)
  let directRun: LayoutRun | null = null;
  let directArea = Infinity;
  for (let i = 0; i < layout.runs.length; i++) {
    const run = layout.runs[i];
    if (run.isBackground && !allowBackground) continue;
    const r = run.rect;
    if (local.x >= r.x && local.x <= rectRight(r) && local.y >= r.y && local.y <= rectBottom(r)) {
      const area = r.width * r.height;
      if (area < directArea) {
        directArea = area;
        directRun = run;
      }
    }
  }
  if (directRun) {
    const node = dom?.nodesByRun.get(directRun.runIndex);
    return {
      caret: caretInRun(layout.page, directRun, local, node, pageBounds, layout.mainRotation),
      distance: 0,
      dx: 0,
      dy: 0,
      em: directRun.vertical ? directRun.rect.width : directRun.rect.height,
      vertical: directRun.vertical,
      directHit: true,
      blockId: directRun.blockId,
    };
  }

  // 2. Column-aware geometric search for whitespace / margins / near-misses
  const blocks = candidateBlocksForPoint(layout, local, preferredBlockId);
  let bestRun: LayoutRun | null = null;
  let bestScore = Infinity;

  const prevLine = previousLineId !== undefined ? layout.lines[previousLineId] : undefined;
  const softLineRetain =
    prevLine &&
    !prevLine.vertical &&
    local.y >= prevLine.rect.y - prevLine.rect.height * 0.15 &&
    local.y <= rectBottom(prevLine.rect) + prevLine.rect.height * 0.15;

  // 2a. Lock to the horizontal visual line whose vertical band contains local.y.
  // Lines that strictly contain local.y (dyToLine === 0) ALWAYS beat lines only reached via bandPad,
  // and inter-line gaps switch cleanly at the visual midpoint so moving onto line 2 never lags.
  const bandPad = layout.medianEm * 0.25;
  const level: LogicalLine[] = [];
  for (const block of blocks) {
    for (const lineId of block.lineIds) {
      const line = layout.lines[lineId];
      if (!line || line.vertical || !line.runIndices.length) continue;
      if (layout.runs[line.runIndices[0]]?.isBackground && !allowBackground) continue;
      if (local.y >= line.rect.y - bandPad && local.y <= rectBottom(line.rect) + bandPad) level.push(line);
    }
  }

  // A small line can sit level with part of a tall equation (a limit of a sum beside a matrix).
  // It then owns the space around itself, not the whole row across the equation.
  const yieldsToEquation = (line: LogicalLine) => {
    const own = boxAxisDelta(line.rect, local).dx;
    return (
      own > layout.medianEm &&
      level.some(
        (tall) =>
          tall.rect.height > line.rect.height * 1.5 &&
          tall.rect.y <= line.rect.y &&
          rectBottom(tall.rect) >= rectBottom(line.rect) &&
          holdsTallMath(layout, tall) &&
          nearestRunInLine(layout, tall, local, allowBackground)!.distance < own,
      )
    );
  };

  let bestBandLine: LogicalLine | null = null;
  let bestBandContains = false;
  let bestBandScore = Infinity;

  for (const line of level) {
    const lineBottom = rectBottom(line.rect);
    const dyToLine = Math.max(line.rect.y - local.y, local.y - lineBottom, 0);
    const contains = dyToLine === 0;
    if (bestBandContains && !contains) continue;

    const metric = contains ? Math.abs(local.y - (line.rect.y + line.rect.height / 2)) : dyToLine;
    const affinity = softLineRetain && line.lineId === previousLineId ? 0.92 : 1;
    const score = metric * affinity;

    if (((contains && !bestBandContains) || score < bestBandScore) && !yieldsToEquation(line)) {
      bestBandContains = contains;
      bestBandScore = score;
      bestBandLine = line;
    }
  }

  if (bestBandLine) bestRun = nearestRunInLine(layout, bestBandLine, local, allowBackground)?.run ?? null;

  // 2b. Fallback (inter-paragraph vertical gap, vertical/rotated text, or sparse layout)
  if (!bestRun) {
    for (const block of blocks) {
      for (const runIndex of block.runIndices) {
        const run = layout.runs[runIndex];
        if (!run || (run.isBackground && !allowBackground)) continue;
        let score = weightedBoxDistance(run.rect, local, 3.8, run.vertical);
        if (softLineRetain && run.lineId === previousLineId) score *= 0.72;
        if (score < bestScore) {
          bestScore = score;
          bestRun = run;
        }
      }
    }
    // Just outside a tall equation, pick the run as if still inside it.
    const line = bestRun ? layout.lines[bestRun.lineId] : null;
    if (line && holdsTallMath(layout, line)) {
      bestRun = nearestRunInLine(layout, line, local, allowBackground)?.run ?? bestRun;
    }
  }

  if (!bestRun) {
    for (const run of layout.runs) {
      if (run.isBackground && !allowBackground) continue;
      const score = weightedBoxDistance(run.rect, local, 3.8, run.vertical);
      if (score < bestScore) {
        bestScore = score;
        bestRun = run;
      }
    }
  }

  if (!bestRun) return null;

  const { dx, dy } = boxAxisDelta(bestRun.rect, local);
  const node = dom?.nodesByRun.get(bestRun.runIndex);
  return {
    caret: caretInRun(layout.page, bestRun, local, node, pageBounds, layout.mainRotation),
    distance: Math.hypot(dx, dy),
    dx,
    dy,
    em: bestRun.vertical ? bestRun.rect.width : bestRun.rect.height,
    vertical: bestRun.vertical,
    directHit: false,
    blockId: bestRun.blockId,
  };
}

export function pageStartCaret(layout: PageLayout): DocCaret | null {
  const first = layout.runs.find((r) => !r.isBackground) ?? layout.runs[0];
  if (!first) return null;
  return { page: layout.page, runIndex: first.runIndex, offset: 0, itemIndex: first.itemIndex };
}

export function pageEndCaret(layout: PageLayout): DocCaret | null {
  for (let i = layout.runs.length - 1; i >= 0; i--) {
    const r = layout.runs[i];
    if (!r.isBackground) {
      return { page: layout.page, runIndex: r.runIndex, offset: r.text.length, itemIndex: r.itemIndex };
    }
  }
  const last = layout.runs.at(-1);
  if (!last) return null;
  return { page: layout.page, runIndex: last.runIndex, offset: last.text.length, itemIndex: last.itemIndex };
}

function stitchedIndexToCaret(
  layout: PageLayout,
  line: PageLayout["lines"][number],
  stitchedIdx: number,
  isEnd: boolean,
): DocCaret {
  const count = line.runIndices.length;
  const clamped = clamp(stitchedIdx, 0, line.stitchedText.length);

  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (line.runStarts[mid] <= clamped) lo = mid;
    else hi = mid - 1;
  }

  let k = lo;
  if (isEnd && k > 0 && clamped <= line.runStarts[k]) {
    k -= 1;
    const prevRun = layout.runs[line.runIndices[k]];
    return {
      page: layout.page,
      runIndex: prevRun.runIndex,
      offset: prevRun.text.length,
      itemIndex: prevRun.itemIndex,
    };
  }

  const run = layout.runs[line.runIndices[k]];
  return {
    page: layout.page,
    runIndex: run.runIndex,
    offset: clamp(clamped - line.runStarts[k], 0, run.text.length),
    itemIndex: run.itemIndex,
  };
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

/**
 * Expand a caret to the full visual word, crossing PDF.js span boundaries.
 * Backtracks off trailing whitespace OR punctuation (e.g. clicking the right half of `o`
 * in `hello,` selects `hello`, never `,`!).
 */
export function expandCaretToWord(layout: PageLayout, caret: DocCaret): { start: DocCaret; end: DocCaret } {
  const run = layout.runs[caret.runIndex];
  if (!run) return { start: caret, end: caret };
  const line = layout.lines[run.lineId];
  if (!line || !line.stitchedText.length || !line.runIndices.length) return { start: caret, end: caret };

  const idxInLine = caret.runIndex - line.runIndices[0];
  if (idxInLine < 0 || idxInLine >= line.runStarts.length) return { start: caret, end: caret };

  const text = line.stitchedText;
  const rawPos = clamp(line.runStarts[idxInLine] + caret.offset, 0, text.length);

  // If boundary sits between a word character on the left and whitespace/punctuation on the right,
  // prefer the word character on the left!
  const startsWord = /^[\p{L}\p{N}_]/u.test(text.slice(rawPos, rawPos + 2));
  // With the accents that follow it, and as a whole when it takes two units
  const before = startsWord ? null : /[\p{L}\p{N}_]\p{M}*$/u.exec(text.slice(Math.max(0, rawPos - 12), rawPos));
  const probePos = before ? rawPos - before[0].length : rawPos;

  const segmenter = getWordSegmenter();
  let matchedStart = probePos;
  let matchedEnd = probePos;
  let found = false;

  if (segmenter) {
    for (const seg of segmenter.segment(text)) {
      const segStart = seg.index;
      const segEnd = seg.index + seg.segment.length;
      if (probePos >= segStart && probePos < segEnd) {
        matchedStart = segStart;
        matchedEnd = segEnd;
        found = true;
        break;
      }
      if (!found && probePos === segEnd && seg.isWordLike) {
        matchedStart = segStart;
        matchedEnd = segEnd;
      }
    }
  } else {
    // Regex fallback when Intl.Segmenter is unavailable
    let s = probePos;
    let e = probePos;
    while (s > 0 && WORD_CHAR_RE.test(text[s - 1])) s--;
    while (e < text.length && WORD_CHAR_RE.test(text[e])) e++;
    matchedStart = s;
    matchedEnd = Math.max(e, Math.min(text.length, probePos + 1));
  }

  // Split mid-token punctuation surrounded by letters (e.g. "efficient,workflow" -> "efficient")
  // while keeping formatted numbers like "1,000" or "3.14" intact.
  const rawSeg = text.slice(matchedStart, matchedEnd);
  if (/[\p{L}][,;:][\p{L}]/u.test(rawSeg)) {
    const rel = probePos - matchedStart;
    let subStart = 0;
    let subEnd = rawSeg.length;
    for (let i = rel - 1; i >= 0; i--) {
      if (/[,;:]/u.test(rawSeg[i])) {
        subStart = i + 1;
        break;
      }
    }
    for (let i = rel; i < rawSeg.length; i++) {
      if (/[,;:]/u.test(rawSeg[i])) {
        subEnd = i;
        break;
      }
    }
    if (subEnd > subStart) {
      matchedEnd = matchedStart + subEnd;
      matchedStart = matchedStart + subStart;
    }
  }

  const start = stitchedIndexToCaret(layout, line, matchedStart, false);
  const end = stitchedIndexToCaret(layout, line, matchedEnd, true);
  return compareCarets(start, end) <= 0 ? { start, end } : { start: end, end: start };
}

/** Expand a caret to its full visual line (triple-click). */
export function expandCaretToLine(layout: PageLayout, caret: DocCaret): { start: DocCaret; end: DocCaret } {
  const run = layout.runs[caret.runIndex];
  if (!run) return { start: caret, end: caret };
  const line = layout.lines[run.lineId];
  if (!line || !line.runIndices.length) return { start: caret, end: caret };
  const firstRun = layout.runs[line.runIndices[0]];
  const lastRun = layout.runs[line.runIndices[line.runIndices.length - 1]];
  return {
    start: { page: layout.page, runIndex: firstRun.runIndex, offset: 0, itemIndex: firstRun.itemIndex },
    end: { page: layout.page, runIndex: lastRun.runIndex, offset: lastRun.text.length, itemIndex: lastRun.itemIndex },
  };
}

/** Expand a caret to its visual paragraph (quad-click — shares paragraph segmentation with copy!). */
export function expandCaretToParagraph(layout: PageLayout, caret: DocCaret): { start: DocCaret; end: DocCaret } {
  const run = layout.runs[caret.runIndex];
  if (!run) return { start: caret, end: caret };
  const para = layout.paragraphs[run.paragraphId];
  if (!para || !para.runIndices.length) return expandCaretToBlock(layout, caret);
  const firstRun = layout.runs[para.runIndices[0]];
  const lastRun = layout.runs[para.runIndices[para.runIndices.length - 1]];
  return {
    start: { page: layout.page, runIndex: firstRun.runIndex, offset: 0, itemIndex: firstRun.itemIndex },
    end: { page: layout.page, runIndex: lastRun.runIndex, offset: lastRun.text.length, itemIndex: lastRun.itemIndex },
  };
}

/** Expand a caret to its visual XY-Cut block/column. */
export function expandCaretToBlock(layout: PageLayout, caret: DocCaret): { start: DocCaret; end: DocCaret } {
  const run = layout.runs[caret.runIndex];
  if (!run) return { start: caret, end: caret };
  const block = layout.blocks[run.blockId];
  if (!block || !block.runIndices.length) return { start: caret, end: caret };
  const firstRun = layout.runs[block.runIndices[0]];
  const lastRun = layout.runs[block.runIndices[block.runIndices.length - 1]];
  return {
    start: { page: layout.page, runIndex: firstRun.runIndex, offset: 0, itemIndex: firstRun.itemIndex },
    end: { page: layout.page, runIndex: lastRun.runIndex, offset: lastRun.text.length, itemIndex: lastRun.itemIndex },
  };
}

/** Step a caret forward or backward by one grapheme within a page layout (Shift+Left/Right). */
export function stepCaretByGrapheme(layout: PageLayout, caret: DocCaret, delta: -1 | 1): DocCaret | null {
  const run = layout.runs[caret.runIndex];
  if (!run) return null;
  const offsets = (run.graphemeOffsets ??= graphemeOffsets(run.text));
  let idx = offsets.findIndex((o) => o >= caret.offset);
  if (idx < 0) idx = offsets.length - 1;

  const nextIdx = idx + delta;
  if (nextIdx >= 0 && nextIdx < offsets.length) {
    return { page: layout.page, runIndex: run.runIndex, offset: offsets[nextIdx], itemIndex: run.itemIndex };
  }

  let nextRunIdx = caret.runIndex + delta;
  while (nextRunIdx >= 0 && nextRunIdx < layout.runs.length && layout.runs[nextRunIdx].isBackground) {
    nextRunIdx += delta;
  }
  const nextRun = layout.runs[nextRunIdx];
  if (!nextRun) return null;
  const nextOffsets = (nextRun.graphemeOffsets ??= graphemeOffsets(nextRun.text));
  // Land at offset 0 (start of next run) or text.length (end of prev run) when runs have a space gap,
  // else step 1 grapheme in so kerned adjacent spans never take two presses for one boundary.
  const offset =
    delta > 0
      ? nextRun.spaceBefore
        ? 0
        : (nextOffsets[1] ?? nextRun.text.length)
      : run.spaceBefore
        ? nextRun.text.length
        : (nextOffsets[Math.max(0, nextOffsets.length - 2)] ?? 0);
  return { page: layout.page, runIndex: nextRun.runIndex, offset, itemIndex: nextRun.itemIndex };
}

function isBackgroundLine(layout: PageLayout, line: PageLayout["lines"][number] | undefined): boolean {
  return !line?.runIndices.length || Boolean(layout.runs[line.runIndices[0]]?.isBackground);
}

/** Next foreground line in reading order from `fromLineId` (exclusive), or null at the page edge. */
export function adjacentLine(
  layout: PageLayout,
  fromLineId: number,
  delta: -1 | 1,
): PageLayout["lines"][number] | null {
  for (let i = fromLineId + delta; i >= 0 && i < layout.lines.length; i += delta) {
    if (!isBackgroundLine(layout, layout.lines[i])) return layout.lines[i];
  }
  return null;
}

/**
 * Step a caret one word forward (to the end of the next word) or backward (to the start of the
 * previous word), skipping whitespace/punctuation and crossing lines. Null at the page edge.
 */
export function stepCaretByWord(layout: PageLayout, caret: DocCaret, delta: -1 | 1): DocCaret | null {
  const run = layout.runs[caret.runIndex];
  if (!run) return null;
  let line: PageLayout["lines"][number] | null = layout.lines[run.lineId] ?? null;
  if (!line) return null;
  let pos = line.runStarts[caret.runIndex - line.runIndices[0]] + caret.offset;

  while (line) {
    let target = -1;
    for (const [start, end] of wordIntervals(line.stitchedText)) {
      if (delta > 0 && end > pos) {
        target = end;
        break;
      }
      if (delta < 0 && start < pos) target = start;
    }
    if (target >= 0) return stitchedIndexToCaret(layout, line, target, delta > 0);
    line = adjacentLine(layout, line.lineId, delta);
    pos = delta > 0 ? 0 : (line?.stitchedText.length ?? 0);
  }
  return null;
}

function wordIntervals(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const segmenter = getWordSegmenter();
  if (segmenter) {
    for (const seg of segmenter.segment(text)) {
      if (seg.isWordLike || WORD_CHAR_RE.test(seg.segment)) out.push([seg.index, seg.index + seg.segment.length]);
    }
  } else {
    for (const m of text.matchAll(/[\p{L}\p{N}_]+/gu)) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** Zero-thickness caret box in logical page coordinates (vertical runs get a horizontal caret). */
export function caretRect(
  layout: PageLayout,
  caret: DocCaret,
  dom?: PageDomIndex | null,
  frameBounds?: FrameBounds,
): NormalizedRect | null {
  const run = layout.runs[caret.runIndex];
  if (!run) return null;
  const { offsets, rects } = ensureGraphemeRects(run, dom?.nodesByRun.get(run.runIndex), frameBounds, layout.mainRotation);
  const found = offsets.findIndex((o) => o >= caret.offset);
  const boundary = found < 0 ? offsets.length - 1 : found;
  const trailing = boundary >= rects.length;
  const r = rects[trailing ? rects.length - 1 : boundary] ?? run.rect;
  const far = trailing !== runsBackwards(run);
  if (run.vertical) return { x: r.x, y: far ? rectBottom(r) : r.y, width: r.width, height: 0 };
  return { x: far ? rectRight(r) : r.x, y: r.y, width: 0, height: r.height };
}

/** Place a caret on `line` at the inline coordinate `goal` (x for horizontal lines, y for vertical ones). */
export function caretOnLineAt(
  layout: PageLayout,
  line: PageLayout["lines"][number],
  goal: number,
  dom?: PageDomIndex | null,
  frameBounds?: FrameBounds,
): DocCaret {
  let bestRun = layout.runs[line.runIndices[0]];
  let bestGap = Infinity;
  for (const rIdx of line.runIndices) {
    const { rect } = layout.runs[rIdx];
    const gap = line.vertical
      ? Math.max(rect.y - goal, goal - rectBottom(rect), 0)
      : Math.max(rect.x - goal, goal - rectRight(rect), 0);
    if (gap < bestGap) {
      bestGap = gap;
      bestRun = layout.runs[rIdx];
    }
  }
  const { rect } = bestRun;
  const target = line.vertical
    ? { x: rect.x + rect.width / 2, y: goal }
    : { x: goal, y: rect.y + rect.height / 2 };
  return caretInRun(layout.page, bestRun, target, dom?.nodesByRun.get(bestRun.runIndex), frameBounds, layout.mainRotation);
}

/**
 * Step a caret up or down one visual line inside the same page (Shift+ArrowUp/Down).
 * Pass `goalX` to keep the original column across short lines.
 */
export function stepCaretByLine(
  layout: PageLayout,
  caret: DocCaret,
  delta: -1 | 1,
  dom?: PageDomIndex | null,
  frameBounds?: FrameBounds,
  goalX?: number,
): DocCaret | null {
  const run = layout.runs[caret.runIndex];
  if (!run) return null;
  const target = adjacentLine(layout, run.lineId, delta);
  if (!target) return null;
  let goal = goalX;
  if (goal === undefined) {
    const box = caretRect(layout, caret, dom, frameBounds) ?? run.rect;
    goal = target.vertical ? box.y : box.x;
  }
  return caretOnLineAt(layout, target, goal, dom, frameBounds);
}
