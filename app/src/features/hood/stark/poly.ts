/**
 * Polynomials over the toy field, as coefficient lists from the constant
 * term up. Every domain here has at most 64 points, so interpolation and
 * evaluation are the naive O(n²) ones.
 */

import { add, type Domain, inv, mod, mul, pow, sub } from "./field.ts";

/** Coefficients, constant term first. Trailing zeros are allowed. */
export type Poly = readonly number[];

/** Index of the highest non-zero coefficient; -1 for the zero polynomial. */
export function degree(poly: Poly): number {
  for (let i = poly.length - 1; i >= 0; i--) if ((poly[i] ?? 0) !== 0) return i;
  return -1;
}

/** Value at `x`, by Horner's rule. */
export function evaluate(poly: Poly, x: number): number {
  let acc = 0;
  for (let i = poly.length - 1; i >= 0; i--) acc = add(mul(acc, x), poly[i] ?? 0);
  return acc;
}

/** Values at every point of `domain`, in its order. */
export function evaluateOn(poly: Poly, domain: Domain): number[] {
  return domain.points.map((x) => evaluate(poly, x));
}

/**
 * The polynomial of degree below `domain.size` through `values` on `domain`,
 * by a naive inverse DFT. With points `s·gʲ`: `aₖ·sᵏ = n⁻¹ · Σⱼ yⱼ·g⁻ʲᵏ`.
 */
export function interpolate(domain: Domain, values: readonly number[]): number[] {
  const n = domain.size;
  if (values.length !== n) throw new RangeError(`need ${n} values, got ${values.length}`);
  const nInv = inv(n);
  const gInv = inv(domain.generator);
  const sInv = inv(domain.shift);
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const step = pow(gInv, k);
    let w = 1;
    let acc = 0;
    for (let j = 0; j < n; j++) {
      acc = add(acc, mul(values[j] ?? 0, w));
      w = mul(w, step);
    }
    out.push(mul(mul(acc, nInv), pow(sInv, k)));
  }
  return out;
}

/** Division by `xⁿ − 1`: `poly = quotient · (xⁿ − 1) + remainder`, remainder of degree below n. */
export function divideByVanishing(
  poly: Poly,
  n: number,
): { readonly quotient: number[]; readonly remainder: number[] } {
  const work = poly.map((c) => mod(c));
  const quotient = new Array<number>(Math.max(0, work.length - n)).fill(0);
  for (let i = work.length - 1; i >= n; i--) {
    const c = work[i] ?? 0;
    if (c === 0) continue;
    // xⁱ = x^(i−n)·(xⁿ − 1) + x^(i−n)
    quotient[i - n] = add(quotient[i - n] ?? 0, c);
    work[i - n] = add(work[i - n] ?? 0, c);
    work[i] = 0;
  }
  return { quotient, remainder: work.slice(0, n) };
}

/** `xⁿ − 1` at `x`: the vanishing polynomial of the subgroup of order n. */
export function vanishingAt(n: number, x: number): number {
  return sub(pow(x, n), 1);
}

/**
 * The Lagrange basis of a subgroup `H` at `x`: `Lᵢ(x)` for each point `ωⁱ`.
 * Outside H, `Lᵢ(x) = ωⁱ·(xⁿ − 1) / (n·(x − ωⁱ))`; on H it is 1 at x and 0 elsewhere.
 */
export function lagrangeBasisAt(domain: Domain, x: number): number[] {
  if (domain.shift !== 1) throw new RangeError("the Lagrange formula here is for a subgroup");
  const n = domain.size;
  const at = domain.points.indexOf(mod(x));
  if (at >= 0) return domain.points.map((_, i) => (i === at ? 1 : 0));
  const z = vanishingAt(n, x);
  const nInv = inv(n);
  return domain.points.map((w) => mul(mul(mul(w, z), nInv), inv(sub(x, w))));
}

/** Coefficients `from` to `from + length − 1`, padded with zeros: one chunk of a split polynomial. */
export function chunk(poly: Poly, from: number, length: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < length; i++) out.push(poly[from + i] ?? 0);
  return out;
}
