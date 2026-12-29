import type { NormalizedRect, Point } from "./types.ts";

export type CardinalRotation = 0 | 90 | 180 | 270;

export type FrameBounds = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export const rectRight = (r: NormalizedRect): number => r.x + r.width;
export const rectBottom = (r: NormalizedRect): number => r.y + r.height;

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function overlap1d(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

export function overlapLen(a: number, lenA: number, b: number, lenB: number): number {
  return Math.max(0, Math.min(a + lenA, b + lenB) - Math.max(a, b));
}

export function isValidRect(r: NormalizedRect): boolean {
  return (
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.width) &&
    Number.isFinite(r.height) &&
    r.width > 0 &&
    r.height > 0
  );
}

export function unionRect(a: NormalizedRect, b: NormalizedRect): NormalizedRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(rectRight(a), rectRight(b)) - x,
    height: Math.max(rectBottom(a), rectBottom(b)) - y,
  };
}

export function unionRects(rects: readonly NormalizedRect[]): NormalizedRect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    const rx = rectRight(r);
    const by = rectBottom(r);
    if (rx > maxX) maxX = rx;
    if (by > maxY) maxY = by;
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

export function boxAxisDelta(rect: NormalizedRect, p: Point): { dx: number; dy: number } {
  return {
    dx: Math.max(rect.x - p.x, p.x - (rect.x + rect.width), 0),
    dy: Math.max(rect.y - p.y, p.y - (rect.y + rect.height), 0),
  };
}

export function normalizeCardinalRotation(deg: number): CardinalRotation {
  const norm = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

/** Exact invertible screen-space -> unrotated logical page transform. */
export function unrotateRect(r: NormalizedRect, rotation: CardinalRotation): NormalizedRect {
  if (rotation === 90) {
    return { x: r.y, y: 1 - r.x - r.width, width: r.height, height: r.width };
  }
  if (rotation === 180) {
    return { x: 1 - r.x - r.width, y: 1 - r.y - r.height, width: r.width, height: r.height };
  }
  if (rotation === 270) {
    return { x: 1 - r.y - r.height, y: r.x, width: r.height, height: r.width };
  }
  return r;
}

/** Exact inverse of `unrotateRect`: logical -> screen-space normalized rect. */
export function rotateRectToScreen(r: NormalizedRect, rotation: CardinalRotation): NormalizedRect {
  if (rotation === 90) {
    return { x: 1 - r.y - r.height, y: r.x, width: r.height, height: r.width };
  }
  if (rotation === 180) {
    return { x: 1 - r.x - r.width, y: 1 - r.y - r.height, width: r.width, height: r.height };
  }
  if (rotation === 270) {
    return { x: r.y, y: 1 - r.x - r.width, width: r.height, height: r.width };
  }
  return r;
}

/** Transform a normalized screen-space point into unrotated logical page coordinates. */
export function unrotatePoint(p: Point, rotation: CardinalRotation): Point {
  if (rotation === 90) return { x: p.y, y: 1 - p.x };
  if (rotation === 180) return { x: 1 - p.x, y: 1 - p.y };
  if (rotation === 270) return { x: 1 - p.y, y: p.x };
  return p;
}

/** Read the single canonical coordinate frame for a mounted page (preferring textLayer over bordered pageElement). */
export function getPageFrameBounds(textLayer: HTMLElement, pageElement: HTMLElement): DOMRect {
  const tl = textLayer.getBoundingClientRect();
  return tl.width > 0 && tl.height > 0 ? tl : pageElement.getBoundingClientRect();
}

/** Clip a client-space DOMRect into the page frame and unrotate into logical 0..1 coordinates. */
export function clientRectToLogical(
  box: { left: number; top: number; right: number; bottom: number },
  frame: FrameBounds,
  rotation: CardinalRotation,
): NormalizedRect | null {
  if (!(frame.width > 0 && frame.height > 0)) return null;
  const fRight = frame.left + frame.width;
  const fBottom = frame.top + frame.height;
  const l = clamp(box.left, frame.left, fRight);
  const t = clamp(box.top, frame.top, fBottom);
  const r = clamp(box.right, frame.left, fRight);
  const b = clamp(box.bottom, frame.top, fBottom);
  if (!(r > l && b > t)) return null;
  return unrotateRect(
    {
      x: (l - frame.left) / frame.width,
      y: (t - frame.top) / frame.height,
      width: (r - l) / frame.width,
      height: (b - t) / frame.height,
    },
    rotation,
  );
}

/**
 * Spatial Y-bucket grid for O(local) obstacle checks across highlight grouping,
 * vector ink probing, and silhouette bridge validation.
 */
export class ObstacleGrid {
  private readonly buckets = new Map<number, NormalizedRect[]>();
  private readonly bucketSize: number;

  constructor(obstacles: readonly NormalizedRect[], bucketSize: number) {
    this.bucketSize = Math.max(1e-4, bucketSize);
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (!isValidRect(o)) continue;
      const b0 = Math.floor(o.y / this.bucketSize);
      const b1 = Math.floor(rectBottom(o) / this.bucketSize);
      for (let b = b0; b <= b1; b++) {
        let list = this.buckets.get(b);
        if (!list) {
          list = [];
          this.buckets.set(b, list);
        }
        list.push(o);
      }
    }
  }

  get isEmpty(): boolean {
    return this.buckets.size === 0;
  }

  /** True if `r` overlaps zero obstacles beyond `tol` on both axes. */
  isClear(r: NormalizedRect, tol: number): boolean {
    if (!this.buckets.size) return true;
    const b0 = Math.floor(r.y / this.bucketSize);
    const b1 = Math.floor(rectBottom(r) / this.bucketSize);
    for (let b = b0; b <= b1; b++) {
      const list = this.buckets.get(b);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (overlapLen(r.x, r.width, o.x, o.width) > tol && overlapLen(r.y, r.height, o.y, o.height) > tol) {
          return false;
        }
      }
    }
    return true;
  }
}
