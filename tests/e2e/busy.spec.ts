import { expect, test } from "@playwright/test";
import { at, open, selection } from "./helpers";

// A trace takes a picture of the page before each action, and waits for a busy page to do so
test.use({ trace: "off" });

test("a double click counts while the page is busy, as it is when it renders", async ({ page, browserName }) => {
  test.skip(browserName === "firefox", "its driver sends the second click only when the page is free again");
  await open(page, "doc=two-column-paper&pages=1");
  const target = await at(page, 1, "touches", "mid");
  await page.evaluate(() => {
    const seen: number[] = ((window as any).seen = []);
    addEventListener("pointerdown", (event) => seen.push(event.timeStamp, performance.now()));
    addEventListener("pointerdown", () => setTimeout(() => {
      for (const from = performance.now(); performance.now() - from < 800; );
    }), { once: true });
  });
  await page.mouse.move(target.x, target.y);
  // Not waiting for the page to answer, just as a hand would not. page.waitForTimeout() would
  const press = (clickCount: number) => Promise.all([page.mouse.down({ clickCount }), page.mouse.up({ clickCount })]);
  const first = press(1);
  await new Promise((done) => setTimeout(done, 100));
  await Promise.all([first, press(2)]);
  const [pressed, heard, pressedAgain, heardAgain] = await page.evaluate(() => (window as any).seen as number[]);
  expect(heardAgain - heard, "the page was busy").toBeGreaterThan(700);
  expect(pressedAgain - pressed, "the clicks were quick").toBeLessThan(450);
  expect((await selection(page))?.text).toBe("touches");
});
