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
  nodeType = 0;
  ownerDocument: any = null;
  parentNode: FakeNode | null = null;
  get isConnected(): boolean {
    for (let n: FakeNode | null = this; n; n = n.parentNode) {
      if (n === this.ownerDocument?.body) return true;
      if (n instanceof FakeShadowRoot && n.host?.isConnected) return true;
    }
    return false;
  }
  getRootNode(): FakeNode | any {
    let n: FakeNode = this;
    while (n.parentNode) n = n.parentNode;
    return n instanceof FakeShadowRoot ? n : this.ownerDocument ?? n;
  }
  contains(other: FakeNode | null): boolean {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
}

class FakeShadowRoot extends FakeNode {
  override nodeType = 11;
  host: FakeElement;
  childNodes: FakeNode[] = [];
  activeElement: FakeElement | null = null;
  getSelection?: () => any;
  constructor(host: FakeElement) {
    super();
    this.host = host;
    this.ownerDocument = host.ownerDocument;
  }
  append(...nodes: FakeNode[]) {
    for (const n of nodes) {
      n.parentNode = this;
      this.childNodes.push(n);
      const adopt = (x: FakeNode) => {
        x.ownerDocument = this.ownerDocument;
        if (x instanceof FakeElement) {
          x.childNodes.forEach(adopt);
          if (x.shadowRoot) {
            x.shadowRoot.ownerDocument = this.ownerDocument;
            x.shadowRoot.childNodes.forEach(adopt);
          }
        }
      };
      adopt(n);
    }
  }
}

class FakeText extends FakeNode {
  override nodeType = 3;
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
  override nodeType = 1;
  tagName: string;
  className: string;
  attrs = new Map<string, string>();
  childNodes: FakeNode[] = [];
  dataset: Record<string, string> = {};
  style = { getPropertyValue: () => "" };
  dir = "";
  tabIndex = -1;
  isContentEditable = false;
  shadowRoot: FakeShadowRoot | null = null;
  box: () => Box = () => ({ left: 0, top: 0, width: 0, height: 0 });
  constructor(tag: string, className = "") {
    super();
    this.tagName = tag.toUpperCase();
    this.className = className;
  }
  attachShadow(): FakeShadowRoot {
    this.shadowRoot = new FakeShadowRoot(this);
    return this.shadowRoot;
  }
  get classList() {
    return { contains: (c: string) => this.className.split(" ").includes(c) };
  }
  get parentElement() {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  get firstElementChild() {
    return this.childNodes.find((c) => c instanceof FakeElement) ?? null;
  }
  get nextElementSibling() {
    const siblings =
      this.parentNode instanceof FakeElement || this.parentNode instanceof FakeShadowRoot ? this.parentNode.childNodes : [];
    const all = siblings.filter((c) => c instanceof FakeElement);
    return all[all.indexOf(this) + 1] ?? null;
  }
  append(...nodes: FakeNode[]) {
    for (const n of nodes) {
      n.parentNode = this;
      this.childNodes.push(n);
      const adopt = (x: FakeNode) => {
        x.ownerDocument = this.ownerDocument;
        if (x instanceof FakeElement) {
          x.childNodes.forEach(adopt);
          if (x.shadowRoot) {
            x.shadowRoot.ownerDocument = this.ownerDocument;
            x.shadowRoot.childNodes.forEach(adopt);
          }
        }
      };
      adopt(n);
    }
  }
  remove() {
    if (this.parentNode instanceof FakeElement || this.parentNode instanceof FakeShadowRoot) {
      this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
    }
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
    for (let n: FakeElement | null = this; n; n = n.parentElement) if (n.matches(selector)) return n;
    return null;
  }
  getBoundingClientRect() {
    return rect(this.box());
  }
  getClientRects() {
    const b = this.box();
    return b.width > 0 || b.height > 0 ? [rect(b)] : [];
  }
  focus() {
    const root = this.getRootNode();
    if (root instanceof FakeShadowRoot) {
      root.activeElement = this;
      this.ownerDocument.activeElement = root.host;
    } else {
      this.ownerDocument.activeElement = this;
    }
  }
}

class FakeRange {
  node: FakeText | null = null;
  start = 0;
  end = 0;
  setStart(node: FakeText, offset: number) {
    this.node = node;
    this.start = offset;
  }
  setEnd(_node: FakeText, offset: number) {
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
  ShadowRoot: FakeShadowRoot,
  Text: FakeText,
  NodeFilter: { SHOW_TEXT: 4 },
});

const { createPdfSelection, buildPageLayout, resolveCaretOnPage } = await import("../packages/core/src/index.ts");
const { stepEdgeAutoscroll } = await import("../packages/core/src/autoscroll.ts");
type Options = Parameters<typeof createPdfSelection>[0];

// --- Harness ---

const PAGE = { width: 600, height: 800, gap: 20 };
type Line = { text: string; x: number; y: number; width?: number };

function createHarness(
  options: Partial<Options> = {},
  setup: { maxScroll?: number; viewport?: number; shadow?: boolean } = {},
) {
  const viewport = setup.viewport ?? 800;
  const maxScroll = setup.maxScroll ?? 100_000;
  const doc = new FakeTarget() as any;
  const view = new FakeTarget() as any;
  doc.nodeType = 9;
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
  let shadowHost: FakeElement | null = null;
  let shadowRoot: FakeShadowRoot | null = null;
  if (setup.shadow) {
    shadowHost = new FakeElement("div", "shadow-host");
    doc.body.append(shadowHost);
    shadowRoot = shadowHost.attachShadow();
    shadowRoot.append(scroller);
  } else {
    doc.body.append(scroller);
  }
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
      const a = order.indexOf(this.anchorNode!);
      const f = order.indexOf(this.focusNode!);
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
      ...init,
    });

  return {
    doc,
    view,
    scroller,
    shadowHost,
    shadowRoot,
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

test("a provisional ink mask is probed again and a settled one is reused", () => {
  const W = PAGE.width;
  let painted = false;
  let reads = 0;
  (globalThis as any).OffscreenCanvas = class {
    getContext() {
      return {
        drawImage() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => {
          reads++;
          const data = new Uint8ClampedArray(w * h * 4).fill(255);
          if (painted) {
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
  const h = createHarness({ probeVectorInk: true });
  h.addPage(1, body("a"), { canvas: { width: W, height: PAGE.height } });
  const select = () => {
    h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 9));
    return Math.min(...h.selection.getSelection()!.pages[0].rects.map((r) => r.x)) * W;
  };
  assert.ok(Math.abs(select() - 60) < 1, "blank canvas adds nothing");
  painted = true;
  h.advance(3000);
  assert.ok(select() < 55, "bracket found after the page finished painting");
  const settled = reads;
  h.advance(3000);
  select();
  assert.equal(reads, settled);
  h.destroy();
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

test("copy beats a text layer handler that overwrites the clipboard", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  // Same shape as TextLayerBuilder#bindMouse
  p.textLayer.addEventListener("copy", (event) => {
    event.clipboardData.setData("text/plain", "native text");
    event.preventDefault();
    event.stopPropagation();
  });
  const copy = (target: FakeTarget) => {
    const data = new Map<string, string>();
    const event = h.dispatch(target, "copy", { clipboardData: { setData: (t: string, v: string) => data.set(t, v) } });
    return { event, text: data.get("text/plain") };
  };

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

// --- 12. Shadow DOM & hidden container ---

test("sets data-textglide-root on mount and removes it on destroy", () => {
  const h = createHarness();
  assert.equal(h.scroller.attrs.has("data-textglide-root"), true);
  h.destroy();
  assert.equal(h.scroller.attrs.has("data-textglide-root"), false);
});

test("hidden container ignores copy and keyboard shortcuts", () => {
  const h = createHarness();
  const p = h.addPage(1, body("a"));
  h.scroller.focus();
  h.selection.setSelection(h.caret(1, "a body text line number 0", 0), h.caret(1, "a body text line number 0", 6));

  // Hide the container (display: none -> empty getClientRects())
  h.scroller.box = () => ({ left: 0, top: 0, width: 0, height: 0 });

  const data = new Map<string, string>();
  const copyEvent = h.dispatch(p.textLayer, "copy", {
    clipboardData: { setData: (t: string, v: string) => data.set(t, v) },
  });
  assert.equal(copyEvent.defaultPrevented, false);
  assert.equal(data.get("text/plain"), undefined);

  const selectAllEvent = h.key("a", { metaKey: true });
  assert.equal(selectAllEvent.defaultPrevented, false);
  const escEvent = h.key("Escape");
  assert.equal(escEvent.defaultPrevented, false);
  assert.ok(h.selection.getSelection(), "Escape while hidden must not clear selection");
  h.destroy();
});

test("Shadow DOM: uses shadowRoot selection, unwraps activeElement, and respects composedPath editables", () => {
  const h = createHarness({}, { shadow: true });
  let shadowSelReads = 0;
  h.shadowRoot!.getSelection = () => {
    shadowSelReads++;
    return h.native;
  };
  const p = h.addPage(1, body("a"));
  assert.equal(h.scroller.attrs.has("data-textglide-root"), true);

  // Focusing the scroller inside ShadowRoot updates shadowRoot.activeElement (while doc.activeElement is the host)
  h.scroller.focus();
  assert.equal(h.doc.activeElement, h.shadowHost);
  assert.equal(h.shadowRoot!.activeElement, h.scroller);

  // Cmd+A works inside Shadow DOM because getActiveElement() resolves shadowRoot.activeElement
  assert.equal(h.key("a", { metaKey: true }).defaultPrevented, true);
  assert.ok(h.selection.getSelection());
  assert.ok(shadowSelReads > 0, "syncNativeSelection should query shadowRoot.getSelection()");

  // Copy works when event target is retargeted at document level to the shadow host
  const copyFrom = (target: FakeTarget, composedPath?: FakeTarget[]) => {
    const data = new Map<string, string>();
    const event = h.dispatch(target, "copy", {
      composedPath: composedPath ? () => composedPath : undefined,
      clipboardData: { setData: (t: string, v: string) => data.set(t, v) },
    });
    return { event, text: data.get("text/plain") };
  };
  const copied = copyFrom(h.shadowHost!, [p.textLayer, h.scroller, h.shadowRoot!, h.shadowHost!, h.doc.body]);
  assert.equal(copied.event.defaultPrevented, true);
  assert.match(copied.text ?? "", /a body text line number 0/);

  // An editable <input> inside a nested ShadowRoot must not be hijacked on copy or keydown
  const nestedHost = new FakeElement("div", "nested-host");
  h.doc.body.append(nestedHost);
  const nestedRoot = nestedHost.attachShadow();
  const nestedInput = new FakeElement("input");
  nestedRoot.append(nestedInput);

  // Case A: composedPath()[0] is the editable inside shadow DOM even though event.target is retargeted to nestedHost
  const inputCopy = copyFrom(nestedHost, [nestedInput, nestedRoot, nestedHost, h.doc.body]);
  assert.equal(inputCopy.event.defaultPrevented, false);
  assert.equal(inputCopy.text, undefined);

  // Case B: nestedInput is focused (doc.activeElement === nestedHost, nestedHost.shadowRoot.activeElement === nestedInput)
  nestedInput.focus();
  const escInNestedInput = h.dispatch(nestedHost, "keydown", {
    key: "Escape",
    composedPath: () => [nestedInput, nestedRoot, nestedHost, h.doc.body],
  });
  assert.equal(escInNestedInput.defaultPrevented, false);
  assert.ok(h.selection.getSelection(), "Escape inside nested shadow input must not clear PDF selection");

  h.destroy();
  assert.equal(h.scroller.attrs.has("data-textglide-root"), false);
});

test("cross-realm Shadow DOM: binds composed host Document, measures foreign nodes, and handles drag/copy/keydown", () => {
  const hostDoc = new FakeTarget() as any;
  const hostView = new FakeTarget() as any;
  hostDoc.nodeType = 9;
  hostDoc.defaultView = hostView;
  hostDoc.body = new FakeElement("body");
  hostDoc.body.ownerDocument = hostDoc;
  hostDoc.activeElement = hostDoc.body;

  let frames = new Map<number, (ts: number) => void>();
  let nextId = 1;
  Object.assign(hostView, {
    navigator: { platform: "MacIntel" },
    innerWidth: PAGE.width,
    innerHeight: PAGE.height,
    setTimeout: () => nextId++,
    clearTimeout: () => {},
    requestAnimationFrame: (fn: (ts: number) => void) => (frames.set(nextId, fn), nextId++),
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });

  // Shadow host lives in hostDoc; shadow contents belong to a separate realm/document (not instanceof Node/Element/ShadowRoot)
  const shadowHost = new FakeElement("div", "foreign-host");
  hostDoc.body.append(shadowHost);

  const innerDoc = new FakeTarget() as any;
  innerDoc.nodeType = 9;
  innerDoc.defaultView = new FakeTarget();
  let innerRangeCalls = 0;
  let textDocRangeCalls = 0;
  innerDoc.createRange = () => (innerRangeCalls++, new FakeRange());
  const textDoc = { nodeType: 9, createRange: () => (textDocRangeCalls++, new FakeRange()) };

  const foreignShadowRoot: any = {
    nodeType: 11,
    host: shadowHost,
    ownerDocument: innerDoc,
    activeElement: null as any,
  };
  shadowHost.shadowRoot = foreignShadowRoot;

  class ForeignElement extends FakeTarget {
    nodeType = 1;
    tagName: string;
    className: string;
    ownerDocument = innerDoc;
    parentNode: any = null;
    childNodes: any[] = [];
    dataset: Record<string, string> = {};
    style = { getPropertyValue: () => "", outline: "" };
    dir = "";
    tabIndex = -1;
    isConnected = true;
    attrs = new Map<string, string>();
    box: () => Box;
    constructor(tag: string, className = "", boxFn: () => Box = () => ({ left: 0, top: 0, width: 0, height: 0 })) {
      super();
      this.tagName = tag.toUpperCase();
      this.className = className;
      this.box = boxFn;
    }
    get classList() {
      return { contains: (c: string) => this.className.split(" ").includes(c) };
    }
    get firstElementChild() {
      return this.childNodes.find((c) => c.nodeType === 1) ?? null;
    }
    get nextElementSibling() {
      const siblings = this.parentNode?.childNodes?.filter((c: any) => c.nodeType === 1) ?? [];
      return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    get parentElement() {
      return this.parentNode?.nodeType === 1 ? this.parentNode : null;
    }
    append(...nodes: any[]) {
      for (const n of nodes) {
        n.parentNode = this;
        this.childNodes.push(n);
      }
    }
    contains(other: any) {
      for (let n = other; n; n = n.parentNode) if (n === this) return true;
      return false;
    }
    getRootNode() {
      return foreignShadowRoot;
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
    closest() {
      return null;
    }
    getBoundingClientRect() {
      return rect(this.box());
    }
    getClientRects() {
      const b = this.box();
      return b.width > 0 || b.height > 0 ? [rect(b)] : [];
    }
    focus() {
      foreignShadowRoot.activeElement = this;
      hostDoc.activeElement = shadowHost;
    }
  }

  const scroller: any = new ForeignElement("div", "scroller", () => ({ left: 0, top: 0, width: PAGE.width, height: PAGE.height }));
  Object.assign(scroller, {
    clientWidth: PAGE.width,
    clientHeight: PAGE.height,
    scrollHeight: PAGE.height,
    scrollTop: 0,
    scrollLeft: 0,
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
  });

  const pageElement: any = new ForeignElement("div", "page", () => ({ left: 0, top: 0, width: PAGE.width, height: PAGE.height }));
  const textLayer: any = new ForeignElement("div", "textLayer", () => ({ left: 0, top: 0, width: PAGE.width, height: PAGE.height }));
  const lineBox = () => ({ left: 60, top: 60, width: 120, height: 14 });
  const span: any = new ForeignElement("span", "", lineBox);
  const textNode: any = {
    nodeType: 3,
    ownerDocument: textDoc,
    parentNode: span,
    data: "cross realm shadow",
    length: 18,
    isConnected: true,
    box: lineBox,
  };
  span.append(textNode);
  textLayer.append(span);
  pageElement.append(textLayer);
  scroller.append(pageElement);

  innerDoc.createTreeWalker = (root: any) => {
    const texts: any[] = [];
    const visit = (n: any) => {
      if (n.nodeType === 3) texts.push(n);
      else if (n.childNodes) n.childNodes.forEach(visit);
    };
    visit(root);
    return { nextNode: () => texts.shift() ?? null };
  };

  // Sanity: foreign nodes are not instanceof main-realm DOM constructors, and scroller.ownerDocument !== hostDoc
  assert.equal(scroller instanceof FakeNode, false);
  assert.equal(span instanceof FakeElement, false);
  assert.equal(foreignShadowRoot instanceof FakeShadowRoot, false);
  assert.notEqual(scroller.ownerDocument, hostDoc);

  // Native selection retargeted to shadowHost (outside container.contains)
  const nativeSel = {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => ({ commonAncestorContainer: shadowHost }),
    setBaseAndExtent: () => {},
    removeAllRanges: () => {},
  };
  hostDoc.getSelection = () => nativeSel;

  const selection = createPdfSelection({ scroller, renderOverlay: false, probeVectorInk: false });
  selection.registerPage({ page: 1, pageElement, textLayer });
  assert.equal(selection.getPageLayout(1)!.runs.length, 1, "foreign-realm span measured");
  assert.equal(textDocRangeCalls, 1, "uses textNode.ownerDocument.createRange() when ownerDocument differs");
  assert.equal(innerRangeCalls, 1);

  const fire = (target: any, type: string, init: Record<string, unknown> = {}) => {
    const event: any = {
      type,
      target,
      defaultPrevented: false,
      stopped: false,
      preventDefault: () => (event.defaultPrevented = true),
      stopPropagation: () => (event.stopped = true),
      ...init,
    };
    const path = target === hostDoc ? [hostDoc] : [target, scroller, hostDoc];
    for (const n of [...path].reverse()) if (!event.stopped) n.fire(event, true);
    for (const n of path) if (!event.stopped) n.fire(event, false);
    return event;
  };

  // pointerdown hits scroller (foreign target), while pointermove & pointerup arrive on composed hostDoc
  assert.equal(fire(textLayer, "mousedown", { button: 0 }).defaultPrevented, true);
  fire(textLayer, "pointerdown", { pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, clientX: 62, clientY: 67 });
  fire(hostDoc, "pointermove", { pointerId: 1, pointerType: "mouse", buttons: 1, clientX: 140, clientY: 67 });
  const due = frames;
  frames = new Map();
  for (const fn of due.values()) fn((clock += 16.667));
  fire(hostDoc, "pointerup", { pointerId: 1, pointerType: "mouse", buttons: 0, clientX: 140, clientY: 67 });

  assert.match(selection.getSelection()?.text ?? "", /^cross realm/);

  // Copy dispatched on hostDoc with commonAncestorContainer === shadowHost succeeds
  const copied = new Map<string, string>();
  const copyEv = fire(hostDoc, "copy", {
    composedPath: () => [textLayer, scroller, foreignShadowRoot, shadowHost, hostDoc.body],
    clipboardData: { setData: (t: string, v: string) => copied.set(t, v) },
  });
  assert.equal(copyEv.defaultPrevented, true);
  assert.match(copied.get("text/plain") ?? "", /^cross realm/);

  // Escape dispatched on hostDoc clears selection
  const escEv = fire(hostDoc, "keydown", { key: "Escape" });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(selection.getSelection(), null);

  selection.destroy();
  assert.equal(hostDoc.listeners.length, 0);
});
