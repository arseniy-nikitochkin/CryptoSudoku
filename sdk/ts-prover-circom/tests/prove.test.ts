/**
 * The prover of scheme 3 (spec 15.3, 15.15): the witness program refuses a wrong
 * solution, an honest proof verifies with snarkjs under the committed key, and a
 * proof holds only for its wallet and its givens.
 */

import { groth16 } from "snarkjs";
import { afterAll, describe, expect, it } from "vitest";
import { prove } from "../src/engine.ts";
import { circomGroth16 } from "../src/index.ts";
import {
  BOX_SIDES,
  type Box,
  givensOf,
  NAMES,
  pack,
  solution,
  walletBytes,
} from "./support/board.ts";
import { closeCurve, exportedKey } from "./support/keys.ts";
import { g1FromCompressed, g2FromCompressed } from "./support/zcash.ts";

afterAll(closeCurve);

const statement = (box: Box, seed = 3) => {
  const cells = solution(box);
  return {
    boxSide: box,
    givens: Uint8Array.from(givensOf(cells)),
    solution: Uint8Array.from(cells),
    wallet: Uint8Array.from(walletBytes(seed)),
  };
};

/** snarkjs's verifier on the program's bytes of a proof. */
async function holds(
  box: Box,
  proof: Uint8Array,
  wallet: readonly number[],
  givens: readonly number[],
) {
  const key = await exportedKey(box);
  const signals = [...pack(wallet), ...pack(givens)].map(String);
  const form = {
    pi_a: g1FromCompressed(proof.subarray(0, 48)),
    pi_b: g2FromCompressed(proof.subarray(48, 144)),
    pi_c: g1FromCompressed(proof.subarray(144)),
  };
  return groth16.verify(key, signals, form);
}

describe("the prover", () => {
  it("is scheme 3 for the three board sizes and no other", () => {
    const prover = circomGroth16();
    expect(prover.scheme).toBe(3);
    expect([2, 3, 4].map((box) => prover.supports(box as Box))).toEqual([true, true, true]);
    expect([1, 5].map((box) => prover.supports(box as Box))).toEqual([false, false]);
  });
});

describe.each(BOX_SIDES)("the proof for box side %i", (box: Box) => {
  const names = NAMES[box];

  it(`is 192 bytes, compressed, and verifies for its wallet and givens (${names})`, async () => {
    const s = statement(box);
    const proof = await prove(s);
    expect(proof.length).toBe(192);
    for (const at of [0, 48, 144]) {
      const flags = (proof[at] as number) & 0xe0;
      expect(flags & 0x80, `compressed flag at ${at}`).toBe(0x80);
      expect(flags & 0x40, `infinity flag at ${at}`).toBe(0);
    }
    expect(await holds(box, proof, [...s.wallet], [...s.givens])).toBe(true);
  });

  it("fails for another wallet and for other givens, in the bytes at the ends of every chunk", async () => {
    const s = statement(box);
    const proof = await prove(s);
    const wallet = [...s.wallet];
    const givens = [...s.givens];
    const walletBytes = box === 2 ? wallet.map((_, i) => i) : [0, 1, 30, 31];
    const givenBytes = (
      box === 2 ? givens.map((_, i) => i) : [0, 1, 30, 31, 61, 62, 63, givens.length - 1]
    ).filter((i) => i < givens.length);
    for (const i of walletBytes) {
      const other = [...wallet];
      other[i] = (other[i] as number) ^ 1;
      expect(await holds(box, proof, other, givens), `wallet byte ${i}`).toBe(false);
    }
    for (const i of givenBytes) {
      const other = [...givens];
      other[i] = (other[i] as number) ^ 1;
      expect(await holds(box, proof, wallet, other), `given ${i}`).toBe(false);
    }
  });

  it("is another proof each time", async () => {
    const s = statement(box);
    const [a, b] = [await prove(s), await prove(s)];
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });
});

describe("a wrong solution", () => {
  interface Board {
    cells: number[];
    givens: number[];
  }
  const refuse = async (box: Box, what: string, change: (board: Board) => void) => {
    const s = statement(box);
    const board = { cells: [...s.solution], givens: [...s.givens] };
    change(board);
    const error = await prove({
      ...s,
      solution: Uint8Array.from(board.cells),
      givens: Uint8Array.from(board.givens),
    }).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(error, `${what}: a proof was made`).not.toBeNull();
    expect(error?.message, what).toBe(
      "The solution does not solve this puzzle, or the proof failed.",
    );
    // The witness program's assertion, not a failure of loading or of the proof.
    expect(String((error?.cause as Error | undefined)?.message), what).toContain("Assert Failed");
  };

  /** Puts a value in a cell that is not a given. */
  const put = (index: number, value: number | ((board: Board) => number)) => (board: Board) => {
    board.cells[index] = typeof value === "function" ? value(board) : value;
    board.givens[index] = 0;
  };

  it.each([2, 3] as const)("is refused by the witness program for box side %i", async (box) => {
    const n = box * box;
    await refuse(
      box,
      "a repeat in a row",
      put(1, (b) => b.cells[2] as number),
    );
    await refuse(
      box,
      "a repeat in a column",
      put(n + 1, (b) => b.cells[1] as number),
    );
    // Cells 0 and n + 1 share a box and neither a row nor a column.
    await refuse(
      box,
      "a repeat in a box",
      put(n + 1, (b) => b.cells[0] as number),
    );
    await refuse(box, "a cell of 0", put(1, 0));
    await refuse(box, "a cell of n + 1", put(1, n + 1));
    await refuse(box, "a cell of 255", put(1, 255));
    await refuse(box, "a given that the solution does not keep", (b) => {
      b.givens[0] = ((b.cells[0] as number) % n) + 1;
    });
  });

  it("is refused for box side 4 as well", async () => {
    await refuse(
      4,
      "a repeat in a box",
      put(17, (b) => b.cells[0] as number),
    );
    await refuse(4, "a cell of 17", put(1, 17));
  });
});
