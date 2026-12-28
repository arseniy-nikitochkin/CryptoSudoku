/**
 * The board checks (spec 5.5, 5.3), the commitment (5.5) and the bounty address
 * (5.1) on the shared vectors, one file read by the Rust tests, the SDK's tests
 * and these: `crates/sudoku-core/tests/vectors.json`. The app's code and the
 * SDK's give the answer the vector holds, and so the same answer as each other.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Address } from "@solana/kit";
import { Board, computeCommitment as sdkCommitment } from "@sudoku-bounty/sdk";
import { describe, expect, it } from "vitest";
import { findBountyAddress } from "../../src/chain/addresses.ts";
import { computeCommitment, toHex } from "../../src/chain/commitment.ts";
import { checkGivens, checkSolution } from "../../src/sudoku/rules.ts";

// Vitest runs with the app as its root.
const path = resolve(process.cwd(), "../crates/sudoku-core/tests/vectors.json");
const vectors = JSON.parse(readFileSync(path, "utf8")) as {
  givens_checks: { name: string; box_side: number; cells: number[]; expected: string }[];
  solution_checks: {
    name: string;
    box_side: number;
    givens: number[];
    solution: number[];
    expected: "valid" | "invalid";
    error?: string;
  }[];
  commitments: {
    name: string;
    box_side: number;
    program_id?: string;
    bounty_creator?: string;
    bounty_id?: string;
    bounty: string;
    solver: string;
    solution: number[];
    digest: string;
  }[];
};

/** Whether the SDK accepts these givens, as a Board. */
function sdkAcceptsGivens(boxSide: number, cells: number[]): boolean {
  try {
    Board.fromCells(Uint8Array.from(cells), boxSide as 2 | 3 | 4);
    return true;
  } catch {
    return false;
  }
}

describe("shared vectors", () => {
  it("the file holds vectors of every kind", () => {
    expect(vectors.givens_checks.length).toBeGreaterThan(50);
    expect(vectors.solution_checks.length).toBeGreaterThan(50);
    expect(vectors.commitments.length).toBeGreaterThan(10);
  });

  describe("givens", () => {
    for (const v of vectors.givens_checks) {
      it(v.name, () => {
        const app = checkGivens(v.box_side, Uint8Array.from(v.cells));
        if (v.expected === "valid") expect(app).toEqual({ ok: true });
        else expect(app).toMatchObject({ ok: false, error: v.expected });
        expect(sdkAcceptsGivens(v.box_side, v.cells)).toBe(app.ok);
      });
    }
  });

  describe("solutions", () => {
    for (const v of vectors.solution_checks) {
      it(v.name, () => {
        const app = checkSolution(
          v.box_side,
          Uint8Array.from(v.givens),
          Uint8Array.from(v.solution),
        );
        expect(app.ok).toBe(v.expected === "valid");
        if (v.error !== undefined) expect(app).toMatchObject({ error: v.error });
        // The SDK agrees where it can build the board.
        if ([2, 3, 4].includes(v.box_side) && sdkAcceptsGivens(v.box_side, v.givens)) {
          const board = Board.fromCells(Uint8Array.from(v.givens), v.box_side as 2 | 3 | 4);
          expect(board.isSolution(Uint8Array.from(v.solution))).toBe(v.expected === "valid");
        }
      });
    }
  });

  describe("commitments and bounty addresses", () => {
    for (const v of vectors.commitments) {
      it(v.name, async () => {
        const solution = Uint8Array.from(v.solution);
        const app = await computeCommitment(v.bounty as Address, v.solver as Address, solution);
        const sdk = await sdkCommitment(v.bounty as Address, v.solver as Address, solution);
        expect(toHex(app)).toBe(v.digest);
        expect(toHex(sdk)).toBe(v.digest);
        if (v.bounty_creator && v.bounty_id && v.program_id) {
          const derived = await findBountyAddress(
            v.bounty_creator as Address,
            BigInt(v.bounty_id),
            v.program_id as Address,
          );
          expect(derived.address).toBe(v.bounty);
        }
      });
    }
  });
});
