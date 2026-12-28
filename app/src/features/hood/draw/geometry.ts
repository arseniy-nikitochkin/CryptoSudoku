/**
 * Small geometry and timing helpers for the stage drawings: interpolation,
 * local progress within a stage, smooth curves through points, and points on
 * cubic Bézier curves. Pure; written by hand (no drawing library).
 */

/** A point. */
export type Pt = readonly [number, number];

/** Clamps to [0, 1]; non-finite values become 0. */
export function clamp01(x: number): number {
  return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
}

/** Linear interpolation. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** A stage's progress `p` mapped to [0, 1] over the window [a, b]. */
export function span(p: number, a: number, b: number): number {
  return b <= a ? (p >= b ? 1 : 0) : clamp01((p - a) / (b - a));
}

/**
 * Item `i` of `n`'s progress over [a, b], each item starting a little after
 * the one before: `overlap` 0 runs them one after another, 1 all at once.
 */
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

/** Cubic ease out. */
export function easeOut(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

/** Cubic ease in and out. */
export function easeInOut(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

/** A number for path data: at most two decimals. */
export function n2(x: number): string {
  const r = Math.round(x * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
}

/** A polyline through points. */
export function linePath(points: readonly Pt[]): string {
  return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${n2(x)} ${n2(y)}`).join("");
}

/**
 * A smooth curve through every point: a Catmull–Rom spline written as cubic
 * Bézier segments. `tension` 0 is straight lines; 1 is the usual spline.
 */
export function smoothPath(points: readonly Pt[], tension = 1): string {
  if (points.length === 0) return "";
  const first = points[0] as Pt;
  if (points.length < 3) return linePath(points);
  let d = `M${n2(first[0])} ${n2(first[1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i] ?? first;
    const p1 = points[i] ?? first;
    const p2 = points[i + 1] ?? p1;
    const p3 = points[i + 2] ?? p2;
    const k = tension / 6;
    const c1x = p1[0] + (p2[0] - p0[0]) * k;
    const c1y = p1[1] + (p2[1] - p0[1]) * k;
    const c2x = p2[0] - (p3[0] - p1[0]) * k;
    const c2y = p2[1] - (p3[1] - p1[1]) * k;
    d += `C${n2(c1x)} ${n2(c1y)} ${n2(c2x)} ${n2(c2y)} ${n2(p2[0])} ${n2(p2[1])}`;
  }
  return d;
}

/** A point on a cubic Bézier curve at t. */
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

/** A horizontal S-curve from `a` to `b`, as the four points of a cubic Bézier. */
export function wire(a: Pt, b: Pt, bend = 0.5): readonly [Pt, Pt, Pt, Pt] {
  const dx = (b[0] - a[0]) * bend;
  return [a, [a[0] + dx, a[1]], [b[0] - dx, b[1]], b];
}

/** Path data of a cubic Bézier. */
export function bezierPath([p0, p1, p2, p3]: readonly [Pt, Pt, Pt, Pt]): string {
  return `M${n2(p0[0])} ${n2(p0[1])}C${n2(p1[0])} ${n2(p1[1])} ${n2(p2[0])} ${n2(p2[1])} ${n2(p3[0])} ${n2(p3[1])}`;
}

/** The point at an angle on a circle; 0 degrees points up, angles grow clockwise. */
export function polar(cx: number, cy: number, r: number, degrees: number): Pt {
  const a = ((degrees - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** Maps `x` from [a, b] to [c, d]. */
export function scale(x: number, a: number, b: number, c: number, d: number): number {
  return b === a ? c : c + ((x - a) * (d - c)) / (b - a);
}
