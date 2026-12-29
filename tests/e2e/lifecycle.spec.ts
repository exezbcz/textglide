import { expect, test } from "@playwright/test";
import { at, drag, eventCount, events, frames, norm, open, selection } from "./helpers.ts";

test.describe("05 interleaved columns", () => {
  // Reading order puts the whole left column first; the DOM alternates left/right row by row.
  // From left line 4 to right line 2 therefore runs backwards through the DOM.
  const TEXT = [
    "the fourth keeps the thread",
    "the fifth begins to wrap up",
    "and the sixth is where it ends",
    "Right column takes over here",
    "with its own second sentence",
  ].join(" ");

  for (const dir of ["forward", "backward"] as const) {
    test(`05 ${dir} drag keeps anchor and focus after native selectionchange`, async ({ page }) => {
      await open(page, "doc=interleaved");
      const a = await at(page, 1, "the fourth keeps the thread", "start");
      const b = await at(page, 1, "with its own second sentence", "end");
      await drag(page, dir === "forward" ? [a, b] : [b, a]);
      const atRelease = (await selection(page))!;
      expect(norm(atRelease.text)).toBe(TEXT);
      const [startRun, endRun] = [3, 7];
      expect(atRelease.anchor.runIndex).toBe(dir === "forward" ? startRun : endRun);
      expect(atRelease.focus.runIndex).toBe(dir === "forward" ? endRun : startRun);

      await page.waitForTimeout(400);
      const settled = (await selection(page))!;
      expect(settled.anchor).toEqual(atRelease.anchor);
      expect(settled.focus).toEqual(atRelease.focus);
      expect(norm(settled.text)).toBe(TEXT);

      const log = await events(page);
      const done = log.findIndex((e) => e.type === "complete");
      expect(done).toBeGreaterThan(-1);
      expect(log.slice(done + 1), "nothing fires once the drag is complete").toEqual([]);
    });
  }
});

test.describe("06 page mounts", () => {
  test("06 mounting a page outside the selection does not fire onChange", async ({ page }) => {
    await open(page, "doc=latex-splines&pages=1");
    await drag(page, [await at(page, 1, "Numerická aproximace", "start"), await at(page, 1, "kubické spliny", "end")]);
    await page.waitForTimeout(200);
    const before = await eventCount(page);
    await page.evaluate(() => window.h.mountPage(3));
    await page.waitForTimeout(200);
    expect((await events(page)).slice(before)).toEqual([]);
    expect(norm((await selection(page))?.text)).toBe("Numerická aproximace a kubické spliny");
  });
});

test.describe("09 vector brackets", () => {
  test("09 a page registered before its canvas is painted hugs the brackets once it is painted", async ({ page }) => {
    const selectMatrix = async (holdMs = 0) => {
      await page.evaluate(() => window.h.scrollToPage(2));
      const cells = await page.evaluate(() => {
        const all = window.h.runs(2);
        const label = all.find((r) => r.text.includes("tuto mezeru až do matice"))!;
        const after = all.find((r) => r.text.includes("Odhad chyby a B-splinová"))!;
        // The matrix is the only block between those two lines on the left half of the page.
        const between = all.filter((r) => r.y > label.y + label.h && r.y < after.y - 5 && r.text.trim());
        const block = between.reduce((l, r) => (r.x < l.x ? r : l)).blockId;
        return between.filter((r) => r.blockId === block);
      });
      const first = cells[0];
      const last = cells[cells.length - 1];
      const inLast = (part: number) => ({ x: last.x + last.w * part, y: last.y + last.h / 2 });
      await drag(page, [{ x: first.x + first.w * 0.1, y: first.y + first.h / 2 }, inLast(0.95)], { release: false });
      for (const until = Date.now() + holdMs; Date.now() < until; ) {
        for (const part of [0.4, 0.95]) await page.mouse.move(inLast(part).x, inLast(part).y);
        await frames(page, 2);
      }
      await page.mouse.up();
      const left = Math.min(...cells.map((c) => c.x));
      const right = Math.max(...cells.map((c) => c.x + c.w));
      return async () => {
        const box = (await page.evaluate(() => window.h.overlayBox(2)))!;
        return { left: Math.round(left - box.x), right: Math.round(box.right - right) };
      };
    };

    await open(page, "doc=latex-splines&pages=1,2");
    const painted = await (await selectMatrix())();

    // Painted when the drag is over and nothing moves any more
    await open(page, "doc=latex-splines&pages=1,2&canvas=late");
    const hug = await selectMatrix();
    // Premise: ink is what widens the highlight, so a blank canvas gives a visibly narrower one.
    expect(painted.left).toBeGreaterThan((await hug()).left + 2);
    await page.evaluate(() => window.h.paintCanvases());
    await expect.poll(hug, { timeout: 15_000 }).toEqual(painted);

    // Painted after a long drag, and selected again at once
    await open(page, "doc=latex-splines&pages=1,2&canvas=late");
    await selectMatrix(1000);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.h.paintCanvases());
    await expect.poll(await selectMatrix(), { timeout: 15_000 }).toEqual(painted);
  });
});

test.describe("10 hidden container", () => {
  test("10 pages registered while hidden become selectable when shown", async ({ page }) => {
    await open(page, "doc=two-column-paper&hidden=1");
    await page.evaluate(() => window.h.show());
    // A person needs far longer than this to reach for the text.
    await page.waitForTimeout(400);
    const box = await page.evaluate(() => {
      const span = [...document.querySelectorAll("[data-pdf-text-layer] span")].find((s) =>
        s.textContent?.startsWith("semantic HTML"),
      )!;
      const b = span.getBoundingClientRect();
      return { x: b.x, y: b.y + b.height / 2, right: b.right };
    });
    await drag(page, [
      { x: box.x + 1, y: box.y },
      { x: box.right - 1, y: box.y },
    ]);
    expect(norm((await selection(page))?.text)).toBe("semantic HTML, a PDF page is a sequence of low-level glyph");
  });
});
