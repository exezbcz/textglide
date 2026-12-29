import { ensureGraphemeRects } from "./domMeasure.ts";
import {
  clientRectToLogical,
  isValidRect,
  ObstacleGrid,
  overlapLen,
  rectBottom,
  rectRight,
  rotateRectToScreen,
  unionRect,
  type CardinalRotation,
  type FrameBounds,
} from "./geometry.ts";
import { forEachRunSlice } from "./text.ts";
import type { LayoutRun, NormalizedRect, PageDomIndex, PageLayout } from "./types.ts";

export type HighlightBoxInput = NormalizedRect & { mathLike?: boolean; blockId?: number };

export type PageHighlightGeometry = {
  /** Grouped highlight rects in screen-space 0..1 page coordinates. */
  rects: NormalizedRect[];
  /** Screen-space unselected obstacles (including partial endpoint runs!) for ink probe & silhouette safety. */
  obstacles: NormalizedRect[];
};

/**
 * Group selected glyph rectangles into clean, obstacle-safe highlight regions.
 *
 * - Preserves `blockId` across both horizontal and vertical passes (never bridges across XY-Cut columns).
 * - Prevents delimiter contagion: `delimiter` applies only to narrow tall boxes, never sticking onto
 *   wide merged regions so ordinary paragraphs below an equation never turn into solid slabs.
 * - Uses `ObstacleGrid` for O(local) obstacle checks on dense 5,000+ span pages.
 */
export function groupHighlightRects(
  selected: readonly HighlightBoxInput[],
  page: { width: number; height: number },
  unselected: readonly NormalizedRect[] = [],
  vertical = false,
  referenceEmPx?: number,
): NormalizedRect[] {
  if (vertical) {
    const transpose = (r: HighlightBoxInput): HighlightBoxInput => ({
      x: r.y,
      y: r.x,
      width: r.height,
      height: r.width,
      mathLike: r.mathLike,
      blockId: r.blockId,
    });
    return groupHighlightRects(
      selected.map(transpose),
      { width: page.height, height: page.width },
      unselected.map(transpose),
      false,
      referenceEmPx,
    ).map(transpose);
  }

  if (!(page.width > 0 && page.height > 0)) return [];

  const toPx = (r: HighlightBoxInput): HighlightBoxInput => ({
    x: r.x * page.width,
    y: r.y * page.height,
    width: r.width * page.width,
    height: r.height * page.height,
    mathLike: r.mathLike,
    blockId: r.blockId,
  });

  // Text printed several times over itself, as some programs do for bold, is one box
  const places = new Set<string>();
  const isFirst = (r: HighlightBoxInput) => {
    const place = [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 8)).join() + `,${r.blockId}`;
    return !places.has(place) && Boolean(places.add(place));
  };
  const boxes = selected.filter(isValidRect).map(toPx).filter(isFirst).sort((a, b) => a.y - b.y || a.x - b.x);
  if (!boxes.length) return [];

  const obstacles = unselected.filter(isValidRect).map(toPx);
  let em: number;
  if (referenceEmPx !== undefined && Number.isFinite(referenceEmPx) && referenceEmPx > 0) {
    em = Math.max(4, referenceEmPx);
  } else {
    const shortSides = boxes.map((r) => Math.min(r.width, r.height)).sort((a, b) => a - b);
    const proseHeights = boxes.filter((r) => r.width >= r.height).map((r) => r.height).sort((a, b) => a - b);
    const samples = proseHeights.length ? proseHeights : shortSides;
    em = Math.max(4, samples[Math.floor(samples.length / 2)]);
  }
  const tol = Math.max(0.25, em * 0.08);
  const maxStackGap = em * 1.25;

  const obstacleGrid = new ObstacleGrid(obstacles, em * 2);

  type Region = {
    box: NormalizedRect;
    /** True ONLY while this region itself is a narrow tall delimiter (never contagious to wide slabs!). */
    isNarrowDelimiter: boolean;
    mathLike: boolean;
    blockId: number | undefined;
  };
  /** Merge `next` with `candidate` when they belong together and the union covers no obstacle. */
  const tryMerge = (candidate: Region, next: Region, allowStacks: boolean): Region | null => {
    if (candidate.blockId !== undefined && next.blockId !== undefined && candidate.blockId !== next.blockId) {
      return null;
    }

    const a = candidate.box;
    const b = next.box;
    const gapX = Math.max(a.x - rectRight(b), b.x - rectRight(a), 0);
    const gapY = Math.max(a.y - rectBottom(b), b.y - rectBottom(a), 0);
    const xOverlap = overlapLen(a.x, a.width, b.x, b.width);
    const yOverlap = overlapLen(a.y, a.height, b.y, b.height);
    const minWidth = Math.min(a.width, b.width);
    const maxWidth = Math.max(a.width, b.width);

    // 1. Adjacent on the same visual line (allow wider \qquad math gaps within the same block)
    const sameBlockKnown = candidate.blockId !== undefined && candidate.blockId === next.blockId;
    const maxGapX = em * (candidate.isNarrowDelimiter || next.isNarrowDelimiter ? 2.6 : sameBlockKnown ? 3.2 : 1.3);
    const adjacent = yOverlap > tol && gapX <= maxGapX;
    if (!adjacent && !allowStacks) return null;

    // 2. Stacked math components (fractions, scripts, narrow delimiters) — never merges prose lines
    const narrowMathStack =
      candidate.isNarrowDelimiter ||
      next.isNarrowDelimiter ||
      (candidate.mathLike && next.mathLike && maxWidth <= em * 3.2 && gapY <= em * 0.65);

    const centerOffset = Math.abs(a.x + a.width / 2 - (b.x + b.width / 2));
    const bothNarrowerThanColumn = maxWidth < page.width * 0.34;
    const leftAlignedProse = Math.abs(a.x - b.x) < em * 0.35 && Math.abs(rectRight(a) - rectRight(b)) > em * 1.2;

    const wideFractionStack =
      !leftAlignedProse &&
      bothNarrowerThanColumn &&
      xOverlap >= minWidth * 0.55 &&
      gapY > 0 &&
      gapY <= em * 0.9 &&
      centerOffset <= Math.max(em * 0.85, maxWidth * 0.14) &&
      ((candidate.mathLike && next.mathLike) ||
        (a.height <= em * 1.2 && b.height <= em * 1.2 && gapY <= em * 0.65 && Math.abs(a.x - b.x) > em * 0.2));

    const stacked = (narrowMathStack || wideFractionStack) && xOverlap > tol && gapY <= maxStackGap;
    if (!adjacent && !stacked) return null;

    const merged = unionRect(a, b);
    if (!obstacleGrid.isClear(merged, tol)) return null;
    return {
      box: merged,
      // Delimiter flag clears as soon as merged region becomes wider than a delimiter!
      isNarrowDelimiter: (candidate.isNarrowDelimiter || next.isNarrowDelimiter) && merged.width <= em * 2.2,
      mathLike: (candidate.mathLike && next.mathLike) || wideFractionStack,
      blockId: candidate.blockId ?? next.blockId,
    };
  };

  /** Merge regions, given in top-to-bottom order, until nothing changes. */
  const mergeRegions = (input: readonly Region[], allowStacks: boolean): Region[] => {
    const reach = allowStacks ? maxStackGap : 0;
    const done: Region[] = [];
    let active: Region[] = [];
    let sinceRetire = 0;

    for (let next of input) {
      // Input is sorted by top edge, so a region that ends above this one's reach is finished.
      // Setting those aside keeps dense pages close to linear.
      if (++sinceRetire >= 32) {
        sinceRetire = 0;
        const top = next.box.y - reach;
        active = active.filter((region) => rectBottom(region.box) >= top || !done.push(region));
      }

      for (let i = 0; i < active.length; ) {
        const merged = tryMerge(active[i], next, allowStacks);
        if (merged) {
          next = merged;
          active.splice(i, 1);
          i = 0;
        } else {
          i += 1;
        }
      }
      active.push(next);
    }
    return [...done, ...active].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  };

  const singles = boxes.map((box): Region => {
    const isNarrowDelimiter = box.height > em * 1.55 && box.width < em * 1.6;
    const isScriptSize = box.height < em * 0.82 && box.width <= em * 3.0;
    return {
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      isNarrowDelimiter,
      mathLike: Boolean(box.mathLike) || isNarrowDelimiter || isScriptSize,
      blockId: box.blockId,
    };
  });

  // Whole lines first: half of a prose line can look like the denominator of a short line above it.
  const regions = mergeRegions(mergeRegions(singles, false), true);

  return regions.map(({ box }) => ({
    x: box.x / page.width,
    y: box.y / page.height,
    width: box.width / page.width,
    height: box.height / page.height,
  }));
}

function runSliceRects(
  run: LayoutRun,
  from: number,
  to: number,
  node?: Text | null,
  frameBounds?: FrameBounds,
  mainRotation: CardinalRotation = 0,
): NormalizedRect[] {
  if (to <= from) return [];
  if (!run.text.slice(from, to).trim()) return [];

  if (from === 0 && to === run.text.length && !run.rotated) {
    return [run.rect];
  }

  // Several boxes for mixed-direction text; a run with a known font is always a single one
  // A host that cuts text up in place leaves a shorter node here
  if (node && node.isConnected && to <= node.length && !run.hanging && !run.font && frameBounds && frameBounds.width > 0 && frameBounds.height > 0) {
    const range = node.ownerDocument.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    const out: NormalizedRect[] = [];
    for (const box of Array.from(range.getClientRects())) {
      const logical = clientRectToLogical(box, frameBounds, mainRotation);
      if (logical) out.push(logical);
    }
    if (out.length) return out;
  }

  const { offsets, rects } = ensureGraphemeRects(run, node, frameBounds, mainRotation);
  let merged: NormalizedRect | null = null;
  for (let i = 0; i < rects.length; i++) {
    if (offsets[i + 1] <= from || offsets[i] >= to) continue;
    merged = merged ? unionRect(merged, rects[i]) : rects[i];
  }
  return merged ? [merged] : [];
}

const MATH_SYMBOL_RE = /[=+×÷∑∫√≤≥≠∞⟨⟩∂∇λμσπφωΓΔ]/u;

/**
 * Compute obstacle-safe grouped highlight rects AND exact screen-space obstacles
 * (including unselected prefixes/suffixes of partial boundary runs!).
 */
export function computePageHighlightGeometry(
  layout: PageLayout,
  startRunIndex: number,
  startOffset: number,
  endRunIndex: number,
  endOffset: number,
  pageSize: { width: number; height: number },
  dom?: PageDomIndex | null,
  frameBounds?: FrameBounds,
): PageHighlightGeometry {
  if (startRunIndex > endRunIndex || (startRunIndex === endRunIndex && startOffset >= endOffset)) {
    return { rects: [], obstacles: [] };
  }

  const logicalSize =
    layout.mainRotation === 90 || layout.mainRotation === 270
      ? { width: pageSize.height, height: pageSize.width }
      : pageSize;

  const horizontal: HighlightBoxInput[] = [];
  const vertical: HighlightBoxInput[] = [];
  const unselectedLogical: NormalizedRect[] = [];
  const selectedSet = new Set<number>();

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const trackEnvelope = (rects: readonly NormalizedRect[]) => {
    for (const r of rects) {
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      const rx = rectRight(r);
      const by = rectBottom(r);
      if (rx > maxX) maxX = rx;
      if (by > maxY) maxY = by;
    }
  };

  forEachRunSlice(
    layout,
    startRunIndex,
    startOffset,
    endRunIndex,
    endOffset,
    (run, from, to) => {
      selectedSet.add(run.runIndex);
      const node = dom?.nodesByRun.get(run.runIndex);
      const selRects = runSliceRects(run, from, to, node, frameBounds, layout.mainRotation);
      trackEnvelope(selRects);

      // Flag genuine compact scripts / math-symbol runs, NOT large headings!
      const isNarrowMath =
        run.rect.height < layout.medianEm * 0.84 ||
        (run.rect.width < 0.25 && MATH_SYMBOL_RE.test(run.text));

      for (const r of selRects) {
        const box: HighlightBoxInput = { ...r, mathLike: isNarrowMath, blockId: run.blockId };
        if (run.vertical) vertical.push(box);
        else horizontal.push(box);
      }

      // The space beside a cut belongs to nobody, so the highlight's padding may use it
      const before = run.text.slice(0, from).trimEnd().length;
      const after = run.text.length - run.text.slice(to).trimStart().length;
      unselectedLogical.push(
        ...runSliceRects(run, 0, before, node, frameBounds, layout.mainRotation),
        ...runSliceRects(run, after, run.text.length, node, frameBounds, layout.mainRotation),
      );
    },
    { includeBackground: startRunIndex === endRunIndex },
  );

  if (!horizontal.length && !vertical.length) return { rects: [], obstacles: [] };

  const pad = Math.max(layout.medianEm * 2.0, 0.018);
  for (let i = 0; i < layout.runs.length; i++) {
    const run = layout.runs[i];
    if (selectedSet.has(run.runIndex) || run.isBackground) continue;
    const r = run.rect;
    if (rectRight(r) < minX - pad || r.x > maxX + pad || rectBottom(r) < minY - pad || r.y > maxY + pad) {
      continue;
    }
    unselectedLogical.push(r);
  }

  const referenceEmPx = layout.medianEm > 0 ? layout.medianEm * logicalSize.height : undefined;
  const groupedLogical = [
    ...groupHighlightRects(horizontal, logicalSize, unselectedLogical, false, referenceEmPx),
    ...groupHighlightRects(vertical, logicalSize, unselectedLogical, true, referenceEmPx),
  ];

  const toScreen = (r: NormalizedRect) =>
    layout.mainRotation === 0 ? r : rotateRectToScreen(r, layout.mainRotation);

  return {
    rects: groupedLogical.map(toScreen),
    obstacles: unselectedLogical.map(toScreen),
  };
}

/** Backwards-compatible convenience returning only grouped rects. */
export function computePageHighlightRects(
  layout: PageLayout,
  startRunIndex: number,
  startOffset: number,
  endRunIndex: number,
  endOffset: number,
  pageSize: { width: number; height: number },
  dom?: PageDomIndex | null,
  frameBounds?: FrameBounds,
): NormalizedRect[] {
  return computePageHighlightGeometry(
    layout,
    startRunIndex,
    startOffset,
    endRunIndex,
    endOffset,
    pageSize,
    dom,
    frameBounds,
  ).rects;
}
