/**
 * The toy STARK's field: integers modulo 257 (2⁸ + 1), with plain `number`
 * arithmetic. 3 generates the multiplicative group, of order 256, so it has a
 * subgroup of every power-of-two order up to 256. Toy parameters (spec 8,
 * "Proof lab"); a real Plonky3 configuration uses its own, larger field.
 */

/** The prime. */
export const P = 257;

/** A generator of the multiplicative group, of order 256. */
export const GENERATOR = 3;

/** Order of the multiplicative group. */
const GROUP_ORDER = P - 1;

/** `a` reduced into 0..P-1, for any integer. */
export function mod(a: number): number {
  const r = a % P;
  return r < 0 ? r + P : r;
}

/** Field elements are numbers in 0..P-1. */
export function isElement(a: number): boolean {
  return Number.isInteger(a) && a >= 0 && a < P;
}

export function add(a: number, b: number): number {
  return (a + b) % P;
}

export function sub(a: number, b: number): number {
  return (a - b + P) % P;
}

export function neg(a: number): number {
  return (P - a) % P;
}

/** Products stay below 257², far inside a double's exact range. */
export function mul(a: number, b: number): number {
  return (a * b) % P;
}

/** `a` to a non-negative integer power, by squaring. */
export function pow(a: number, exponent: number): number {
  if (!Number.isInteger(exponent) || exponent < 0) throw new RangeError("exponent must be ≥ 0");
  let result = 1;
  let base = mod(a);
  let e = exponent;
  while (e > 0) {
    if (e & 1) result = mul(result, base);
    base = mul(base, base);
    e >>>= 1;
  }
  return result;
}

/** The inverse, by Fermat's little theorem. Zero has none. */
export function inv(a: number): number {
  const x = mod(a);
  if (x === 0) throw new RangeError("zero has no inverse");
  return pow(x, P - 2);
}

export function div(a: number, b: number): number {
  return mul(a, inv(b));
}

/** The element of multiplicative order `order`, a power of two up to 256: 3^(256/order). */
export function rootOfUnity(order: number): number {
  if (order < 1 || order > GROUP_ORDER || (order & (order - 1)) !== 0) {
    throw new RangeError(`no subgroup of order ${order}`);
  }
  return pow(GENERATOR, GROUP_ORDER / order);
}

/** An evaluation domain: `shift · ⟨generator⟩`, a subgroup when the shift is 1, else a coset. */
export interface Domain {
  readonly size: number;
  readonly shift: number;
  readonly generator: number;
  /** `shift · generator^i` for i in 0..size-1. */
  readonly points: readonly number[];
}

/** The coset `shift · ⟨g⟩` where g has order `size`. */
export function coset(size: number, shift: number): Domain {
  const generator = rootOfUnity(size);
  const points: number[] = [];
  let x = mod(shift);
  if (x === 0) throw new RangeError("a coset shift must be non-zero");
  for (let i = 0; i < size; i++) {
    points.push(x);
    x = mul(x, generator);
  }
  return { size, shift: mod(shift), generator, points };
}

/** The subgroup of order `size`. */
export function subgroup(size: number): Domain {
  return coset(size, 1);
}

/** The domain of the squares of `domain`'s points: half the size, shift and generator squared. */
export function squareDomain(domain: Domain): Domain {
  return coset(domain.size / 2, mul(domain.shift, domain.shift));
}
