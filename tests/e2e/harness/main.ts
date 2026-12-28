/**
 * Minimal PDF.js viewer used only by the browser specs.
 *
 * Query parameters:
 *   doc      latex-splines | two-column-paper | edge-cases, or a synthetic page set
 *            (interleaved | shortline) with exactly known geometry
 *   scale    initial zoom (default 1)
 *   canvas   early (default) | late: register pages first, paint only on `h.paintCanvases()`
 *   virtual  1: mount only pages that intersect the viewport, unmount the rest
 *   hidden   1: the scroller is display:none until `h.show()`
 *   viewercopy  1: add the `copy` handler PDF.js's TextLayerBuilder puts on every text layer
 *   latex    1: copy formulas as LaTeX | noextra: the same, with PDF.js not asked for its fonts' details
 *   pages    comma-separated pages to mount at first (default: all)
 */
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { createPdfSelection, type DocumentSelection } from "textglide";
import { latexCopy } from "textglide/latex";
import "textglide/styles.css";
import { SYNTHETIC, type SyntheticPage } from "./synthetic.ts";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const params = new URLSearchParams(location.search);
const docName = params.get("doc") ?? "latex-splines";
const lateCanvas = params.get("canvas") === "late";
const virtual = params.get("virtual") === "1";
const viewerCopy = params.get("viewercopy") === "1";
const withoutDivs = params.get("textdivs") === "none";
const synthetic: SyntheticPage[] | undefined = SYNTHETIC[docName];

const scroller = document.getElementById("scroller") as HTMLDivElement;
const stack = document.getElementById("stack") as HTMLDivElement;
if (params.get("hidden") === "1") scroller.style.display = "none";

type EventLog = {
  type: "change" | "complete" | "clear";
  dragging: boolean;
  text: string | null;
  anchor: string | null;
  focus: string | null;
};
const events: EventLog[] = [];
const log = (type: EventLog["type"], sel: DocumentSelection | null) =>
  events.push({
    type,
    dragging: Boolean(sel?.isDragging),
    text: sel && !sel.isDragging ? sel.text : null,
    anchor: sel ? `${sel.anchor.page}:${sel.anchor.runIndex}:${sel.anchor.offset}` : null,
    focus: sel ? `${sel.focus.page}:${sel.focus.runIndex}:${sel.focus.offset}` : null,
  });

const latex = params.get("latex");
const ctrl = createPdfSelection({
  scroller,
  textWriter: latex ? latexCopy({ getPage: (n) => pdf?.getPage(n) }) : undefined,
  onChange: (s) => log("change", s),
  onComplete: (s) => log("complete", s),
  onClear: () => log("clear", null),
});

let scale = Number(params.get("scale") ?? 1);
let pdf: pdfjs.PDFDocumentProxy | null = null;
let pageCount = 0;
const pageEls = new Map<number, HTMLDivElement>();

type Mounted = {
  textLayer: HTMLDivElement;
  canvas: HTMLCanvasElement; items: Array<{ str?: string; hasEOL?: boolean }>;
  /** Text div for each source item index. */
  divs: Map<number, HTMLElement>;
  paint: () => Promise<void>;
  unregister: () => void;
};
const mounted = new Map<number, Mounted>();
const mounting = new Map<number, Promise<void>>();

async function baseSize(n: number): Promise<{ width: number; height: number }> {
  if (synthetic) return { width: synthetic[n - 1].width, height: synthetic[n - 1].height };
  const vp = (await pdf!.getPage(n)).getViewport({ scale: 1 });
  return { width: vp.width, height: vp.height };
}

async function sizePage(n: number): Promise<void> {
  const s = await baseSize(n);
  const el = pageEls.get(n)!;
  el.style.width = `${Math.floor(s.width * scale)}px`;
  el.style.height = `${Math.floor(s.height * scale)}px`;
}

function prepareLayer(w: number, h: number, rotation: number): HTMLDivElement {
  const layer = document.createElement("div");
  layer.setAttribute("data-pdf-text-layer", "");
  layer.dataset.mainRotation = String(rotation);
  layer.style.setProperty("--total-scale-factor", String(scale));
  layer.style.setProperty("--scale-round-x", "1px");
  layer.style.setProperty("--scale-round-y", "1px");
  layer.style.width = `${w}px`;
  layer.style.height = `${h}px`;
  return layer;
}

async function doMount(n: number): Promise<void> {
  const pageEl = pageEls.get(n)!;
  const dpr = Math.max(1, devicePixelRatio || 1);
  const size = await baseSize(n);
  const w = Math.floor(size.width * scale);
  const h = Math.floor(size.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  let textLayer: HTMLDivElement;
  let items: Array<{ str?: string; hasEOL?: boolean }>;
  let textDivs: HTMLElement[];
  let paint: () => Promise<void>;
  const divs = new Map<number, HTMLElement>();

  if (synthetic) {
    textLayer = prepareLayer(w, h, 0);
    const spec = synthetic[n - 1];
    items = spec.runs.map((r) => ({ str: r.text, hasEOL: false }));
    textDivs = spec.runs.map((r, i) => {
      const span = document.createElement("span");
      span.textContent = r.text;
      span.style.left = `${r.x * scale}px`;
      span.style.top = `${r.y * scale}px`;
      span.style.fontFamily = "Arial, Helvetica, sans-serif";
      span.style.setProperty("--font-height", `${r.size}px`);
      divs.set(i, span);
      textLayer.append(span);
      return span;
    });
    paint = async () => {
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, size.width, size.height);
      ctx.fillStyle = "#111";
      ctx.textBaseline = "top";
      for (const r of spec.runs) {
        ctx.font = `${r.size}px Arial, Helvetica, sans-serif`;
        ctx.fillText(r.text, r.x, r.y);
      }
    };
  } else {
    const page = await pdf!.getPage(n);
    const viewport = page.getViewport({ scale });
    textLayer = prepareLayer(w, h, viewport.rotation);
    const content = await page.getTextContent();
    const layer = new pdfjs.TextLayer({ textContentSource: content, container: textLayer, viewport });
    await layer.render();
    items = content.items as Array<{ str?: string; hasEOL?: boolean }>;
    textDivs = layer.textDivs;
    let ordinal = 0;
    items.forEach((it, i) => {
      if (typeof it.str === "string") divs.set(i, textDivs[ordinal++]);
    });
    paint = async () => {
      await page.render({
        canvas,
        canvasContext: canvas.getContext("2d")!,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      }).promise;
    };
  }

  if (viewerCopy) {
    // Same as pdfjs-dist/web/pdf_viewer.mjs, TextLayerBuilder.#bindMouse.
    textLayer.addEventListener("copy", (event) => {
      event.clipboardData!.setData("text/plain", pdfjs.normalizeUnicode(getSelection()!.toString()));
      event.preventDefault();
      event.stopPropagation();
    });
  }

  if (!lateCanvas) await paint();
  await sizePage(n);
  pageEl.replaceChildren(canvas, textLayer);
  const unregister = ctrl.registerPage({ page: n, pageElement: pageEl, textLayer, canvas, items, ...(withoutDivs ? {} : { textDivs }) });
  mounted.set(n, { textLayer, canvas, items, divs, paint, unregister });
}

function mountPage(n: number): Promise<void> {
  if (mounted.has(n)) return Promise.resolve();
  let job = mounting.get(n);
  if (!job) {
    job = doMount(n).finally(() => mounting.delete(n));
    mounting.set(n, job);
  }
  return job;
}

function unmountPage(n: number): void {
  const m = mounted.get(n);
  if (!m) return;
  m.unregister();
  mounted.delete(n);
  pageEls.get(n)!.replaceChildren();
}

async function syncVirtual(): Promise<void> {
  const box = scroller.getBoundingClientRect();
  const jobs: Promise<void>[] = [];
  for (const [n, el] of pageEls) {
    const r = el.getBoundingClientRect();
    if (r.bottom > box.top - 40 && r.top < box.bottom + 40) jobs.push(mountPage(n));
    else unmountPage(n);
  }
  await Promise.all(jobs);
}

function runs(n: number) {
  const layout = ctrl.getPageLayout(n);
  const el = pageEls.get(n)!;
  if (!layout) return [];
  const f = (mounted.get(n)?.textLayer ?? el).getBoundingClientRect();
  return layout.runs.map((r) => ({
    runIndex: r.runIndex,
    itemIndex: r.itemIndex,
    text: r.text,
    itemText: mounted.get(n)?.items[r.itemIndex]?.str,
    lineId: r.lineId,
    blockId: r.blockId,
    paragraphId: r.paragraphId,
    background: r.isBackground,
    vertical: r.vertical,
    rotated: r.rotated,
    x: f.left + r.rect.x * f.width,
    y: f.top + r.rect.y * f.height,
    w: r.rect.width * f.width,
    h: r.rect.height * f.height,
  }));
}

/** Client-space box of one character, measured from the live text layer. */
function charBox(n: number, runIndex: number, offset: number) {
  const run = ctrl.getPageLayout(n)!.runs[runIndex];
  const div = mounted.get(n)!.divs.get(run.itemIndex)!;
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  const node = walker.nextNode() as Text;
  const range = document.createRange();
  range.setStart(node, run.sourceOffset + offset);
  range.setEnd(node, run.sourceOffset + offset + 1);
  const b = range.getBoundingClientRect();
  return { x: b.left, y: b.top, w: b.width, h: b.height };
}

/** Client-space position of a caret (x at the boundary, y at the line's middle). */
function caretPoint(c: { page: number; runIndex: number; offset: number }) {
  const len = ctrl.getPageLayout(c.page)!.runs[c.runIndex].text.length;
  const atEnd = c.offset >= len;
  const b = charBox(c.page, c.runIndex, atEnd ? len - 1 : c.offset);
  return { x: atEnd ? b.x + b.w : b.x, y: b.y + b.h / 2 };
}

function scrollToPage(n: number, dy = -16): void {
  scroller.scrollTop = pageEls.get(n)!.offsetTop + dy;
}

function overlayPath(n: number): SVGPathElement | null {
  const svg = pageEls.get(n)!.querySelector<SVGSVGElement>("svg.textglide-overlay");
  if (!svg || svg.style.display === "none") return null;
  const path = svg.querySelector<SVGPathElement>("path[d]");
  return path?.getAttribute("d") ? path : null;
}

/** Client-space bounding box of the painted silhouette, or null when nothing is painted. */
function overlayBox(n: number) {
  const path = overlayPath(n);
  if (!path) return null;
  const b = path.getBoundingClientRect();
  return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
}

function painted(n: number, x: number, y: number): boolean {
  const path = overlayPath(n);
  if (!path) return false;
  const p = new DOMPoint(x, y).matrixTransform(path.getScreenCTM()!.inverse());
  return path.isPointInFill(p);
}

function selection() {
  const s = ctrl.getSelection();
  if (!s) return null;
  return {
    text: s.text,
    anchor: { ...s.anchor },
    focus: { ...s.focus },
    start: { ...s.start },
    end: { ...s.end },
    dragging: s.isDragging,
    pages: s.pages.map((p) => ({
      page: p.page,
      start: { ...p.start },
      end: { ...p.end },
      text: p.text,
    })),
  };
}

/** Put a real link over a run, the way PDF.js's annotation layer does. */
function addLink(n: number, runIndex: number): void {
  const pageEl = pageEls.get(n)!;
  const f = pageEl.getBoundingClientRect();
  const r = runs(n)[runIndex];
  const layer = document.createElement("div");
  layer.className = "annotationLayer";
  layer.innerHTML = `<section class="linkAnnotation"><a href="#clicked"></a></section>`;
  const section = layer.firstElementChild as HTMLElement;
  section.style.left = `${r.x - f.left}px`;
  section.style.top = `${r.y - f.top}px`;
  section.style.width = `${r.w}px`;
  section.style.height = `${r.h}px`;
  pageEl.append(layer);
}

const h = {
  ctrl,
  events,
  scroller,
  runs,
  charBox,
  caretPoint,
  scrollToPage,
  overlayBox,
  painted,
  selection,
  addLink,
  mountPage,
  unmountPage,
  mountedPages: () => [...mounted.keys()].sort((a, b) => a - b),
  pageCount: () => pageCount,
  paintCanvases: () => Promise.all([...mounted.values()].map((m) => m.paint())),
  show: () => {
    scroller.style.display = "";
  },
  setScale: async (next: number) => {
    scale = next;
    const live = [...mounted.keys()];
    for (const n of pageEls.keys()) await sizePage(n);
    for (const n of live) {
      unmountPage(n);
      await mountPage(n);
    }
  },
  /** Whether this version of PDF.js tells the names of fonts without `fontExtraProperties`. */
  tellsFontNames: async () => {
    const page = await pdf!.getPage(1);
    const { fnArray, argsArray } = await page.getOperatorList();
    const id = argsArray[fnArray.indexOf(pdfjs.OPS.setFont)][0];
    const font = await new Promise<{ name?: string }>((done) => void page.commonObjs.get(id, done));
    return Boolean(font.name);
  },
  ready: (async () => {
    if (synthetic) pageCount = synthetic.length;
    else {
      const data = await (await fetch(`/samples/${docName}.pdf`)).arrayBuffer();
      pdf = await pdfjs.getDocument({ data: new Uint8Array(data), fontExtraProperties: latex === "1" }).promise;
      pageCount = pdf.numPages;
    }
    for (let n = 1; n <= pageCount; n++) {
      const el = document.createElement("div");
      el.className = "page";
      el.dataset.pageNumber = String(n);
      pageEls.set(n, el);
      stack.append(el);
      await sizePage(n);
    }
    if (virtual) {
      await syncVirtual();
      scroller.addEventListener("scroll", () => void syncVirtual());
    } else {
      const wanted = params.get("pages")?.split(",").map(Number) ?? [...pageEls.keys()];
      for (const n of wanted) await mountPage(n);
    }
    return true;
  })(),
};

export type Harness = typeof h;
(window as unknown as { h: Harness }).h = h;
