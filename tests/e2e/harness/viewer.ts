// The stock PDF.js viewer with the one-line textglide adapter, as in the README.
import * as pdfjsLib from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import "textglide/styles.css";
import { attachTextglide } from "textglide";
import { latexCopy } from "textglide/latex";

Object.assign(globalThis, { pdfjsLib });
const { EventBus, PDFLinkService, PDFSinglePageViewer, PDFViewer } = await import("pdfjs-dist/web/pdf_viewer.mjs");
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

const query = new URLSearchParams(location.search);
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new (query.has("single") ? PDFSinglePageViewer : PDFViewer)({ container: document.getElementById("container") as HTMLDivElement, eventBus, linkService, enablePermissions: query.has("permissions") });
linkService.setViewer(viewer);

const attach = () =>
  attachTextglide(viewer, {
    enablePermissions: query.has("permissions"),
    ...(query.has("latex") ? { textWriter: latexCopy({ getPage: (n) => viewer.pdfDocument?.getPage(n) }) } : {}),
  });
/** `late` attaches once the first pages are on screen, `native` never does. */
let glide = query.has("native") || query.has("late") ? null : attach();

/** A plain PDF whose page N holds the lines "Page N line 1" to "Page N line 5". */
function longPdf(pages: number, word = "Page"): Uint8Array {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let i = 0; i < pages; i++) {
    const lines = [1, 2, 3, 4, 5].map((n) => `1 0 0 1 60 ${700 - n * 24} Tm (${word} ${i + 1} line ${n}) Tj`).join("\n");
    const stream = `BT /F1 14 Tf\n${lines}\nET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 780] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

/** `long:30` and `other:3` build a document here; anything else is a URL. */
async function open(source: string): Promise<void> {
  const built = /^(long|other):(\d+)$/.exec(source);
  const doc = await pdfjsLib.getDocument(built ? { data: longPdf(Number(built[2]), built[1] === "long" ? "Page" : "Other") } : { url: source, fontExtraProperties: query.has("latex") }).promise;
  if (query.has("forbidCopy")) {
    // An array in PDF.js 5, a Set in PDF.js 6
    const [print, older] = [[pdfjsLib.PermissionFlag.PRINT], parseInt(pdfjsLib.version) < 6];
    doc.getPermissions = async () => (older ? print : new Set(print)) as never;
  }
  const rendered = new Promise<void>((resolve) => eventBus.on("textlayerrendered", () => resolve(), { once: true }));
  viewer.setDocument(doc);
  linkService.setDocument(doc);
  await rendered;
}

/** Client box of the first occurrence of `needle` inside one span of a page's text layer. */
function box(page: number, needle: string): { x: number; y: number; w: number; h: number } | null {
  const layer = document.querySelector(`.page[data-page-number="${page}"] .textLayer`);
  if (!layer) return null;
  const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const at = n.data.indexOf(needle);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(n, at);
    range.setEnd(n, at + needle.length);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  return null;
}

/** Pages on which PDF.js 6 is showing boxes of its own for the selection. */
const pdfjsBoxes = () => [...document.querySelectorAll<HTMLElement>(".page")].filter((p) => p.querySelector(".canvasWrapper > .selection")?.getClientRects().length).map((p) => Number(p.dataset.pageNumber));

/** How many frames showed those boxes since the page opened. */
let framesWithBoxes = 0;
(function sample() {
  if (pdfjsBoxes().length) framesWithBoxes++;
  requestAnimationFrame(sample);
})();

const api = {
  open,
  box,
  viewer,
  detach: () => glide?.detach(),
  overlays: () => [...document.querySelectorAll<HTMLElement>(".page")].filter((p) => p.querySelector('.textglide-overlay path[d]:not([d=""])')).map((p) => Number(p.dataset.pageNumber)),
  pdfjsBoxes,
  framesWithBoxes: () => framesWithBoxes,
  text: () => glide?.controller.getSelection()?.text ?? null,
  incomplete: () => glide?.controller.getSelection()?.incompletePages ?? null,
  registered: (page: number) => Boolean(glide?.controller.getPageLayout(page)),
};
export type ViewerHarness = typeof api;
Object.assign(window, { v: api });
await open(query.get("pdf") ?? "/samples/two-column-paper.pdf");
if (query.has("late")) glide = attach();
Object.assign(window, { ready: true });
