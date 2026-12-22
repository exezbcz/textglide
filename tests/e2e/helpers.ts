import { expect, type Page } from "@playwright/test";
import type { Harness } from "./harness/main.ts";

declare global {
  interface Window {
    h: Harness;
  }
}

export type Pt = { x: number; y: number };
export type Run = ReturnType<Harness["runs"]>[number];

export async function open(page: Page, query: string): Promise<void> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`/?${query}`);
  await page.waitForFunction(() => Boolean(window.h));
  await page.evaluate(() => window.h.ready);
  expect(errors, "page errors while loading the harness").toEqual([]);
}

export const runs = (page: Page, n: number): Promise<Run[]> => page.evaluate((p) => window.h.runs(p), n);
export const selection = (page: Page) => page.evaluate(() => window.h.selection());
export const events = (page: Page) => page.evaluate(() => window.h.events.slice());
export const eventCount = (page: Page) => page.evaluate(() => window.h.events.length);
export const scrollTop = (page: Page) => page.evaluate(() => window.h.scroller.scrollTop);
export const caretPoint = (page: Page, c: { page: number; runIndex: number; offset: number }) =>
  page.evaluate((caret) => window.h.caretPoint(caret), c);

/** The one run on `n` whose text contains `text`. */
export async function findRun(page: Page, n: number, text: string): Promise<Run> {
  const all = (await runs(page, n)).filter((r) => r.text.includes(text));
  expect(all, `exactly one run on page ${n} contains "${text}"`).toHaveLength(1);
  return all[0];
}

/** Client point on the left edge ("start"), right edge ("end") or middle of `needle` inside its run. */
export async function at(page: Page, n: number, needle: string, where: "start" | "end" | "mid"): Promise<Pt> {
  const run = await findRun(page, n, needle);
  const from = run.text.indexOf(needle);
  const boxes = await page.evaluate(
    ([p, r, a, b]) => [window.h.charBox(p, r, a), window.h.charBox(p, r, b)],
    [n, run.runIndex, from, from + needle.length - 1] as const,
  );
  const [a, b] = boxes;
  const y = a.y + a.h / 2;
  // 15% into the glyph: clearly on that side of the character's midpoint.
  if (where === "start") return { x: a.x + a.w * 0.15, y };
  if (where === "end") return { x: b.x + b.w * 0.85, y };
  return { x: (a.x + b.x + b.w) / 2, y };
}

export async function drag(page: Page, points: Pt[], opts: { steps?: number; release?: boolean } = {}): Promise<void> {
  const [first, ...rest] = points;
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const p of rest) await page.mouse.move(p.x, p.y, { steps: opts.steps ?? 8 });
  if (opts.release !== false) {
    // Let the last frame of the drag paint before letting go, as a real hand would.
    await frames(page, 2);
    await page.mouse.up();
  }
}

export async function multiClick(page: Page, p: Pt, times: number): Promise<void> {
  await page.mouse.move(p.x, p.y);
  for (let i = 1; i <= times; i++) {
    await page.mouse.down({ clickCount: i });
    await page.mouse.up({ clickCount: i });
  }
}

/** Copy with the keyboard and return what a paste elsewhere on the page produces. */
export async function copyAndPaste(page: Page): Promise<string> {
  await page.keyboard.press("ControlOrMeta+c");
  const target = page.locator("#paste");
  await target.fill("");
  await target.focus();
  await page.keyboard.press("ControlOrMeta+v");
  return target.inputValue();
}

export const frames = (page: Page, n: number) =>
  page.evaluate(
    (count) =>
      new Promise<void>((done) => {
        const tick = (left: number) => (left ? requestAnimationFrame(() => tick(left - 1)) : done());
        tick(count);
      }),
    n,
  );

export const norm = (s: string | undefined | null) => (s ?? "").replace(/\s+/g, " ").trim();

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
