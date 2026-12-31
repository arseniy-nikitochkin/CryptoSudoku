/**
 * The adversarial witnesses of spec 15.13 for the Circom circuit. The witness
 * program refuses to make a witness that breaks a rule, so these are set
 * directly in the committed constraint system (`circuits/circom/keys/*.r1cs`):
 * each breaks one instance of one rule and nothing else, and the system must be
 * unsatisfied. The reference (which cells see each other, a valid grid, the
 * packing of the givens) is written again in `support/board.ts`.
 */

import { describe, expect, it } from "vitest";
import {
  BOX_SIDES,
  type Box,
  givensOf,
  NAMES,
  pack,
  sees,
  solution,
  walletBytes,
} from "./support/board.ts";
import { readR1cs, Solver } from "./support/r1cs.ts";

const PRIME = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;

const systems = new Map<Box, { solver: Solver; system: ReturnType<typeof readR1cs> }>();
function load(box: Box) {
  let found = systems.get(box);
  if (found === undefined) {
    const system = readR1cs(
      new URL(`../../../circuits/circom/keys/${NAMES[box]}.r1cs`, import.meta.url),
    );
    found = { solver: new Solver(system), system };
    systems.set(box, found);
  }
  return found;
}

interface Statement {
  wallet: bigint[];
  givens: bigint[];
  cells: bigint[];
  clues: bigint[];
}

function statement(cells: readonly number[], clues: readonly number[]): Statement {
  return {
    wallet: pack(walletBytes()),
    givens: pack(clues),
    cells: cells.map(BigInt),
    clues: clues.map(BigInt),
  };
}

const repack = (s: Statement) => {
  s.givens = pack(s.clues);
};

const copy = (s: Statement): Statement => ({
  wallet: [...s.wallet],
  givens: [...s.givens],
  cells: [...s.cells],
  clues: [...s.clues],
});

/** The constraints the system does not hold for these inputs. */
function failing(box: Box, s: Statement): number[] {
  const { solver } = load(box);
  const wires = solver.witness([...s.wallet, ...s.givens, ...s.cells, ...s.clues]);
  return solver.failing(wires);
}

describe.each(BOX_SIDES)("the circuit for box side %i", (box) => {
  const cells = solution(box);
  const none = cells.map(() => 0);
  // Every cell of 4x4 and 9x9; every fifth cell of 16x16, where each witness is
  // 9,000 rows (the Go tests of the second scheme run all of them).
  const cellStride = box === 4 ? 5 : 1;

  it("is the committed system of spec 15.12 and 15.15", () => {
    const { system } = load(box);
    const want = { 2: [123, 1], 3: [1544, 3], 4: [9099, 9] }[box];
    const constant = (terms: readonly (readonly [number, bigint])[]) =>
      terms.every(([wire]) => wire === 0);
    const linear = system.constraints.filter((c) => constant(c.a) || constant(c.b)).length;
    expect([system.constraints.length - linear, linear]).toEqual(want);
    expect(system.prime).toBe(PRIME);
    expect(system.publicOutputs).toBe(0);
    // Spec 15.3: two inputs for the wallet, then the givens' chunks.
    expect(system.publicInputs).toBe({ 2: 3, 3: 5, 4: 11 }[box]);
    expect(system.privateInputs).toBe(2 * cells.length);
  });

  it("accepts an honest witness, whatever the givens", () => {
    const all = [...cells];
    for (const clues of [none, givensOf(cells), all]) {
      expect(failing(box, statement(cells, clues))).toEqual([]);
    }
  });

  it("gives every public input a row of its own that squares it", () => {
    const { system } = load(box);
    for (let wire = 1; wire <= system.publicInputs; wire++) {
      // The coefficients are stored scaled (Montgomery form), so only the wires are compared.
      const rows = system.constraints.filter(
        ({ a, b, c }) =>
          a.length === 1 &&
          b.length === 1 &&
          c.length === 1 &&
          a[0]?.[0] === wire &&
          b[0]?.[0] === wire &&
          c[0]?.[0] !== wire &&
          a[0][1] !== 0n &&
          b[0][1] !== 0n,
      );
      expect(rows.length, `public input ${wire}`).toBeGreaterThanOrEqual(1);
    }
  });

  it("refuses every cell outside 1 to n", () => {
    const n = box * box;
    const base = statement(cells, givensOf(cells));
    for (let k = 0; k < cells.length; k += cellStride) {
      for (const value of [0n, BigInt(n + 1), 255n, PRIME - 1n]) {
        const s = copy(base);
        s.cells[k] = value;
        s.clues[k] = 0n; // no given on this cell, so no other rule sees the change
        repack(s);
        expect(failing(box, s).length, `cell ${k} = ${value}`).toBeGreaterThan(0);
      }
    }
  });

  it("refuses a given that is neither 0 nor its cell, and one that is not a byte", () => {
    const n = box * box;
    const base = statement(cells, none);
    for (let k = 0; k < cells.length; k += cellStride) {
      for (const clue of [
        BigInt((cells[k] as number) % n) + 1n,
        BigInt((cells[k] as number) + 256),
      ]) {
        const s = copy(base);
        s.clues[k] = clue;
        repack(s); // the public inputs follow the clues: only this rule fails
        expect(failing(box, s).length, `cell ${k}, given ${clue}`).toBeGreaterThan(0);
      }
    }
  });

  it("binds every byte of the packed givens to the public input", () => {
    const base = statement(cells, givensOf(cells));
    expect(failing(box, base)).toEqual([]);
    for (let k = 0; k < cells.length; k += cellStride) {
      const [chunk, byte] = [Math.floor(k / 31), k % 31];
      for (const sign of [1n, -1n]) {
        const s = copy(base);
        s.givens[chunk] =
          ((((s.givens[chunk] as bigint) + sign * (1n << BigInt(8 * byte))) % PRIME) + PRIME) %
          PRIME;
        expect(failing(box, s).length, `chunk ${chunk}, byte ${byte}, ${sign}`).toBeGreaterThan(0);
      }
      // The public input stays and a clue changes to another valid value for its cell.
      const s = copy(base);
      s.clues[k] = (base.clues[k] as bigint) === 0n ? (base.cells[k] as bigint) : 0n;
      expect(
        failing(box, s).length,
        `a clue at cell ${k} that the public input lacks`,
      ).toBeGreaterThan(0);
    }
  });

  it("has one row for each pair of cells that see each other, and none for any other pair", () => {
    const rows = pairRows(box);
    const cellCount = cells.length;
    for (let i = 0; i < cellCount; i++) {
      for (let j = i + 1; j < cellCount; j++) {
        expect(rows.has(`${i},${j}`), `pair (${i}, ${j})`).toBe(sees(box, i, j));
      }
    }
  });

  it("breaks exactly the rows of the pairs that conflict", () => {
    // Every cell in 1 to n and no givens: nothing else can break. The rows that
    // a grid breaks are those of its conflicting pairs by the reference.
    const rows = pairRows(box);
    const total = cells.length;
    const stride = box === 4 ? 100 : 1;
    const check = (grid: readonly number[], what: string) => {
      const broken = new Set(failing(box, statement(grid, none)));
      const want = new Set<number>();
      for (let i = 0; i < total; i++) {
        for (let j = i + 1; j < total; j++) {
          if (grid[i] === grid[j] && sees(box, i, j)) want.add(rows.get(`${i},${j}`) as number);
        }
      }
      expect(
        [...broken].sort((x, y) => x - y),
        what,
      ).toEqual([...want].sort((x, y) => x - y));
    };
    for (let i = 0; i < total; i++) {
      for (let j = i + 1; j < total; j++) {
        if ((i * total + j) % stride !== 0) continue;
        const grid = [...cells];
        grid[i] = grid[j] as number; // the pair is equal, and whatever else follows from it
        check(grid, `cell ${i} set to cell ${j}`);
      }
    }
    let seed = box * 7919;
    const next = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    for (let round = 0; round < 40; round++) {
      const grid = [...cells];
      for (let k = 0; k <= next(6); k++) grid[next(total)] = 1 + next(box * box);
      check(grid, `a random grid, round ${round}`);
    }
  });
});

/** Maps "i,j" to the row that makes cells i and j differ: a factor that is the difference of those two cells. */
function pairRows(box: Box): Map<string, number> {
  const { system } = load(box);
  const base = 1 + system.publicInputs;
  const cellCount = box ** 4;
  const rows = new Map<string, number>();
  system.constraints.forEach(({ a, b }, index) => {
    for (const factor of [a, b]) {
      const found = factor
        .map(([wire]) => wire - base)
        .filter((cell) => cell >= 0 && cell < cellCount);
      if (factor.length !== 2 || found.length !== 2) continue;
      const key = `${Math.min(...found)},${Math.max(...found)}`;
      expect(rows.has(key), `two rows for pair ${key}`).toBe(false);
      rows.set(key, index);
    }
  });
  return rows;
}
