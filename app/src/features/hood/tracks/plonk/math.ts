/**
 * The PLONK track's toy computations (spec 8, "Proof lab"): a gate table for
 * a 4x4 board with simplified gates, computed from the sample as integers;
 * its copy constraints, the permutation σ; and, over a toy field, the
 * permutation's grand product z, the Fiat–Shamir challenges from a toy
 * SHA-256 transcript, the evaluations at ζ and PI(ζ). Not the circuit of any
 * scheme and not phase 2 code (spec 15). Curve points (the KZG commitments
 * and opening proofs) and pairings are not computed: their bytes and
 * positions come from a seeded generator and say so.
 *
 * The gates, q_L·a + q_R·b + q_O·c + q_M·a·b + q_C + PI = 0, in this order
 * (128 rows for the sample):
 * - a public input row per given and one for the wallet: a − x = 0;
 * - 3 per cell: t = v² − 3v + 2 = (v−1)(v−2), s = v² − 7v + 12 = (v−3)(v−4),
 *   and t·s = 0, which holds only for v in 1..4;
 * - 6 per row, column and box: a + b = s₁, s₁ + c = s₂, s₂ + d − 10 = 0, and
 *   a·b = p₁, p₁·c = p₂, p₂·d − 24 = 0. With every value in 1..4, a sum of 10
 *   and a product of 24 hold only for 1, 2, 3, 4 in some order;
 * - the wallet: w·w − w² = 0, modulo BN254's scalar field;
 * - empty gates up to the domain's size, if the board needs fewer rows.
 *
 * The toy field is F_p with p = 65537, whose multiplicative group has a
 * subgroup of every power-of-two order up to 2¹⁶. The domain is the smallest
 * such subgroup of at least 128 elements that holds every gate: 128 for the
 * sample, 256 for a board with more givens. Copy constraints link every wire
 * position that holds the same variable: the public input rows to the cells
 * they fix, each cell to its range and unit gates, each partial sum and
 * product to the gate that reads it.
 */

import type { HoodInput } from "../../model.ts";
import { hashBytes, hashString, seeded, seededHex } from "../../seed.ts";
import { sub, walletElement } from "../groth16/math.ts";

/** The scalar field of BN254, over which snarkjs's PLONK and `mosaic-plonk` work (spec 15.4, 13.20). */
export const BN254_R =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

// ---------------------------------------------------------------- the toy field

/** The toy field's prime: 2¹⁶ + 1. A real PLONK on Solana works over BN254's scalar field. */
export const TOY_P = 65_537;

const mod = (x: number) => ((x % TOY_P) + TOY_P) % TOY_P;
// Products of two elements stay below 2³³, well inside a double's exact range.
const mul = (a: number, b: number) => (mod(a) * mod(b)) % TOY_P;

function pow(base: number, exp: number): number {
  let out = 1;
  let b = mod(base);
  let e = exp;
  while (e > 0) {
    if (e & 1) out = mul(out, b);
    b = mul(b, b);
    e >>>= 1;
  }
  return out;
}

const inv = (x: number) => pow(x, TOY_P - 2);

/** 3 generates the multiplicative group of F_65537. */
const GENERATOR = 3;

/** The fewest rows of the gate table, the sample's count. */
const MIN_DOMAIN = 128;

/** The domain's size for a table of `rows` gates: a power of two, so it divides p − 1 = 2¹⁶. */
export function domainSize(rows: number): number {
  let n = MIN_DOMAIN;
  while (n < rows) n *= 2;
  return n;
}

/** A generator of the domain of size n: ωⁿ = 1. */
export function omegaOf(n: number): number {
  return pow(GENERATOR, (TOY_P - 1) / n);
}

/** The coset shifts of the b and c columns' identities: H, k₁H and k₂H do not meet. */
export const K1 = GENERATOR;
export const K2 = mul(GENERATOR, GENERATOR);

/** An integer of the gate table in the toy field. */
function toField(value: bigint): number {
  const p = BigInt(TOY_P);
  return Number(((value % p) + p) % p);
}

// ---------------------------------------------------------------- the gate table

/** What a gate checks. */
export type GateKind = "public" | "range" | "row" | "column" | "box" | "wallet" | "padding";

/** The selector values of a gate. */
export interface Selectors {
  readonly L: number;
  readonly R: number;
  readonly O: number;
  readonly M: number;
  readonly C: number;
}

/** One row of the gate table, evaluated. */
export interface Gate {
  readonly index: number;
  readonly kind: GateKind;
  /** Where on the board: "r1 c2", "row 2", "wallet", "given r1 c2". */
  readonly where: string;
  readonly q: Selectors;
  /** The public input's term in this row: −x in a public input row, else 0. */
  readonly pi: bigint;
  readonly a: bigint;
  readonly b: bigint;
  readonly c: bigint;
  /** The variables on the three wires: "v₁₂", "t", "s₁"; "" for an unused wire. */
  readonly names: readonly [string, string, string];
  /** q_L·a + q_R·b + q_O·c + q_M·a·b + q_C + PI; zero when the gate holds. */
  readonly result: bigint;
  readonly ok: boolean;
  /** The gate in symbols: "v·v − 3v + 2 − t = 0". */
  readonly symbolic: string;
  /** With the values: "4·4 − 3·4 + 2 − 6 = 0". */
  readonly numeric: string;
  /** Board cells it reads. */
  readonly cells: readonly number[];
}

/** A run of gates of one kind, for the overview. */
export interface GateSection {
  readonly kind: GateKind;
  readonly label: string;
  readonly start: number;
  readonly count: number;
}

/** One variable's wire positions, linked by the permutation. */
export interface CopyCycle {
  readonly name: string;
  /** The board cell it holds, for cell variables. */
  readonly cell: number | null;
  /** Wire positions, `column · n + row` for a domain of n rows, in table order. */
  readonly positions: readonly number[];
}

/** The challenges drawn from a transcript, in the toy field, and their hashes. */
export interface Challenges {
  readonly beta: number;
  readonly gamma: number;
  readonly alpha: number;
  readonly zeta: number;
  readonly v: number;
  readonly u: number;
  /** The first bytes of each challenge's hash, in hex. */
  readonly hex: Readonly<Record<ChallengeName, string>>;
}

/** The challenges, in the order the transcript draws them. */
export const CHALLENGE_NAMES = ["beta", "gamma", "alpha", "zeta", "v", "u"] as const;
export type ChallengeName = (typeof CHALLENGE_NAMES)[number];

/** Greek letters of the challenges. */
export const CHALLENGE_SYMBOL: Readonly<Record<ChallengeName, string>> = {
  beta: "β",
  gamma: "γ",
  alpha: "α",
  zeta: "ζ",
  v: "v",
  u: "u",
};

/** The six evaluations at ζ the proof carries, in the toy field. */
export interface Evaluations {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly s1: number;
  readonly s2: number;
  /** z at ζω. */
  readonly zw: number;
}

/** What one party computes at its own ζ: the vanishing polynomial, the first Lagrange basis and PI. */
export interface AtZeta {
  readonly zh: number;
  readonly l1: number;
  readonly pi: number;
}

/** Values for drawing curve points and pairings: seeded, not computed. */
export interface PlonkDrawn {
  /** Each commitment's bytes, as hex, for the transcript's drawing. */
  readonly commitments: Readonly<Record<CommitmentName, string>>;
  /** Heights of the quotient's coefficients, in [−1, 1], for its drawing. */
  readonly quotient: readonly number[];
  /** Directions, in degrees, of the vectors summed into [D], [F] and [E]. */
  readonly combine: readonly number[];
  /** The shift of the combined point when the challenges differ. */
  readonly copiedShift: number;
  /** The two pairings' values, drawn as angles: equal for a valid proof. */
  readonly pairing: number;
}

/** The nine commitments of a PLONK proof (snarkjs layout). */
export const COMMITMENT_NAMES = [
  "a",
  "b",
  "c",
  "z",
  "tlo",
  "tmid",
  "thi",
  "wzeta",
  "wzetaw",
] as const;
export type CommitmentName = (typeof COMMITMENT_NAMES)[number];

/** How each commitment is written. */
export const COMMITMENT_LABEL: Readonly<Record<CommitmentName, string>> = {
  a: "[a]",
  b: "[b]",
  c: "[c]",
  z: "[z]",
  tlo: "[t_lo]",
  tmid: "[t_mid]",
  thi: "[t_hi]",
  wzeta: "[W_ζ]",
  wzetaw: "[W_ζω]",
};

/** The PLONK track's data. */
export interface PlonkData {
  readonly side: number;
  /** Every row of the domain, the empty gates that pad it included. */
  readonly gates: readonly Gate[];
  /** The gates the board needs, before the padding. */
  readonly rows: number;
  /** The domain's size: the table's rows with the padding, a power of two. */
  readonly domain: number;
  /** The first gate the solution breaks: where the prover stops. */
  readonly firstBroken: number | null;
  readonly sections: readonly GateSection[];
  /** Variables on two or more wires, linked by σ. */
  readonly cycles: readonly CopyCycle[];
  /** σ: each wire position to the next of its variable's positions. */
  readonly sigma: readonly number[];
  /** Public inputs: the givens in cell order, then the wallet. */
  readonly publicInputs: readonly { readonly label: string; readonly value: bigint }[];
  /** The wallet as a field element (toy encoding), for the prover's wallet and the sender's. */
  readonly wallet: bigint;
  readonly senderWallet: bigint;
  /** z(ωⁱ) for i from 0 to the domain's size, in the toy field: it starts at 1 and comes back to 1. */
  readonly z: readonly number[];
  /** The prover's challenges, and the verifier's from the replayed transcript. */
  readonly prover: Challenges;
  readonly verifier: Challenges;
  readonly evaluations: Evaluations;
  readonly atZeta: { readonly prover: AtZeta; readonly verifier: AtZeta };
  readonly drawn: PlonkDrawn;
}

const show = (v: bigint) => (v < 0n ? `−${-v}` : String(v));

function unitsOf(side: number) {
  const box = Math.round(Math.sqrt(side));
  const rows = Array.from({ length: side }, (_, r) =>
    Array.from({ length: side }, (_, c) => r * side + c),
  );
  const cols = Array.from({ length: side }, (_, c) =>
    Array.from({ length: side }, (_, r) => r * side + c),
  );
  const boxes = Array.from({ length: side }, (_, b) => {
    const r0 = Math.floor(b / box) * box;
    const c0 = (b % box) * box;
    return Array.from(
      { length: side },
      (_, i) => (r0 + Math.floor(i / box)) * side + c0 + (i % box),
    );
  });
  return { rows, cols, boxes };
}

interface Built {
  gates: Gate[];
  /** The gates before the padding. */
  rows: number;
  sections: GateSection[];
  /** Each wire position's variable id. */
  wireVar: number[];
  /** Each variable's name and cell. */
  vars: { name: string; cell: number | null }[];
  publicInputs: { label: string; value: bigint }[];
  wallet: bigint;
  senderWallet: bigint;
}

/** The gate table and its wiring, for a 4x4 board. */
export function buildGates(input: HoodInput): Built {
  const side = input.boxSide * input.boxSide;
  const count = side * side;
  const { solution, givens } = input;
  const sum = BigInt((side * (side + 1)) / 2);
  let product = 1n;
  for (let k = 2; k <= side; k++) product *= BigInt(k);
  const rc = (i: number) => `${sub(Math.floor(i / side) + 1)}${sub((i % side) + 1)}`;
  const where = (i: number) => `r${Math.floor(i / side) + 1} c${(i % side) + 1}`;

  const vars: { name: string; cell: number | null }[] = [];
  const newVar = (name: string, cell: number | null = null) => {
    vars.push({ name, cell });
    return vars.length - 1;
  };
  const cellVar = Array.from({ length: count }, (_, i) => newVar(`v${rc(i)}`, i));
  const walletVar = newVar("w");

  const gates: Gate[] = [];
  const wiring: [number, number, number][] = [];
  const sections: GateSection[] = [];
  const section = (kind: GateKind, label: string, body: () => void) => {
    const start = gates.length;
    body();
    sections.push({ kind, label, start, count: gates.length - start });
  };
  const values = new Map<number, bigint>();
  cellVar.forEach((v, i) => {
    values.set(v, BigInt(solution[i] ?? 0));
  });
  const wallet = walletElement(input.prover);
  const senderWallet = walletElement(input.sender);
  values.set(walletVar, wallet);

  /** A variable no other wire reads: an unused wire, alone in its cycle. */
  const unused = () => {
    const v = newVar("");
    values.set(v, 0n);
    return v;
  };

  const gate = (g: {
    kind: GateKind;
    where: string;
    q: Selectors;
    pi?: bigint;
    wires: [number, number, number];
    symbolic: string;
    cells: readonly number[];
    /** For the wallet's rows, whose values are too long to write out. */
    numeric?: string;
    modulus?: bigint;
  }) => {
    const [va, vb, vc] = g.wires;
    const a = values.get(va) ?? 0n;
    const b = values.get(vb) ?? 0n;
    const c = values.get(vc) ?? 0n;
    const pi = g.pi ?? 0n;
    const { L, R, O, M, C } = g.q;
    let result = BigInt(L) * a + BigInt(R) * b + BigInt(O) * c + BigInt(M) * a * b + BigInt(C) + pi;
    if (g.modulus) result = ((result % g.modulus) + g.modulus) % g.modulus;
    const parts: string[] = [];
    if (M) parts.push(`${M === 1 ? "" : M === -1 ? "−" : `${M}·`}${show(a)}·${show(b)}`);
    if (L) parts.push(`${L === 1 ? "" : L === -1 ? "−" : `${L}·`}${show(a)}`);
    if (R) parts.push(`${R === 1 ? "" : R === -1 ? "−" : `${R}·`}${show(b)}`);
    if (O) parts.push(`${O === 1 ? "" : O === -1 ? "−" : `${O}·`}${show(c)}`);
    if (C) parts.push(String(C));
    if (pi) parts.push(show(pi));
    const numeric =
      g.numeric ??
      `${parts
        .join(" + ")
        .replace(/\+ −/g, "− ")
        .replace(/\+ -/g, "− ")}${g.modulus ? " (mod r)" : ""} = ${show(result)}`;
    gates.push({
      index: gates.length,
      kind: g.kind,
      where: g.where,
      q: g.q,
      pi,
      a,
      b,
      c,
      names: [vars[va]?.name ?? "", vars[vb]?.name ?? "", vars[vc]?.name ?? ""],
      result,
      ok: result === 0n,
      symbolic: g.symbolic,
      numeric,
      cells: g.cells,
    });
    wiring.push(g.wires);
  };
  const selectors = (q: Partial<Selectors>): Selectors => ({ L: 0, R: 0, O: 0, M: 0, C: 0, ...q });

  // Public inputs: each fixes a wire to its value; copy constraints carry it to the cell.
  const publicInputs: { label: string; value: bigint }[] = [];
  section("public", "public inputs", () => {
    for (let i = 0; i < count; i++) {
      const g = givens[i] ?? 0;
      if (!g) continue;
      publicInputs.push({ label: `g${rc(i)}`, value: BigInt(g) });
      gate({
        kind: "public",
        where: `given ${where(i)}`,
        q: selectors({ L: 1 }),
        pi: -BigInt(g),
        wires: [cellVar[i] ?? 0, unused(), unused()],
        symbolic: `v${rc(i)} − g${rc(i)} = 0`,
        cells: [i],
      });
    }
    publicInputs.push({ label: "w", value: wallet });
    gate({
      kind: "public",
      where: "wallet",
      q: selectors({ L: 1 }),
      pi: -wallet,
      wires: [walletVar, unused(), unused()],
      symbolic: "w − x_w = 0",
      numeric: "w − w = 0",
      cells: [],
      modulus: BN254_R,
    });
  });

  section("range", "cells", () => {
    for (let i = 0; i < count; i++) {
      const v = cellVar[i] ?? 0;
      const x = values.get(v) ?? 0n;
      const t = newVar(`t${rc(i)}`, i);
      values.set(t, x * x - 3n * x + 2n);
      const s = newVar(`s${rc(i)}`, i);
      values.set(s, x * x - 7n * x + 12n);
      gate({
        kind: "range",
        where: where(i),
        q: selectors({ M: 1, L: -3, O: -1, C: 2 }),
        wires: [v, v, t],
        symbolic: "v·v − 3v − t + 2 = 0",
        cells: [i],
      });
      gate({
        kind: "range",
        where: where(i),
        q: selectors({ M: 1, L: -7, O: -1, C: 12 }),
        wires: [v, v, s],
        symbolic: "v·v − 7v − s + 12 = 0",
        cells: [i],
      });
      gate({
        kind: "range",
        where: where(i),
        q: selectors({ M: 1 }),
        wires: [t, s, unused()],
        symbolic: "t·s = 0",
        cells: [i],
      });
    }
  });

  const { rows, cols, boxes } = unitsOf(side);
  const units = (kind: "row" | "column" | "box", list: number[][], label: string) =>
    section(kind, label, () => {
      list.forEach((cells, u) => {
        const name = `${kind} ${u + 1}`;
        const [c0, c1, c2, c3] = cells.map((i) => cellVar[i] ?? 0) as [
          number,
          number,
          number,
          number,
        ];
        const val = (v: number) => values.get(v) ?? 0n;
        const s1 = newVar("s₁");
        values.set(s1, val(c0) + val(c1));
        const s2 = newVar("s₂");
        values.set(s2, val(s1) + val(c2));
        gate({
          kind,
          where: name,
          q: selectors({ L: 1, R: 1, O: -1 }),
          wires: [c0, c1, s1],
          symbolic: "a + b − s₁ = 0",
          cells,
        });
        gate({
          kind,
          where: name,
          q: selectors({ L: 1, R: 1, O: -1 }),
          wires: [s1, c2, s2],
          symbolic: "s₁ + c − s₂ = 0",
          cells,
        });
        gate({
          kind,
          where: name,
          q: selectors({ L: 1, R: 1, C: -Number(sum) }),
          wires: [s2, c3, unused()],
          symbolic: `s₂ + d − ${sum} = 0`,
          cells,
        });
        const p1 = newVar("p₁");
        values.set(p1, val(c0) * val(c1));
        const p2 = newVar("p₂");
        values.set(p2, val(p1) * val(c2));
        gate({
          kind,
          where: name,
          q: selectors({ M: 1, O: -1 }),
          wires: [c0, c1, p1],
          symbolic: "a·b − p₁ = 0",
          cells,
        });
        gate({
          kind,
          where: name,
          q: selectors({ M: 1, O: -1 }),
          wires: [p1, c2, p2],
          symbolic: "p₁·c − p₂ = 0",
          cells,
        });
        gate({
          kind,
          where: name,
          q: selectors({ M: 1, C: -Number(product) }),
          wires: [p2, c3, unused()],
          symbolic: `p₂·d − ${product} = 0`,
          cells,
        });
      });
    });
  units("row", rows, "rows");
  units("column", cols, "columns");
  units("box", boxes, "boxes");

  section("wallet", "wallet", () => {
    const w2 = newVar("w²");
    values.set(w2, (wallet * wallet) % BN254_R);
    gate({
      kind: "wallet",
      where: "wallet",
      q: selectors({ M: 1, O: -1 }),
      wires: [walletVar, walletVar, w2],
      symbolic: "w·w − w² = 0",
      numeric: "w·w − w² = 0 (mod r)",
      cells: [],
      modulus: BN254_R,
    });
  });

  // Pad to the domain's size with empty gates, should a board need fewer rows.
  const rowCount = gates.length;
  const domain = domainSize(rowCount);
  if (domain > rowCount) {
    section("padding", "padding", () => {
      while (gates.length < domain) {
        gate({
          kind: "padding",
          where: "padding",
          q: selectors({}),
          wires: [unused(), unused(), unused()],
          symbolic: "0 = 0",
          cells: [],
        });
      }
    });
  }

  const n = gates.length;
  const wireVar = new Array<number>(3 * n).fill(0);
  wiring.forEach(([a, b, c], row) => {
    wireVar[row] = a;
    wireVar[n + row] = b;
    wireVar[2 * n + row] = c;
  });
  return { gates, rows: rowCount, sections, wireVar, vars, publicInputs, wallet, senderWallet };
}

/** σ and the cycles of the variables on two or more wires. */
function permutation(
  wireVar: readonly number[],
  vars: readonly { name: string; cell: number | null }[],
) {
  const byVar = new Map<number, number[]>();
  wireVar.forEach((v, pos) => {
    const list = byVar.get(v) ?? [];
    list.push(pos);
    byVar.set(v, list);
  });
  const n = wireVar.length / 3;
  const sigma = wireVar.map((_, pos) => pos);
  const cycles: CopyCycle[] = [];
  for (const [v, positions] of byVar) {
    positions.forEach((pos, k) => {
      sigma[pos] = positions[(k + 1) % positions.length] ?? pos;
    });
    if (positions.length > 1) {
      const sorted = [...positions].sort((x, y) => (x % n) - (y % n) || x - y);
      cycles.push({ name: vars[v]?.name ?? "", cell: vars[v]?.cell ?? null, positions: sorted });
    }
  }
  return { sigma, cycles };
}

/** A wire position's identity in the toy field: kᶜ·ωʳ for column c and row r. */
function identity(pos: number, n: number): number {
  const col = Math.floor(pos / n);
  const row = pos % n;
  const k = col === 0 ? 1 : col === 1 ? K1 : K2;
  return mul(k, pow(omegaOf(n), row));
}

/**
 * The grand product: z(ω⁰) = 1 and z(ωⁱ⁺¹) = z(ωⁱ) times, for each column,
 * (w + β·id + γ) / (w + β·σ(id) + γ). It comes back to 1 after the last row
 * exactly when every wire equals the wires σ links it to.
 */
export function grandProduct(
  wires: readonly number[],
  sigma: readonly number[],
  n: number,
  beta: number,
  gamma: number,
): number[] | null {
  const z = [1];
  let acc = 1;
  for (let row = 0; row < n; row++) {
    let num = 1;
    let den = 1;
    for (let col = 0; col < 3; col++) {
      const pos = col * n + row;
      const w = wires[pos] ?? 0;
      num = mul(num, mod(w + mul(beta, identity(pos, n)) + gamma));
      den = mul(den, mod(w + mul(beta, identity(sigma[pos] ?? pos, n)) + gamma));
    }
    if (den === 0 || num === 0) return null;
    acc = mul(acc, mul(num, inv(den)));
    z.push(acc);
  }
  return z;
}

/** Lᵢ(x) on the domain: ωⁱ·(xⁿ − 1) / (n·(x − ωⁱ)), for x outside it. */
function lagrange(i: number, x: number, n: number): number {
  const wi = pow(omegaOf(n), i);
  return mul(mul(wi, mod(pow(x, n) - 1)), inv(mul(n, mod(x - wi))));
}

/** The polynomial through `values` on the domain, plus blinding·Z_H, at x outside the domain. */
function evaluateAt(values: readonly number[], x: number, n: number, blinding: number[]): number {
  let acc = 0;
  values.forEach((v, i) => {
    if (v) acc = mod(acc + mul(v, lagrange(i, x, n)));
  });
  let blind = 0;
  for (let k = blinding.length - 1; k >= 0; k--) blind = mod(mul(blind, x) + (blinding[k] ?? 0));
  return mod(acc + mul(blind, mod(pow(x, n) - 1)));
}

// ---------------------------------------------------------------- the toy transcript

/** SHA-256 of bytes, through WebCrypto. */
async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return new Uint8Array(digest);
}

const fieldBytes = (x: number) => Uint8Array.from([(x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff]);

function bigBytes(x: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = ((x % BN254_R) + BN254_R) % BN254_R;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const toHex = (bytes: Uint8Array, count: number) =>
  Array.from(bytes.slice(0, count), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * A challenge: the hash of the absorbed bytes, reduced into the toy field. A
 * hash that lands on 0 or in the domain is hashed again with a counter, which
 * a 254-bit field makes needless.
 */
async function challenge(
  parts: readonly Uint8Array[],
  /** The domain's size, if the challenge must lie outside it. */
  avoidDomain: number | null = null,
): Promise<{ value: number; hex: string }> {
  for (let counter = 0; ; counter++) {
    const digest = await sha256(concat([...parts, Uint8Array.from([counter])]));
    const value = ((digest[0] ?? 0) * 65_536 + (digest[1] ?? 0) * 256 + (digest[2] ?? 0)) % TOY_P;
    const usable = value !== 0 && (avoidDomain === null || pow(value, avoidDomain) !== 1);
    if (usable) return { value, hex: toHex(digest, 4) };
  }
}

/**
 * The transcript's challenges, in the order snarkjs draws them, with SHA-256
 * for Keccak: β from the verifying key, the public inputs and [a], [b], [c];
 * γ from β; α from β, γ and [z]; ζ from α and the quotient's three parts; v
 * from ζ and the six evaluations; u from the two opening proofs.
 */
async function transcript(
  n: number,
  publicInputs: readonly bigint[],
  commitments: Readonly<Record<CommitmentName, string>>,
  evaluations: Evaluations | null,
  vkBytes: Uint8Array,
  wires: readonly number[],
  sigma: readonly number[],
): Promise<{ challenges: Challenges; z: number[] }> {
  const c = (name: CommitmentName) => hexBytes(commitments[name]);
  let beta = await challenge([vkBytes, ...publicInputs.map(bigBytes), c("a"), c("b"), c("c")]);
  let gamma = await challenge([fieldBytes(beta.value)]);
  let z = grandProduct(wires, sigma, n, beta.value, gamma.value);
  // A zero factor in the toy field: draw again. Over BN254 this does not happen.
  for (let k = 1; z === null; k++) {
    beta = await challenge([fieldBytes(beta.value), Uint8Array.from([k])]);
    gamma = await challenge([fieldBytes(beta.value)]);
    z = grandProduct(wires, sigma, n, beta.value, gamma.value);
  }
  const alpha = await challenge([fieldBytes(beta.value), fieldBytes(gamma.value), c("z")]);
  const zeta = await challenge([fieldBytes(alpha.value), c("tlo"), c("tmid"), c("thi")], n);
  const e = evaluations;
  const v = await challenge([
    fieldBytes(zeta.value),
    ...(e ? [e.a, e.b, e.c, e.s1, e.s2, e.zw].map(fieldBytes) : []),
  ]);
  const u = await challenge([c("wzeta"), c("wzetaw")]);
  return {
    challenges: {
      beta: beta.value,
      gamma: gamma.value,
      alpha: alpha.value,
      zeta: zeta.value,
      v: v.value,
      u: u.value,
      hex: {
        beta: beta.hex,
        gamma: gamma.hex,
        alpha: alpha.hex,
        zeta: zeta.hex,
        v: v.hex,
        u: u.hex,
      },
    },
    z,
  };
}

function atZeta(zeta: number, publicInputs: readonly bigint[], n: number): AtZeta {
  let pi = 0;
  publicInputs.forEach((x, i) => {
    pi = mod(pi - mul(toField(x), lagrange(i, zeta, n)));
  });
  return { zh: mod(pow(zeta, n) - 1), l1: lagrange(0, zeta, n), pi };
}

// ---------------------------------------------------------------- drawn values

function drawnValues(input: HoodInput, n: number): PlonkDrawn {
  const board = new Uint8Array(input.givens.length + input.solution.length);
  board.set(input.givens, 0);
  board.set(input.solution, input.givens.length);
  const next = seeded(hashBytes(board) ^ hashString(`plonk:${input.prover}`));
  const commitments = Object.fromEntries(
    COMMITMENT_NAMES.map((name) => [name, seededHex(next, 128)]),
  ) as Record<CommitmentName, string>;
  const shape = seeded(hashString("sudoku-bounty/hood/plonk/shape"));
  const quotient = Array.from({ length: 3 * n + 6 }, (_, i) => {
    const envelope = 0.35 + 0.65 * Math.abs(Math.sin(i / 23 + 0.7));
    return (shape() * 2 - 1) * envelope;
  });
  // The terms of [D], then [F], then [E]: they turn steadily, so the sum draws an arc.
  const combine = Array.from({ length: 11 }, (_, i) => -20 + i * 15 + (shape() - 0.5) * 18);
  return {
    commitments,
    quotient,
    combine,
    copiedShift: 70 + (hashString(`${input.prover}|${input.sender}`) % 80),
    pairing: next() * 300 + 30,
  };
}

/** Everything the PLONK track draws, from one input. */
export async function plonkData(input: HoodInput): Promise<PlonkData> {
  const built = buildGates(input);
  const n = built.gates.length;
  const { sigma, cycles } = permutation(built.wireVar, built.vars);
  const wires = [
    ...built.gates.map((g) => toField(g.a)),
    ...built.gates.map((g) => toField(g.b)),
    ...built.gates.map((g) => toField(g.c)),
  ];
  const drawn = drawnValues(input, n);
  const vkBytes = new TextEncoder().encode("sudoku-bounty/hood/plonk/vk");
  const proverInputs = built.publicInputs.map((p) => p.value);
  const senderInputs = proverInputs.map((x, i) =>
    i === proverInputs.length - 1 ? built.senderWallet : x,
  );

  // The prover: challenges up to ζ, then the evaluations, then v.
  const first = await transcript(n, proverInputs, drawn.commitments, null, vkBytes, wires, sigma);
  const zeta = first.challenges.zeta;
  const blind = seeded(hashString(`plonk-blinding:${input.prover}`));
  const scalar = () => 1 + Math.floor(blind() * (TOY_P - 1));
  const column = (k: number) => wires.slice(k * n, (k + 1) * n);
  const sigmaColumn = (k: number) =>
    Array.from({ length: n }, (_, row) => identity(sigma[k * n + row] ?? 0, n));
  const evaluations: Evaluations = {
    a: evaluateAt(column(0), zeta, n, [scalar(), scalar()]),
    b: evaluateAt(column(1), zeta, n, [scalar(), scalar()]),
    c: evaluateAt(column(2), zeta, n, [scalar(), scalar()]),
    s1: evaluateAt(sigmaColumn(0), zeta, n, []),
    s2: evaluateAt(sigmaColumn(1), zeta, n, []),
    zw: evaluateAt(first.z.slice(0, n), mul(zeta, omegaOf(n)), n, [scalar(), scalar(), scalar()]),
  };
  const prover = await transcript(
    n,
    proverInputs,
    drawn.commitments,
    evaluations,
    vkBytes,
    wires,
    sigma,
  );
  const verifier = await transcript(
    n,
    senderInputs,
    drawn.commitments,
    evaluations,
    vkBytes,
    wires,
    sigma,
  );
  return {
    side: input.boxSide * input.boxSide,
    gates: built.gates,
    rows: built.rows,
    domain: n,
    firstBroken: built.gates.find((g) => !g.ok)?.index ?? null,
    sections: built.sections,
    cycles,
    sigma,
    publicInputs: built.publicInputs,
    wallet: built.wallet,
    senderWallet: built.senderWallet,
    z: prover.z,
    prover: prover.challenges,
    verifier: verifier.challenges,
    evaluations,
    atZeta: {
      prover: atZeta(prover.challenges.zeta, proverInputs, n),
      verifier: atZeta(verifier.challenges.zeta, senderInputs, n),
    },
    drawn,
  };
}
