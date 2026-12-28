# textglide

**Clean text selection for PDF.js.** textglide is a free, open source add-on that takes over text selection in [PDF.js](https://github.com/mozilla/pdf.js). It draws one clean outline and copies text as paragraphs. 43 KB, no dependencies.

[![The same drag over the same page. PDF.js on the left paints overlapping boxes, textglide on the right paints one shape.](https://raw.githubusercontent.com/exezbcz/textglide/main/.github/compare.webp)](https://ondrejpulc.com/textglide)

**[Try it side by side](https://ondrejpulc.com/textglide)**, with your own PDF if you like. The file stays in your browser.

```bash
npm install textglide pdfjs-dist
```

## Why

PDF.js puts invisible text over the page and lets the browser select it. That breaks down on technical documents:

- **Equations** fill with a patchwork of boxes, one per glyph run.
- **Blank space** stops the selection. Move the pointer beside a short line and it waits until you touch text again.
- **PDFs exported from a browser** can light up math all over the page when you select one paragraph.
- **Copied text** keeps the line breaks and hyphens of the printed page.

textglide works from the position of every character instead. You get one clean outline that follows the pointer line by line, stays in its column, and copies as clean text.

## Quick start

With the PDF.js `PDFViewer`:

```ts
import { attachTextglide } from "textglide";
import "textglide/styles.css";

const { controller, detach } = attachTextglide(pdfViewer);
```

Zoom, page recycling, select all and opening another document are handled for you. If you created the viewer with `enablePermissions: true`, pass it here too, so documents that forbid copying keep PDF.js's own behaviour.

### With your own page components

```ts
import { buildPageLayoutFromTextContent, createPdfSelection } from "textglide";
import "textglide/styles.css";

const selection = createPdfSelection({
  scroller,
  // Optional: lets copy and select all reach pages that are not on screen
  pageCount: pdf.numPages,
  async loadPageLayout(pageNumber) {
    const page = await pdf.getPage(pageNumber);
    return buildPageLayoutFromTextContent(pageNumber, await page.getTextContent(), page.getViewport({ scale: 1 }));
  },
  onComplete: (sel) => console.log(sel?.text),
});

// After the page's canvas and TextLayer have both finished rendering
const unregister = selection.registerPage({
  page: pageNumber,
  pageElement,
  textLayer,
  canvas, // optional: fits the highlight around drawn brackets and roots
  items: textContent.items, // optional: exact letter positions and offsets into the PDF.js text
  styles: textContent.styles, // optional: places large TeX brackets correctly
  textDivs, // optional: the TextLayer's textDivs, one per item
  overlayHost, // optional: an element exactly over the canvas, if pageElement is wider than the page, as in react-pdf
});
```

Register the page again after a zoom, call `unregister()` when it unmounts, and call `selection.reset()` before showing another document.

## How it works

1. **Find every letter.** PDF.js fills its text layer with a stand-in font, so the letters sit a few pixels off. textglide measures with the PDF's own font instead, and corrects the tall brackets that fonts report in the wrong place.
2. **Sort them into lines and columns.** The empty bands on the page show where one column ends and the next begins.
3. **Match the pointer to a line first**, then to a letter in it. That is why blank space never breaks the drag.
4. **Draw one shape.** All the boxes are merged into a single outline, so nothing overlaps and nothing gets darker.

Everything runs in the browser. There are pictures of each step [on the site](https://ondrejpulc.com/textglide#how).

## What it costs

textglide adds 43 KB (minified and gzipped) to PDF.js, which is about 570 KB with its worker and viewer.

On a page with 3,000 words, a drag takes **67% less work** than with PDF.js alone. On short pages it is about the same. Main-thread work per mouse move while selecting, in milliseconds:

<!-- speed:start -->
| Page | Text items | PDF.js | PDF.js + textglide |
| --- | --: | --: | --: |
| notes | 144 | 2.8 (2.1–3.4) | 2.4 (2.2–2.7) |
| two columns | 271 | 4.7 (3.6–5.1) | 3.2 (2.4–3.5) |
| 3,000 words | 5925 | 24.1 (21.9–24.4) | 8.1 (7.8–8.6) |
<!-- speed:end -->

Each page is also read once, after PDF.js has drawn it. That takes 5 to 7 ms on ordinary pages and about 35 ms on the one with 3,000 words. [How it was measured, and how to run it yourself](https://github.com/exezbcz/textglide/blob/main/bench/README.md).

## What it does

- **Selection across pages** that survives zoom and pages leaving the screen, with smooth autoscroll.
- **Columns.** A drag stays in its column, or in its box of a form, until you clearly cross into the next one. Watermarks and margin stamps are left out.
- **Math.** Fractions, matrices, roots and large brackets are covered by one shape.
- **Clicks and keys.** Double-click a word, triple-click a line, four clicks for a paragraph. Shift+click, Shift+arrows and Cmd/Ctrl+A work.
- **Touch.** A long press selects a word, and the handles of the phone move both ends. On an iPhone there is one highlight, not that of the system on top of ours.
- **Clean copy.** Rejoins [hyphenated words](#hyphens-at-line-ends) and wrapped lines, and repairs ligatures and split accents.

## Formulas as LaTeX (experimental)

Off unless you ask for it. Selecting a fraction and copying it then gives `\frac{x}{y}`, as `$…$` inside a line and `$$…$$` on its own.

```js
import { latexCopy } from "textglide/latex";

// Once per viewer
attachTextglide(viewer, { textWriter: latexCopy({ getPage: (n) => viewer.pdfDocument?.getPage(n) }) });
// For every document. Without fontExtraProperties, newer versions of PDF.js copy formulas as characters
viewer.setDocument(await pdfjsLib.getDocument({ url, fontExtraProperties: true }).promise);
```

- It uses the MathML in the PDF where there is some, and otherwise works the formula out from where its letters and lines stand. There is no model and nothing to download.
- A formula it does not fully understand copies as characters, as without this option.
- **It is not always right.** In 20 papers it had never seen, 89% of the formulas came out correct, 8.5% as characters and 2.5% wrong. Check the ones that matter. [How this was measured](https://github.com/exezbcz/textglide/blob/main/bench/README.md#formulas).
- A selection of whole symbols copies exactly that part. One that cuts through a fraction, root or matrix copies as characters.
- It adds 41 KB (gzipped), only for those who import it.

## Hyphens at line ends

A PDF does not say whether "third-" at the end of a line is a broken word or a real hyphen. textglide looks at how the document writes the word elsewhere, on the pages that were read so far. If it cannot tell, it takes the word for a broken one and joins it.

| `dehyphenate` | "contin-" + "uous" | "third-" + "party" |
| --- | --- | --- |
| `true` (default) | continuous | third-party, or thirdparty if nothing else in the text shows the hyphen |
| `false` | contin- uous | third- party |

```js
attachTextglide(viewer, { dehyphenate: false });
```

`createPdfSelection` takes the same option.

## Theming

```css
:root {
  --textglide-color: #1683d8;
  --textglide-opacity: 0.14;
  --textglide-bar-color: #1683d8;
  --textglide-bar-opacity: 0.62;
}
```

Set `marginMarkers: true` to add a thin bar in the margin, in `--textglide-bar-color`.

## API

| Export | Purpose |
| --- | --- |
| `attachTextglide(viewer, options)` | Adds textglide to a PDF.js `PDFViewer`. Returns `{ controller, detach }`. |
| `createPdfSelection(options)` | The controller for custom viewers: `registerPage`, `getSelection`, `setSelection`, `selectAll`, `clear`, `reset`, `destroy`. |
| `buildPageLayoutFromTextContent(page, textContent, viewport)` | Builds a page's layout without rendering it. |
| `renderHighlightSvg(rects, size, options)` | Draws saved highlights in the same shape. |
| `buildHighlightSilhouette(rects, page, obstacles)` | Returns the raw `{ path, markers }` for your own renderer. |

`getSelection()` returns the clean `text`, the selected rectangles and character ranges per page, and `incompletePages`: pages inside the selection whose text has not loaded yet.

## Good to know

- **Copy events.** textglide answers Cmd/Ctrl+C itself while it has a selection. To change what is copied, add a capture listener for `copy` on `window` and call `preventDefault()`.
- **Scanned PDFs** need a text layer (OCR) first, as in PDF.js.
- **PDF.js version.** Versions 5.6.83 to 6.2.107 have a [serious security hole](https://github.com/advisories/GHSA-hq66-cqwq-w95j). Use 6.2.108 or newer, above all if people can open their own files.
- **Tested** with PDF.js 6.5 in Chromium, WebKit and Firefox, and with 5.7 for older installs in Chromium and WebKit, with real pointer input. Long presses, handles, zooming and copying were also tried by hand in the iPhone simulator (iOS 26.3) and in an Android 15 emulator (Chrome 124). Nothing has been tested on physical phones yet.

## Known gaps

- Without the [LaTeX option](#formulas-as-latex-experimental), formulas copy as characters, and the parts of a fraction can come out in the wrong order. Dragging across a fraction can briefly step back a few characters.
- With the LaTeX option, about 1 formula in 40 comes out wrong in papers it has never seen, and more with a font it does not know. Word, InDesign and scanned books were not measured.
- Some real hyphens at the end of a line are still lost, so "full-width" can paste as "fullwidth". In 96 test documents it was about one in six, and more than one in three where only that page had been read. [How hyphens are told apart](#hyphens-at-line-ends).
- Boxes of a form are told apart by text that wraps in them. Boxes with only a line or two of text can still be read together with the box next to them.
- A table of words is read row by row if every cell is one line and the rows stand clear of each other. With tight rows it can be read column by column, and cells that hold several lines each can still be read straight across, line by line.
- Paragraph breaks in copied text are worked out from spacing. In math-heavy PDFs one can go missing.
- On Android, a handle that is dragged over blank space goes where Chrome puts it, as in PDF.js, because Chrome does not tell the page where the finger is. On an iPhone, a selection over several pages shows the highlight of the system, and so does every selection before iOS 26. That one can also mark formulas elsewhere on the page. The copied text is right all the same.
- Landscape pages with two columns are sometimes read straight across.
- On pages with text turned by 90°, lines can be read in the wrong order.
- LaTeX sets a wider space after a full stop. PDF.js does not report it, so on such a line the highlight can start or end about a pixel off.

Found another one? [Open an issue](https://github.com/exezbcz/textglide/issues/new/choose) with the PDF.

## Development

```bash
npm install
npm run dev               # the site and sandbox on :5179/textglide/
npm test                  # unit tests
npm run test:e2e          # browser tests (Chromium and WebKit)
npm run build
npm run bench:speed       # about a minute
npm run bench:size
npm run generate:samples  # rebuilds the sample PDFs that are made from HTML (needs Chrome on macOS)
```

See [CONTRIBUTING.md](https://github.com/exezbcz/textglide/blob/main/CONTRIBUTING.md) before opening a pull request.

## License

MIT © 2026 Ondřej Pulc. Made while building [WideMind](https://widemind.app).

The site is built with [TUFFUI](https://tuffui.com) (MIT) and set in Geist (OFL). Neither is part of the npm package.
