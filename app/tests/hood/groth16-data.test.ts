/**
 * The values the Groth16 track computes in the lab (spec 8, "Proof lab": "Where
 * the lab computes a value, it uses toy parameters"): the witness and the
 * rank-1 constraints `a · b = c` over the fixed 4x4 sample. The expected
 * values here are worked out by hand from the sample board, not read from the
 * track.
 */

import { describe, expect, it } from "vitest";
import {
  labInput,
  SAMPLE_GIVENS,
  SAMPLE_SOLUTION,
  SAMPLE_WALLET_A,
  SAMPLE_WALLET_B,
  SAMPLE_WRONG_SOLUTION,
} from "../../src/features/hood/sample.ts";
import type { ConstraintRow, Groth16Data } from "../../src/features/hood/tracks/groth16/math.ts";
import { groth16Track } from "../../src/features/hood/tracks/groth16/track.ts";

/** The sample, written out here: the track's sample must be this board. */
const GIVENS = [0, 4, 0, 0, 1, 0, 2, 0, 0, 1, 0, 2, 0, 0, 4, 0];
const SOLUTION = [2, 4, 1, 3, 1, 3, 2, 4, 4, 1, 3, 2, 3, 2, 4, 1];

const prepare = (variation: "valid" | "wrong-solution" | "copied-proof") =>
  groth16Track.prepare(labInput(variation));

/** BLS12-381's scalar field, written here as hex (spec 15.4: Groth16 runs over BLS12-381). */
const BLS12_381_R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
/** BN254's scalar field, which PLONK uses and Groth16 no longer does. */
const BN254_R = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;

/** a · b = c on the numbers, whatever the row's own flag says; the wallet's row is modulo r. */
const holds = (r: ConstraintRow) =>
  r.group === "wallet" ? (r.a * r.b) % BLS12_381_R === r.c % BLS12_381_R : r.a * r.b === r.c;

describe("the sample", () => {
  it("is the 4x4 board with six givens and its one solution, which fits the givens and the rules", () => {
    expect([...SAMPLE_GIVENS]).toEqual(GIVENS);
    expect([...SAMPLE_SOLUTION]).toEqual(SOLUTION);
    expect(GIVENS.filter((g) => g !== 0)).toHaveLength(6);
    GIVENS.forEach((g, i) => {
      if (g) expect(SOLUTION[i]).toBe(g);
    });
    const units: number[][] = [];
    for (let k = 0; k < 4; k++) {
      units.push([0, 1, 2, 3].map((j) => SOLUTION[k * 4 + j] as number));
      units.push([0, 1, 2, 3].map((j) => SOLUTION[j * 4 + k] as number));
      const r0 = Math.floor(k / 2) * 2;
      const c0 = (k % 2) * 2;
      units.push([0, 1, 2, 3].map((j) => SOLUTION[(r0 + (j >> 1)) * 4 + c0 + (j & 1)] as number));
    }
    for (const u of units) expect([...u].sort()).toEqual([1, 2, 3, 4]);
  });

  it("the wrong solution repeats a 4 in row 2, column 2 and box 1, and the two wallets are different, fixed addresses", () => {
    expect([...SAMPLE_WRONG_SOLUTION].filter((v, i) => v !== SOLUTION[i])).toEqual([4]);
    expect(SAMPLE_WRONG_SOLUTION[1]).toBe(4);
    expect(SAMPLE_WRONG_SOLUTION[5]).toBe(4);
    expect(SAMPLE_WALLET_A).not.toBe(SAMPLE_WALLET_B);
    // A Solana address is 32 to 44 base58 characters.
    for (const a of [SAMPLE_WALLET_A, SAMPLE_WALLET_B])
      expect(a).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(labInput("copied-proof")).toMatchObject({
      prover: SAMPLE_WALLET_A,
      sender: SAMPLE_WALLET_B,
    });
    expect(labInput("valid").sender).toBe(labInput("valid").prover);
  });
});

describe("the constraints of the sample, recomputed", () => {
  let data: Groth16Data;
  it("every constraint of the sample solution holds as a · b = c", async () => {
    data = (await prepare("valid")) as Groth16Data;
    expect(data.rows.length).toBeGreaterThan(0);
    for (const r of data.rows) expect(holds(r), `${r.where}: ${r.symbolic}`).toBe(true);
    expect(data.firstBroken).toBeNull();
  });

  it("the cell-range constraints chain to zero only for a value of 1 to 4: cell 0 (value 2)", async () => {
    data = (await prepare("valid")) as Groth16Data;
    const cell0 = data.rows.filter((r) => r.group === "range" && r.cells[0] === 0);
    // (2−1)(2−2) = 0, 0·(2−3) = 0, 0·(2−4) = 0, however the chain is cut.
    expect(cell0.length).toBeGreaterThanOrEqual(2);
    expect(cell0[0]).toMatchObject({ a: 1n, b: 0n });
    expect(cell0.at(-1)?.c).toBe(0n);
    for (const r of cell0) expect(r.a * r.b).toBe(r.c);
  });

  /** The triples [a, b, c] of one unit's constraints. */
  const triples = (d: Groth16Data, group: string, unit: number) =>
    d.rows.filter((r) => r.group === group && r.unit === unit).map((r) => [r.a, r.b, r.c]);

  it("row 1 is 2, 4, 1, 3: its sum is 10 and its running products are 8, 8 and 24", async () => {
    data = (await prepare("valid")) as Groth16Data;
    const row1 = triples(data, "row", 0);
    expect(row1).toContainEqual([10n, 1n, 10n]);
    expect(row1).toContainEqual([2n, 4n, 8n]);
    expect(row1).toContainEqual([8n, 3n, 24n]);
    expect(row1.at(-1)?.[2]).toBe(24n);
    for (const [a, b, c] of row1)
      expect(a === undefined || b === undefined || a * b === c).toBe(true);
  });

  it("a column and a box: column 1 is 2, 1, 4, 3 and box 4 is 3, 2, 4, 1; each sums to 10 and multiplies to 24", async () => {
    data = (await prepare("valid")) as Groth16Data;
    const column1 = triples(data, "column", 0);
    expect(column1).toContainEqual([10n, 1n, 10n]);
    expect(column1).toContainEqual([2n, 1n, 2n]);
    expect(column1).toContainEqual([2n, 4n, 8n]);
    expect(column1.at(-1)).toEqual([8n, 3n, 24n]);
    const box4 = triples(data, "box", 3);
    expect(box4).toContainEqual([10n, 1n, 10n]);
    expect(box4).toContainEqual([3n, 2n, 6n]);
    expect(box4).toContainEqual([6n, 4n, 24n]);
    expect(box4.at(-1)?.[2]).toBe(24n);
  });

  it("each of the six givens is bound: the solution's value times 1 equals the given", async () => {
    data = (await prepare("valid")) as Groth16Data;
    const given = data.rows.filter((r) => r.group === "given");
    expect(given.map((r) => [r.a, r.b, r.c])).toEqual(
      GIVENS.flatMap((g, i) => (g ? [[BigInt(SOLUTION[i] as number), 1n, BigInt(g)]] : [])),
    );
  });

  it("the wallet is bound into one constraint, and the public inputs are the six givens and the wallet", async () => {
    data = (await prepare("valid")) as Groth16Data;
    expect(data.rows.filter((r) => r.group === "wallet")).toHaveLength(1);
    expect(data.publicInputs).toHaveLength(7);
    expect(data.publicInputs.slice(0, 6).map((p) => p.value)).toEqual(
      GIVENS.filter((g) => g).map(BigInt),
    );
    const copied = (await prepare("copied-proof")) as Groth16Data;
    // The proof was made for wallet A: the sender's element differs from the prover's.
    expect(copied.wallet).not.toBe(copied.senderWallet);
    expect(data.wallet).toBe(copied.wallet);
  });

  it("the wallet's constraint holds modulo BLS12-381's r, the Groth16 curve, and not modulo BN254's r", async () => {
    data = (await prepare("valid")) as Groth16Data;
    const row = data.rows.find((r) => r.group === "wallet") as ConstraintRow;
    expect(row.c).toBeLessThan(BLS12_381_R);
    expect((row.a * row.b) % BLS12_381_R).toBe(row.c);
    expect((row.a * row.b) % BN254_R).not.toBe(row.c % BN254_R);
  });

  it("the witness holds the constant one, the public inputs and the cells", async () => {
    data = (await prepare("valid")) as Groth16Data;
    expect(data.witness[0]).toMatchObject({ value: 1n, group: "one" });
    const cells = data.witness.filter((w) => w.group === "cell").map((w) => w.value);
    expect(cells).toEqual(SOLUTION.map(BigInt));
  });

  it("the wrong solution's first broken constraint is the first one whose a · b is not c, in row 2", async () => {
    const wrong = (await prepare("wrong-solution")) as Groth16Data;
    const first = wrong.rows.findIndex((r) => !holds(r));
    expect(first).toBeGreaterThan(0);
    expect(wrong.firstBroken).toBe(first);
    // Every value is 1 to 4, so the range constraints all hold: the first broken is row 2's sum.
    const broken = wrong.rows[first] as ConstraintRow;
    expect(broken).toMatchObject({ group: "row", where: "row 2", a: 11n, b: 1n, c: 10n });
    // 1 + 4 + 2 + 4 = 11, by hand.
    expect(broken.numeric).toBe("(1 + 4 + 2 + 4) · 1 = 11");
    // Everything before it holds; the broken ones are only rows, columns and boxes.
    expect(wrong.rows.slice(0, first).every(holds)).toBe(true);
    const groups = new Set(wrong.rows.filter((r) => !holds(r)).map((r) => r.group));
    expect([...groups].sort()).toEqual(["box", "column", "row"]);
  });
});

describe("the words about a broken witness", () => {
  it("name the constraint, say what it was and say no valid proof can exist", async () => {
    const ctx = {
      system: "groth16" as const,
      mode: "lab" as const,
      input: labInput("wrong-solution"),
      data: await prepare("wrong-solution"),
      scheme: null,
      live: null,
      outcome: { failedStage: "witness", failure: "wrong-solution" as const, reason: null },
    };
    const d = ctx.data as Groth16Data;
    const witness = groth16Track.stages.find((s) => s.id === "witness");
    const text = `${witness?.summary(ctx as never)} ${witness?.describe(ctx as never)}`;
    expect(text).toContain(`constraint ${(d.firstBroken ?? 0) + 1}`);
    expect(text).toContain("row 2");
    expect(text).toContain("(1 + 4 + 2 + 4) · 1 = 11");
    expect(text).toMatch(/no valid proof can exist/);
    const reason = groth16Track.failureReason?.("wrong-solution", ctx as never) ?? "";
    expect(reason).toMatch(/no valid witness, so no valid proof can exist/);
    expect(reason).toMatch(/Nothing is sent/);
  });
});
