import { pageEndCaret, pageStartCaret, resolveCaretOnPage } from "./caret.ts";
import { measurePageFromDom } from "./domMeasure.ts";
import { getPageFrameBounds, unrotatePoint } from "./geometry.ts";
import { PageSelectionOverlay } from "./renderer.ts";
import type {
  DocCaret,
  PageDomIndex,
  PageLayout,
  Point,
  RegisteredPageHandle,
} from "./types.ts";

export type MountedPage = {
  readonly page: number;
  readonly pageElement: HTMLElement;
  readonly textLayer: HTMLElement;
  readonly canvas: HTMLCanvasElement | null;
  readonly layout: PageLayout;
  readonly dom: PageDomIndex;
  readonly overlay: PageSelectionOverlay | null;
};

export type ClientHit = {
  caret: DocCaret;
  page: number;
  distancePx: number;
  emPx: number;
  directHit: boolean;
  blockId: number;
  lineId: number;
};

/**
 * Manages mounted PDF.js pages, a bounded LRU cache of pure DOM-free PageLayouts,
 * a reverse Text-node map for touch reconciliation, and multi-page hit-testing.
 */
export class PageRegistry {
  readonly mounted = new Map<number, MountedPage>();
  readonly layoutCache = new Map<number, PageLayout>();
  readonly textNodeToCaretBase = new WeakMap<Text, { page: number; runIndex: number; itemIndex: number }>();

  private sortedLayouts: readonly PageLayout[] | null = null;
  private readonly maxCachedPages: number;
  private readonly renderOverlay: boolean;
  private readonly marginMarkers: boolean;

  constructor(options: { maxCachedPages: number; renderOverlay: boolean; marginMarkers: boolean }) {
    this.maxCachedPages = Math.max(8, options.maxCachedPages);
    this.renderOverlay = options.renderOverlay;
    this.marginMarkers = options.marginMarkers;
  }

  getLayout(page: number): PageLayout | null {
    const mp = this.mounted.get(page);
    if (mp) return mp.layout;
    const cached = this.layoutCache.get(page);
    if (cached) {
      // Touch LRU order
      this.layoutCache.delete(page);
      this.layoutCache.set(page, cached);
      return cached;
    }
    return null;
  }

  cacheLayout(layout: PageLayout, pinnedRange?: { startPage: number; endPage: number } | null): void {
    this.layoutCache.delete(layout.page);
    this.layoutCache.set(layout.page, layout);
    this.sortedLayouts = null;
    this.trim(pinnedRange);
  }

  /** Forget the pages used longest ago, except those on screen and those in the pinned range. */
  trim(pinnedRange?: { startPage: number; endPage: number } | null): void {
    if (this.layoutCache.size <= this.maxCachedPages) return;
    for (const page of this.layoutCache.keys()) {
      if (this.layoutCache.size <= this.maxCachedPages) break;
      if (this.mounted.has(page)) continue;
      if (pinnedRange && page >= pinnedRange.startPage && page <= pinnedRange.endPage) continue;
      this.layoutCache.delete(page);
      this.sortedLayouts = null;
    }
  }

  /** The layouts of all pages that were read, in their order. Every page of a selection asks for them. */
  allLayouts(): readonly PageLayout[] {
    return (this.sortedLayouts ??= [...this.layoutCache.values()].sort((a, b) => a.page - b.page));
  }

  register(
    handle: RegisteredPageHandle,
    pinnedRange?: { startPage: number; endPage: number } | null,
  ): { entry: MountedPage; dispose: () => void } | null {
    const frame = getPageFrameBounds(handle.textLayer, handle.pageElement);
    if (!(frame.width > 0 && frame.height > 0)) return null;

    this.unregister(handle.page);

    const { layout, dom } = measurePageFromDom(handle.page, handle.textLayer, handle.pageElement, {
      items: handle.items,
      styles: handle.styles,
      textDivs: handle.textDivs,
    });

    for (const [runIndex, node] of dom.nodesByRun) {
      const run = layout.runs[runIndex];
      if (run) {
        this.textNodeToCaretBase.set(node, { page: handle.page, runIndex, itemIndex: run.itemIndex });
      }
    }

    const overlayHost = handle.overlayHost ?? handle.textLayer.parentElement ?? handle.pageElement;
    const overlay = this.renderOverlay
      ? new PageSelectionOverlay(handle.pageElement, overlayHost, { marginMarkers: this.marginMarkers })
      : null;

    const entry: MountedPage = {
      page: handle.page,
      pageElement: handle.pageElement,
      textLayer: handle.textLayer,
      canvas: handle.canvas ?? handle.pageElement.querySelector("canvas"),
      layout,
      dom,
      overlay,
    };

    this.mounted.set(handle.page, entry);
    this.cacheLayout(layout, pinnedRange);

    return {
      entry,
      // Token-checked disposer: stale cleanup from an earlier zoom render NEVER removes a newer registration!
      dispose: () => {
        if (this.mounted.get(handle.page) === entry) {
          this.unregister(handle.page);
        }
      },
    };
  }

  unregister(page: number): void {
    const existing = this.mounted.get(page);
    if (!existing) return;
    existing.overlay?.destroy();
    this.mounted.delete(page);
    // `existing.layout` is already pure/DOM-free in `layoutCache`; `existing.dom` is GC'd immediately!
  }

  getSortedMounted(): MountedPage[] {
    return [...this.mounted.values()].sort((a, b) => a.page - b.page);
  }

  allKnownPages(): number[] {
    return [...new Set([...this.mounted.keys(), ...this.layoutCache.keys()])].sort((a, b) => a - b);
  }

  isInsideMountedPage(target: EventTarget | null): boolean {
    // Not `instanceof`: in a frame, nodes belong to another window
    if (!(target as Node | null)?.nodeType) return false;
    for (const mp of this.mounted.values()) {
      if (mp.pageElement.contains(target as Node)) return true;
    }
    return false;
  }

  remapCaret(caret: DocCaret, layout: PageLayout, oldLayout?: PageLayout | null): DocCaret {
    // Preserve exact item-relative UTF-16 offset even when PDF.js search highlighting splits a span!
    const oldRun = oldLayout?.runs[caret.runIndex];
    const itemOffset = oldRun && oldRun.itemIndex === caret.itemIndex ? oldRun.sourceOffset + caret.offset : caret.offset;

    const firstRunIdx = layout.itemToRun.get(caret.itemIndex);
    if (firstRunIdx !== undefined) {
      let bestRun = layout.runs[firstRunIdx];
      // Check all fragments belonging to this itemIndex
      for (let i = 0; i < layout.runs.length; i++) {
        const cand = layout.runs[i];
        if (cand.itemIndex !== caret.itemIndex) continue;
        if (itemOffset >= cand.sourceOffset && itemOffset <= cand.sourceOffset + cand.text.length) {
          return {
            page: layout.page,
            runIndex: cand.runIndex,
            offset: itemOffset - cand.sourceOffset,
            itemIndex: cand.itemIndex,
          };
        }
        bestRun = cand;
      }
      return {
        page: layout.page,
        runIndex: bestRun.runIndex,
        offset: Math.max(0, Math.min(bestRun.text.length, itemOffset - bestRun.sourceOffset)),
        itemIndex: bestRun.itemIndex,
      };
    }

    const fallback = layout.runs[Math.min(caret.runIndex, Math.max(0, layout.runs.length - 1))];
    if (!fallback) return caret;
    return {
      page: layout.page,
      runIndex: fallback.runIndex,
      offset: Math.max(0, Math.min(fallback.text.length, caret.offset)),
      itemIndex: fallback.itemIndex,
    };
  }

  /**
   * Resolve a viewport client coordinate across all mounted pages, handling rotated pages,
   * page margins, inter-page gaps, spread views, and blank/figure-only pages smoothly.
   */
  resolveClientPoint(
    client: Point,
    preferredBlockByPage?: Map<number, number>,
    previousLineByPage?: Map<number, number>,
  ): ClientHit | null {
    const pages = this.getSortedMounted().filter((mp) => mp.layout.runs.length > 0);
    if (!pages.length) return null;

    const rects = pages.map((mp) => ({ mp, rect: getPageFrameBounds(mp.textLayer, mp.pageElement) }));
    const verticalMatches = rects.filter(({ rect }) => client.y >= rect.top && client.y <= rect.bottom);

    let chosen: { mp: MountedPage; rect: DOMRect } | null = null;
    let clampedGapEnd: "start" | "end" | null = null;

    if (verticalMatches.length) {
      chosen = verticalMatches.reduce((best, cur) => {
        const bestDx = Math.max(best.rect.left - client.x, client.x - best.rect.right, 0);
        const curDx = Math.max(cur.rect.left - client.x, client.x - cur.rect.right, 0);
        return curDx < bestDx ? cur : best;
      });
    } else if (client.y < rects[0].rect.top) {
      chosen = rects[0];
      clampedGapEnd = "start";
    } else if (client.y > rects[rects.length - 1].rect.bottom) {
      chosen = rects[rects.length - 1];
      clampedGapEnd = "end";
    } else {
      for (let i = 0; i < rects.length - 1; i++) {
        const above = rects[i];
        const below = rects[i + 1];
        if (client.y > above.rect.bottom && client.y < below.rect.top) {
          const mid = (above.rect.bottom + below.rect.top) / 2;
          if (client.y <= mid) {
            chosen = above;
            clampedGapEnd = "end";
          } else {
            chosen = below;
            clampedGapEnd = "start";
          }
          break;
        }
      }
    }

    if (!chosen || !(chosen.rect.width > 0 && chosen.rect.height > 0)) return null;
    const { mp, rect } = chosen;

    if (clampedGapEnd) {
      const edgeCaret = clampedGapEnd === "start" ? pageStartCaret(mp.layout) : pageEndCaret(mp.layout);
      if (!edgeCaret) return null;
      const run = mp.layout.runs[edgeCaret.runIndex];
      const gapDist =
        clampedGapEnd === "start" ? Math.max(0, rect.top - client.y) : Math.max(0, client.y - rect.bottom);
      return {
        caret: edgeCaret,
        page: mp.page,
        distancePx: gapDist,
        emPx: (run ? (run.vertical ? run.rect.width : run.rect.height) : mp.layout.medianEm) * rect.height,
        directHit: false,
        blockId: run?.blockId ?? 0,
        lineId: run?.lineId ?? 0,
      };
    }

    const screenLocal: Point = {
      x: (client.x - rect.left) / rect.width,
      y: (client.y - rect.top) / rect.height,
    };
    const logicalLocal = unrotatePoint(screenLocal, mp.layout.mainRotation);

    const resolved = resolveCaretOnPage(mp.layout, logicalLocal, {
      dom: mp.dom,
      pageBounds: rect,
      preferredBlockId: preferredBlockByPage?.get(mp.page),
      previousLineId: previousLineByPage?.get(mp.page),
    });
    if (!resolved) return null;

    const run = mp.layout.runs[resolved.caret.runIndex];
    const rotatedAxes = mp.layout.mainRotation === 90 || mp.layout.mainRotation === 270;
    const logicalW = rotatedAxes ? rect.height : rect.width;
    const logicalH = rotatedAxes ? rect.width : rect.height;

    return {
      caret: resolved.caret,
      page: mp.page,
      distancePx: Math.hypot(resolved.dx * logicalW, resolved.dy * logicalH),
      emPx: resolved.em * (resolved.vertical ? logicalW : logicalH),
      directHit: resolved.directHit,
      blockId: resolved.blockId,
      lineId: run?.lineId ?? 0,
    };
  }

  destroy(): void {
    for (const mp of this.mounted.values()) {
      mp.overlay?.destroy();
    }
    this.mounted.clear();
    this.layoutCache.clear();
    this.sortedLayouts = null;
  }
}
