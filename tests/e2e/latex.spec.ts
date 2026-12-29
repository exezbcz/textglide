/** Copying formulas as LaTeX in a real browser, with the keyboard and the clipboard. */
import { expect, test, type Page } from "@playwright/test";
import { at, copyAndPaste, drag, open } from "./helpers.ts";

const selectAll = async (page: Page) => {
  const first = (await page.evaluate(() => window.h.runs(1)))[0];
  await page.mouse.click(first.x + 2, first.y + first.h / 2);
  await page.keyboard.press("ControlOrMeta+a");
};
/** Copies until the page has been read. A copy before that gives the plain text. */
const copied = async (page: Page) => {
  let text = "";
  await expect.poll(async () => (text = (await page.evaluate(() => window.h.selection()?.text)) ?? "")).toContain("$");
  expect(await copyAndPaste(page)).toBe(text);
  return text;
};

test("Equation sample: the whole page", async ({ page }) => {
  await open(page, "doc=equation&latex=1");
  await selectAll(page);
  const text = await copied(page);
  expect(text).toContain(
    String.raw`$$A = \begin{pmatrix} a_{11} & a_{12} & \cdots & a_{1n} \\ a_{21} & a_{22} & \cdots & a_{2n} \\ \vdots & \vdots & \ddots & \vdots \\ a_{n1} & a_{n2} & \cdots & a_{nn} \end{pmatrix}$$`,
  );
  expect(text).toContain(String.raw`$$a_{ij} = \frac{\exp(s_{ij})}{\sum_{k=1}^n\exp(s_{ik})}$$`);
  expect(text).toContain("Row $i$ says how much token $i$ looks at every other token in the text.");
});

test("Web page sample: the whole page", async ({ page }) => {
  await open(page, "doc=browser-export&latex=1");
  await selectAll(page);
  const text = await copied(page);
  expect(text).toContain("We want the weights $w$ that make the loss $L(w)$ small.");
  expect(text).toContain(String.raw`$$v_{t+1} = \beta v_t + (1 - \beta)\, \nabla L(w_t)$$`);
  expect(text).toContain(String.raw`\frac{\hat{v}_t}{\sqrt{\hat{s}_t} + \varepsilon}`);
});

test("Two columns sample: a page without formulas copies as before", async ({ page }) => {
  await open(page, "doc=columns");
  await selectAll(page);
  const plain = await copyAndPaste(page);
  await open(page, "doc=columns&latex=1");
  await selectAll(page);
  await page.waitForTimeout(500);
  expect(await copyAndPaste(page)).toBe(plain);
});

test("dragging over a part of a page copies its formulas right after the drag", async ({ page }) => {
  await open(page, "doc=browser-export&latex=1");
  await drag(page, [await at(page, 1, "small. The", "start"), await at(page, 1, "so we step", "end")], { steps: 25 });
  await page.waitForTimeout(200);
  expect(await copyAndPaste(page)).toBe(String.raw`small. The gradient $\nabla L(w)$ points uphill, so we step`);
});

test("zooming keeps the formulas", async ({ page }) => {
  await open(page, "doc=equation&latex=1");
  await selectAll(page);
  const before = await copied(page);
  for (const scale of [1.6, 0.8]) {
    // At once: a copy right after the zoom must not fall back to plain text
    const text = await page.evaluate(async (next) => {
      await window.h.setScale(next);
      return window.h.selection()?.text;
    }, scale);
    expect(text).toContain(String.raw`\frac{\exp(s_{ij})}{\sum_{k=1}^n\exp(s_{ik})}`);
    expect(await copied(page)).toBe(before);
  }
});

test("copies as before without the option, and without the fonts' details", async ({ page }) => {
  await open(page, "doc=equation");
  await selectAll(page);
  const plain = await copyAndPaste(page);
  expect(plain).not.toContain("$");
  await open(page, "doc=equation&latex=noextra");
  await selectAll(page);
  await page.waitForTimeout(500);
  // Older versions of PDF.js tell the names of the fonts to everybody, and need no option
  const tells = await page.evaluate(() => window.h.tellsFontNames());
  const copy = await copyAndPaste(page);
  if (tells) expect(copy).toContain(String.raw`\frac{\exp(s_{ij})}{\sum_{k=1}^n\exp(s_{ik})}`);
  else expect(copy).toBe(plain);
});

test("works as an option of attachTextglide", async ({ page }) => {
  await page.goto("/viewer.html?latex&pdf=/samples/equation.pdf");
  await page.waitForFunction(() => window.ready);
  await expect.poll(() => page.evaluate(() => window.v.registered(1))).toBe(true);
  const box = (await page.evaluate(() => window.v.box(1, "Row")))!;
  await page.mouse.click(box.x + 2, box.y + box.h / 2);
  await page.keyboard.press("ControlOrMeta+a");
  await expect.poll(() => page.evaluate(() => window.v.text())).toContain(String.raw`\frac{\exp(s_{ij})}{\sum_{k=1}^n\exp(s_{ik})}`);
  await page.keyboard.press("ControlOrMeta+c");
  await page.locator("#paste").focus();
  await page.keyboard.press("ControlOrMeta+v");
  expect(await page.locator("#paste").inputValue()).toContain("Row $i$ says");
});
