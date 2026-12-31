/**
 * Witnesses that break one rule, run through snarkjs's own prover with the committed 4x4 key
 * (spec 15.13). The witness program refuses such witnesses, but the prover does not check
 * the constraints, so it makes a proof; the proof must not verify under the key's verifying
 * key. One case for each type of rule: the range of a cell, a row, a column, a box, a given,
 * the packing of the givens, and the square of a public input. An honest witness through the
 * same path verifies, so that a failure to verify is the witness's.
 */

import { readFileSync } from "node:fs";
import { type Groth16Proof, groth16 } from "snarkjs";
import { afterAll, describe, expect, it } from "vitest";
import { type Box, givensOf, pack, sees, solution, walletBytes } from "./support/board.ts";
import { closeCurve, exportedKey, keyPath } from "./support/keys.ts";
import { type R1cs, readR1cs, Solver } from "./support/r1cs.ts";

afterAll(closeCurve);

const BOX: Box = 2;
const N = 4;
const PRIME = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;

// snarkjs.d.ts, which belongs to the package, declares only what the prover uses.
const prover = groth16 as unknown as {
  prove(
    zkey: Uint8Array,
    witness: Uint8Array,
    logger: undefined,
    options: { readonly singleThread: boolean },
  ): Promise<{ readonly proof: Groth16Proof }>;
};

const system: R1cs = readR1cs(keyPath(BOX, "r1cs"));
const solver = new Solver(system);
const zkey = readFileSync(keyPath(BOX, "zkey"));

/** The binary witness file of snarkjs ("wtns", version 2) for these wires. */
function witnessFile(wires: readonly bigint[]): Uint8Array {
  const bytes = Buffer.alloc(12 + 12 + 40 + 12 + 32 * wires.length);
  bytes.write("wtns", 0, "latin1");
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(2, 8);
  let at = 12;
  bytes.writeUInt32LE(1, at);
  bytes.writeBigUInt64LE(40n, at + 4);
  at += 12;
  bytes.writeUInt32LE(32, at);
  at += 4;
  const put = (value: bigint) => {
    let v = value;
    for (let i = 0; i < 32; i++, v >>= 8n) bytes[at + i] = Number(v & 0xffn);
    at += 32;
  };
  put(PRIME);
  bytes.writeUInt32LE(wires.length, at);
  at += 4;
  bytes.writeUInt32LE(2, at);
  bytes.writeBigUInt64LE(BigInt(32 * wires.length), at + 4);
  at += 12;
  for (const wire of wires) put(wire);
  return new Uint8Array(bytes);
}

interface Inputs {
  givens: bigint[];
  cells: bigint[];
  clues: bigint[];
}

const cells = solution(BOX);
const wallet = pack(walletBytes());

function inputs(grid: readonly number[], clues: readonly number[]): Inputs {
  return { givens: pack(clues), cells: grid.map(BigInt), clues: clues.map(BigInt) };
}

const wiresOf = (s: Inputs): bigint[] =>
  solver.witness([...wallet, ...s.givens, ...s.cells, ...s.clues]);

/** Whether snarkjs's verifier accepts the proof snarkjs's prover makes from these wires. */
async function verifies(wires: readonly bigint[]): Promise<boolean> {
  const { proof } = await prover.prove(zkey, witnessFile(wires), undefined, {
    singleThread: true,
  });
  const signals = wires.slice(1, 1 + system.publicInputs).map(String);
  return groth16.verify(await exportedKey(BOX), signals, proof);
}

const none = cells.map(() => 0);

describe("an honest witness", () => {
  it("verifies through the same path, for any givens", async () => {
    for (const clues of [none, givensOf(cells)]) {
      const wires = wiresOf(inputs(cells, clues));
      expect(solver.failing(wires)).toEqual([]);
      expect(await verifies(wires)).toBe(true);
    }
  });
});

describe("a witness that breaks one rule gives a proof that does not verify", () => {
  async function refused(wires: readonly bigint[]) {
    expect(solver.failing(wires).length, "the witness breaks a constraint").toBeGreaterThan(0);
    expect(await verifies(wires)).toBe(false);
  }

  it("range: a cell outside 1 to n", async () => {
    for (const value of [0, N + 1, 255]) {
      const grid = [...cells];
      grid[0] = value;
      await refused(wiresOf(inputs(grid, none)));
    }
  });

  // Two cells that see each other in exactly one way, and a grid in which that pair is equal.
  const kind = (i: number, j: number) => {
    const [ri, ci, rj, cj] = [Math.floor(i / N), i % N, Math.floor(j / N), j % N];
    const [row, column] = [ri === rj, ci === cj];
    const box =
      Math.floor(ri / BOX) === Math.floor(rj / BOX) &&
      Math.floor(ci / BOX) === Math.floor(cj / BOX);
    return { row, column, box };
  };
  const only = (way: "row" | "column" | "box") => {
    for (let i = 0; i < N * N; i++) {
      for (let j = i + 1; j < N * N; j++) {
        const k = kind(i, j);
        if (sees(BOX, i, j) && k[way] && [k.row, k.column, k.box].filter(Boolean).length === 1) {
          // The grid is valid but for cell j, which takes the value of cell i; whatever else
          // follows from it is broken as well.
          const grid = [...cells];
          grid[j] = grid[i] as number;
          return { i, j, grid };
        }
      }
    }
    throw new Error(`no pair that sees each other only in a ${way}`);
  };
  for (const way of ["row", "column", "box"] as const) {
    it(`${way}: two cells that see each other in a ${way} only are equal`, async () => {
      const { i, j, grid } = only(way);
      expect(grid[i]).toBe(grid[j]);
      await refused(wiresOf(inputs(grid, none)));
    });
  }

  it("given: a clue that is neither 0 nor its cell, the public givens following the clues", async () => {
    const clues = [...none];
    clues[1] = ((cells[1] as number) % N) + 1;
    await refused(wiresOf(inputs(cells, clues)));
  });

  it("packing: the public givens differ from the clues", async () => {
    const clues = givensOf(cells);
    const s = inputs(cells, clues);
    s.givens[0] = ((s.givens[0] as bigint) + 1n) % PRIME;
    await refused(wiresOf(s));
    // And the clues of a puzzle that has none, against the public givens of one that has.
    const other = inputs(cells, none);
    other.givens = pack(clues);
    await refused(wiresOf(other));
  });

  it("square: the row that squares a public input holds a wrong value", async () => {
    // Every public input has a row of its own: wire * wire = a wire that nothing else uses.
    for (let wire = 1; wire <= system.publicInputs; wire++) {
      const row = system.constraints.find(
        ({ a, b, c }) =>
          a.length === 1 &&
          b.length === 1 &&
          c.length === 1 &&
          a[0]?.[0] === wire &&
          b[0]?.[0] === wire &&
          c[0]?.[0] !== wire,
      );
      if (row === undefined) throw new Error(`no squaring row for public input ${wire}`);
      const squared = (row.c[0] as readonly [number, bigint])[0];
      const wires = wiresOf(inputs(cells, givensOf(cells)));
      wires[squared] = ((wires[squared] as bigint) + 1n) % PRIME;
      await refused(wires);
    }
  });
});
