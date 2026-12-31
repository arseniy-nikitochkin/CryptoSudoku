/**
 * The values the PLONK track computes (spec 8, "Under the hood" PLONK bullet:
 * "the gate table and its copy constraints", the Fiat–Shamir transcript, the
 * evaluations at ζ and the public inputs "evaluated at ζ"; "Proof lab": toy
 * parameters), recomputed here with BigInt arithmetic and `node:crypto`
 * SHA-256, using none of the app's helpers (`plonk-reference.ts`). The lab's
 * sample goes through the track's `prepare`, and so do boards with more
 * givens, whose gate table needs the 256-row domain.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import type { HoodInput } from "../../src/features/hood/model.ts";
import {
  labInput,
  SAMPLE_GIVENS,
  SAMPLE_SOLUTION,
  SAMPLE_WALLET_A,
  SAMPLE_WALLET_B,
} from "../../src/features/hood/sample.ts";
import type { PlonkData } from "../../src/features/hood/tracks/plonk/math.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
import {
  copyGroups,
  gateResult,
  gateResultToy,
  grandProductOf,
  hasZeroFactor,
  identityOf,
  interpolateAt,
  K1,
  K2,
  md,
  P,
  pow,
  publicInputAt,
  R,
  type RefTable,
  referenceTable,
  replayTranscript,
  sigmaOf,
  toyWires,
  walletOf,
} from "./plonk-reference.ts";

// A loaded machine is slow: the time is not what is tested.
vi.setConfig({ testTimeout: 60_000 });

const prepare = (input: HoodInput) => plonkTrack.prepare(input) as Promise<PlonkData>;

/** A sample-like board with the first `count` givens of the solution kept: 4x4, one solution only when count is large enough, which the gate table does not need. */
function boardWith(count: number, solution: Uint8Array = SAMPLE_SOLUTION): HoodInput {
  const givens = new Uint8Array(16);
  // The sample's six givens first, so 6 is exactly the sample; then more cells of the solution.
  const order = [
    ...Array.from(SAMPLE_GIVENS).flatMap((g, i) => (g ? [i] : [])),
    ...Array.from({ length: 16 }, (_, i) => i).filter((i) => !SAMPLE_GIVENS[i]),
  ];
  for (const i of order.slice(0, count)) givens[i] = SAMPLE_SOLUTION[i] as number;
  return { ...labInput("valid"), givens, solution };
}

const toyOf = (x: number | bigint) => BigInt(x);

describe("the gate table on the lab sample", () => {
  let data: PlonkData;
  let ref: RefTable;
  beforeAll(async () => {
    const input = labInput("valid");
    data = await prepare(input);
    ref = referenceTable(input.givens, input.solution, input.prover);
  });

  it("has the gates a 4x4 board needs: 6 givens and the wallet, 3 per cell, 6 per row, column and box, the wallet's product", () => {
    // 7 + 48 + 72 + 1 = 128, the domain's smallest size, so the sample needs no padding.
    expect(ref.rows).toBe(128);
    expect(data.rows).toBe(128);
    expect(data.domain).toBe(128);
    expect(data.gates).toHaveLength(128);
    expect(data.sections.map((s) => [s.kind, s.count])).toEqual([
      ["public", 7],
      ["range", 48],
      ["row", 24],
      ["column", 24],
      ["box", 24],
      ["wallet", 1],
    ]);
  });

  it("every row's selectors, wires and public input are the ones the board gives", () => {
    data.gates.forEach((g, i) => {
      const r = ref.gates[i];
      if (!r) throw new Error(`no reference gate ${i}`);
      expect(g.kind, `gate ${i + 1}`).toBe(r.kind);
      expect([g.q.L, g.q.R, g.q.O, g.q.M, g.q.C], `gate ${i + 1} selectors`).toEqual([
        Number(r.q.L),
        Number(r.q.R),
        Number(r.q.O),
        Number(r.q.M),
        Number(r.q.C),
      ]);
      expect([g.a, g.b, g.c, g.pi], `gate ${i + 1} wires`).toEqual([r.a, r.b, r.c, r.pi]);
    });
  });

  it("every gate of the valid solution satisfies q_L·a + q_R·b + q_O·c + q_M·a·b + q_C + PI = 0, recomputed here", () => {
    for (const [i, g] of data.gates.entries()) {
      const sum =
        BigInt(g.q.L) * g.a +
        BigInt(g.q.R) * g.b +
        BigInt(g.q.O) * g.c +
        BigInt(g.q.M) * g.a * g.b +
        BigInt(g.q.C) +
        g.pi;
      // The wallet's two rows hold over BLS12-381's scalar field; every other row over the integers.
      const modulus = g.kind === "wallet" || g.where === "wallet" ? R : null;
      expect(modulus ? md(sum, R) : sum, `gate ${i + 1} (${g.where})`).toBe(0n);
      expect(g.ok).toBe(true);
    }
    expect(data.firstBroken).toBeNull();
  });

  it("in the toy field F_65537 every row holds too, except the wallet's product, whose wires are reduced from BLS12-381's field", () => {
    const failing = ref.gates.flatMap((g, i) => (gateResultToy(g) === 0n ? [] : [i]));
    // The wallet's own rows are checked over BLS12-381; in F_65537 only the product row can fail.
    expect(failing.every((i) => ref.gates[i]?.modR)).toBe(true);
    for (const [i, g] of ref.gates.entries())
      if (!g.modR) expect(gateResult(g), `gate ${i + 1}`).toBe(0n);
  });

  it("the sections follow the board: cell, row, column and box gates read the cells of their own units", () => {
    const cellOf = (row: number, col: number) => SAMPLE_SOLUTION[row * 4 + col] as number;
    // Row 1 (gates 56..61 of the table, after 7 public and 48 range gates): a + b = s1, s1 + c = s2, s2 + d = 10.
    const first = data.gates[55];
    expect([first?.a, first?.b, first?.c]).toEqual([
      BigInt(cellOf(0, 0)),
      BigInt(cellOf(0, 1)),
      BigInt(cellOf(0, 0) + cellOf(0, 1)),
    ]);
    expect(first?.where).toBe("row 1");
    // The first column gate reads cells of column 1.
    const col = data.gates[55 + 24];
    expect(col?.where).toBe("column 1");
    expect([col?.a, col?.b]).toEqual([BigInt(cellOf(0, 0)), BigInt(cellOf(1, 0))]);
    // The first box reads the top-left box: cells (1,1), (1,2), (2,1), (2,2) of the board.
    const box = data.gates[55 + 48];
    expect(box?.where).toBe("box 1");
    expect([box?.a, box?.b]).toEqual([BigInt(cellOf(0, 0)), BigInt(cellOf(0, 1))]);
    const box2 = data.gates[55 + 48 + 1];
    expect(box2?.c).toBe(BigInt(cellOf(1, 0) + cellOf(0, 0) + cellOf(0, 1)));
  });
});

describe("the copy constraints on the lab sample", () => {
  let data: PlonkData;
  let ref: RefTable;
  beforeAll(async () => {
    const input = labInput("valid");
    data = await prepare(input);
    ref = referenceTable(input.givens, input.solution, input.prover);
  });

  it("σ is a permutation of the 3 × 128 wire positions", () => {
    expect(data.sigma).toHaveLength(384);
    expect([...data.sigma].sort((x, y) => x - y)).toEqual(Array.from({ length: 384 }, (_, i) => i));
  });

  it("σ maps every wire to a wire that holds the same value", () => {
    const wires = toyWires(ref);
    data.sigma.forEach((to, from) => {
      expect(wires[to], `wire ${from} to ${to}`).toBe(wires[from]);
    });
  });

  it("σ links exactly the wires that hold one variable: its cycles are the groups the board's wiring gives, and every other wire stays alone", () => {
    const mine = copyGroups(ref).map((g) => [...g].sort((a, b) => a - b));
    // The cycles of σ, found here from the permutation itself.
    const seen = new Set<number>();
    const cycles: number[][] = [];
    for (let start = 0; start < data.sigma.length; start++) {
      if (seen.has(start)) continue;
      const cycle: number[] = [];
      for (let p = start; !seen.has(p); p = data.sigma[p] as number) {
        seen.add(p);
        cycle.push(p);
      }
      if (cycle.length > 1) cycles.push(cycle.sort((a, b) => a - b));
    }
    const key = (g: number[]) => g.join(",");
    expect(cycles.map(key).sort()).toEqual(mine.map(key).sort());
    // And the exact permutation: each wire goes to the next of its variable's wires.
    expect(data.sigma).toEqual(sigmaOf(ref));
  });

  it("a given cell's public input row, its range gates and its row, column and box gates are on one cycle", () => {
    const n = 128;
    const cycleOf = (pos: number): Set<number> => {
      const out = new Set<number>();
      for (let p = pos; !out.has(p); p = data.sigma[p] as number) out.add(p);
      return out;
    };
    // Cell 2 (row 1, column 3) is not a given; cell 1 (value 4) is the first given: public row 1.
    const cell = 1;
    const publicRow = 0;
    const cycle = cycleOf(publicRow); // the a wire of the first public row
    const rowsOfCycle = new Set([...cycle].map((p) => p % n));
    // The cell's range gates sit at rows 7 + 3·cell and the next two.
    expect(rowsOfCycle.has(7 + 3 * cell)).toBe(true);
    expect(rowsOfCycle.has(7 + 3 * cell + 1)).toBe(true);
    // Its row (row 1), column (column 2) and box (box 1) gates: gate 56 + 6·unit onwards.
    const wheres = [...cycle].map((p) => data.gates[p % n]?.where);
    expect(wheres).toEqual(expect.arrayContaining(["row 1", "column 2", "box 1"]));
    // All the cycle's wires hold the cell's value.
    const wires = toyWires(ref);
    for (const p of cycle) expect(wires[p]).toBe(toyOf(SAMPLE_SOLUTION[cell] as number));
  });

  it("the wallet's value sits on the public input row and on the product row, on one cycle", () => {
    const n = 128;
    const walletRow = 6;
    const cycle = new Set<number>();
    for (let p = walletRow; !cycle.has(p); p = data.sigma[p] as number) cycle.add(p);
    const rows = [...cycle].map((p) => p % n).sort((a, b) => a - b);
    expect(rows).toEqual([6, 127, 127]);
    expect(data.cycles.some((c) => c.name === "w" && c.positions.length === 3)).toBe(true);
  });

  it("a wrong value on a linked wire is what the grand product would catch: breaking one wire's value makes z end elsewhere than 1", () => {
    const wires = toyWires(ref);
    const sigma = sigmaOf(ref);
    const beta = data.prover.beta;
    const gamma = data.prover.gamma;
    const honest = grandProductOf(wires, sigma, 128, BigInt(beta), BigInt(gamma));
    expect(honest[128]).toBe(1n);
    const broken = wires.slice();
    // A copy of the cell's value on the first range gate's wire is changed.
    broken[7 * 1 + 128] = ((broken[7 * 1 + 128] as bigint) + 1n) % P;
    const z = grandProductOf(broken, sigma, 128, BigInt(beta), BigInt(gamma));
    expect(z[128]).not.toBe(1n);
  });
});

describe("the grand product z and the transcript's challenges on the lab sample", () => {
  let data: PlonkData;
  let ref: RefTable;
  beforeAll(async () => {
    const input = labInput("valid");
    data = await prepare(input);
    ref = referenceTable(input.givens, input.solution, input.prover);
  });

  it("the shifts of the b and c columns are the documented K1 = 3 and K2 = 9, and the three cosets do not meet", () => {
    expect(K1).toBe(3n);
    expect(K2).toBe(9n);
    const n = 128;
    const seen = new Set<bigint>();
    for (let pos = 0; pos < 3 * n; pos++) seen.add(identityOf(pos, n));
    expect(seen.size).toBe(3 * n);
    // ω is a primitive 128th root of unity.
    expect(pow(identityOf(1, n), BigInt(n))).toBe(1n);
    expect(pow(identityOf(1, n), BigInt(n / 2))).not.toBe(1n);
  });

  it("z starts at 1 and comes back to 1 after the last row for the valid solution, and equals the product recomputed here at every row", () => {
    const z = grandProductOf(
      toyWires(ref),
      sigmaOf(ref),
      128,
      BigInt(data.prover.beta),
      BigInt(data.prover.gamma),
    );
    expect(z[0]).toBe(1n);
    expect(z[128]).toBe(1n);
    expect(data.z).toHaveLength(129);
    expect(data.z[0]).toBe(1);
    expect(data.z[128]).toBe(1);
    expect(data.z.map(BigInt)).toEqual(z);
  });

  it("the transcript's challenges follow the order of spec 15.16: γ from the key, the public inputs and [a], [b], [c]; β from γ; α from β and [z]; ζ outside the domain from α and the quotient's parts; v from ζ and the six evaluations; u from ζ, v, [z] and the opening proofs", () => {
    const mine = replayTranscript(
      128,
      ref.publicInputs,
      data.drawn.commitments,
      toBig(data.evaluations),
    );
    expect(mine.beta).toBe(BigInt(data.prover.beta));
    expect(mine.gamma).toBe(BigInt(data.prover.gamma));
    expect(mine.alpha).toBe(BigInt(data.prover.alpha));
    expect(mine.zeta).toBe(BigInt(data.prover.zeta));
    expect(mine.v).toBe(BigInt(data.prover.v));
    expect(mine.u).toBe(BigInt(data.prover.u));
    // ζ is outside the domain, so Z_H(ζ) is not zero.
    expect(pow(mine.zeta, 128n)).not.toBe(1n);
    // On the valid sample the verifier replays the same transcript.
    expect(data.verifier).toEqual(data.prover);
  });

  it("the challenges are the first bytes of the SHA-256 the page shows: each hash's hex starts the challenge's value", () => {
    for (const name of ["gamma", "beta", "alpha", "zeta", "v", "u"] as const) {
      const hex = data.prover.hex[name];
      expect(hex).toMatch(/^[0-9a-f]{8}$/);
    }
    // The value is the first three bytes, mod p, whenever the first hash was usable.
    const h = data.prover.hex.gamma;
    const value = BigInt(`0x${h.slice(0, 6)}`) % P;
    expect(BigInt(data.prover.gamma)).toBe(value);
  });

  it("a challenge changes when anything absorbed before it changes: another wire commitment moves γ, and everything drawn after it, u included", () => {
    const base = replayTranscript(
      128,
      ref.publicInputs,
      data.drawn.commitments,
      toBig(data.evaluations),
    );
    const other = replayTranscript(
      128,
      ref.publicInputs,
      { ...data.drawn.commitments, a: flipFirst(data.drawn.commitments.a) },
      toBig(data.evaluations),
    );
    for (const k of ["gamma", "beta", "alpha", "zeta", "v", "u"] as const)
      expect(other[k], k).not.toBe(base[k]);
  });

  it("γ is drawn before β, and each is drawn from what the spec says: [z] moves α onward but not γ or β; the opening proofs move u alone", () => {
    const base = replayTranscript(
      128,
      ref.publicInputs,
      data.drawn.commitments,
      toBig(data.evaluations),
    );
    const otherZ = replayTranscript(
      128,
      ref.publicInputs,
      { ...data.drawn.commitments, z: flipFirst(data.drawn.commitments.z) },
      toBig(data.evaluations),
    );
    expect(otherZ.gamma).toBe(base.gamma);
    expect(otherZ.beta).toBe(base.beta);
    for (const k of ["alpha", "zeta", "u"] as const) expect(otherZ[k], k).not.toBe(base[k]);
    const otherW = replayTranscript(
      128,
      ref.publicInputs,
      { ...data.drawn.commitments, wzetaw: flipFirst(data.drawn.commitments.wzetaw) },
      toBig(data.evaluations),
    );
    for (const k of ["gamma", "beta", "alpha", "zeta", "v"] as const)
      expect(otherW[k], k).toBe(base[k]);
    expect(otherW.u).not.toBe(base.u);
  });

  it("σ₁(ζ) and σ₂(ζ) are the permutation columns' polynomials at ζ, recomputed by Lagrange interpolation here", () => {
    const sigma = sigmaOf(ref);
    const column = (k: number) =>
      Array.from({ length: 128 }, (_, row) => identityOf(sigma[k * 128 + row] as number, 128));
    const zeta = BigInt(data.prover.zeta);
    expect(BigInt(data.evaluations.s1)).toBe(interpolateAt(column(0), zeta, 128));
    expect(BigInt(data.evaluations.s2)).toBe(interpolateAt(column(1), zeta, 128));
  });

  it("PI(ζ) is minus the public inputs weighted by the Lagrange basis at ζ, and Z_H(ζ) = ζ¹²⁸ − 1", () => {
    const zeta = BigInt(data.prover.zeta);
    expect(BigInt(data.atZeta.prover.pi)).toBe(publicInputAt(ref.publicInputs, zeta, 128));
    expect(BigInt(data.atZeta.prover.zh)).toBe(md(pow(zeta, 128n) - 1n));
    expect(data.publicInputs.map((p) => p.value)).toEqual(ref.publicInputs);
    expect(data.publicInputs).toHaveLength(7);
  });
});

function toBig(e: PlonkData["evaluations"]) {
  return {
    a: BigInt(e.a),
    b: BigInt(e.b),
    c: BigInt(e.c),
    s1: BigInt(e.s1),
    s2: BigInt(e.s2),
    zw: BigInt(e.zw),
  };
}

const flipFirst = (hex: string) => `${hex[0] === "0" ? "1" : "0"}${hex.slice(1)}`;

describe("ζ lies outside the domain, whatever the inputs", () => {
  /** A base58 address of 43 characters, from a fixed generator: below 2²⁵⁶, so it is 32 bytes. */
  function address(k: number): string {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let x = (k * 2654435761 + 12345) >>> 0;
    let out = "";
    for (let i = 0; i < 43; i++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      out += alphabet[(x >>> 16) % 58];
    }
    return out;
  }

  /**
   * Wallets, by index into `address`, found by scanning 3,000 of them with the reference: for these
   * the first hash drawn for ζ lies inside the 128-row domain, so the rule that ζ lies outside it
   * decides the value. Fixed here so the test is cheap and does not depend on a scan.
   */
  const IN_DOMAIN_FIRST = [334, 538, 635, 803, 1354, 1864, 2663];
  const ORDINARY = [0, 1, 2, 3, 4, 5];

  for (const [name, wallets, retries] of [
    ["wallets whose first ζ hash lands in the domain", IN_DOMAIN_FIRST, true],
    ["ordinary wallets", ORDINARY, false],
  ] as const) {
    it(`for ${name}, the app's ζ is mine: outside the domain, drawn again where the first hash is inside it`, async () => {
      for (const k of wallets) {
        const input = { ...labInput("valid"), prover: address(k), sender: address(k) };
        const data = await prepare(input);
        const table = referenceTable(input.givens, input.solution, input.prover);
        const evals = toBig(data.evaluations);
        const mine = replayTranscript(table.n, table.publicInputs, data.drawn.commitments, evals);
        // A zero factor in the grand product makes the track draw β again, which this reference does not model.
        expect(
          hasZeroFactor(toyWires(table), sigmaOf(table), table.n, mine.beta, mine.gamma),
          `wallet ${k}`,
        ).toBe(false);
        expect(BigInt(data.prover.zeta), `wallet ${k}`).toBe(mine.zeta);
        expect(pow(mine.zeta, BigInt(table.n)), `wallet ${k}`).not.toBe(1n);
        const first = replayTranscript(
          table.n,
          table.publicInputs,
          data.drawn.commitments,
          evals,
          false,
        );
        // The rule matters exactly where the first hash is inside the domain.
        expect(first.zeta !== mine.zeta, `wallet ${k}`).toBe(retries);
        if (retries) expect(pow(first.zeta, BigInt(table.n)), `wallet ${k}`).toBe(1n);
      }
    });
  }
});

describe("a wrong solution: the prover stops at the first gate it breaks", () => {
  it("the first broken gate is the one the table shows, found here by checking the gates in order", async () => {
    const input = labInput("wrong-solution");
    const data = await prepare(input);
    const ref = referenceTable(input.givens, input.solution, input.prover);
    const firstBroken = ref.gates.findIndex((g) => gateResult(g) !== 0n);
    expect(firstBroken).toBeGreaterThanOrEqual(0);
    expect(data.firstBroken).toBe(firstBroken);
    // The cell 5 value 4 repeats in row 2: the first gate that breaks is a row 2 gate, and it is the sum gate, 1 + 4 + 2 + 4 = 11.
    expect(data.gates[firstBroken]?.where).toBe("row 2");
    expect(data.gates[firstBroken]?.ok).toBe(false);
    // Every gate before it holds, so the prover filled the table up to there.
    for (let i = 0; i < firstBroken; i++) expect(data.gates[i]?.ok, `gate ${i + 1}`).toBe(true);
  });

  it("the gates that come before the broken one are the range gates: 4 is in 1 to 4, so the cell's own gates still hold", async () => {
    const input = labInput("wrong-solution");
    const data = await prepare(input);
    for (const g of data.gates.filter((x) => x.kind === "range")) expect(g.ok).toBe(true);
    for (const g of data.gates.filter((x) => x.kind === "public")) expect(g.ok).toBe(true);
    expect(data.gates[data.firstBroken as number]?.kind).toBe("row");
  });

  it("the valid solution of the same puzzle breaks nothing", async () => {
    expect((await prepare(labInput("valid"))).firstBroken).toBeNull();
  });
});

describe("a copied proof: the verifier's replayed challenges and PI(ζ) differ", () => {
  let data: PlonkData;
  let ref: RefTable;
  beforeAll(async () => {
    const input = labInput("copied-proof");
    data = await prepare(input);
    ref = referenceTable(input.givens, input.solution, input.prover);
  });

  it("the proof is made for wallet A and sent from wallet B: the sender's wallet is a different field element", () => {
    expect(data.wallet).toBe(walletOf(SAMPLE_WALLET_A));
    expect(data.senderWallet).toBe(walletOf(SAMPLE_WALLET_B));
    expect(data.senderWallet).not.toBe(data.wallet);
  });

  it("the prover's challenges are those of wallet A, recomputed here, and the verifier's those of the public inputs with wallet B in place", () => {
    const evals = toBig(data.evaluations);
    const forA = replayTranscript(128, ref.publicInputs, data.drawn.commitments, evals);
    const inputsB = [...ref.publicInputs.slice(0, -1), walletOf(SAMPLE_WALLET_B)];
    const forB = replayTranscript(128, inputsB, data.drawn.commitments, evals);
    for (const k of ["gamma", "beta", "alpha", "zeta", "v", "u"] as const) {
      expect(BigInt(data.prover[k]), `prover ${k}`).toBe(forA[k]);
      expect(BigInt(data.verifier[k]), `verifier ${k}`).toBe(forB[k]);
    }
  });

  it("every challenge differs, because the public inputs are absorbed first and u hears everything before it, ζ and v included", () => {
    for (const k of ["gamma", "beta", "alpha", "zeta", "v", "u"] as const)
      expect(data.verifier[k], k).not.toBe(data.prover[k]);
  });

  it("PI(ζ) differs, and each is the one for its own ζ and inputs", () => {
    const inputsB = [...ref.publicInputs.slice(0, -1), walletOf(SAMPLE_WALLET_B)];
    expect(BigInt(data.atZeta.prover.pi)).toBe(
      publicInputAt(ref.publicInputs, BigInt(data.prover.zeta), 128),
    );
    expect(BigInt(data.atZeta.verifier.pi)).toBe(
      publicInputAt(inputsB, BigInt(data.verifier.zeta), 128),
    );
    expect(data.atZeta.verifier.pi).not.toBe(data.atZeta.prover.pi);
  });

  it("the copied proof's table is the valid one: nothing is broken in the prover's gates", () => {
    expect(data.firstBroken).toBeNull();
    expect(data.z[128]).toBe(1);
  });
});

describe("boards with more givens: the table is padded to 256 rows", () => {
  const CASES: Array<{ givens: number; rows: number; domain: number }> = [
    { givens: 6, rows: 128, domain: 128 },
    { givens: 8, rows: 130, domain: 256 },
    { givens: 15, rows: 137, domain: 256 },
  ];

  for (const { givens, rows, domain } of CASES) {
    describe(`${givens} givens`, () => {
      let data: PlonkData;
      let ref: RefTable;
      beforeAll(async () => {
        const input = boardWith(givens);
        expect(input.givens.filter(Boolean)).toHaveLength(givens);
        data = await prepare(input);
        ref = referenceTable(input.givens, input.solution, input.prover);
      });

      it(`has ${rows} gates, padded to ${domain} rows`, () => {
        expect(ref.rows).toBe(rows);
        expect(ref.n).toBe(domain);
        expect(data.rows).toBe(rows);
        expect(data.domain).toBe(domain);
        expect(data.gates).toHaveLength(domain);
        expect(data.sigma).toHaveLength(3 * domain);
        expect(data.publicInputs).toHaveLength(givens + 1);
        const padding = data.sections.find((s) => s.kind === "padding");
        if (domain > rows) {
          expect(padding).toMatchObject({ start: rows, count: domain - rows });
          // Padding rows are empty gates: all selectors, wires and the public input are zero.
          for (const g of data.gates.slice(rows)) {
            expect([g.q.L, g.q.R, g.q.O, g.q.M, g.q.C, g.a, g.b, g.c, g.pi]).toEqual([
              0,
              0,
              0,
              0,
              0,
              0n,
              0n,
              0n,
              0n,
            ]);
          }
        } else {
          expect(padding).toBeUndefined();
        }
      });

      it("every gate holds, the table equals the reference table, and nothing is broken", () => {
        for (const [i, g] of data.gates.entries()) {
          const r = ref.gates[i];
          expect([g.a, g.b, g.c, g.pi], `gate ${i + 1}`).toEqual([r?.a, r?.b, r?.c, r?.pi]);
          expect(g.ok, `gate ${i + 1}`).toBe(true);
          expect(r && gateResult(r), `gate ${i + 1}`).toBe(0n);
        }
        expect(data.firstBroken).toBeNull();
      });

      it(`σ keeps equal values together over ${domain} rows, and z returns to 1`, () => {
        const wires = toyWires(ref);
        const sigma = sigmaOf(ref);
        expect(data.sigma).toEqual(sigma);
        data.sigma.forEach((to, from) => {
          expect(wires[to]).toBe(wires[from]);
        });
        const z = grandProductOf(
          wires,
          sigma,
          domain,
          BigInt(data.prover.beta),
          BigInt(data.prover.gamma),
        );
        expect(z[0]).toBe(1n);
        expect(z[domain]).toBe(1n);
        expect(data.z).toHaveLength(domain + 1);
        expect(data.z.map(BigInt)).toEqual(z);
      });

      it("the challenges follow the transcript over the larger domain: ζ is outside it, and PI(ζ) is evaluated over its Lagrange basis", () => {
        const mine = replayTranscript(
          domain,
          ref.publicInputs,
          data.drawn.commitments,
          toBig(data.evaluations),
        );
        for (const k of ["gamma", "beta", "alpha", "zeta", "v", "u"] as const)
          expect(BigInt(data.prover[k]), k).toBe(mine[k]);
        expect(pow(mine.zeta, BigInt(domain))).not.toBe(1n);
        expect(BigInt(data.atZeta.prover.pi)).toBe(
          publicInputAt(ref.publicInputs, mine.zeta, domain),
        );
        expect(BigInt(data.atZeta.prover.zh)).toBe(md(pow(mine.zeta, BigInt(domain)) - 1n));
      });
    });
  }

  it("a board with more givens still breaks at the first wrong gate: 8 givens, a wrong cell", async () => {
    const wrong = SAMPLE_SOLUTION.slice();
    wrong[5] = 4;
    const input = { ...boardWith(8, wrong), variation: "wrong-solution" as const };
    const data = await prepare(input);
    const ref = referenceTable(input.givens, input.solution, input.prover);
    expect(data.domain).toBe(256);
    expect(data.firstBroken).toBe(ref.gates.findIndex((g) => gateResult(g) !== 0n));
    expect(data.firstBroken).not.toBeNull();
  });
});
