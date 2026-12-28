import { stepEdgeAutoscroll, type AutoscrollRemainder } from "./autoscroll.ts";
import {
  caretEquals,
  caretRect,
  compareCarets,
  expandCaretToLine,
  expandCaretToParagraph,
  expandCaretToWord,
  orderCarets,
  pageEndCaret,
  pageStartCaret,
} from "./caret.ts";
import { getPageFrameBounds, rectBottom, rectRight, rotateRectToScreen } from "./geometry.ts";
import { computePageHighlightGeometry } from "./highlight.ts";
import { expandRectsToVectorInk, getVectorInkMask, inkMaskState } from "./inkProbe.ts";
import { resolveExtendKey, scrollDeltaToReveal, type KeyboardContext } from "./keyboard.ts";
import { PageRegistry, type MountedPage } from "./registry.ts";
import { computeUtf16Ranges, extractSliceText, joinMultiPageText, type ExtractTextOptions } from "./text.ts";
import type {
  DocCaret,
  DocumentSelection,
  NormalizedRect,
  PageLayout,
  PageSelectionSlice,
  PageTextWriter,
  PdfSelectionOptions,
  Point,
  RegisteredPageHandle,
  SelectionGranularity,
  Utf16Interval,
} from "./types.ts";

type GestureState = {
  pointerId: number;
  pointerType: string;
  startClient: Point;
  client: Point;
  anchor: DocCaret | null;
  rawFocus: DocCaret | null;
  focus: DocCaret | null;
  granularity: SelectionGranularity;
  anchorRange: { start: DocCaret; end: DocCaret } | null;
  preferredBlockByPage: Map<number, number>;
  previousLineByPage: Map<number, number>;
  pendingMargin: boolean;
  moved: boolean;
  shift: boolean;
  capturedPointer: boolean;
  startedOnLink: boolean;
  /** From the finger to the caret it moves. A finger holds a handle beside the text, not on it. */
  grip?: Point;
};

type DocumentEdge = "start" | "end";

type SliceGeometry = {
  rects: NormalizedRect[];
  obstacles: NormalizedRect[];
};

type CachedRectSlice = SliceGeometry & {
  key: string;
  /** When to measure again, because the page did not look painted yet. `Infinity` when there is nothing to wait for. */
  retryAt: number;
};

const INTERACTIVE_SELECTOR =
  "input, textarea, select, button, label, summary, [role=button], .annotationEditorLayer";
const LINK_SELECTOR = "a, .linkAnnotation";

const DRAG_THRESHOLD_PX = 3;
const TAP_MAX_MOVE_PX = 10;
const TAP_MAX_MS = 500;
/** As long as macOS and Windows wait for the second click of a double click. */
const CLICK_STREAK_MS = 500;
const TOUCH_SETTLE_MS = 300;
/** How far from its caret a finger may take a handle of iOS. */
const HANDLE_REACH_PX = 48;
const REVEAL_MARGIN_PX = 24;
const MAX_PARALLEL_LOADS = 4;

export type PdfSelectionController = {
  /** Register a rendered PDF.js page (safe to call again on zoom/re-render). */
  registerPage: (handle: RegisteredPageHandle) => () => void;
  /** Unregister a page (e.g. when scrolled out of a virtualized render window). */
  unregisterPage: (page: number) => void;
  /** Read the current document selection, or null when collapsed/empty. */
  getSelection: () => DocumentSelection | null;
  /** Programmatically set selection between two document carets. */
  setSelection: (anchor: DocCaret, focus: DocCaret) => void;
  /** Select all known text, or the whole document when `pageCount` and `loadPageLayout` are set. */
  selectAll: () => void;
  /** Clear the active selection and remove all live overlays. */
  clear: () => void;
  /** Forget everything about the open document: selection, pages and cached layouts. Call it when the host opens another one. */
  reset: () => void;
  /** Get the structured PageLayout for a page (for diagnostics / custom integrations). */
  getPageLayout: (page: number) => PageLayout | null;
  /** Dispose all listeners and overlays. */
  destroy: () => void;
};

function isMacPlatform(doc: Document): boolean {
  const nav = doc.defaultView?.navigator;
  return /Mac|iPhone|iPad|iPod/u.test(nav?.platform ?? nav?.userAgent ?? "");
}

/** The viewer that copies on a page. `disown` makes it stop when another one gets the newest selection, and every new selection is an entry of its own. */
const copying = new WeakMap<Document, { disown: () => void; change: number }>();

/** Not `instanceof`: in a frame, elements belong to another window. */
const isElement = (target: EventTarget | null): target is Element => (target as Node | null)?.nodeType === 1;

/** What has the focus, from the outside in: a web component only shows itself, and `contains` doesn't look into one. */
function focusPath(container: Element): Element[] {
  const path: Element[] = [];
  // From the outside nobody sees into a closed component, but the viewer may stand in it
  const roots = new Set([container.ownerDocument, container.getRootNode() as Document | ShadowRoot]);
  for (const root of roots) for (let el = root.activeElement; el; el = el.shadowRoot?.activeElement ?? null) path.push(el);
  return path;
}

function isEditableNode(target: EventTarget | null): boolean {
  if (!isElement(target)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  // An SVG doesn't say it itself. A part that is set to "false" inside an editor is not editable
  const host = target.closest("[contenteditable]") as HTMLElement | null;
  return (target as HTMLElement).isContentEditable === true || host?.isContentEditable === true;
}

/** What a slice asks the page for. It is emptied when its document goes, so a selection kept by the host holds no DOM. */
type SliceSource = {
  geometry: ((layout: PageLayout, start: DocCaret, end: DocCaret) => SliceGeometry) | null;
  writer: PageTextWriter | undefined;
  text: Required<Pick<ExtractTextOptions, "dehyphenate" | "normalizeUnicode">>;
  /** The pages that were read so far. */
  pages: (() => readonly PageLayout[]) | null;
};

const textOptions = ({ text, pages }: SliceSource): ExtractTextOptions => (pages ? { ...text, pages: pages() } : text);

// These two stand outside of the controller, because a getter keeps everything alive that is in scope where it is written

function createSlice(source: SliceSource, layout: PageLayout, start: DocCaret, end: DocCaret, geometry: SliceGeometry | null, unwritten: Set<number>): PageSelectionSlice {
  const { page } = layout;
  const range = { startRun: start.runIndex, startOffset: start.offset, endRun: end.runIndex, endOffset: end.offset };
  let plain: string | null = null;
  let raw: string | null = null;
  const extract = () => extractSliceText(layout, range.startRun, range.startOffset, range.endRun, range.endOffset, textOptions(source));

  let written: string | null | undefined = source.writer ? undefined : null;
  if (source.writer) unwritten.add(page);
  const ensureWritten = () => {
    if (written === undefined) {
      try {
        written = source.writer ? source.writer.write(layout, range, textOptions(source)) : null;
      } catch {
        written = null;
      }
      if (written !== undefined) unwritten.delete(page);
    }
    return written ?? (plain ??= extract().text);
  };

  let utf16: { ranges: Utf16Interval[]; envelope?: Utf16Interval } | null = null;
  const ensureUtf16 = () => (utf16 ??= computeUtf16Ranges(layout, range.startRun, range.startOffset, range.endRun, range.endOffset));
  const ensureGeometry = () =>
    (geometry ??=
      source.geometry?.(layout, start, end) ??
      computePageHighlightGeometry(layout, range.startRun, range.startOffset, range.endRun, range.endOffset, layout.viewportSize));

  return {
    page,
    start,
    end,
    get rects() {
      return ensureGeometry().rects;
    },
    get obstacles() {
      return ensureGeometry().obstacles;
    },
    get text() {
      return ensureWritten();
    },
    get rawText() {
      return (raw ??= extract().rawText);
    },
    get utf16Ranges() {
      return ensureUtf16().ranges;
    },
    get utf16Range() {
      return ensureUtf16().envelope;
    },
  };
}

function createSelection(
  selection: Omit<DocumentSelection, "text" | "rawText">,
  unwritten: ReadonlySet<number>,
  source: SliceSource,
): DocumentSelection {
  let text: string | null = null;
  let raw: string | null = null;
  return {
    ...selection,
    get text() {
      if (text !== null) return text;
      const joined = joinMultiPageText(selection.pages.map((s) => s.text), textOptions(source));
      if (!unwritten.size) text = joined;
      return joined;
    },
    get rawText() {
      return (raw ??= selection.pages.map((s) => s.rawText).join("\n"));
    },
  };
}

/**
 * Create an instance-scoped geometric PDF selection controller.
 * Mount multiple independent instances on the same page with zero cross-talk.
 */
export function createPdfSelection(options: PdfSelectionOptions): PdfSelectionController {
  const {
    scroller,
    container = scroller,
    shouldIgnoreTarget,
    loadPageLayout,
    textWriter,
    maxCachedPages = 48,
    dehyphenate = true,
    normalizeUnicode = true,
    marginMarkers = false,
    renderOverlay = true,
    probeVectorInk = true,
    enableTouch = true,
    onChange,
    onComplete,
    onClear,
  } = options;

  const doc = scroller.ownerDocument;
  const view = doc.defaultView!;
  const abort = new AbortController();
  const { signal } = abort;

  const registry = new PageRegistry({ maxCachedPages, renderOverlay, marginMarkers });
  const rectSliceCache = new Map<number, CachedRectSlice>();

  let current: DocumentSelection | null = null;
  /** Retained independently of `current` so single-click + Shift+Arrow works and selection can collapse to zero. */
  let collapsedCaret: DocCaret | null = null;
  let gesture: GestureState | null = null;
  let rafId: number | null = null;
  let lastFrameTs = 0;
  let lastClickTime = 0;
  let lastClickPoint: Point = { x: 0, y: 0 };
  let clickCount = 0;
  let lastGestureDragged = false;
  let ownsCopy = false;
  let destroyed = false;
  let preloadGen = 0;
  let lastCommittedSig = "";
  /** Bumped by every selection change; cancels a pending load of the document's edge pages. */
  let edgeGen = 0;
  /** Bumped by reset(), so a layout still loading from the previous document is dropped. */
  let documentEpoch = 0;
  /** Column kept across consecutive Shift+Up/Down presses. */
  let goalX: number | null = null;
  /** What we last wrote to the browser Selection. Carets, not nodes, so unmounted DOM is not retained. */
  let syncedCarets: { anchor: DocCaret; focus: DocCaret } | null = null;
  let touchTap: { pointerId: number; start: Point; time: number; sig: string; from: DocumentSelection } | null = null;
  /** Until when iOS may still tell of a drag that has ended. */
  let handleEcho = 0;
  let settleTimer: number | null = null;
  /** Reads a page again that was not painted yet when it was selected. */
  let inkTimer: number | null = null;
  const scrollRemainder: AutoscrollRemainder = { x: 0, y: 0 };
  /** Pages registered while hidden (0x0), waiting for a size. */
  const pendingMounts = new Map<number, () => void>();

  const pinnedRange = () =>
    current ? { startPage: current.start.page, endPage: current.end.page } : null;

  /** Once for all pages that go together, such as those of a viewer that is closed. */
  let trimming = false;
  const trimSoon = () => {
    if (trimming) return;
    trimming = true;
    queueMicrotask(() => {
      trimming = false;
      registry.trim(pinnedRange());
    });
  };

  /** Only Safari's engine on iOS knows the first of these, and only from version 26 on the second. */
  const isIOS = Boolean(view.CSS?.supports?.("-webkit-touch-callout", "none"));
  const fadesHighlight = isIOS && view.CSS.supports("anchor-name", "--a");

  const disown = () => setOwning(false);
  const setOwning = (owning: boolean) => {
    if (owning) {
      const last = copying.get(doc);
      if (last?.disown !== disown || last.change !== edgeGen) copying.set(doc, { disown, change: edgeGen });
      if (last?.disown !== disown) last?.disown();
    } else if (copying.get(doc)?.disown === disown) copying.delete(doc);
    ownsCopy = owning;
    if (owning) container.setAttribute("data-textglide-owning", "true");
    else container.removeAttribute("data-textglide-owning");
  };

  /** Looks the page up on each call, so slices held by the host never retain an unmounted page's DOM. */
  const measurePage = (layout: PageLayout) => {
    const entry = registry.mounted.get(layout.page);
    const mp = entry?.layout === layout ? entry : undefined;
    const canvas = probeVectorInk ? mp?.canvas : null;
    const bounds = mp ? getPageFrameBounds(mp.textLayer, mp.pageElement) : undefined;
    const pageSize =
      bounds && bounds.width > 0 && bounds.height > 0
        ? { width: bounds.width, height: bounds.height }
        : layout.viewportSize;
    return { entry, mp, canvas, bounds, pageSize };
  };

  const computeSliceGeometry = (layout: PageLayout, start: DocCaret, end: DocCaret): CachedRectSlice => {
    const { entry, mp, canvas, bounds, pageSize } = measurePage(layout);
    const canvasSig = canvas ? `${canvas.width}x${canvas.height}` : "0";
    const baseKey = `${layout.version}:${start.runIndex}:${start.offset}:${end.runIndex}:${end.offset}:${Math.round(pageSize.width)}x${Math.round(pageSize.height)}:${canvasSig}`;

    const cached = rectSliceCache.get(layout.page);
    const now = performance.now();
    if (cached && now < cached.retryAt && cached.key === `${baseKey}:${inkMaskState(canvas).revision}`) return cached;

    const geom = computePageHighlightGeometry(
      layout,
      start.runIndex,
      start.offset,
      end.runIndex,
      end.offset,
      pageSize,
      mp?.dom,
      bounds,
    );
    const rects =
      canvas && geom.rects.length
        ? expandRectsToVectorInk(geom.rects, canvas, pageSize, layout, geom.obstacles)
        : geom.rects;

    // The probe may have just built or refreshed the mask, so read its revision again
    const { revision, retryAt } = inkMaskState(canvas);
    const slice: CachedRectSlice = {
      key: `${baseKey}:${revision}`,
      rects,
      obstacles: geom.obstacles,
      // A mask that is still due was not used at all, as on a page lying on its side, and never will be
      retryAt: retryAt > now ? retryAt : Infinity,
    };
    // A slice from a superseded layout must not displace the mounted page's entry
    if (mp || !entry) rectSliceCache.set(layout.page, slice);
    return slice;
  };

  const createSource = (): SliceSource => ({
    geometry: computeSliceGeometry,
    writer: textWriter,
    text: { dehyphenate, normalizeUnicode },
    pages: () => registry.allLayouts(),
  });
  let source = createSource();
  const emptySource = () => {
    source.geometry = null;
    source.pages = null;
    source.writer = undefined;
  };

  /**
   * Materialize a multi-page DocumentSelection:
   * - Mounted pages compute cached rects (+ cached 1-bit vector InkMask).
   * - Unmounted pages compute `rects`, `text`, `rawText`, and `utf16Ranges` lazily (zero freeze on 200-page drags!).
   */
  const buildDocumentSelection = (
    anchor: DocCaret,
    focus: DocCaret,
    granularity: SelectionGranularity,
    isDragging: boolean,
  ): DocumentSelection | null => {
    if (caretEquals(anchor, focus)) return null;
    const { start, end } = orderCarets(anchor, focus);
    const slices: PageSelectionSlice[] = [];
    const layouts: PageLayout[] = [];
    /** Slices whose text the writer has not finished. */
    const unwritten = new Set<number>();
    const incompletePages: number[] = [];

    for (let pageNum = start.page; pageNum <= end.page; pageNum++) {
      const mp = registry.mounted.get(pageNum);
      const layout = mp?.layout ?? registry.getLayout(pageNum);
      if (!layout) {
        incompletePages.push(pageNum);
        continue;
      }
      if (!layout.runs.length) continue;

      const pageStart = pageNum === start.page ? start : pageStartCaret(layout);
      const pageEnd = pageNum === end.page ? end : pageEndCaret(layout);
      if (!pageStart || !pageEnd || compareCarets(pageStart, pageEnd) >= 0) continue;

      // Mounted pages evaluate eagerly for same-frame SVG painting; unmounted pages stay lazy!
      let geometry: SliceGeometry | null = null;
      if (mp) {
        geometry = computeSliceGeometry(layout, pageStart, pageEnd);
        if (!geometry.rects.length) continue;
      }

      slices.push(createSlice(source, layout, pageStart, pageEnd, geometry, unwritten));
      layouts.push(layout);
    }

    if (!slices.length) return null;
    // Whatever a writer does, throwing at once included, the text stays there to copy
    void (async () => textWriter?.prepare(layouts))().catch(() => {});

    return createSelection(
      { anchor, focus, start, end, granularity, pages: slices, incompletePages, isDragging },
      unwritten,
      source,
    );
  };

  /** Batch ALL layout reads BEFORE SVG writes (zero layout thrashing!). */
  /** Where a caret shows on its page, in shares of the page. */
  const caretBox = (mp: MountedPage, caret: DocCaret, frame = getPageFrameBounds(mp.textLayer, mp.pageElement)) => {
    const box = caretRect(mp.layout, caret, mp.dom, frame);
    return box && rotateRectToScreen(box, mp.layout.mainRotation);
  };

  /** The middle of a caret in the window. */
  const caretClient = (caret: DocCaret): Point | null => {
    const mp = registry.mounted.get(caret.page);
    if (!mp) return null;
    const frame = getPageFrameBounds(mp.textLayer, mp.pageElement);
    const box = caretBox(mp, caret, frame);
    return box && { x: frame.left + (box.x + box.width / 2) * frame.width, y: frame.top + (box.y + box.height / 2) * frame.height };
  };

  /**
   * iOS paints its highlight and its handles natively, and no `::selection` changes them. From iOS 26 on they lie in the
   * layer of the selected text: the stylesheet fades that one, and we show the handles. When the selection spans pages,
   * or before iOS 26, they lie over everything, and the outline would be a second highlight, so it is ours that goes.
   */
  const paintHandles = (selection: DocumentSelection | null, pages: Array<{ mp: MountedPage; width: number; height: number }>) => {
    if (!isIOS) return;
    const ours = selection && fadesHighlight && selection.start.page === selection.end.page ? selection : null;
    container.toggleAttribute("data-textglide-system", Boolean(selection && !ours));
    for (const { mp, width, height } of pages) {
      const here = ours?.start.page === mp.page ? ours : null;
      const [start, end] = here ? [caretBox(mp, here.start), caretBox(mp, here.end)] : [null, null];
      mp.overlay?.paintHandles(start && end ? [start, end] : null, { width, height }, view.visualViewport?.scale);
    }
  };

  const paintOverlays = (selection: DocumentSelection | null): DOMRect => {
    const byPage = new Map<number, PageSelectionSlice>();
    if (selection) {
      for (const slice of selection.pages) byPage.set(slice.page, slice);
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const jobs: Array<{
      mp: MountedPage;
      rects: NormalizedRect[] | null;
      obstacles: NormalizedRect[];
      width: number;
      height: number;
      scale: number;
      lineEm: number;
      sliceKey?: string;
    }> = [];

    let retryAt = Infinity;
    for (const mp of registry.mounted.values()) {
      const rect = getPageFrameBounds(mp.textLayer, mp.pageElement);
      const slice = byPage.get(mp.page);
      const scaleAttr = Number(mp.textLayer.style.getPropertyValue("--total-scale-factor"));
      const scale = Number.isFinite(scaleAttr) && scaleAttr > 0 ? scaleAttr : Math.max(0.5, rect.width / 612);
      const lineEm = mp.layout.medianEm * rect.height;
      const cached = rectSliceCache.get(mp.page);
      if (slice && cached) retryAt = Math.min(retryAt, cached.retryAt);
      jobs.push({
        mp,
        rects: slice ? slice.rects : null,
        obstacles: slice?.obstacles ?? [],
        width: rect.width,
        height: rect.height,
        scale,
        lineEm,
        sliceKey: slice ? cached?.key : undefined,
      });
    }

    for (const job of jobs) {
      job.mp.overlay?.paint(
        job.rects,
        { width: job.width, height: job.height, scale: job.scale, lineEm: job.lineEm },
        job.obstacles,
        job.sliceKey,
      );
    }
    paintHandles(selection, jobs);

    cancelInk();
    if (retryAt < Infinity) inkTimer = view.setTimeout(refreshInk, retryAt - performance.now());
    return scrollerRect;
  };

  const cancelInk = () => {
    if (inkTimer !== null) view.clearTimeout(inkTimer);
    inkTimer = null;
  };

  /** Nothing tells when a canvas is painted, and the pointer may be at rest by then. */
  const refreshInk = () => {
    if (!current) return;
    const before = current;
    const next = buildDocumentSelection(before.anchor, before.focus, before.granularity, before.isDragging);
    // Pages that are not mounted have no canvas, and measuring them takes time
    const rects = (sel: DocumentSelection) =>
      JSON.stringify(sel.pages.map((slice) => registry.mounted.has(slice.page) && slice.rects));
    const isNew = next !== null && rects(next) !== rects(before);
    if (isNew) {
      current = next;
      lastCommittedSig = selectionSignature(next);
    }
    paintOverlays(current);
    if (isNew) onChange?.(next);
  };

  /** The first text of ours in `node`, or the last one. */
  const edgeText = (node: Node, last: boolean): Text | null => {
    if (registry.textNodeToCaretBase.has(node as Text)) return node as Text;
    const children = [...node.childNodes];
    if (last) children.reverse();
    for (const child of children) {
      const text = edgeText(child, last);
      if (text) return text;
    }
    return null;
  };

  /** The nearest text of ours in front of a place in a text layer, or behind it. */
  const textBeside = (node: Node, offset: number, before: boolean): Text | null => {
    const layer = [...registry.mounted.values()].find((mp) => mp.textLayer.contains(node))?.textLayer;
    for (let at: Node | null = layer ? node : null, i = offset; at; ) {
      const children = [...at.childNodes];
      const near = before ? children.slice(0, i).reverse() : children.slice(i);
      for (const child of near) {
        const text = edgeText(child, before);
        if (text) return text;
      }
      const parent: Node | null = at === layer ? null : at.parentNode;
      if (parent) i = [...parent.childNodes].indexOf(at as ChildNode) + (before ? 0 : 1);
      at = parent;
    }
    return null;
  };

  const readNativeCarets = (native: Selection): { anchor: DocCaret; focus: DocCaret } | null => {
    const { anchorNode, focusNode } = native;
    if (!anchorNode || !focusNode || !native.rangeCount) return null;
    const range = native.getRangeAt(0);
    const at = (node: Node, offset: number): DocCaret | null => {
      const base = registry.textNodeToCaretBase.get(node as Text);
      if (base) return { ...base, offset };
      if (node.nodeType === 3 && (node as Text).data.trim()) return null;
      // A handle can stop in one of the spaces that PDF.js has in spans of their own, or on iOS behind a line break
      const isEnd = range.endContainer === node && range.endOffset === offset;
      const text = textBeside(node, offset, isEnd);
      return text && { ...registry.textNodeToCaretBase.get(text)!, offset: isEnd ? text.length : 0 };
    };
    if (!registry.textNodeToCaretBase.has(anchorNode as Text) && !registry.textNodeToCaretBase.has(focusNode as Text)) {
      // Two places between texts are what a re-render left of a selection, and nobody moved them
      if ((anchorNode.nodeType !== 3 && focusNode.nodeType !== 3) || !native.toString().trim()) return null;
    }
    const anchor = at(anchorNode, native.anchorOffset);
    const focus = at(focusNode, native.focusOffset);
    return anchor && focus && { anchor, focus };
  };

  /**
   * Whether the user selected something that isn't ours: outside of the viewer, or a comment that lies on a page.
   * What a re-render leaves of our own selection ends in elements, because its text nodes are gone.
   */
  const isForeign = (native: Selection): boolean => {
    if (native.isCollapsed || !native.rangeCount) return false;
    if (!container.contains(native.getRangeAt(0).commonAncestorContainer)) return true;
    const pages = [...registry.mounted.values()];
    const unknown = [native.anchorNode, native.focusNode].filter((node) => node && !registry.textNodeToCaretBase.has(node as Text)) as Node[];
    const theirs = unknown.filter((node) => !pages.some((mp) => mp.textLayer.contains(node)));
    const texts = unknown.filter((node) => node.nodeType === 3) as Text[];
    // Also text on a page that a search has drawn anew: only the browser knows what is selected there. Spaces are
    // never known, and are fine as long as there is something between them
    if (texts.some((node) => theirs.includes(node) || node.data.trim())) return true;
    if (texts.length === 2 && !native.toString().trim()) return true;
    const onPage = (node: Node) =>
      pages.some((mp) => mp.pageElement !== node && mp.pageElement.contains(node) && !node.contains(mp.textLayer));
    return theirs.length === 2 && theirs.every(onPage) && native.toString().trim() !== "";
  };

  /** Whether a copy belongs to another viewer. The browser may have nothing selected then, so only this tells. */
  const isOthers = (): boolean => (copying.get(doc)?.disown ?? disown) !== disown;

  /** What the user has elsewhere: a selection in another viewer, a field, or a selection that isn't ours. What happens later must not take that away. */
  const elsewhere = (): unknown[] => {
    const native = doc.getSelection();
    const { anchorNode, focusNode } = native && isForeign(native) ? native : { anchorNode: null, focusNode: null };
    return [isOthers() && copying.get(doc), focusPath(container).find(isEditableNode), anchorNode, focusNode];
  };
  const isElsewhere = (): boolean => elsewhere().some(Boolean);

  /** Sync real browser Selection to mounted DOM slice so native Cmd+C & context menu work. */
  const syncNativeSelection = (selection: DocumentSelection | null) => {
    syncedCarets = null;
    const native = doc.getSelection();
    if (!native) return;

    if (!selection) {
      if (ownsCopy && native.rangeCount && container.contains(native.getRangeAt(0).commonAncestorContainer) && !isForeign(native)) {
        native.removeAllRanges();
      }
      setOwning(false);
      return;
    }

    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;

    for (const slice of selection.pages) {
      const mp = registry.mounted.get(slice.page);
      if (!mp) continue;
      if (!startNode) {
        for (let i = slice.start.runIndex; i <= slice.end.runIndex; i++) {
          const node = mp.dom.nodesByRun.get(i);
          if (node?.isConnected) {
            startNode = node;
            startOffset = i === slice.start.runIndex ? Math.min(slice.start.offset, node.length) : 0;
            break;
          }
        }
      }
      for (let i = slice.end.runIndex; i >= slice.start.runIndex; i--) {
        const node = mp.dom.nodesByRun.get(i);
        if (node?.isConnected) {
          endNode = node;
          endOffset = i === slice.end.runIndex ? Math.min(slice.end.offset, node.length) : node.length;
          break;
        }
      }
    }

    if (startNode && endNode) {
      try {
        if (compareCarets(selection.anchor, selection.focus) <= 0) {
          native.setBaseAndExtent(startNode, startOffset, endNode, endOffset);
        } else {
          native.setBaseAndExtent(endNode, endOffset, startNode, startOffset);
        }
        // Read back: the browser may have normalized the boundary points
        syncedCarets = readNativeCarets(native);
      } catch {
        // Ignore detached-node race
      }
    } else if (native.rangeCount) {
      // There is no text to select in its place. A copy would take what was selected before, and the browser may still
      // have to tell of that one, which would bring it back
      native.removeAllRanges();
    }
    setOwning(true);
  };

  /**
   * Load and cache a page that was never mounted. Resolves to false when it is unavailable. The pages to keep are
   * asked for when it arrives, because the selection may be another one by then.
   */
  const loadLayout = async (page: number, pinned: typeof pinnedRange): Promise<boolean> => {
    const epoch = documentEpoch;
    try {
      const loaded = await loadPageLayout?.(page);
      if (destroyed || epoch !== documentEpoch) return false;
      // The page may have mounted meanwhile; its measured layout is the one carets refer to
      if (loaded && !registry.getLayout(page)) registry.cacheLayout(loaded, pinned());
    } catch {
      // Reported as unavailable below
    }
    return !destroyed && registry.getLayout(page) !== null;
  };

  /** Preload any unvisited virtualized pages in the background once a selection completes. */
  const preloadIncompletePages = (selection: DocumentSelection) => {
    if (!selection.incompletePages.length || !loadPageLayout) return;
    const gen = ++preloadGen;
    const queue = [...selection.incompletePages];

    const worker = async () => {
      while (queue.length && !destroyed && gen === preloadGen) await loadLayout(queue.shift()!, pinnedRange);
    };
    void Promise.all(Array.from({ length: MAX_PARALLEL_LOADS }, worker)).then(() => {
      if (destroyed || gen !== preloadGen || !current) return;
      // Its carets may be new ones for the same place, when a page was rendered again meanwhile
      const refreshed = buildDocumentSelection(current.anchor, current.focus, current.granularity, current.isDragging);
      if (refreshed) {
        current = refreshed;
        lastCommittedSig = selectionSignature(refreshed);
        onChange?.(refreshed);
      }
    });
  };

  const selectionSignature = (sel: DocumentSelection | null): string => {
    if (!sel) return "";
    return `${sel.anchor.page}:${sel.anchor.runIndex}:${sel.anchor.offset}-${sel.focus.page}:${sel.focus.runIndex}:${sel.focus.offset}:${sel.isDragging ? 1 : 0}:${sel.incompletePages.length}`;
  };

  const cancelSettle = () => {
    if (settleTimer !== null) view.clearTimeout(settleTimer);
    settleTimer = null;
  };

  /** Touch handles report no "released" event, so a quiet period stands in for it. */
  const scheduleSettle = () => {
    cancelSettle();
    settleTimer = view.setTimeout(() => {
      settleTimer = null;
      if (destroyed || gesture || !current) return;
      preloadIncompletePages(current);
      onComplete?.(current);
    }, TOUCH_SETTLE_MS);
  };

  const commit = (next: DocumentSelection | null, emitComplete = false, sync = true): DOMRect => {
    cancelSettle();
    edgeGen++;
    goalX = null;
    const sig = selectionSignature(next);
    const wasNonEmpty = current !== null;
    if (sig === lastCommittedSig && !emitComplete) {
      return scroller.getBoundingClientRect();
    }
    lastCommittedSig = sig;
    preloadGen++;
    current = next;
    if (next) collapsedCaret = next.focus;
    if (!next?.isDragging) registry.trim(pinnedRange());

    const scrollerRect = paintOverlays(next);
    if (!next?.isDragging) {
      if (sync) syncNativeSelection(next);
      if (next && emitComplete) preloadIncompletePages(next);
    }
    onChange?.(next);
    if (emitComplete) onComplete?.(next);
    if (wasNonEmpty && !next) onClear?.();
    return scrollerRect;
  };

  const applyGranularity = (g: GestureState, rawFocus: DocCaret): { anchor: DocCaret; focus: DocCaret } => {
    if (g.granularity === "char" || !g.anchorRange) {
      return { anchor: g.anchor!, focus: rawFocus };
    }
    const focusLayout = registry.getLayout(rawFocus.page);
    if (!focusLayout) return { anchor: g.anchor!, focus: rawFocus };

    const focusExpanded =
      g.granularity === "word"
        ? expandCaretToWord(focusLayout, rawFocus)
        : g.granularity === "line"
          ? expandCaretToLine(focusLayout, rawFocus)
          : expandCaretToParagraph(focusLayout, rawFocus);

    if (compareCarets(focusExpanded.start, g.anchorRange.start) < 0) {
      return { anchor: g.anchorRange.end, focus: focusExpanded.start };
    }
    return { anchor: g.anchorRange.start, focus: focusExpanded.end };
  };

  const updateGestureFrame = (allowAutoscroll: boolean, now = performance.now()) => {
    rafId = null;
    if (!gesture) return;
    const g = gesture;
    const dt = lastFrameTs > 0 ? now - lastFrameTs : 16.667;
    lastFrameTs = now;

    if (g.pendingMargin && g.moved && !g.anchor) {
      const startHit = registry.resolveClientPoint(g.startClient);
      if (startHit) {
        g.anchor = startHit.caret;
        g.preferredBlockByPage.set(startHit.page, startHit.blockId);
        g.previousLineByPage.set(startHit.page, startHit.lineId);
        g.pendingMargin = false;
      }
    }

    let scrollerRect: DOMRect | undefined;
    if (g.anchor) {
      const hit = registry.resolveClientPoint(g.client, g.preferredBlockByPage, g.previousLineByPage);
      if (hit) {
        g.preferredBlockByPage.set(hit.page, hit.blockId);
        g.previousLineByPage.set(hit.page, hit.lineId);
        g.rawFocus = hit.caret;
        const { anchor, focus } = applyGranularity(g, hit.caret);
        g.focus = focus;
        const next = buildDocumentSelection(anchor, focus, g.granularity, true);
        scrollerRect = commit(next, false);
        // At once, for iOS shows its menu when the finger leaves, and a later change would take that away again
        if (g.grip) syncNativeSelection(next);
      }
    }

    if (allowAutoscroll && g.moved && g.anchor && stepEdgeAutoscroll(scroller, view, g.client, dt, scrollerRect, undefined, scrollRemainder)) {
      rafId = view.requestAnimationFrame((ts) => updateGestureFrame(true, ts));
    }
  };

  const scheduleFrame = () => {
    if (rafId === null) {
      rafId = view.requestAnimationFrame((ts) => updateGestureFrame(true, ts));
    }
  };

  const cancelFrame = () => {
    if (rafId !== null) {
      view.cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastFrameTs = 0;
    scrollRemainder.x = 0;
    scrollRemainder.y = 0;
  };

  /** Captured lazily: an eager capture would retarget the click of a plain press and break links. */
  const captureForDrag = (g: GestureState) => {
    try {
      container.setPointerCapture(g.pointerId);
      g.capturedPointer = true;
    } catch {
      // Synthetic events or unsupported environments
    }
  };

  /** Swallow the click that follows this pointerup, so a drag over link text does not navigate. */
  const suppressNextClick = () => {
    const onClick = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    view.addEventListener("click", onClick, { capture: true, once: true, signal });
    view.setTimeout(() => view.removeEventListener("click", onClick, true), 0);
  };

  const releaseCapture = (g: GestureState) => {
    if (g.capturedPointer) {
      try {
        container.releasePointerCapture(g.pointerId);
      } catch {
        // Ignore if already released
      }
      g.capturedPointer = false;
    }
  };

  const finishGesture = (emitComplete = true) => {
    cancelFrame();
    if (!gesture) return;
    const g = gesture;
    releaseCapture(g);
    if (g.grip) handleEcho = performance.now() + TOUCH_SETTLE_MS;
    lastGestureDragged = g.moved;
    gesture = null;

    if (!g.anchor || !g.focus || caretEquals(g.anchor, g.focus)) {
      collapsedCaret = g.anchor;
      if (g.granularity === "char" && !g.shift) {
        commit(null, emitComplete);
      }
      return;
    }

    const pair = g.moved && g.rawFocus ? applyGranularity(g, g.rawFocus) : { anchor: g.anchor, focus: g.focus };
    const finalized = buildDocumentSelection(pair.anchor, pair.focus, g.granularity, false);
    commit(finalized, emitComplete);
  };

  // --- Event handlers ---

  /** On a Mac, Control and a click open the menu, as the right button does. */
  const isMainButton = (event: MouseEvent) => event.button === 0 && !(event.ctrlKey && isMacPlatform(doc));

  const onMouseDown = (event: MouseEvent) => {
    if (event.defaultPrevented || !isMainButton(event)) return;
    if (shouldIgnoreTarget?.(event.target) || isEditableNode(event.target)) return;
    if (isElement(event.target) && event.target.closest(INTERACTIVE_SELECTOR)) return;
    if (!registry.isInsideMountedPage(event.target)) return;
    // Suppress native text-selection & HTML5 text-drag reliably on mousedown!
    event.preventDefault();
  };

  const onDragStart = (event: DragEvent) => {
    const target = isElement(event.target) ? event.target : ((event.target as Node | null)?.parentElement ?? null);
    const isTheirs = shouldIgnoreTarget?.(target) || isEditableNode(target) || target?.closest(INTERACTIVE_SELECTOR);
    if (gesture || (ownsCopy && !isTheirs)) event.preventDefault();
  };

  const onSelectStart = (event: Event) => {
    if (gesture) event.preventDefault();
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.defaultPrevented) return;
    if (shouldIgnoreTarget?.(event.target) || isEditableNode(event.target)) return;
    if (isElement(event.target) && event.target.closest(INTERACTIVE_SELECTOR)) return;
    // A pen has buttons too, and its other end is one
    if (!isMainButton(event)) return;

    // Ignore clicks on native scrollbar tracks/thumbs
    if (
      event.target === scroller &&
      (event.offsetX >= scroller.clientWidth || event.offsetY >= scroller.clientHeight)
    ) {
      return;
    }

    const point: Point = { x: event.clientX, y: event.clientY };
    // When the button was pressed. While a page renders, this handler can run much later
    const now = event.timeStamp;

    // Touch: let the OS drive native long-press handles + magnifier and reconcile via `selectionchange`!
    // Also between the pages, where a finger that scrolls can start
    if (event.pointerType === "touch") {
      handleEcho = 0;
      touchTap =
        enableTouch && current && event.isPrimary !== false
          ? { pointerId: event.pointerId, start: point, time: now, sig: lastCommittedSig, from: current }
          : null;
      return;
    }

    if (!registry.isInsideMountedPage(event.target)) {
      if (current && !event.shiftKey && container.contains(event.target as Node)) {
        collapsedCaret = null;
        commit(null, true);
      }
      return;
    }

    const isStreak =
      !lastGestureDragged &&
      now - lastClickTime <= CLICK_STREAK_MS &&
      Math.hypot(point.x - lastClickPoint.x, point.y - lastClickPoint.y) <= 8;
    clickCount = isStreak ? Math.min(4, clickCount + 1) : 1;
    lastClickTime = now;
    lastClickPoint = point;
    lastGestureDragged = false;

    const hit = registry.resolveClientPoint(point);

    event.preventDefault();
    if (container.tabIndex < 0) {
      // Focusable only so copy and arrow keys reach it. Browsers would ring the whole viewer on every press.
      container.tabIndex = -1;
      container.style.outline = "none";
    }
    container.focus({ preventScroll: true });

    const press = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startClient: point,
      client: point,
      moved: false,
      capturedPointer: false,
      startedOnLink: isElement(event.target) && event.target.closest(LINK_SELECTOR) !== null,
    };

    // Shift+click extends from existing selection or collapsed caret (even when clicking in margin!)
    const shiftBase = current ?? (collapsedCaret ? { anchor: collapsedCaret, start: collapsedCaret, end: collapsedCaret } : null);
    if (event.shiftKey && shiftBase && hit) {
      let anchor = shiftBase.anchor;
      if (isMacPlatform(doc) && current) {
        const cmpStart = compareCarets(hit.caret, current.start);
        const cmpEnd = compareCarets(hit.caret, current.end);
        if (cmpStart < 0) anchor = current.end;
        else if (cmpEnd > 0) anchor = current.start;
        else {
          const place = ({ page, runIndex, offset }: DocCaret) =>
            page * 1e5 + runIndex + offset / (1 + (registry.getLayout(page)?.runs[runIndex]?.text.length ?? offset));
          const at = place(hit.caret);
          anchor = at - place(current.start) <= place(current.end) - at ? current.end : current.start;
        }
      }
      gesture = {
        ...press,
        anchor,
        rawFocus: hit.caret,
        focus: hit.caret,
        granularity: "char",
        anchorRange: null,
        preferredBlockByPage: new Map([[hit.page, hit.blockId]]),
        previousLineByPage: new Map([[hit.page, hit.lineId]]),
        pendingMargin: false,
        shift: true,
      };
      const extended = buildDocumentSelection(anchor, hit.caret, "char", true);
      commit(extended, false);
      return;
    }

    const nearThresholdPx = hit ? Math.max(14, hit.emPx * 1.15) : 14;
    const isNearText = Boolean(hit && (hit.directHit || hit.distancePx <= nearThresholdPx));

    if (!hit || !isNearText) {
      collapsedCaret = null;
      commit(null, false);
      gesture = {
        ...press,
        anchor: null,
        rawFocus: null,
        focus: null,
        granularity: "char",
        anchorRange: null,
        preferredBlockByPage: new Map(),
        previousLineByPage: new Map(),
        pendingMargin: true,
        shift: false,
      };
      return;
    }

    const granularity: SelectionGranularity =
      clickCount === 2 ? "word" : clickCount === 3 ? "line" : clickCount >= 4 ? "block" : "char";

    const layout = registry.getLayout(hit.page)!;
    let anchor = hit.caret;
    let focus = hit.caret;
    let anchorRange: { start: DocCaret; end: DocCaret } | null = null;

    if (granularity === "word") {
      anchorRange = expandCaretToWord(layout, hit.caret);
      anchor = anchorRange.start;
      focus = anchorRange.end;
    } else if (granularity === "line") {
      anchorRange = expandCaretToLine(layout, hit.caret);
      anchor = anchorRange.start;
      focus = anchorRange.end;
    } else if (granularity === "block") {
      anchorRange = expandCaretToParagraph(layout, hit.caret);
      anchor = anchorRange.start;
      focus = anchorRange.end;
    }

    collapsedCaret = hit.caret;
    gesture = {
      ...press,
      anchor,
      rawFocus: hit.caret,
      focus,
      granularity,
      anchorRange,
      preferredBlockByPage: new Map([[hit.page, hit.blockId]]),
      previousLineByPage: new Map([[hit.page, hit.lineId]]),
      pendingMargin: false,
      shift: false,
    };

    if (granularity !== "char") {
      const immediate = buildDocumentSelection(anchor, focus, granularity, true);
      commit(immediate, false);
      return;
    }
    if (current) commit(null, false);
    // Reading the page back takes longer than a frame. Do it now, while nothing is moving yet.
    const { canvas, pageSize } = measurePage(layout);
    if (canvas) getVectorInkMask(canvas, pageSize, layout);
  };

  const clientOf = (event: PointerEvent, { grip }: GestureState): Point => ({
    x: event.clientX + (grip?.x ?? 0),
    y: event.clientY + (grip?.y ?? 0),
  });

  /**
   * Over blank paper, iOS puts a handle on whatever text it finds. It still tells us where the finger is, so once it has
   * moved the end that the finger took, we follow the finger as we follow a mouse. Whether a touch takes a handle is up
   * to iOS, which is why its first move is awaited.
   */
  const followHandle = (start: DocCaret, end: DocCaret): boolean => {
    if (!fadesHighlight || !touchTap) return false;
    const { from, pointerId, start: finger } = touchTap;
    // The end that stays can be the other one now: over blank paper iOS may jump past it, to the top of the page
    const isKept = (caret: DocCaret) => caretEquals(caret, start) || caretEquals(caret, end);
    const taken = isKept(from.start) ? from.end : isKept(from.end) ? from.start : null;
    const caret = taken && caretClient(taken);
    if (!caret || Math.hypot(caret.x - finger.x, caret.y - finger.y) > HANDLE_REACH_PX) return false;
    const line = (c: DocCaret) => registry.getLayout(c.page)?.runs[c.runIndex];
    touchTap = null;
    gesture = {
      pointerId,
      pointerType: "touch",
      startClient: finger,
      client: caret,
      anchor: taken === from.end ? from.start : from.end,
      rawFocus: taken,
      focus: taken,
      granularity: "char",
      anchorRange: null,
      preferredBlockByPage: new Map([[taken.page, line(taken)?.blockId ?? 0]]),
      previousLineByPage: new Map([[taken.page, line(taken)?.lineId ?? 0]]),
      pendingMargin: false,
      moved: true,
      shift: false,
      capturedPointer: false,
      startedOnLink: false,
      grip: { x: caret.x - finger.x, y: caret.y - finger.y },
    };
    return true;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    // Lifted where nobody told us. A pen goes on moving above the page. Events made by a script may not say what is pressed
    if (event.pointerType && !(event.buttons & 1) && !gesture.grip) {
      finishGesture(true);
      return;
    }
    gesture.client = clientOf(event, gesture);
    if (
      !gesture.moved &&
      Math.hypot(event.clientX - gesture.startClient.x, event.clientY - gesture.startClient.y) >= DRAG_THRESHOLD_PX
    ) {
      gesture.moved = true;
      captureForDrag(gesture);
    }
    if (gesture.moved) scheduleFrame();
  };

  const onPointerUp = (event: PointerEvent) => {
    if (touchTap && event.pointerId === touchTap.pointerId) {
      const { start, time, sig } = touchTap;
      touchTap = null;
      const still = Math.hypot(event.clientX - start.x, event.clientY - start.y) <= TAP_MAX_MOVE_PX;
      // A changed signature means this touch adjusted the selection rather than tapping it away
      if (current && still && event.timeStamp - time <= TAP_MAX_MS && sig === lastCommittedSig) {
        collapsedCaret = null;
        commit(null, true);
      }
      return;
    }
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gesture.client = clientOf(event, gesture);
    if (gesture.moved) {
      cancelFrame();
      updateGestureFrame(false);
      if (gesture.startedOnLink) suppressNextClick();
    }
    finishGesture(true);
  };

  const onPointerCancel = (event: PointerEvent) => {
    if (touchTap?.pointerId === event.pointerId) touchTap = null;
    if (gesture && event.pointerId === gesture.pointerId) {
      finishGesture(true);
    }
  };

  const onScroll = () => {
    if (gesture?.moved) scheduleFrame();
  };

  /** Reconcile native touch selection handles back into geometric state & clear `ownsCopy` when selection leaves. */
  const onSelectionChange = () => {
    if (gesture && !gesture.grip) return;
    const native = doc.getSelection();
    if (!native || native.isCollapsed || !native.rangeCount) return;
    if (isForeign(native)) {
      setOwning(false);
      return;
    }
    if (!enableTouch) return;
    const carets = readNativeCarets(native);
    if (!carets) return;

    // Compare in reading order: DOM order differs from it when a PDF interleaves its columns
    const { start, end } = orderCarets(carets.anchor, carets.focus);
    const isOwnSync =
      syncedCarets !== null &&
      caretEquals(syncedCarets.anchor, carets.anchor) &&
      caretEquals(syncedCarets.focus, carets.focus);
    if (isOwnSync || (current && caretEquals(current.start, start) && caretEquals(current.end, end))) {
      setOwning(current !== null);
      if (settleTimer !== null) scheduleSettle();
      return;
    }

    // What iOS finds for a finger that we follow, or for its last moves once it is gone
    if (current && (gesture || performance.now() < handleEcho)) {
      syncNativeSelection(current);
      return;
    }

    const reconciled = buildDocumentSelection(carets.anchor, carets.focus, "char", false);
    if (!reconciled) return;
    followHandle(start, end);
    syncedCarets = null;
    edgeGen++;
    preloadGen++;
    goalX = null;
    lastCommittedSig = selectionSignature(reconciled);
    current = reconciled;
    collapsedCaret = reconciled.focus;
    paintOverlays(reconciled);
    setOwning(true);
    scheduleSettle();
    onChange?.(reconciled);
  };

  const onCopy = (event: ClipboardEvent) => {
    if (event.defaultPrevented || !current || !current.text) return;
    // Never hijack copy inside ANY editable input/textarea/contenteditable (inside or outside container!)
    const focused = focusPath(container);
    if (isEditableNode(event.target) || focused.some(isEditableNode)) return;

    const native = doc.getSelection();
    if (isOthers() || (native && isForeign(native))) return;

    const inContainer =
      focused.some((el) => container.contains(el)) ||
      Boolean(native?.rangeCount && container.contains(native.getRangeAt(0).commonAncestorContainer)) ||
      ownsCopy;
    if (!inContainer) return;

    event.preventDefault();
    // PDF.js's TextLayerBuilder has its own copy handler that would overwrite this
    event.stopPropagation();
    event.clipboardData?.setData("text/plain", current.text);
  };

  const keyboardContext: KeyboardContext = {
    isMac: isMacPlatform(doc),
    getLayout: (page) => registry.getLayout(page),
    getLive: (page) => {
      const mp = registry.mounted.get(page);
      return mp ? { dom: mp.dom, bounds: getPageFrameBounds(mp.textLayer, mp.pageElement) } : null;
    },
  };

  const revealCaret = (caret: DocCaret) => {
    const mp = registry.mounted.get(caret.page);
    if (!mp) return;
    const frame = getPageFrameBounds(mp.textLayer, mp.pageElement);
    const box = caretBox(mp, caret, frame);
    if (!box) return;
    const port = scroller.getBoundingClientRect();
    const { dx, dy } = scrollDeltaToReveal(
      {
        left: frame.left + box.x * frame.width,
        right: frame.left + rectRight(box) * frame.width,
        top: frame.top + box.y * frame.height,
        bottom: frame.top + rectBottom(box) * frame.height,
      },
      {
        left: Math.max(0, port.left),
        right: Math.min(view.innerWidth, port.left + scroller.clientWidth),
        top: Math.max(0, port.top),
        bottom: Math.min(view.innerHeight, port.top + scroller.clientHeight),
      },
      REVEAL_MARGIN_PX,
    );
    if (dx) scroller.scrollLeft += dx;
    if (dy) scroller.scrollTop += dy;
  };

  const extendFocus = (focus: DocCaret, emitComplete = true, sync = true) => {
    const anchor = current?.anchor ?? collapsedCaret;
    if (!anchor) return;
    collapsedCaret = focus;
    // Allow collapsing cleanly to zero and continuing through the anchor!
    commit(caretEquals(anchor, focus) ? null : buildDocumentSelection(anchor, focus, "char", false), emitComplete, sync);
    if (sync) revealCaret(focus);
  };

  /** Outermost caret among known pages, plus the edge page still to be loaded when `pageCount` reveals one. */
  const findDocumentEdge = (edge: DocumentEdge): { caret: DocCaret | null; missingPage: number | null } => {
    const caretOn = (page: number): DocCaret | null => {
      const layout = registry.getLayout(page);
      if (!layout) return null;
      return edge === "start" ? pageStartCaret(layout) : pageEndCaret(layout);
    };
    let missingPage: number | null = null;
    // Read here rather than up front so `pageCount` may be a getter
    const total = loadPageLayout ? Math.floor(options.pageCount ?? 0) : 0;
    for (let i = 0; i < total; i++) {
      const page = edge === "start" ? i + 1 : total - i;
      const caret = caretOn(page);
      if (caret) return { caret, missingPage };
      if (!registry.getLayout(page)) {
        missingPage = page;
        break;
      }
    }
    const pages = registry.allKnownPages();
    if (edge === "end") pages.reverse();
    for (const page of pages) {
      const caret = caretOn(page);
      if (caret) return { caret, missingPage };
    }
    return { caret: null, missingPage };
  };

  /** Apply the edges known now, then again (`final`) once unvisited edge pages have loaded. By then the user can be somewhere else. */
  const applyDocumentEdges = (
    edges: DocumentEdge[],
    apply: (carets: Array<DocCaret | null>, final: boolean, sync: boolean) => void,
    sync = true,
  ) => {
    const found = edges.map(findDocumentEdge);
    const carets = found.map((e) => e.caret);
    const missing = found.flatMap((e) => (e.missingPage === null ? [] : [e.missingPage]));
    apply(carets, missing.length === 0, sync);
    if (!missing.length || destroyed) return;

    const before = elsewhere();
    const gen = ++edgeGen;
    const pinned = { startPage: 1, endPage: Math.max(...missing, ...registry.allKnownPages()) };
    void Promise.all([...new Set(missing)].map((page) => loadLayout(page, () => (gen === edgeGen ? pinned : pinnedRange())))).then((loaded) => {
      if (destroyed || gen !== edgeGen) return;
      // A loaded edge page may be blank, in which case the search moves one page inwards
      const stillHere = sync && elsewhere().every((place, i) => !place || place === before[i]);
      if (loaded.every(Boolean)) applyDocumentEdges(edges, apply, stillHere);
      else apply(carets, true, stillHere);
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    // Never steal Escape, Cmd+A, or Shift+Arrow from inputs/editors inside or outside the container!
    const focused = focusPath(container);
    if (isEditableNode(event.target) || focused.some(isEditableNode)) return;

    const focusedInside = focused.some((el) => container.contains(el));

    if (event.key === "Escape") {
      if (gesture || (focusedInside && current)) {
        cancelFrame();
        if (gesture) releaseCapture(gesture);
        gesture = null;
        collapsedCaret = null;
        commit(null, true);
        event.preventDefault();
      }
      return;
    }

    if (!focusedInside) return;

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      // Without a page of ours, as in a document that forbids copying, the key stays the browser's
      if (!registry.mounted.size) return;
      event.preventDefault();
      selectAll();
      return;
    }

    if (!event.shiftKey) return;
    const focus = current?.focus ?? collapsedCaret;
    if (!focus) return;
    const target = resolveExtendKey(event, focus, goalX, keyboardContext);
    if (!target) return;
    event.preventDefault();

    if (target.kind === "document") {
      const { edge } = target;
      applyDocumentEdges([edge], ([caret], final, sync) => {
        if (!caret) return;
        extendFocus(caret, final, sync);
        if (sync && !registry.mounted.has(caret.page)) scroller.scrollTop = edge === "start" ? 0 : scroller.scrollHeight;
      });
      return;
    }
    if (!caretEquals(target.focus, focus)) extendFocus(target.focus);
    goalX = target.goalX;
  };

  const onBlur = () => {
    if (gesture) finishGesture(true);
  };

  container.addEventListener("mousedown", onMouseDown, { signal });
  container.addEventListener("dragstart", onDragStart, { signal });
  container.addEventListener("selectstart", onSelectStart, { signal });
  container.addEventListener("pointerdown", onPointerDown, { signal });
  scroller.addEventListener("scroll", onScroll, { passive: true, signal });
  doc.addEventListener("pointermove", onPointerMove, { signal });
  doc.addEventListener("pointerup", onPointerUp, { signal });
  doc.addEventListener("pointercancel", onPointerCancel, { signal });
  doc.addEventListener("selectionchange", onSelectionChange, { signal });
  doc.addEventListener("copy", onCopy, { capture: true, signal });
  doc.addEventListener("keydown", onKeyDown, { signal });
  view.addEventListener("blur", onBlur, { signal });
  // The handles keep their size when two fingers zoom
  if (fadesHighlight) view.visualViewport?.addEventListener("resize", () => current && paintOverlays(current), { signal });

  // --- Public API ---

  const unregisterPage = (page: number) => {
    pendingMounts.get(page)?.();
    registry.unregister(page);
    trimSoon();
  };

  /** Returns null while the page has no size. */
  const mountPage = (handle: RegisteredPageHandle): (() => void) | null => {
    const prevLayout = registry.getLayout(handle.page);
    const res = registry.register(handle, pinnedRange());
    if (!res) return null;
    const { layout } = res.entry;
    rectSliceCache.delete(handle.page);

    // Remap ALL gesture carets and clear stale line/block affinities for this page on zoom/re-render
    if (gesture) {
      if (gesture.anchor?.page === handle.page) gesture.anchor = registry.remapCaret(gesture.anchor, layout, prevLayout);
      if (gesture.focus?.page === handle.page) gesture.focus = registry.remapCaret(gesture.focus, layout, prevLayout);
      if (gesture.rawFocus?.page === handle.page) gesture.rawFocus = registry.remapCaret(gesture.rawFocus, layout, prevLayout);
      if (gesture.anchorRange?.start.page === handle.page) {
        gesture.anchorRange = {
          start: registry.remapCaret(gesture.anchorRange.start, layout, prevLayout),
          end: registry.remapCaret(gesture.anchorRange.end, layout, prevLayout),
        };
      }
      gesture.preferredBlockByPage.delete(handle.page);
      gesture.previousLineByPage.delete(handle.page);
    }

    if (collapsedCaret?.page === handle.page) {
      collapsedCaret = registry.remapCaret(collapsedCaret, layout, prevLayout);
    }

    if (current && handle.page >= current.start.page && handle.page <= current.end.page) {
      const nextAnchor = current.anchor.page === handle.page ? registry.remapCaret(current.anchor, layout, prevLayout) : current.anchor;
      const nextFocus = current.focus.page === handle.page ? registry.remapCaret(current.focus, layout, prevLayout) : current.focus;
      const refreshed = buildDocumentSelection(nextAnchor, nextFocus, current.granularity, current.isDragging);
      current = refreshed;
      lastCommittedSig = selectionSignature(refreshed);
      paintOverlays(refreshed);
      // The render took the browser's own selection with it, and the context menu needs that one
      if (!refreshed || (ownsCopy && !refreshed.isDragging && !isElsewhere())) syncNativeSelection(refreshed);
      onChange?.(refreshed);
      if (!refreshed) onClear?.();
    }

    if (gesture?.moved) scheduleFrame();
    return () => {
      res.dispose();
      trimSoon();
    };
  };

  const registerPage = (handle: RegisteredPageHandle): (() => void) => {
    pendingMounts.get(handle.page)?.();
    let dispose = mountPage(handle);
    if (dispose) return dispose;

    // Hidden (display: none) pages measure 0x0; mount once they gain a size
    if (typeof view.ResizeObserver !== "function") return () => {};
    const observer = new view.ResizeObserver(() => {
      if (pendingMounts.get(handle.page) !== cancel) return;
      dispose = mountPage(handle);
      if (dispose) cancel();
    });
    const cancel = () => {
      observer.disconnect();
      if (pendingMounts.get(handle.page) === cancel) pendingMounts.delete(handle.page);
    };
    pendingMounts.set(handle.page, cancel);
    observer.observe(handle.textLayer);
    observer.observe(handle.pageElement);
    return () => {
      cancel();
      dispose?.();
    };
  };

  const setSelection = (anchor: DocCaret, focus: DocCaret) => {
    /** A caret that doesn't fit its run is from before the page was rendered again. */
    const fit = (caret: DocCaret) => {
      const layout = registry.getLayout(caret.page);
      const run = layout?.runs[caret.runIndex];
      const fits = run?.itemIndex === caret.itemIndex && caret.offset >= 0 && caret.offset <= run.text.length;
      return !layout || fits ? caret : registry.remapCaret(caret, layout);
    };
    commit(buildDocumentSelection(fit(anchor), fit(focus), "char", false), true);
  };

  const selectAll = () => {
    applyDocumentEdges(["start", "end"], ([first, last], final, sync) => {
      if (first && last) commit(buildDocumentSelection(first, last, "char", false), final, sync);
    });
  };

  const clear = () => {
    cancelFrame();
    preloadGen++;
    if (gesture) releaseCapture(gesture);
    gesture = null;
    touchTap = null;
    collapsedCaret = null;
    commit(null, true);
  };

  const reset = () => {
    documentEpoch++;
    clear();
    // A selection the host kept has nothing to do with the next document
    emptySource();
    source = createSource();
    for (const cancel of [...pendingMounts.values()]) cancel();
    registry.destroy();
    rectSliceCache.clear();
    textWriter?.reset();
  };

  const destroy = () => {
    destroyed = true;
    emptySource();
    preloadGen++;
    cancelFrame();
    cancelSettle();
    cancelInk();
    for (const cancel of [...pendingMounts.values()]) cancel();
    if (gesture) releaseCapture(gesture);
    abort.abort();
    setOwning(false);
    registry.destroy();
    rectSliceCache.clear();
    textWriter?.reset();
    current = null;
    collapsedCaret = null;
    gesture = null;
    touchTap = null;
    syncedCarets = null;
  };

  return {
    registerPage,
    unregisterPage,
    getSelection: () => current,
    setSelection,
    selectAll,
    clear,
    reset,
    getPageLayout: (page) => registry.getLayout(page),
    destroy,
  };
}
