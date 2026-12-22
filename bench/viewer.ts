/**
 * The page under test: the stock PDF.js `PDFViewer` with its own CSS.
 * `?mode=pdfjs` stops there, `?mode=textglide` adds one `attachTextglide()` call. Nothing else differs.
 */
import * as pdfjsLib from "pdfjs-dist";
import "pdfjs-dist/web/pdf_viewer.css";
import { attachTextglide, type TextglideAttachment } from "textglide";
import "textglide/styles.css";

Object.assign(globalThis, { pdfjsLib });
const { EventBus, PDFLinkService, PDFViewer } = await import("pdfjs-dist/web/pdf_viewer.mjs");
pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

const query = new URLSearchParams(location.search);
const container = document.createElement("div");
container.style.cssText = "position:absolute;inset:0;overflow:auto";
container.innerHTML = '<div class="pdfViewer"></div>';
document.body.append(container);

const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new PDFViewer({ container, eventBus, linkService });
linkService.setViewer(viewer);

const fired = (name: string) => new Promise((done) => eventBus.on(name, done, { once: true }));
const layer = () => container.querySelector<HTMLElement>(".textLayer")!;
const words = () => [...layer().querySelectorAll<HTMLElement>('span[role="presentation"]')];
let doc: pdfjsLib.PDFDocumentProxy;
let attachment: TextglideAttachment | null = null;

const bench = {
  async open() {
    doc = await pdfjsLib.getDocument({ url: query.get("pdf")! }).promise;
    await doc.getPage(1);
  },
  /** PDF.js's own work for the page: canvas and text layer. */
  async render() {
    const done = Promise.all([fired("pagerendered"), fired("textlayerrendered")]);
    eventBus.on("pagesinit", () => (viewer.currentScale = 1.125), { once: true });
    viewer.setDocument(doc);
    linkService.setDocument(doc);
    await done;
  },
  /** Everything textglide adds once per page. */
  async register() {
    if (query.get("mode") !== "textglide") return;
    attachment = attachTextglide(viewer as unknown as Parameters<typeof attachTextglide>[0]);
    const start = performance.now();
    while (!attachment.controller.getPageLayout(1)) {
      if (performance.now() - start > 5000) throw new Error("the page was not registered");
      await new Promise((next) => setTimeout(next));
    }
  },
  /** The text box and the first word, so both versions get the same mouse path over the same letters. */
  path() {
    const boxes = words().filter((w) => w.textContent!.trim()).map((w) => w.getBoundingClientRect());
    const first = boxes[0];
    return {
      from: [first.left + Math.min(6, first.width / 2), first.top + first.height / 2],
      left: Math.min(...boxes.map((b) => b.left)),
      right: Math.max(...boxes.map((b) => b.right)),
      bottom: Math.max(...boxes.map((b) => b.bottom)),
    };
  },
  textItems: () => words().length,
  selected: () => (attachment ? (attachment.controller.getSelection()?.text ?? "") : getSelection()!.toString()).length,
};

export type Bench = typeof bench;
Object.assign(window, { bench });
