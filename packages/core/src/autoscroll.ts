import type { Point } from "./types.ts";

/** Scroll distance requested but not yet applied, because browsers snap scroll offsets to device pixels. */
export type AutoscrollRemainder = { x: number; y: number };

/** An unapplied remainder this large means the scroller is at its limit, not rounding. */
const STUCK_PX = 2;

function applyAxis(
  scroller: HTMLElement,
  prop: "scrollTop" | "scrollLeft",
  velocity: number,
  carried: number,
): { moving: boolean; remainder: number } {
  if (!velocity) return { moving: false, remainder: 0 };
  // Drop the carry when the pointer reverses direction
  const wanted = (Math.sign(carried) === -Math.sign(velocity) && Math.abs(carried) >= 1 ? 0 : carried) + velocity;
  const before = scroller[prop];
  scroller[prop] = before + wanted;
  const applied = scroller[prop] - before;
  if (Math.abs(applied) < 1e-3 && Math.abs(wanted) >= STUCK_PX) return { moving: false, remainder: 0 };
  return { moving: true, remainder: wanted - applied };
}

/**
 * Compute and apply one frame-rate-independent (dt-normalized) velocity-ramped
 * edge autoscroll step for `scroller`. Returns whether another frame should be scheduled.
 * Pass a pre-read `scrollerRect` to avoid forcing synchronous layout after DOM writes, and the
 * same `remainder` object on every frame so sub-pixel velocities add up instead of rounding to zero.
 */
export function stepEdgeAutoscroll(
  scroller: HTMLElement,
  view: Window,
  client: Point,
  dtMs: number,
  scrollerRect?: DOMRect,
  edgeZonePx = 20,
  remainder: AutoscrollRemainder = { x: 0, y: 0 },
): boolean {
  const rawBox = scrollerRect ?? scroller.getBoundingClientRect();
  const top = Math.max(0, rawBox.top);
  const bottom = Math.min(view.innerHeight, rawBox.bottom);
  const left = Math.max(0, rawBox.left);
  const right = Math.min(view.innerWidth, rawBox.right);

  const timeFactor = Math.max(0.4, Math.min(2.5, dtMs / 16.667));
  const accel = (overshoot: number): number => {
    if (overshoot <= 0) return 0;
    const t = Math.min(overshoot / 120, 1.6);
    return Math.min(28, 22 * t * t + 1.2 * t) * timeFactor;
  };

  const vy =
    client.y < top + edgeZonePx
      ? -accel(top + edgeZonePx - client.y)
      : client.y > bottom - edgeZonePx
        ? accel(client.y - (bottom - edgeZonePx))
        : 0;

  const vx =
    client.x < left + edgeZonePx
      ? -accel(left + edgeZonePx - client.x)
      : client.x > right - edgeZonePx
        ? accel(client.x - (right - edgeZonePx))
        : 0;

  const y = applyAxis(scroller, "scrollTop", vy, remainder.y);
  const x = applyAxis(scroller, "scrollLeft", vx, remainder.x);
  remainder.y = y.remainder;
  remainder.x = x.remainder;
  return y.moving || x.moving;
}
