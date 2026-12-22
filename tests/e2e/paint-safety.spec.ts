import { expect, test, type Page } from "@playwright/test";
import { drag, mulberry32, open, type Pt } from "./helpers.ts";

const DRAGS = 50;
/** Fixed, so a failure is reproducible. Set TEXTGLIDE_SEED to explore other drags. */
const SEED = Number(process.env.TEXTGLIDE_SEED ?? 20261222);
const SHEETS = [
  { doc: "latex-splines", page: 1 },
  { doc: "latex-splines", page: 2 },
  { doc: "two-column-paper", page: 1 },
  { doc: "two-column-paper", page: 2 },
  { doc: "edge-cases", page: 1 },
];

/** Unselected text whose centre is under the painted highlight. */
const covered = (page: Page, n: number) =>
  page.evaluate((p) => {
    const sel = window.h.selection();
    const slice = sel?.pages.find((s) => s.page === p);
    if (!slice) return { selected: false, whole: [] as string[], partial: [] as string[], inside: 0, lit: 0 };
    const whole: string[] = [];
    const partial: string[] = [];
    let inside = 0;
    let lit = 0;
    for (const r of window.h.runs(p)) {
      if (r.background || !r.text.trim()) continue;
      const before = r.runIndex < slice.start.runIndex;
      const after = r.runIndex > slice.end.runIndex;
      if (before || after) {
        if (window.h.painted(p, r.x + r.w / 2, r.y + r.h / 2)) whole.push(`#${r.runIndex} "${r.text.slice(0, 24)}"`);
        continue;
      }
      if (r.runIndex > slice.start.runIndex && r.runIndex < slice.end.runIndex) {
        inside++;
        if (window.h.painted(p, r.x + r.w / 2, r.y + r.h / 2)) lit++;
      }
      // The part of the first/last run that lies outside the selection.
      const rest: Array<[number, number]> = [];
      if (r.runIndex === slice.start.runIndex) rest.push([0, slice.start.offset]);
      if (r.runIndex === slice.end.runIndex) rest.push([slice.end.offset, r.text.length]);
      for (const [a, b] of rest) {
        if (r.text.slice(a, b).trim().length < 2) continue;
        const i = Math.floor((a + b - 1) / 2);
        const c = window.h.charBox(p, r.runIndex, i);
        if (window.h.painted(p, c.x + c.w / 2, c.y + c.h / 2)) partial.push(`#${r.runIndex} "${r.text.slice(a, b)}" @${i}`);
      }
    }
    return { selected: true, whole, partial, inside, lit };
  }, n);

for (const sheet of SHEETS) {
  test(`12 ${sheet.doc} p${sheet.page}: ${DRAGS} random drags never paint over unselected text`, async ({ page }) => {
    test.setTimeout(120_000);
    await open(page, `doc=${sheet.doc}`);
    const frame = await page.evaluate((n) => {
      window.h.scrollToPage(n);
      const b = document.querySelector(`[data-page-number="${n}"]`)!.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    }, sheet.page);
    const rand = mulberry32(SEED + sheet.page);
    const point = (): Pt => ({
      x: Math.round(frame.x + frame.w * (0.06 + 0.88 * rand())),
      y: Math.round(frame.y + frame.h * (0.05 + 0.88 * rand())),
    });
    const bad: string[] = [];
    let selected = 0;
    let inside = 0;
    let lit = 0;
    for (let i = 0; i < DRAGS; i++) {
      const a = point();
      const b = point();
      await drag(page, [a, b], { steps: 3 });
      const hit = await covered(page, sheet.page);
      if (hit.selected) selected++;
      inside += hit.inside;
      lit += hit.lit;
      for (const w of hit.whole) bad.push(`drag ${i} (${a.x},${a.y})->(${b.x},${b.y}) covers unselected run ${w}`);
      for (const w of hit.partial) bad.push(`drag ${i} (${a.x},${a.y})->(${b.x},${b.y}) covers unselected part ${w}`);
    }
    expect(selected, "drags that selected something").toBeGreaterThan(DRAGS * 0.6);
    // Guards the check itself: if nothing were ever painted, "nothing unselected is painted" would be empty.
    expect(inside).toBeGreaterThan(DRAGS);
    expect(lit / inside, `${lit} of ${inside} selected run centres are painted`).toBeGreaterThan(0.95);
    expect(bad).toEqual([]);
  });
}
