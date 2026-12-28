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
import { buildUtf16Prefixes, isRtlText, joinPieces } from "./text.ts";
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
  /** The lower row of a fraction starts here (see readByRows). */
  startsRow?: boolean;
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

type Words = Pick<InternalRun, "text" | "rect">;

/** An amount, a year or a share, maybe with a unit: "1,234 CZK", "(12.5%)", "–", but not an exercise: "3. 4 + 5 =". */
const isFigure = ({ text }: Words) =>
  /^(?:(?:\p{Lu}{3}\s)?[^\p{L}\p{N}]*\p{Nd}|[-–—]$)/u.test(text.trim()) && !/\d\s*=|\d\s+[+×÷]\s+\d|__/u.test(text) && lettersOf(text) <= 4;

/** The currency or the unit of an amount, in a run of its own. */
const isUnit = ({ text }: Words) => /^\s*(?:[\p{Sc}%‰]|\p{Lu}{3}|Kč|zł|Ft|kr\.?)\s*$/u.test(text);

/**
 * Whether one side holds figures that belong to the words beside them, as in a balance sheet. That is a table, not two
 * columns. Prose beside a table of numbers is two columns: its lines are long and fill their side. Labels don't, or
 * each of them has its figures at its own height.
 */
function holdsFigures(runs: readonly InternalRun[], words: readonly InternalRun[], medianEm: number): boolean {
  // Not worth joining what holds no digits at all
  if (!runs.some(isFigure)) return false;
  const side = buildProvisionalLines(runs, medianEm).flatMap((line) => joinPieces(line.runs.sort((a, b) => a.rect.x - b.rect.x)));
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

/** A capital or a number, but not that of a list: "1. Solve", "a) Solve". */
const CELL_RE = /^\s*(?:\p{Lu}|\p{N}(?!\p{N}*[.)]\s))/u;

/**
 * The least pitch of the rows of a table, in letter heights. Text is set at up to 1.25 times its size, and a browser
 * measures letters up to a sixth higher than that, for it rounds their boxes to whole pixels.
 */
const ROW_PITCH = 1.25;

/**
 * Whether the two sides are the rows of a table of words. Each line of one has its line on the other, starts like a cell,
 * ends without a stop and stands clear of the next one, which lists and names side by side don't. Neither do two forms
 * to sign, with the same words on both sides.
 */
function holdsRows(left: readonly InternalRun[], right: readonly InternalRun[], medianEm: number): boolean {
  const sides: Array<Array<{ middle: number; text: string }>> = [];
  for (const runs of [left, right]) {
    // Text goes on in the next line, mostly with a small letter: not worth joining
    const edge = runs.reduce((x, run) => Math.min(x, run.rect.x), Infinity) + medianEm * 0.5;
    if (runs.some((run) => run.rect.x < edge && !CELL_RE.test(run.text))) return false;
    const lines = buildProvisionalLines(runs, medianEm);
    // Cells are as long as their words. Lines that end at the same edge are those of a column
    const end = lines.reduce((x, { box }) => Math.max(x, rectRight(box)), 0) - medianEm;
    if (lines.filter(({ box }) => rectRight(box) > end).length > lines.length / 2) return false;
    sides.push(
      lines
        .map((line) => ({ middle: line.box.y + line.box.height / 2, text: line.runs.sort((a, b) => a.rect.x - b.rect.x).map((run) => run.text).join(" ").trim() }))
        .sort((a, b) => a.middle - b.middle),
    );
  }
  const [few, many] = sides.sort((a, b) => a.length - b.length);
  if (few.length < 4 || few.length < many.length * 0.75) return false;
  if (many.some(({ middle }, i) => i > 0 && middle - many[i - 1].middle < medianEm * ROW_PITCH)) return false;
  const cells = sides.flat();
  if (!cells.every(({ text }) => CELL_RE.test(text)) || cells.filter(({ text }) => /[,;:.!?\-\u2013\u2014]$/u.test(text)).length > cells.length / 3) return false;
  let [next, same] = [0, 0];
  for (const cell of few) {
    while (next < many.length && many[next].middle < cell.middle - medianEm * 0.3) next++;
    if (next === many.length || many[next].middle > cell.middle + medianEm * 0.3) return false;
    if (many[next].text === cell.text) same++;
  }
  return same < few.length / 2;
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
    if (holdsFigures(rightRuns, leftRuns, medianEm) || holdsFigures(leftRuns, rightRuns, medianEm) || holdsRows(leftRuns, rightRuns, medianEm)) continue;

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

type ProvisionalLine = ReturnType<typeof buildProvisionalLines>[number];

/** Which part of the lines of a side goes on in the next one: the line is full, and the next one doesn't start like a sentence, a label or a cell. */
function wrappedLines(runs: readonly InternalRun[], medianEm: number): { count: number; share: number } {
  const lines = buildProvisionalLines(runs, medianEm);
  const right = rectRight(unionRects(lines.map(({ box }) => box)));
  let count = 0;
  for (let i = 1; i < lines.length; i++) {
    const [above, line] = [lines[i - 1], lines[i]];
    if (line.box.y - rectBottom(above.box) > medianEm * 0.7 || !PROSE_RE.test(above.runs.map((run) => run.text).join(" "))) continue;
    const { text, rect } = line.runs.reduce((a, b) => (b.rect.x < a.rect.x ? b : a));
    const [word] = /^\s*[\p{Ll}\p{Lo}]\S*/u.exec(text) ?? [];
    if (word && rectRight(above.box) + (rect.width * (word.length + 1)) / text.length > right - medianEm) count++;
  }
  return { count, share: count / lines.length };
}

/** Whether `line` is the short last line of the paragraph that `above`, a line as wide as the region, belongs to. */
function endsParagraph(line: ProvisionalLine, above: ProvisionalLine, medianEm: number, rtl: boolean): boolean {
  const start = ({ box }: ProvisionalLine) => (rtl ? -rectRight(box) : box.x);
  const textAt = ({ runs }: ProvisionalLine, left: boolean) => runs.reduce((a, b) => (left === b.rect.x < a.rect.x ? b : a)).text;
  const [first, last] = [textAt(line, !rtl), textAt(above, rtl)];
  const scale = line.box.height / above.box.height;
  return (
    line.box.y - rectBottom(above.box) < medianEm * 0.7 &&
    Math.abs(start(line) - start(above)) < medianEm * 0.5 &&
    scale > 0.7 &&
    scale < 1.4 &&
    (/^\s*[([]?\p{Ll}/u.test(first) || (/^\s*[([]?\p{Lo}/u.test(first) && !/[.!?:。؟]\s*$/u.test(last)))
  );
}

type Boxes = { cut: number; top: number; bottom: number };
type Edges = { left: number; right: number; isTail: boolean };

/**
 * Boxes side by side, as in a form, have a gutter between them for a part of the height only, and it can be anywhere.
 * Rows of a table have one as well, so the text has to go on from line to line on both of its sides.
 * Those with the most such lines come first.
 */
function findBoxes(lines: readonly ProvisionalLine[], medianEm: number, rtl: boolean): Boxes[] {
  type Strip = { left: number; right: number; from: number; to: number; both: number };
  if (lines.length < 3) return [];
  const minGutter = Math.max(medianEm * 1.35, 0.016);
  const done: Strip[] = [];
  let live: Strip[] = [];
  const sorted = [...lines].sort((a, b) => a.box.y - b.box.y);
  // What is left and right of a line, and the wide gaps in it
  const gapsOf = ({ runs }: ProvisionalLine): Array<[number, number]> => {
    const gaps: Array<[number, number]> = [];
    let end = -Infinity;
    for (const { rect } of [...runs].sort((a, b) => a.rect.x - b.rect.x)) {
      if (rect.x - end >= minGutter) gaps.push([end, rect.x]);
      end = Math.max(end, rectRight(rect));
    }
    return [...gaps, [end, Infinity]];
  };
  sorted.forEach((line, i) => {
    const gaps = gapsOf(line);
    const end = gaps[gaps.length - 1][0];
    // The oldest come first. More than a few at once are no gutters, but gaps between words
    const next = new Map<number, Strip>();
    const keep = (strip: Strip) => {
      const key = strip.left * 1000 + strip.right;
      if (!next.has(key) && next.size < 30) next.set(key, strip);
    };
    for (const strip of live) {
      const [left, right] = gaps.map(([l, r]) => [Math.max(l, strip.left), Math.min(r, strip.right)]).reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
      if (right - left < minGutter) done.push(strip);
      else {
        const both = left > gaps[0][1] && right < end;
        keep({ left, right, from: strip.from, to: both ? i : strip.to, both: strip.both + (both ? 1 : 0) });
      }
    }
    for (const [left, right] of gaps) if (left > -Infinity && right < Infinity) keep({ left, right, from: i, to: i, both: 1 });
    live = [...next.values()];
  });

  // Over a few lines, wide spaces of a paragraph can stand below each other as well
  const isGutter = ({ left, right, both }: Strip) => both > 2 && (both > 6 || right - left > medianEm * 2);
  const found: Array<Boxes & { wrapped: number }> = [];
  for (const { left, right, from, to } of [...done, ...live].filter(isGutter).sort((a, b) => b.both - a.both).slice(0, 4)) {
    const cut = (left + right) / 2;
    const sidesOf = (runs: readonly InternalRun[]) => [runs.filter(({ rect }) => rect.x < cut), runs.filter(({ rect }) => rect.x >= cut)];
    // Other columns or a table right above or below can have a gap at the same place, but not the same edges. The figures
    // of a table belong to the words beside them
    const bands: Array<{ from: number; to: number }> = [];
    let isOpen = false;
    let edges = null as Edges | null;
    // The last lines of columns above can be so short that the gutter goes up between them. They start where the columns do
    const startsAbove = (x: number) => {
      for (let i = from - 1; i >= 0 && i >= from - 4 && sorted[i + 1].box.y - rectBottom(sorted[i].box) <= medianEm * 0.7; i--) {
        const gaps = gapsOf(sorted[i]).map(([left, right]) => (rtl ? left : right));
        if (gaps.some((start) => Math.abs(start - x) < medianEm * 0.5)) return true;
        // A line that goes on across that place belongs to no columns there
        if (lineSpansAcross(sorted[i].runs, x, medianEm)) return false;
      }
      return false;
    };
    for (let start = from, i = from, bottom = -Infinity; i <= to; i++) {
      bottom = Math.max(bottom, rectBottom(sorted[i].box));
      if (i < to && sorted[i + 1].box.y - bottom <= medianEm * 0.7) continue;
      const [a, b] = sidesOf(sorted.slice(start, i + 1).flatMap((line) => line.runs));
      const isTable = a.length > 0 && b.length > 0 && (holdsFigures(b, a, medianEm) || holdsFigures(a, b, medianEm));
      // In a box, a line or two can start anywhere
      const gutter = a.length && b.length ? { left: rectRight(unionRects(a.map(({ rect }) => rect))), right: unionRects(b.map(({ rect }) => rect)).x } : null;
      const isTail = start === from && gutter !== null && startsAbove(rtl ? gutter.left : gutter.right);
      const own = gutter && (isTail || edges?.isTail || i - start >= 3) ? { ...gutter, isTail: isTail || (edges?.isTail === true && i - start < 3) } : null;
      const [left, right] = own && edges ? [own.left - edges.left, own.right - edges.right] : [0, 0];
      // An indented quotation makes the gutter wider on both sides. Other columns stand further to one side. A short last
      // line can end anywhere, so there only the side where lines start counts
      const isOther = edges?.isTail ? Math.abs(rtl ? left : right) > medianEm && !(left < 0 && right > 0) : Math.min(Math.abs(left), Math.abs(right)) > medianEm && left > 0 === right > 0;
      if (!isTable && isOpen && !isOther) bands[bands.length - 1].to = i;
      else if (!isTable) bands.push({ from: start, to: i });
      if (isTable || isOther || !edges || (own && edges.isTail && i - start >= 3)) edges = isTable ? null : own;
      isOpen = !isTable;
      start = i + 1;
    }
    for (const { from, to } of bands) {
      const band = sorted.slice(from, to + 1).flatMap((line) => line.runs);
      const sides = sidesOf(band).map((side) => ({ width: side.length ? unionRects(side.map((run) => run.rect)).width : 0, ...(side.length ? wrappedLines(side, medianEm) : { count: 0, share: 0 }) }));
      const narrow = sides[0].width < sides[1].width ? sides[0] : sides[1];
      const wrapped = Math.min(sides[0].count, sides[1].count);
      if (narrow.width < 0.12 || narrow.share < 0.25 || wrapped < 2) continue;
      // One box may be higher than the other: what stands close to its lines on the same side belongs to it as well
      const ends = sidesOf(band).map((side) => unionRects(side.map((run) => run.rect))).map(({ x, y, width, height }) => ({ x, right: x + width, top: y, bottom: y + height }));
      const sideOf = ({ runs }: ProvisionalLine) => (runs.every(({ rect }) => rectRight(rect) < cut) ? ends[0] : runs.every(({ rect }) => rect.x > cut) ? ends[1] : null);
      const isPart = (line: ProvisionalLine) => {
        const [side, { box }] = [sideOf(line), line];
        if (!side || box.y - side.bottom >= medianEm * 0.7 || side.top - rectBottom(box) >= medianEm * 0.7) return false;
        side.top = Math.min(side.top, box.y);
        side.bottom = Math.max(side.bottom, rectBottom(box));
        return true;
      };
      for (let i = from - 1; i >= 0 && isPart(sorted[i]); i--);
      let next = to + 1;
      while (next < sorted.length && isPart(sorted[next])) next++;
      // Paragraphs further down whose lines are broken where a box ends belong to it too, with all that is between
      const long = next < sorted.length ? sideOf(sorted[next]) : null;
      for (let i = next, bottom = long?.bottom ?? 0; long && i < sorted.length && sideOf(sorted[i]) === long && sorted[i].box.y - bottom < medianEm * 2; i++) {
        bottom = rectBottom(sorted[i].box);
        if (sorted[i + 1] && sideOf(sorted[i + 1]) === long && sorted[i + 1].box.y - bottom < medianEm * 0.7) continue;
        const paragraph = sorted.slice(next, i + 1).flatMap((line) => line.runs);
        const { x, width } = unionRects(paragraph.map((run) => run.rect));
        if (Math.abs(x - long.x) < medianEm && Math.abs(x + width - long.right) < medianEm * 3 && wrappedLines(paragraph, medianEm).count) long.bottom = bottom;
        next = i + 1;
      }
      found.push({ cut, top: Math.min(ends[0].top, ends[1].top), bottom: Math.max(ends[0].bottom, ends[1].bottom), wrapped });
    }
  }
  return found.sort((a, b) => b.wrapped - a.wrapped);
}

/**
 * Recursive XY-Cut with provisional-line spanning-band discovery.
 * Emits blocks in exact visual reading order (never re-sorted afterward).
 */
function xyCutPartition(runs: InternalRun[], medianEm: number, depth = 0, rtl = isRtlText(runs, true)): InternalRun[][] {
  if (runs.length <= 1 || depth > 8) return runs.length ? [runs] : [];

  // 1. Direct column cut when columns run cleanly across the entire region
  const directColCut = findColumnCut(runs, medianEm);
  if (directColCut !== null) {
    const left = runs.filter((r) => rectRight(r.rect) <= directColCut);
    const rightSide = runs.filter((r) => r.rect.x >= directColCut);
    if (left.length && rightSide.length && left.length + rightSide.length === runs.length) {
      const columns = rtl ? [rightSide, left] : [left, rightSide];
      // Columns side by side are read one way, whatever is written in each
      return columns.flatMap((column) => xyCutPartition(column, medianEm, depth + 1, rtl));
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
  const middle = ({ rect }: InternalRun) => rect.y + rect.height / 2;
  const isIn = (boxes: Boxes, run: InternalRun) => middle(run) >= boxes.top && middle(run) <= boxes.bottom;
  const found = findBoxes(provLines, medianEm, rtl);
  // Lines of a wide box go across the gutter of something else on the page, and are no headings above it
  const inTheWay = latentColCut === null ? undefined : found.find((boxes) => provLines.some(({ runs }) => isIn(boxes, runs[0]) && lineSpansAcross(runs, latentColCut, medianEm)));
  const boxes = inTheWay ?? found[0];
  if (latentColCut !== null && !inTheWay) {
    const spanningLines = provLines.filter((pl) => lineSpansAcross(pl.runs, latentColCut, medianEm));
    if (spanningLines.length > 0 && spanningLines.length < provLines.length) {
      const spanBands: Array<[number, number]> = [];
      const spanning = new Set(spanningLines);
      const others = provLines.filter((pl) => !spanning.has(pl)).sort((a, b) => a.box.y - b.box.y);
      let [next, ended] = [0, false];
      for (const sl of spanningLines.sort((a, b) => a.box.y - b.box.y)) {
        const last = spanBands.at(-1);
        if (last && sl.box.y <= last[1] + (ended ? 0 : medianEm * 0.9)) {
          last[1] = Math.max(last[1], rectBottom(sl.box));
        } else {
          spanBands.push([sl.box.y, rectBottom(sl.box)]);
        }
        // With the first line of two columns below, both of its sides are taken
        while (next < others.length && others[next].box.y <= sl.box.y) next++;
        let end = next;
        while (end < others.length && others[end].box.y < rectBottom(sl.box) + medianEm * 1.4) end++;
        const below = others.slice(next, end);
        ended = below.length > 0 && below.every(({ box }) => (rtl ? box.x > latentColCut : rectRight(box) < latentColCut)) && endsParagraph(below[0], sl, medianEm, rtl);
        if (ended) spanBands.at(-1)![1] = rectBottom(below[0].box);
      }

      const zones: InternalRun[][] = [];
      let cursorY = -Infinity;
      for (const [bandTop, bandBottom] of spanBands) {
        const before = runs.filter((r) => {
          const cy = r.rect.y + r.rect.height / 2;
          return cy > cursorY && cy < bandTop;
        });
        if (before.length) zones.push(before);

        const inside = runs.filter((r) => {
          const cy = r.rect.y + r.rect.height / 2;
          return cy >= bandTop && cy <= bandBottom;
        });
        if (inside.length) zones.push(inside);
        cursorY = bandBottom;
      }
      const after = runs.filter((r) => r.rect.y + r.rect.height / 2 > cursorY);
      if (after.length) zones.push(after);

      if (zones.length > 1) {
        return zones.flatMap((zone) => xyCutPartition(zone, medianEm, depth + 1));
      }
    }
  }

  // 3. Fallback horizontal cut for cleanly separated stacked sections
  const hCut = findHorizontalCut(runs, medianEm);
  if (boxes && (inTheWay || hCut === null || (hCut > boxes.top && hCut < boxes.bottom))) {
    const inside = runs.filter((run) => isIn(boxes, run));
    const columns = [inside.filter((r) => r.rect.x < boxes.cut), inside.filter((r) => r.rect.x >= boxes.cut)];
    return [
      ...xyCutPartition(runs.filter((r) => middle(r) < boxes.top), medianEm, depth + 1),
      ...(rtl ? columns.reverse() : columns).flatMap((column) => xyCutPartition(column, medianEm, depth + 1, rtl)),
      ...xyCutPartition(runs.filter((r) => middle(r) > boxes.bottom), medianEm, depth + 1),
    ];
  }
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

/** Where the part from right to left that starts at `from` ends. Numbers and signs in it are a part of it. */
function rtlPartEnd(runs: readonly InternalRun[], from: number): number {
  let end = from + 1;
  for (let k = end; k < runs.length && (runs[k].rtl || !/\p{L}/u.test(runs[k].text)); k++) if (runs[k].rtl) end = k + 1;
  return end;
}

/** Arabic or Hebrew inside of a line from left to right starts at its own right end, also when it comes in pieces. */
function turnRtlParts(runs: InternalRun[], medianEm: number): InternalRun[] {
  if (!runs.some((r) => r.rtl)) return runs;
  const out: InternalRun[] = [];
  for (let from = 0, end = 0; from < runs.length; from = end) {
    end = runs[from].rtl ? rtlPartEnd(runs, from) : from + 1;
    for (const run of end - from > 1 ? turnForeignParts(runs.slice(from, end).reverse(), medianEm) : [runs[from]]) out.push(run);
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

/** What can stand above a letter, in the formulas of KaTeX as well. */
const ABOVE_LETTER_RE = /^\s*[~^ˇ´˚¨ˆ˜¯˙]\s*$/u;

/**
 * What stands above and below the middle of a line at the same place, such as a fraction, is read one row after the
 * other. From left to right, 1/2μ would be "21μ".
 */
function readByRows(line: InternalRun[], medianEm: number, letterOf: ReadonlyMap<InternalRun, InternalRun>): InternalRun[] {
  const centre = ({ rect }: InternalRun) => rect.y + rect.height / 2;
  const isPlain = (run: InternalRun) => !run.hanging && !run.rows && run.rect.height < medianEm * 2 && !letterOf.has(run);
  const plain = line.filter(isPlain);
  if (plain.length < 2) return line;
  // The largest letters, but not one sign of a font that has higher boxes
  const heights = plain.map((run) => run.rect.height).sort((a, b) => b - a);
  let [first, end] = [0, 0];
  while (first < heights.length - 1) {
    while (end < heights.length && heights[end] > heights[first] * 0.85) end++;
    if (end - first >= heights.length * 0.2) break;
    first++;
  }
  const em = heights[first < heights.length - 1 ? first : heights.length >> 1];
  const isSmall = (run: InternalRun) => run.rect.height < em * 0.85;
  const large = plain.filter((run) => !isSmall(run));
  const centres = large.map(centre).sort((a, b) => a - b);
  // Without anything beside them, the two rows of a fraction are on both sides of the middle, one above the other
  const between = (centres[0] + centres[centres.length - 1]) / 2;
  const upper = large.filter((run) => centre(run) < between - em * 0.3);
  const lower = large.filter((run) => centre(run) > between + em * 0.3);
  const width = (runs: InternalRun[]) => runs.reduce((sum, { rect }) => sum + rect.width, 0);
  let shared = 0;
  for (let [i, k] = [0, 0]; i < upper.length && k < lower.length; ) {
    const [a, b] = [upper[i].rect, lower[k].rect];
    shared += overlap1d(a.x, rectRight(a), b.x, rectRight(b));
    if (rectRight(a) < rectRight(b)) i++;
    else k++;
  }
  const isBare = upper.length + lower.length >= large.length * 0.8 && shared > Math.min(width(upper), width(lower)) * 0.5;
  const middle = isBare ? between : centres[centres.length >> 1];
  const read: InternalRun[] = [];
  let part: Array<{ run: InternalRun; side: number }> = [];
  const flush = () => {
    const rows = [-1, 1].map((side) => part.filter((p) => p.side === side).map(({ run }) => run));
    if (rows[0].length && rows[1].length) {
      const turns = part.filter(({ side }, i) => i > 0 && side !== part[i - 1].side).length;
      const [a, b] = rows.map((row) => unionRects(row.map((run) => run.rect)));
      const isOver = overlap1d(a.x, rectRight(a), b.x, rectRight(b)) > Math.min(a.width, b.width) * 0.5;
      // The two rows of a fraction have one centre, and two indices of a letter start at one place, right behind it
      const start = read.length ? rectRight(read[read.length - 1].rect) : -Infinity;
      const isIndex = Math.abs(a.x - b.x) < em * 0.2 && Math.min(a.x, b.x) - start < em * 0.1;
      if (isOver && (turns > 1 || (!isIndex && Math.abs(a.x + a.width / 2 - b.x - b.width / 2) < em * 0.2))) {
        // An index of the letter before comes first
        const [first, other] = part[0].side < 0 ? [rows[0], b] : [rows[1], a];
        for (let end = start; first.length > 1 && isSmall(first[0]) && first[0].rect.x - end < em * 0.1 && rectRight(first[0].rect) < other.x + em * 0.1; read.push(first.shift()!)) end = rectRight(first[0].rect);
        rows[1][0].startsRow = true;
        part = [];
        read.push(...rows[0], ...rows[1]);
      }
    }
    for (const { run } of part) read.push(run);
    part = [];
  };
  const sideOf = (run: InternalRun) => {
    const off = isPlain(run) ? centre(run) - middle : 0;
    // Small letters on the line have their middle a little lower than large ones
    return off < -em * (isSmall(run) ? 0.1 : 0.3) ? -1 : off > em * (isSmall(run) ? 0.2 : 0.3) ? 1 : 0;
  };
  for (const run of line) {
    const side = sideOf(letterOf.get(run) ?? run);
    if (side) part.push({ run, side });
    else {
      flush();
      read.push(run);
    }
  }
  flush();
  return read;
}

const middleOf = ({ rect }: InternalRun) => rect.x + rect.width / 2;

/** How much more than the usual distance of two lines is between two paragraphs, or below a heading. */
const PARAGRAPH_SPACE = 0.27;

/** At least two words. */
const PROSE_RE = /\p{L}{2,}\s+\p{L}{2,}/u;
const WORD_RE = /\p{L}{3,}/u;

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

  // An accent high above its letter is on the line of the letter, however far up it reaches
  const letterOf = new Map<InternalRun, InternalRun>();
  const accents = vertical ? [] : normalRuns.filter((run) => ABOVE_LETTER_RE.test(run.text)).sort((a, b) => middleOf(a) - middleOf(b));
  if (accents.length) {
    const rowOf = (y: number) => Math.floor(y / medianEm);
    const rows = new Map<number, InternalRun[]>();
    for (const accent of accents) {
      const row = rows.get(rowOf(accent.rect.y));
      if (row) row.push(accent);
      else rows.set(rowOf(accent.rect.y), [accent]);
    }
    const distance = new Map<InternalRun, number>();
    const tallest = accents.reduce((max, { rect }) => Math.max(max, rect.height), 0);
    for (const run of normalRuns) {
      if (ABOVE_LETTER_RE.test(run.text)) continue;
      const { x, y, height } = run.rect;
      for (let r = rowOf(y - Math.max(height, tallest)); r <= rowOf(y + height * 0.3); r++) {
        const row = rows.get(r) ?? [];
        let [from, to] = [0, row.length];
        while (from < to) {
          const half = (from + to) >> 1;
          if (middleOf(row[half]) < x) from = half + 1;
          else to = half;
        }
        for (let k = from; k < row.length && middleOf(row[k]) <= rectRight(run.rect); k++) {
          const { x: left, y: top, width } = row[k].rect;
          const down = y - top;
          // The next line is further down than an accent ever is, by the size of these letters
          if (down < -height * 0.3 || down >= Math.min(Math.max(height, row[k].rect.height) * 0.9, distance.get(row[k]) ?? Infinity) || overlap1d(left, left + width, x, rectRight(run.rect)) < width * 0.5) continue;
          distance.set(row[k], down);
          letterOf.set(row[k], run);
        }
      }
    }
    // Those that are level with their letter need no help
    for (const [accent, down] of distance) if (down <= accent.rect.height * 0.2) letterOf.delete(accent);
  }

  const primary = normalRuns.length ? normalRuns.filter((run) => !letterOf.has(run)) : blockRuns;
  const deferred = normalRuns.length ? tallRuns : [];

  const sorted = [...primary].sort((a, b) =>
    vertical ? a.rect.x - b.rect.x || a.rect.y - b.rect.y : a.rect.y - b.rect.y || a.rect.x - b.rect.x,
  );
  const inlineStart = (r: InternalRun) => (vertical ? r.rect.y : r.rect.x);
  const inlineEnd = (r: InternalRun) => (vertical ? rectBottom(r.rect) : rectRight(r.rect));
  const inlineGap = (a: InternalRun, b: InternalRun) => Math.max(inlineStart(a) - inlineEnd(b), inlineStart(b) - inlineEnd(a), 0);
  const waiting = new Set<InternalRun>();
  /** A sign, and words on the line that it belongs to. */
  const homeOf = new Map<InternalRun, InternalRun>();

  type LineCluster = {
    runs: InternalRun[];
    /** Those with a word in them. */
    words: InternalRun[];
    crossStart: number;
    crossEnd: number;
    anchorHeight: number;
  };

  const clusters: LineCluster[] = [];

  // Runs that wait are added to the end while this goes on
  for (let index = 0; index < sorted.length; index++) {
    const run = sorted[index];
    const cStart = vertical ? run.rect.x : run.rect.y;
    const cEnd = vertical ? rectRight(run.rect) : rectBottom(run.rect);
    const cSize = Math.max(1e-5, cEnd - cStart);
    const cMid = (cStart + cEnd) / 2;

    let bestCluster: LineCluster | null = null;
    let bestOverlap = 0;
    let onLine = false;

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
        isAttachedScript = cluster.runs.some((existing) => inlineGap(existing, run) <= medianEm * 0.75);
      }

      if ((sameLine || isAttachedScript) && ov + (sameLine ? 1 : 0) > bestOverlap) {
        bestOverlap = ov + (sameLine ? 1 : 0);
        bestCluster = cluster;
        onLine = sameLine;
      }
    }

    // A raised sign, such as the wedge of an exterior power, can be nearer to the line above than to its own. It has no
    // place there when it lies over a word, unlike an index, and then it waits for the words that it stands beside
    const home = homeOf.get(run);
    if (home) bestCluster = clusters.find((cluster) => cluster.words.includes(home)) ?? bestCluster;
    else if (bestCluster && onLine && cSize >= medianEm * 0.85 && !WORD_RE.test(run.text)) {
      const crossMid = (r: InternalRun) => (vertical ? r.rect.x : r.rect.y) + crossSize(r) / 2;
      const over = bestCluster.words.find(
        (word) => cMid - crossMid(word) > medianEm * 0.3 && inlineStart(word) < inlineStart(run) - medianEm * 0.15 && inlineEnd(word) > inlineEnd(run) + medianEm * 0.15,
      );
      for (let k = index + 1; over && k < sorted.length; k++) {
        if (crossMid(sorted[k]) - crossSize(sorted[k]) / 2 > cEnd) break;
        if (crossMid(sorted[k]) - crossMid(over) < medianEm || inlineGap(sorted[k], run) > medianEm * 0.6 || !PROSE_RE.test(sorted[k].text)) continue;
        homeOf.set(run, sorted[k]);
        break;
      }
      if (homeOf.has(run)) {
        sorted.push(run);
        continue;
      }
    }

    // A small number between two close lines, such as the mark of a footnote, belongs to the nearer one. When that is
    // the lower one, it waits for its words. It stands beside them, and an index of the line above can lie over them
    if (bestCluster && !onLine && !waiting.has(run)) {
      const above = cMid - (bestCluster.crossStart + bestCluster.crossEnd) / 2;
      let [beside, over] = [false, false];
      for (let k = index + 1; k < sorted.length && !over; k++) {
        const start = vertical ? sorted[k].rect.x : sorted[k].rect.y;
        if (start > cMid) break;
        const below = start + crossSize(sorted[k]) / 2 - cMid;
        if (below <= 0 || below >= above) continue;
        over = inlineStart(sorted[k]) < inlineStart(run) - medianEm * 0.15 && inlineEnd(sorted[k]) > inlineEnd(run) + medianEm * 0.15;
        beside ||= inlineGap(sorted[k], run) <= medianEm * 0.3 && PROSE_RE.test(sorted[k].text);
      }
      if (beside && !over) {
        waiting.add(run);
        sorted.push(run);
        continue;
      }
    }

    if (bestCluster) {
      // In front of the words that it has waited for: both can start at the same place
      const at = home ? bestCluster.runs.indexOf(home) : -1;
      bestCluster.runs.splice(at < 0 ? bestCluster.runs.length : at, 0, run);
      if (WORD_RE.test(run.text)) bestCluster.words.push(run);
      if (cSize <= medianEm * 1.8) {
        bestCluster.crossStart = Math.min(bestCluster.crossStart, cStart);
        bestCluster.crossEnd = Math.max(bestCluster.crossEnd, cEnd);
      }
    } else {
      clusters.push({
        runs: [run],
        words: WORD_RE.test(run.text) ? [run] : [],
        crossStart: cStart,
        crossEnd: cEnd,
        anchorHeight: Math.min(cSize, medianEm * 1.8),
      });
    }
  }

  if (letterOf.size) {
    const clusterOf = new Map(clusters.flatMap((cluster) => cluster.runs.map((run) => [run, cluster] as const)));
    for (const [accent, letter] of letterOf) clusterOf.get(letter)!.runs.push(accent);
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
      clusters.push({ runs: [tall], words: [], crossStart: cStart, crossEnd: cEnd, anchorHeight: medianEm });
      centerlines.push(cMid);
    }
  }

  const readsUpward = (runs: InternalRun[]) => vertical && runs.filter((r) => Math.round(r.angle / 90) % 4 === 3).length > runs.length / 2;
  // Text turned to the right has its first line on the right, and so has vertical Chinese or Japanese
  const fromRight = vertical && !readsUpward(blockRuns);
  clusters.sort((a, b) => (fromRight ? b.crossStart - a.crossStart : a.crossStart - b.crossStart));
  return clusters.map((cluster) => {
    const rtlMajority = isRtlText([...cluster.runs].sort((a, b) => a.rect.x - b.rect.x));
    const is270 = readsUpward(cluster.runs);
    const starts = new Map(cluster.runs.map((r) => [r, startInLine(r, cluster.runs)]));
    const sorted = cluster.runs.sort((a, b) => {
      if (vertical) {
        return is270 ? b.rect.y - a.rect.y || a.rect.x - b.rect.x : a.rect.y - b.rect.y || a.rect.x - b.rect.x;
      }
      return rtlMajority ? b.rect.x - a.rect.x || a.rect.y - b.rect.y : starts.get(a)! - starts.get(b)! || a.rect.y - b.rect.y;
    });
    if (vertical) return sorted;
    return rtlMajority ? turnForeignParts(sorted, medianEm) : readByRows(turnRtlParts(sorted, medianEm), medianEm, letterOf);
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
  /** How much text there is of each. */
  let [letters, turnedLetters] = [0, 0];

  for (const raw of rawRuns) {
    if (!raw.text.length || !raw.text.trim()) continue;
    if (!isValidRect(raw.rect)) continue;
    const angle = Number.isFinite(raw.angle) ? ((raw.angle! % 360) + 360) % 360 : 0;
    const vertical = Math.round(angle / 90) % 2 !== 0;
    const rotated = angle % 90 !== 0;
    const em = vertical ? raw.rect.width : raw.rect.height;
    if (!rotated && !raw.hanging) {
      (vertical ? turnedHeights : rawHeights).push(em);
      if (vertical) turnedLetters += raw.text.length;
      else letters += raw.text.length;
    }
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

  // The title over a page of vertical text says nothing about its letters, nor do the turned labels of a chart about the text below
  const medianEm = median(turnedLetters > letters * 1.5 ? turnedHeights : rawHeights, 0.016);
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
    /** How far the middle of the large letters of each line is below that of the line before, and the blank space between. */
    const steps = lineGroups.map((line, i) => {
      if (!i || block.vertical) return { pitch: 0, gap: 0 };
      const [above, here] = [lineGroups[i - 1], line].map((runs) => {
        const box = unionRects(runs.map((r) => r.rect));
        const large = runs.filter((r) => !r.hanging && r.rect.height >= medianEm * 0.85);
        return { box, middle: median((large.length ? large : runs).map(({ rect }) => rect.y + rect.height / 2), 0) };
      });
      return { pitch: here.middle - above.middle, gap: here.box.y - rectBottom(above.box) };
    });
    // Headings and displayed equations only make it larger, and on a short page they are half of the lines
    const usually = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 3)] ?? 0;
    const usual = { pitch: usually(steps.slice(1).map((s) => s.pitch)), gap: usually(steps.slice(1).map((s) => s.gap)) };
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

    for (const [lineIndex, lineRuns] of lineGroups.entries()) {
      const lineId = lines.length;
      const runIndices: number[] = [];
      const runStarts = new Int32Array(lineRuns.length);
      let stitchedText = "";
      let prevRunRect: NormalizedRect | null = null;
      const rtlLine = isRtlText(lineRuns);
      /** Where the part before starts, which is several runs when they run from left to right. */
      let partLeft = lineRuns[0].rect.x;
      /** The part from right to left that we are in, in a line from left to right. */
      let rtlPart: { box: NormalizedRect; end: number } | null = null;

      for (let k = 0; k < lineRuns.length; k++) {
        const r = lineRuns[k];
        const runIndex = finalRuns.length;
        const em = block.vertical ? r.rect.width : r.rect.height;

        const starts = !rtlLine && !block.vertical && r.rtl && !rtlPart;
        if (starts) {
          const end = rtlPartEnd(lineRuns, k);
          rtlPart = { box: unionRects(lineRuns.slice(k, end).map((run) => run.rect)), end };
          partLeft = r.rect.x;
        }

        // Reading-direction gap calculation (supports both LTR and RTL!)
        let gap = 0;
        if (prevRunRect) {
          if (block.vertical) {
            const is270 = Math.round(r.angle / 90) % 4 === 3;
            gap = is270 ? prevRunRect.y - rectBottom(r.rect) : r.rect.y - rectBottom(prevRunRect);
          } else {
            // An accent and the letter below it are one letter
            const x = starts ? rtlPart!.box.x : LONE_ACCENT_RE.test(r.text) ? Math.min(r.rect.x, lineRuns[k + 1]?.rect.x ?? 1) : r.rect.x;
            gap = x - rectRight(prevRunRect);
            if ((rtlLine || (rtlPart && !starts)) && r.rect.x <= prevRunRect.x) {
              let last = k;
              while (last + 1 < (rtlPart?.end ?? lineRuns.length) && lineRuns[last + 1].rect.x > lineRuns[last].rect.x) last++;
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
            r.startsRow ||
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
        // What follows such a part stands beside all of it
        if (rtlPart?.end === k + 1) {
          prevRunRect = rtlPart.box;
          rtlPart = null;
        } else prevRunRect = !rtlLine && k > 0 && [lineRuns[k - 1], r].some((run) => LONE_ACCENT_RE.test(run.text)) ? unionRect(lineRuns[k - 1].rect, r.rect) : r.rect;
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

        // Browsers make the boxes of the same letters higher or lower, which changes the space between them, but not how
        // much more of it there is than usual. A fraction pushes its line down as well, and leaves no more space
        const { pitch, gap } = steps[lineIndex];
        // Below a displayed equation and its number the sentence can go on, with "where x is", and so can a long equation
        const goesOn = /^\s*[\p{Ll}=+\u2212\u00b7\u2264\u2265]/u.test(stitchedText) && !/[.!?:]["'\u201d\u2019)\]]*$/u.test(trimmedPrev);
        // The cells of a table can overlap, so that their usual distance says nothing
        const isApart = steps.length > 3 && !goesOn && usual.pitch > medianEm * 0.9 && Math.min(pitch - usual.pitch, gap - usual.gap) > usual.pitch * PARAGRAPH_SPACE;

        if (verticalGap > lineHeight * 0.78 || isApart || indentStart || afterDisplay) {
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
    const style = it.fontName ? textContent.styles?.[it.fontName] : undefined;
    const glyph = style?.vertical ? null : hangingGlyph(it.str, advancePx / hPx || undefined, style);
    const wPx = Math.max(1, advancePx || (glyph ? glyph.sizes[0].width * hPx : basisXLen * it.str.length * 0.5));

    // Transform the 4 corners of the glyph box along its true rotated axes (exact at 0°/90°/180°/270° and arbitrary angles!)
    const ux = (m0 / basisXLen) * wPx;
    const uy = (m1 / basisXLen) * wPx;
    const vx = (m2 / basisYLen) * hPx;
    const vy = (m3 / basisYLen) * hPx;

    let xs = [tx, tx + ux, tx + vx, tx + ux + vx];
    let ys = [ty, ty + uy, ty + vy, ty + uy + vy];
    if (style?.vertical) {
      // Chinese or Japanese from top to bottom. PDF.js turns it to the right, with its baseline at the left
      const [down, em] = [Math.max(1, (it.height ?? 0) * vpScaleY || basisYLen * it.str.length) / basisYLen, basisYLen / basisXLen];
      const [right, left] = [(style.ascent || 0.8) * em, ((style.ascent || 0.8) - 1) * em];
      xs = [right, left].flatMap((k) => [tx + m0 * k, tx + m0 * k - m2 * down]);
      ys = [right, left].flatMap((k) => [ty + m1 * k, ty + m1 * k - m3 * down]);
    }
    const minX = Math.max(0, Math.min(vpW, Math.min(...xs)));
    const maxX = Math.max(0, Math.min(vpW, Math.max(...xs)));
    const minY = Math.max(0, Math.min(vpH, Math.min(...ys)));
    const maxY = Math.max(0, Math.min(vpH, Math.max(...ys)));
    if (!(maxX > minX && maxY > minY)) continue;

    const screenAngle = (Math.atan2(m1, m0) * 180) / Math.PI;
    const ownAngle = (((screenAngle + (style?.vertical ? 90 : 0) - mainRotation) % 360) + 360) % 360;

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
