import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { CheckCircle, XCircle } from "@phosphor-icons/react";
import { createPdfSelection, type DocumentSelection, type PdfSelectionController } from "textglide";
import { latexCopy } from "textglide/latex";
import { renderPdfPageToDom, type LoadedPdf } from "./pdfRenderer";
import { cn, Panel, Shell } from "./ui/tuffui";

export const SIDES = {
  pdfjs: { title: "PDF.js", icon: <XCircle size={16} weight="fill" className="text-foreground/35" /> },
  textglide: { title: "textglide", icon: <CheckCircle size={16} weight="fill" className="text-positive" /> },
};
export type Side = keyof typeof SIDES;
type OnPageReady = (textLayer: HTMLElement, controller: PdfSelectionController | null) => void;

function Page({ pdf, number, scale, controller, onReady }: { pdf: LoadedPdf; number: number; scale: number; controller: PdfSelectionController | null; onReady: OnPageReady }) {
  const page = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const size = pdf.pageSizes[number - 1];

  useEffect(() => {
    const pageElement = page.current!;
    const textLayer = text.current!;
    let unregister: (() => void) | undefined;
    let left = false;
    const render = renderPdfPageToDom({ doc: pdf.doc, pageNumber: number, scale, canvas: canvas.current!, textLayer, official: !controller });
    render.done.then(
      ({ items, styles, textDivs }) => {
        if (left) return;
        unregister = controller?.registerPage({ page: number, pageElement, textLayer, canvas: canvas.current, items, styles, textDivs });
        if (number === 1) requestAnimationFrame(() => !left && onReady(textLayer, controller));
      },
      // Resizing or leaving mid-render cancels it, by us or by PDF.js itself
      (error: Error) => !left && error.name !== "RenderingCancelledException" && console.error("Page render error", error),
    );
    return () => {
      left = true;
      unregister?.();
      render.cancel();
      textLayer.replaceChildren();
    };
  }, [pdf, number, scale, controller, onReady]);

  const style = {
    width: Math.floor(size.width * scale),
    height: Math.floor(size.height * scale),
    "--total-scale-factor": scale,
    "--scale-round-x": "1px",
    "--scale-round-y": "1px",
  } as CSSProperties;
  return (
    <div ref={page} data-page-number={number} className="relative shrink-0 bg-white" style={style}>
      <canvas ref={canvas} className="block size-full" aria-label={`Page ${number}`} />
      <div ref={text} data-pdf-text-layer={controller ? "" : undefined} />
    </div>
  );
}

export function PdfPane({
  side,
  pdf,
  scrollerRef,
  onScroll,
  onPageReady,
  onSelection,
  className,
}: {
  side: Side;
  pdf: LoadedPdf | null;
  scrollerRef: RefObject<HTMLDivElement | null>;
  onScroll: (el: HTMLDivElement) => void;
  onPageReady: OnPageReady;
  /** Must stay the same function, since a new one starts the selection over. */
  onSelection?: (selection: DocumentSelection | null) => void;
  className?: string;
}) {
  const [controller, setController] = useState<PdfSelectionController | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const document = useRef<LoadedPdf["doc"]>(null);
  document.current = pdf?.doc ?? null;

  useEffect(() => {
    const scroller = scrollerRef.current!;
    let timer = 0;
    const measure = () => scroller.clientWidth && setRoom({ width: scroller.clientWidth, height: scroller.clientHeight });
    const watch = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 120);
    });
    measure();
    watch.observe(scroller);
    return () => {
      window.clearTimeout(timer);
      watch.disconnect();
    };
  }, [scrollerRef]);

  useEffect(() => {
    if (side !== "textglide") return;
    const next = createPdfSelection({
      scroller: scrollerRef.current!,
      onChange: onSelection,
      textWriter: latexCopy({ getPage: (n) => document.current?.getPage(n) }),
    });
    setController(next);
    return () => {
      next.destroy();
      setController(null);
    };
  }, [side, scrollerRef, onSelection]);

  useEffect(() => controller?.reset(), [pdf, controller]);

  // One page fits the pane whole, so there is nothing to scroll. More pages fill its width and scroll.
  const first = pdf?.pageSizes[0];
  const single = !pdf || pdf.pageSizes.length === 1;
  const scale = first && room.width ? Math.min(room.width / first.width, single ? room.height / first.height : Infinity) : 0;
  return (
    <Shell className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}>
      <div className="flex h-9 shrink-0 items-center gap-1.5 px-3 text-[13px] font-medium">
        {SIDES[side].icon}
        {SIDES[side].title}
      </div>
      <Panel className="min-h-0 flex-1 overflow-hidden">
        {/* Never a scrollbar that comes and goes: it changes the width the page is drawn to fit, which would redraw it forever */}
        <div ref={scrollerRef} data-side={side} className={cn("pane h-full", single ? "overflow-hidden" : "overflow-x-auto overflow-y-scroll")} onScroll={(e) => onScroll(e.currentTarget)}>
          {pdf && scale > 0 && (side === "pdfjs" || controller) && (
            <div className={cn("flex flex-col", single ? "h-full items-center justify-center" : "gap-1.5 bg-surface")}>
              {pdf.pageSizes.map((_, i) => (
                <Page key={i} pdf={pdf} number={i + 1} scale={scale} controller={controller} onReady={onPageReady} />
              ))}
            </div>
          )}
        </div>
      </Panel>
    </Shell>
  );
}
