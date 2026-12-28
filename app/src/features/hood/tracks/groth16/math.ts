/**
 * The Groth16 track's toy computations (spec 8, "Proof lab"): a witness and
 * rank-1 constraints `a · b = c` for a 4x4 board, computed from the sample as
 * real integers, and six of those constraints turned into polynomials and
 * the quotient `h`, over the real numbers for drawing. Simplified
 * constraints, toy parameters: not the circuit of any scheme and not phase 2
 * code (spec 15). Curve points and pairings are not computed here; the
 * values for drawing them come from a seeded generator and say so.
 *
 * The constraints:
 * - each cell's range: (v−1)(v−2) = t₁, t₁·(v−3) = t₂, t₂·(v−4) = 0;
 * - each row, column and box: (a+b+c+d)·1 = 10 and a·b = p₁, p₁·c = p₂,
 *   p₂·d = 24. With every value in 1..4, a sum of 10 and a product of 24
 *   hold only for 1, 2, 3, 4 in some order. (This does not carry over to
 *   9x9, where 1,2,4,4,4,5,7,9,9 has the sum and product of 1..9.)
 * - each given: v·1 = g, with g a public input;
 * - the wallet: w·w = w², so the wallet, a public input, is in a
 *   constraint and the proof is bound to it (spec 15.3).
 */

import type { HoodInput } from "../../model.ts";
import { base58Bytes } from "../../sample.ts";
import { hashBytes, hashString, seeded, seededHex } from "../../seed.ts";

/** The scalar field of BLS12-381, over which the program verifies Groth16 (spec 15.4). */
export const BLS12_381_R =
  52435875175126190479447740508185965837690552500527637822603658699938581184513n;

const SUB = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"];

/** A number in subscript digits. */
export function sub(value: number): string {
  return String(value)
    .split("")
    .map((d) => SUB[Number(d)] ?? d)
    .join("");
}

/** Where a witness value comes from. */
export type WitnessGroup = "one" | "public" | "cell" | "range" | "product" | "wallet";

/** One value of the witness vector z. */
export interface WitnessSlot {
  readonly index: number;
  readonly group: WitnessGroup;
  readonly label: string;
  readonly value: bigint;
  /** The board cell it holds or belongs to. */
  readonly cell: number | null;
  /** The constraint that defines it, for computed values; null for the inputs. */
  readonly definedBy: number | null;
}

/** What a constraint checks. */
export type ConstraintGroup = "range" | "row" | "column" | "box" | "given" | "wallet";

/** One rank-1 constraint, evaluated: ⟨A, z⟩ · ⟨B, z⟩ = ⟨C, z⟩. */
export interface ConstraintRow {
  readonly index: number;
  readonly group: ConstraintGroup;
  /** The unit's index for rows, columns and boxes. */
  readonly unit: number | null;
  readonly a: bigint;
  readonly b: bigint;
  readonly c: bigint;
  readonly ok: boolean;
  /** The constraint in symbols: "(v − 1) · (v − 2) = t₁". */
  readonly symbolic: string;
  /** With the values: "(4 − 1) · (4 − 2) = 6". */
  readonly numeric: string;
  /** Where on the board: "r1 c2", "row 2", "box 1", "wallet". */
  readonly where: string;
  /** Board cells it reads. */
  readonly cells: readonly number[];
}

/** A run of constraints of one group, for the overview. */
export interface ConstraintSection {
  readonly group: ConstraintGroup;
  readonly label: string;
  readonly start: number;
  readonly count: number;
}

/** Six constraints turned into polynomials, over the reals, for drawing. */
export interface Qap {
  /** The constraints used, by index. */
  readonly rows: readonly number[];
  /** x = 1 … 6: one point per constraint. */
  readonly xs: readonly number[];
  readonly a: readonly number[];
  readonly b: readonly number[];
  readonly c: readonly number[];
  /** Coefficients, lowest degree first. */
  readonly A: readonly number[];
  readonly B: readonly number[];
  readonly C: readonly number[];
  /** A·B − C. */
  readonly P: readonly number[];
  /** (x − 1)(x − 2)…(x − 6). */
  readonly Z: readonly number[];
  /** P / Z: no remainder. */
  readonly H: readonly number[];
  /** The largest remainder coefficient of P / Z, near 0 up to rounding. */
  readonly remainder: number;
}

/** Values for the drawings of curve points and pairings: seeded, not computed. */
export interface Drawn {
  /** Where A and C sit on the drawn G1 curve, as x in [−1.2, 2.2]. */
  readonly ax: number;
  readonly cx: number;
  /** Where B sits on the drawn G2 curve, as a parameter in [0, 1]. */
  readonly bt: number;
  /** The blinding values r and s, as hex of their first bytes. */
  readonly r: string;
  readonly s: string;
  /** The verifying key's IC directions, in degrees, one per public input and IC₀. */
  readonly icAngles: readonly number[];
  /** The direction of the wallet's term for the prover's wallet and the sender's. */
  readonly walletAngle: number;
  readonly senderAngle: number;
  /** The four pairing values, drawn as angles that sum to 0 modulo 360 for a valid proof. */
  readonly pairing: readonly [number, number, number, number];
  /** How far the vk_x pairing turns when the public inputs differ. */
  readonly copiedShift: number;
}

/** The Groth16 track's data. */
export interface Groth16Data {
  readonly side: number;
  readonly witness: readonly WitnessSlot[];
  readonly rows: readonly ConstraintRow[];
  /** The first constraint the solution breaks: where the witness generator stops. */
  readonly firstBroken: number | null;
  readonly sections: readonly ConstraintSection[];
  /** Public inputs: the givens in cell order, then the wallet. */
  readonly publicInputs: readonly {
    readonly label: string;
    readonly value: bigint;
    readonly cell: number | null;
  }[];
  /** The wallet as a field element, for the prover's wallet and the sender's (toy encoding). */
  readonly wallet: bigint;
  readonly senderWallet: bigint;
  readonly qap: Qap;
  readonly drawn: Drawn;
}

/** The toy encoding of a wallet: its first 31 bytes, big-endian, a number below both BLS12-381's and BN254's scalar fields. */
export function walletElement(address: string): bigint {
  const bytes =
    base58Bytes(address) ?? new TextEncoder().encode(address.padEnd(32, "1")).slice(0, 32);
  let v = 0n;
  for (let i = 0; i < 31; i++) v = (v << 8n) | BigInt(bytes[i] ?? 0);
  return v;
}

/** A field element as hex. */
export function hex(value: bigint): string {
  return `0x${value.toString(16)}`;
}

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

const show = (v: bigint) => (v < 0n ? `−${-v}` : String(v));
const paren = (v: bigint) => (v < 0n ? `(${show(v)})` : show(v));

/** The witness and the constraints for a 4x4 board. */
export function buildR1cs(input: HoodInput): Omit<Groth16Data, "qap" | "drawn"> {
  const side = input.boxSide * input.boxSide;
  const count = side * side;
  const { solution, givens } = input;
  const sum = BigInt((side * (side + 1)) / 2);
  let product = 1n;
  for (let k = 2; k <= side; k++) product *= BigInt(k);

  const witness: WitnessSlot[] = [];
  const add = (slot: Omit<WitnessSlot, "index">) => {
    witness.push({ ...slot, index: witness.length });
    return witness.length - 1;
  };
  const rc = (i: number) => `${sub(Math.floor(i / side) + 1)}${sub((i % side) + 1)}`;
  const where = (i: number) => `r${Math.floor(i / side) + 1} c${(i % side) + 1}`;

  add({ group: "one", label: "1", value: 1n, cell: null, definedBy: null });
  const publicInputs: { label: string; value: bigint; cell: number | null }[] = [];
  for (let i = 0; i < count; i++) {
    const g = givens[i] ?? 0;
    if (!g) continue;
    add({ group: "public", label: `g${rc(i)}`, value: BigInt(g), cell: i, definedBy: null });
    publicInputs.push({ label: `g${rc(i)}`, value: BigInt(g), cell: i });
  }
  const wallet = walletElement(input.prover);
  const senderWallet = walletElement(input.sender);
  add({ group: "public", label: "w", value: wallet, cell: null, definedBy: null });
  publicInputs.push({ label: "w", value: wallet, cell: null });
  for (let i = 0; i < count; i++)
    add({
      group: "cell",
      label: `v${rc(i)}`,
      value: BigInt(solution[i] ?? 0),
      cell: i,
      definedBy: null,
    });

  const rows: ConstraintRow[] = [];
  const sections: ConstraintSection[] = [];
  const section = (group: ConstraintGroup, label: string, body: () => void) => {
    const start = rows.length;
    body();
    sections.push({ group, label, start, count: rows.length - start });
  };
  const row = (r: Omit<ConstraintRow, "index" | "ok">) => {
    rows.push({ ...r, index: rows.length, ok: r.a * r.b === r.c });
    return rows.length - 1;
  };

  section("range", "cell values", () => {
    for (let i = 0; i < count; i++) {
      const v = BigInt(solution[i] ?? 0);
      // A chain of side − 1 products: (v−1)(v−2)…(v−side) = 0 holds only for v in 1..side.
      let t = v - 1n;
      let label = "(v − 1)";
      for (let k = 2; k <= side; k++) {
        const factor = v - BigInt(k);
        const next = t * factor;
        const lastFactor = k === side;
        const name = lastFactor ? "0" : `t${sub(k - 1)}`;
        const at = row({
          group: "range",
          unit: null,
          a: t,
          b: factor,
          c: lastFactor ? 0n : next,
          symbolic: `${label} · (v − ${k}) = ${name}`,
          numeric: `${paren(t)} · ${paren(factor)} = ${show(next)}`,
          where: where(i),
          cells: [i],
        });
        if (!lastFactor)
          add({
            group: "range",
            label: `t${sub(k - 1)}${rc(i)}`,
            value: next,
            cell: i,
            definedBy: at,
          });
        t = next;
        label = `t${sub(k - 1)}`;
      }
    }
  });

  const { rows: rowUnits, cols, boxes } = unitsOf(side);
  const unitRows = (group: "row" | "column" | "box", units: number[][], label: string) =>
    section(group, label, () => {
      units.forEach((cells, u) => {
        const vals = cells.map((i) => BigInt(solution[i] ?? 0));
        const total = vals.reduce((a, b) => a + b, 0n);
        const name =
          group === "row"
            ? `row ${u + 1}`
            : group === "column"
              ? `column ${u + 1}`
              : `box ${u + 1}`;
        row({
          group,
          unit: u,
          a: total,
          b: 1n,
          c: sum,
          symbolic: `(${cells.map((_, k) => String.fromCharCode(97 + k)).join(" + ")}) · 1 = ${sum}`,
          numeric: `(${vals.map(show).join(" + ")}) · 1 = ${show(total)}`,
          where: name,
          cells,
        });
        let p = vals[0] ?? 0n;
        for (let k = 1; k < vals.length; k++) {
          const v = vals[k] ?? 0n;
          const last = k === vals.length - 1;
          const next = p * v;
          const at = row({
            group,
            unit: u,
            a: p,
            b: v,
            c: last ? product : next,
            symbolic: `${k === 1 ? "a" : `p${sub(k - 1)}`} · ${String.fromCharCode(97 + k)} = ${last ? String(product) : `p${sub(k)}`}`,
            numeric: `${show(p)} · ${show(v)} = ${show(next)}`,
            where: name,
            cells,
          });
          if (!last)
            add({
              group: "product",
              label: `p${sub(k)}`,
              value: next,
              cell: cells[0] ?? null,
              definedBy: at,
            });
          p = next;
        }
      });
    });
  unitRows("row", rowUnits, "rows");
  unitRows("column", cols, "columns");
  unitRows("box", boxes, "boxes");

  section("given", "givens", () => {
    for (let i = 0; i < count; i++) {
      const g = givens[i] ?? 0;
      if (!g) continue;
      const v = BigInt(solution[i] ?? 0);
      row({
        group: "given",
        unit: null,
        a: v,
        b: 1n,
        c: BigInt(g),
        symbolic: `v${rc(i)} · 1 = g${rc(i)}`,
        numeric: `${show(v)} · 1 = ${g}`,
        where: where(i),
        cells: [i],
      });
    }
  });

  section("wallet", "wallet", () => {
    const sq = (wallet * wallet) % BLS12_381_R;
    const at = row({
      group: "wallet",
      unit: null,
      a: wallet,
      b: wallet,
      c: sq,
      symbolic: "w · w = w²",
      numeric: "w · w = w²  (mod r)",
      where: "wallet",
      cells: [],
    });
    // Fixed: the product is taken modulo r, so the row holds by construction.
    rows[at] = { ...(rows[at] as ConstraintRow), ok: true };
    add({ group: "wallet", label: "w²", value: sq, cell: null, definedBy: at });
  });

  const firstBroken = rows.find((r) => !r.ok)?.index ?? null;
  return { side, witness, rows, firstBroken, sections, publicInputs, wallet, senderWallet };
}

// ---------------------------------------------------------------- polynomials over the reals

type Poly = number[];

function polyAdd(p: Poly, q: Poly): Poly {
  const out = new Array<number>(Math.max(p.length, q.length)).fill(0);
  p.forEach((c, i) => {
    out[i] = (out[i] ?? 0) + c;
  });
  q.forEach((c, i) => {
    out[i] = (out[i] ?? 0) + c;
  });
  return out;
}

function polyScale(p: Poly, k: number): Poly {
  return p.map((c) => c * k);
}

function polyMul(p: Poly, q: Poly): Poly {
  const out = new Array<number>(p.length + q.length - 1).fill(0);
  p.forEach((a, i) => {
    q.forEach((b, j) => {
      out[i + j] = (out[i + j] ?? 0) + a * b;
    });
  });
  return out;
}

/** The polynomial of lowest degree through (xs[i], ys[i]), by Lagrange's formula. */
export function interpolate(xs: readonly number[], ys: readonly number[]): Poly {
  let out: Poly = [0];
  xs.forEach((xi, i) => {
    let basis: Poly = [1];
    let denom = 1;
    xs.forEach((xj, j) => {
      if (j === i) return;
      basis = polyMul(basis, [-xj, 1]);
      denom *= xi - xj;
    });
    out = polyAdd(out, polyScale(basis, (ys[i] ?? 0) / denom));
  });
  return out;
}

/** The polynomial's value at x (Horner). */
export function evaluate(p: readonly number[], x: number): number {
  let acc = 0;
  for (let i = p.length - 1; i >= 0; i--) acc = acc * x + (p[i] ?? 0);
  return acc;
}

/** Long division: quotient and remainder of p / d. */
export function divide(p: readonly number[], d: readonly number[]): { q: Poly; r: Poly } {
  const r = p.slice();
  const dn = d.length - 1;
  const lead = d[dn] ?? 1;
  const q = new Array<number>(Math.max(1, p.length - dn)).fill(0);
  for (let k = p.length - 1 - dn; k >= 0; k--) {
    const coef = (r[k + dn] ?? 0) / lead;
    q[k] = coef;
    for (let j = 0; j <= dn; j++) r[k + j] = (r[k + j] ?? 0) - coef * (d[j] ?? 0);
  }
  return { q, r: r.slice(0, dn) };
}

/** Six constraints as polynomials: a cell's range checks and the first row's products. */
export function buildQap(rows: readonly ConstraintRow[], solution: Uint8Array, side: number): Qap {
  const cell = Math.max(solution.indexOf(side), 0);
  const range = rows.filter((r) => r.group === "range" && r.cells[0] === cell).slice(0, 3);
  const products = rows.filter((r) => r.group === "row" && r.unit === 0).slice(1, 4);
  const used = [...range, ...products].slice(0, 6);
  const xs = used.map((_, i) => i + 1);
  const a = used.map((r) => Number(r.a));
  const b = used.map((r) => Number(r.b));
  const c = used.map((r) => Number(r.c));
  const A = interpolate(xs, a);
  const B = interpolate(xs, b);
  const C = interpolate(xs, c);
  const P = polyAdd(polyMul(A, B), polyScale(C, -1));
  let Z: Poly = [1];
  for (const x of xs) Z = polyMul(Z, [-x, 1]);
  const { q: H, r } = divide(P, Z);
  const remainder = r.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return { rows: used.map((r) => r.index), xs, a, b, c, A, B, C, P, Z, H, remainder };
}

// ---------------------------------------------------------------- drawn values

/** The values for drawing curve points and pairings. Seeded, not computed. */
export function drawnValues(input: HoodInput): Drawn {
  const board = new Uint8Array(input.givens.length + input.solution.length);
  board.set(input.givens, 0);
  board.set(input.solution, input.givens.length);
  const proofSeed = hashBytes(board) ^ hashString(input.prover);
  const next = seeded(proofSeed);
  const vk = seeded(hashString("sudoku-bounty/hood/groth16/vk"));
  const publicCount = input.givens.reduce((n, g) => n + (g ? 1 : 0), 0) + 1;
  // The vectors turn steadily from right to up and left, so the sum draws an arc across the plane.
  const icAngles = Array.from({ length: publicCount + 1 }, (_, i) =>
    i === 0
      ? -15 + vk() * 20
      : 5 + ((i - 1) / Math.max(1, publicCount - 1)) * 125 + (vk() - 0.5) * 16,
  );
  const angleOf = (address: string) => 30 + (hashString(`wallet:${address}`) % 120);
  const p1 = next() * 360;
  const p2 = next() * 360;
  const p3 = next() * 360;
  const p4 = (720 - p1 - p2 - p3) % 360;
  const shift = 60 + (hashString(`${input.prover}|${input.sender}`) % 90);
  return {
    ax: -0.9 + next() * 1.4,
    cx: 0.6 + next() * 1.4,
    bt: 0.25 + next() * 0.5,
    r: seededHex(next, 8),
    s: seededHex(next, 8),
    icAngles,
    walletAngle: angleOf(input.prover),
    senderAngle: angleOf(input.sender),
    pairing: [p1, p2, p3, p4 < 0 ? p4 + 360 : p4],
    copiedShift: shift,
  };
}

/** Everything the Groth16 track draws, from one input. */
export function groth16Data(input: HoodInput): Groth16Data {
  const r1cs = buildR1cs(input);
  return {
    ...r1cs,
    qap: buildQap(r1cs.rows, input.solution, r1cs.side),
    drawn: drawnValues(input),
  };
}
