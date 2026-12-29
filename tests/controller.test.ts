import test from "node:test";
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

// --- Minimal DOM: only what the controller and page measurement touch ---

type Box = { left: number; top: number; width: number; height: number };
type Listener = { type: string; fn: (event: any) => void; capture: boolean; once: boolean };

const rect = (b: Box) => ({ ...b, x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height });

class FakeTarget {
  listeners: Listener[] = [];
  addEventListener(type: string, fn: (event: any) => void, opts: any = {}) {
    const o = typeof opts === "boolean" ? { capture: opts } : opts;
    const entry = { type, fn, capture: Boolean(o.capture), once: Boolean(o.once) };
    this.listeners.push(entry);
    o.signal?.addEventListener("abort", () => (this.listeners = this.listeners.filter((l) => l !== entry)));
  }
  removeEventListener(type: string, fn: (event: any) => void, opts: any = {}) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts.capture);
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  fire(event: any, capture: boolean) {
    for (const l of [...this.listeners]) {
      if (l.type !== event.type || l.capture !== capture) continue;
      if (l.once) this.listeners = this.listeners.filter((x) => x !== l);
      l.fn(event);
    }
  }
}

class FakeNode extends FakeTarget {
  ownerDocument: any = null;
  parentNode: FakeElement | null = null;
  get isConnected(): boolean {
    for (let n: FakeNode | null = this; n; n = n.parentNode) if (n === this.ownerDocument?.body) return true;
    return false;
  }
  contains(other: FakeNode | null): boolean {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
}

class FakeText extends FakeNode {
  nodeType = 3;
  childNodes: FakeNode[] = [];
  data: string;
  box: () => Box;
  constructor(data: string, box: () => Box) {
    super();
    this.data = data;
    this.box = box;
  }
  get length() {
    return this.data.length;
  }
}

class FakeElement extends FakeNode {
  nodeType = 1;
  shadowRoot: { activeElement: FakeElement | null } | null = null;
  tagName: string;
  className: string;
  attrs = new Map<string, string>();
  childNodes: FakeNode[] = [];
  dataset: Record<string, string> = {};
  style = { getPropertyValue: () => "" };
  dir = "";
  tabIndex = -1;
  isContentEditable = false;
  box: () => Box = () => ({ left: 0, top: 0, width: 0, height: 0 });
  constructor(tag: string, className = "") {
    super();
    this.tagName = tag.toUpperCase();
    this.className = className;
  }
  get classList() {
    return { contains: (c: string) => this.className.split(" ").includes(c) };
  }
  get parentElement() {
    return this.parentNode;
  }
  getRootNode: () => unknown = () => this.ownerDocument;
  get firstElementChild() {
    return this.childNodes.find((c) => c instanceof FakeElement) ?? null;
  }
  get nextElementSibling() {
    const all = (this.parentNode?.childNodes ?? []).filter((c) => c instanceof FakeElement);
    return all[all.indexOf(this) + 1] ?? null;
  }
  append(...nodes: FakeNode[]) {
    for (const n of nodes) {
      n.parentNode = this;
      this.childNodes.push(n);
      const adopt = (x: FakeNode) => {
        x.ownerDocument = this.ownerDocument;
        if (x instanceof FakeElement) x.childNodes.forEach(adopt);
      };
      adopt(n);
    }
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
    this.parentNode = null;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  querySelector() {
    return null;
  }
  matches(selector: string): boolean {
    return selector.split(",").some((part) => {
      const compound = part.trim().split(/\s+/);
      const last = compound.pop()!;
      const attr = /^\[(\w+)(?:=(\w+))?\]$/.exec(last);
      const self = attr
        ? this.attrs.has(attr[1]) && (!attr[2] || this.attrs.get(attr[1]) === attr[2])
        : last.startsWith(".")
          ? this.classList.contains(last.slice(1))
          : this.tagName === last.toUpperCase();
      return self && (!compound.length || Boolean(this.parentNode?.closest(compound.join(" "))));
    });
  }
  closest(selector: string): FakeElement | null {
    for (let n: FakeElement | null = this; n; n = n.parentNode) if (n.matches(selector)) return n;
    return null;
  }
  getBoundingClientRect() {
    return rect(this.box());
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
}

class FakeRange {
  node: FakeText | null = null;
  start = 0;
  end = 0;
  setStart(node: FakeText, offset: number) {
    if (offset > node.length) throw new Error("IndexSizeError");
    this.node = node;
    this.start = offset;
  }
  setEnd(node: FakeText, offset: number) {
    if (offset > node.length) throw new Error("IndexSizeError");
    this.end = offset;
  }
  getBoundingClientRect() {
    const b = this.node!.box();
    const w = b.width / this.node!.length;
    return rect({ ...b, left: b.left + this.start * w, width: (this.end - this.start) * w });
  }
  getClientRects() {
    return [this.getBoundingClientRect()];
  }
}

let clock = 1000;
performance.now = () => clock;
Object.assign(globalThis, {
  Node: FakeNode,
  Element: FakeElement,
  HTMLElement: FakeElement,
  Text: FakeText,
  NodeFilter: { SHOW_TEXT: 4 },
});

const { createPdfSelection, buildPageLayout, resolveCaretOnPage } = await import("../packages/core/src/index.ts");
const { stepEdgeAutoscroll } = await import("../packages/core/src/autoscroll.ts");
type Options = Parameters<typeof createPdfSelection>[0];

// --- Harness ---

const PAGE = { width: 600, height: 800, gap: 20 };
type Line = { text: string; x: number; y: number; width?: number };

function createHarness(options: Partial<Options> = {}, setup: { maxScroll?: number; viewport?: number } = {}) {
  const viewport = setup.viewport ?? 800;
  const maxScroll = setup.maxScroll ?? 100_000;
  const doc = new FakeTarget() as any;
  const view = new FakeTarget() as any;
  doc.defaultView = view;
  doc.body = new FakeElement("body");
  doc.body.ownerDocument = doc;
  doc.activeElement = doc.body;
  doc.createRange = () => new FakeRange();
  doc.createTreeWalker = (root: FakeElement) => {
    const texts: FakeText[] = [];
    const visit = (n: FakeNode) => {
      if (n instanceof FakeText) texts.push(n);
      else if (n instanceof FakeElement) n.childNodes.forEach(visit);
    };
    visit(root);
    return { nextNode: () => texts.shift() ?? null };
  };

  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextId = 1;
  let frames = new Map<number, (ts: number) => void>();
  const observers = new Set<any>();
  Object.assign(view, {
    navigator: { platform: "MacIntel" },
    innerWidth: PAGE.width,
    innerHeight: viewport,
    setTimeout: (fn: () => void, ms: number) => (timers.set(nextId, { at: clock + ms, fn }), nextId++),
    clearTimeout: (id: number) => timers.delete(id),
    requestAnimationFrame: (fn: (ts: number) => void) => (frames.set(nextId, fn), nextId++),
    cancelAnimationFrame: (id: number) => frames.delete(id),
    ResizeObserver: class {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        observers.add(this);
      }
      disconnect() {
        observers.delete(this);
      }
    },
  });

  const scroller = new FakeElement("div", "scroller") as any;
  doc.body.append(scroller);
  scroller.box = () => ({ left: 0, top: 0, width: PAGE.width, height: viewport });
  Object.assign(scroller, { clientWidth: PAGE.width, clientHeight: viewport, scrollHeight: maxScroll + viewport, scrollLeft: 0 });
  let scrollTop = 0;
  Object.defineProperty(scroller, "scrollTop", {
    get: () => scrollTop,
    // Browsers snap to device pixels; this models a 1x display
    set: (v: number) => (scrollTop = Math.max(0, Math.min(maxScroll, Math.round(v)))),
  });
  const captures: number[] = [];
  scroller.setPointerCapture = (id: number) => captures.push(id);
  scroller.releasePointerCapture = () => {};

  const native = {
    anchorNode: null as FakeNode | null,
    anchorOffset: 0,
    focusNode: null as FakeNode | null,
    focusOffset: 0,
    writes: 0,
    get rangeCount() {
      return this.anchorNode ? 1 : 0;
    },
    get isCollapsed() {
      return this.anchorNode === this.focusNode && this.anchorOffset === this.focusOffset;
    },
    getRangeAt() {
      const order: FakeNode[] = [];
      const visit = (n: FakeNode) => {
        order.push(n);
        if (n instanceof FakeElement) n.childNodes.forEach(visit);
      };
      visit(doc.body);
      // A place in an element is in front of the child it counts to
      const place = (node: FakeNode, offset: number) => {
        const child = node instanceof FakeElement ? node.childNodes[offset] : undefined;
        if (child) return order.indexOf(child) - 0.5;
        const inside = order.filter((n) => node.contains(n));
        return order.indexOf(node instanceof FakeElement ? inside[inside.length - 1] : node);
      };
      const a = place(this.anchorNode!, this.anchorOffset);
      const f = place(this.focusNode!, this.focusOffset);
      const forward = a < f || (a === f && this.anchorOffset <= this.focusOffset);
      const [s, so, e, eo] = forward
        ? [this.anchorNode, this.anchorOffset, this.focusNode, this.focusOffset]
        : [this.focusNode, this.focusOffset, this.anchorNode, this.anchorOffset];
      return { startContainer: s, startOffset: so, endContainer: e, endOffset: eo, commonAncestorContainer: s };
    },
    setBaseAndExtent(a: FakeNode, ao: number, f: FakeNode, fo: number) {
      this.writes++;
      Object.assign(this, { anchorNode: a, anchorOffset: ao, focusNode: f, focusOffset: fo });
    },
    removeAllRanges() {
      Object.assign(this, { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 });
    },
    /** Text by text, which is enough here: an end within a text takes all of it. */
    toString() {
      if (!this.anchorNode || !this.focusNode) return "";
      const read = (n: FakeNode): string => (n instanceof FakeText ? n.data : n instanceof FakeElement ? n.childNodes.map(read).join("") : "");
      const { anchorNode: a, focusNode: f } = this;
      if (a instanceof FakeElement && a === f) return a.childNodes.slice(this.anchorOffset, this.focusOffset).map(read).join("");
      const texts: FakeText[] = [];
      const visit = (n: FakeNode) => {
        if (n instanceof FakeText) texts.push(n);
        if (n instanceof FakeElement) n.childNodes.forEach(visit);
      };
      visit(doc.body);
      const { startContainer: s, endContainer: e } = this.getRangeAt();
      const [from, to] = [s, e].map((n) => (n instanceof FakeText ? texts.indexOf(n) : -1));
      return from < 0 || to < 0 ? `${read(a)}${read(f)}` : texts.slice(from, to + 1).map(read).join("");
    },
  };
  doc.getSelection = () => native;

  const dispatch = (target: FakeTarget, type: string, init: Record<string, unknown> = {}) => {
    const path: FakeTarget[] = [];
    if (target instanceof FakeNode) for (let n: FakeNode | null = target; n; n = n.parentNode) path.push(n);
    if (target !== view) path.push(doc);
    path.push(view);
    const event: any = {
      type,
      target,
      defaultPrevented: false,
      stopped: false,
      preventDefault: () => (event.defaultPrevented = true),
      stopPropagation: () => (event.stopped = true),
      ...init,
    };
    for (const n of [...path].reverse()) if (!event.stopped) n.fire(event, true);
    for (const n of path) if (!event.stopped) n.fire(event, false);
    return event;
  };

  const log = { change: [] as any[], complete: [] as any[] };
  const selection = createPdfSelection({
    scroller,
    renderOverlay: false,
    probeVectorInk: false,
    onChange: (s) => log.change.push(s),
    onComplete: (s) => log.complete.push(s),
    ...options,
  });

  /** Lines are DOM children in array order; the layout decides reading order. */
  const addPage = (num: number, lines: Line[], { hidden = false, canvas = null as any } = {}) => {
    const state = { hidden };
    const pageElement = new FakeElement("div", "page");
    const textLayer = new FakeElement("div", "textLayer");
    const box = () => ({
      left: 0,
      top: (num - 1) * (PAGE.height + PAGE.gap) - scrollTop,
      width: state.hidden ? 0 : PAGE.width,
      height: state.hidden ? 0 : PAGE.height,
    });
    pageElement.box = box;
    textLayer.box = box;
    const nodes = new Map<string, FakeText>();
    for (const line of lines) {
      const lineBox = () => ({
        left: line.x,
        top: box().top + line.y,
        width: line.width ?? line.text.length * 6,
        height: 14,
      });
      const span = new FakeElement("span");
      span.box = lineBox;
      const text = new FakeText(line.text, lineBox);
      span.append(text);
      textLayer.append(span);
      nodes.set(line.text, text);
    }
    pageElement.append(textLayer);
    scroller.append(pageElement);
    const register = () =>
      selection.registerPage({ page: num, pageElement: pageElement as any, textLayer: textLayer as any, canvas });
    return { pageElement, textLayer, nodes, state, register, dispose: register() };
  };

  const pointer = (type: string, target: FakeTarget, x: number, y: number, init: Record<string, unknown> = {}) =>
    dispatch(target, type, {
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
      offsetX: 0,
      offsetY: 0,
      shiftKey: false,
      timeStamp: clock,
      ...init,
    });

  return {
    doc,
    view,
    scroller,
    native,
    captures,
    selection,
    log,
    observers,
    dispatch,
    pointer,
    addPage,
    key: (key: string, mods: Record<string, boolean> = {}) =>
      dispatch(scroller, "keydown", { key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods }),
    /** How many timers are waiting. */
    waiting: () => timers.size,
    advance: (ms: number) => {
      clock += ms;
      for (const [id, t] of [...timers]) if (t.at <= clock && timers.delete(id)) t.fn();
    },
    frame: () => {
      const due = frames;
      frames = new Map();
      clock += 16.667;
      for (const fn of due.values()) fn(clock);
      return due.size;
    },
    drag(target: FakeTarget, from: [number, number], to: [number, number]) {
      this.pointer("pointerdown", target, ...from);
      this.pointer("pointermove", target, ...to);
      this.frame();
      this.pointer("pointerup", target, ...to);
    },
    /** The caret `offset` characters into the run whose text is `text`. */
    caret(page: number, text: string, offset: number) {
      const run = selection.getPageLayout(page)!.runs.find((r) => r.text === text)!;
      return { page, runIndex: run.runIndex, offset, itemIndex: run.itemIndex };
    },
    destroy: () => selection.destroy(),
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const body = (tag: string, count = 6): Line[] =>
  Array.from({ length: count }, (_, i) => ({ text: `${tag} body text line number ${i}`, x: 60, y: 60 + i * 20 }));

// --- 1. Links and pointer capture ---

test("a plain press never captures the pointer, so links keep their click", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const link = new FakeElement("a");
  p.pageElement.append(link);
  h.pointer("pointerdown", link, 80, 67);
  h.pointer("pointermove", link, 81, 68);
  h.pointer("pointerup", link, 81, 68);
  assert.deepEqual(h.captures, []);
  assert.equal(h.dispatch(link, "click").defaultPrevented, false);
  h.destroy();
});

test("a drag captures once and suppresses exactly one click when it began on a link", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const link = new FakeElement("a");
  p.pageElement.append(link);
  let navigated = 0;
  link.addEventListener("click", () => navigated++);

  h.pointer("pointerdown", link, 80, 67);
  h.pointer("pointermove", link, 120, 67);
  h.pointer("pointermove", link, 160, 67);
  h.frame();
  h.pointer("pointerup", link, 160, 67);
  assert.deepEqual(h.captures, [1]);
  assert.ok(h.selection.getSelection());
  assert.equal(h.dispatch(link, "click").defaultPrevented, true);
  assert.equal(navigated, 0);
  h.dispatch(link, "click");
  assert.equal(navigated, 1);

  // No click followed this drag: the suppressor must not outlive the task
  h.drag(link, [80, 67], [160, 67]);
  h.advance(0);
  h.dispatch(link, "click");
  assert.equal(navigated, 2);

  h.drag(p.textLayer, [80, 87], [160, 87]);
  assert.equal(h.dispatch(p.textLayer, "click").defaultPrevented, false);
  h.destroy();
});

test("editor layers, labels, summaries and role=button are left alone", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const roleButton = new FakeElement("div");
  roleButton.setAttribute("role", "button");
  const editor = new FakeElement("div", "annotationEditorLayer");
  const inEditor = new FakeElement("div");
  editor.append(inEditor);
  for (const el of [roleButton, editor, new FakeElement("label"), new FakeElement("summary")]) p.pageElement.append(el);
  for (const el of [...p.pageElement.childNodes.slice(1), inEditor]) {
    assert.equal(h.pointer("pointerdown", el, 80, 67).defaultPrevented, false);
  }
  h.destroy();
});

// --- 2. Touch ---

test("a tap dismisses the selection; a scroll, a long press and a cancelled touch do not", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const select = () => h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 2", 6));
  const touch = { pointerType: "touch", pointerId: 7 };

  select();
  h.pointer("pointerdown", p.textLayer, 100, 300, touch);
  h.pointer("pointerup", p.textLayer, 100, 340, touch);
  assert.ok(h.selection.getSelection(), "moved");

  h.pointer("pointerdown", p.textLayer, 100, 300, touch);
  h.advance(600);
  h.pointer("pointerup", p.textLayer, 100, 300, touch);
  assert.ok(h.selection.getSelection(), "long press");

  h.pointer("pointerdown", p.textLayer, 100, 300, touch);
  h.pointer("pointercancel", p.textLayer, 100, 300, touch);
  h.pointer("pointerup", p.textLayer, 100, 300, touch);
  assert.ok(h.selection.getSelection(), "cancelled");

  h.log.complete.length = 0;
  h.pointer("pointerdown", p.textLayer, 100, 300, touch);
  h.advance(80);
  h.pointer("pointerup", p.textLayer, 102, 301, touch);
  assert.equal(h.selection.getSelection(), null);
  assert.deepEqual(h.log.complete, [null]);
  assert.equal(h.native.rangeCount, 0);
  h.destroy();
});

test("touch handles complete once, 300ms after the last selectionchange", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const node = (i: number) => p.nodes.get(`a body text line number ${i}`)!;
  h.native.setBaseAndExtent(node(0), 2, node(1), 4);
  h.dispatch(h.doc, "selectionchange");
  h.advance(200);
  h.native.setBaseAndExtent(node(0), 2, node(2), 4);
  h.dispatch(h.doc, "selectionchange");
  assert.equal(h.log.change.length, 2);
  h.advance(299);
  assert.equal(h.log.complete.length, 0);
  h.advance(1);
  assert.equal(h.log.complete.length, 1);
  assert.equal(h.log.complete[0].focus.offset, 4);
  h.advance(1000);
  assert.equal(h.log.complete.length, 1);

  h.native.setBaseAndExtent(node(0), 2, node(3), 4);
  h.dispatch(h.doc, "selectionchange");
  h.selection.clear();
  h.advance(1000);
  assert.deepEqual(h.log.complete.slice(1), [null]);

  h.native.setBaseAndExtent(node(0), 2, node(3), 4);
  h.dispatch(h.doc, "selectionchange");
  h.destroy();
  h.advance(1000);
  assert.equal(h.log.complete.length, 2);
});

test("a handle that the system puts behind a line break still moves its end of the selection", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const line = (i: number) => `a body text line number ${i}`;
  const node = (i: number) => p.nodes.get(line(i))!;
  h.native.setBaseAndExtent(node(0), 2, node(1), 4);
  h.dispatch(h.doc, "selectionchange");
  // Safari on iOS ends it behind the third line, which is a place in the text layer and in no text
  h.native.setBaseAndExtent(node(0), 2, p.textLayer, 3);
  h.dispatch(h.doc, "selectionchange");
  assert.deepEqual(h.selection.getSelection()!.start, h.caret(1, line(0), 2));
  assert.deepEqual(h.selection.getSelection()!.end, h.caret(1, line(2), line(2).length));
  // The upper handle, in front of the second line
  h.native.setBaseAndExtent(p.textLayer, 1, node(3), 4);
  h.dispatch(h.doc, "selectionchange");
  assert.deepEqual(h.selection.getSelection()!.start, h.caret(1, line(1), 0));
  assert.deepEqual(h.selection.getSelection()!.end, h.caret(1, line(3), 4));
  h.destroy();
});

test("a handle that the system puts into a space moves its end of the selection, for PDF.js has spaces in spans of their own", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const line = (i: number) => `a body text line number ${i}`;
  const node = (i: number) => p.nodes.get(line(i))!;
  const space = (after: number) => {
    const span = new FakeElement("span");
    const text = new FakeText(" ", node(after).box);
    span.append(text);
    p.textLayer.childNodes.splice(p.textLayer.childNodes.indexOf(node(after).parentNode as FakeElement) + 1, 0, span);
    span.parentNode = p.textLayer;
    return text;
  };
  const [first, second, fourth] = [space(0), space(1), space(3)];
  // What a long press on the gap behind the second line gives on an iPhone, with nothing selected before
  h.native.setBaseAndExtent(node(0), 0, second, 1);
  h.dispatch(h.doc, "selectionchange");
  assert.deepEqual(h.selection.getSelection()?.start, h.caret(1, line(0), 0));
  assert.deepEqual(h.selection.getSelection()?.end, h.caret(1, line(1), line(1).length));
  // Both ends, and backwards
  h.native.setBaseAndExtent(fourth, 1, first, 0);
  h.dispatch(h.doc, "selectionchange");
  assert.deepEqual(h.selection.getSelection()?.start, h.caret(1, line(1), 0));
  assert.deepEqual(h.selection.getSelection()?.end, h.caret(1, line(3), line(3).length));
  // Nothing but the space
  h.native.setBaseAndExtent(second, 0, second, 1);
  h.dispatch(h.doc, "selectionchange");
  assert.notEqual(h.selection.getSelection()?.text, "");
  h.destroy();
});

// --- 3. selectionchange reconciliation ---

const COLUMNS: Line[] = Array.from({ length: 5 }, (_, i) => [
  { text: `left column row ${i} words`, x: 40, y: 60 + i * 20, width: 230 },
  { text: `right column row ${i} words`, x: 330, y: 60 + i * 20, width: 230 },
]).flat();

test("our own native sync never rebuilds, re-emits or flips when DOM order differs from reading order", () => {
  const h = createHarness();
  h.addPage(1, COLUMNS);
  // Left row 4 follows right row 0 in the DOM but precedes it in reading order
  const anchor = h.caret(1, "left column row 4 words", 3);
  const focus = h.caret(1, "right column row 0 words", 5);
  h.selection.setSelection(anchor, focus);
  const before = h.selection.getSelection();
  h.dispatch(h.doc, "selectionchange");
  assert.equal(h.selection.getSelection(), before);
  assert.equal(h.log.change.length, 1);

  h.selection.setSelection(focus, anchor);
  h.dispatch(h.doc, "selectionchange");
  assert.deepEqual(h.selection.getSelection()!.anchor, focus);
  assert.equal(h.log.change.length, 2);
  h.advance(1000);
  assert.equal(h.log.complete.length, 2);
  h.destroy();
});

test("word granularity survives our own native sync", () => {
  const h = createHarness();
  const p = h.addPage(1, COLUMNS);
  for (let i = 0; i < 2; i++) {
    h.pointer("pointerdown", p.textLayer, 60, 67);
    h.pointer("pointerup", p.textLayer, 60, 67);
  }
  h.dispatch(h.doc, "selectionchange");
  assert.equal(h.selection.getSelection()!.granularity, "word");
  h.destroy();
});

test("a selection whose first page was unmounted is not truncated by its own sync", () => {
  const h = createHarness();
  const p1 = h.addPage(1, body("a"));
  h.addPage(2, body("b"));
  const anchor = h.caret(1, "a body text line number 1", 2);
  p1.dispose();
  h.selection.setSelection(anchor, h.caret(2, "b body text line number 1", 4));
  h.dispatch(h.doc, "selectionchange");
  assert.deepEqual(h.selection.getSelection()!.start, anchor);
  h.destroy();
});

// --- 4. Page mounts ---

test("mounting a page rebuilds the selection only when the page is inside its range", () => {
  const h = createHarness();
  h.addPage(1, body("a"));
  h.addPage(3, body("c"));
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(3, "c body text line number 0", 5));
  h.log.change.length = 0;
  h.addPage(4, body("d"));
  h.addPage(5, body("e"));
  assert.equal(h.log.change.length, 0);
  h.addPage(2, body("b"));
  assert.equal(h.log.change.length, 1);
  assert.match(h.selection.getSelection()!.text, /b body text line number 5/);
  h.destroy();
});

// --- 5. Autoscroll ---

test("autoscroll keeps moving at sub-pixel velocity and stops at the scroll limit", () => {
  const h = createHarness({}, { maxScroll: 12, viewport: 400 });
  const p = h.addPage(1, body("a", 30));
  h.pointer("pointerdown", p.textLayer, 80, 67);
  // 5px into the 20px edge zone is about 0.09px per frame
  h.pointer("pointermove", p.textLayer, 80, 385);
  let frames = 0;
  while (h.frame() && frames < 2000) frames++;
  assert.equal(h.scroller.scrollTop, 12);
  assert.ok(frames > 60 && frames < 400, `${frames} frames`);
  h.destroy();
});

test("autoscroll reports no movement outside the edge zone and at a limit", () => {
  const h = createHarness({}, { maxScroll: 0, viewport: 400 });
  const remainder = { x: 0, y: 0 };
  assert.equal(stepEdgeAutoscroll(h.scroller, h.view, { x: 80, y: 200 }, 16.7, undefined, 20, remainder), false);
  assert.equal(stepEdgeAutoscroll(h.scroller, h.view, { x: 80, y: 700 }, 16.7, undefined, 20, remainder), false);
  h.destroy();
});

// --- 6. Keyboard wiring ---

test("Shift+Down keeps the column between presses and scrolls the caret into view", () => {
  const h = createHarness({}, { viewport: 200 });
  const p = h.addPage(1, [
    { text: "a first line that is quite long", x: 60, y: 100 },
    { text: "short", x: 60, y: 120 },
    { text: "a third line that is quite long", x: 60, y: 140 },
    { text: "a fourth line that is quite long", x: 60, y: 160 },
    { text: "a fifth line that is quite long", x: 60, y: 180 },
  ]);
  h.pointer("pointerdown", p.textLayer, 60 + 6 * 20, 107);
  h.pointer("pointerup", p.textLayer, 60 + 6 * 20, 107);
  for (let i = 0; i < 2; i++) assert.equal(h.key("ArrowDown", { shiftKey: true }).defaultPrevented, true);
  assert.deepEqual(h.selection.getSelection()!.focus, h.caret(1, "a third line that is quite long", 20));
  assert.equal(h.scroller.scrollTop, 0);
  for (let i = 0; i < 2; i++) h.key("ArrowDown", { shiftKey: true });
  // Fifth line ends at y=194; 24px of margin in a 200px viewport
  assert.equal(h.scroller.scrollTop, 18);
  h.destroy();
});

// --- 7. Vector ink cache ---

/** A page of six lines with a bracket just left of the first, whose canvas stays blank until `painted` is set. */
const paintedLate = () => {
  const W = PAGE.width;
  const page = { painted: false, reads: 0 };
  (globalThis as any).OffscreenCanvas = class {
    getContext() {
      return {
        drawImage() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          page.reads++;
          const data = new Uint8ClampedArray(w * h * 4).fill(255);
          if (page.painted) {
            const ink = (x0: number, x1: number, y0: number, y1: number) => {
              for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3);
            };
            for (let i = 0; i < 6; i++) for (let x = 62; x < 200; x += 6) ink(x, x + 2, 62 + i * 20, 72 + i * 20);
            // Bracket stroke just left of the text
            ink(52, 54, 58, 78);
          }
          return { data };
        },
      };
    }
  };
  return page;
};

test("a provisional ink mask is probed again and a settled one is reused", () => {
  const W = PAGE.width;
  const page = paintedLate();
  const h = createHarness({ probeVectorInk: true });
  h.addPage(1, body("a"), { canvas: { width: W, height: PAGE.height } });
  const select = () => {
    h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 9));
    return Math.min(...h.selection.getSelection()!.pages[0].rects.map((r) => r.x)) * W;
  };
  assert.ok(Math.abs(select() - 60) < 1, "blank canvas adds nothing");
  page.painted = true;
  h.advance(3000);
  assert.ok(select() < 55, "bracket found after the page finished painting");
  const settled = page.reads;
  h.advance(3000);
  select();
  assert.equal(page.reads, settled);
  h.destroy();
  delete (globalThis as any).OffscreenCanvas;
});

test("the highlight grows once the page is painted, with nothing moving any more", () => {
  for (const after of [50, 1500, 10_000, 60_000]) {
    const page = paintedLate();
    let changes = 0;
    const h = createHarness({ probeVectorInk: true, onChange: () => void changes++ });
    h.addPage(1, body("a"), { canvas: { width: PAGE.width, height: PAGE.height } });
    h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 9));
    const left = () => Math.min(...h.selection.getSelection()!.pages[0].rects.map((r) => r.x)) * PAGE.width;
    const text = h.selection.getSelection()!.text;
    const pass = (ms: number) => {
      for (let t = 0; t < ms; t += 10) h.advance(10);
    };
    pass(after);
    assert.ok(Math.abs(left() - 60) < 1, "a blank canvas adds nothing");
    assert.equal(changes, 1, "and nothing is told as long as it stays the same");
    page.painted = true;
    pass(after + 500);
    assert.ok(left() < 55, `painted after ${after} ms`);
    assert.equal(changes, 2, "whoever draws the rects is told once");
    assert.equal(h.selection.getSelection()!.text, text);
    const { reads } = page;
    h.advance(600_000);
    assert.equal(page.reads, reads, "a finished page is not read again");
    h.destroy();
  }
  delete (globalThis as any).OffscreenCanvas;
});

test("no timer goes on for a page on its side, whose highlight is never widened", () => {
  const page = paintedLate();
  const h = createHarness({ probeVectorInk: true });
  const p = h.addPage(1, body("a"), { canvas: { width: PAGE.width, height: PAGE.height } });
  p.textLayer.dataset.mainRotation = "90";
  p.register();
  h.drag(p.textLayer, [80, 67], [110, 87]);
  assert.ok(h.selection.getSelection());
  assert.equal(page.reads, 1, "the press reads the page");
  for (let t = 0; t < 1000; t += 10) h.advance(10);
  assert.equal(h.waiting(), 0);
  h.destroy();
  delete (globalThis as any).OffscreenCanvas;
});

test("a page without ink is read ever more rarely, and not at all without a selection", () => {
  const page = paintedLate();
  const h = createHarness({ probeVectorInk: true });
  h.addPage(1, body("a"), { canvas: { width: PAGE.width, height: PAGE.height } });
  const select = () => h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 9));
  select();
  for (let i = 0; i < 3600; i++) h.advance(1000);
  assert.ok(page.reads > 8 && page.reads <= 16, `${page.reads} readbacks in an hour`);
  h.destroy();
  for (const stop of ["clear", "reset", "destroy"] as const) {
    const h = createHarness({ probeVectorInk: true });
    h.addPage(1, body("a"), { canvas: { width: PAGE.width, height: PAGE.height } });
    for (let end = 2; end < 20; end++) {
      h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", end));
    }
    assert.equal(h.waiting(), 1, "one timer, however often the selection changes");
    h.selection[stop]();
    assert.equal(h.waiting(), 0, `none after ${stop}()`);
    const { reads } = page;
    h.advance(600_000);
    assert.equal(page.reads, reads);
    h.destroy();
  }
  delete (globalThis as any).OffscreenCanvas;
});

// --- 8. Hidden pages ---

test("a page registered while hidden mounts once it gains a size", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"), { hidden: true });
  assert.equal(h.selection.getPageLayout(1), null);
  for (const o of [...h.observers]) o.cb();
  assert.equal(h.selection.getPageLayout(1), null);
  p.state.hidden = false;
  for (const o of [...h.observers]) o.cb();
  assert.equal(h.selection.getPageLayout(1)!.runs.length, 6);
  assert.equal(h.observers.size, 0);
  p.dispose();
  p.textLayer.remove();
  assert.equal(h.pointer("pointerdown", p.pageElement, 80, 67).defaultPrevented, false, "disposer unmounts it");
  h.destroy();
});

test("disposing, unregistering, re-registering and destroying cancel a pending mount", () => {
  const h = createHarness();
  const cancels: Array<(p: ReturnType<typeof h.addPage>) => void> = [
    (p) => p.dispose(),
    () => h.selection.unregisterPage(1),
    () => h.destroy(),
  ];
  for (const cancel of cancels) {
    const p = h.addPage(1, body("a"), { hidden: true });
    const stale = [...h.observers];
    assert.equal(stale.length, 1);
    p.register();
    assert.equal(h.observers.size, 1, "re-registering replaces the observer");
    cancel(p);
    if (cancel === cancels[0]) h.selection.unregisterPage(1);
    assert.equal(h.observers.size, 0);
    p.state.hidden = false;
    for (const o of stale) o.cb();
    assert.equal(h.selection.getPageLayout(1), null);
  }
});

// --- 9. Detached DOM ---

test("a held selection does not retain the DOM of an unmounted page", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const h = createHarness();
  const mount = () => {
    const p = h.addPage(1, body("a"));
    h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 3", 5));
    p.dispose();
    p.pageElement.remove();
    h.native.removeAllRanges();
    return new WeakRef(p.pageElement);
  };
  const ref = mount();
  const held = h.selection.getSelection()!;
  for (let i = 0; i < 10 && ref.deref(); i++) {
    await settle();
    gc();
  }
  assert.equal(ref.deref(), undefined);
  assert.ok(held.pages[0].rects.length > 0);
  h.destroy();
});

// --- 10. pageCount ---

const headless = (page: number, text = `page ${page} text`) =>
  buildPageLayout(page, text ? [{ itemIndex: 0, text, rect: { x: 0.1, y: 0.1, width: 0.5, height: 0.02 } }] : []);

test("select all covers the whole document when pageCount and loadPageLayout are set", async () => {
  let active = 0;
  let peak = 0;
  const loads: number[] = [];
  const h = createHarness({
    pageCount: 30,
    loadPageLayout: async (page) => {
      loads.push(page);
      peak = Math.max(peak, ++active);
      await settle();
      active--;
      // The first and last pages are scans without text
      return headless(page, page === 1 || page === 30 ? "" : undefined);
    },
  });
  h.addPage(5, body("e"));
  h.selection.selectAll();
  assert.equal(h.selection.getSelection()!.start.page, 5, "known pages are selected at once");
  assert.equal(h.log.complete.length, 0);
  while (h.selection.getSelection()!.incompletePages.length || !h.log.complete.length) await settle();
  const sel = h.selection.getSelection()!;
  assert.deepEqual([sel.start.page, sel.end.page], [2, 29]);
  assert.equal(h.log.complete.length, 1);
  assert.match(sel.text, /page 2 text[\s\S]*e body text line number 0[\s\S]*page 29 text/);
  assert.equal(new Set(loads).size, loads.length, "no page is loaded twice");
  assert.ok(peak <= 4, `${peak} parallel loads`);
  h.destroy();
});

test("select all without pageCount stays on visited pages and completes synchronously", () => {
  const loads: number[] = [];
  const h = createHarness({ loadPageLayout: async (page) => (loads.push(page), headless(page)) });
  h.addPage(2, body("b"));
  h.addPage(3, body("c"));
  h.selection.selectAll();
  const sel = h.selection.getSelection()!;
  assert.deepEqual([sel.start.page, sel.end.page], [2, 3]);
  assert.equal(h.log.complete.length, 1);
  assert.deepEqual(loads, []);
  h.destroy();
});

test("a later change cancels a pending select all, and a failed load falls back to known pages", async () => {
  const h = createHarness({ pageCount: 9, loadPageLayout: async (page) => (await settle(), headless(page)) });
  h.addPage(5, body("e"));
  h.selection.selectAll();
  h.selection.clear();
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(h.selection.getSelection(), null);
  h.destroy();

  const failing = createHarness({ pageCount: 9, loadPageLayout: () => Promise.reject(new Error("offline")) });
  failing.addPage(5, body("e"));
  failing.selection.selectAll();
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(failing.selection.getSelection()!.start.page, 5);
  assert.equal(failing.log.complete.length, 1);
  failing.destroy();
});

test("Cmd+Shift+Down extends to the last page of the document", async () => {
  const h = createHarness({ pageCount: 3, loadPageLayout: async (page) => headless(page) });
  const p = h.addPage(1, body("a"));
  h.pointer("pointerdown", p.textLayer, 60, 87);
  h.pointer("pointerup", p.textLayer, 60, 87);
  h.key("ArrowDown", { shiftKey: true, metaKey: true });
  for (let i = 0; i < 5; i++) await settle();
  const sel = h.selection.getSelection()!;
  assert.deepEqual(sel.anchor, h.caret(1, "a body text line number 1", 0));
  assert.equal(sel.focus.page, 3);
  assert.match(sel.text, /page 2 text/);
  assert.equal(h.scroller.scrollTop, 100_000);
  h.destroy();
});

// --- A. Copy inside the stock PDF.js viewer ---

function copyAt(h: ReturnType<typeof createHarness>, target: FakeTarget) {
  const data = new Map<string, string>();
  const event = h.dispatch(target, "copy", { clipboardData: { setData: (t: string, v: string) => data.set(t, v) } });
  return { event, text: data.get("text/plain") };
}

test("copy beats a text layer handler that overwrites the clipboard", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  // Same shape as TextLayerBuilder#bindMouse
  p.textLayer.addEventListener("copy", (event) => {
    event.clipboardData.setData("text/plain", "native text");
    event.preventDefault();
    event.stopPropagation();
  });
  const copy = (target: FakeTarget) => copyAt(h, target);

  assert.equal(copy(p.textLayer).text, "native text", "no selection: untouched");

  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  assert.equal(copy(p.textLayer).text, "a body");

  const input = new FakeElement("input");
  p.textLayer.append(input);
  assert.equal(copy(input).text, "native text", "inputs: untouched");

  const outside = new FakeElement("p");
  const outsideText = new FakeText("elsewhere", () => ({ left: 0, top: 0, width: 1, height: 1 }));
  outside.append(outsideText);
  h.doc.body.append(outside);
  h.native.setBaseAndExtent(outsideText, 0, outsideText, 4);
  const result = copy(outside);
  assert.equal(result.event.defaultPrevented, false);
  assert.equal(result.event.stopped, false);
  assert.equal(result.text, undefined);
  h.destroy();
});

// --- B. Column hold ---

test("the focus column is held across the gutter in both directions", () => {
  // Page 1 of two-column-paper.pdf at scale 1.5: left text ends near x=446, right starts near x=474
  const W = 918;
  const row = (i: number, x0: number, x1: number, tag: string) => ({
    itemIndex: i,
    text: `${tag} column text row ${i} of the paper`,
    rect: { x: x0 / W, y: 0.2 + (i % 20) * 0.02, width: (x1 - x0) / W, height: 0.014 },
  });
  const build = (leftRows: number, rightRows: number) => {
    const layout = buildPageLayout(1, [
      ...Array.from({ length: leftRows }, (_, i) => row(i, 80, 446, "left")),
      ...Array.from({ length: rightRows }, (_, i) => row(i + 20, 474, 840, "right")),
    ]);
    const block = (tag: string) => layout.runs.find((r) => r.text.startsWith(tag))!.blockId;
    return (x: number, y: number, focus?: string) => {
      const options = focus ? { preferredBlockId: block(focus) } : {};
      const hit = resolveCaretOnPage(layout, { x: x / W, y }, options)!;
      return layout.runs[hit.caret.runIndex].text.split(" ")[0];
    };
  };

  const column = build(12, 18);
  const betweenLines = 0.2 + 5 * 0.02 + 0.017;
  for (const y of [0.307, betweenLines]) {
    for (const x of [447, 460, 470, 473]) {
      assert.equal(column(x, y, "left"), "left", `held left at ${x}`);
      assert.equal(column(x, y, "right"), "right", `held right at ${x}`);
    }
    assert.equal(column(475, y, "left"), "right");
    assert.equal(column(445, y, "right"), "left");
    // Without a focus column the nearer one still wins
    assert.equal(column(450, y), "left");
    assert.equal(column(470, y), "right");
  }

  // Level with only one column, then below both, whichever of them is longer
  assert.equal(column(470, 0.5, "left"), "left");
  assert.equal(column(475, 0.5, "left"), "right");
  for (const lookup of [build(12, 18), build(18, 12)]) {
    for (const y of [0.5, 0.7, 0.9]) {
      assert.equal(lookup(460, y, "left"), "left");
      assert.equal(lookup(460, y, "right"), "right");
      assert.equal(lookup(600, y, "right"), "right");
    }
  }
});

// --- 11. reset ---

test("reset forgets the old document, and its late page loads never reach the new one", async () => {
  const waiting: Array<() => void> = [];
  let doc = "old";
  const h = createHarness({
    pageCount: 4,
    loadPageLayout: async (page) => {
      const text = `${doc} page ${page}`;
      await new Promise<void>((resolve) => waiting.push(resolve));
      return headless(page, text);
    },
  });
  h.addPage(1, body("a"));
  h.selection.selectAll();
  assert.ok(waiting.length > 0, "the old document is still loading");

  h.selection.reset();
  assert.equal(h.selection.getSelection(), null);
  assert.equal(h.selection.getPageLayout(1), null);

  doc = "new";
  waiting.splice(0).forEach((resolve) => resolve());
  for (let i = 0; i < 5; i++) await settle();
  for (const page of [1, 2, 3, 4]) assert.equal(h.selection.getPageLayout(page), null, `page ${page} of the old document came back`);

  h.addPage(1, body("b"));
  h.selection.selectAll();
  while (h.selection.getSelection()!.incompletePages.length || waiting.length) {
    waiting.splice(0).forEach((resolve) => resolve());
    await settle();
  }
  const text = h.selection.getSelection()!.text;
  assert.match(text, /new page 4/);
  assert.doesNotMatch(text, /old page/);
  h.destroy();
});

// --- Text written by someone else, such as textglide/latex ---

test("a text writer sees every selected page early, and its text is what gets copied", () => {
  const prepared: number[][] = [];
  const answers = new Map<number, string | null | undefined>();
  let resets = 0;
  const h = createHarness({
    textWriter: {
      prepare: async (layouts) => void prepared.push(layouts.map((l) => l.page)),
      write: (layout, range) => (assert.equal(range.startRun, 0), answers.get(layout.page)),
      reset: () => void resets++,
    },
  });
  const p = h.addPage(1, body("a", 1));
  h.addPage(2, body("b", 1));
  const copy = () => {
    let text = "";
    h.dispatch(p.textLayer, "copy", { clipboardData: { setData: (_: string, v: string) => (text = v) } });
    return text;
  };
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(2, "b body text line number 0", 6));
  assert.deepEqual(prepared.at(-1), [1, 2], "asked for as soon as they are selected");

  const plain = "a body text line number 0 b body";
  assert.equal(copy(), plain, "not ready yet");
  answers.set(1, "$a$").set(2, null);
  assert.equal(copy(), "$a$ b body", "ready now, although the same selection was copied before");
  assert.equal(h.selection.getSelection()!.rawText.includes("$"), false);
  answers.set(1, "something else");
  assert.equal(copy(), "$a$ b body", "a finished text is written once");

  h.selection.reset();
  assert.equal(resets, 1);
  h.destroy();
});

test("a text writer that throws or rejects never breaks a copy", async () => {
  const broken = (): never => {
    throw new Error("broken");
  };
  // The last one is a writer in plain JavaScript that returns nothing
  for (const prepare of [() => Promise.reject(new Error("broken")), broken, (() => {}) as unknown as () => Promise<void>]) {
    const h = createHarness({ textWriter: { prepare, write: broken, reset: () => {} } });
    h.addPage(1, body("a", 1));
    h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
    assert.equal(h.selection.getSelection()!.text, "a body");
    await settle();
    h.destroy();
  }
});

// --- E. Found in review ---

/** An element with text of the host's own. */
function note(parent: FakeElement, text: string) {
  const element = new FakeElement("div", "note");
  const node = new FakeText(text, () => ({ left: 0, top: 0, width: 60, height: 14 }));
  element.append(node);
  parent.append(element);
  return { element, node };
}

test("text of the host's own, selected inside the viewer, is what gets copied", () => {
  const h = createHarness({ shouldIgnoreTarget: (target) => (target as any).closest?.(".note") != null });
  const p = h.addPage(1, body("a"));
  // Such as the popup of an annotation, which lies on the page
  const { element, node } = note(p.pageElement, "a comment");
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  h.pointer("pointerdown", element, 10, 10);
  h.native.setBaseAndExtent(node, 0, node, 9);
  h.dispatch(h.doc, "selectionchange");
  const { event, text } = copyAt(h, element);
  assert.equal(text, undefined);
  assert.equal(event.defaultPrevented, false);
  // A re-render moves the ends of our own selection to the elements that are left
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 1", 6));
  h.native.setBaseAndExtent(p.textLayer, 0, p.textLayer, 1);
  h.dispatch(h.doc, "selectionchange");
  assert.equal(copyAt(h, p.textLayer).text, h.selection.getSelection()!.text);
  h.destroy();
});

test("setSelection takes the carets of a page whose text a search has cut up", () => {
  const h = createHarness();
  const p = h.addPage(1, []);
  const box = (left: number, width: number) => () => ({ left, top: 60, width, height: 14 });
  const span = new FakeElement("span");
  span.box = box(60, 90);
  span.append(new FakeText("abc", box(60, 30)), new FakeText("defghi", box(90, 60)));
  p.textLayer.append(span);
  p.register();
  assert.deepEqual(h.selection.getPageLayout(1)!.runs.map((run) => [run.text, run.itemIndex]), [["abc", 0], ["defghi", 0]]);
  h.selection.setSelection(h.caret(1, "defghi", 1), h.caret(1, "defghi", 3));
  assert.equal(h.selection.getSelection()!.text, "ef");
  // A caret from before the search counts from the start of the whole text
  h.selection.setSelection({ page: 1, runIndex: 0, offset: 4, itemIndex: 0 }, { page: 1, runIndex: 0, offset: 6, itemIndex: 0 });
  assert.equal(h.selection.getSelection()!.text, "ef");
  h.destroy();
});

test("pages that load in the background arrive in a selection that was rendered again meanwhile", async () => {
  const waiting: Array<() => void> = [];
  const h = createHarness({ loadPageLayout: (page) => new Promise((done) => waiting.push(() => done(headless(page)))) });
  const p = h.addPage(1, [{ text: "first line", x: 60, y: 60 }, { text: "abcdefghi", x: 60, y: 80, width: 90 }]);
  h.addPage(3, body("c"));
  h.selection.setSelection(h.caret(1, "abcdefghi", 4), h.caret(3, "c body text line number 0", 5));
  assert.deepEqual(h.selection.getSelection()!.incompletePages, [2]);
  // A search cuts the text up, so the same place gets another caret
  const span = p.textLayer.childNodes[1] as FakeElement;
  const box = (left: number, width: number) => () => ({ left, top: 80, width, height: 14 });
  span.childNodes = [];
  span.append(new FakeText("abc", box(60, 30)), new FakeText("defghi", box(90, 60)));
  p.register();
  waiting.forEach((go) => go());
  for (let i = 0; i < 5; i++) await settle();
  assert.deepEqual(h.selection.getSelection()!.incompletePages, []);
  assert.match(h.selection.getSelection()!.text, /^efghi\s+page 2 text\s+c bod$/);
  h.destroy();
});

test("a new selection stops loading the pages of the old one", async () => {
  const loads: number[] = [];
  const h = createHarness({ loadPageLayout: async (page) => (loads.push(page), await settle(), headless(page)) });
  h.addPage(1, body("a"));
  h.addPage(60, body("z"));
  const [from, to] = [h.caret(1, "a body text line number 0", 0), h.caret(60, "z body text line number 0", 5)];
  h.selection.setSelection(from, to);
  const started = loads.length;
  h.selection.setSelection(from, h.caret(1, "a body text line number 0", 6));
  for (let i = 0; i < 80; i++) await settle();
  assert.equal(loads.length, started);
  h.destroy();
});

test("a selection that is kept lets go of a viewer that is gone", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const open = () => {
    const h = createHarness();
    h.addPage(1, body("a"));
    h.selection.setSelection(h.caret(1, "a body text line number 0", 2), h.caret(1, "a body text line number 1", 6));
    const kept = h.selection.getSelection()!;
    h.destroy();
    return { kept, viewer: new WeakRef(h.scroller) };
  };
  const { kept, viewer } = open();
  for (let i = 0; i < 10 && viewer.deref(); i++) {
    await settle();
    gc();
  }
  assert.equal(viewer.deref(), undefined);
  assert.equal(kept.text, "body text line number 0 a body");
  assert.equal(kept.pages[0].rawText, "body text line number 0a body");
  assert.ok(kept.pages[0].rects.length > 0);
});

test("the text of old pages is not kept past the limit", () => {
  const h = createHarness({ maxCachedPages: 8 });
  const pages = Array.from({ length: 20 }, (_, i) => h.addPage(i + 1, body(`p${i}`)));
  const known = () => pages.filter((_, i) => h.selection.getPageLayout(i + 1)).length;
  h.selection.setSelection(h.caret(1, "p0 body text line number 0", 0), h.caret(20, "p19 body text line number 5", 3));
  for (const p of pages) p.dispose();
  assert.equal(known(), 20, "a selection keeps its pages");
  h.selection.clear();
  assert.equal(known(), 8);
  h.destroy();
});

test("text in a field of the host can still be dragged while a selection is there", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const field = new FakeElement("input");
  p.pageElement.append(field);
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  assert.equal(h.dispatch(p.nodes.get("a body text line number 0")!, "dragstart").defaultPrevented, true);
  assert.equal(h.dispatch(field, "dragstart").defaultPrevented, false);
  h.destroy();
});

test("a viewer inside a part of an editor that can't be edited works", () => {
  const h = createHarness();
  h.doc.body.setAttribute("contenteditable", "true");
  h.scroller.setAttribute("contenteditable", "false");
  const p = h.addPage(1, body("a"));
  h.drag(p.textLayer, [60, 67], [150, 67]);
  assert.ok(h.selection.getSelection());
  assert.ok(copyAt(h, p.textLayer).text);
  h.destroy();
});

test("a page that is rendered again gets the browser's own selection back", () => {
  const h = createHarness();
  const cleared: number[] = [];
  const p = h.addPage(1, body("a"));
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  const writes = h.native.writes;
  h.native.removeAllRanges();
  p.register();
  assert.equal(h.native.writes, writes + 1, "the menu of the right mouse button copies it");
  // Not while something is being typed, and not when the user has selected something else
  const field = new FakeElement("input");
  h.doc.body.append(field);
  field.focus();
  p.register();
  assert.equal(h.native.writes, writes + 1);
  assert.deepEqual(cleared, []);
  h.destroy();
});

test("text that the host cuts up in place breaks neither a drag nor the paint", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  p.nodes.get("a body text line number 0")!.data = "a bo";
  h.drag(p.textLayer, [60, 67], [150, 87]);
  assert.ok(h.selection.getSelection());
  h.destroy();
});

test("a selection that begins in text of the host's own, or takes a whole element of it, is not ours", () => {
  const h = createHarness({ shouldIgnoreTarget: (target) => (target as any).closest?.(".note") != null });
  const p = h.addPage(1, body("a"));
  const { element, node } = note(p.pageElement, "a comment");
  const line = "a body text line number 0";
  const select = (...ends: [FakeNode, number, FakeNode, number]) => {
    h.selection.setSelection(h.caret(1, line, 0), h.caret(1, line, 6));
    h.dispatch(h.doc, "selectionchange");
    h.native.setBaseAndExtent(...ends);
    h.dispatch(h.doc, "selectionchange");
    return copyAt(h, element).text;
  };
  assert.equal(select(node, 0, p.nodes.get(line)!, 4), undefined);
  assert.equal(select(p.nodes.get(line)!, 0, node, 4), undefined);
  assert.equal(select(element, 0, element, 1), undefined, "selectAllChildren");
  // A search has drawn this text anew, and nobody told us
  const found = new FakeText("text", p.nodes.get(line)!.box);
  p.textLayer.append(found);
  assert.equal(select(found, 0, found, 4), undefined, "never the text of the selection before");
  assert.equal(select(p.nodes.get(line)!, 0, found, 4), undefined);
  // PDF.js has spaces in spans of their own, and a handle can stop in one
  const space = new FakeText(" ", p.nodes.get(line)!.box);
  p.textLayer.append(space);
  assert.match(select(p.nodes.get(line)!, 0, space, 1)!, /^a body text line number 0 a body.* number \d+$/, "up to the text before it");
  // What is left of ours after a render: the page, or an empty place in it
  const place = new FakeElement("div", "place");
  p.pageElement.append(place, new FakeElement("i"));
  place.append(new FakeElement("i"));
  assert.equal(select(p.pageElement, 0, p.pageElement, 1), "a body");
  assert.equal(select(place, 0, place, 1), "a body");
  h.destroy();
});

test("a page that is rendered again leaves a new selection somewhere else alone", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const { element, node } = note(h.doc.body, "text of the host");
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  // The page comes back before the browser has reported the change
  h.native.setBaseAndExtent(node, 0, node, 4);
  p.register();
  assert.equal(h.native.anchorNode, node);
  assert.equal(copyAt(h, element).text, undefined);
  h.destroy();
});

test("a handle that comes back from other text to the same place is ours again", () => {
  const h = createHarness({ shouldIgnoreTarget: () => false });
  const p = h.addPage(1, body("a"));
  const { node } = note(p.pageElement, "a comment");
  const line = "a body text line number 0";
  h.selection.setSelection(h.caret(1, line, 0), h.caret(1, line, 6));
  const owned = () => h.scroller.attrs.has("data-textglide-owning");
  assert.equal(owned(), true);
  h.native.setBaseAndExtent(p.nodes.get(line)!, 0, node, 4);
  h.dispatch(h.doc, "selectionchange");
  assert.equal(owned(), false);
  h.native.setBaseAndExtent(p.nodes.get(line)!, 0, p.nodes.get(line)!, 6);
  h.dispatch(h.doc, "selectionchange");
  assert.equal(owned(), true);
  h.destroy();
});

test("pages that arrive for a selection that is gone don't stay past the limit", async () => {
  const waiting: Array<() => void> = [];
  const h = createHarness({ maxCachedPages: 8, loadPageLayout: (page) => new Promise((done) => waiting.push(() => done(headless(page)))) });
  h.addPage(1, body("a"));
  h.addPage(200, body("z"));
  const from = h.caret(1, "a body text line number 0", 0);
  for (let round = 0; round < 10; round++) {
    h.selection.setSelection(from, h.caret(200, "z body text line number 0", 5));
    await settle();
    h.selection.setSelection(from, h.caret(1, "a body text line number 0", 5));
    waiting.splice(0).forEach((go) => go());
    for (let i = 0; i < 3; i++) await settle();
  }
  const known = Array.from({ length: 200 }, (_, i) => h.selection.getPageLayout(i + 1)).filter(Boolean).length;
  assert.ok(known <= 8, `${known} pages`);
  h.destroy();
});

test("closing a long document with all of it selected looks at each page a few times at most", async () => {
  const h = createHarness({ maxCachedPages: 8 });
  const { PageRegistry } = await import("../packages/core/src/registry.ts");
  const { trim } = PageRegistry.prototype;
  let trims = 0;
  PageRegistry.prototype.trim = function (...args) {
    trims++;
    return trim.apply(this, args);
  };
  try {
    const pages = Array.from({ length: 100 }, (_, i) => h.addPage(i + 1, [{ text: `page ${i}`, x: 60, y: 60 }]));
    h.selection.setSelection(h.caret(1, "page 0", 0), h.caret(100, "page 99", 4));
    trims = 0;
    for (const p of pages) p.dispose();
    await settle();
    assert.ok(trims > 0 && trims < 5, `${trims}`);
  } finally {
    PageRegistry.prototype.trim = trim;
    h.destroy();
  }
});

test("a viewer inside of a frame works, though its elements belong to another window", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const [field, button] = [new FakeElement("input"), new FakeElement("button")];
  p.pageElement.append(field, button);
  const { Node, Element } = globalThis;
  Object.assign(globalThis, { Node: class {}, Element: class {} });
  try {
    h.drag(p.textLayer, [60, 67], [150, 67]);
    assert.ok(h.selection.getSelection());
    for (const theirs of [field, button]) assert.equal(h.pointer("pointerdown", theirs, 80, 67).defaultPrevented, false);
    assert.equal(h.dispatch(field, "dragstart").defaultPrevented, false);
    field.focus();
    assert.equal(copyAt(h, field).text, undefined);
  } finally {
    Object.assign(globalThis, { Node, Element });
  }
  h.destroy();
});

test("a field inside of a web component copies its own text", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  // From outside, the component itself is what is focused and what the event comes from
  const component = new FakeElement("my-field");
  h.doc.body.append(component);
  component.shadowRoot = { activeElement: new FakeElement("input") };
  component.focus();
  assert.equal(copyAt(h, component).text, undefined);
  const { writes } = h.native;
  p.register();
  assert.equal(h.native.writes, writes, "nor does a page that is rendered again take its selection away");
  component.shadowRoot = { activeElement: new FakeElement("button") };
  assert.equal(copyAt(h, component).text, "a body");
  h.destroy();
});

test("the keyboard works in a viewer that is a part of a web component", () => {
  const h = createHarness();
  h.addPage(1, body("a"));
  const component = new FakeElement("my-viewer");
  component.shadowRoot = { activeElement: h.scroller };
  h.doc.body.append(component);
  component.focus();
  h.key("a", { metaKey: true });
  assert.match(h.selection.getSelection()?.text ?? "", /line number 0[\s\S]*line number 5/u);
  h.selection.clear();
  // A closed one tells the document nothing, but the viewer stands inside of it
  component.shadowRoot = null;
  h.scroller.getRootNode = () => ({ activeElement: h.scroller });
  h.key("a", { metaKey: true });
  assert.match(h.selection.getSelection()?.text ?? "", /line number 0[\s\S]*line number 5/u, "closed");
  h.destroy();
});

test("the keyboard works when a web component inside of the viewer has the focus", () => {
  const h = createHarness();
  h.addPage(1, body("a"));
  const component = new FakeElement("my-button");
  component.shadowRoot = { activeElement: new FakeElement("button") };
  h.scroller.append(component);
  component.focus();
  h.key("a", { metaKey: true });
  assert.match(h.selection.getSelection()?.text ?? "", /line number 0[\s\S]*line number 5/u);
  h.destroy();
});

test("a new selection on a page without its text in the browser replaces the one somewhere else", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const { element, node } = note(h.doc.body, "text of the host");
  const [from, to] = [h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6)];
  // PDF.js draws the text of a page anew when a search marks its matches
  for (const span of [...p.textLayer.childNodes]) (span as FakeElement).remove();
  h.native.setBaseAndExtent(node, 0, node, 4);
  h.selection.setSelection(from, to);
  assert.equal(copyAt(h, element).text, "a body");
  h.destroy();
});

test("a selection on a page without its text in the browser is not undone by the one before it", () => {
  const h = createHarness();
  h.addPage(1, body("a"));
  const p = h.addPage(2, body("b"));
  const [from, to] = [h.caret(2, "b body text line number 0", 0), h.caret(2, "b body text line number 0", 6)];
  for (const span of [...p.textLayer.childNodes]) (span as FakeElement).remove();
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  h.selection.setSelection(from, to);
  // The browser tells of the first one only now
  h.dispatch(h.doc, "selectionchange");
  assert.equal(h.selection.getSelection()?.text, "b body");
  h.destroy();
});

test("a drag made by a script that says nothing of buttons selects", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const plain = { pointerType: "", buttons: 0 };
  h.pointer("pointerdown", p.textLayer, 60, 67, plain);
  h.pointer("pointermove", p.textLayer, 150, 67, plain);
  h.frame();
  h.pointer("pointerup", p.textLayer, 150, 67, plain);
  assert.ok(h.selection.getSelection()?.text);
  h.destroy();
});

test("the other end and the button of a pen leave the selection alone", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const pen = { pointerType: "pen" };
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  for (const [button, buttons] of [[2, 2], [5, 32]]) {
    assert.equal(h.pointer("pointerdown", p.textLayer, 100, 107, { ...pen, button, buttons }).defaultPrevented, false);
    h.pointer("pointerup", p.textLayer, 100, 107, { ...pen, button });
    assert.equal(h.selection.getSelection()?.text, "a body");
  }
  h.destroy();
});

test("a pen that was lifted somewhere else stops selecting", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const pen = { pointerType: "pen" };
  h.pointer("pointerdown", p.textLayer, 60, 67, pen);
  h.pointer("pointermove", p.textLayer, 150, 67, pen);
  h.frame();
  const { text } = h.selection.getSelection()!;
  // It only hovers now
  h.pointer("pointermove", p.textLayer, 150, 127, { ...pen, button: -1, buttons: 0 });
  h.frame();
  assert.equal(h.selection.getSelection()!.text, text);
  assert.equal(h.log.complete.length, 1);
  h.destroy();
});

test("scrolling with a finger between two pages keeps the selection, and a tap there ends it", () => {
  const h = createHarness();
  h.addPage(1, body("a"));
  const touch = { pointerType: "touch", pointerId: 7 };
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  h.pointer("pointerdown", h.scroller, 100, 300, touch);
  h.pointer("pointerup", h.scroller, 100, 340, touch);
  assert.ok(h.selection.getSelection());
  h.pointer("pointerdown", h.scroller, 100, 300, touch);
  h.pointer("pointerup", h.scroller, 100, 300, touch);
  assert.equal(h.selection.getSelection(), null);
  h.destroy();
});

test("a double click counts from when the button was pressed, not from when a busy page heard of it", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const press = (timeStamp: number) => {
    h.pointer("pointerdown", p.textLayer, 80, 67, { timeStamp });
    h.pointer("pointerup", p.textLayer, 80, 67, { timeStamp });
  };
  const start = clock;
  press(start);
  h.advance(700);
  press(start + 150);
  assert.equal(h.selection.getSelection()?.text, "body");
  // Two slow clicks that a busy page hears of at the same time are no double click
  h.advance(5000);
  press(clock - 900);
  press(clock);
  assert.equal(h.selection.getSelection(), null);
  h.destroy();
});

test("a tap that a busy page hears of late still ends the selection", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const touch = { pointerType: "touch", pointerId: 7 };
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  const timeStamp = clock;
  h.pointer("pointerdown", p.textLayer, 100, 300, { ...touch, timeStamp });
  h.advance(900);
  h.pointer("pointerup", p.textLayer, 100, 300, { ...touch, timeStamp: timeStamp + 80 });
  assert.equal(h.selection.getSelection(), null);
  h.destroy();
});

test("Control+click on a Mac opens the menu of the selection and leaves it alone", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  for (const [x, y] of [[70, 67], [500, 700]]) {
    assert.equal(h.pointer("pointerdown", p.textLayer, x, y, { ctrlKey: true }).defaultPrevented, false);
    assert.equal(h.pointer("mousedown", p.textLayer, x, y, { ctrlKey: true }).defaultPrevented, false);
    h.dispatch(p.textLayer, "contextmenu");
    assert.equal(h.selection.getSelection()?.text, "a body");
  }
  // Elsewhere it is a click like any other
  h.view.navigator.platform = "Win32";
  h.pointer("pointerdown", p.textLayer, 500, 700, { ctrlKey: true });
  assert.equal(h.selection.getSelection(), null);
  h.destroy();
});

test("Shift+click inside of a selection on a Mac moves the end that is nearer, also within one line", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const line = "a body text line number 0";
  const shiftClick = (offset: number, row = 0) => {
    h.selection.setSelection(h.caret(1, line, 2), h.caret(1, row ? `a body text line number ${row}` : line, 22));
    const at: [number, number] = [60 + offset * 6, 67];
    h.pointer("pointerdown", p.textLayer, ...at, { shiftKey: true });
    h.pointer("pointerup", p.textLayer, ...at, { shiftKey: true });
    const { start, end } = h.selection.getSelection()!;
    return [start.offset, end.offset];
  };
  assert.deepEqual(shiftClick(18), [2, 18]);
  assert.deepEqual(shiftClick(22), [2, 22], "at the end itself nothing changes");
  assert.deepEqual(shiftClick(6), [6, 22]);
  assert.deepEqual(shiftClick(20, 1), [20, 22], "the start is nearer than the end one line below");
  h.destroy();
});

test("pages that arrive for select all leave a selection or a field somewhere else alone", async () => {
  for (const where of ["text", "field"]) {
    const h = createHarness({ pageCount: 3, loadPageLayout: async (page) => (await settle(), headless(page)) });
    h.addPage(1, body("a"));
    h.selection.selectAll();
    const { element, node } = note(h.doc.body, "text of the host");
    if (where === "field") element.isContentEditable = true;
    element.focus();
    h.native.setBaseAndExtent(node, 0, node, where === "field" ? 0 : 4);
    h.dispatch(h.doc, "selectionchange");
    for (let i = 0; i < 6; i++) await settle();
    assert.ok(h.native.anchorNode === node, where);
    assert.equal(copyAt(h, element).text, undefined);
    assert.equal(h.selection.getSelection()!.end.page, 3, "the document is still selected as a whole");
    assert.equal(h.log.complete.length, 1);
    h.destroy();
  }
});

/** A second viewer beside the one of the harness. Its pages are not on screen, so the browser has nothing to select there. */
function viewerBeside(h: ReturnType<typeof createHarness>, late?: Promise<void>) {
  const other = new FakeElement("div") as any;
  h.doc.body.append(other);
  Object.assign(other, { clientWidth: 600, clientHeight: 800, scrollLeft: 0, scrollTop: 0 });
  return createPdfSelection({ scroller: other, renderOverlay: false, probeVectorInk: false, pageCount: 2, loadPageLayout: async (page) => (await late, headless(page)) });
}

test("a viewer that has the focus copies nothing once another one has the newest selection", async () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  const second = viewerBeside(h);
  h.pointer("pointerdown", p.textLayer, 60, 67);
  h.pointer("pointermove", p.textLayer, 96, 67);
  h.frame();
  h.pointer("pointerup", p.textLayer, 96, 67);
  assert.equal(copyAt(h, h.doc.activeElement).text, "a body");
  second.selectAll();
  for (let i = 0; i < 6; i++) await settle();
  assert.equal(copyAt(h, h.doc.activeElement).text, second.getSelection()!.text);
  second.destroy();
  h.destroy();
});

test("pages that arrive for select all don't take the selection back from another viewer", async () => {
  let arrive = () => {};
  const late = new Promise<void>((done) => (arrive = done));
  const h = createHarness({ pageCount: 3, loadPageLayout: async (page) => (await late, headless(page)) });
  h.addPage(1, body("a"));
  h.selection.selectAll();
  const second = viewerBeside(h);
  second.selectAll();
  for (let i = 0; i < 6; i++) await settle();
  arrive();
  for (let i = 0; i < 6; i++) await settle();
  assert.equal(h.selection.getSelection()!.end.page, 3, "the document is still selected as a whole");
  assert.equal(copyAt(h, h.doc.body).text, second.getSelection()!.text);
  second.destroy();
  h.destroy();
});

test("a viewer that had to wait does not take the user out of a field, even if another viewer had the selection before", async () => {
  for (const leaves of [false, true]) {
    let arrive = () => {};
    const late = new Promise<void>((done) => (arrive = done));
    const h = createHarness({ pageCount: 3, loadPageLayout: async (page) => (await late, headless(page)) });
    const second = viewerBeside(h);
    second.selectAll();
    for (let i = 0; i < 6; i++) await settle();
    // None of its pages is on screen yet, so there is nothing to select before they arrive
    h.selection.selectAll();
    const { element, node } = note(h.doc.body, "text of the host");
    if (leaves) {
      element.isContentEditable = true;
      element.focus();
      h.native.setBaseAndExtent(node, 0, node, 4);
    }
    arrive();
    for (let i = 0; i < 6; i++) await settle();
    assert.equal(h.selection.getSelection()!.end.page, 3);
    assert.equal(h.native.anchorNode === node, leaves);
    assert.equal(copyAt(h, h.doc.body).text, leaves ? undefined : h.selection.getSelection()!.text);
    second.destroy();
    h.destroy();
  }
});

test("a viewer that had to wait does not replace what was selected in another one in the meantime", async () => {
  let arrive = () => {};
  const late = new Promise<void>((done) => (arrive = done));
  const h = createHarness({ pageCount: 3, loadPageLayout: async (page) => (await late, headless(page)) });
  const p = h.addPage(1, body("a"));
  const second = viewerBeside(h, late);
  h.drag(p.textLayer, [60, 67], [150, 67]);
  second.selectAll();
  h.drag(p.textLayer, [60, 67], [96, 67]);
  arrive();
  for (let i = 0; i < 8; i++) await settle();
  assert.equal(h.selection.getSelection()!.text, "a body");
  assert.equal(copyAt(h, h.doc.body).text, "a body");
  second.destroy();
  h.destroy();
});

test("the other pages that were read tell which hyphens belong to a word", async () => {
  const h = createHarness({ pageCount: 3, loadPageLayout: async (page) => headless(page, "Risks of third-party software and of learning.") });
  h.addPage(1, [{ text: "They buy from third-", x: 60, y: 60 }, { text: "party vendors while learn-", x: 60, y: 80 }, { text: "ing how.", x: 60, y: 100 }]);
  h.selection.selectAll();
  for (let i = 0; i < 6; i++) await settle();
  assert.match(copyAt(h, h.doc.body).text!, /They buy from third-party vendors while learning how\./u);
  h.destroy();
});

test("reading the raw text first does not settle the hyphens of the text", async () => {
  const h = createHarness();
  h.addPage(1, [{ text: "They buy from third-", x: 60, y: 60 }, { text: "party vendors.", x: 60, y: 80 }]);
  h.selection.selectAll();
  await settle();
  const selection = h.selection.getSelection()!;
  assert.match(selection.rawText, /third-\s*party/u);
  h.addPage(2, [{ text: "Some third-party data.", x: 60, y: 60 }]);
  assert.equal(selection.text, "They buy from third-party vendors.");
  h.destroy();
});

test("a selection the host kept knows nothing of the words of the next document", async () => {
  const h = createHarness();
  h.addPage(1, [{ text: "They buy from third-", x: 60, y: 60 }, { text: "party vendors.", x: 60, y: 80 }]);
  h.selection.selectAll();
  await settle();
  const kept = h.selection.getSelection()!;
  h.selection.reset();
  h.addPage(2, [{ text: "Some third-party data.", x: 60, y: 60 }]);
  assert.equal(kept.text, "They buy from thirdparty vendors.");
  h.selection.selectAll();
  await settle();
  assert.match(h.selection.getSelection()!.text, /Some third-party data/u);
  h.destroy();
});

test("the end of the document that arrives late scrolls nothing when the user is in a field by then", async () => {
  for (const leaves of [false, true]) {
    let arrive = () => {};
    const late = new Promise<void>((done) => (arrive = done));
    const h = createHarness({ pageCount: 3, loadPageLayout: async (page) => (await late, headless(page)) }, { maxScroll: 5000 });
    const p = h.addPage(1, body("a"));
    h.pointer("pointerdown", p.textLayer, 60, 67);
    h.pointer("pointerup", p.textLayer, 60, 67);
    h.dispatch(h.scroller, "keydown", { key: "ArrowDown", metaKey: true, shiftKey: true });
    const { element } = note(h.doc.body, "text of the host");
    if (leaves) {
      element.isContentEditable = true;
      element.focus();
    }
    arrive();
    for (let i = 0; i < 6; i++) await settle();
    assert.equal(h.selection.getSelection()!.end.page, 3);
    assert.equal(h.scroller.scrollTop, leaves ? 0 : 5000);
    h.destroy();
  }
});

test("of two viewers on one page, the one with the newest selection copies", async () => {
  const h = createHarness();
  h.addPage(1, body("a"));
  const second = viewerBeside(h);
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  second.selectAll();
  for (let i = 0; i < 6; i++) await settle();
  assert.match(second.getSelection()!.text, /page 1 text[\s\S]*page 2 text/);
  assert.equal(h.scroller.attrs.has("data-textglide-owning"), false);
  assert.equal(copyAt(h, h.doc.body).text, second.getSelection()!.text);
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));
  second.destroy();
  assert.equal(copyAt(h, h.doc.body).text, "a body", "a viewer that closes takes nothing from another one");
  h.destroy();
});
