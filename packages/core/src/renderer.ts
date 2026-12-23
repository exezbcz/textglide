import { buildHighlightSilhouette } from "./silhouette.ts";
import type { NormalizedRect } from "./types.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

export type OverlayStyleOptions = {
  marginMarkers?: boolean;
};

/**
 * Lightweight, direct-DOM SVG overlay for one PDF page.
 * Updates in the same animation frame as pointermove with zero React re-renders.
 * Re-attaches automatically if PDF.js's PDFPageView.reset() clears children.
 */
export class PageSelectionOverlay {
  readonly svg: SVGSVGElement;
  private readonly fillGroup: SVGGElement;
  private readonly pathEl: SVGPathElement;
  private readonly markersGroup: SVGGElement;
  private readonly host: HTMLElement;
  private readonly pageElement: HTMLElement;
  private readonly options: OverlayStyleOptions;
  private lastKey = "";

  constructor(pageElement: HTMLElement, host: HTMLElement, options: OverlayStyleOptions = {}) {
    this.pageElement = pageElement;
    this.host = host;
    this.options = options;

    const doc = host.ownerDocument;
    this.svg = doc.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("aria-hidden", "true");
    this.svg.setAttribute("class", "textglide-overlay");
    this.svg.style.display = "none";

    this.fillGroup = doc.createElementNS(SVG_NS, "g");
    this.fillGroup.setAttribute("class", "textglide-fill");

    this.pathEl = doc.createElementNS(SVG_NS, "path");
    this.pathEl.setAttribute("fill-rule", "evenodd");
    this.pathEl.setAttribute("stroke-linejoin", "round");
    this.pathEl.setAttribute("stroke-width", "1.5");
    this.fillGroup.appendChild(this.pathEl);

    this.markersGroup = doc.createElementNS(SVG_NS, "g");
    this.markersGroup.setAttribute("class", "textglide-markers");

    this.svg.appendChild(this.fillGroup);
    this.svg.appendChild(this.markersGroup);
    this.host.appendChild(this.svg);
    this.pageElement.setAttribute("data-textglide-page", "");
  }

  paint(
    rects: readonly NormalizedRect[] | null,
    size: { width: number; height: number; scale?: number; lineEm?: number },
    obstacles: readonly NormalizedRect[] = [],
    sliceKey?: string,
  ): void {
    if (!rects?.length || !(size.width > 0 && size.height > 0)) {
      if (this.lastKey !== "") {
        this.lastKey = "";
        this.svg.style.display = "none";
        this.pathEl.removeAttribute("d");
        this.markersGroup.replaceChildren();
        this.pageElement.removeAttribute("data-textglide-active");
      }
      return;
    }

    if (!this.svg.isConnected && this.host.isConnected) {
      this.host.appendChild(this.svg);
    }

    const scaleKey = size.scale !== undefined ? Math.round(size.scale * 100) : 0;
    const emKey = size.lineEm !== undefined ? Math.round(size.lineEm * 10) : 0;
    const cacheKey =
      sliceKey !== undefined
        ? `${sliceKey}:${Math.round(size.width)}x${Math.round(size.height)}:${scaleKey}:${emKey}`
        : `${Math.round(size.width)}x${Math.round(size.height)}:${scaleKey}:${emKey}:` +
          rects
            .map(
              (r) =>
                `${Math.round(r.x * 1e4)},${Math.round(r.y * 1e4)},${Math.round(r.width * 1e4)},${Math.round(r.height * 1e4)}`,
            )
            .join(";");

    if (cacheKey === this.lastKey) return;
    this.lastKey = cacheKey;

    const shape = buildHighlightSilhouette(rects, size, obstacles);
    if (!shape.path) {
      this.paint(null, size);
      return;
    }

    this.svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
    this.pathEl.setAttribute("d", shape.path);

    const showMarkers = this.options.marginMarkers === true;
    const markers = showMarkers ? shape.markers : [];
    const doc = this.svg.ownerDocument;
    while (this.markersGroup.childElementCount > markers.length) {
      this.markersGroup.lastElementChild?.remove();
    }
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      let line = this.markersGroup.children[i] as SVGLineElement | undefined;
      if (!line) {
        line = doc.createElementNS(SVG_NS, "line");
        line.setAttribute("class", "textglide-margin-bar");
        line.setAttribute("stroke-linecap", "round");
        line.setAttribute("stroke-width", "1.5");
        this.markersGroup.appendChild(line);
      }
      line.setAttribute("x1", String(m.x));
      line.setAttribute("x2", String(m.x));
      line.setAttribute("y1", String(m.top));
      line.setAttribute("y2", String(m.bottom));
    }

    this.svg.style.display = "";
    this.pageElement.setAttribute("data-textglide-active", "true");
  }

  destroy(): void {
    this.pageElement.removeAttribute("data-textglide-active");
    this.pageElement.removeAttribute("data-textglide-page");
    this.svg.remove();
  }
}

export function renderHighlightSvg(
  rects: readonly NormalizedRect[],
  size: { width: number; height: number; scale?: number; lineEm?: number },
  options: { marginMarkers?: boolean; obstacles?: readonly NormalizedRect[] } = {},
): { viewBox: string; path: string; markers: Array<{ x: number; top: number; bottom: number }> } {
  const shape = buildHighlightSilhouette(rects, size, options.obstacles);
  return {
    viewBox: `0 0 ${size.width} ${size.height}`,
    path: shape.path,
    markers: options.marginMarkers ? shape.markers : [],
  };
}
