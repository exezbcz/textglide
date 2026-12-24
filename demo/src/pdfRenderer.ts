import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import "pdfjs-dist/web/pdf_viewer.css";
import type { PdfTextItemLike, PdfTextStyles } from "textglide";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/** pdf_viewer.mjs reads the core library from a global. */
const loadViewerComponents = () => {
  Object.assign(globalThis, { pdfjsLib });
  return import("pdfjs-dist/web/pdf_viewer.mjs");
};

export type LoadedPdf = {
  doc: PDFDocumentProxy;
  numPages: number;
  pageSizes: Array<{ width: number; height: number }>;
  destroy: () => Promise<void>;
};

export async function loadPdfFromUrl(url: string): Promise<LoadedPdf> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch PDF (${res.status})`);
  const bytes = await res.arrayBuffer();
  return loadPdfFromBytes(bytes);
}

export async function loadPdfFromBytes(bytes: ArrayBuffer): Promise<LoadedPdf> {
  // The names of the fonts tell formulas from prose
  const task = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)), fontExtraProperties: true });
  const doc = await task.promise;
  const pageSizes: Array<{ width: number; height: number }> = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    pageSizes.push({ width: vp.width, height: vp.height });
  }
  return {
    doc,
    numPages: doc.numPages,
    pageSizes,
    destroy: async () => {
      try {
        await task.destroy();
      } catch {
        // Ignore teardown race
      }
    },
  };
}

export type PageRenderHandle = {
  done: Promise<{ items: PdfTextItemLike[]; styles: PdfTextStyles; textDivs: HTMLElement[] }>;
  cancel: () => void;
};

export function renderPdfPageToDom(options: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  canvas: HTMLCanvasElement;
  textLayer: HTMLElement;
  /** Use the viewer's own text layer, with every selection fix PDF.js ships. */
  official?: boolean;
}): PageRenderHandle {
  let cancelled = false;
  let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

  const done = (async () => {
    const page = await options.doc.getPage(options.pageNumber);
    if (cancelled) throw new Error("cancelled");

    const viewport = page.getViewport({ scale: options.scale });
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const cssWidth = Math.floor(viewport.width);
    const cssHeight = Math.floor(viewport.height);

    options.canvas.width = Math.floor(cssWidth * dpr);
    options.canvas.height = Math.floor(cssHeight * dpr);
    options.canvas.style.width = `${cssWidth}px`;
    options.canvas.style.height = `${cssHeight}px`;

    const ctx = options.canvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable");

    renderTask = page.render({
      canvas: options.canvas,
      canvasContext: ctx,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    await renderTask.promise;
    renderTask = null;
    if (cancelled) throw new Error("cancelled");

    if (options.official) {
      const { TextLayerBuilder } = await loadViewerComponents();
      const builder = new TextLayerBuilder({ pdfPage: page });
      // The viewer passes null here too, but the published types omit it
      await builder.render({ viewport, images: null } as unknown as Parameters<typeof builder.render>[0]);
      if (cancelled) throw new Error("cancelled");
      options.textLayer.replaceChildren(builder.div);
      return { items: [], styles: {}, textDivs: [] };
    }

    const textContent = await page.getTextContent();
    if (cancelled) throw new Error("cancelled");

    const staging = options.textLayer.ownerDocument.createElement("div");
    const layer = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container: staging,
      viewport,
    });
    await layer.render();
    if (cancelled) throw new Error("cancelled");

    // Stamp original item indices on spans before committing
    layer.textDivs.forEach((el, idx) => {
      if (el instanceof HTMLElement) {
        el.dataset.itemIndex = String(idx);
      }
    });

    options.textLayer.style.setProperty("--total-scale-factor", String(viewport.scale));
    options.textLayer.style.setProperty("--scale-round-x", "1px");
    options.textLayer.style.setProperty("--scale-round-y", "1px");
    options.textLayer.style.width = `${cssWidth}px`;
    options.textLayer.style.height = `${cssHeight}px`;
    options.textLayer.dataset.mainRotation = String(viewport.rotation);
    options.textLayer.replaceChildren(...Array.from(staging.childNodes));

    const items: PdfTextItemLike[] = [];
    for (const item of textContent.items) {
      if (typeof item === "object" && item !== null && "str" in item && typeof item.str === "string") {
        items.push(item);
      }
    }

    const textDivs = layer.textDivs.filter((el): el is HTMLElement => el instanceof HTMLElement);
    return { items, styles: textContent.styles, textDivs };
  })();

  return {
    done,
    cancel: () => {
      cancelled = true;
      renderTask?.cancel();
    },
  };
}
