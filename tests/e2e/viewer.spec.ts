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

/** PDF.js 6 draws the selection as boxes of its own; older versions leave it to the browser. */
const drawsItsOwnSelection = (page: Page) => page.evaluate(() => document.querySelector(".textLayer.selectionRendering") !== null);
const pdfjsBoxes = (page: Page) => page.evaluate(() => window.v.pdfjsBoxes());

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

  test("pages that come back in a viewer of single pages are selectable again", async ({ page }) => {
    await openViewer(page, "pdf=long:3&single");
    await registered(page, 1);
    const go = (n: number) => page.evaluate((p) => void (window.v.viewer.currentPageNumber = p), n);
    for (const n of [2, 1, 3, 2, 1]) {
      await go(n);
      await expect.poll(() => page.evaluate((p) => window.v.box(p, `Page ${p} line 1`)?.w ?? 0, n)).toBeGreaterThan(0);
      await page.waitForTimeout(150);
      await dragText(page, [n, `Page ${n} line 1`], [n, `Page ${n} line 2`]);
      expect(await page.evaluate(() => window.v.text())).toBe(`Page ${n} line 1 Page ${n} line 2`);
      expect(await page.evaluate(() => window.v.overlays())).toEqual([n]);
    }
  });

  test("zooming twice in a row keeps the selection", async ({ page }) => {
    await openViewer(page, "pdf=long:3");
    await registered(page, 1);
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
    const lost = await page.evaluate(async () => {
      let lost = 0;
      // The second zoom comes while the text of the first one is still being read
      const second = () => {
        window.v.viewer.eventBus.off("textlayerrendered", second);
        window.v.viewer.updateScale({ drawingDelay: 200, scaleFactor: 1.1 });
      };
      window.v.viewer.eventBus.on("textlayerrendered", second);
      window.v.viewer.currentScale *= 1.2;
      for (const end = performance.now() + 1500; performance.now() < end; await new Promise((done) => setTimeout(done, 5))) if (window.v.text() === null) lost++;
      return lost;
    });
    expect(lost, "times that nothing was selected").toBe(0);
    expect(await page.evaluate(() => window.v.text())).toBe("Page 1 line 1 Page 1 line 2 Page 1 line 3");
    expect(await page.evaluate(() => window.v.overlays())).toEqual([1]);
  });

  test("leaves documents that forbid copying to the viewer when permissions are enabled", async ({ page }) => {
    await openViewer(page, "pdf=long:3&permissions&forbidCopy");
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => window.v.registered(1))).toBe(false);
    if (await drawsItsOwnSelection(page)) {
      await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
      expect(await pdfjsBoxes(page), "PDF.js still shows what is selected").toEqual([1]);
    }
  });

  test("select all gives out no more of a document that forbids copying than PDF.js does", async ({ page }) => {
    const pasted: string[] = [];
    for (const mode of ["&native", ""]) {
      await openViewer(page, `pdf=long:3&permissions&forbidCopy${mode}`);
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        window.v.viewer.container.tabIndex = 0;
        window.v.viewer.container.focus();
      });
      await page.keyboard.press("ControlOrMeta+a");
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => window.v.text())).toBeNull();
      pasted.push(await paste(page));
    }
    expect(pasted[1]).toBe(pasted[0]);
  });

  // Without this, a class renamed in PDF.js would let the tests below pass while the boxes are back
  test("PDF.js on its own paints boxes where these tests look for them", async ({ page }) => {
    await openViewer(page, "pdf=long:3&native");
    test.skip(!(await drawsItsOwnSelection(page)), "this version of PDF.js leaves the highlight to the browser");
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
    await expect.poll(() => pdfjsBoxes(page)).toEqual([1]);
  });

  for (const [when, query] of [
    ["before the document opens", "pdf=long:3"],
    ["once pages are on screen", "pdf=long:3&late"],
  ]) {
    test(`attached ${when}, PDF.js paints no boxes under the outline`, async ({ page }) => {
      await openViewer(page, query);
      await registered(page, 1);
      const frames = () => page.evaluate(() => window.v.framesWithBoxes());
      await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => window.v.overlays())).toEqual([1]);
      expect(await frames(), "in and after a drag").toBe(0);

      await dragText(page, [1, "Page 1 line 2"], [1, "Page 1 line 5"]);
      await page.waitForTimeout(100);
      expect(await frames(), "in and after a second drag").toBe(0);

      await page.keyboard.press("ControlOrMeta+a");
      await expect.poll(() => page.evaluate(() => window.v.overlays().length)).toBeGreaterThan(1);
      await page.waitForTimeout(100);
      expect(await frames(), "after select all").toBe(0);

      await page.evaluate(() => {
        window.v.viewer.currentScale *= 1.4;
      });
      await page.waitForTimeout(500);
      // A busy computer can take longer to render the page again
      await expect.poll(() => page.evaluate(() => window.v.overlays()), "still selected").toContain(1);
      expect(await frames(), "through a zoom").toBe(0);

      const line = await page.evaluate(() => window.v.box(1, "Page 1 line 1"));
      await page.mouse.click(line!.x + 5, line!.y + line!.h / 2);
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => window.v.overlays()), "cleared").toEqual([]);
      expect(await frames(), "while it clears").toBe(0);
    });
  }

  test("detach gives the highlight back to PDF.js", async ({ page }) => {
    await openViewer(page, "pdf=long:3");
    await registered(page, 1);
    test.skip(!(await drawsItsOwnSelection(page)), "this version of PDF.js leaves the highlight to the browser");
    await page.evaluate(() => window.v.detach());
    await dragText(page, [1, "Page 1 line 1"], [1, "Page 1 line 3"]);
    expect(await page.evaluate(() => window.v.overlays())).toEqual([]);
    await expect.poll(() => pdfjsBoxes(page)).toEqual([1]);
  });
});
