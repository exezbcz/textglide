export {
  createPdfSelection,
  type PdfSelectionController,
} from "./selection.ts";
export {
  attachTextglide,
  type AttachTextglideOptions,
  type TextglideAttachment,
  type PdfViewerLike,
} from "./viewer.ts";
export { buildPageLayout, buildPageLayoutFromTextContent, type RawPositionedRun } from "./layout.ts";
export { buildPageLayoutFromDom, ensureGraphemeRects, measurePageFromDom } from "./domMeasure.ts";
export {
  clientRectToLogical,
  getPageFrameBounds,
  ObstacleGrid,
  rotateRectToScreen,
  unrotatePoint,
  unrotateRect,
  type CardinalRotation,
  type FrameBounds,
} from "./geometry.ts";
export {
  caretEquals,
  caretInRun,
  compareCarets,
  expandCaretToBlock,
  expandCaretToLine,
  expandCaretToParagraph,
  expandCaretToWord,
  orderCarets,
  pageEndCaret,
  pageStartCaret,
  resolveCaretOnPage,
  stepCaretByGrapheme,
  stepCaretByLine,
  type ResolvedCaret,
} from "./caret.ts";
export {
  computePageHighlightGeometry,
  computePageHighlightRects,
  groupHighlightRects,
  type HighlightBoxInput,
  type PageHighlightGeometry,
} from "./highlight.ts";
export { expandRectsToVectorInk, getVectorInkMask } from "./inkProbe.ts";
export { buildHighlightSilhouette } from "./silhouette.ts";
export { PageSelectionOverlay, renderHighlightSvg } from "./renderer.ts";
export {
  buildUtf16Prefixes,
  computeUtf16Ranges,
  extractSliceText,
  forEachRunSlice,
  graphemeOffsets,
  joinMultiPageText,
  normalizePdfText,
} from "./text.ts";
export type {
  DocCaret,
  DocumentSelection,
  HighlightShape,
  LayoutBlock,
  LayoutParagraph,
  LayoutRun,
  LogicalLine,
  NormalizedRect,
  PageDomIndex,
  PageLayout,
  PageSelectionSlice,
  PageTextRange,
  PageTextWriter,
  PdfSelectionOptions,
  PdfTextItemLike,
  PdfTextStyleLike,
  PdfTextStyles,
  PixelRect,
  Point,
  RegisteredPageHandle,
  SelectionGranularity,
  Utf16Interval,
} from "./types.ts";
