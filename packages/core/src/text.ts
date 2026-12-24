import { clamp } from "./geometry.ts";
import type { LayoutRun, PageLayout, PdfTextItemLike, Utf16Interval } from "./types.ts";

let cachedGraphemeSegmenter: Intl.Segmenter | null | undefined;
let cachedWordSegmenter: Intl.Segmenter | null | undefined;

export function getGraphemeSegmenter(): Intl.Segmenter | null {
  if (cachedGraphemeSegmenter !== undefined) return cachedGraphemeSegmenter;
  cachedGraphemeSegmenter =
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : null;
  return cachedGraphemeSegmenter;
}

export function getWordSegmenter(): Intl.Segmenter | null {
  if (cachedWordSegmenter !== undefined) return cachedWordSegmenter;
  cachedWordSegmenter =
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "word" })
      : null;
  return cachedWordSegmenter;
}

export function graphemeOffsets(text: string): number[] {
  const seg = getGraphemeSegmenter();
  const offsets: number[] = [];
  if (seg) {
    for (const part of seg.segment(text)) {
      offsets.push(part.index);
    }
  } else {
    // Graceful fallback if Intl.Segmenter is unavailable: step by Unicode code points
    let i = 0;
    while (i < text.length) {
      offsets.push(i);
      const cp = text.codePointAt(i)!;
      i += cp > 0xffff ? 2 : 1;
    }
  }
  offsets.push(text.length);
  return offsets;
}

/** Shared run-slice iterator replacing duplicated start/end clamping loops. */
export function forEachRunSlice(
  layout: PageLayout,
  startRunIndex: number,
  startOffset: number,
  endRunIndex: number,
  endOffset: number,
  fn: (run: LayoutRun, from: number, to: number) => void,
  options: { includeBackground?: boolean } = {},
): void {
  if (startRunIndex > endRunIndex || (startRunIndex === endRunIndex && startOffset >= endOffset)) {
    return;
  }
  const { includeBackground = false } = options;
  for (let i = startRunIndex; i <= endRunIndex; i++) {
    const run = layout.runs[i];
    if (!run) continue;
    if (run.isBackground && !includeBackground && i !== startRunIndex && i !== endRunIndex) continue;
    if (run.isBackground && !includeBackground && startRunIndex !== endRunIndex) continue;
    const from = i === startRunIndex ? clamp(startOffset, 0, run.text.length) : 0;
    const to = i === endRunIndex ? clamp(endOffset, from, run.text.length) : run.text.length;
    if (to <= from) continue;
    fn(run, from, to);
  }
}

const LIGATURE_MAP: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

const LIGATURE_RE = /[\uFB00-\uFB06]/gu;

const SPACING_TO_COMBINING: Record<string, string> = {
  "\u02C7": "\u030C", // caron ˇ
  "\u00B4": "\u0301", // acute ´
  "\u02DA": "\u030A", // ring above ˚
  "\u00A8": "\u0308", // diaeresis ¨
  "\u02C6": "\u0302", // circumflex ˆ
  "\u02DC": "\u0303", // tilde ˜
  "\u0060": "\u0300", // grave `
  "\u00AF": "\u0304", // macron ¯
};

const DOTLESS_BASE: Record<string, string> = {
  "\u0131": "i", // dotless ı (OT1 \'\i)
  "\u0237": "j", // dotless ȷ
};

// Acute accent only combines with vowels/consonants that legitimately take acute (avoids turning English `it´s` into `itś`!)
const ACUTE_BASES = new Set("AEIOUYaeiouyCcLlNnRrSsZz\u0131");
const ENGLISH_APOSTROPHE_RE = /([A-Za-z])\u00B4([stmd]|re|ve|ll)(?![A-Za-z])/gu;
/** Those that are no words of another language with an accent: "it´s", but not the Polish "co´s" and "i´s´c". */
const SURE_APOSTROPHE_RE = /(?<!\p{L})(it|that|what|s?he|t?here|who|let|how|where|I|you|we|they|[A-Za-z]+(?=\u00B4(?:re|ve|ll))|[A-Za-z]*n(?=\u00B4t))\u00B4(s|t|m|d|re|ve|ll)(?![\p{L}\u00B4])/giu;
// Formulas have their hats on Greek letters and ℓ too
const SPLIT_ACCENT_BEFORE_RE = /([\u02C7\u00B4\u02DA\u00A8\u02C6\u02DC\u00AF])([A-Za-z\u0131\u0237]|(?<=[\u02C6\u02DC\u00AF])[Α-Ωα-ωϕϑϵℓ])/gu;
const SPLIT_ACCENT_AFTER_RE = /([A-Za-z\u0131\u0237])([\u02DA\u00A8]|[\u02C7\u00B4\u02C6\u02DC\u00AF](?![A-Za-z\u0131\u0237]))/gu;

/** The letter with its accent. A hat, a tilde or a bar may stand on any letter, as in p̂, the others only on letters that have them. */
function accented(base: string, mark: string): string | null {
  if (mark === "\u00B4" && !ACUTE_BASES.has(base)) return null;
  const letter = ((DOTLESS_BASE[base] ?? base) + SPACING_TO_COMBINING[mark]).normalize("NFC");
  return letter.length === 1 || !"\u02C7\u02DA\u00A8".includes(mark) ? letter : null;
}

export function normalizePdfText(text: string): string {
  let out = text.replace(LIGATURE_RE, (m) => LIGATURE_MAP[m] ?? m);
  // Preserve acute used as apostrophe in English contractions (e.g. "it´s" -> "it's")
  // unless other letters have theirs apart too, as in "by´c": then "co´s" is no contraction either
  out = out.replace(SURE_APOSTROPHE_RE, "$1'$2");
  if (!/\p{L}\u00B4(?!(?:s|t|m|d|re|ve|ll)(?!\p{L}))[aceilnorsuyz]/u.test(out)) out = out.replace(ENGLISH_APOSTROPHE_RE, "$1'$2");
  // 1. Between a vowel and a consonant two dots belong to the vowel: "Universita¨t"
  out = out.replace(/([AEIOUaeiou])\u00A8(?=[B-DF-HJ-NP-TV-Zb-df-hj-np-tv-z])/gu, (_, base: string) => accented(base, "\u00A8")!);
  // 2. TeX \accent places spacing diacritic BEFORE its base letter
  out = out.replace(SPLIT_ACCENT_BEFORE_RE, (full, mark: string, base: string) => accented(base, mark) ?? full);
  // 3. Others place it AFTER, at the end of a word or before a letter that never has it
  out = out.replace(SPLIT_ACCENT_AFTER_RE, (full, base: string, mark: string) => accented(base, mark) ?? full);
  return out.normalize("NFC");
}

/** Build stream-order UTF-16 prefix lengths compatible with pdfjs-dist items and WideMind source anchors. */
export function buildUtf16Prefixes(items: readonly PdfTextItemLike[]): number[] {
  const prefixes = new Array<number>(items.length + 1);
  prefixes[0] = 0;
  for (let i = 0; i < items.length; i++) {
    const str = typeof items[i]?.str === "string" ? items[i].str! : "";
    prefixes[i + 1] = prefixes[i] + str.length + (items[i]?.hasEOL ? 1 : 0);
  }
  return prefixes;
}

/** Compute exact merged stream-order UTF-16 intervals for a reading-order slice. */
export function computeUtf16Ranges(
  layout: PageLayout,
  startRunIndex: number,
  startOffset: number,
  endRunIndex: number,
  endOffset: number,
): { ranges: Utf16Interval[]; envelope?: Utf16Interval } {
  const prefixes = layout.utf16Prefixes;
  if (!prefixes) return { ranges: [] };

  const raw: Utf16Interval[] = [];
  forEachRunSlice(layout, startRunIndex, startOffset, endRunIndex, endOffset, (run, from, to) => {
    const base = prefixes[run.itemIndex];
    if (base === undefined) return;
    const start = base + run.sourceOffset + from;
    const end = base + run.sourceOffset + to;
    if (end > start) raw.push({ start, end });
  });

  if (!raw.length) return { ranges: [] };
  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: Utf16Interval[] = [];
  for (const iv of raw) {
    const last = merged.at(-1);
    if (last && iv.start <= last.end) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ start: iv.start, end: iv.end });
    }
  }

  return {
    ranges: merged,
    envelope: { start: merged[0].start, end: merged[merged.length - 1].end },
  };
}

const SENTENCE_END_CHARS = new Set([".", "!", "?", ":", '"', "'", ")", "]"]);

/** Whether a word may have been broken here. No typesetter leaves a single letter behind, so "p-value" keeps its hyphen. */
const endsWithLowerHyphen = (text: string): boolean => /(?:\p{L}\p{M}*\p{Ll}\p{M}*|[ﬀ-ﬆ])[-\u2010]$/u.test(text.slice(-8));

function isWsCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 160;
}

function endsWithWhitespace(text: string): boolean {
  return text.length > 0 && isWsCode(text.charCodeAt(text.length - 1));
}

function endsWithSentencePunct(text: string): boolean {
  return text.length > 0 && SENTENCE_END_CHARS.has(text[text.length - 1]);
}

export type ExtractTextOptions = {
  dehyphenate?: boolean;
  normalizeUnicode?: boolean;
};

/** Chinese and Japanese are written without spaces. Korean has them. */
const CJK_END_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFF65]$/u;
const CJK_START_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFF65]/u;

/** What stands before "or" while its other half is still to come: "over- or underestimation". Not "ten", which begins "tenor". */
const BEFORE_OR_RE =
  /^(?:pre|post|pro|over|under|up|down|in|out|on|off|left|right|north|south|east|west|fore|back|uni|bi|di|tri|tetra|mono|poly|multi|single|double|one|two|three|four|five|six|seven|eight|nine|first|second|third|half|full|inter|intra|extra|hyper|hypo|sub|super|supra|infra|ultra|macro|micro|meso|nano|homo|hetero|endo|exo|para|ferro|dia|anti|non|semi|quasi|iso|electro|photo|hydro|thermo|auto|allo|cis|trans|de|re|short|long|low|high|mid)$/iu;
/** The same before "to", for a range: "mid- to late nineties". Prefixes don't stand there, and "in-to" is a word. */
const BEFORE_TO_RE = /^(?:one|two|three|four|five|six|seven|eight|nine|first|second|third|single|double|short|long|low|high|mid|small|large|early|medium|mild|light|near|left|right|top)$/iu;

/**
 * Whether the hyphen at the end of a line waits for a later word, as in "pre- and post-training". Few words end in
 * "and", but many in "or" and "to". There the later word can settle it with a hyphen of its own, as in "first- or
 * second-order", or the one before does.
 */
function isSuspended(before: string, line: string): boolean {
  const [, word] = /([\p{L}\p{M}]+|\p{N}+)[-\u2010]$/u.exec(before.slice(-24)) ?? [];
  if (!word) return false;
  if (/^(?:and|und|oder|bis)(?!\S)/u.test(line) || /^(?:or|to)\s+[\p{L}\p{N}]+[-\u2010]\p{L}/u.test(line)) return true;
  const [, link] = /^(or|to)(?!\S)/u.exec(line) ?? [];
  // Nobody breaks a word after one letter or a number
  return link !== undefined && (/^(?:\p{L}|\p{N}+)$/u.test(word) || (link === "or" ? BEFORE_OR_RE : BEFORE_TO_RE).test(word));
}

/** Two lines of one paragraph as one. `next` may be only the first part of `line`. */
function joinLines(before: string, next: string, dehyphenate: boolean, line = next): string {
  // Some programs write the space of the line break as well: "algo- "
  const text = /[\p{L}\p{N}]\p{M}*[-\u2010\u00AD]\s+$/u.test(before.slice(-12)) ? before.trimEnd() : before;
  // A soft hyphen is there for the line break alone
  if (dehyphenate && text.endsWith("\u00AD") && /^[\p{L}\p{N}]/u.test(next)) return text.slice(0, -1) + next;
  if (isSuspended(text, line)) return `${text} ${next}`;
  if (dehyphenate && endsWithLowerHyphen(text) && /^\p{Ll}/u.test(next)) return text.slice(0, -1) + next;
  // A hyphen that stays belongs to the word, as in "p-value", "COVID-19" or "1990-1995"
  const compound = dehyphenate && /[\p{L}\p{N}]\p{M}*[-\u2010]$/u.test(text.slice(-8)) && /^[\p{L}\p{N}]/u.test(next);
  const chinese = CJK_END_RE.test(text.slice(-2)) && CJK_START_RE.test(next);
  return text + (!text || compound || chinese || endsWithWhitespace(text) || /^\s/u.test(next) ? "" : " ") + next;
}

/** The text of a line from a run on, across the runs it is cut into. */
function restOfLine(layout: PageLayout, run: LayoutRun, from: number): string {
  const { runIndices, runStarts, stitchedText } = layout.lines[run.lineId];
  return stitchedText.slice(runStarts[runIndices.indexOf(run.runIndex)] + from).trimStart();
}

/**
 * Reconstruct clean human-readable text from a reading-order slice on one page.
 * Shares `paragraphId` and `spaceBefore` with layout analysis so copy structure
 * matches visual paragraphs, columns, and double-click word boundaries.
 */
export function extractSliceText(
  layout: PageLayout,
  startRunIndex: number,
  startOffset: number,
  endRunIndex: number,
  endOffset: number,
  options: ExtractTextOptions = {},
): { text: string; rawText: string } {
  const { dehyphenate = true, normalizeUnicode = true } = options;
  if (startRunIndex > endRunIndex || (startRunIndex === endRunIndex && startOffset >= endOffset)) {
    return { text: "", rawText: "" };
  }

  const rawParts: string[] = [];
  let clean = "";
  let prevRun: LayoutRun | null = null;

  forEachRunSlice(
    layout,
    startRunIndex,
    startOffset,
    endRunIndex,
    endOffset,
    (run, from, to) => {
      const part = run.text.slice(from, to);
      rawParts.push(part);
      if (run.hasEOL && run.runIndex < endRunIndex) rawParts.push("\n");
      if (!part) return;

      if (prevRun) {
        const sameBlock = prevRun.blockId === run.blockId;
        const sameParagraph = prevRun.paragraphId === run.paragraphId;
        const sameLine = prevRun.lineId === run.lineId;

        if (!sameBlock) {
          const prevBlock = layout.blocks[prevRun.blockId];
          const nextBlock = layout.blocks[run.blockId];
          const trimmedPart = part.replace(/^[ \t]+/u, "");
          const isColumnContinuation =
            prevBlock &&
            nextBlock &&
            nextBlock.rect.x > prevBlock.rect.x + prevBlock.rect.width * 0.6 &&
            Math.min(prevBlock.rect.y + prevBlock.rect.height, nextBlock.rect.y + nextBlock.rect.height) >
              Math.max(prevBlock.rect.y, nextBlock.rect.y);

          const nextLine = layout.lines[run.lineId];
          const nextIndented =
            nextBlock && nextLine ? nextLine.rect.x - nextBlock.rect.x >= layout.medianEm * 0.9 : false;

          if (isColumnContinuation && !nextIndented && !endsWithSentencePunct(clean.trimEnd())) {
            clean = joinLines(clean, trimmedPart, dehyphenate, restOfLine(layout, run, from));
            prevRun = run;
            return;
          }

          clean = clean.trimEnd();
          if (clean.length && !clean.endsWith("\n")) clean += "\n\n";
          clean += trimmedPart;
          prevRun = run;
          return;
        }

        if (!sameParagraph) {
          const trimmedPart = part.replace(/^[ \t]+/u, "");
          clean = clean.trimEnd();
          if (clean.length && !clean.endsWith("\n")) clean += "\n\n";
          clean += trimmedPart;
          prevRun = run;
          return;
        }

        if (!sameLine) {
          clean = joinLines(clean, part.replace(/^[ \t]+/u, ""), dehyphenate, restOfLine(layout, run, from));
          prevRun = run;
          return;
        }

        if (
          run.spaceBefore &&
          !endsWithWhitespace(clean) &&
          !/^\s/u.test(part) &&
          !/^[,.;:!?)\]}]/u.test(part) &&
          !(clean.length > 0 && "([{".includes(clean[clean.length - 1]))
        ) {
          clean += " ";
        }
      }

      clean += part;
      prevRun = run;
    },
    { includeBackground: startRunIndex === endRunIndex },
  );

  const normalized = normalizeUnicode ? normalizePdfText(clean) : clean;
  return {
    text: normalized.replace(/[ \t]+\n/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim(),
    rawText: rawParts.join(""),
  };
}

/** Join clean text across multiple consecutive pages, handling cross-page sentence/word wraps. */
export function joinMultiPageText(pageTexts: readonly string[], dehyphenate = true): string {
  let result = "";
  for (const raw of pageTexts) {
    const piece = raw.trim();
    if (!piece) continue;
    if (!result) {
      result = piece;
      continue;
    }
    if (endsWithSentencePunct(result) || result.endsWith("$$") || piece.startsWith("$$")) result += "\n\n" + piece;
    else result = joinLines(result, piece, dehyphenate);
  }
  return result;
}
