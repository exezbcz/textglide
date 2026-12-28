/** One page of a PDF for scripts/record-demo.mjs, in PDF.js's own text layer (?side=pdfjs) or with textglide over it. */
import * as pdfjsLib from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import "textglide/styles.css";
import "katex/dist/katex.min.css";
import katex from "katex";
import { attachTextglide } from "textglide";
import { latexCopy } from "textglide/latex";

Object.assign(globalThis, { pdfjsLib });
pdfjsLib.GlobalWorkerOptions.workerSrc = worker;
const { EventBus, PDFLinkService, PDFViewer } = await import("pdfjs-dist/web/pdf_viewer.mjs");

const query = new URLSearchParams(location.search);
const host = document.querySelector<HTMLDivElement>("#host")!;
host.style.cssText = "position:absolute;inset:0;overflow:auto";
host.innerHTML = '<div class="pdfViewer removePageBorders"></div>';
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new PDFViewer({ container: host, eventBus, linkService });
linkService.setViewer(viewer);
if (query.get("side") === "textglide") attachTextglide(viewer, { textWriter: latexCopy({ getPage: (n: number) => viewer.pdfDocument?.getPage(n) }) });
eventBus.on("pagesinit", () => (viewer.currentScale = Number(query.get("scale")) * 0.75));
const doc = await pdfjsLib.getDocument({ url: query.get("pdf")!, fontExtraProperties: true }).promise;
const drawn = new Promise((done) => eventBus.on("textlayerrendered", done));
viewer.setDocument(doc);
linkService.setDocument(doc);
await drawn;

Object.assign(window, {
  outline: () => [...document.querySelectorAll(".textglide-overlay path")].map((path) => path.getAttribute("d")).join(" "),
  /** The path that PDF.js itself draws for a selection, from shares of the page to pixels. */
  boxes: () => {
    const { width, height } = document.querySelector(".textLayer")!.getBoundingClientRect();
    const d = document.querySelector(".selection path")?.getAttribute("d") ?? "";
    if (/[^\sMhvHVZz\d.e-]/.test(d)) throw new Error(`Unknown commands in ${d.slice(0, 200)}`);
    const px = (share: string, size: number) => String(+(Number(share) * size).toFixed(2));
    return d.replace(/M\s*(\S+)[\s,]+([^\s,a-zA-Z]+)/g, (_, x, y) => `M${px(x, width)} ${px(y, height)}`).replace(/([hH])\s*(-?[\d.e-]+)/g, (_, c, x) => c + px(x, width)).replace(/([vV])\s*(-?[\d.e-]+)/g, (_, c, y) => c + px(y, height)).replace(/\s+(?=[MhvHVZz])/g, "");
  },
  /** How many pieces of text are selected. */
  pieces: () => {
    const range = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0) : null;
    return range && !range.collapsed ? [...document.querySelectorAll(".textLayer span[role=presentation]")].filter((span) => range.intersectsNode(span) && span.textContent!.trim()).length : 0;
  },
  formula: (tex: string) => {
    host.style.cssText = "";
    host.innerHTML = `<div id="formula">${katex.renderToString(tex, { displayMode: true, throwOnError: true })}</div>`;
    return document.fonts.ready.then(() => {});
  },
  ready: true,
});
