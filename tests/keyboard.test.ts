import test from "node:test";
import assert from "node:assert/strict";
import { buildPageLayout, stepCaretByLine, type DocCaret, type PageLayout, type RawPositionedRun } from "../packages/core/src/index.ts";
import { resolveExtendKey, scrollDeltaToReveal, type ExtendKey, type KeyboardContext } from "../packages/core/src/keyboard.ts";

const CHAR = 0.01;
/** One run per line; every glyph is 0.01 wide, so column x = 0.1 + offset * 0.01. */
function page(num: number, lines: string[], extra: RawPositionedRun[] = []): PageLayout {
  const raw = lines.map((text, i) => ({
    itemIndex: i,
    text,
    rect: { x: 0.1, y: 0.1 + i * 0.024, width: text.length * CHAR, height: 0.018 },
  }));
  return buildPageLayout(num, [...raw, ...extra]);
}

function context(layouts: PageLayout[], isMac = true): KeyboardContext {
  const byPage = new Map(layouts.map((l) => [l.page, l]));
  return { isMac, getLayout: (p) => byPage.get(p) ?? null, getLive: () => null };
}

function at(layout: PageLayout, text: string, offset: number): DocCaret {
  const run = layout.runs.find((r) => r.text === text);
  assert.ok(run, `no run "${text}"`);
  return { page: layout.page, runIndex: run.runIndex, offset, itemIndex: run.itemIndex };
}

const key = (name: string, mods: Partial<ExtendKey> = {}): ExtendKey => ({
  key: name,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});

function press(ctx: KeyboardContext, focus: DocCaret, goalX: number | null, event: ExtendKey) {
  const result = resolveExtendKey(event, focus, goalX, ctx);
  assert.ok(result && result.kind === "caret", `${event.key} did not produce a caret`);
  return result;
}

const LONG_A = "The quick brown fox jumps over it";
const LONG_B = "Pack my box with five dozen jugs!";

test("Shift+Down keeps its column across a short line, and Shift+Up returns to the start", () => {
  const layout = page(1, [LONG_A, "short", LONG_B]);
  const ctx = context([layout]);
  const start = at(layout, LONG_A, 20);

  const one = press(ctx, start, null, key("ArrowDown"));
  assert.deepEqual(one.focus, at(layout, "short", 5));
  const two = press(ctx, one.focus, one.goalX, key("ArrowDown"));
  assert.deepEqual(two.focus, at(layout, LONG_B, 20));
  const back = press(ctx, two.focus, two.goalX, key("ArrowUp"));
  const home = press(ctx, back.focus, back.goalX, key("ArrowUp"));
  assert.deepEqual(home.focus, start);
});

test("a horizontal step drops the sticky column", () => {
  const layout = page(1, [LONG_A, "short", LONG_B]);
  const ctx = context([layout]);
  const down = press(ctx, at(layout, LONG_A, 20), null, key("ArrowDown"));
  const left = press(ctx, down.focus, down.goalX, key("ArrowLeft"));
  assert.equal(left.goalX, null);
  const next = press(ctx, left.focus, left.goalX, key("ArrowDown"));
  assert.deepEqual(next.focus, at(layout, LONG_B, 4));
});

test("vertical steps cross page boundaries, skip blank pages and stop at the document edge", () => {
  const p1 = page(1, [LONG_A]);
  const blank = buildPageLayout(2, []);
  const p3 = page(3, [LONG_B, "last"]);
  const ctx = context([p1, blank, p3]);

  const down = press(ctx, at(p1, LONG_A, 12), null, key("ArrowDown"));
  assert.deepEqual(down.focus, at(p3, LONG_B, 12));
  const up = press(ctx, down.focus, down.goalX, key("ArrowUp"));
  assert.deepEqual(up.focus, at(p1, LONG_A, 12));

  const bottom = press(ctx, at(p3, "last", 2), null, key("ArrowDown"));
  assert.deepEqual(bottom.focus, at(p3, "last", 4));
  assert.deepEqual(press(ctx, bottom.focus, bottom.goalX, key("ArrowDown")).focus, bottom.focus);
  assert.deepEqual(press(ctx, at(p1, LONG_A, 12), null, key("ArrowUp")).focus, at(p1, LONG_A, 0));
});

test("vertical steps never land on a background watermark line", () => {
  const layout = page(1, [LONG_A, LONG_B, "third line of body text"], [
    { itemIndex: 9, text: "CONFIDENTIAL", rect: { x: 0.05, y: 0.02, width: 0.8, height: 0.6 }, angle: 45 },
  ]);
  assert.ok(layout.runs.some((r) => r.isBackground), "fixture needs a background run");
  const ctx = context([layout]);
  let focus = at(layout, LONG_A, 3);
  let goalX: number | null = null;
  for (let i = 0; i < 5; i++) {
    const step = press(ctx, focus, goalX, key("ArrowDown"));
    ({ focus, goalX } = step);
    assert.equal(layout.runs[focus.runIndex].isBackground, false);
  }
  for (let i = 0; i < 6; i++) {
    const step = press(ctx, focus, goalX, key("ArrowUp"));
    ({ focus, goalX } = step);
    assert.equal(layout.runs[focus.runIndex].isBackground, false);
  }
  assert.deepEqual(focus, at(layout, LONG_A, 0));
});

test("Alt/Ctrl+Shift+Right lands on word ends, Left on word starts, across lines and pages", () => {
  const p1 = page(1, ["one two, three", "four"]);
  const p2 = page(2, ["five six"]);
  const ctx = context([p1, p2], false);

  const stops = (from: DocCaret, event: ExtendKey, count: number) => {
    const out: string[] = [];
    let focus = from;
    for (let i = 0; i < count; i++) {
      focus = press(ctx, focus, null, event).focus;
      const run = ctx.getLayout(focus.page)!.runs[focus.runIndex];
      out.push(`${run.text.slice(0, focus.offset)}|${run.text.slice(focus.offset)}`);
    }
    return out;
  };

  assert.deepEqual(stops(at(p1, "one two, three", 0), key("ArrowRight", { altKey: true }), 6), [
    "one| two, three",
    "one two|, three",
    "one two, three|",
    "four|",
    "five| six",
    "five six|",
  ]);
  assert.deepEqual(stops(at(p2, "five six", 8), key("ArrowLeft", { ctrlKey: true }), 6), [
    "five |six",
    "|five six",
    "|four",
    "one two, |three",
    "one |two, three",
    "|one two, three",
  ]);
});

test("a word split over several spans is one stop", () => {
  const layout = buildPageLayout(1, [
    { itemIndex: 0, text: "effi", rect: { x: 0.1, y: 0.1, width: 0.04, height: 0.018 } },
    { itemIndex: 1, text: "cient", rect: { x: 0.14, y: 0.1, width: 0.05, height: 0.018 } },
    { itemIndex: 2, text: "code", rect: { x: 0.2, y: 0.1, width: 0.04, height: 0.018 } },
  ]);
  const step = press(context([layout]), at(layout, "effi", 0), null, key("ArrowRight", { altKey: true }));
  assert.deepEqual(step.focus, at(layout, "cient", 5));
});

test("Cmd+Shift+Arrow maps to line and document edges on macOS only", () => {
  const layout = page(1, [LONG_A, LONG_B]);
  const mac = context([layout]);
  const focus = at(layout, LONG_A, 7);
  assert.deepEqual(press(mac, focus, null, key("ArrowRight", { metaKey: true })).focus, at(layout, LONG_A, LONG_A.length));
  assert.deepEqual(press(mac, focus, null, key("ArrowLeft", { metaKey: true })).focus, at(layout, LONG_A, 0));
  assert.deepEqual(resolveExtendKey(key("ArrowDown", { metaKey: true }), focus, null, mac), { kind: "document", edge: "end" });
  assert.deepEqual(resolveExtendKey(key("ArrowUp", { metaKey: true }), focus, null, mac), { kind: "document", edge: "start" });

  const other = context([layout], false);
  assert.equal(resolveExtendKey(key("ArrowRight", { metaKey: true }), focus, null, other), null);
  assert.deepEqual(resolveExtendKey(key("End", { ctrlKey: true }), focus, null, other), { kind: "document", edge: "end" });
  assert.deepEqual(press(other, focus, null, key("Home")).focus, at(layout, LONG_A, 0));
  assert.equal(resolveExtendKey(key("x"), focus, null, other), null);
});

test("single steps cross pages and stay put at the document edge", () => {
  const p1 = page(1, ["ab"]);
  const p2 = page(2, ["cd"]);
  const ctx = context([p1, p2]);
  assert.deepEqual(press(ctx, at(p1, "ab", 2), null, key("ArrowRight")).focus, at(p2, "cd", 0));
  assert.deepEqual(press(ctx, at(p2, "cd", 0), null, key("ArrowLeft")).focus, at(p1, "ab", 2));
  assert.deepEqual(press(ctx, at(p2, "cd", 2), null, key("ArrowRight")).focus, at(p2, "cd", 2));
});

test("stepCaretByLine keeps its original five-argument behaviour", () => {
  const layout = page(1, [LONG_A, LONG_B]);
  assert.deepEqual(stepCaretByLine(layout, at(layout, LONG_A, 9), 1), at(layout, LONG_B, 9));
  assert.equal(stepCaretByLine(layout, at(layout, LONG_B, 9), 1), null);
});

test("scrollDeltaToReveal moves by the smallest amount and centres oversized targets", () => {
  const port = { left: 0, top: 0, right: 100, bottom: 100 };
  assert.deepEqual(scrollDeltaToReveal({ left: 50, right: 50, top: 40, bottom: 50 }, port, 10), { dx: 0, dy: 0 });
  assert.deepEqual(scrollDeltaToReveal({ left: 50, right: 50, top: 95, bottom: 105 }, port, 10), { dx: 0, dy: 15 });
  assert.deepEqual(scrollDeltaToReveal({ left: -5, right: -5, top: -20, bottom: -10 }, port, 10), { dx: -15, dy: -30 });
  assert.deepEqual(scrollDeltaToReveal({ left: 50, right: 50, top: 0, bottom: 100 }, port, 10), { dx: 0, dy: 0 });
});
