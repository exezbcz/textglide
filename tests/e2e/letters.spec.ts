import { expect, test, type Page } from "@playwright/test";
import { frames, multiClick, open, runs, selection } from "./helpers.ts";

/**
 * Double-click plain words and look at the ink on the canvas. A highlight around a word has to begin
 * and end in the space beside it, never inside the word or its neighbour.
 */
async function wordsWithMisplacedEdges(page: Page, limit: number): Promise<{ checked: number; bad: string[] }> {
  const bad: string[] = [];
  let checked = 0;
  for (const run of await runs(page, 1)) {
    if (run.vertical || run.rotated || run.background) continue;
    for (const m of run.text.matchAll(/(?<=^|\s)[A-Za-z]{3,}(?=\s|$)/gu)) {
      if (checked >= limit) return { checked, bad };
      const x = run.x + (run.w * (m.index + m[0].length / 2)) / run.text.length;
      await multiClick(page, { x, y: run.y + run.h / 2 }, 2);
      const word = (await selection(page))?.text ?? "";
      const alone = new RegExp(`(^|\\s)${word}(\\s|$)`, "u").test(run.text);
      if (!/^[A-Za-z]{3,}$/u.test(word) || !alone) continue;
      checked++;
      // LaTeX sets a wider space after a full stop and PDF.js does not report it, so a line that
      // holds one may be off by about a point. Everywhere else the edge itself has to be right.
      const slack = /[.?!] /u.test(run.text) ? 2 : 0;
      const gaps = await page.evaluate(([em, slack]) => {
        const box = window.h.overlayBox(1)!;
        const canvas = document.querySelector<HTMLCanvasElement>('[data-page-number="1"] canvas')!;
        const frame = canvas.getBoundingClientRect();
        const top = Math.round(box.y - frame.y + box.h * 0.2);
        const height = Math.round(box.h * 0.6);
        const { data, width } = canvas.getContext("2d")!.getImageData(0, top, canvas.width, height);
        const blank = (x: number) => {
          for (let y = 0; y < height; y++) if (data[(y * width + x) * 4 + 1] < 150) return false;
          return true;
        };
        /** Width of the blank space around `x` in em, 0 when `x` is on a letter. */
        const gapAt = (x: number) => {
          let a = x;
          let b = x;
          if (!blank(x)) return 0;
          while (a > 0 && b - a < em && blank(a - 1)) a--;
          while (b < width - 1 && b - a < em && blank(b + 1)) b++;
          return (b - a + 1) / em;
        };
        return [box.x, box.right].map((edge) => {
          const x = Math.round(edge - frame.x);
          return Math.max(...Array.from({ length: 2 * slack + 1 }, (_, i) => gapAt(x - slack + i)));
        });
      }, [run.h, slack] as const);
      // The narrowest word space here ("correct the") is 0.12em wide, two letters are under 0.1em apart
      if (Math.min(...gaps) < 0.1) bad.push(`"${word}" in "${run.text}": ${gaps.map((g) => g.toFixed(2)).join(" / ")}`);
    }
  }
  return { checked, bad };
}

for (const doc of ["equation", "columns", "latex-paper", "browser-export"]) {
  test(`a highlighted word starts and ends in the space beside it: ${doc}`, async ({ page }) => {
    await open(page, `doc=${doc}&scale=2&pages=1`);
    const { checked, bad } = await wordsWithMisplacedEdges(page, 60);
    expect(checked).toBeGreaterThan(25);
    expect(bad).toEqual([]);
  });
}

test("words selected before the page is drawn are exact once it is", async ({ page }) => {
  await open(page, "doc=equation&scale=2&pages=1&canvas=late");
  const line = (await runs(page, 1)).find((r) => r.text.length > 40)!;
  const middle = { x: line.x + line.w / 2, y: line.y + line.h / 2 };
  await multiClick(page, middle, 2);
  expect((await selection(page))?.text).toBeTruthy();
  await page.evaluate(() => window.h.paintCanvases());
  await frames(page, 2);
  const { checked, bad } = await wordsWithMisplacedEdges(page, 40);
  expect(checked).toBeGreaterThan(25);
  expect(bad).toEqual([]);
});
