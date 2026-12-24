import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Copy, UploadSimple } from "@phosphor-icons/react";
import katex from "katex";
import { extractSliceText, joinMultiPageText, type DocCaret, type DocumentSelection, type PdfSelectionController } from "textglide";
import { latexCopy } from "textglide/latex";
import { PdfPane, type MakeWriter } from "./PdfPane";
import { loadPdfFromBytes, loadPdfFromUrl, type LoadedPdf } from "./pdfRenderer";
import { Button, cn, Panel, SegmentedControl, Shell } from "./ui/tuffui";

/** Each one selects from the first words up to, but not including, the second. */
const EXAMPLES = {
  softmax: { label: "Softmax", file: "equation.pdf", from: "Row", before: "3.3" },
  matrix: { label: "Matrix", file: "equation.pdf", from: "The weights of", before: "Row" },
  attention: { label: "Attention", file: "latex-paper.pdf", from: "Each query", before: "Without the" },
  adam: { label: "Adam", file: "browser-export.pdf", from: "Adam also", before: "The hats" },
} as const;
type Example = keyof typeof EXAMPLES;

const makeWriter: MakeWriter = (getPage) => latexCopy({ getPage });
/** The names of the fonts tell formulas from prose. */
const FOR_LATEX = { fontExtraProperties: true };

const HOW_TO_COPY = matchMedia("(pointer: coarse)").matches ? "tap Copy" : `press ${/Mac/.test(navigator.platform) ? "⌘C" : "Ctrl+C"}`;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

type Piece = { text: string; math?: string; display?: boolean };

/** Splits copied text into prose and formulas. */
function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const found of text.matchAll(/\$\$([^]+?)\$\$|(?<!\\)\$((?:\\[^]|[^$\\])+)\$/g)) {
    if (found.index > at) pieces.push({ text: text.slice(at, found.index) });
    pieces.push({ text: found[0], math: found[1] ?? found[2], display: found[1] !== undefined });
    at = found.index + found[0].length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces;
}

/** The copied text as any program that knows LaTeX would show it. KaTeX gets exactly what is on the clipboard. */
function Rendered({ pieces }: { pieces: Piece[] }) {
  return pieces.map(({ text, math, display }, i) => {
    if (math === undefined) return <span key={i} className="whitespace-pre-line">{(pieces[i - 1]?.display ? text.trimStart() : text).replaceAll("\\$", "$")}</span>;
    try {
      const html = katex.renderToString(math, { displayMode: display, throwOnError: true });
      return <span key={i} className={cn(display && "block overflow-x-auto overflow-y-hidden text-[1.3em]")} dangerouslySetInnerHTML={{ __html: html }} />;
    } catch (error) {
      return <span key={i} role="alert" className="text-red-700">{`This formula does not render: ${(error as Error).message}`}</span>;
    }
  });
}

/** What the same selection copies as when the option is off. */
const plainText = (selection: DocumentSelection, controller: PdfSelectionController) =>
  joinMultiPageText(
    selection.pages.map(({ page, start, end }) => {
      const layout = controller.getPageLayout(page);
      return layout ? extractSliceText(layout, start.runIndex, start.offset, end.runIndex, end.offset).text : "";
    }),
  );

/** Selects the words of an example the way a drag would, a few letters at a time. Returns what stops it. */
function glide(controller: PdfSelectionController, { from, before }: { from: string; before: string }): () => void {
  const runs = controller.getPageLayout(1)?.runs ?? [];
  const first = runs.findIndex((run) => run.text.includes(from));
  const end = runs.findIndex((run, i) => i > first && run.text.includes(before));
  if (first < 0 || end < 0) return () => {};
  const caret = (runIndex: number, offset: number): DocCaret => ({ page: 1, runIndex, itemIndex: runs[runIndex].itemIndex, offset });
  const start = caret(first, runs[first].text.indexOf(from));
  const stops: DocCaret[] = [];
  for (let i = first; i < end; i++) {
    for (let offset = i === first ? start.offset + 4 : 4; offset < runs[i].text.length; offset += 4) stops.push(caret(i, offset));
    stops.push(caret(i, runs[i].text.length));
  }
  if (calm.matches) {
    controller.setSelection(start, stops.at(-1)!);
    return () => {};
  }
  const began = performance.now();
  let frame = requestAnimationFrame(function step(now) {
    const t = Math.min(1, Math.max(0, now - began) / 1500);
    controller.setSelection(start, stops[Math.round((1 - (1 - t) ** 2) * (stops.length - 1))]);
    if (t < 1) frame = requestAnimationFrame(step);
  });
  return () => cancelAnimationFrame(frame);
}

function Card({ title, aside, className, children }: { title: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Shell className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 pr-1 pl-4 text-[13px] font-medium">
        <h2 className="text-[13px] leading-normal tracking-normal">{title}</h2>
        {aside}
      </div>
      <Panel className="min-h-0 flex-1 overflow-auto p-4">{children}</Panel>
    </Shell>
  );
}

export function LatexPreview() {
  const [source, setSource] = useState<Example | File>("softmax");
  const [pdf, setPdf] = useState<LoadedPdf | null>(null);
  const [ready, setReady] = useState<LoadedPdf | null>(null);
  const [error, setError] = useState("");
  const [copy, setCopy] = useState({ latex: "", plain: "" });
  const [copied, setCopied] = useState("");
  const controller = useRef<PdfSelectionController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stop = useRef(() => {});
  const waits = useRef(0);

  const file = typeof source === "string" ? EXAMPLES[source].file : source;
  useEffect(() => {
    let stale = false;
    window.clearTimeout(waits.current);
    setError("");
    setReady(null);
    setCopy({ latex: "", plain: "" });
    const load = typeof file === "string" ? loadPdfFromUrl(`${import.meta.env.BASE_URL}samples/${file}`, FOR_LATEX) : file.arrayBuffer().then((bytes) => loadPdfFromBytes(bytes, FOR_LATEX));
    load.then(
      (doc) => {
        if (stale) return void doc.destroy();
        scroller.current?.scrollTo(0, 0);
        setPdf(doc);
      },
      () => !stale && setError("That file could not be opened. Is it a PDF without a password?"),
    );
    return () => void (stale = true);
  }, [file]);
  useEffect(() => () => void pdf?.destroy(), [pdf]);

  const onPageReady = useCallback(
    (_: HTMLElement, from: PdfSelectionController | null) => {
      controller.current = from;
      setReady(pdf);
    },
    [pdf],
  );
  useEffect(() => {
    if (!ready || !controller.current || typeof source !== "string") return;
    stop.current = glide(controller.current, EXAMPLES[source]);
    return () => stop.current();
  }, [ready, source]);

  const onSelection = useCallback((selection: DocumentSelection | null) => {
    window.clearTimeout(waits.current);
    const from = controller.current;
    if (!selection || !from) return setCopy({ latex: "", plain: "" });
    const plain = plainText(selection, from);
    // The first selection on a page comes before the page was read, so its text can still change. A long PDF takes seconds
    const show = (after: number) => {
      const latex = selection.text;
      setCopy((shown) => (shown.latex === latex && shown.plain === plain ? shown : { latex, plain }));
      if (after < 8000) waits.current = window.setTimeout(show, after, after * 2);
    };
    show(30);
  }, []);

  // Runs after textglide has answered the copy, and takes what it really put on the clipboard
  useEffect(() => {
    const onCopy = (event: ClipboardEvent) => event.defaultPrevented && setCopied(event.clipboardData?.getData("text/plain") ?? "");
    document.addEventListener("copy", onCopy, true);
    return () => document.removeEventListener("copy", onCopy, true);
  }, [ready]);
  useEffect(() => {
    const timer = window.setTimeout(setCopied, 1800, "");
    return () => window.clearTimeout(timer);
  }, [copied]);

  const pieces = useMemo(() => piecesOf(copy.latex), [copy.latex]);
  const done = copied !== "" && copied === copy.latex;
  const empty = <p className="text-[14px] text-muted-foreground">Drag over a formula on the page.</p>;

  return (
    <div className="mx-auto flex max-w-[1320px] flex-col gap-5 px-4 py-6 sm:px-6 md:h-svh md:min-h-[640px]">
      <header className="flex shrink-0 flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div>
          <h1 className="text-[30px] leading-[1.1] tracking-[-0.03em]">Copy a formula, paste LaTeX</h1>
          <p className="mt-2 text-[15px] leading-normal text-pretty text-muted-foreground">Drag over anything on the page, then {HOW_TO_COPY}. Blue is what comes out as math.</p>
        </div>
        <Shell className="flex max-w-full items-center gap-1 overflow-x-auto rounded-full">
          <SegmentedControl
            label="Example"
            value={typeof source === "string" ? source : null}
            onChange={setSource}
            options={(Object.keys(EXAMPLES) as Example[]).map((value) => ({ value, label: EXAMPLES[value].label }))}
          />
          <label className={cn("button-quiet has-focus-visible:outline-2", typeof source !== "string" && "text-foreground")} title="The file stays on your computer">
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              onChange={(e) => {
                const chosen = e.target.files?.[0];
                if (chosen) setSource(chosen);
                e.target.value = "";
              }}
            />
            <UploadSimple size={14} />
            <span className="max-w-32 truncate max-sm:sr-only">{typeof source === "string" ? "Open PDF" : source.name}</span>
          </label>
        </Shell>
      </header>

      {error && <p role="alert" className="text-[14px] text-red-700">{error}</p>}

      <main className="grid min-h-0 flex-1 gap-3 md:grid-cols-2">
        <div className="flex min-h-0 max-md:h-[min(560px,125vw)]" onPointerDownCapture={() => stop.current()}>
          <PdfPane side="textglide" pdf={pdf} scrollerRef={scroller} onScroll={() => {}} onPageReady={onPageReady} onSelection={onSelection} makeWriter={makeWriter} />
        </div>
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <Card
            title="What you paste"
            className={cn("transition-shadow duration-200 md:flex-[5]", done && "shadow-[0_0_0_2px_var(--brand)]")}
            aside={
              <Button disabled={!copy.latex} onClick={() => navigator.clipboard.writeText(copy.latex).then(() => setCopied(copy.latex))} aria-live="polite" className="disabled:opacity-40">
                {done ? <Check size={14} weight="bold" className="text-positive" /> : <Copy size={14} />}
                {done ? "Copied" : "Copy"}
              </Button>
            }
          >
            {copy.latex ? (
              <pre className="font-mono text-[13px] leading-[1.65] break-words whitespace-pre-wrap">
                {pieces.map(({ text, math }, i) => <span key={i} className={cn(math !== undefined && "text-brand")}>{text}</span>)}
              </pre>
            ) : empty}
          </Card>
          <Card title="That text, rendered" className="md:flex-[5]">
            <div className="text-[15px] leading-[1.6]">{copy.latex ? <Rendered pieces={pieces} /> : empty}</div>
          </Card>
          <Card title="The same selection without LaTeX copy" className="md:flex-[2.6]">
            <p className="text-[13px] leading-[1.6] break-words whitespace-pre-line text-muted-foreground">{copy.plain}</p>
          </Card>
        </div>
      </main>
    </div>
  );
}
