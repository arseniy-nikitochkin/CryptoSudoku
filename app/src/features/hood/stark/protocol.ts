/**
 * The parts of the toy STARK that the prover and the verifier compute the
 * same way: the public inputs, the challenge rules, the out-of-domain
 * equation, the combined (DEEP) value at a query point, and one FRI fold.
 */

import {
  type ConstraintKey,
  composeAt,
  type Frame,
  type PublicColumn,
  type TraceColumnKey,
} from "./air.ts";
import { add, coset, type Domain, div, inv, mul, pow, sub, subgroup } from "./field.ts";
import { LDE_SHIFT, LDE_SIZE, PERMUTATION_GAMMA, TRACE_LENGTH } from "./params.ts";
import { lagrangeBasisAt, vanishingAt } from "./poly.ts";
import type { SqueezeRule, Transcript } from "./transcript.ts";

/** The trace domain H, of order 16. */
export const TRACE_DOMAIN: Domain = subgroup(TRACE_LENGTH);

/** The extension's domain: the coset 3·⟨g⟩ of order 64, disjoint from H. */
export const LDE_DOMAIN: Domain = coset(LDE_SIZE, LDE_SHIFT);

/** ω, the trace domain's generator. In the extension, ω·xᵢ = xᵢ₊₄, because ω = g⁴. */
export const OMEGA = TRACE_DOMAIN.generator;

/** A committed polynomial: a trace column or a quotient chunk. */
export type CommittedPoly = TraceColumnKey | "q0" | "q1" | "q2";

/** One value the proof opens at the out-of-domain point or a shift of it. */
export interface OpeningSpec {
  readonly poly: CommittedPoly;
  /** The point is ζ·ω^shift. */
  readonly shift: 0 | 1 | 3 | 4;
  /** "zRow(ζω)". */
  readonly label: string;
}

const POINT_LABELS = { 0: "ζ", 1: "ζω", 3: "ζω³", 4: "ζω⁴" } as const;

/** The out-of-domain openings, in proof order. */
export const OPENINGS: readonly OpeningSpec[] = (
  [
    ["v", 0],
    ["zRow", 0],
    ["zRow", 1],
    ["zColumn", 0],
    ["zColumn", 4],
    ["zBox", 0],
    ["zBox", 1],
    ["zBox", 3],
    ["q0", 0],
    ["q1", 0],
    ["q2", 0],
  ] as const
).map(([poly, shift]) => ({ poly, shift, label: `${poly}(${POINT_LABELS[shift]})` }));

/** A point the proof opens at: ζ or a shift of it. */
export interface OpeningPoint {
  readonly label: string;
  readonly shift: 0 | 1 | 3 | 4;
  readonly value: number;
}

/** ζ and its shifts that the openings use. */
export function openingPoints(zeta: number): readonly OpeningPoint[] {
  return ([0, 1, 3, 4] as const).map((shift) => ({
    label: POINT_LABELS[shift],
    shift,
    value: mul(zeta, pow(OMEGA, shift)),
  }));
}

/** Absorbs the public inputs, givens then wallet, before anything else (spec 15.3). */
export async function absorbPublicInputs(
  t: Transcript,
  givens: readonly number[],
  walletBytes: Uint8Array,
): Promise<void> {
  await t.absorb("givens (public input)", Uint8Array.from(givens));
  await t.absorb("wallet (public input)", walletBytes);
}

/** Refuses zero, for the combination challenges α and λ. */
export const nonZero: SqueezeRule = (v) => (v === 0 ? "zero would drop terms; drawn again" : null);

/** Refuses a ζ inside the trace domain or the extension's domain. */
export const zetaRule: SqueezeRule = (v) => {
  if (TRACE_DOMAIN.points.includes(v)) return "inside the trace domain; drawn again";
  if (LDE_DOMAIN.points.includes(v)) return "inside the extension's domain; drawn again";
  return null;
};

/** Refuses a query position already drawn. */
export function distinctFrom(drawn: readonly number[]): SqueezeRule {
  return (v) => (drawn.includes(v) ? "position already drawn; drawn again" : null);
}

/** Subscript digits for symbols such as β₀ and q₃. */
export function subscript(n: number): string {
  return String(n).replace(/\d/g, (d) => "₀₁₂₃₄₅₆₇₈₉"[Number(d)] ?? d);
}

/** A public column's value at an arbitrary point, through H's Lagrange basis. */
export function publicColumnAt(column: PublicColumn, basis: readonly number[]): number {
  let acc = 0;
  column.values.forEach((v, i) => {
    if (v !== 0) acc = add(acc, mul(v, basis[i] ?? 0));
  });
  return acc;
}

/** One opened value at ζ or a shift of it. */
export interface OpenedValue {
  readonly poly: CommittedPoly;
  readonly label: string;
  readonly point: number;
  readonly value: number;
}

/** One constraint's share of the composition at ζ. */
export interface CompositionTerm {
  readonly constraint: ConstraintKey;
  /** αʲ. */
  readonly coefficient: number;
  /** The constraint's selector at ζ. */
  readonly selector: number;
  /** The constraint's rule at ζ. */
  readonly rule: number;
  /** coefficient · selector · rule. */
  readonly term: number;
}

/** The out-of-domain equation, worked out: `C(ζ) = Q(ζ) · (ζ¹⁶ − 1)`. */
export interface OutOfDomainCheck {
  readonly zeta: number;
  readonly alpha: number;
  readonly points: readonly OpeningPoint[];
  readonly values: readonly OpenedValue[];
  /** Public columns at ζ, computed by the verifier from the givens. */
  readonly publicAtZeta: readonly { readonly key: string; readonly value: number }[];
  readonly terms: readonly CompositionTerm[];
  /** C(ζ), from the opened trace values. */
  readonly composition: number;
  /** Q₀(ζ), Q₁(ζ), Q₂(ζ). */
  readonly quotientChunks: readonly number[];
  /** Q(ζ) = Q₀(ζ) + ζ¹⁶·Q₁(ζ) + ζ³²·Q₂(ζ). */
  readonly quotient: number;
  /** ζ¹⁶ − 1. */
  readonly vanishing: number;
  /** Q(ζ) · (ζ¹⁶ − 1), which must equal C(ζ). */
  readonly expected: number;
  readonly holds: boolean;
}

/** Works out the out-of-domain equation from the opened values and the public columns. */
export function outOfDomainCheck(
  publicColumns: readonly PublicColumn[],
  constraintKeys: readonly ConstraintKey[],
  alpha: number,
  zeta: number,
  ood: readonly number[],
): OutOfDomainCheck {
  const basis = lagrangeBasisAt(TRACE_DOMAIN, zeta);
  const publicAtZeta = publicColumns.map((c) => ({ key: c.key, value: publicColumnAt(c, basis) }));
  const given = publicAtZeta[0]?.value ?? 0;
  const selectors = publicAtZeta.slice(1).map((p) => p.value);
  const at = (k: number) => ood[k] ?? 0;
  const frame: Frame = {
    v: at(0),
    zRow: at(1),
    zRowNext: at(2),
    zColumn: at(3),
    zColumnNext: at(4),
    zBox: at(5),
    zBoxNext1: at(6),
    zBoxNext3: at(7),
    given,
  };
  const { value: composition, bodies } = composeAt(frame, selectors, alpha, PERMUTATION_GAMMA);
  const terms = constraintKeys.map((constraint, j) => {
    const coefficient = pow(alpha, j);
    const selector = selectors[j] ?? 0;
    const rule = bodies[j] ?? 0;
    return { constraint, coefficient, selector, rule, term: mul(coefficient, mul(selector, rule)) };
  });
  const quotientChunks = [at(8), at(9), at(10)];
  const z16 = pow(zeta, TRACE_LENGTH);
  const quotient = add(at(8), add(mul(z16, at(9)), mul(mul(z16, z16), at(10))));
  const vanishing = vanishingAt(TRACE_LENGTH, zeta);
  const expected = mul(quotient, vanishing);
  const points = openingPoints(zeta);
  return {
    zeta,
    alpha,
    points,
    values: OPENINGS.map((o, k) => ({
      poly: o.poly,
      label: o.label,
      point: mul(zeta, pow(OMEGA, o.shift)),
      value: at(k),
    })),
    publicAtZeta,
    terms,
    composition,
    quotientChunks,
    quotient,
    vanishing,
    expected,
    holds: composition === expected,
  };
}

/** One term of the combined polynomial at a point: `λᵏ · (f(x) − f(z)) / (x − z)`. */
export interface DeepTerm {
  readonly label: string;
  readonly coefficient: number;
  /** f(x). */
  readonly valueAtX: number;
  /** The opened f(z). */
  readonly opened: number;
  /** z: ζ or a shift of it. */
  readonly point: number;
  readonly term: number;
}

/** A committed polynomial's value at x, from the trace row and quotient row opened at x. */
export function committedAt(
  poly: CommittedPoly,
  traceRow: readonly number[],
  quotientRow: readonly number[],
): number {
  switch (poly) {
    case "v":
      return traceRow[0] ?? 0;
    case "zRow":
      return traceRow[1] ?? 0;
    case "zColumn":
      return traceRow[2] ?? 0;
    case "zBox":
      return traceRow[3] ?? 0;
    case "q0":
      return quotientRow[0] ?? 0;
    case "q1":
      return quotientRow[1] ?? 0;
    case "q2":
      return quotientRow[2] ?? 0;
  }
}

/**
 * The combined (DEEP) polynomial at x: `D(x) = Σₖ λᵏ · (fₖ(x) − fₖ(zₖ)) / (x − zₖ)`
 * over the out-of-domain openings. Low degree only if every opening is true.
 */
export function deepAt(
  x: number,
  traceRow: readonly number[],
  quotientRow: readonly number[],
  zeta: number,
  ood: readonly number[],
  lambda: number,
): { readonly value: number; readonly terms: readonly DeepTerm[] } {
  let value = 0;
  const terms = OPENINGS.map((o, k) => {
    const point = mul(zeta, pow(OMEGA, o.shift));
    const valueAtX = committedAt(o.poly, traceRow, quotientRow);
    const opened = ood[k] ?? 0;
    const coefficient = pow(lambda, k);
    const term = mul(coefficient, div(sub(valueAtX, opened), sub(x, point)));
    value = add(value, term);
    return { label: o.label, coefficient, valueAtX, opened, point, term };
  });
  return { value, terms };
}

const INV_TWO = inv(2);

/** One FRI fold: `f'(x²) = (f(x) + f(−x))/2 + β · (f(x) − f(−x)) / (2x)`. */
export function fold(fx: number, fNegX: number, x: number, beta: number): number {
  const even = mul(add(fx, fNegX), INV_TWO);
  const odd = mul(sub(fx, fNegX), inv(mul(2, x)));
  return add(even, mul(beta, odd));
}
