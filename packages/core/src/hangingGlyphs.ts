import type { NormalizedRect, PdfTextStyleLike } from "./types.ts";

/**
 * TeX draws big delimiters, radicals and display operators with a "math extension" font whose
 * glyphs start at the baseline and hang below it, up to three times the font size. A text box
 * derived from the baseline and font size therefore sits above the real ink. This module
 * recognises those glyphs and returns the box they actually cover.
 *
 * Sizes are the advance widths and depths (in em) of Computer Modern's cmex10. Latin Modern,
 * AMS, Times and Palatino math extension fonts keep the same proportions.
 */

/** Ink rises this far above the baseline. */
const RISE = 0.04;

/** Height of TeX's math axis, on which delimiters and operators are centred, above the text baseline. */
const MATH_AXIS = 0.25;

type Family = { widths: readonly number[]; depths: readonly number[] };

const DELIMITER_DEPTHS = [1.16, 1.76, 2.36, 2.96];
const family = (widths: readonly number[], depths: readonly number[] = DELIMITER_DEPTHS): Family => ({ widths, depths });

const FAMILIES = new Map<string, Family>();
const define = (chars: string, value: Family) => {
  for (const ch of chars) FAMILIES.set(ch, value);
};
define("()", family([0.458, 0.597, 0.736, 0.792]));
define("[]", family([0.417, 0.472, 0.528, 0.583]));
define("{}", family([0.583, 0.667, 0.75, 0.806]));
define("⌊⌋⌈⌉", family([0.472, 0.528, 0.583, 0.639]));
define("⟨⟩\u2329\u232A\u3008\u3009", family([0.472, 0.611, 0.75, 0.806]));
define("∑", family([1.056, 1.444], [1, 1.4]));
define("∏∐", family([0.944, 1.278], [1, 1.4]));
define("∫∮", family([0.472, 0.556], [1.11, 2.22]));
define("⋂⋃⋀⋁⨄⨆", family([0.833, 1.111], [1, 1.4]));
define("⨀⨁⨂", family([1.111, 1.511], [1, 1.4]));
// The smallest radical lives in the ordinary symbol font (cmsy) but hangs the same way.
define("√", family([0.833, 1], [0.96, 1.16]));
define("∣", family([0.333], [0.61]));
define("∥", family([0.556], [0.61]));

/** Pieces that TeX stacks into arbitrarily tall delimiters: Unicode first, then the Symbol private-use codes. */
const PIECES = new Set<string>();
const definePieces = (chars: string, width: number, depth: number) => {
  define(chars, family([width], [depth]));
  for (const ch of chars) PIECES.add(ch);
};
definePieces("⎛⎝⎞⎠\uF8EB\uF8ED\uF8F6\uF8F8", 0.875, 1.77);
definePieces("⎜⎟\uF8EC\uF8F7", 0.875, 0.61);
definePieces("⎡⎣⎤⎦\uF8EE\uF8F0\uF8F9\uF8FB", 0.667, 1.77);
definePieces("⎢⎥\uF8EF\uF8FA", 0.667, 0.61);
definePieces("⎧⎩⎫⎭\uF8F1\uF8F3\uF8FC\uF8FE", 0.889, 0.9);
definePieces("⎨⎬\uF8F2\uF8FD", 0.889, 1.81);

/**
 * Depth per character code for fonts embedded without a Unicode map, where PDF.js returns the raw
 * cmex10 code (a display sum arrives as "X"). One digit per code 0x00-0x7F indexes RAW_DEPTHS.
 */
const RAW_DEPTHS = [0, 0.61, 0.9, 1, 1.16, 1.4, 1.77, 2.22, 2.36, 2.96];
const RAW_CODES =
  "4444444444441144" + // 00 big delimiters
  "6688888888888888" + // 10 Big and bigg delimiters
  "9999999999999966" + // 20 Bigg delimiters
  "6666661122226601" + // 30 extension pieces
  "6611663547353535" + // 40
  "3343333355755555" + // 50 text and display operators
  "3500000066666666" + // 60 wide accents do not hang
  "4689611111000011"; //  70 radicals; horizontal brace tips do not hang

const OPENERS = new Set("([{⌊⌈⟨\u2329\u3008⎛⎜⎝⎡⎢⎣⎧⎨⎩\uF8EB\uF8EC\uF8ED\uF8EE\uF8EF\uF8F0\uF8F1\uF8F2\uF8F3");
const CLOSERS = new Set(")]}⌋⌉⟩\u232A\u3009⎞⎟⎠⎤⎥⎦⎫⎬⎭\uF8F6\uF8F7\uF8F8\uF8F9\uF8FA\uF8FB\uF8FC\uF8FD\uF8FE");

export type BracketSide = "open" | "close";

function bracketSide(glyph: string, raw: boolean): BracketSide | undefined {
  if (raw) {
    // cmex10 puts every opening delimiter on an even code and its closing twin right after it.
    const code = glyph.codePointAt(0)!;
    const delimiter = code < 0x46 && code !== 0x3e && code !== 0x3f && (code >= 0x30 || code % 16 < 12);
    return delimiter ? (code % 2 ? "close" : "open") : undefined;
  }
  return OPENERS.has(glyph) ? "open" : CLOSERS.has(glyph) ? "close" : undefined;
}

export type HangingGlyph = {
  /**
   * Possible sizes in em: `depth` from the baseline down to the bottom of the ink, and advance
   * `width`. A single entry when the advance width settled it, otherwise smallest first.
   */
  sizes: ReadonlyArray<{ depth: number; width: number }>;
  /** False when only the glyph's shape suggests hanging and its neighbours have to confirm it. */
  certain: boolean;
  /** True for symbols TeX centres on the math axis, false for radicals and extension pieces. */
  centred: boolean;
  /** Which side of its contents a bracket (or a piece of one) stands on. */
  bracket?: BracketSide;
};

/** cmex10 and its relatives declare almost no ascent. Some producers write the true 2.96em descent instead. */
function isExtensionFont(style: PdfTextStyleLike | undefined): boolean {
  const { ascent, descent } = style ?? {};
  if (typeof ascent !== "number" || typeof descent !== "number") return false;
  return (ascent > 0 && ascent < 0.2 && descent < -0.3) || descent < -1.3;
}

/** Cheap filter that skips measuring the font size of ordinary text. */
export function mayHang(text: string, style?: PdfTextStyleLike): boolean {
  return text.length <= 12 && (FAMILIES.has(text.trimStart()[0]) || isExtensionFont(style));
}

/**
 * Recognise a text run made of math-extension glyphs.
 *
 * `widthEm` is the run's advance width divided by its font size, or undefined when unknown
 * (PDF.js reports 0 for glyphs whose Unicode map adds a variation selector). `style` is the
 * run's entry in `textContent.styles`; without it only stacked pieces and numbered variants are certain.
 */
export function hangingGlyph(text: string, widthEm?: number, style?: PdfTextStyleLike): HangingGlyph | null {
  if (!mayHang(text, style)) return null;
  const variant = /[\uFE00-\uFE0F]/u.exec(text)?.[0];
  const glyphs = [...text.replace(/[\s\uFE00-\uFE0F\u20D0-\u20FF]/gu, "")];
  if (!glyphs.length) return null;

  const extensionFont = isExtensionFont(style);
  const noMetrics = style?.ascent === 0 && style.descent === 0;
  const normalFont = !extensionFont && typeof style?.ascent === "number" && style.ascent >= 0.2;

  const spaces = text.match(/\s/gu)?.length ?? 0;
  const width = widthEm ? (widthEm - spaces * 0.167) / glyphs.length : undefined;
  const fam = FAMILIES.get(glyphs[0]);
  const last = fam ? fam.widths.length - 1 : 0;

  if (extensionFont && (!fam || (width !== undefined && width > fam.widths[last] + 0.15))) {
    const code = glyphs[0].codePointAt(0)!;
    const depth = code < 128 ? RAW_DEPTHS[Number(RAW_CODES[code])] : 0;
    if (!depth) return null;
    return {
      sizes: [{ depth, width: widthEm ?? 1 }],
      certain: true,
      centred: false,
      bracket: bracketSide(glyphs[0], true),
    };
  }
  if (!fam || (!extensionFont && !glyphs.every((g) => FAMILIES.has(g)))) return null;
  // KaTeX and OpenType math fonts draw the same pieces around an ordinary baseline.
  if (normalFont && PIECES.has(glyphs[0])) return null;

  let sizes = fam.widths.map((w, i) => ({ depth: fam.depths[i], width: w * glyphs.length }));
  if (variant) {
    // pdfTeX's glyphtounicode numbers the sizes FE01 (smallest) upwards.
    sizes = [sizes[Math.max(0, Math.min(last, variant.charCodeAt(0) - 0xfe01))]];
  } else if (width !== undefined) {
    if (extensionFont) {
      // Horizontal brace tips share the codes of "{|}" but are narrower and do not hang.
      if ("{}".includes(glyphs[0]) && width < 0.5) return null;
    } else if (width < fam.widths[0] - 0.05 || width > fam.widths[last] + 0.12) {
      return null;
    }
    let size = 0;
    for (let i = 1; i <= last; i++) {
      if (Math.abs(width - fam.widths[i]) < Math.abs(width - fam.widths[size])) size = i;
    }
    sizes = [{ depth: fam.depths[size], width: widthEm! }];
  } else if (!extensionFont && "{}".includes(glyphs[0])) {
    // A lone brace on its own line of code looks the same without its width.
    return null;
  }

  return {
    sizes,
    // Stacked pieces reach this point only from a font that is not known to be an ordinary one.
    certain: extensionFont || noMetrics || Boolean(variant) || PIECES.has(glyphs[0]),
    centred: !PIECES.has(glyphs[0]) && !"√∣∥".includes(glyphs[0]),
    bracket: bracketSide(glyphs[0], false),
  };
}

type Placeable = { rect: NormalizedRect; angle?: number; hanging?: boolean; bracket?: BracketSide };
type Found = HangingGlyph & { em: number };

/**
 * Move recognised glyphs from their font-size box onto their ink, in the unrotated page frame.
 *
 * `baseline` is where the baseline lies inside a normal run's box, as a fraction of its height
 * measured from the top. `em` is the glyph's font size along its own up direction and `aspect`
 * the page's height divided by its width.
 */
export function placeHangingGlyphs<T extends Placeable>(
  runs: readonly T[],
  found: ReadonlyMap<T, Found>,
  baseline: number,
  aspect: number,
): void {
  const moves: Array<{ run: T; rect: NormalizedRect }> = [];
  // The text around them, from the top down by baseline
  const text = runs
    .filter((run) => !found.has(run) && (run.angle ?? 0) === 0)
    .map(({ rect }) => ({ rect, at: rect.y + rect.height * baseline }))
    .sort((a, b) => a.at - b.at);

  for (const [run, glyph] of found) {
    const angle = (((run.angle ?? 0) % 360) + 360) % 360;
    if (angle % 90 !== 0) continue;
    const quarter = angle / 90;
    let size: HangingGlyph["sizes"][number] | null = glyph.sizes[0];
    if (!glyph.certain || glyph.sizes.length > 1) {
      const confirmed = quarter === 0 ? sizeFromNeighbours(run, glyph, text, baseline, aspect) : null;
      size = confirmed ?? (glyph.certain ? size : null);
    }
    if (!size) continue;

    const { rect } = run;
    const { em } = glyph;
    const extent = (size.depth + RISE) * em;
    let next: NormalizedRect;
    if (quarter === 0) {
      const top = rect.y + rect.height * baseline - RISE * em;
      next = { x: rect.x, y: top, width: size.width * em * aspect, height: extent };
    } else if (quarter === 2) {
      const bottom = rect.y + rect.height * (1 - baseline) + RISE * em;
      next = { x: rect.x, y: bottom - extent, width: rect.width, height: extent };
    } else if (quarter === 1) {
      const right = rect.x + rect.width * (1 - baseline) + RISE * em;
      next = { x: right - extent, y: rect.y, width: extent, height: rect.height };
    } else {
      const left = rect.x + rect.width * baseline - RISE * em;
      next = { x: left, y: rect.y, width: extent, height: rect.height };
    }
    const x = Math.max(0, next.x);
    const y = Math.max(0, next.y);
    const right = Math.min(1, next.x + next.width);
    const bottom = Math.min(1, next.y + next.height);
    if (right > x && bottom > y) moves.push({ run, rect: { x, y, width: right - x, height: bottom - y } });
  }

  // Applied together, so every neighbour check above saw the original boxes.
  for (const { run, rect } of moves) {
    run.rect = rect;
    run.hanging = true;
    run.bracket = found.get(run)!.bracket;
  }
}

/**
 * Pick the size that fits the text beside the glyph, or null when it does not hang at all.
 *
 * A hanging glyph's baseline floats above the line it belongs to, by an amount its size fixes
 * when TeX centred it. An ordinary bracket shares its baseline with the text beside it, and
 * other text would collide with it if it were moved down.
 */
function sizeFromNeighbours(
  run: Placeable,
  { em, sizes, centred }: Found,
  text: ReadonlyArray<{ rect: NormalizedRect; at: number }>,
  baseline: number,
  aspect: number,
): HangingGlyph["sizes"][number] | null {
  const own = run.rect.y + run.rect.height * baseline;
  const xEm = em * aspect;
  let best: HangingGlyph["sizes"][number] | null = null;
  let bestError = 0.12;
  let collision = Infinity;
  let [from, to] = [0, text.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (text[middle].at < own - 0.12 * em) from = middle + 1;
    else to = middle;
  }
  for (let i = from; i < text.length && text[i].at <= own + 3 * em; i++) {
    const other = text[i];
    // Text beside a bracket is full size; a radicand may be set in script size.
    if (other.rect.height < em * (centred ? 0.85 : 0.6)) continue;
    const drop = (other.at - own) / em;
    const after = (other.rect.x - (run.rect.x + run.rect.width)) / xEm;
    const gap = Math.max(after, (run.rect.x - (other.rect.x + other.rect.width)) / xEm);
    if (!centred) {
      // Only what follows a radical directly says where its baseline is.
      if (after < -0.3 || after > 0.4) continue;
      if (drop < 0.12) return null;
      if (drop > 0.4 && drop < 1.85) best ??= sizes[0];
      continue;
    }
    if (gap > 2) continue;
    if (drop < 0.12) return null;
    if (gap < -0.2) {
      collision = Math.min(collision, drop);
      continue;
    }
    for (const size of sizes) {
      const error = Math.abs(drop - ((size.depth - RISE) / 2 + MATH_AXIS));
      if (error < bestError) {
        best = size;
        bestError = error;
      }
    }
  }
  return best && collision > best.depth ? best : null;
}
