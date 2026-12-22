import {
  adjacentLine,
  caretOnLineAt,
  caretRect,
  expandCaretToLine,
  pageEndCaret,
  pageStartCaret,
  stepCaretByGrapheme,
  stepCaretByLine,
  stepCaretByWord,
} from "./caret.ts";
import type { FrameBounds } from "./geometry.ts";
import type { DocCaret, PageDomIndex, PageLayout } from "./types.ts";

export type ExtendKey = {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
};

export type KeyboardContext = {
  isMac: boolean;
  getLayout: (page: number) => PageLayout | null;
  /** Live geometry for a mounted page; null falls back to headless glyph interpolation. */
  getLive: (page: number) => { dom: PageDomIndex; bounds: FrameBounds } | null;
};

export type ExtendResult =
  /** `goalX` is the sticky column to pass back on the next vertical step (null after any other move). */
  | { kind: "caret"; focus: DocCaret; goalX: number | null }
  /** Document start/end: the caller resolves it, since the edge page may still have to be loaded. */
  | { kind: "document"; edge: "start" | "end" };

type Delta = -1 | 1;

/** Nearest adjacent page with selectable text. Stops at the first page whose layout is unknown. */
function adjacentPage(ctx: KeyboardContext, page: number, delta: Delta): PageLayout | null {
  for (let p = page + delta; p > 0; p += delta) {
    const layout = ctx.getLayout(p);
    if (!layout) return null;
    if (layout.runs.some((r) => !r.isBackground)) return layout;
  }
  return null;
}

const edgeOf = (layout: PageLayout, delta: Delta): DocCaret | null =>
  delta > 0 ? pageEndCaret(layout) : pageStartCaret(layout);

function stepLine(ctx: KeyboardContext, focus: DocCaret, goalX: number | null, delta: Delta): ExtendResult | null {
  const layout = ctx.getLayout(focus.page);
  if (!layout) return null;
  const live = ctx.getLive(focus.page);
  const vertical = layout.lines[layout.runs[focus.runIndex]?.lineId]?.vertical;
  const box = caretRect(layout, focus, live?.dom, live?.bounds);
  const goal = goalX ?? (box ? (vertical ? box.y : box.x) : 0);

  const local = stepCaretByLine(layout, focus, delta, live?.dom, live?.bounds, goal);
  if (local) return { kind: "caret", focus: local, goalX: goal };

  const next = adjacentPage(ctx, focus.page, delta);
  const line = next && adjacentLine(next, delta > 0 ? -1 : next.lines.length, delta);
  if (next && line) {
    const nextLive = ctx.getLive(next.page);
    return { kind: "caret", focus: caretOnLineAt(next, line, goal, nextLive?.dom, nextLive?.bounds), goalX: goal };
  }
  // First/last line of the document: extend to its edge, as native text does
  return { kind: "caret", focus: edgeOf(layout, delta) ?? focus, goalX: goal };
}

function stepInline(ctx: KeyboardContext, focus: DocCaret, delta: Delta, byWord: boolean): DocCaret | null {
  const layout = ctx.getLayout(focus.page);
  if (!layout) return null;
  const local = byWord ? stepCaretByWord(layout, focus, delta) : stepCaretByGrapheme(layout, focus, delta);
  if (local) return local;

  const next = adjacentPage(ctx, focus.page, delta);
  if (!next) return edgeOf(layout, delta) ?? focus;
  const entry = edgeOf(next, delta > 0 ? -1 : 1);
  return entry && byWord ? (stepCaretByWord(next, entry, delta) ?? entry) : entry;
}

/**
 * Resolve where Shift+<key> moves the selection focus. Returns null for keys that do not extend a
 * selection. A result equal to `focus` means the caret is already at the edge.
 */
export function resolveExtendKey(
  event: ExtendKey,
  focus: DocCaret,
  goalX: number | null,
  ctx: KeyboardContext,
): ExtendResult | null {
  const { key, altKey, ctrlKey, metaKey } = event;
  if (metaKey && !ctx.isMac) return null;

  const at = (caret: DocCaret | null): ExtendResult | null => (caret ? { kind: "caret", focus: caret, goalX: null } : null);
  const lineEdge = (edge: "start" | "end"): ExtendResult | null => {
    const layout = ctx.getLayout(focus.page);
    return at(layout && expandCaretToLine(layout, focus)[edge]);
  };

  switch (key) {
    case "ArrowLeft":
    case "ArrowRight": {
      const delta: Delta = key === "ArrowRight" ? 1 : -1;
      if (metaKey) return lineEdge(delta > 0 ? "end" : "start");
      return at(stepInline(ctx, focus, delta, altKey || ctrlKey));
    }
    case "ArrowUp":
    case "ArrowDown": {
      const delta: Delta = key === "ArrowDown" ? 1 : -1;
      if (metaKey) return { kind: "document", edge: delta > 0 ? "end" : "start" };
      return stepLine(ctx, focus, goalX, delta);
    }
    case "Home":
    case "End": {
      const edge = key === "Home" ? "start" : "end";
      return ctrlKey && !ctx.isMac ? { kind: "document", edge } : lineEdge(edge);
    }
    default:
      return null;
  }
}

type Box = { left: number; top: number; right: number; bottom: number };

/** Smallest scroll delta that brings `target` inside `viewport` with `margin` px to spare. */
export function scrollDeltaToReveal(target: Box, viewport: Box, margin: number): { dx: number; dy: number } {
  const axis = (lo: number, hi: number, viewLo: number, viewHi: number): number => {
    const m = Math.max(0, Math.min(margin, (viewHi - viewLo - (hi - lo)) / 2));
    if (lo < viewLo + m) return lo - (viewLo + m);
    if (hi > viewHi - m) return hi - (viewHi - m);
    return 0;
  };
  return {
    dx: axis(target.left, target.right, viewport.left, viewport.right),
    dy: axis(target.top, target.bottom, viewport.top, viewport.bottom),
  };
}
