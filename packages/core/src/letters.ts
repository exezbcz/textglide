/**
 * Where the letters of a run really are.
 *
 * PDF.js stretches a text-layer span to its true width, but fills it with a stand-in font, so inside
 * a line the letters drift several pixels away from the ones on the page. The page itself is drawn
 * with the PDF's own font, which PDF.js loads under the name in `item.fontName`. Measuring with that
 * font puts every letter back where it was drawn.
 */

const WHITESPACE_RE = /^\s+$/u;
/** A word space in em, for text whose spaces can't be worked out from the width of the line. */
const TYPICAL_SPACE = 0.3;
/** Narrower or wider than this and the difference is letter spacing or a condensed font, not a space. */
const MIN_SPACE = 0.12;
const MAX_SPACE = 1.5;
const PROBE_PX = 100;

const probes = new WeakMap<Document, CanvasRenderingContext2D | null>();
/** Letter widths in em. `null` marks a letter that the font has no glyph for. */
const widthsByFont = new WeakMap<FontFace, Map<string, number | null>>();

/** The PDF's own font, once PDF.js has loaded it to draw a page. */
export function loadedFont(doc: Document, name: string): FontFace | null {
  let found: FontFace | null = null;
  doc.fonts?.forEach((face) => {
    if (face.status === "loaded" && face.family.replace(/^["']|["']$/gu, "") === name) found = face;
  });
  return found;
}

/** Width of one letter in em, or null when the font does not have it. */
export function letterWidth(doc: Document, font: FontFace, name: string, letter: string): number | null {
  let widths = widthsByFont.get(font);
  if (!widths) widthsByFont.set(font, (widths = new Map()));
  const known = widths.get(letter);
  if (known !== undefined) return known;

  let probe = probes.get(doc);
  if (probe === undefined) probes.set(doc, (probe = doc.createElement("canvas").getContext("2d")));
  if (!probe) return null;
  // A missing glyph takes its width from the fallback, so two different fallbacks disagree about it
  const [a, b] = ["monospace", "serif"].map((fallback) => {
    probe.font = `${PROBE_PX}px "${name}", ${fallback}`;
    return probe.measureText(letter).width;
  });
  const width = a === b && a > 0 ? a / PROBE_PX : null;
  widths.set(letter, width);
  return width;
}

/**
 * Boundaries between letters as fractions of the line, from 0 to 1. `widths` and `total` are in em.
 * A PDF sets the letters at their own widths and lets the spaces take up whatever is left.
 */
export function letterStops(letters: readonly string[], widths: readonly number[], total: number): number[] {
  const isSpace = letters.map((letter) => WHITESPACE_RE.test(letter));
  const spaces = isSpace.filter(Boolean).length;
  const ink = widths.reduce((sum, width, i) => (isSpace[i] ? sum : sum + width), 0);
  let space = spaces ? (total - ink) / spaces : 0;
  let stretch = 1;
  if (!spaces || space < MIN_SPACE || space > MAX_SPACE) {
    space = TYPICAL_SPACE;
    stretch = total / (ink + spaces * space || 1);
  }
  const stops = [0];
  for (let i = 0; i < letters.length; i++) {
    stops.push(stops[i] + ((isSpace[i] ? space : widths[i]) * stretch) / total);
  }
  return stops;
}
