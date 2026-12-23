# Changelog

## 0.1.1 (2026-12-23)

- In the viewer of PDF.js 6.1 and newer, PDF.js no longer paints its own boxes under the outline.
- CommonJS code can load it with `require("textglide")`, in Node 20.19, 22.12 and newer.
- The README explains `overlayHost`, which react-pdf pages need when they are wider than the PDF page.

## 0.1.0 (2026-12-22)

First release.

- `attachTextglide(viewer)` for the PDF.js `PDFViewer`, and `createPdfSelection()` for custom viewers.
- One clean outline around text, equations, brackets and columns, placed on the letters with the PDF's own font.
- Selection that follows the pointer through blank space and stays in its column.
- Selection across pages, by mouse, keyboard and long press.
- Copied text with wrapped lines, hyphenated words, ligatures and accents repaired.
