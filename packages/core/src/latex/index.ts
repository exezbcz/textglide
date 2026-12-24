import type { PageLayout, PageTextWriter, PdfTextItemLike } from "../types.ts";
import { alignItems, readInk, type PageInk, type PdfPageLike } from "./glyphs.ts";
import { givenFormulas, type StructNode } from "./mathml.ts";
import { copyWithLatex, findFormulas, type PageFormulas } from "./page.ts";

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
  read?: { ink: PageInk; tree: StructNode | null } | null;
  /** The formulas, found for this layout. */
  layout?: PageLayout;
  found?: PageFormulas | null;
  done: Promise<void>;
};

/** The text items a layout was made of. Its runs know where in them they came from. */
function itemsOf(layout: PageLayout): PdfTextItemLike[] {
  const items: PdfTextItemLike[] = [];
  for (const { itemIndex, sourceOffset, text } of layout.runs) {
    const str = (items[itemIndex]?.str ?? "").padEnd(sourceOffset + text.length);
    items[itemIndex] = { str: str.slice(0, sourceOffset) + text + str.slice(sourceOffset + text.length) };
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

  function load(number: number): Entry {
    const entry: Entry = { done: Promise.resolve() };
    // One page after the other, so that a long selection doesn't keep the viewer from drawing
    entry.done = queue = queue.then(async () => {
      if (pages.get(number) !== entry) return;
      try {
        const page = (await getPage(number)) as Page | undefined;
        const [ink, tree] = page ? await Promise.all([readInk(page), page.getStructTree?.().catch(() => null)]) : [null];
        if (ink && !ink.named && !warned) {
          warned = true;
          console.warn("textglide/latex: formulas copy as plain text, because the document was opened without fontExtraProperties: true");
        }
        entry.read = ink?.named && ink.readable ? { ink, tree: (tree ?? null) as StructNode | null } : null;
      } catch {
        // The document was closed, or the page is broken
        entry.read = null;
      }
    });
    return entry;
  }

  function formulas(entry: Entry, layout: PageLayout): PageFormulas | null {
    if (entry.layout !== layout) {
      entry.layout = layout;
      entry.found = null;
      const { ink, tree } = entry.read!;
      if (alignItems(ink.glyphs, itemsOf(layout))) {
        entry.found = findFormulas(ink, layout, givenFormulas(tree));
        onPage?.(entry.found, layout.page);
      }
    }
    return entry.found!;
  }

  return {
    async prepare(layouts) {
      const wanted = layouts.slice(0, maxPages);
      for (const { page } of wanted) {
        const entry = pages.get(page);
        pages.delete(page);
        pages.set(page, entry ?? load(page));
      }
      for (const page of pages.keys()) if (pages.size > maxPages) pages.delete(page);
      await Promise.all(
        wanted.map(async (layout) => {
          const entry = pages.get(layout.page)!;
          if (entry.read === undefined) await entry.done;
          if (entry.read) formulas(entry, layout);
        }),
      );
    },
    write(layout, range, options) {
      const entry = pages.get(layout.page);
      if (!entry || entry.read === undefined) return undefined;
      const found = entry.read && formulas(entry, layout);
      return found ? copyWithLatex(layout, entry.read!.ink, found, range, options) : null;
    },
    reset() {
      pages.clear();
    },
  };
}

export type { PageFormulas } from "./page.ts";
export type { PageTextWriter } from "../types.ts";
