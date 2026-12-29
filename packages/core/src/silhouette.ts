import { isValidRect, ObstacleGrid } from "./geometry.ts";
import type { HighlightShape, NormalizedRect, Point } from "./types.ts";

type Interval = [number, number];
type Edge = { a: Point; b: Point };

const round = (n: number) => Math.round(n * 1000) / 1000;
const key = (p: Point) => `${p.x},${p.y}`;
const fmt = (p: Point) => `${round(p.x)} ${round(p.y)}`;

function mergeIntervals(intervals: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const interval of intervals.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else merged.push([interval[0], interval[1]]);
  }
  return merged;
}

function subtractIntervals(a: Interval[], b: Interval[]): Interval[] {
  const result: Interval[] = [];
  // Both are in order, so what ends before one interval ends before the next ones too
  let first = 0;
  for (const [left, right] of a) {
    let start = left;
    while (first < b.length && b[first][1] <= left) first++;
    for (let i = first; i < b.length && b[i][0] < right; i++) {
      if (b[i][0] > start) result.push([start, b[i][0]]);
      start = Math.max(start, b[i][1]);
    }
    if (start < right) result.push([start, right]);
  }
  return result;
}

function simplifyContour(points: Point[]): Point[] {
  const deduped: Point[] = [];
  for (const p of points) {
    const prev = deduped.at(-1);
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-3) {
      deduped.push(p);
    }
  }
  while (
    deduped.length > 1 &&
    Math.hypot(deduped[0].x - deduped[deduped.length - 1].x, deduped[0].y - deduped[deduped.length - 1].y) <= 1e-3
  ) {
    deduped.pop();
  }
  if (deduped.length < 3) return [];

  return deduped.filter((p, i) => {
    const a = deduped[(i + deduped.length - 1) % deduped.length];
    const b = deduped[(i + 1) % deduped.length];
    return Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 1e-4;
  });
}

/** Outer corners take `radius`. Inner ones take half: they sit next to unselected words, and a wide curve there looks like a flare. */
function roundedContour(rawPoints: Point[], radius: number): string {
  const points = simplifyContour(rawPoints);
  if (points.length < 3) return "";

  const corners: Array<{ vertex: Point; before: Point; after: Point }> = [];
  for (let i = 0; i < points.length; i++) {
    const vertex = points[i];
    const prev = points[(i + points.length - 1) % points.length];
    const next = points[(i + 1) % points.length];
    const incoming = Math.hypot(vertex.x - prev.x, vertex.y - prev.y);
    const outgoing = Math.hypot(next.x - vertex.x, next.y - vertex.y);
    if (incoming <= 1e-4 || outgoing <= 1e-4) continue;

    const convex =
      (vertex.x - prev.x) * (next.y - vertex.y) -
        (vertex.y - prev.y) * (next.x - vertex.x) >
      0;
    const r = Math.min(convex ? radius : radius / 2, incoming / 2, outgoing / 2);
    corners.push({
      vertex,
      before: {
        x: vertex.x + ((prev.x - vertex.x) * r) / incoming,
        y: vertex.y + ((prev.y - vertex.y) * r) / incoming,
      },
      after: {
        x: vertex.x + ((next.x - vertex.x) * r) / outgoing,
        y: vertex.y + ((next.y - vertex.y) * r) / outgoing,
      },
    });
  }

  if (corners.length < 3) return "";
  return `M ${fmt(corners[0].before)} ${corners
    .map((c) => `L ${fmt(c.before)} Q ${fmt(c.vertex)} ${fmt(c.after)}`)
    .join(" ")} Z`;
}

type Box = { x: number; y: number; right: number; bottom: number };

/** Edges closer than this (px) are meant to line up. */
const SNAP_PX = 0.5;

/**
 * Align box edges that differ by a fraction of a pixel, so the union has no hairline slits or steps.
 * Each group of near-equal edges takes its lowest or highest value, whichever keeps every box that
 * has to grow off the obstacles. When neither does, the group stays as it is.
 */
function snapEdges(boxes: Box[], low: "x" | "y", high: "right" | "bottom", obstacles: ObstacleGrid): void {
  const edges = boxes.flatMap((box) => [
    { box, side: low, at: box[low] },
    { box, side: high, at: box[high] },
  ]);
  edges.sort((a, b) => a.at - b.at);

  for (let start = 0, end; start < edges.length; start = end) {
    end = start + 1;
    while (end < edges.length && edges[end].at - edges[start].at <= SNAP_PX) end++;
    const from = edges[start].at;
    const to = edges[end - 1].at;
    if (from === to) continue;

    const group = edges.slice(start, end);
    // Both edges of a box this thin would become one
    if (group.some(({ box, side }) => side === low && box[high] <= to)) continue;
    const isSafe = (target: number) =>
      group.every(({ box, side, at }) => {
        const grown = side === low ? at - target : target - at;
        if (grown <= 0) return true;
        const near = Math.min(at, target);
        return obstacles.isClear(
          low === "x"
            ? { x: near, y: box.y, width: grown, height: box.bottom - box.y }
            : { x: box.x, y: near, width: box.right - box.x, height: grown },
          0,
        );
      });
    const target = isSafe(from) ? from : isSafe(to) ? to : null;
    if (target === null) continue;
    for (const { box, side } of group) box[side] = target;
  }
}

/**
 * Build a single-contour union SVG silhouette from normalized highlight rects.
 *
 * Key guarantees:
 * - Bridges ONLY to the first overlapping row below (never skips past a short paragraph-ending line!).
 * - Validates every vertical bridge against `obstacles` (never reverses obstacle-safety decisions!).
 * - Scales bridge & rail gaps relative to actual line height (`lineEm`), avoiding skinny integral "legs".
 */
export function buildHighlightSilhouette(
  rects: readonly NormalizedRect[],
  page: { width: number; height: number; scale?: number; lineEm?: number },
  obstacles: readonly NormalizedRect[] = [],
): HighlightShape {
  if (!(page.width > 0 && page.height > 0)) return { path: "", markers: [] };

  const validRects = rects.filter(isValidRect);
  if (!validRects.length) return { path: "", markers: [] };

  // Prefer the page's constant body em height so padding, corner radius, bridge thresholds,
  // and left-rail offset NEVER shift on already-selected lines as selection grows across lines.
  let estimatedEm: number;
  if (page.lineEm !== undefined && Number.isFinite(page.lineEm) && page.lineEm > 0) {
    estimatedEm = page.lineEm;
  } else {
    const rawHeights = validRects.map((r) => r.height * page.height).sort((a, b) => a - b);
    // Standalone fallback: use lower quartile so tall equations/fractions don't skew body em
    estimatedEm = rawHeights[Math.floor(rawHeights.length * 0.25)];
  }
  const lineEm = Math.max(8, Math.min(32, estimatedEm));
  const scale = page.scale ?? Math.max(0.5, lineEm / 14);
  // Balanced cushion around selected text, gracefully stepped down when an unselected obstacle sits nearby.
  const padX = Math.max(2, lineEm * 0.14);
  const padXSteps = [padX, padX * 0.75, padX * 0.5, padX * 0.25];
  const padY = Math.max(1.75, lineEm * 0.14);
  const tightPadY = Math.max(0.75, lineEm * 0.06);

  const obstaclePx: NormalizedRect[] = obstacles.filter(isValidRect).map((o) => ({
    x: o.x * page.width,
    y: o.y * page.height,
    width: o.width * page.width,
    height: o.height * page.height,
  }));
  const obstacleGrid = new ObstacleGrid(obstaclePx, Math.max(12, lineEm * 2));
  const obstacleTol = Math.max(0.5, lineEm * 0.06);

  const boxes = validRects
    .map((r) => {
      const baseX = r.x * page.width;
      const baseY = r.y * page.height;
      const baseR = (r.x + r.width) * page.width;
      const baseB = (r.y + r.height) * page.height;

      // Sideways, take at most half of the space to an unselected word: the other half is its own
      const sidePad = (edge: number, side: -1 | 1) =>
        padXSteps.find((p) => {
          const reach = 2 * p + obstacleTol;
          return obstacleGrid.isClear({ x: side < 0 ? edge - reach : edge, y: baseY, width: reach, height: baseB - baseY }, obstacleTol);
        }) ?? 0;
      const tryPadTop = (p: number) => {
        const cy = Math.max(0, baseY - p);
        return obstacleGrid.isClear({ x: baseX, y: cy, width: baseR - baseX, height: baseY - cy }, obstacleTol)
          ? cy
          : null;
      };
      const tryPadBottom = (p: number) => {
        const cb = Math.min(page.height, baseB + p);
        return obstacleGrid.isClear({ x: baseX, y: baseB, width: baseR - baseX, height: cb - baseB }, obstacleTol)
          ? cb
          : null;
      };

      const x = Math.max(0, baseX - sidePad(baseX, -1));
      const right = Math.min(page.width, baseR + sidePad(baseR, 1));
      const y = tryPadTop(padY) ?? tryPadTop(tightPadY) ?? baseY;
      const bottom = tryPadBottom(padY) ?? tryPadBottom(tightPadY) ?? baseB;

      return {
        x: round(x),
        y: round(y),
        right: round(right),
        bottom: round(bottom),
      };
    })
    .filter((r) => r.right > r.x && r.bottom > r.y)
    .sort((a, b) => a.y - b.y || a.x - b.x);

  if (!boxes.length) return { path: "", markers: [] };

  snapEdges(boxes, "x", "right", obstacleGrid);
  snapEdges(boxes, "y", "bottom", obstacleGrid);
  boxes.sort((a, b) => a.y - b.y || a.x - b.x);

  // Bridge ONLY to the first overlapping row below (prevents skipping past short paragraph-ending lines!)
  // AND validate every bridge against ObstacleGrid + anti-stilt aspect ratio!
  // Subtract 2*padY from gap allowance so visual section-gap thresholds stay consistent with generous padding.
  const bridges: typeof boxes = [];
  const maxBridgeGap = Math.max(14 * scale, lineEm * 1.65);
  const tightLeadingGap = lineEm * 0.65;

  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    const limitY = a.bottom + maxBridgeGap;
    let firstRowMiddle = Infinity;

    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (b.y > limitY || b.y >= firstRowMiddle) break;

      const x = Math.max(a.x, b.x);
      const r = Math.min(a.right, b.right);
      const bridgeWidth = r - x;
      if (bridgeWidth <= 0) continue;

      // Remember the first overlapping row so we never jump past it to row i+2! Padded lines
      // usually touch, so a row that already joins `a` counts too, and the row after it starts
      // above its bottom edge.
      const gap = b.y - a.bottom;
      if (firstRowMiddle === Infinity && (gap > 0 || b.bottom > a.bottom + lineEm * 0.5)) {
        firstRowMiddle = (b.y + b.bottom) / 2;
      }
      if (gap <= 0) continue;

      if (gap > tightLeadingGap && bridgeWidth < Math.max(lineEm * 3.0, gap * 2.2)) {
        continue;
      }
      if (!obstacleGrid.isClear({ x, y: a.bottom, width: bridgeWidth, height: gap }, obstacleTol)) {
        continue;
      }

      bridges.push({ x, right: r, y: a.bottom, bottom: b.y });
    }
  }

  // One by one: text printed many times over itself has more of them than a call takes
  for (const bridge of bridges) boxes.push(bridge);
  boxes.sort((a, b) => a.y - b.y);

  const ys = [...new Set(boxes.flatMap((r) => [r.y, r.bottom]))].sort((a, b) => a - b);
  const edges: Edge[] = [];
  let previous: Interval[] = [];
  let boxCursor = 0;
  let active: typeof boxes = [];

  for (let i = 0; i < ys.length; i++) {
    const y = ys[i];
    const nextY = ys[i + 1];

    while (boxCursor < boxes.length && boxes[boxCursor].y <= y) {
      active.push(boxes[boxCursor++]);
    }
    if (active.length) {
      active = active.filter((b) => b.bottom > y);
    }

    const current =
      nextY === undefined
        ? []
        : mergeIntervals(active.filter((b) => b.bottom >= nextY).map((r) => [r.x, r.right]));

    for (const [l, r] of subtractIntervals(current, previous)) {
      edges.push({ a: { x: l, y }, b: { x: r, y } });
    }
    for (const [l, r] of subtractIntervals(previous, current)) {
      edges.push({ a: { x: r, y }, b: { x: l, y } });
    }
    if (nextY !== undefined) {
      for (const [l, r] of current) {
        edges.push({ a: { x: r, y }, b: { x: r, y: nextY } });
        edges.push({ a: { x: l, y: nextY }, b: { x: l, y } });
      }
    }
    previous = current;
  }

  const outgoing = new Map<string, Edge[]>();
  for (const edge of edges) {
    const k = key(edge.a);
    const list = outgoing.get(k);
    if (list) list.push(edge);
    else outgoing.set(k, [edge]);
  }

  const used = new Set<Edge>();
  const contours: Point[][] = [];

  for (const first of edges) {
    if (used.has(first)) continue;
    const pts: Point[] = [];
    let edge: Edge | undefined = first;
    while (edge && !used.has(edge)) {
      used.add(edge);
      pts.push(edge.a);
      if (key(edge.b) === key(first.a)) break;
      const dx = edge.b.x - edge.a.x;
      const dy = edge.b.y - edge.a.y;
      const candidates: Edge[] = (outgoing.get(key(edge.b)) ?? []).filter((e) => !used.has(e));
      candidates.sort((a, b) => {
        const turn = (e: Edge) =>
          Math.atan2(
            dx * (e.b.y - e.a.y) - dy * (e.b.x - e.a.x),
            dx * (e.b.x - e.a.x) + dy * (e.b.y - e.a.y),
          );
        return turn(b) - turn(a);
      });
      edge = candidates[0];
    }

    const simplified = simplifyContour(pts);
    if (simplified.length >= 4) contours.push(simplified);
  }

  const paths: string[] = [];
  type ContourBounds = { left: number; right: number; top: number; bottom: number };
  const outerBounds: ContourBounds[] = [];

  const cornerRadius = Math.max(3, Math.min(6, lineEm * 0.28));
  for (const pts of contours) {
    let top = Infinity;
    let bot = -Infinity;
    let left = Infinity;
    let rightEdge = -Infinity;
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const n = pts[(i + 1) % pts.length];
      if (p.y < top) top = p.y;
      if (p.y > bot) bot = p.y;
      if (p.x < left) left = p.x;
      if (p.x > rightEdge) rightEdge = p.x;
      area += p.x * n.y - n.x * p.y;
    }
    if (area > 0) {
      outerBounds.push({ left, right: rightEdge, top, bottom: bot });
    }
    // Fixed page-derived radius (roundedContour already clamps each corner individually to half-edge length)
    // so line 1's top corners never morph when selection extends onto line 2.
    const d = roundedContour(pts, cornerRadius);
    if (d) paths.push(d);
  }

  // Merge outer contours that share column X-overlap AND sit within a normal section gap
  // into ONE continuous thin left rail; keep large voids (figures/diagrams) separated.
  const maxRailGap = Math.max(24 * scale, lineEm * 2.4);
  const railGroups: ContourBounds[] = [];
  for (const b of outerBounds.sort((a, c) => a.top - c.top || a.left - c.left)) {
    const existing = railGroups.find(
      (g) =>
        Math.min(g.right, b.right) - Math.max(g.left, b.left) > lineEm * 0.6 &&
        b.top - g.bottom <= maxRailGap,
    );
    if (existing) {
      existing.left = Math.min(existing.left, b.left);
      existing.right = Math.max(existing.right, b.right);
      existing.top = Math.min(existing.top, b.top);
      existing.bottom = Math.max(existing.bottom, b.bottom);
    } else {
      railGroups.push({ ...b });
    }
  }

  const markers: HighlightShape["markers"] = [];
  for (const g of railGroups) {
    if (g.bottom - g.top > lineEm * 1.9 && g.right - g.left > lineEm * 4.5) {
      markers.push({
        x: Math.max(2, g.left - Math.max(6, lineEm * 0.48)),
        top: g.top + 3,
        bottom: g.bottom - 3,
      });
    }
  }

  return { path: paths.join(" "), markers };
}
