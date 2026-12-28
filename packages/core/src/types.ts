import type { CardinalRotation } from "./geometry.ts";

export type Point = {
  x: number;
  y: number;
};

/** Axis-aligned rectangle in normalized 0..1 page coordinates. */
export type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Axis-aligned rectangle in CSS pixel coordinates. */
export type PixelRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Minimal item shape compatible with pdfjs-dist TextContent items. */
export type PdfTextItemLike = {
  /** Set on the marked content items between the texts, which have no `str`. */
  type?: string;
  str?: string;
  hasEOL?: boolean;
  /** Key into `textContent.styles`. */
  fontName?: string;
  /** Advance width and font size in PDF units. Their ratio tells TeX's bracket sizes apart. */
  width?: number;
  height?: number;
};

/** One entry of pdf.js `textContent.styles` (font metrics in em). */
export type PdfTextStyleLike = {
  ascent?: number;
  descent?: number;
  /** The text runs from top to bottom. */
  vertical?: boolean;
};

/** pdf.js `textContent.styles`, keyed by `item.fontName`. */
export type PdfTextStyles = Readonly<Record<string, PdfTextStyleLike | undefined>>;

/** Document-level caret position that survives page virtualization and zoom. */
export type DocCaret = {
  page: number;
  /** Index inside the page's visual reading-order runs. */
  runIndex: number;
  /** UTF-16 code-unit offset inside that run's text. */
  offset: number;
  /** Original pdf.js text item index (stable across layout rebuilds). */
  itemIndex: number;
};

export type SelectionGranularity = "char" | "word" | "line" | "block";

export type Utf16Interval = {
  start: number;
  end: number;
};

export type PageSelectionSlice = {
  page: number;
  /** Obstacle-safe grouped highlight rects in 0..1 screen-space page coordinates. */
  rects: NormalizedRect[];
  /** Screen-space unselected obstacles relevant to this slice (for silhouette bridge safety). */
  obstacles?: NormalizedRect[];
  /** Clean reconstructed text for this page's selected slice (computed lazily). */
  readonly text: string;
  /** Raw concatenated text before spacing/de-hyphenation cleanup (computed lazily). */
  readonly rawText: string;
  /** Exact merged stream-order UTF-16 intervals (never spans unselected interleaved columns). */
  readonly utf16Ranges: readonly Utf16Interval[];
  /** Covering [min, max] stream-order UTF-16 envelope for legacy single-range anchors. */
  readonly utf16Range?: Utf16Interval;
  start: DocCaret;
  end: DocCaret;
};

export type DocumentSelection = {
  anchor: DocCaret;
  focus: DocCaret;
  start: DocCaret;
  end: DocCaret;
  granularity: SelectionGranularity;
  pages: PageSelectionSlice[];
  /** Pages between start.page and end.page whose layouts are not loaded yet. */
  incompletePages: number[];
  /** Clean reconstructed text across every selected page (computed lazily). */
  readonly text: string;
  /** Raw text before spacing/de-hyphenation cleanup (computed lazily). */
  readonly rawText: string;
  isDragging: boolean;
};

/**
 * Pure, DOM-free text run inside a single PDF page (unrotated 0..1 logical coordinates).
 * Separating live DOM nodes from LayoutRun guarantees selection snapshots and cached
 * layouts NEVER retain detached DOM trees after virtualization unmounts a page.
 */
export type LayoutRun = {
  /** Visual reading-order index assigned by layout analysis. */
  runIndex: number;
  /** Original pdf.js item index (aligned 1:1 with textDivs/items). */
  itemIndex: number;
  /** Sub-fragment offset inside the source item when a span was split by search highlights. */
  sourceOffset: number;
  text: string;
  hasEOL: boolean;
  /** Tight normalized 0..1 box in unrotated logical page coordinates. */
  rect: NormalizedRect;
  /** Span's own rotation angle in degrees [0, 360) (excluding page mainRotation). */
  angle: number;
  /** True for 90° / 270° vertical runs inside the unrotated page frame. */
  vertical: boolean;
  /** True for non-cardinal angles (e.g. 45° diagonal watermarks or rotated labels). */
  rotated: boolean;
  /**
   * True when geometry suggests a background watermark or marginal stamp (e.g. tilted
   * "CONFIDENTIAL" or arXiv left-margin stamp). Lowers hit-test priority and excludes
   * from selections that span more than this one run.
   */
  isBackground: boolean;
  /** Alias preserved for backwards compatibility with earlier tests/callers. */
  isWatermark: boolean;
  /** True when a logical space precedes this run on its line (shared by word stitching & copy). */
  spaceBefore: boolean;
  /** True for right-to-left runs. */
  rtl: boolean;
  /** True for a TeX bracket, radical or operator whose `rect` was moved from its span onto its ink. */
  hanging?: boolean;
  /** The PDF's own font for this run and the run's width in em, to place its letters exactly. */
  font?: { name: string; widthEm: number };
  /** True while `graphemeRects` come from the text layer because `font` had not loaded yet. */
  awaitsFont?: boolean;
  /** Visual column/block identifier from XY-Cut segmentation. */
  blockId: number;
  /** Visual paragraph identifier shared between quad-click and clean text extraction. */
  paragraphId: number;
  /** Visual line identifier within the page. */
  lineId: number;
  /** Cached UTF-16 grapheme start offsets (including terminal length). */
  graphemeOffsets?: number[];
  /** Cached normalized 0..1 logical boxes for each grapheme interval (set only when complete). */
  graphemeRects?: NormalizedRect[];
};

export type LogicalLine = {
  lineId: number;
  blockId: number;
  paragraphId: number;
  vertical: boolean;
  rect: NormalizedRect;
  /** Contiguous reading-order run indices belonging to this line. */
  runIndices: number[];
  /** Stitched string across the line's runs for cross-span word segmentation. */
  stitchedText: string;
  /** Start index of each run inside `stitchedText` (compact O(runs)). */
  runStarts: Int32Array;
};

export type LayoutParagraph = {
  paragraphId: number;
  blockId: number;
  rect: NormalizedRect;
  lineIds: number[];
  runIndices: number[];
};

export type LayoutBlock = {
  blockId: number;
  rect: NormalizedRect;
  lineIds: number[];
  paragraphIds: number[];
  runIndices: number[];
};

/** Pure, immutable-friendly page layout (holds zero DOM references). */
export type PageLayout = {
  page: number;
  /** Page's main viewport rotation in degrees (0, 90, 180, or 270). */
  mainRotation: CardinalRotation;
  /** Last known viewport pixel dimensions for aspect-accurate highlight grouping when unmounted. */
  viewportSize: { width: number; height: number };
  runs: LayoutRun[];
  lines: LogicalLine[];
  paragraphs: LayoutParagraph[];
  blocks: LayoutBlock[];
  /** Map from original itemIndex -> first reading-order runIndex. */
  itemToRun: Map<number, number>;
  /** Median body text height in normalized 0..1 page units. */
  medianEm: number;
  /** Stream-order prefix lengths when items were supplied. */
  utf16Prefixes?: number[];
  /** Monotonic version incremented on rebuild for slice memoization. */
  version: number;
};

/** Live DOM bindings kept exclusively on MountedPage and discarded immediately on unmount. */
export type PageDomIndex = {
  /** Maps reading-order runIndex -> live Text node fragments covering that run. */
  nodesByRun: Map<number, Text>;
};

export type HighlightShape = {
  /** Combined SVG path `d` attribute (use with fill-rule="evenodd"). */
  path: string;
  /** Optional left-margin accent markers for multi-line prose passages. */
  markers: Array<{ x: number; top: number; bottom: number }>;
};

export type RegisteredPageHandle = {
  page: number;
  pageElement: HTMLElement;
  textLayer: HTMLElement;
  /** Optional rendered PDF `<canvas>` used to hug vector-drawn math brackets/radicals. */
  canvas?: HTMLCanvasElement | null;
  /** Optional overlay host; defaults to textLayer's parent or pageElement. */
  overlayHost?: HTMLElement;
  /**
   * Optional pdf.js `textContent.items`, as they come: `fontName`, `width` and `height` place the
   * highlight exactly on the letters, the text gives offsets and line ends.
   */
  items?: readonly PdfTextItemLike[];
  /**
   * Optional pdf.js `textContent.styles`. Together with `items[].fontName` it places TeX's big
   * brackets, radicals and sums on their real ink. Without it they are recognised by shape.
   */
  styles?: PdfTextStyles;
  /** Optional 1:1 pdf.js `textDivs` array for exact item-index alignment even with empty EOL items. */
  textDivs?: readonly HTMLElement[];
};

/** Which part of a page is selected, in runs of its layout. */
export type PageTextRange = { startRun: number; startOffset: number; endRun: number; endOffset: number };

/** Another way to write the selected text of a page. `textglide/latex` is one. */
export type PageTextWriter = {
  /**
   * Called with the pages of a selection whenever it changes. A copy cannot wait, so whatever takes
   * time has to be done here.
   */
  prepare: (layouts: readonly PageLayout[]) => Promise<void>;
  /** The text of a part of a page, null for the usual text, undefined while the page is not ready. */
  write: (layout: PageLayout, range: PageTextRange, options: { dehyphenate?: boolean; normalizeUnicode?: boolean; pages?: readonly PageLayout[] }) => string | null | undefined;
  /** Called when the host opens another document. */
  reset: () => void;
};

export type PdfSelectionOptions = {
  /** Scroll container holding the PDF pages (enables smooth multi-page autoscroll). */
  scroller: HTMLElement;
  /** Optional root container for keyboard/copy scoping; defaults to scroller. */
  container?: HTMLElement;
  /** Optional predicate to ignore presses on custom floating UI (e.g. toolbars). */
  shouldIgnoreTarget?: (target: EventTarget | null) => boolean;
  /** Optional async loader for unvisited virtualized pages (preloaded when selection completes). */
  loadPageLayout?: (page: number) => Promise<PageLayout | null>;
  /**
   * Total number of pages in the document. Together with `loadPageLayout` it lets `selectAll()`,
   * Cmd/Ctrl+A and document-edge shortcuts cover pages that were never mounted. Read on use, so a
   * getter may be supplied when one controller outlives a document.
   */
  pageCount?: number;
  /** Maximum unmounted page layouts retained in LRU cache (default: 48; selected pages stay pinned). */
  maxCachedPages?: number;
  /**
   * Rejoin words that a line break cut in two (default: true). A hyphen stays where the pages read so far show that it
   * belongs to the word. With `false` every hyphen at a line end stays, with a space after it.
   */
  dehyphenate?: boolean;
  /** Normalize ligatures (ﬁ -> fi) and split accents in clean text (default: true). */
  normalizeUnicode?: boolean;
  /** Writes the text of a selection in another way, such as with formulas as LaTeX (`textglide/latex`). */
  textWriter?: PageTextWriter;
  /** Show left margin bars on multi-line prose highlights (default: false). */
  marginMarkers?: boolean;
  /** Render built-in SVG overlay per page (default: true). */
  renderOverlay?: boolean;
  /** Probe canvas pixels to hug vector-drawn LaTeX brackets/radicals (default: true). */
  probeVectorInk?: boolean;
  /** Enable touch long-press selection and tap-to-dismiss (default: true). */
  enableTouch?: boolean;
  /** Fired live on every frame while dragging and on completion/clear. */
  onChange?: (selection: DocumentSelection | null) => void;
  /** Fired when a selection gesture finishes (pointerup / keyboard / touch handles settling). */
  onComplete?: (selection: DocumentSelection | null) => void;
  /** Fired whenever the selection is cleared. */
  onClear?: () => void;
};
