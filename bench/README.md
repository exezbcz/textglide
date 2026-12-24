# Benchmarks

Two questions: how much does textglide add to your bundle, and does selecting get slower?

```bash
npm install
npx playwright install chromium
npm run bench:size
npm run bench:speed
```

Both scripts write their results into the tables below.

## Size

<!-- size:start -->
| File | Minified | Gzipped |
| --- | --: | --: |
| textglide (attachTextglide) | 84.5 KB | 32.3 KB |
| textglide (styles.css) | 1.9 KB | 0.7 KB |
| **textglide in total** | 86.4 KB | 33.0 KB |
| textglide/latex, if you import it | 97.1 KB | 39.1 KB |
| PDF.js 6.5.438 core | 474.3 KB | 136.1 KB |
| PDF.js 6.5.438 worker | 1271.9 KB | 378.4 KB |
| PDF.js 6.5.438 viewer | 174.8 KB | 53.0 KB |
| **PDF.js in total** | 1921.0 KB | 567.5 KB |
<!-- size:end -->

KB is 1,000 bytes.

The option that copies [formulas as LaTeX](#formulas) is not in the total, because nobody gets it without importing `textglide/latex`.

## Speed

Main-thread CPU time per mouse move during a selection, in milliseconds. Median of all rounds, with the lowest and highest in brackets.

<!-- speed:start -->
| Page | Text items | PDF.js | PDF.js + textglide |
| --- | --: | --: | --: |
| notes | 144 | 2.8 (2.1–3.4) | 2.4 (2.2–2.7) |
| two columns | 271 | 4.7 (3.6–5.1) | 3.2 (2.4–3.5) |
| 3,000 words | 5925 | 24.1 (21.9–24.4) | 8.1 (7.8–8.6) |
<!-- speed:end -->

On ordinary pages the difference is too small to notice. On the page with 3,000 words, PDF.js alone needs more than one 60 fps frame (16.7 ms) per move. With textglide a typical move takes about half a frame.

The slowest single move of each drag:

<!-- worst:start -->
| Page | PDF.js | PDF.js + textglide |
| --- | --: | --: |
| notes | 8 (7–8) | 5 (5–6) |
| two columns | 10 (8–10) | 6 (6–6) |
| 3,000 words | 39 (33–42) | 23 (20–24) |
<!-- worst:end -->

And the work done once per page. textglide reads a page after PDF.js has drawn it:

<!-- once:start -->
| Page | PDF.js renders it | textglide reads it |
| --- | --: | --: |
| notes | 49 (43–52) | 5 (4–5) |
| two columns | 65 (56–69) | 7 (6–7) |
| 3,000 words | 151 (139–165) | 35 (33–44) |
<!-- once:end -->

### How it is measured

- Both versions run the stock PDF.js `PDFViewer` with its own CSS. The textglide one adds a single `attachTextglide()` call. See [viewer.ts](viewer.ts).
- The three PDFs are in this repo or made by the script: notes is `browser-export.pdf` from the demo, two columns is `bench/pdfs/two-columns.pdf` (page 1 of the demo's `two-column-paper.pdf`), and the 3,000-word page is generated.
- Playwright presses the mouse on the first word and makes 80 moves across the page, one per frame. The path is the same for both.
- The time comes from Chromium's `Performance.getMetrics` in `threadTicks` mode. That counts CPU time on the main thread, so other programs disturb it less than wall time would.
- The versions take turns, and the order flips every round.

### What it doesn't tell you

- It is one machine and one browser: <!-- machine:start -->Apple M3 Pro, headless Chromium 156.0.8078.4, PDF.js 6.5.438, 5 rounds, 2026-12-22.<!-- machine:end -->
- The 3,000-word page is synthetic, made to be hard. Real pages have a few hundred text items.
- GPU and compositor time are not counted.

The raw numbers are in [speed.json](speed.json).

## Formulas

How often does `textglide/latex` give back the formula that was printed? Two formulas count as the same when KaTeX builds the same thing from them, so `\dfrac` or an extra thin space makes no difference. There are three results:

- **Correct.**
- **Characters.** The formula was not fully understood, and at least a part of it copies as plain text, as without the option.
- **Wrong.** LaTeX that says something else than the page. This one has to stay near zero.

```bash
npm run bench:latex                    # the formulas, one per page
npm run bench:latex -- --show wrong    # with every copy that is wrong
npm run bench:latex:documents
npm run bench:latex:papers -- folder --download    # 40 papers from arXiv, 70 MB (--set 2: only the second 20)
```

**On published papers.** Two sets of 20 papers from arXiv, 940 pages and 25,678 formulas. The rule was fixed beforehand: the first paper submitted from 3 November on (second set: 10 November) in each of 20 fields, half from 2020 and half from 2026, skipping those without LaTeX source. The whole paper is selected and copied, and the copy is compared with the authors' source.

| Papers | Formulas | Correct | Characters | Wrong |
| --- | --: | --: | --: | --: |
| **Second set, never seen before** | 12,010 | 10,684 (89.0%) | 1,042 (8.7%) | **284 (2.4%)** |
| Second set, after fixing what it showed | 12,010 | 10,815 (90.0%) | 1,014 (8.4%) | 181 (1.5%) |
| First set, before anything was changed | 13,668 | 9,575 (70.1%) | 2,881 (21.1%) | 1,212 (8.9%) |
| First set, now | 13,668 | 11,793 (86.3%) | 1,711 (12.5%) | 164 (1.2%) |

**For a paper it has never seen, go by the first row.** The reader was finished before those papers were chosen. The mark set beforehand was at most 2% wrong, and it was not met. The first score was 2.8%. Some of that was the test's own fault, and correcting it gave 2.3%. A review later found that the test let some wrong copies pass: a formula in the place of another one, a lost strike-through and a lost line in a matrix. All four rows are measured with the stricter test. The other rows are flattered, because the reader was improved with those papers.

About a third of the 284 came from one font, a newer version of newtx that numbers its letters in its own way: *A* was copied as `\mu` and *V* as `\rightharpoondown`. A font whose letters contradict TeX's numbering is now read by the names in the PDF.

Papers differ a lot. In the second set, between 62% and 97% is correct now. More than half of what is still wrong is in three papers. In two of those the copy mostly says what the page says, but the authors had typed only a part of it as math: `µm$^2$` comes out as `\mu\mathrm{m}^2`. That counts as wrong here. Most of the rest is a formula cut into pieces, such as the two columns of an aligned system, or joined with a word, a number or a formula beside it. A few are misread: in one small matrix two columns ran together.

The copies also have 831 formulas that are not in the source, about 490 of them labels in the figures of one paper.

**On made-up formulas it had never seen.** 160 formulas and 4 documents were written by somebody who had not seen the reader, and measured once before anything was changed:

| Never seen before | Formulas | Correct | Characters | Wrong |
| --- | --: | --: | --: | --: |
| One per page, set five ways | 800 | 776 (97.0%) | 17 (2.1%) | 7 (0.9%) |
| In 4 documents, 13 pages | 449 | 407 (90.6%) | 39 (8.7%) | 3 (0.7%) |
| The first 800, without the option | 800 | 0 | 800 | 0 |

In the documents, 2 rows of tables also came out as formulas. Most of the "characters" there are a lone number or symbol, brackets left outside the `$`, or a formula that came out in two pieces.

An earlier version, on an earlier list of 160, had 91.3% correct and 4.1% wrong. These numbers are from before the test got stricter.

**On the formulas in this repo.** The reader has been improved with these, so they only show that nothing got worse: 3,378 of 3,426 correct (98.6%), 48 as characters, 0 wrong. In the 9 documents 761 of 792 are correct, 31 are characters and 0 are wrong.

The five ways are pdfLaTeX with Computer Modern, Latin Modern and Times, LuaLaTeX with Latin Modern Math, and KaTeX printed by Chrome. The formulas in this repo are also set a sixth way, with the older Times package mathptmx.

**Time.** Reading a page takes about 5 ms, once, when a selection first reaches it, and 8 ms at most. After a zoom most pages are used as they are, and the others take about 3 ms. Writing the text of a full page takes about 0.3 ms, and nothing while the selection on it stays the same: with 48 pages selected, a step of dragging takes 0.1 ms. Measured on an Apple M3 Pro, on 11 pages in Chromium and WebKit, and for the 48 pages on two papers in Node.

**Memory.** A page that was read keeps about 300 KB, for up to 48 pages, and about 460 KB when PDF.js no longer keeps its own list of what the page draws. In the heaviest papers it is 640 and 830 KB. Measured in Node on 925 pages, nearly all from papers.

### What it doesn't tell you

- Everything here was set by TeX or KaTeX. Word, InDesign and scanned books were not measured.
- 40 papers are not many, and each has fonts and habits of its own. With a font the reader does not know, a paper can do much worse than the average: one had 36% wrong before its font was known.
- What counts as correct is what the authors' source says. The test itself could not read 90 of its formulas, and left them out.
