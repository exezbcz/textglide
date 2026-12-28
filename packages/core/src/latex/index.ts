import { idOf } from "../text.ts";
import type { PageLayout, PageTextWriter, PdfTextItemLike } from "../types.ts";
import { alignItems, drawingOf, type Drawing, type PdfPageLike } from "./glyphs.ts";
import { givenFormulas, type GivenFormula, type StructNode } from "./mathml.ts";
import { copierOf, findFormulas, type Copier, type LaidOut, type PageFormulas } from "./page.ts";

export type LatexCopyOptions = {
  /** The PDF.js page of a number. Open the document with `fontExtraProperties: true`. */
  getPage: (page: number) => Promise<unknown> | undefined;
  /** How many pages are kept ready (default: 48). In a longer selection the rest copies as plain text. */
  maxPages?: number;
  /** Told what was found on a page, for diagnostics. */
  onPage?: (found: PageFormulas, page: number) => void;
};

type Page = PdfPageLike & { getStructTree?: () => Promise<unknown> };
type Entry = {
  /** Set when the page was read. Null means that its text stays plain. */
  read?: { drawing: Drawing; given: GivenFormula[] } | null;
  /** The layout that the page was made ready for, and what copies it. */
  made?: PageLayout;
  copy?: Copier | null;
  /** The last layout that was found to be like it. */
  layout?: PageLayout;
  /** The text that was copied last, and from where. Most pages of a selection stay the same while it changes. */
  from?: string;
  text?: string | null;
  done: Promise<void>;
};

/** Whether two layouts hold the same text in the same places. Letters that a browser measured move a little with every zoom. */
const alike = (a: PageLayout, b: PageLayout) =>
  a.mainRotation === b.mainRotation && a.runs.length === b.runs.length &&
  a.runs.every((run, i) => {
    const other = b.runs[i];
    return (
      run.text === other.text && run.itemIndex === other.itemIndex && run.sourceOffset === other.sourceOffset && run.blockId === other.blockId &&
      (["x", "y", "width", "height"] as const).every((side) => Math.abs(run.rect[side] - other.rect[side]) < 0.01)
    );
  });

/** The text items a layout was made of. Its runs know where in them they came from. */
function itemsOf(layout: PageLayout): PdfTextItemLike[] {
  const items: PdfTextItemLike[] = [];
  for (const { itemIndex, sourceOffset, text } of layout.runs) {
    const str = items[itemIndex]?.str ?? "";
    items[itemIndex] = { str: str.slice(0, sourceOffset).padEnd(sourceOffset) + text + str.slice(sourceOffset + text.length) };
  }
  return Array.from(items, (item) => item ?? { str: "" });
}

/**
 * Copies formulas as LaTeX, `$…$` in a line of text and `$$…$$` on their own:
 *
 *     const pdf = await getDocument({ url, fontExtraProperties: true }).promise;
 *     createPdfSelection({ scroller, textWriter: latexCopy({ getPage: (n) => pdf.getPage(n) }) });
 *
 * A formula that is not fully understood stays the plain text it is without this.
 */
export function latexCopy({ getPage, maxPages = 48, onPage }: LatexCopyOptions): PageTextWriter {
  /** The least recently selected page first. */
  const pages = new Map<number, Entry>();
  let queue = Promise.resolve();
  let warned = false;
  let laid = {} as LaidOut;

  function load(number: number): Entry {
    const entry: Entry = { done: Promise.resolve() };
    // One page after the other, so that a long selection doesn't keep the viewer from drawing
    entry.done = queue = queue.then(async () => {
      if (pages.get(number) !== entry) return;
      try {
        const page = (await getPage(number)) as Page | undefined;
        const [drawing, tree] = page ? await Promise.all([drawingOf(page), page.getStructTree?.().catch(() => null)]) : [null];
        if (drawing && !drawing.named && !warned) {
          warned = true;
          console.warn("textglide/latex: formulas copy as plain text, because the document was opened without fontExtraProperties: true");
        }
        entry.read = drawing?.named && drawing.readable ? { drawing, given: givenFormulas((tree ?? null) as StructNode | null) } : null;
      } catch {
        // The document was closed, or the page is broken
        entry.read = null;
      }
    });
    return entry;
  }

  /** What copies a page with this layout. Null when its text stays plain, undefined before the page was read. */
  function copier(entry: Entry, layout: PageLayout): Copier | null | undefined {
    if (!entry.read) return entry.read;
    if (entry.layout === layout) return entry.copy;
    entry.layout = layout;
    if (entry.made && alike(entry.made, layout)) return entry.copy;
    Object.assign(entry, { made: layout, copy: null, from: undefined });
    const ink = entry.read.drawing.read();
    if (alignItems(ink.glyphs, itemsOf(layout))) {
      const found = findFormulas(ink, layout, entry.read.given);
      entry.copy = copierOf(layout, ink, found, laid);
      onPage?.(found, layout.page);
    }
    return entry.copy;
  }

  return {
    async prepare(layouts) {
      const wanted = layouts.slice(0, maxPages);
      for (const layout of wanted) {
        const entry = pages.get(layout.page) ?? load(layout.page);
        pages.delete(layout.page);
        pages.set(layout.page, entry);
      }
      for (const page of pages.keys()) if (pages.size > maxPages) pages.delete(page);
      await Promise.all(
        wanted.map(async (layout) => {
          const entry = pages.get(layout.page)!;
          if (!entry.read) await entry.done;
          copier(entry, layout);
        }),
      );
    },
    write(layout, range, options) {
      const entry = pages.get(layout.page);
      const copy = entry && copier(entry, layout);
      if (!copy) return copy;
      const from = [range.startRun, range.startOffset, range.endRun, range.endOffset, options.dehyphenate, options.normalizeUnicode, options.pages?.map(idOf)].join();
      if (entry.from !== from) Object.assign(entry, { text: copy(range, options), from });
      return entry.text;
    },
    reset() {
      pages.clear();
      // A page of the old document may never arrive
      queue = Promise.resolve();
      laid = {} as LaidOut;
    },
  };
}

export type { PageFormulas } from "./page.ts";
export type { PageTextWriter } from "../types.ts";
