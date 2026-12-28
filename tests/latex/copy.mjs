/** Copies from a PDF file the way the browser does, without a browser. */
import fs from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { buildPageLayoutFromTextContent, extractSliceText, joinMultiPageText } from "../../packages/core/src/index.ts";
import { latexCopy } from "../../packages/core/src/latex/index.ts";

export const openPdf = (file, options = {}) =>
  getDocument({ data: typeof file === "string" ? new Uint8Array(fs.readFileSync(file)) : file, verbosity: 0, fontExtraProperties: true, ...options }).promise;

export async function layoutOf(pdf, pageNumber, options = { disableNormalization: true }, view = { scale: 1 }) {
  const page = await pdf.getPage(pageNumber);
  return buildPageLayoutFromTextContent(pageNumber, await page.getTextContent(options), page.getViewport(view));
}

/** The place of the nth occurrence of a text in a page's runs, before or after it. */
export function find(layout, text, { after = false, nth = 0 } = {}) {
  for (const [run, { text: own }] of layout.runs.entries()) {
    for (let at = own.indexOf(text); at >= 0; at = own.indexOf(text, at + 1)) if (nth-- === 0) return { run, offset: at + (after ? text.length : 0) };
  }
  throw new Error(`no "${text}" on the page: ${layout.runs.map((r) => r.text).join("|")}`);
}

/** Everything on a page, or the part between two places. */
export async function copyPage(pdf, pageNumber, { latex = false, report, layout, from, to, writer, options = {} } = {}) {
  layout ??= await layoutOf(pdf, pageNumber);
  const last = layout.runs.length - 1;
  if (last < 0) return "";
  const range = {
    startRun: from?.run ?? 0,
    startOffset: from?.offset ?? 0,
    endRun: to?.run ?? last,
    endOffset: to?.offset ?? layout.runs[last].text.length,
  };
  const plain = () => extractSliceText(layout, range.startRun, range.startOffset, range.endRun, range.endOffset, options).text;
  if (!latex) return plain();
  if (!writer) await (writer = latexCopy({ getPage: (n) => pdf.getPage(n), onPage: report })).prepare([layout]);
  return writer.write(layout, range, options) ?? plain();
}

/** The body of a .tex file, and the text copied from all pages of the PDF beside it. */
export async function copyDocument(file) {
  const source = fs.readFileSync(file, "utf8").replace(/^[\s\S]*?\\begin\{document\}/u, "").replace(/\\end\{document\}[\s\S]*$/u, "");
  return { source, ...(await copyPdf(file.replace(/\.tex$/u, ".pdf"))) };
}

/** The text of all pages of a PDF, copied in one selection over all of them. */
export async function copyPdf(file, { latex = true } = {}) {
  const pdf = await openPdf(file);
  const pages = [];
  const layouts = [];
  for (let n = 1; n <= pdf.numPages; n++) layouts.push(await layoutOf(pdf, n));
  const writer = latex && latexCopy({ getPage: (n) => pdf.getPage(n), maxPages: pdf.numPages });
  if (writer) await writer.prepare(layouts);
  // Like the viewer, which knows every page of the selection
  const options = { pages: layouts };
  for (const layout of layouts) pages.push(await copyPage(pdf, layout.page, { latex, layout, writer, options }));
  await pdf.loadingTask.destroy();
  return { copied: joinMultiPageText(pages, options), pages: pages.length };
}
