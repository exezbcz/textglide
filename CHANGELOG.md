# Changelog

## 0.2.0 (2026-12-28)

- New and experimental: `textglide/latex` copies formulas as LaTeX. It is off unless you import it. A formula it does not fully understand still copies as characters, and some come out wrong: 2.5% in 20 papers it had never seen.
- Boxes that stand side by side on a form are read one after the other where their text wraps. A drag in such a box no longer takes in the text of the one next to it.
- Two or three columns under a table or under other columns are read one by one more often, and so are table cells that hold several lines each.
- A real hyphen at the end of a line stays when the pages read so far show that it belongs to the word: "third-party" no longer pastes as "thirdparty" there. `extractSliceText` and `joinMultiPageText` take the pages to look at as `pages`.
- Words such as "well-known", "self-contained" or "fully-connected" keep their hyphen at the end of a line, even when the pages read so far do not have them a second time.
- A fraction inside of a line is read numerator first, then denominator: `1/2μ` pasted as `21μ` and now pastes as `1 2μ`.
- An accent that is set high above its letter, as in the formulas of KaTeX, no longer mixes the words of two lines, or loses some of them.
- On a page with formulas, the last few words of a paragraph stay with it.
- On an iPhone, a selection has one highlight. Before, that of the system lay on top of the outline.
- On an iPhone, a handle that is dragged over blank space or into another column follows the finger, as the mouse does. Before, it jumped to a place the system chose.
- A long press in the space between two words selects, and a handle that ends in such a space or behind a line break keeps its end of the selection.
- Selecting over several pages on an iPhone no longer paints the whole pages blue.
- A raised sign that reaches into the line above, such as `∧²` in some papers, stays in its own line, and no longer mixes the words of the two.
- A heading and the paragraph below it are two paragraphs for four clicks and for copying, also where the space between them is small. Chromium and Safari now agree on where a paragraph ends.
- Tables of words are read row by row, where every cell is one line and the rows stand clear of each other.
- A word that is broken right at an accent is joined as well, where the PDF draws the accent on its own: "po-" and "ˇcet" paste as "počet".
- A small sign right below a line as wide as the page could be missing from the copied text.
- Two columns of Arabic or Hebrew are read starting with the right one, also when a PDF draws them letter by letter.
- Hebrew or Arabic inside of an English line is read from its right end.
- A footnote mark on a tightly set page no longer weaves two lines into each other.
- Tables whose numbers come in pieces, such as `37`, `.` and `21%`, are read row by row.
- Vertical Chinese and Japanese is read in the right order on pages that were never on screen.
- In a viewer of single pages, a page that comes back can be selected again, and so can one that was rendered ahead.
- A selection made while the page is still being drawn gets its outline around brackets once they are there, without moving the pointer again. `onChange` is called then, because the `rects` are new.
- Zooming twice in a row keeps the selection.
- With two viewers on a page, copying takes the text of the one that was used last. A "select all" that is still loading no longer takes the selection away from another place.
- The space before three dots is kept: `1, 2, ...`.
- On a Mac, Control+click opens the context menu and leaves the selection alone, and Shift+click extends it within a line too.
- Double and triple clicks count by the time of the clicks, not by how busy the page is.
- `registerPage` without `textDivs` pairs every span with its own piece of text.
- The keyboard and copying work in a viewer inside of a web component.
- A drag ends when the button or the pen was lifted outside of the window.
- The first press on a page takes less time: finding the ink of the letters takes about half as long, and a sixth when the page is zoomed to 300%.
- Copying a long selection takes about half of the time or less.
- The npm package is 170 KB instead of 421 KB, because it no longer brings its source maps.
- It is 43 KB instead of 32 KB (minified and gzipped).
- Tested in Firefox, and by hand in the iPhone simulator and an Android emulator.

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
