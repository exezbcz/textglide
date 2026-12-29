import { expect, test } from "@playwright/test";
import { at, caretPoint, copyAndPaste, drag, events, findRun, frames, multiClick, norm, open, runs, scrollTop, selection } from "./helpers.ts";

test.describe("01 drags", () => {
  test("01a a drag into the whitespace beside a short line stays on that line", async ({ page }) => {
    await open(page, "doc=edge-cases");
    const start = await at(page, 1, "Short line one.", "start");
    const run = await findRun(page, 1, "Short line one.");
    await drag(page, [start, { x: 700, y: start.y }, { x: 760, y: start.y + run.h * 0.4 }]);
    expect(norm((await selection(page))?.text)).toBe("Short line one.");
  });

  test("01b a drag down a column that strays into the gutter stays in the column", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    const all = await runs(page, 1);
    const left = await findRun(page, 1, "When a reader drags across lines");
    const right = await findRun(page, 1, "Crucially, requiring substantial column width");
    expect(left.blockId).not.toBe(right.blockId);
    const start = await at(page, 1, "When a reader drags", "start");
    const last = await at(page, 1, "short sentence.", "end");
    // Beside the short last line, past its end but before the middle of the gutter.
    const gutter = { x: left.x + left.w + (right.x - left.x - left.w) * 0.35, y: last.y };
    await drag(page, [start, { x: gutter.x, y: start.y + 40 }, gutter]);
    const sel = (await selection(page))!;
    const blocks = new Set(all.slice(sel.start.runIndex, sel.end.runIndex + 1).map((r) => r.blockId));
    expect([...blocks]).toEqual([left.blockId]);
    expect(norm(sel.text)).toMatch(/^When a reader drags across lines .* beside this short sentence\.$/);
  });

  test("01c a drag across a page break copies text from both pages", async ({ page }) => {
    await open(page, "doc=latex-splines");
    await page.evaluate(() => window.h.scrollToPage(2, -450));
    await drag(page, [await at(page, 1, "derivací na uzavřeném", "start"), await at(page, 2, "nezávislou na počtu", "end")]);
    const sel = (await selection(page))!;
    expect(sel.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(norm(sel.text)).toMatch(/^derivací na uzavřeném intervalu\. ?Pokračování odstavce .* nezávislou na počtu$/);
    for (const n of [1, 2]) {
      expect(await page.evaluate((p) => window.h.overlayBox(p), n), `page ${n} is painted`).not.toBeNull();
    }
  });

  test("01d a selection survives its first page unmounting and can still be extended", async ({ page }) => {
    await open(page, "doc=latex-splines&virtual=1");
    await drag(page, [await at(page, 1, "Numerická aproximace", "start"), await at(page, 1, "kubické spliny", "end")]);
    const before = (await selection(page))!.text;
    expect(norm(before)).toBe("Numerická aproximace a kubické spliny");
    await page.evaluate(() => window.h.scrollToPage(3));
    // Page 1 has gone and page 3, which the click needs, has finished rendering.
    await expect.poll(() => page.evaluate(() => window.h.mountedPages())).toEqual([2, 3]);
    expect((await selection(page))?.text).toBe(before);
    const target = await at(page, 3, "regularizace.", "end");
    await page.keyboard.down("Shift");
    await page.mouse.click(target.x, target.y);
    await page.keyboard.up("Shift");
    const text = norm((await selection(page))?.text);
    expect(text).toMatch(/^Numerická aproximace a kubické spliny .* regularizace\.$/);
    expect(text).toContain("Odhad chyby a B-splinová reprezentace");
  });

  test("01e a selection across two pages keeps its text when the first one unmounts", async ({ page }) => {
    await open(page, "doc=latex-splines&virtual=1");
    await page.evaluate(() => window.h.scrollToPage(2, -450));
    await expect.poll(() => page.evaluate(() => window.h.mountedPages())).toEqual([1, 2]);
    await drag(page, [await at(page, 1, "derivací na uzavřeném", "start"), await at(page, 2, "nezávislou na počtu", "end")]);
    const before = (await selection(page))!.text;
    expect(norm(before)).toMatch(/^derivací na uzavřeném intervalu\. ?Pokračování .* nezávislou na počtu$/);
    await page.evaluate(() => window.h.scrollToPage(3, -300));
    await expect.poll(() => page.evaluate(() => window.h.mountedPages())).toEqual([2, 3]);
    await page.waitForTimeout(300);
    expect((await selection(page))?.text).toBe(before);
    expect(await copyAndPaste(page)).toBe(before);
  });
});

test.describe("02 links", () => {
  const LINE = "Scientific papers are overwhelmingly distributed";

  test.beforeEach(async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    const run = await findRun(page, 1, LINE);
    await page.evaluate((i) => window.h.addLink(1, i), run.runIndex);
    const p = await at(page, 1, "papers are", "mid");
    // The premise of all three specs: the real <a> is what the pointer hits.
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, p)).toBe("A");
  });

  test("02a a plain click on a link navigates", async ({ page }) => {
    const p = await at(page, 1, "papers are", "mid");
    await page.mouse.click(p.x, p.y);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#clicked");
  });

  test("02b a drag from a link to text below selects and does not navigate", async ({ page }) => {
    await drag(page, [await at(page, 1, "papers are", "start"), await at(page, 1, "Portable Document Format", "end")]);
    await page.waitForTimeout(100);
    expect(norm((await selection(page))?.text)).toBe(
      "papers are overwhelmingly distributed in two-column Portable Document Format",
    );
    expect(await page.evaluate(() => location.hash)).toBe("");
  });

  test("02c a drag that starts and ends on the same link selects and does not navigate", async ({ page }) => {
    await drag(page, [await at(page, 1, "papers are", "start"), await at(page, 1, "papers are", "end")]);
    await page.waitForTimeout(100);
    expect(norm((await selection(page))?.text)).toBe("papers are");
    expect(await page.evaluate(() => location.hash)).toBe("");
  });
});

test.describe("03 clicks and copy", () => {
  test("03a double, triple and quadruple click select word, line and paragraph", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    const target = await at(page, 1, "touches", "mid");
    await multiClick(page, target, 2);
    expect((await selection(page))?.text).toBe("touches");
    await page.waitForTimeout(600);
    await multiClick(page, target, 3);
    expect(norm((await selection(page))?.text)).toBe(
      "where it was until the pointer touches a line again. Try dragging",
    );
    await page.waitForTimeout(600);
    await multiClick(page, target, 4);
    expect(norm((await selection(page))?.text)).toMatch(
      /^When a reader drags across lines .* gutter beside this short sentence\.$/,
    );
  });

  test("03b Shift+click extends from the last click", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    const a = await at(page, 1, "annotations, footnotes", "start");
    const b = await at(page, 1, "interleaved arbitrarily", "end");
    await page.mouse.click(a.x, a.y);
    await page.waitForTimeout(500);
    await page.keyboard.down("Shift");
    await page.mouse.click(b.x, b.y);
    await page.keyboard.up("Shift");
    expect(norm((await selection(page))?.text)).toBe(
      "annotations, footnotes, and multi-column continuations may be interleaved arbitrarily",
    );
  });

  test("03c Escape clears the selection, its paint and the native selection", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    await drag(page, [await at(page, 1, "annotations, footnotes", "start"), await at(page, 1, "interleaved arbitrarily", "end")]);
    expect(await page.evaluate(() => window.h.overlayBox(1))).not.toBeNull();
    await page.keyboard.press("Escape");
    expect(await selection(page)).toBeNull();
    expect(await page.evaluate(() => window.h.overlayBox(1))).toBeNull();
    expect(await page.evaluate(() => getSelection()?.isCollapsed ?? true)).toBe(true);
    expect((await events(page)).filter((e) => e.type === "clear")).toHaveLength(1);
  });

  test("03d Cmd/Ctrl+C puts the clean text on the clipboard", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    await drag(page, [await at(page, 1, "annotations, footnotes", "start"), await at(page, 1, "interleaved arbitrarily", "end")]);
    const { text } = (await selection(page))!;
    expect(norm(text)).toBe("annotations, footnotes, and multi-column continuations may be interleaved arbitrarily");
    expect(await copyAndPaste(page)).toBe(text);
  });

  test("03e the copy handler of PDF.js's own viewer does not replace the clean text", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1&viewercopy=1");
    await drag(page, [await at(page, 1, "annotations, footnotes", "start"), await at(page, 1, "interleaved arbitrarily", "end")]);
    const { text } = (await selection(page))!;
    // Premise: the two texts differ, so the paste shows which handler won.
    expect(await page.evaluate(() => getSelection()!.toString())).not.toBe(text);
    expect(await copyAndPaste(page)).toBe(text);
  });
});

test.describe("07 autoscroll", () => {
  test("07 holding the pointer 6px inside the bottom edge keeps scrolling", async ({ page }) => {
    await open(page, "doc=latex-splines");
    const start = await at(page, 1, "Numerická aproximace", "start");
    await drag(page, [start, { x: 500, y: 600 }, { x: 500, y: 894 }], { release: false });
    const samples = [await scrollTop(page)];
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(700);
      samples.push(await scrollTop(page));
    }
    await page.mouse.up();
    // Slow on purpose, but every interval has to make visible progress.
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i] - samples[i - 1], `scrollTop samples ${samples.join(", ")}`).toBeGreaterThan(5);
    }
  });
});

test.describe("08 zoom", () => {
  test("08a a finished selection keeps its text through a zoom re-render", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    await drag(page, [await at(page, 1, "annotations, footnotes", "start"), await at(page, 1, "interleaved arbitrarily", "end")]);
    const before = (await selection(page))!;
    for (const scale of [1.5, 0.8, 1]) {
      await page.evaluate((s) => window.h.setScale(s), scale);
      const after = (await selection(page))!;
      expect(after.text, `text at scale ${scale}`).toBe(before.text);
      expect(await page.evaluate(() => window.h.overlayBox(1)), `painted at scale ${scale}`).not.toBeNull();
    }
  });

  test("08b a zoom in the middle of a drag keeps the drag's starting point", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    const start = await at(page, 1, "annotations, footnotes", "start");
    const mid = await at(page, 1, "interleaved arbitrarily", "end");
    await drag(page, [start, mid], { release: false });
    await page.evaluate(() => window.h.setScale(1.3));
    const end = await at(page, 1, "When a reader drags", "end");
    await page.mouse.move(end.x, end.y, { steps: 4 });
    await frames(page, 2);
    await page.mouse.up();
    expect(norm((await selection(page))?.text)).toMatch(/^annotations, footnotes, and multi-column .* When a reader drags$/);
  });
});

test("13 the page is read back when the mouse is pressed, never while it moves", async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { reads: number }).reads = 0;
    for (const C of [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D]) {
      const read = C.prototype.getImageData;
      C.prototype.getImageData = function (this: never, ...args: Parameters<typeof read>) {
        (window as unknown as { reads: number }).reads++;
        return read.apply(this, args);
      } as typeof read;
    }
  });
  await open(page, "doc=two-column-paper&pages=1");
  const reads = () => page.evaluate(() => (window as unknown as { reads: number }).reads);
  const from = await at(page, 1, "annotations, footnotes", "start");
  const to = await at(page, 1, "When a reader drags", "end");
  await page.mouse.move(from.x, from.y);
  const before = await reads();
  await page.mouse.down();
  const pressed = await reads();
  expect(pressed - before).toBe(1);
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await frames(page, 2);
  await page.mouse.up();
  expect(await page.evaluate(() => window.h.overlayBox(1))).not.toBeNull();
  expect(await reads()).toBe(pressed);
});

test("14 starting a drag does not restyle every word on the page", async ({ page, browser, browserName }) => {
  test.skip(browserName !== "chromium", "counts restyled elements in a Chromium trace");
  await open(page, "doc=two-column-paper&pages=1");
  const from = await at(page, 1, "annotations, footnotes", "start");
  const to = await at(page, 1, "interleaved arbitrarily", "end");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await frames(page, 2);
  await browser.startTracing(page, { categories: ["devtools.timeline"] });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await frames(page, 2);
  const trace = JSON.parse((await browser.stopTracing()).toString()) as {
    traceEvents: Array<{ name: string; args?: { elementCount?: number } }>;
  };
  const restyles = trace.traceEvents.filter((e) => e.name === "UpdateLayoutTree").map((e) => e.args?.elementCount ?? 0);
  expect(restyles.length, "the trace saw the highlight being painted").toBeGreaterThan(0);
  expect(await page.evaluate(() => window.h.overlayBox(1))).not.toBeNull();
  expect(Math.max(...restyles)).toBeLessThan(40);

  // After the release the browser holds a real selection, and its own highlight stays hidden.
  await page.mouse.up();
  const native = await page.evaluate(() => {
    const node = getSelection()!.anchorNode!;
    return { text: getSelection()!.toString(), color: getComputedStyle(node.parentElement!, "::selection").backgroundColor };
  });
  expect(native.text).toContain("annotations");
  expect(native.color).toBe("rgba(0, 0, 0, 0)");
});

test("caret geometry helper agrees with the drag end point", async ({ page }) => {
  await open(page, "doc=two-column-paper&pages=1");
  const end = await at(page, 1, "interleaved arbitrarily", "end");
  await drag(page, [await at(page, 1, "annotations, footnotes", "start"), end]);
  const focus = await caretPoint(page, (await selection(page))!.focus);
  expect(Math.abs(focus.x - end.x)).toBeLessThan(4);
  expect(Math.abs(focus.y - end.y)).toBeLessThan(4);
});

test("text layers registered without their list of spans still belong to the right pieces of text", async ({ page }) => {
  for (const spans of ["", "&textdivs=none"]) {
    await open(page, `doc=two-column-paper&pages=1${spans}`);
    const found = await runs(page, 1);
    expect(found.length).toBeGreaterThan(100);
    // PDF.js has empty pieces that mark the end of a line, and no span for them on the page
    expect(found.filter((run) => run.itemText !== run.text)).toEqual([]);
  }
});
