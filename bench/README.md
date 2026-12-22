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
| textglide (attachTextglide) | 81.0 KB | 30.7 KB |
| textglide (styles.css) | 1.8 KB | 0.7 KB |
| **textglide in total** | 82.8 KB | 31.4 KB |
| PDF.js 6.5.438 core | 474.3 KB | 136.1 KB |
| PDF.js 6.5.438 worker | 1271.9 KB | 378.4 KB |
| PDF.js 6.5.438 viewer | 174.8 KB | 53.0 KB |
| **PDF.js in total** | 1921.0 KB | 567.5 KB |
<!-- size:end -->

KB is 1,000 bytes.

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
