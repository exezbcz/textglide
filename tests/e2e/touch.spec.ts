import { expect, test, type Page } from "@playwright/test";
import { at, events, findRun, norm, open, selection } from "./helpers.ts";

/**
 * What this file can and cannot prove: Playwright can send real taps, and Chromium's own long press (11c), but it
 * can't drive the selection handles of the operating system or the iOS magnifier. The specs below stand in for
 * those by moving the native selection from script, which is what the page observes while a finger drags a handle.
 * They need a real phone check on top.
 */
test.use({ hasTouch: true });

const moveNativeSelection = (page: Page, from: string, to: string) =>
  page.evaluate(
    ([a, b]) => {
      const find = (needle: string) => {
        for (const span of document.querySelectorAll("[data-pdf-text-layer] span")) {
          const node = span.firstChild;
          if (node instanceof Text && node.data.includes(needle)) return { node, i: node.data.indexOf(needle) };
        }
        throw new Error(`no text "${needle}"`);
      };
      const s = find(a);
      const e = find(b);
      getSelection()!.setBaseAndExtent(s.node, s.i, e.node, e.i + b.length);
    },
    [from, to] as const,
  );

test.describe("11 touch", () => {
  test.beforeEach(async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1");
    const first = await at(page, 1, "Scientific papers", "mid");
    await page.touchscreen.tap(first.x, first.y);
    await page.waitForTimeout(500);
    await page.evaluate(() => (window.h.events.length = 0));
  });

  test("11a onComplete fires once, after the handles stop moving", async ({ page }) => {
    await moveNativeSelection(page, "annotations", "annotations");
    await page.waitForTimeout(40);
    await moveNativeSelection(page, "annotations", "footnotes");
    await page.waitForTimeout(40);
    await moveNativeSelection(page, "annotations", "interleaved arbitrarily");
    await expect.poll(async () => (await events(page)).filter((e) => e.type === "complete").length).toBe(1);
    await page.waitForTimeout(800);
    const log = await events(page);
    const complete = log.filter((e) => e.type === "complete");
    expect(complete).toHaveLength(1);
    expect(norm(complete[0].text)).toBe(
      "annotations, footnotes, and multi-column continuations may be interleaved arbitrarily",
    );
    expect(log.filter((e) => e.type === "change").length).toBeGreaterThan(0);
  });

  for (const where of ["text", "blank paper"] as const) {
    test(`11b a tap on ${where} dismisses the selection`, async ({ page, browserName }) => {
      test.skip(browserName === "firefox", "its driver sends no taps");
      await moveNativeSelection(page, "annotations", "interleaved arbitrarily");
      await expect.poll(() => selection(page)).not.toBeNull();
      await page.waitForTimeout(800);
      const right = await findRun(page, 1, "Crucially, requiring substantial");
      const target =
        where === "text" ? await at(page, 1, "Crucially, requiring", "mid") : { x: right.x + right.w / 2, y: right.y - 22 };
      await page.touchscreen.tap(target.x, target.y);
      await expect.poll(() => selection(page)).toBeNull();
      expect(await page.evaluate(() => window.h.overlayBox(1))).toBeNull();
    });
  }

  test("11c a long press selects the word, and a scroll keeps it", async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "only its driver can press long");
    const cdp = await context.newCDPSession(page);
    const word = await at(page, 1, "interleaved", "mid");
    await cdp.send("Input.synthesizeTapGesture", { x: Math.round(word.x), y: Math.round(word.y), duration: 900, tapCount: 1, gestureSourceType: "touch" });
    await expect.poll(async () => (await events(page)).filter((e) => e.type === "complete").map((e) => e.text)).toEqual(["interleaved"]);
    const box = await page.evaluate(() => window.h.overlayBox(1));
    expect(box).not.toBeNull();
    expect(Math.abs(box!.x + box!.w / 2 - word.x)).toBeLessThan(40);
    await cdp.send("Input.synthesizeScrollGesture", { x: Math.round(word.x), y: Math.round(word.y), yDistance: -150, speed: 1200, gestureSourceType: "touch" });
    await page.waitForTimeout(500);
    expect((await selection(page))?.text).toBe("interleaved");
  });
});
