import { expect, test, type Page } from "@playwright/test";
import type { ViewerHarness } from "./harness/viewer.ts";

declare global {
  interface Window {
    v: ViewerHarness;
    ready?: boolean;
  }
}

async function openViewer(page: Page, query = ""): Promise<void> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`/viewer.html?${query}`);
  await page.waitForFunction(() => window.ready);
  expect(errors, "page errors while opening the viewer").toEqual([]);
}

const registered = (page: Page, n: number) => expect.poll(() => page.evaluate((p) => window.v.registered(p), n)).toBe(true);

async function dragText(page: Page, from: [number, string], to: [number, string]): Promise<void> {
  const a = await page.evaluate(([p, t]) => window.v.box(p, t), from);
  const b = await page.evaluate(([p, t]) => window.v.box(p, t), to);
  if (!a || !b) throw new Error(`text not on screen: ${from[1]} / ${to[1]}`);
  await page.mouse.move(a.x + 1, a.y + a.h / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.w - 1, b.y + b.h / 2, { steps: 8 });
  await page.waitForTimeout(50);
  await page.mouse.up();
}

/** What a real paste produces, so PDF.js's own copy listeners are in play. */
async function paste(page: Page): Promise<string> {
  await page.keyboard.press("ControlOrMeta+c");
  await page.locator("#paste").focus();
  await page.keyboard.press("ControlOrMeta+v");
  return page.locator("#paste").inputValue();
}

test.describe("attachTextglide on the stock PDFViewer", () => {
  test("selects, paints and copies clean text", async ({ page }) => {
    await openViewer(page, "pdf=long:3");
    await registered(page, 1);
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
    expect(await page.evaluate(() => window.v.text())).toBe("Page 1 line 1 Page 1 line 2 Page 1 line 3");
    expect(await page.evaluate(() => window.v.overlays())).toEqual([1]);
    expect(await paste(page)).toBe("Page 1 line 1 Page 1 line 2 Page 1 line 3");
  });

  test("a mouse drag draws no focus ring around the viewer", async ({ page }) => {
    await openViewer(page, "pdf=long:3");
    await registered(page, 1);
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
    const ring = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      return { focused: el.id, outline: getComputedStyle(el).outlineStyle };
    });
    expect(ring).toEqual({ focused: "container", outline: "none" });
  });

  test("keeps and repaints the selection through a zoom", async ({ page }) => {
    await openViewer(page, "pdf=long:3");
    await registered(page, 1);
    await dragText(page, [1, "Page 1 line 2"], [1, "Page 1 line 4"]);
    const before = await page.evaluate(() => window.v.text());
    await page.evaluate(() => {
      window.v.viewer.currentScale *= 1.4;
    });
    const line = await page.waitForFunction(() => {
      const path = document.querySelector('.page[data-page-number="1"] .textglide-overlay path[d]:not([d=""])')?.getBoundingClientRect();
      const first = window.v.box(1, "Page 1 line 2");
      const last = window.v.box(1, "Page 1 line 4");
      return path && first && last && Math.abs(path.top - first.y) < 12 && Math.abs(path.bottom - last.y - last.h) < 12;
    });
    expect(await line.jsonValue()).toBe(true);
    expect(await page.evaluate(() => window.v.text())).toBe(before);
  });

  test("a selection survives its page being evicted and rendered again", async ({ page }) => {
    await openViewer(page, "pdf=long:30");
    await registered(page, 1);
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 2"]);
    for (let n = 2; n <= 30; n += 2) {
      await page.evaluate((p) => {
        window.v.viewer.currentPageNumber = p;
      }, n);
      await page.waitForFunction((p) => window.v.box(p, `Page ${p} line 1`), n);
    }
    expect(await page.evaluate(() => window.v.box(1, "Page 1 line 1")), "page 1 was evicted").toBeNull();
    expect(await page.evaluate(() => window.v.text())).toBe("Page 1 line 1 Page 1 line 2");
    await page.evaluate(() => {
      window.v.viewer.currentPageNumber = 1;
    });
    await expect.poll(() => page.evaluate(() => window.v.overlays())).toEqual([1]);
  });

  test("select all covers pages that were never on screen", async ({ page }) => {
    await openViewer(page, "pdf=long:30");
    await registered(page, 1);
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 1"]);
    await page.keyboard.press("ControlOrMeta+a");
    // Loaded pages are selected at once; the rest join as their text arrives
    await expect.poll(() => page.evaluate(() => window.v.text()?.includes("Page 30 line 5") && window.v.incomplete()?.length)).toBe(0);
    const text = (await page.evaluate(() => window.v.text())) ?? "";
    for (const n of [1, 2, 15, 29, 30]) expect(text).toContain(`Page ${n} line 5`);
    expect(await paste(page)).toBe(text);
  });

  test("opening another document drops the old selection and layouts", async ({ page }) => {
    await openViewer(page, "pdf=long:30");
    await registered(page, 1);
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
    await page.evaluate(() => window.v.open("other:3"));
    expect(await page.evaluate(() => window.v.text())).toBeNull();
    expect(await page.evaluate(() => window.v.registered(20))).toBe(false);
    await registered(page, 1);
    await dragText(page, [1, "Other 1 line 1"], [1, "Other 1 line 2"]);
    expect(await page.evaluate(() => window.v.text())).toBe("Other 1 line 1 Other 1 line 2");
  });

  test("leaves documents that forbid copying to the viewer when permissions are enabled", async ({ page }) => {
    await openViewer(page, "pdf=long:3&permissions&forbidCopy");
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => window.v.registered(1))).toBe(false);
  });
});
