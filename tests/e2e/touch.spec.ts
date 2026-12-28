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
    await page.evaluate(() => {
      const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
      for (const type of ["pointerdown", "pointerup", "pointercancel", "contextmenu", "selectionchange", "click"]) {
        document.addEventListener(type, () => seen.push(type === "selectionchange" ? `${type}:${getSelection()}` : type), true);
      }
    });
    await cdp.send("Input.synthesizeTapGesture", { x: Math.round(word.x), y: Math.round(word.y), duration: 900, tapCount: 1, gestureSourceType: "touch" });
    // On some systems the driver holds the finger down, and the browser still takes it for a tap. Then there is nothing
    // to check. Once the browser has pressed long, a missing selection is a fault of ours.
    await page.waitForTimeout(300);
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    const pressedLong = seen.some((type) => type === "contextmenu" || type.startsWith("selectionchange"));
    if (!pressedLong) console.log(`11c: no long press on ${process.platform}, only ${seen.join(", ") || "nothing"}`);
    test.skip(!pressedLong && process.platform !== "darwin", "the driver of this system did not press long");
    expect(pressedLong, `a long press, saw ${seen.join(", ")}`).toBe(true);
    await expect.poll(async () => (await events(page)).filter((e) => e.type === "complete").map((e) => e.text), { message: `saw ${seen.join(", ")}` }).toEqual(["interleaved"]);
    const box = await page.evaluate(() => window.h.overlayBox(1));
    expect(box).not.toBeNull();
    expect(Math.abs(box!.x + box!.w / 2 - word.x)).toBeLessThan(40);
    await cdp.send("Input.synthesizeScrollGesture", { x: Math.round(word.x), y: Math.round(word.y), yDistance: -150, speed: 1200, gestureSourceType: "touch" });
    await page.waitForTimeout(500);
    expect((await selection(page))?.text).toBe("interleaved");
  });
});

/**
 * Safari on iOS paints its highlight and its handles natively, where no `::selection` reaches them. No driver has that
 * system, so these make a browser say that it is iOS and check what the page then does. That the system's own
 * highlight really disappears has to be seen on an iPhone.
 */
test.describe("12 the highlight of iOS", () => {
  const look = (page: Page) =>
    page.evaluate(() => {
      const one = (n: number) => document.querySelector(`[data-textglide-page][data-page-number="${n}"], [data-textglide-page]:nth-of-type(${n})`)!;
      const shown = (el: Element | null) => !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).display !== "none";
      return [1, 2].map((n) => {
        const el = one(n);
        return {
          text: Number(getComputedStyle(el.querySelector("[data-pdf-text-layer]")!).opacity),
          outline: shown(el.querySelector(".textglide-overlay path")),
          handles: [...el.querySelectorAll(".textglide-handles circle")].filter(shown).map((c) => {
            const b = c.getBoundingClientRect();
            return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
          }),
        };
      });
    });
  const pretend = (page: Page, version: 18 | 26) =>
    page.addInitScript((v) => {
      const real = CSS.supports.bind(CSS);
      CSS.supports = ((name: string, value?: string) => {
        if (name === "-webkit-touch-callout") return true;
        if (name === "anchor-name") return v >= 26;
        return value === undefined ? real(name) : real(name, value);
      }) as typeof CSS.supports;
    }, version);

  test("12a within a page the system's is faded, and ours comes with handles", async ({ page }) => {
    await pretend(page, 26);
    await open(page, "doc=two-column-paper&pages=1,2");
    expect((await look(page))[0]).toEqual({ text: 1, outline: false, handles: [] });
    await moveNativeSelection(page, "annotations", "interleaved arbitrarily");
    await expect.poll(async () => (await look(page))[0].outline).toBe(true);
    const [first, second] = await look(page);
    expect(first.text).toBeLessThan(0.05);
    // Below 0.01 WebKit takes the text for hidden, and shows neither the handles to grab nor the menu
    expect(first.text).toBeGreaterThan(0.01);
    const from = await at(page, 1, "annotations", "start");
    const to = await at(page, 1, "interleaved arbitrarily", "end");
    expect(first.handles).toHaveLength(2);
    expect(Math.abs(first.handles[0].x - from.x)).toBeLessThan(4);
    expect(from.y - first.handles[0].y).toBeGreaterThan(5);
    expect(Math.abs(first.handles[1].x - to.x)).toBeLessThan(4);
    expect(first.handles[1].y - to.y).toBeGreaterThan(5);
    expect(second).toEqual({ text: 1, outline: false, handles: [] });
    await page.evaluate(() => window.h.ctrl.clear());
    expect((await look(page))[0]).toEqual({ text: 1, outline: false, handles: [] });
  });

  for (const [name, version, to] of [
    ["across pages", 26, "Large textbooks"],
    ["before iOS 26", 18, "interleaved arbitrarily"],
  ] as const) {
    test(`12b ${name} the system's highlight is the only one`, async ({ page }) => {
      await pretend(page, version);
      await open(page, "doc=two-column-paper&pages=1,2");
      await moveNativeSelection(page, "annotations", to);
      await expect.poll(async () => (await selection(page))?.text ?? "").toContain("annotations");
      for (const one of await look(page)) expect(one).toEqual({ text: 1, outline: false, handles: [] });
      // iOS fills the box of everything else in the selection: a canvas or an empty layer paints the whole page blue
      const selectable = await page.evaluate(() => {
        const mode = (el: Element) => { const s = getComputedStyle(el); return s.userSelect || s.webkitUserSelect; };
        const all = (css: string) => [...new Set([...document.querySelectorAll(css)].map(mode))];
        return { canvas: all("[data-textglide-page] canvas"), text: all("[data-pdf-text-layer], [data-pdf-text-layer] span") };
      });
      expect(selectable.canvas).toEqual(["none"]);
      expect(selectable.text).not.toContain("none");
    });
  }

  /** What the page sees of a finger on a handle: the pointer, and iOS moving that end to whatever text it finds. */
  const finger = (page: Page, type: string, p: { x: number; y: number }) =>
    page.evaluate(
      ([kind, x, y]) => {
        const init = { bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", isPrimary: true, buttons: kind === "pointerup" ? 0 : 1, clientX: x, clientY: y };
        (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(new PointerEvent(kind, init));
      },
      [type, p.x, p.y] as const,
    );

  test("12d a handle over blank paper follows the finger, not the text that iOS finds there", async ({ page }) => {
    await pretend(page, 26);
    await open(page, "doc=two-column-paper&pages=1,2");
    await moveNativeSelection(page, "annotations", "annotations");
    await expect.poll(async () => (await look(page))[0].handles.length).toBe(2);
    const grip = (await look(page))[0].handles[1];
    const word = await at(page, 1, "annotations", "end");
    const last = await at(page, 1, "content stream.", "end");
    await finger(page, "pointerdown", grip);
    await moveNativeSelection(page, "annotations", "footnotes");
    await expect.poll(async () => norm((await selection(page))?.text)).toMatch(/footnotes$/);
    // Right of the end of a paragraph, the finger as far below it as it took the handle
    const blank = { x: last.x + 60, y: last.y + (grip.y - word.y) };
    await finger(page, "pointermove", blank);
    await expect.poll(async () => norm((await selection(page))?.text)).toMatch(/^annotations.*content stream\.$/);
    // Whatever iOS still finds meanwhile
    await moveNativeSelection(page, "annotations", "multi-column");
    await page.waitForTimeout(80);
    expect(norm((await selection(page))?.text)).toMatch(/content stream\.$/);
    // Corrected before the finger leaves: a change after that would take the menu of iOS away
    await expect.poll(() => page.evaluate(() => getSelection()!.toString())).toMatch(/content stream\.$/);
    await finger(page, "pointerup", blank);
    // Its last word on the drag can come after the finger is gone
    await moveNativeSelection(page, "annotations", "multi-column");
    await expect.poll(() => page.evaluate(() => getSelection()!.toString())).toMatch(/content stream\.$/);
    expect(norm((await selection(page))?.text)).toMatch(/^annotations.*content stream\.$/);
    expect((await events(page)).filter((e) => e.type === "complete").at(-1)?.text).toMatch(/content stream\.$/);
  });

  for (const [which, jump] of [
    ["end", "diverges"],
    ["start", "Crucially, requiring"],
  ] as const) {
    test(`12f the ${which} handle is followed as well when iOS throws it past the other one at first`, async ({ page }) => {
      await pretend(page, 26);
      await open(page, "doc=two-column-paper&pages=1,2");
      await moveNativeSelection(page, "annotations", "footnotes");
      await expect.poll(async () => (await look(page))[0].handles.length).toBe(2);
      const grip = (await look(page))[0].handles[which === "end" ? 1 : 0];
      const taken = which === "end" ? await at(page, 1, "footnotes", "end") : await at(page, 1, "annotations", "start");
      const last = await at(page, 1, "content stream.", "end");
      await finger(page, "pointerdown", grip);
      // Over blank paper iOS can find the first text of the page, or the last one. The end that is not dragged stays
      await page.evaluate(
        ([which, jump]) => {
          const native = getSelection()!;
          const { startContainer, startOffset, endContainer, endOffset } = native.getRangeAt(0);
          if (which === "end") native.collapse(startContainer, startOffset);
          else native.collapse(endContainer, endOffset);
          const span = [...document.querySelectorAll("[data-pdf-text-layer] span")].find((el) => !el.children.length && el.textContent!.includes(jump))!;
          native.extend(span.firstChild!, which === "end" ? 0 : 5);
        },
        [which, jump] as const,
      );
      await expect.poll(async () => norm((await selection(page))?.text)).not.toMatch(/^annotations, footnotes$/);
      const blank = { x: last.x + 60, y: last.y + (grip.y - taken.y) };
      await finger(page, "pointermove", blank);
      await expect.poll(async () => norm((await selection(page))?.text)).toMatch(which === "end" ? /^annotations.*content stream\.$/ : /^, and multi-column.*content stream\.$/);
      await finger(page, "pointerup", blank);
    });
  }

  test("12e a finger that did not take a handle leaves the selection to iOS", async ({ page }) => {
    await pretend(page, 26);
    await open(page, "doc=two-column-paper&pages=1,2");
    await moveNativeSelection(page, "annotations", "annotations");
    await expect.poll(async () => (await look(page))[0].handles.length).toBe(2);
    const far = await at(page, 1, "Crucially, requiring", "mid");
    await finger(page, "pointerdown", far);
    await moveNativeSelection(page, "annotations", "footnotes");
    await finger(page, "pointermove", { x: far.x, y: far.y + 80 });
    await page.waitForTimeout(80);
    expect(norm((await selection(page))?.text)).toMatch(/footnotes$/);
  });

  test("12c elsewhere nothing changes", async ({ page }) => {
    await open(page, "doc=two-column-paper&pages=1,2");
    await moveNativeSelection(page, "annotations", "interleaved arbitrarily");
    await expect.poll(async () => (await look(page))[0].outline).toBe(true);
    expect((await look(page))[0]).toEqual({ text: 1, outline: true, handles: [] });
  });
});
