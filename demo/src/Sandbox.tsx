import { useCallback, useEffect, useRef, useState } from "react";
import { UploadSimple } from "@phosphor-icons/react";
import type { PdfSelectionController } from "textglide";
import { latexCopy } from "textglide/latex";
import { PdfPane, SIDES, type MakeWriter, type Side } from "./PdfPane";
import { loadPdfFromBytes, loadPdfFromUrl, type LoadedPdf } from "./pdfRenderer";
import { selectWithBrowser, selectWithTextglide } from "./preselect";
import { cn, SegmentedControl, Shell } from "./ui/tuffui";

/** `shown` is selected on both sides until the visitor drags, so the difference is there on arrival. */
const SAMPLES = {
  "equation.pdf": { label: "Equation", shown: ["weights of", "numbers in"] },
  "columns.pdf": { label: "Two columns", shown: ["Browsers", "at all."] },
  "browser-export.pdf": { label: "Web page", shown: ["Adam also", "near zero."] },
} as const;
type Sample = keyof typeof SAMPLES;

/** Formulas copy as LaTeX on the right. The names of the fonts tell them from prose. */
const makeWriter: MakeWriter = (getPage) => latexCopy({ getPage });
const FOR_LATEX = { fontExtraProperties: true };

/** The same PDF twice: PDF.js on the left, PDF.js with textglide on the right. */
export function Sandbox() {
  const [source, setSource] = useState<Sample | File>("equation.pdf");
  const [pdf, setPdf] = useState<{ doc: LoadedPdf; source: Sample | File } | null>(null);
  const [error, setError] = useState("");
  const [side, setSide] = useState<Side>("pdfjs"); // the half a phone shows
  const [dropping, setDropping] = useState(false);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const scrolling = useRef<HTMLDivElement | null>(null);
  const touched = useRef(false);
  const plain = useRef<HTMLElement | null>(null); // the text layer of PDF.js
  const onScreen = useRef<Sample | File | null>(null);

  const open = (next: Sample | File) => {
    setError("");
    setSource(next);
  };

  useEffect(() => {
    if (source === onScreen.current) return;
    let stale = false;
    touched.current = false;
    const load = typeof source === "string" ? loadPdfFromUrl(`${import.meta.env.BASE_URL}samples/${source}`, FOR_LATEX) : source.arrayBuffer().then((bytes) => loadPdfFromBytes(bytes, FOR_LATEX));
    load.then(
      (doc) => {
        if (stale) return void doc.destroy();
        for (const pane of [left.current, right.current]) pane?.scrollTo(0, 0);
        onScreen.current = source;
        setPdf({ doc, source });
      },
      () => {
        if (stale) return;
        setError(`${typeof source === "string" ? source : source.name} could not be opened. Is it a PDF without a password?`);
        // The tab names what is on screen, and that is still the PDF from before
        if (onScreen.current) setSource(onScreen.current);
      },
    );
    return () => void (stale = true);
  }, [source]);
  // The PDF on screen stays open until the next one has replaced it, or for good if that one cannot be opened
  useEffect(() => () => void pdf?.doc.destroy(), [pdf]);

  const shown = pdf && typeof pdf.source === "string" ? SAMPLES[pdf.source].shown : null;
  const onPageReady = useCallback(
    (layer: HTMLElement, controller: PdfSelectionController | null) => {
      if (!shown || touched.current) return;
      if (controller) selectWithTextglide(controller, shown);
      else plain.current = layer;
      // The browser has one selection for the whole page, and textglide has just taken it. PDF.js shows nothing without it
      if (plain.current?.isConnected) selectWithBrowser(plain.current, shown);
    },
    [shown],
  );

  /** Both halves show the same part of the page. */
  const follow = useCallback((from: HTMLDivElement) => {
    if (scrolling.current && scrolling.current !== from) return;
    const to = from === left.current ? right.current : left.current;
    if (!to) return;
    scrolling.current = from;
    to.scrollTo(from.scrollLeft, from.scrollTop);
    requestAnimationFrame(() => (scrolling.current = null));
  }, []);

  return (
    <div
      className="relative flex h-full flex-col gap-3"
      onDragOver={(e) => {
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropping(false);
        const file = e.dataTransfer.files[0];
        if (file) open(file);
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
        <Shell className="flex max-w-full items-center gap-1 rounded-full">
          <SegmentedControl
            label="Sample PDF"
            value={typeof source === "string" ? source : null}
            onChange={open}
            options={(Object.keys(SAMPLES) as Sample[]).map((file) => ({ value: file, label: SAMPLES[file].label }))}
          />
          <label className={cn("button-quiet has-focus-visible:outline-2 max-[359px]:hidden", typeof source !== "string" && "text-foreground")} title="The file stays on your computer">
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) open(file);
                e.target.value = "";
              }}
            />
            <UploadSimple size={14} />
            <span className="max-w-32 truncate max-sm:hidden">{typeof source === "string" ? "Open PDF" : source.name}</span>
            <span className="sr-only sm:hidden">Open PDF</span>
          </label>
        </Shell>
        <Shell className="rounded-full md:hidden">
          <SegmentedControl label="Show" value={side} onChange={setSide} options={(Object.keys(SIDES) as Side[]).map((s) => ({ value: s, label: SIDES[s].title }))} />
        </Shell>
      </div>

      <div
        className="relative flex min-h-0 flex-1 gap-3"
        onPointerDownCapture={() => {
          touched.current = true;
          setError("");
        }}
      >
        <PdfPane side="pdfjs" pdf={pdf?.doc ?? null} scrollerRef={left} onScroll={follow} onPageReady={onPageReady} className={cn(side !== "pdfjs" && "max-md:hidden")} />
        <PdfPane side="textglide" pdf={pdf?.doc ?? null} scrollerRef={right} onScroll={follow} onPageReady={onPageReady} makeWriter={makeWriter} className={cn(side !== "textglide" && "max-md:hidden")} />
        {/* At the top, right below the tabs: the panes can be higher than the window */}
        {error && (
          <p role="alert" className="absolute top-3 left-1/2 z-10 w-max max-w-[90%] -translate-x-1/2 rounded-[18px] bg-foreground px-4 py-2 text-center text-[13px] wrap-anywhere text-white">
            {error}
          </p>
        )}
      </div>

      {dropping && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-[20px] bg-surface/90 text-[15px] font-medium shadow-[inset_0_0_0_2px_var(--brand)]">
          Drop your PDF. It stays on your computer.
        </div>
      )}
    </div>
  );
}
