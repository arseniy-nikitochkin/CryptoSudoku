/**
 * The values the STARK lab computes (spec 8, "Proof lab": "The Merkle tree
 * hashes the rows of the extended trace with SHA-256, and its hiding
 * randomness comes from a fixed seed, which the page states. FRI folds over a
 * small prime field, with challenges drawn from a hash of the transcript";
 * spec 9, App row: "that its Merkle root and FRI folding equal values the
 * test computes on its own").
 *
 * Every value is recomputed here without the app's helpers: SHA-256 from
 * `node:crypto`, field arithmetic as BigInt modulo 257, Lagrange
 * interpolation written out, the Merkle tree and the FRI folds by their
 * formulas, and the Fiat-Shamir transcript replayed from the public inputs.
 * The only things read from the run are the ones that are the run's own
 * randomness (the salts) or its answer (what is compared).
 *
 * The run is the lab's sample, through the track's `prepare`.
 */

import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  labInput,
  SAMPLE_GIVENS,
  SAMPLE_SOLUTION,
  SAMPLE_WALLET_A_BYTES,
} from "../../src/features/hood/sample.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import type { StarkRun } from "../../src/features/hood/stark/types.ts";
import { createRandom } from "../../src/sudoku/random.ts";

// ---------------------------------------------------------------- field and hashes

const P = 257n;
const md = (a: bigint): bigint => ((a % P) + P) % P;
const mul = (a: bigint, b: bigint): bigint => md(a * b);
const add = (a: bigint, b: bigint): bigint => md(a + b);
const sub = (a: bigint, b: bigint): bigint => md(a - b);
function pw(a: bigint, e: number): bigint {
  let r = 1n;
  for (let i = 0; i < e; i++) r = mul(r, a);
  return r;
}
const inv = (a: bigint): bigint => pw(a, 255); // Fermat: a^(p-2), p-1 = 256
const div = (a: bigint, b: bigint): bigint => mul(a, inv(b));

const sha = (...parts: Uint8Array[]): Uint8Array => {
  const h = createHash("sha256");
  for (const part of parts) h.update(part);
  return new Uint8Array(h.digest());
};
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
const unhex = (h: string): Uint8Array => new Uint8Array(Buffer.from(h, "hex"));
const le2 = (values: readonly bigint[]): Uint8Array => {
  const out = new Uint8Array(values.length * 2);
  values.forEach((v, i) => {
    out[2 * i] = Number(v & 0xffn);
    out[2 * i + 1] = Number(v >> 8n);
  });
  return out;
};
const be4 = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, false);
  return out;
};
const u32 = (b: Uint8Array): number => new DataView(b.buffer, b.byteOffset, 4).getUint32(0, false);
const leadingZeroBits = (b: Uint8Array): number => {
  let n = 0;
  for (const byte of b) {
    if (byte === 0) {
      n += 8;
      continue;
    }
    return n + Math.clz32(byte) - 24;
  }
  return n;
};
const bytes = (...v: number[]): Uint8Array => Uint8Array.from(v);

// ---------------------------------------------------------------- the domains

/** The trace domain: the 16 powers of ω = 3^16 (order 16). */
const OMEGA = pw(3n, 16);
const H: bigint[] = Array.from({ length: 16 }, (_, i) => pw(OMEGA, i));
/** The extension: the coset 3·⟨3^4⟩ of 64 points. */
const G64 = pw(3n, 4);
const X: bigint[] = Array.from({ length: 64 }, (_, i) => mul(3n, pw(G64, i)));

/** The value at x of the polynomial of degree below 16 through (H[j], ys[j]), written out as Lagrange. */
function lagrange(ys: readonly bigint[], x: bigint): bigint {
  let acc = 0n;
  for (let j = 0; j < 16; j++) {
    let num = 1n;
    let den = 1n;
    for (let k = 0; k < 16; k++) {
      if (k === j) continue;
      num = mul(num, sub(x, H[k] as bigint));
      den = mul(den, sub(H[j] as bigint, H[k] as bigint));
    }
    acc = add(acc, mul(ys[j] as bigint, div(num, den)));
  }
  return acc;
}

/** Coefficients of the polynomial through (pts[j], ys[j]) on a coset: a_k = (1/n) Σ_j y_j · x_j^(−k). */
function coefficientsOf(pts: readonly bigint[], ys: readonly bigint[]): bigint[] {
  const n = BigInt(pts.length);
  return pts.map((_, k) => {
    let acc = 0n;
    pts.forEach((x, j) => {
      acc = add(acc, mul(ys[j] as bigint, inv(pw(x, k))));
    });
    return div(acc, n);
  });
}
const horner = (coeffs: readonly bigint[], x: bigint): bigint =>
  coeffs.reduceRight((acc, c) => add(mul(acc, x), c), 0n);

// ---------------------------------------------------------------- the sudoku trace (spec 15.3 statement, toy AIR)

const GAMMA = 10n;
const T_TARGET = [1n, 2n, 3n, 4n].reduce((acc, v) => mul(acc, sub(GAMMA, v)), 1n);
const pos = (i: number) => {
  const row = Math.floor(i / 4);
  const col = i % 4;
  return { row, col, box: Math.floor(row / 2) * 2 + Math.floor(col / 2) };
};

/** v and the three running products: (γ − v) over the earlier cells of the same row, column and box. */
function traceColumns(cells: readonly number[]): bigint[][] {
  const v = cells.map(BigInt);
  const run = (unit: (i: number) => number) =>
    v.map((_, i) => {
      let z = 1n;
      for (let j = 0; j < i; j++) if (unit(j) === unit(i)) z = mul(z, sub(GAMMA, v[j] as bigint));
      return z;
    });
  return [v, run((i) => pos(i).row), run((i) => pos(i).col), run((i) => pos(i).box)];
}

/** The twelve constraints: the rows each applies on, as 0/1 columns, and its rule over a frame. */
interface Frame {
  v: bigint;
  zr: bigint;
  zr1: bigint;
  zc: bigint;
  zc4: bigint;
  zb: bigint;
  zb1: bigint;
  zb3: bigint;
  given: bigint;
}
function constraintSet(givens: readonly number[]) {
  const rows = (test: (i: number) => boolean) =>
    Array.from({ length: 16 }, (_, i) => (test(i) ? 1n : 0n));
  const f = (fr: Frame) => sub(GAMMA, fr.v);
  return [
    {
      on: rows(() => true),
      rule: (r: Frame) => [1n, 2n, 3n, 4n].reduce((a, k) => mul(a, sub(r.v, k)), 1n),
    },
    { on: rows((i) => givens[i] !== 0), rule: (r: Frame) => sub(r.v, r.given) },
    { on: rows((i) => pos(i).col === 0), rule: (r: Frame) => sub(r.zr, 1n) },
    { on: rows((i) => pos(i).col !== 3), rule: (r: Frame) => sub(r.zr1, mul(r.zr, f(r))) },
    { on: rows((i) => pos(i).col === 3), rule: (r: Frame) => sub(mul(r.zr, f(r)), T_TARGET) },
    { on: rows((i) => pos(i).row === 0), rule: (r: Frame) => sub(r.zc, 1n) },
    { on: rows((i) => pos(i).row !== 3), rule: (r: Frame) => sub(r.zc4, mul(r.zc, f(r))) },
    { on: rows((i) => pos(i).row === 3), rule: (r: Frame) => sub(mul(r.zc, f(r)), T_TARGET) },
    {
      on: rows((i) => pos(i).row % 2 === 0 && pos(i).col % 2 === 0),
      rule: (r: Frame) => sub(r.zb, 1n),
    },
    { on: rows((i) => pos(i).col % 2 === 0), rule: (r: Frame) => sub(r.zb1, mul(r.zb, f(r))) },
    {
      on: rows((i) => pos(i).row % 2 === 0 && pos(i).col % 2 === 1),
      rule: (r: Frame) => sub(r.zb3, mul(r.zb, f(r))),
    },
    {
      on: rows((i) => pos(i).row % 2 === 1 && pos(i).col % 2 === 1),
      rule: (r: Frame) => sub(mul(r.zb, f(r)), T_TARGET),
    },
  ];
}

/** Σ αʲ · selectorⱼ · ruleⱼ at a point, from the frame's values and the selectors' values there. */
function composition(
  set: ReturnType<typeof constraintSet>,
  fr: Frame,
  selectorsAt: readonly bigint[],
  alpha: bigint,
): bigint {
  let acc = 0n;
  set.forEach((c, j) => {
    acc = add(acc, mul(pw(alpha, j), mul(selectorsAt[j] as bigint, c.rule(fr))));
  });
  return acc;
}

// ---------------------------------------------------------------- Merkle (spec 8: SHA-256 over the rows, salted leaves)

const leafHash = (row: readonly bigint[], salt: Uint8Array): Uint8Array =>
  sha(bytes(0x00), salt, le2(row));
const nodeHash = (l: Uint8Array, r: Uint8Array): Uint8Array => sha(bytes(0x01), l, r);
function merkleRoot(leaves: readonly Uint8Array[]): Uint8Array {
  let level = [...leaves];
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2)
      next.push(nodeHash(level[i] as Uint8Array, level[i + 1] as Uint8Array));
    level = next;
  }
  return level[0] as Uint8Array;
}
/** Walks the siblings (leaf level first) up from a leaf, the order of each pair decided by the index's bits. */
function walk(leaf: Uint8Array, index: number, siblings: readonly Uint8Array[]): Uint8Array {
  let node = leaf;
  let i = index;
  for (const s of siblings) {
    node = i & 1 ? nodeHash(s, node) : nodeHash(node, s);
    i >>= 1;
  }
  return node;
}

// ---------------------------------------------------------------- the transcript, replayed (documented in the page's notes)

class Transcript {
  state: Uint8Array;
  constructor(domain: Uint8Array) {
    this.state = sha(domain);
  }
  absorb(data: Uint8Array) {
    this.state = sha(this.state, bytes(0x00), data);
  }
  /** SHA-256 of the state and 0x01 becomes the state; its first four bytes, mod `modulus`, are the challenge. */
  squeeze(modulus: number, refuse: (v: number) => boolean = () => false): number {
    for (;;) {
      this.state = sha(this.state, bytes(0x01));
      const v = u32(this.state) % modulus;
      if (!refuse(v)) return v;
    }
  }
}

// ---------------------------------------------------------------- the run, and the same values worked out here

interface Independent {
  columns: bigint[][];
  lde: bigint[][]; // [column][i]
  traceRows: bigint[][];
  traceLeaves: Uint8Array[];
  traceRoot: Uint8Array;
  quotientRows: bigint[][];
  quotientLeaves: Uint8Array[];
  quotientRoot: Uint8Array;
  quotientCoeffs: bigint[];
  alpha: number;
  zeta: number;
  lambda: number;
  ood: bigint[];
  betas: number[];
  friRoots: Uint8Array[];
  friValues: bigint[][]; // round values; the last entry is the final layer
  friLeaves: Uint8Array[][];
  nonce: number;
  positions: number[];
  oodHolds: boolean;
}

let run: StarkRun;
let ind: Independent;
let transcriptDomain: Uint8Array;

const saltOf = (h: string) => unhex(h);

beforeAll(async () => {
  const data = await starkTrack.prepare(labInput("valid"));
  if (!data) throw new Error("the track computed nothing for the lab's sample");
  run = data;
  const prover = run.prover;
  if (!prover) throw new Error("no prover stages for a valid solution");

  const givens = Array.from(SAMPLE_GIVENS);
  const cells = Array.from(SAMPLE_SOLUTION);
  const columns = traceColumns(cells);
  // Low-degree extension: Lagrange through the 16 trace values, read at the 64 coset points.
  const lde = columns.map((col) => X.map((x) => lagrange(col, x)));
  const traceRows = X.map((_, i) => lde.map((c) => c[i] as bigint));
  const traceSalts = prover.lde.rows.map((r) => saltOf(r.salt));
  const traceLeaves = traceRows.map((row, i) => leafHash(row, traceSalts[i] as Uint8Array));
  const traceRoot = merkleRoot(traceLeaves);

  // The transcript from the public inputs.
  const start = prover.transcript[0];
  if (!start?.data) throw new Error("no start event");
  transcriptDomain = unhex(start.data);
  const t = new Transcript(transcriptDomain);
  t.absorb(Uint8Array.from(givens));
  t.absorb(SAMPLE_WALLET_A_BYTES);
  t.absorb(traceRoot);
  const alpha = t.squeeze(257, (v) => v === 0);
  const a = BigInt(alpha);

  // The quotient: C(x) over the extension from the columns, selectors and α, divided by x^16 − 1.
  const set = constraintSet(givens);
  const given = Array.from(SAMPLE_GIVENS, BigInt);
  const selLde = set.map((c) => X.map((x) => lagrange(c.on, x)));
  const givenLde = X.map((x) => lagrange(given, x));
  const at = (c: number, i: number, k: number) => (lde[c] as bigint[])[(i + 4 * k) % 64] as bigint;
  const comp = X.map((_, i) =>
    composition(
      set,
      {
        v: at(0, i, 0),
        zr: at(1, i, 0),
        zr1: at(1, i, 1),
        zc: at(2, i, 0),
        zc4: at(2, i, 4),
        zb: at(3, i, 0),
        zb1: at(3, i, 1),
        zb3: at(3, i, 3),
        given: givenLde[i] as bigint,
      },
      selLde.map((s) => s[i] as bigint),
      a,
    ),
  );
  const q = X.map((x, i) => div(comp[i] as bigint, sub(pw(x, 16), 1n)));
  const qCoeffs = coefficientsOf(X, q);
  const chunks = [0, 1, 2].map((c) => qCoeffs.slice(16 * c, 16 * c + 16));
  const quotientRows = X.map((x) => chunks.map((ch) => horner(ch, x)));
  const quotientSalts = prover.quotient.rows.map((r) => saltOf(r.salt));
  const quotientLeaves = quotientRows.map((row, i) =>
    leafHash(row, quotientSalts[i] as Uint8Array),
  );
  const quotientRoot = merkleRoot(quotientLeaves);
  t.absorb(quotientRoot);

  // ζ outside both domains, and the 11 opened values.
  const zeta = t.squeeze(257, (v) => H.includes(BigInt(v)) || X.includes(BigInt(v)));
  const z = BigInt(zeta);
  const w = (k: number) => mul(z, pw(OMEGA, k));
  const colAt = (c: number, k: number) => lagrange(columns[c] as bigint[], w(k));
  const qAt = (c: number) => horner(chunks[c] as bigint[], z);
  const ood = [
    colAt(0, 0),
    colAt(1, 0),
    colAt(1, 1),
    colAt(2, 0),
    colAt(2, 4),
    colAt(3, 0),
    colAt(3, 1),
    colAt(3, 3),
    qAt(0),
    qAt(1),
    qAt(2),
  ];
  t.absorb(le2(ood));
  // The out-of-domain equation from the opened values alone: C(ζ) = Q(ζ)·(ζ^16 − 1).
  const cAtZeta = composition(
    set,
    {
      v: ood[0] as bigint,
      zr: ood[1] as bigint,
      zr1: ood[2] as bigint,
      zc: ood[3] as bigint,
      zc4: ood[4] as bigint,
      zb: ood[5] as bigint,
      zb1: ood[6] as bigint,
      zb3: ood[7] as bigint,
      given: lagrange(given, z),
    },
    set.map((c) => lagrange(c.on, z)),
    a,
  );
  const qAtZeta = add(
    add(ood[8] as bigint, mul(pw(z, 16), ood[9] as bigint)),
    mul(pw(z, 32), ood[10] as bigint),
  );
  const oodHolds = cAtZeta === mul(qAtZeta, sub(pw(z, 16), 1n));

  // DEEP: D(x) = Σ λ^k (f_k(x) − f_k(z_k)) / (x − z_k), over the 64 points.
  const lambda = t.squeeze(257, (v) => v === 0);
  const l = BigInt(lambda);
  const shifts = [0, 0, 1, 0, 4, 0, 1, 3, 0, 0, 0];
  /** Trace column of each of the first 8 openings (v, zRow, zRow, zColumn, zColumn, zBox, zBox, zBox). */
  const columnOf = [0, 1, 1, 2, 2, 3, 3, 3];
  const source = (k: number, i: number): bigint =>
    k < 8
      ? ((traceRows[i] as bigint[])[columnOf[k] as number] as bigint)
      : ((quotientRows[i] as bigint[])[k - 8] as bigint);
  const deep = X.map((x, i) => {
    let acc = 0n;
    for (let k = 0; k < 11; k++) {
      acc = add(
        acc,
        mul(pw(l, k), div(sub(source(k, i), ood[k] as bigint), sub(x, w(shifts[k] as number)))),
      );
    }
    return acc;
  });

  // FRI: four rounds, 64 → 4. Leaf k of a round holds (f(x_k), f(−x_k)) = (f[k], f[k + n/2]), salted.
  const friValues: bigint[][] = [deep];
  const friLeaves: Uint8Array[][] = [];
  const friRoots: Uint8Array[] = [];
  const betas: number[] = [];
  let pts = X;
  let vals = deep;
  for (let r = 0; r < 4; r++) {
    const half = vals.length / 2;
    const salts = (prover.fri.rounds[r]?.tree.leaves ?? []).map((lf) => saltOf(lf.salt));
    const leaves = Array.from({ length: half }, (_, k) =>
      leafHash([vals[k] as bigint, vals[k + half] as bigint], salts[k] as Uint8Array),
    );
    friLeaves.push(leaves);
    const root = merkleRoot(leaves);
    friRoots.push(root);
    t.absorb(root);
    const beta = t.squeeze(257);
    betas.push(beta);
    const b = BigInt(beta);
    // f'(x²) = (f(x) + f(−x))/2 + β · (f(x) − f(−x)) / (2x)
    const next = Array.from({ length: half }, (_, k) => {
      const fx = vals[k] as bigint;
      const fn = vals[k + half] as bigint;
      return add(div(add(fx, fn), 2n), mul(b, div(sub(fx, fn), mul(2n, pts[k] as bigint))));
    });
    pts = pts.slice(0, half).map((x) => mul(x, x));
    vals = next;
    friValues.push(vals);
  }
  t.absorb(le2(vals));

  // Grinding: the first nonce whose hash of (state, 0x02, nonce) has 8 leading zero bits; then the nonce is absorbed.
  let nonce = 0;
  while (leadingZeroBits(sha(t.state, bytes(0x02), be4(nonce))) < 8) nonce++;
  t.absorb(be4(nonce));
  const positions: number[] = [];
  for (let k = 0; k < 4; k++) positions.push(t.squeeze(64, (v) => positions.includes(v)));

  ind = {
    columns,
    lde,
    traceRows,
    traceLeaves,
    traceRoot,
    quotientRows,
    quotientLeaves,
    quotientRoot,
    quotientCoeffs: qCoeffs,
    alpha,
    zeta,
    lambda,
    ood,
    betas,
    friRoots,
    friValues,
    friLeaves,
    nonce,
    positions,
    oodHolds,
  };
}, 60_000);

const prover = () => run.prover as NonNullable<StarkRun["prover"]>;
const proofBytes = () => (run.proof as NonNullable<StarkRun["proof"]>).bytes;

describe("the trace and its low-degree extension, recomputed by Lagrange interpolation", () => {
  it("the trace columns are the cell values and the running products of (γ − v) over each row, column and box", () => {
    expect(run.trace.columns.map((c) => c.values)).toEqual(ind.columns.map((c) => c.map(Number)));
  });

  it("the extension on the 64-point coset equals the run's, row by row", () => {
    expect(prover().lde.rows).toHaveLength(64);
    prover().lde.rows.forEach((row, i) => {
      expect(row.values, `row ${i}`).toEqual((ind.traceRows[i] as bigint[]).map(Number));
      expect(BigInt(row.x), `x of row ${i}`).toBe(X[i]);
    });
  });

  it("the extension is a polynomial of degree below 16: the trace's values on the 16 points of H are the originals", () => {
    // Each column's interpolation, read back on H, is the column itself.
    ind.columns.forEach((col, c) => {
      for (const [j, h] of H.entries())
        expect(lagrange(col, h), `column ${c} at H[${j}]`).toBe(col[j]);
    });
  });
});

describe("the Merkle commitments, recomputed with SHA-256", () => {
  it("a leaf is SHA-256 of 0x00, the salt and the row; the trace's root equals the run's", () => {
    expect(prover().traceCommitment.leaves.map((l) => l.hash)).toEqual(ind.traceLeaves.map(hex));
    expect(prover().traceCommitment.root).toBe(hex(ind.traceRoot));
  });

  it("the quotient's root equals the run's, from the quotient rows I derive from the constraints", () => {
    expect(prover().quotient.rows.map((r) => r.values)).toEqual(
      ind.quotientRows.map((r) => r.map(Number)),
    );
    expect(prover().quotient.tree.root).toBe(hex(ind.quotientRoot));
  });

  it("the quotient has degree below 48, which is the proof that every constraint holds on every trace row", () => {
    expect(ind.quotientCoeffs.slice(48).every((c) => c === 0n)).toBe(true);
  });

  it("both roots are the first 64 bytes of the proof, in that order", () => {
    expect(hex(proofBytes().subarray(0, 32))).toBe(hex(ind.traceRoot));
    expect(hex(proofBytes().subarray(32, 64))).toBe(hex(ind.quotientRoot));
  });

  it("the salt is part of the leaf: without it the leaf hash, and so the root, differ", () => {
    const row = ind.traceRows[0] as bigint[];
    const salt = saltOf((prover().lde.rows[0] as { salt: string }).salt);
    expect(hex(leafHash(row, salt))).toBe(hex(ind.traceLeaves[0] as Uint8Array));
    expect(hex(sha(bytes(0x00), le2(row)))).not.toBe(hex(ind.traceLeaves[0] as Uint8Array));
    expect(salt).toHaveLength(4);
    // A leaf and a node are told apart by their first byte.
    expect(hex(sha(bytes(0x01), salt, le2(row)))).not.toBe(hex(ind.traceLeaves[0] as Uint8Array));
  });
});

describe("the fixed seed of the hiding randomness", () => {
  it("every salt of every tree comes from the fixed seed the run states, in the order the trees are built", () => {
    const seed = run.hidingSeed.seed;
    expect(seed.length).toBeGreaterThan(8);
    const r = createRandom(seed);
    const expected: string[] = [];
    const total = 64 + 64 + 32 + 16 + 8 + 4;
    for (let i = 0; i < total; i++) expected.push(hex(r.bytes(4)));
    const actual = [
      ...prover().lde.rows.map((x) => x.salt),
      ...prover().quotient.rows.map((x) => x.salt),
      ...prover().fri.rounds.flatMap((round) => round.tree.leaves.map((l) => l.salt)),
    ];
    expect(actual).toEqual(expected);
    // The run states the same seed on its lde stage.
    expect(prover().lde.salt.seed).toBe(seed);
  });

  it("the same inputs give the same salts, the same roots and the same proof bytes", async () => {
    const again = await starkTrack.prepare(labInput("valid"));
    expect(again?.prover?.traceCommitment.root).toBe(prover().traceCommitment.root);
    expect(Buffer.from(again?.proof?.bytes ?? []).toString("hex")).toBe(hex(proofBytes()));
  });
});

describe("the transcript: a challenge is SHA-256 of the transcript state, reduced", () => {
  it("every event of the run's transcript follows the documented rules, from the domain label's hash", () => {
    const ev = prover().transcript;
    expect(ev[0]?.stateAfter).toBe(hex(sha(transcriptDomain)));
    for (let i = 1; i < ev.length; i++) {
      const e = ev[i];
      if (!e) throw new Error("hole");
      expect(e.stateBefore, `event ${i} starts where the one before ends`).toBe(
        ev[i - 1]?.stateAfter,
      );
      const before = unhex(e.stateBefore);
      if (e.kind === "absorb") {
        expect(e.stateAfter, `absorb ${i} ${e.label}`).toBe(
          hex(sha(before, bytes(0x00), unhex(e.data as string))),
        );
      } else if (e.kind === "squeeze") {
        const digest = sha(before, bytes(0x01));
        expect(e.digest, `squeeze ${i} ${e.label}`).toBe(hex(digest));
        expect(e.stateAfter).toBe(hex(digest));
        // Query positions are drawn modulo the 64 points; every other challenge modulo 257.
        const modulus = e.symbol?.startsWith("q") ? 64 : 257;
        expect(e.value, `squeeze ${i} ${e.label}`).toBe(u32(digest) % modulus);
      }
    }
  });

  it("replayed from the givens, the wallet and my own roots, the challenges are the run's: α, ζ, λ, the four β and the query positions", () => {
    const c = prover().challenges;
    expect(c.alpha).toBe(ind.alpha);
    expect(c.zeta).toBe(ind.zeta);
    expect(c.lambda).toBe(ind.lambda);
    expect(c.betas).toEqual(ind.betas);
    expect(c.queryPositions).toEqual(ind.positions);
    expect(new Set(c.queryPositions).size).toBe(4);
  });

  it("a challenge depends on the wallet: absorbing another wallet first gives another state, so other challenges", () => {
    const states = [SAMPLE_WALLET_A_BYTES, SAMPLE_WALLET_A_BYTES.map((b) => b ^ 1)].map(
      (wallet) => {
        const t = new Transcript(transcriptDomain);
        t.absorb(Uint8Array.from(SAMPLE_GIVENS));
        t.absorb(wallet);
        t.absorb(ind.traceRoot);
        const state = hex(t.state);
        return { state, alpha: t.squeeze(257) };
      },
    );
    expect(states[0]?.state).not.toBe(states[1]?.state);
    expect(states[0]?.alpha).toBe(ind.alpha);
  });

  it("the grinding nonce is the first whose hash has 8 leading zero bits, and the proof carries it", () => {
    const g = prover().grinding;
    expect(g.nonce).toBe(ind.nonce);
    expect(g.bits).toBe(8);
    expect(hex(proofBytes().subarray(222, 226))).toBe(hex(be4(ind.nonce)));
  });
});

describe("the out-of-domain values, recomputed", () => {
  it("the 11 opened values equal the run's and are in the proof", () => {
    expect(prover().outOfDomain.check.values.map((v) => v.value)).toEqual(ind.ood.map(Number));
    expect(hex(proofBytes().subarray(64, 86))).toBe(hex(le2(ind.ood)));
  });

  it("the equation C(ζ) = Q(ζ)·(ζ¹⁶ − 1) holds for the values I computed, and the run says it holds", () => {
    expect(ind.oodHolds).toBe(true);
    expect(prover().outOfDomain.check.holds).toBe(true);
  });
});

describe("FRI: the folds, recomputed", () => {
  it("round 0 is the combined polynomial D on the 64 points, from my DEEP sum", () => {
    expect(prover().fri.rounds[0]?.values).toEqual((ind.friValues[0] as bigint[]).map(Number));
  });

  it("one fold, f'(x²) = (f(x)+f(−x))/2 + β·(f(x)−f(−x))/(2x): round 0 and β₀ give round 1", () => {
    const round0 = (prover().fri.rounds[0] as { values: readonly number[] }).values.map(BigInt);
    const beta0 = BigInt(prover().challenges.betas[0] as number);
    const round1 = round0.slice(0, 32).map((fx, k) => {
      const fNeg = round0[k + 32] as bigint;
      const x = X[k] as bigint;
      return add(div(add(fx, fNeg), 2n), mul(beta0, div(sub(fx, fNeg), mul(2n, x))));
    });
    expect(prover().fri.rounds[1]?.values).toEqual(round1.map(Number));
  });

  it("a fold with −β is not the run's round 1", () => {
    const round0 = (prover().fri.rounds[0] as { values: readonly number[] }).values.map(BigInt);
    const beta0 = md(-BigInt(prover().challenges.betas[0] as number));
    const wrong = round0.slice(0, 32).map((fx, k) => {
      const fNeg = round0[k + 32] as bigint;
      return add(div(add(fx, fNeg), 2n), mul(beta0, div(sub(fx, fNeg), mul(2n, X[k] as bigint))));
    });
    expect(prover().fri.rounds[1]?.values).not.toEqual(wrong.map(Number));
  });

  it("every round halves the points, and the run's rounds equal mine down to the final layer", () => {
    const sizes = prover().fri.rounds.map((r) => r.values.length);
    expect(sizes).toEqual([64, 32, 16, 8]);
    for (const [i, r] of prover().fri.rounds.entries()) {
      expect(r.values, `round ${i}`).toEqual((ind.friValues[i] as bigint[]).map(Number));
    }
    expect(prover().fri.final.values).toEqual((ind.friValues[4] as bigint[]).map(Number));
    expect(prover().fri.final.values).toHaveLength(4);
  });

  it("the final layer is one constant: the combined polynomial has degree below 16, and four halvings leave degree 0", () => {
    const final = ind.friValues[4] as bigint[];
    expect(new Set(final.map(String)).size).toBe(1);
    expect(prover().fri.final.constant).toBe(Number(final[0]));
    expect(prover().fri.final.degree).toBe(0);
    // The final layer is in the proof, after the four FRI roots.
    expect(hex(proofBytes().subarray(214, 222))).toBe(hex(le2(final)));
  });

  it("each round's Merkle root, over the pairs (f(x), f(−x)), equals the run's and is in the proof", () => {
    ind.friRoots.forEach((root, r) => {
      expect(prover().fri.rounds[r]?.tree.root, `round ${r}`).toBe(hex(root));
      expect(hex(proofBytes().subarray(86 + 32 * r, 118 + 32 * r)), `round ${r} in the proof`).toBe(
        hex(root),
      );
    });
  });
});

describe("the query openings: each path hashes up to my root", () => {
  it("at each query position the trace row, the quotient row and the pair of every FRI round are the ones I computed, and their paths reach my roots", () => {
    prover().queries.forEach((q, qi) => {
      const p = ind.positions[qi] as number;
      expect(q.position).toBe(p);
      const climb = (
        path: { siblings: readonly { hash: string }[] },
        leaf: Uint8Array,
        index: number,
      ) =>
        walk(
          leaf,
          index,
          path.siblings.map((s) => unhex(s.hash)),
        );
      expect(q.trace.values).toEqual((ind.traceRows[p] as bigint[]).map(Number));
      expect(hex(climb(q.trace.path, ind.traceLeaves[p] as Uint8Array, p))).toBe(
        hex(ind.traceRoot),
      );
      expect(q.quotient.values).toEqual((ind.quotientRows[p] as bigint[]).map(Number));
      expect(hex(climb(q.quotient.path, ind.quotientLeaves[p] as Uint8Array, p))).toBe(
        hex(ind.quotientRoot),
      );
      q.rounds.forEach((r, round) => {
        const size = 64 >> round;
        const leaf = (p % size) % (size / 2);
        expect(r.leafIndex).toBe(leaf);
        const vals = ind.friValues[round] as bigint[];
        expect(r.values).toEqual([Number(vals[leaf]), Number(vals[leaf + size / 2])]);
        expect(
          hex(climb(r.path, (ind.friLeaves[round] as Uint8Array[])[leaf] as Uint8Array, leaf)),
          `query ${qi} round ${round}`,
        ).toBe(hex(ind.friRoots[round] as Uint8Array));
      });
    });
  });
});

describe("the sample is the lab's", () => {
  it("the run is for the lab's givens and wallet A, whose bytes are the fixed ones", () => {
    expect(run.statement.givens).toEqual(Array.from(SAMPLE_GIVENS));
    expect(run.statement.wallet.hex).toBe(hex(SAMPLE_WALLET_A_BYTES));
    expect(run.statement.solution).toEqual(Array.from(SAMPLE_SOLUTION));
  });
});

// ---------------------------------------------------------------- the two failure variations, recomputed

describe("the wrong solution: the first constraint the prover meets that breaks", () => {
  /** Constraint keys in the order the prover checks them on each row. */
  const KEYS = [
    "range",
    "given",
    "row-start",
    "row-step",
    "row-end",
    "column-start",
    "column-step",
    "column-end",
    "box-start",
    "box-step-right",
    "box-step-wrap",
    "box-end",
  ];

  /** The first (row, constraint) in row order, then constraint order, where a rule is not zero. */
  function firstBreak(cells: readonly number[]) {
    const cols = traceColumns(cells);
    const set = constraintSet(Array.from(SAMPLE_GIVENS));
    const given = Array.from(SAMPLE_GIVENS, BigInt);
    let checks = 0;
    for (let row = 0; row < 16; row++) {
      const k = (c: number, n: number) => (cols[c] as bigint[])[(row + n) % 16] as bigint;
      const frame = {
        v: k(0, 0),
        zr: k(1, 0),
        zr1: k(1, 1),
        zc: k(2, 0),
        zc4: k(2, 4),
        zb: k(3, 0),
        zb1: k(3, 1),
        zb3: k(3, 3),
        given: given[row] as bigint,
      };
      for (let j = 0; j < set.length; j++) {
        if (set[j]?.on[row] !== 1n) continue;
        checks++;
        if ((set[j]?.rule(frame) ?? 0n) !== 0n) return { row, key: KEYS[j], checks };
      }
    }
    return null;
  }

  it("the sample's solution breaks nothing, in all 82 checks", () => {
    expect(firstBreak(Array.from(SAMPLE_SOLUTION))).toBeNull();
    expect(run.trace.checks).toHaveLength(82);
    expect(run.trace.firstFailure).toBeNull();
  });

  it("the lab's wrong solution stops the prover at the row and the constraint I find, after exactly that many checks", async () => {
    const data = (await starkTrack.prepare(labInput("wrong-solution"))) as StarkRun;
    const wrongCells = Array.from(data.statement.solution);
    const mine = firstBreak(wrongCells);
    expect(mine).not.toBeNull();
    expect(data.refusal?.row).toBe(mine?.row);
    expect(data.refusal?.constraint.key).toBe(mine?.key);
    expect(data.trace.checks).toHaveLength(mine?.checks as number);
    expect(data.trace.checks.slice(0, -1).every((c) => c.ok)).toBe(true);
    expect(data.trace.checks.at(-1)?.ok).toBe(false);
    // It is the lab's wrong cell, and nothing after the trace was computed.
    const differs = wrongCells.flatMap((c, i) => (c !== SAMPLE_SOLUTION[i] ? [i] : []));
    expect(differs).toEqual([5]);
    expect(data.prover).toBeNull();
    expect(data.proof).toBeNull();
  });
});

describe("the copied proof: the verifier's challenges, replayed with the other wallet", () => {
  it("with wallet B absorbed instead of A, the verifier's α and ζ are the ones the run reports, and ζ is not the prover's", async () => {
    const { SAMPLE_WALLET_B_BYTES } = await import("../../src/features/hood/sample.ts");
    const data = (await starkTrack.prepare(labInput("copied-proof"))) as StarkRun;
    const t = new Transcript(transcriptDomain);
    t.absorb(Uint8Array.from(SAMPLE_GIVENS));
    t.absorb(SAMPLE_WALLET_B_BYTES);
    // The proof is the honest one: its roots are the ones I computed for wallet A's run.
    t.absorb(ind.traceRoot);
    const alpha = t.squeeze(257, (v) => v === 0);
    t.absorb(ind.quotientRoot);
    const zeta = t.squeeze(257, (v) => H.includes(BigInt(v)) || X.includes(BigInt(v)));
    const divergence = data.divergence;
    const challenge = (symbol: string) => divergence?.challenges.find((c) => c.symbol === symbol);
    expect(challenge("α")?.verifier).toBe(alpha);
    expect(challenge("ζ")?.verifier).toBe(zeta);
    expect(challenge("ζ")?.prover).toBe(ind.zeta);
    expect(zeta).not.toBe(ind.zeta);
    // The first event where the two transcripts part is the wallet: the third event, after the domain and the givens.
    expect(divergence?.index).toBe(2);
    // And the equation the verifier checks does not hold at its ζ.
    expect(data.verification?.outOfDomain?.holds).toBe(false);
    expect(data.verification?.firstFailure?.kind).toBe("out-of-domain");
  });
});
