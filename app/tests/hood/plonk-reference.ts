/**
 * An independent reference for the PLONK track's toy computations (spec 8,
 * "Under the hood" PLONK bullet, "Proof lab"): the gate table of a 4x4 board
 * as the track documents it, its copy constraints, the permutation's grand
 * product over F_65537, and the Fiat–Shamir transcript with SHA-256, all
 * written here with BigInt and `node:crypto`, using none of the app's helpers.
 * A test compares the app's values with these.
 */

import { createHash } from "node:crypto";

/** The toy field and BLS12-381's scalar field (spec 15.16). */
export const P = 65_537n;
export const R = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;
/** The identity cosets of the b and c columns, as the track documents them. */
export const K1 = 3n;
export const K2 = 9n;

export const md = (x: bigint, m: bigint = P): bigint => ((x % m) + m) % m;
export const mul = (a: bigint, b: bigint): bigint => md(a * b);
export const add = (a: bigint, b: bigint): bigint => md(a + b);
export const sub = (a: bigint, b: bigint): bigint => md(a - b);
export function pow(base: bigint, exp: bigint, m: bigint = P): bigint {
  let out = 1n;
  let b = md(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) out = (out * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return out;
}
export const inv = (x: bigint): bigint => pow(x, P - 2n);

/** A generator of the subgroup of order n of F_65537 (3 generates the whole group). */
export const omegaOf = (n: number): bigint => pow(3n, (P - 1n) / BigInt(n));

// ------------------------------------------------------------------ addresses

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** The 32 bytes of a base58 address. */
export function base58Decode(text: string): Uint8Array {
  let value = 0n;
  for (const ch of text) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) throw new Error(`not base58: ${ch}`);
    value = value * 58n + BigInt(digit);
  }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

/** The toy encoding of a wallet: its first 31 bytes, big-endian, below BLS12-381's field. */
export function walletOf(address: string): bigint {
  const bytes = base58Decode(address);
  let v = 0n;
  for (let i = 0; i < 31; i++) v = (v << 8n) | BigInt(bytes[i] ?? 0);
  return v % R;
}

// ------------------------------------------------------------------ the gate table

export interface RefGate {
  readonly kind: "public" | "range" | "row" | "column" | "box" | "wallet" | "padding";
  readonly q: { L: bigint; R: bigint; O: bigint; M: bigint; C: bigint };
  readonly pi: bigint;
  readonly a: bigint;
  readonly b: bigint;
  readonly c: bigint;
  /** The variable on each of the three wires. */
  readonly vars: readonly [number, number, number];
  /** BLS12-381's field instead of the integers. */
  readonly modR: boolean;
}

export interface RefTable {
  readonly gates: readonly RefGate[];
  /** Gates before the padding. */
  readonly rows: number;
  /** The domain: the power of two, at least 128, that holds every gate. */
  readonly n: number;
  readonly publicInputs: readonly bigint[];
  readonly wallet: bigint;
}

/** The table for a 4x4 board: the gates of the track's header comment, written again. */
export function referenceTable(
  givens: ArrayLike<number>,
  solution: ArrayLike<number>,
  prover: string,
): RefTable {
  const side = 4;
  const cells = 16;
  const wallet = walletOf(prover);
  let nextVar = 0;
  const values = new Map<number, bigint>();
  const fresh = (value: bigint): number => {
    values.set(nextVar, value);
    return nextVar++;
  };
  const cellVar = Array.from({ length: cells }, (_, i) => fresh(BigInt(solution[i] as number)));
  const walletVar = fresh(wallet);
  const gates: RefGate[] = [];
  const q = (o: Partial<RefGate["q"]>): RefGate["q"] => ({
    L: 0n,
    R: 0n,
    O: 0n,
    M: 0n,
    C: 0n,
    ...o,
  });
  const push = (
    kind: RefGate["kind"],
    sel: RefGate["q"],
    wires: [number, number, number],
    pi = 0n,
    modR = false,
  ) =>
    gates.push({
      kind,
      q: sel,
      pi,
      a: values.get(wires[0]) as bigint,
      b: values.get(wires[1]) as bigint,
      c: values.get(wires[2]) as bigint,
      vars: wires,
      modR,
    });
  const zero = (): number => fresh(0n);

  const publicInputs: bigint[] = [];
  for (let i = 0; i < cells; i++) {
    const g = givens[i] as number;
    if (!g) continue;
    publicInputs.push(BigInt(g));
    push("public", q({ L: 1n }), [cellVar[i] as number, zero(), zero()], -BigInt(g));
  }
  publicInputs.push(wallet);
  push("public", q({ L: 1n }), [walletVar, zero(), zero()], -wallet, true);

  for (let i = 0; i < cells; i++) {
    const v = cellVar[i] as number;
    const x = values.get(v) as bigint;
    const t = fresh(x * x - 3n * x + 2n);
    const s = fresh(x * x - 7n * x + 12n);
    push("range", q({ M: 1n, L: -3n, O: -1n, C: 2n }), [v, v, t]);
    push("range", q({ M: 1n, L: -7n, O: -1n, C: 12n }), [v, v, s]);
    push("range", q({ M: 1n }), [t, s, zero()]);
  }

  const rowsOf = Array.from({ length: side }, (_, r) =>
    Array.from({ length: side }, (_, c) => r * side + c),
  );
  const colsOf = Array.from({ length: side }, (_, c) =>
    Array.from({ length: side }, (_, r) => r * side + c),
  );
  const boxesOf = Array.from({ length: side }, (_, b) => {
    const r0 = Math.floor(b / 2) * 2;
    const c0 = (b % 2) * 2;
    return Array.from({ length: side }, (_, i) => (r0 + Math.floor(i / 2)) * side + c0 + (i % 2));
  });
  const unit = (kind: "row" | "column" | "box", list: number[][]) => {
    for (const unitCells of list) {
      const [c0, c1, c2, c3] = unitCells.map((i) => cellVar[i] as number) as [
        number,
        number,
        number,
        number,
      ];
      const val = (v: number) => values.get(v) as bigint;
      const s1 = fresh(val(c0) + val(c1));
      const s2 = fresh(val(s1) + val(c2));
      push(kind, q({ L: 1n, R: 1n, O: -1n }), [c0, c1, s1]);
      push(kind, q({ L: 1n, R: 1n, O: -1n }), [s1, c2, s2]);
      push(kind, q({ L: 1n, R: 1n, C: -10n }), [s2, c3, zero()]);
      const p1 = fresh(val(c0) * val(c1));
      const p2 = fresh(val(p1) * val(c2));
      push(kind, q({ M: 1n, O: -1n }), [c0, c1, p1]);
      push(kind, q({ M: 1n, O: -1n }), [p1, c2, p2]);
      push(kind, q({ M: 1n, C: -24n }), [p2, c3, zero()]);
    }
  };
  unit("row", rowsOf);
  unit("column", colsOf);
  unit("box", boxesOf);

  const w2 = fresh((wallet * wallet) % R);
  push("wallet", q({ M: 1n, O: -1n }), [walletVar, walletVar, w2], 0n, true);

  const rows = gates.length;
  let n = 128;
  while (n < rows) n *= 2;
  while (gates.length < n) push("padding", q({}), [zero(), zero(), zero()]);
  return { gates, rows, n, publicInputs, wallet };
}

/** q_L·a + q_R·b + q_O·c + q_M·a·b + q_C + PI of a gate, over the integers or BLS12-381's field. */
export function gateResult(g: RefGate): bigint {
  const r = g.q.L * g.a + g.q.R * g.b + g.q.O * g.c + g.q.M * g.a * g.b + g.q.C + g.pi;
  return g.modR ? md(r, R) : r;
}

/** The same sum in the toy field, wires reduced. */
export function gateResultToy(g: RefGate): bigint {
  const a = md(g.a);
  const b = md(g.b);
  const c = md(g.c);
  return md(g.q.L * a + g.q.R * b + g.q.O * c + g.q.M * a * b + g.q.C + g.pi);
}

/** Wire values in the toy field: the a column, then b, then c, `column · n + row`. */
export function toyWires(t: RefTable): bigint[] {
  return [
    ...t.gates.map((g) => md(g.a)),
    ...t.gates.map((g) => md(g.b)),
    ...t.gates.map((g) => md(g.c)),
  ];
}

/** Each wire position's variable, `column · n + row`. */
export function wireVars(t: RefTable): number[] {
  const n = t.n;
  const out = new Array<number>(3 * n).fill(-1);
  t.gates.forEach((g, row) => {
    out[row] = g.vars[0];
    out[n + row] = g.vars[1];
    out[2 * n + row] = g.vars[2];
  });
  return out;
}

/** The positions of each variable on two or more wires: the copy constraints as groups. */
export function copyGroups(t: RefTable): number[][] {
  const by = new Map<number, number[]>();
  wireVars(t).forEach((v, pos) => {
    by.set(v, [...(by.get(v) ?? []), pos]);
  });
  return [...by.values()].filter((p) => p.length > 1);
}

/** σ as a map: each position goes to the next of its variable's positions, the last to the first. */
export function sigmaOf(t: RefTable): number[] {
  const out = Array.from({ length: 3 * t.n }, (_, i) => i);
  const by = new Map<number, number[]>();
  wireVars(t).forEach((v, pos) => {
    by.set(v, [...(by.get(v) ?? []), pos]);
  });
  for (const positions of by.values())
    positions.forEach((p, k) => {
      out[p] = positions[(k + 1) % positions.length] as number;
    });
  return out;
}

/** A wire position's identity: kᶜ·ωʳ. */
export function identityOf(pos: number, n: number): bigint {
  const col = Math.floor(pos / n);
  const row = pos % n;
  const k = col === 0 ? 1n : col === 1 ? K1 : K2;
  return mul(k, pow(omegaOf(n), BigInt(row)));
}

/** z(ω⁰) … z(ωⁿ): each step multiplies by the three columns' (w + β·id + γ) / (w + β·σ(id) + γ). */
export function grandProductOf(
  wires: readonly bigint[],
  sigma: readonly number[],
  n: number,
  beta: bigint,
  gamma: bigint,
): bigint[] {
  const z = [1n];
  let acc = 1n;
  for (let row = 0; row < n; row++) {
    let num = 1n;
    let den = 1n;
    for (let col = 0; col < 3; col++) {
      const pos = col * n + row;
      const w = wires[pos] as bigint;
      num = mul(num, md(w + beta * identityOf(pos, n) + gamma));
      den = mul(den, md(w + beta * identityOf(sigma[pos] as number, n) + gamma));
    }
    acc = mul(acc, mul(num, inv(den)));
    z.push(acc);
  }
  return z;
}

/** True when some factor of the grand product's numerator or denominator is zero for β and γ. */
export function hasZeroFactor(
  wires: readonly bigint[],
  sigma: readonly number[],
  n: number,
  beta: bigint,
  gamma: bigint,
): boolean {
  for (let pos = 0; pos < 3 * n; pos++) {
    const w = wires[pos] as bigint;
    if (md(w + beta * identityOf(pos, n) + gamma) === 0n) return true;
    if (md(w + beta * identityOf(sigma[pos] as number, n) + gamma) === 0n) return true;
  }
  return false;
}

/** Lᵢ(x) for the domain of n: ωⁱ·(xⁿ − 1) / (n·(x − ωⁱ)), x outside it. */
export function lagrangeAt(i: number, x: bigint, n: number): bigint {
  const wi = pow(omegaOf(n), BigInt(i));
  return mul(mul(wi, sub(pow(x, BigInt(n)), 1n)), inv(mul(BigInt(n), sub(x, wi))));
}

/** The polynomial through `values` on the domain, at x outside it. */
export function interpolateAt(values: readonly bigint[], x: bigint, n: number): bigint {
  let acc = 0n;
  values.forEach((v, i) => {
    acc = add(acc, mul(v, lagrangeAt(i, x, n)));
  });
  return acc;
}

/** PI(ζ) = −Σ xᵢ·Lᵢ(ζ). */
export function publicInputAt(inputs: readonly bigint[], zeta: bigint, n: number): bigint {
  let acc = 0n;
  inputs.forEach((x, i) => {
    acc = sub(acc, mul(md(x), lagrangeAt(i, zeta, n)));
  });
  return acc;
}

// ------------------------------------------------------------------ the transcript

const sha = (bytes: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());
const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const field3 = (x: bigint): Uint8Array =>
  Uint8Array.from([Number((x >> 16n) & 0xffn), Number((x >> 8n) & 0xffn), Number(x & 0xffn)]);
const field32 = (x: bigint): Uint8Array => {
  const out = new Uint8Array(32);
  let v = md(x, R);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};
const unhex = (h: string): Uint8Array =>
  Uint8Array.from({ length: h.length / 2 }, (_, i) =>
    Number.parseInt(h.slice(2 * i, 2 * i + 2), 16),
  );

/** A challenge: SHA-256 of the absorbed bytes and a counter byte, the first three bytes, mod p. */
export function drawChallenge(
  parts: readonly Uint8Array[],
  outsideDomain: number | null = null,
): { value: bigint; hex: string } {
  for (let counter = 0; ; counter++) {
    const d = sha(concat([...parts, Uint8Array.from([counter])]));
    const value = BigInt((d[0] as number) * 65_536 + (d[1] as number) * 256 + (d[2] as number)) % P;
    if (value !== 0n && (outsideDomain === null || pow(value, BigInt(outsideDomain)) !== 1n))
      return {
        value,
        hex: Array.from(d.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join(""),
      };
  }
}

export interface RefEvaluations {
  a: bigint;
  b: bigint;
  c: bigint;
  s1: bigint;
  s2: bigint;
  zw: bigint;
}

export interface RefChallenges {
  beta: bigint;
  gamma: bigint;
  alpha: bigint;
  zeta: bigint;
  v: bigint;
  u: bigint;
}

/**
 * The transcript in the order of spec 15.16: γ from the key, the public inputs and the wire
 * commitments; β from γ; α from β and [z]; ζ outside the domain from α and the quotient's parts;
 * v from ζ and the six evaluations; u (the spec's lambda) from ζ, v, [z] and the two openings.
 */
export function replayTranscript(
  n: number,
  publicInputs: readonly bigint[],
  commitments: Readonly<Record<string, string>>,
  evaluations: RefEvaluations,
  /** False draws ζ without the rule that it lies outside the domain, to find inputs where the rule matters. */
  zetaOutsideDomain = true,
): RefChallenges {
  const c = (name: string) => unhex(commitments[name] as string);
  const vk = new TextEncoder().encode("sudoku-bounty/hood/plonk/vk");
  const gamma = drawChallenge([vk, ...publicInputs.map(field32), c("a"), c("b"), c("c")]);
  const beta = drawChallenge([field3(gamma.value)]);
  const alpha = drawChallenge([field3(beta.value), c("z")]);
  const zeta = drawChallenge(
    [field3(alpha.value), c("tlo"), c("tmid"), c("thi")],
    zetaOutsideDomain ? n : null,
  );
  const v = drawChallenge([
    field3(zeta.value),
    ...[
      evaluations.a,
      evaluations.b,
      evaluations.c,
      evaluations.s1,
      evaluations.s2,
      evaluations.zw,
    ].map(field3),
  ]);
  const u = drawChallenge([field3(zeta.value), field3(v.value), c("z"), c("wzeta"), c("wzetaw")]);
  return {
    beta: beta.value,
    gamma: gamma.value,
    alpha: alpha.value,
    zeta: zeta.value,
    v: v.value,
    u: u.value,
  };
}
