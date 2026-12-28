/**
 * Geometry and timing helpers for the STARK drawings: local progress within
 * a stage, easing, path data, curves and the multiplicative group drawn as a
 * ring. Pure, and the same on the server and in the browser.
 */

import { GENERATOR, P } from "../field.ts";

/** A point. */
export type Pt = readonly [number, number];

/** Clamps to [0, 1]; non-finite values become 0. */
export function clamp01(x: number): number {
  return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Progress `p` mapped to [0, 1] over the window [a, b]. */
export function span(p: number, a: number, b: number): number {
  return b <= a ? (p >= b ? 1 : 0) : clamp01((p - a) / (b - a));
}

/** Item `i` of `n` over [a, b], each starting a little after the one before; `overlap` 1 runs all at once. */
export function stagger(
  p: number,
  i: number,
  n: number,
  a: number,
  b: number,
  overlap = 0.6,
): number {
  if (n <= 1) return span(p, a, b);
  const width = (b - a) / (n - (n - 1) * overlap);
  const start = a + i * width * (1 - overlap);
  return span(p, start, start + width);
}

/** How many of `n` items have appeared by progress `p` over [a, b]. */
export function countIn(p: number, n: number, a: number, b: number): number {
  return Math.min(n, Math.floor(span(p, a, b) * n + 1e-9));
}

export function easeOut(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

export function easeInOut(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

/** A number for SVG attributes: at most two decimals. */
export function n2(x: number): string {
  const r = Math.round(x * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
}

/** A polyline. */
export function linePath(points: readonly Pt[]): string {
  return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${n2(x)} ${n2(y)}`).join("");
}

/** A smooth curve through every point (Catmull–Rom as cubic Béziers); `closed` joins the ends. */
export function smoothPath(points: readonly Pt[], closed = false, tension = 1): string {
  const n = points.length;
  if (n < 3) return linePath(points);
  const at = (i: number): Pt =>
    closed ? (points[((i % n) + n) % n] as Pt) : (points[Math.min(n - 1, Math.max(0, i))] as Pt);
  const first = at(0);
  let d = `M${n2(first[0])} ${n2(first[1])}`;
  const segments = closed ? n : n - 1;
  const k = tension / 6;
  for (let i = 0; i < segments; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    d += `C${n2(p1[0] + (p2[0] - p0[0]) * k)} ${n2(p1[1] + (p2[1] - p0[1]) * k)} ${n2(p2[0] - (p3[0] - p1[0]) * k)} ${n2(p2[1] - (p3[1] - p1[1]) * k)} ${n2(p2[0])} ${n2(p2[1])}`;
  }
  return closed ? `${d}Z` : d;
}

/** A point on a cubic Bézier at t. */
export function bezier(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [
    a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
    a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
  ];
}

/** A horizontal S-curve from `a` to `b`. */
export function wire(a: Pt, b: Pt, bend = 0.5): readonly [Pt, Pt, Pt, Pt] {
  const dx = (b[0] - a[0]) * bend;
  return [a, [a[0] + dx, a[1]], [b[0] - dx, b[1]], b];
}

/** A vertical S-curve from `a` to `b`. */
export function drop(a: Pt, b: Pt, bend = 0.5): readonly [Pt, Pt, Pt, Pt] {
  const dy = (b[1] - a[1]) * bend;
  return [a, [a[0], a[1] + dy], [b[0], b[1] - dy], b];
}

export function bezierPath([p0, p1, p2, p3]: readonly [Pt, Pt, Pt, Pt]): string {
  return `M${n2(p0[0])} ${n2(p0[1])}C${n2(p1[0])} ${n2(p1[1])} ${n2(p2[0])} ${n2(p2[1])} ${n2(p3[0])} ${n2(p3[1])}`;
}

/** The point at `turns` of a full circle, 0 at the top, clockwise. */
export function onCircle(cx: number, cy: number, r: number, turns: number): Pt {
  const a = turns * 2 * Math.PI - Math.PI / 2;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/**
 * Discrete logarithms base 3 of the field's non-zero elements: `x = 3^DLOG[x]`.
 * Drawing each element at angle DLOG[x]/256 of a turn places every subgroup
 * and coset evenly around a ring.
 */
export const DLOG: readonly number[] = (() => {
  const out = new Array<number>(P).fill(-1);
  let x = 1;
  for (let e = 0; e < P - 1; e++) {
    out[x] = e;
    x = (x * GENERATOR) % P;
  }
  return out;
})();

/** Where a non-zero field element sits on the ring, in turns. */
export function ringTurns(x: number): number {
  return (DLOG[x] ?? 0) / (P - 1);
}

/** A uniform Catmull–Rom spline through cyclic values, at position u in [0, n). */
export function cyclicSpline(values: readonly number[], u: number): number {
  const n = values.length;
  const i = Math.floor(u);
  const t = u - i;
  const at = (k: number) => values[((k % n) + n) % n] ?? 0;
  const p0 = at(i - 1);
  const p1 = at(i);
  const p2 = at(i + 1);
  const p3 = at(i + 2);
  return (
    0.5 *
    (2 * p1 +
      (p2 - p0) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
      (3 * p1 - p0 - 3 * p2 + p3) * t * t * t)
  );
}
