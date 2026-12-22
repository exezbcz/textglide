import {
  clientRectToLogical,
  getPageFrameBounds,
  normalizeCardinalRotation,
  type CardinalRotation,
  type FrameBounds,
} from "./geometry.ts";
import { hangingGlyph, mayHang, placeHangingGlyphs, type HangingGlyph } from "./hangingGlyphs.ts";
import { buildPageLayout, type RawPositionedRun } from "./layout.ts";
import { graphemeOffsets } from "./text.ts";
import type {
  LayoutRun,
  NormalizedRect,
  PageDomIndex,
  PageLayout,
  PdfTextItemLike,
  PdfTextStyles,
} from "./types.ts";

/** Where PDF.js puts the baseline inside a span: its fallback fonts all have an ascent near 0.8. */
const SPAN_BASELINE = 0.8;

/**
 * Collect direct PDF.js text-layer spans without picking up nested highlight wrappers
 * (e.g. PDF.js TextHighlighter `<span class="highlight">`).
 */
function collectDirectTextSpans(textLayer: HTMLElement): HTMLElement[] {
  const spans: HTMLElement[] = [];
  const visit = (parent: HTMLElement) => {
    for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.classList.contains("markedContent")) {
        visit(child);
      } else if (child.tagName === "SPAN") {
        spans.push(child);
      }
    }
  };
  visit(textLayer);
  return spans;
}

/**
 * Scrape a rendered PDF.js text layer into an immutable, DOM-free PageLayout PLUS a
 * separate PageDomIndex (discarded cleanly when the page unmounts).
 *
 * Handles:
 * - Multi-node spans split by PDF.js search highlighting (`TreeWalker(SHOW_TEXT)`).
 * - Optional 1:1 `textDivs` array for exact item-index alignment even with empty EOL items.
 * - Marked-content entries in `items` (maps textDiv ordinal -> real text item index).
 */
export function measurePageFromDom(
  page: number,
  textLayer: HTMLElement,
  pageElement: HTMLElement,
  options: {
    items?: readonly PdfTextItemLike[];
    styles?: PdfTextStyles;
    textDivs?: readonly HTMLElement[];
  } = {},
): { layout: PageLayout; dom: PageDomIndex } {
  const bounds = getPageFrameBounds(textLayer, pageElement);
  if (!(bounds.width > 0 && bounds.height > 0)) {
    return { layout: buildPageLayout(page, [], options.items), dom: { nodesByRun: new Map() } };
  }

  const mainRotation = normalizeCardinalRotation(Number(textLayer.dataset.mainRotation ?? 0));
  const doc = textLayer.ownerDocument;
  const measureRange = doc.createRange();

  // Map textDiv ordinal -> source item index, skipping marked-content entries without `str`
  const textItemIndices: number[] | null = options.items
    ? options.items.reduce<number[]>((acc, item, idx) => {
        if (typeof item?.str === "string") acc.push(idx);
        return acc;
      }, [])
    : null;

  const spanList: ReadonlyArray<{ element: HTMLElement; itemIndex: number }> = options.textDivs
    ? options.textDivs.map((element, ordinal) => ({
        element,
        itemIndex: textItemIndices?.[ordinal] ?? ordinal,
      }))
    : collectDirectTextSpans(textLayer).map((element, ordinal) => {
        const attr = element.dataset.itemIndex !== undefined ? Number(element.dataset.itemIndex) : NaN;
        const itemIndex = Number.isSafeInteger(attr) ? attr : (textItemIndices?.[ordinal] ?? ordinal);
        return { element, itemIndex };
      });

  const rawRuns: RawPositionedRun[] = [];
  const nodesByIdentity = new Map<string, Text>();
  const hanging = new Map<RawPositionedRun, HangingGlyph & { em: number }>();
  const logicalAspect = mainRotation % 180 === 0 ? bounds.height / bounds.width : bounds.width / bounds.height;

  for (const { element, itemIndex } of spanList) {
    if (!element.isConnected) continue;
    const ownRotate = parseFloat(element.style.getPropertyValue("--rotate")) || 0;
    const rtl = element.dir === "rtl";
    const hasEOL = Boolean(options.items?.[itemIndex]?.hasEOL);

    // Enumerate EVERY Text node descendant inside the span (preserves suffix text under search highlights!)
    const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode() as Text | null;
    let sourceOffset = 0;

    while (textNode) {
      const data = textNode.data;
      const len = data.length;
      if (len > 0 && data.trim()) {
        measureRange.setStart(textNode, 0);
        measureRange.setEnd(textNode, len);
        const rangeBox = measureRange.getBoundingClientRect();
        const box = rangeBox.width > 0 && rangeBox.height > 0 ? rangeBox : element.getBoundingClientRect();
        const logicalRect = clientRectToLogical(box, bounds, mainRotation);
        if (logicalRect) {
          const raw: RawPositionedRun = {
            itemIndex,
            sourceOffset,
            text: data,
            hasEOL,
            rect: logicalRect,
            angle: ownRotate,
            rtl,
          };
          rawRuns.push(raw);

          const item = options.items?.[itemIndex];
          const style = item?.fontName ? options.styles?.[item.fontName] : undefined;
          // The span box is one font size tall; a Range box adds the fallback font's own line gap.
          const span = mayHang(data, style)
            ? clientRectToLogical(element.getBoundingClientRect(), bounds, mainRotation)
            : null;
          // PDF.js stretches a span to its true width only when it holds several characters,
          // so the width of a lone bracket comes from the item or stays unknown.
          const glyph = span
            ? hangingGlyph(data, item?.width && item.height ? item.width / item.height : undefined, style)
            : null;
          if (span && glyph) {
            hanging.set(raw, { ...glyph, em: Math.round(ownRotate / 90) % 2 !== 0 ? span.width : span.height });
          }
          nodesByIdentity.set(`${itemIndex}:${sourceOffset}`, textNode);
        }
      }
      sourceOffset += len;
      textNode = walker.nextNode() as Text | null;
    }
  }

  if (hanging.size) placeHangingGlyphs(rawRuns, hanging, SPAN_BASELINE, logicalAspect);

  const layout = buildPageLayout(page, rawRuns, options.items, {
    mainRotation,
    viewportSize: { width: bounds.width, height: bounds.height },
  });

  const nodesByRun = new Map<number, Text>();
  for (const run of layout.runs) {
    const node = nodesByIdentity.get(`${run.itemIndex}:${run.sourceOffset}`);
    if (node) nodesByRun.set(run.runIndex, node);
  }

  return { layout, dom: { nodesByRun } };
}

function interpolateGraphemeRect(run: LayoutRun, index: number, count: number): NormalizedRect {
  if (count <= 0) return run.rect;
  if (run.vertical) {
    const step = run.rect.height / count;
    const is270 = Math.round(run.angle / 90) % 4 === 3;
    const t = run.rtl !== is270 ? count - 1 - index : index;
    return { x: run.rect.x, y: run.rect.y + step * t, width: run.rect.width, height: step };
  }
  const step = run.rect.width / count;
  const t = run.rtl ? count - 1 - index : index;
  return { x: run.rect.x + step * t, y: run.rect.y, width: step, height: run.rect.height };
}

/**
 * Measure every grapheme interval [offsets[i], offsets[i+1]] using non-collapsed DOM Ranges.
 * Caches `run.graphemeRects` ONLY when ALL graphemes measured cleanly (or headless), so a
 * partial 0×0 transient measurement never becomes permanent!
 */
export function ensureGraphemeRects(
  run: LayoutRun,
  node?: Text | null,
  frameBounds?: FrameBounds,
  mainRotation: CardinalRotation = 0,
): { offsets: number[]; rects: NormalizedRect[] } {
  const offsets = (run.graphemeOffsets ??= graphemeOffsets(run.text));
  const count = Math.max(0, offsets.length - 1);
  if (run.graphemeRects && run.graphemeRects.length === count) {
    return { offsets, rects: run.graphemeRects };
  }

  const rects: NormalizedRect[] = new Array(count);
  // The live span of a hanging glyph sits above the ink that `run.rect` already covers.
  const hasLiveNode = Boolean(node && node.isConnected && !run.hanging);
  let allMeasured = true;

  if (hasLiveNode && frameBounds && frameBounds.width > 0 && frameBounds.height > 0) {
    const range = node!.ownerDocument.createRange();
    for (let i = 0; i < count; i++) {
      range.setStart(node!, offsets[i]);
      range.setEnd(node!, offsets[i + 1]);
      const box = range.getBoundingClientRect();
      const logical = box.width > 0 || box.height > 0 ? clientRectToLogical(box, frameBounds, mainRotation) : null;
      if (logical) {
        rects[i] = logical;
      } else {
        allMeasured = false;
        rects[i] = interpolateGraphemeRect(run, i, count);
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      rects[i] = interpolateGraphemeRect(run, i, count);
    }
  }

  if (allMeasured || !hasLiveNode) {
    run.graphemeRects = rects;
  }
  return { offsets, rects };
}

/** Compatibility alias matching earlier API. */
export function buildPageLayoutFromDom(
  page: number,
  textLayer: HTMLElement,
  pageElement: HTMLElement,
  items?: readonly PdfTextItemLike[],
): PageLayout {
  return measurePageFromDom(page, textLayer, pageElement, { items }).layout;
}
