import { expect, test } from "@playwright/test";
import { at, caretPoint, open, scrollTop, selection } from "./helpers.ts";

test.describe("04 Shift+Down", () => {
  test.beforeEach(async ({ page }) => {
    await open(page, "doc=shortline");
  });

  test("04a keeps its column across a short line", async ({ page }) => {
    const from = await at(page, 1, "column that", "start");
    await page.mouse.click(from.x, from.y);
    await page.keyboard.press("Shift+ArrowDown");
    const onShort = (await selection(page))!;
    expect(onShort.focus).toMatchObject({ page: 1, runIndex: 2, offset: "short one".length });
    await page.keyboard.press("Shift+ArrowDown");
    const past = (await selection(page))!;
    expect(past.focus).toMatchObject({ page: 1, runIndex: 3 });
    const x = (await caretPoint(page, past.focus)).x;
    expect(Math.abs(x - from.x), `started at x=${from.x}, now at x=${x}`).toBeLessThan(10);
  });

  test("04b crosses a page boundary in the same column", async ({ page }) => {
    await page.evaluate(() => window.h.scrollToPage(1, 200));
    const from = await at(page, 1, "will hand back", "start");
    await page.mouse.click(from.x, from.y);
    await page.keyboard.press("Shift+ArrowDown");
    const focus = (await selection(page))?.focus;
    expect(focus).toMatchObject({ page: 2, runIndex: 0 });
    const x = (await caretPoint(page, focus!)).x;
    expect(Math.abs(x - from.x), `started at x=${from.x}, now at x=${x}`).toBeLessThan(10);
  });

  test("04c scrolls the moving end into view inside one page", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 420 });
    await page.evaluate(() => window.h.scrollToPage(1, 240));
    const from = await at(page, 1, "The selection should", "start");
    expect(from.y).toBeGreaterThan(250);
    expect(from.y).toBeLessThan(400);
    await page.mouse.click(from.x, from.y);
    for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowDown");
    const focus = (await selection(page))!.focus;
    expect(focus).toMatchObject({ page: 1, runIndex: 6 });
    // Smooth scrolling is allowed; ending up off-screen is not.
    await expect.poll(async () => (await caretPoint(page, focus)).y, "y of the moving end").toBeLessThan(420);
    expect((await caretPoint(page, focus)).y).toBeGreaterThan(0);
  });

  test("04d keeps going over a page break with the moving end in view", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 420 });
    await page.evaluate(() => window.h.scrollToPage(1, 420));
    const from = await at(page, 1, "asking for the text", "start");
    expect(from.y).toBeLessThan(420);
    await page.mouse.click(from.x, from.y);
    const before = await scrollTop(page);
    for (let i = 0; i < 9; i++) await page.keyboard.press("Shift+ArrowDown");
    const focus = (await selection(page))!.focus;
    expect(focus).toMatchObject({ page: 2, runIndex: 6 });
    await expect.poll(async () => (await caretPoint(page, focus)).y, "y of the moving end").toBeLessThan(420);
    expect((await caretPoint(page, focus)).y).toBeGreaterThan(0);
    expect(await scrollTop(page)).toBeGreaterThan(before);
  });
});
