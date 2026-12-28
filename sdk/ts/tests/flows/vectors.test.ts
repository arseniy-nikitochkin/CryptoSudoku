// The board checks and the commitment against the shared vectors of
// crates/sudoku-core/tests/vectors.json, every vector, and Board.parse / format.

import { readFileSync } from "node:fs";
import type { Address } from "@solana/kit";
import { describe, expect, test } from "vitest";
import { deriveBounty } from "../../src/accounts.ts";
import type { BoxSide } from "../../src/board.ts";
import { assertValidSolution } from "../../src/board.ts";
import { toHex } from "../../src/bytes.ts";
import { Board, computeCommitment, InvalidBoardError } from "../../src/index.ts";

const path = new URL("../../../../crates/sudoku-core/tests/vectors.json", import.meta.url).pathname;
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

describe("givens checks (spec 5.5, 5.3)", () => {
  for (const v of vectors.givens_checks) {
    test(v.name, () => {
      const cells = Uint8Array.from(v.cells);
      const run = () => Board.fromCells(cells, v.box_side as BoxSide);
      if (v.expected === "valid") {
        const board = run();
        expect(board.cells).toEqual(cells);
        expect(board.boxSide).toBe(v.box_side);
        // The explicit check agrees, and so does inference from the cell count.
        expect(() => board.checkGivens()).not.toThrow();
        expect(Board.fromCells(cells).boxSide).toBe(v.box_side);
      } else {
        // InvalidBoard (size) and InvalidGivens (values, repeats) both surface as InvalidBoardError.
        expect(run).toThrow(InvalidBoardError);
        if (v.expected === "InvalidGivens") {
          expect(run).toThrow(
            expect.objectContaining({ reason: expect.stringMatching(/out-of-range|repeat/) }),
          );
        } else {
          expect(run).toThrow(
            expect.objectContaining({ reason: expect.stringMatching(/length|size/) }),
          );
        }
      }
    });
  }
});

describe("solution checks (spec 5.5)", () => {
  for (const v of vectors.solution_checks) {
    test(v.name, () => {
      const run = () =>
        assertValidSolution(
          v.box_side as BoxSide,
          Uint8Array.from(v.givens),
          Uint8Array.from(v.solution),
        );
      if (v.expected === "valid") {
        expect(run).not.toThrow();
        const board = Board.fromCells(Uint8Array.from(v.givens), v.box_side as BoxSide);
        expect(board.isSolution(Uint8Array.from(v.solution))).toBe(true);
      } else {
        expect(run).toThrow(InvalidBoardError);
        if ([2, 3, 4].includes(v.box_side) && v.givens.length === v.solution.length) {
          let board: Board | null = null;
          try {
            board = Board.fromCells(Uint8Array.from(v.givens), v.box_side as BoxSide);
          } catch {
            board = null;
          }
          if (board) expect(board.isSolution(Uint8Array.from(v.solution))).toBe(false);
        }
      }
    });
  }
});

describe("commitment (spec 5.5)", () => {
  for (const v of vectors.commitments) {
    test(v.name, async () => {
      const digest = await computeCommitment(
        v.bounty as Address,
        v.solver as Address,
        Uint8Array.from(v.solution),
      );
      expect(toHex(digest)).toBe(v.digest);
      if (
        v.bounty_creator !== undefined &&
        v.bounty_id !== undefined &&
        v.program_id !== undefined
      ) {
        // The bounty address of the vector is the PDA of ["bounty", creator, id] under its program id.
        const derived = await deriveBounty(
          v.bounty_creator as Address,
          BigInt(v.bounty_id),
          v.program_id as Address,
        );
        expect(derived.address).toBe(v.bounty);
      }
    });
  }
});

describe("Board.parse and format", () => {
  const sizes: [BoxSide, number][] = [
    [2, 16],
    [3, 81],
    [4, 256],
  ];
  for (const [boxSide, count] of sizes) {
    test(`${boxSide * boxSide}x${boxSide * boxSide}: every format reads back to the same cells`, () => {
      const n = boxSide * boxSide;
      const cells = Uint8Array.from(
        { length: count },
        (_, i) => (i * 7 + Math.floor(i / n)) % (n + 1),
      );
      const board = Board.parse(Array.from(cells).join(","));
      expect(board.boxSide).toBe(boxSide);
      expect(board.cells).toEqual(cells);
      for (const style of ["compact", "grid", "tokens"] as const) {
        const text = board.format(style);
        const back = Board.parse(text);
        expect(back.boxSide).toBe(boxSide);
        expect(back.cells).toEqual(cells);
      }
      expect(board.format("compact")).toHaveLength(count);
      expect(board.format("tokens").split(",")).toHaveLength(count);
      // A grid has a line per row plus a separator line between box rows.
      expect(board.format("grid").split("\n")).toHaveLength(n + (boxSide - 1));
    });
  }

  test("compact text: . and 0 are empty, letters stand for 10 to 16", () => {
    const four = Board.parse("12.4 3412 2143 43.1");
    expect(Array.from(four.cells)).toEqual([1, 2, 0, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 0, 1]);
    expect(Board.parse("1234341221434321").format("compact")).toBe("1234341221434321");
    expect(Board.parse("12043412214304" + "21").cells[2]).toBe(0);
    const sixteen = Board.parse(`${"A".repeat(1)}G${".".repeat(254)}`);
    expect(sixteen.boxSide).toBe(4);
    expect(sixteen.cells[0]).toBe(10);
    expect(sixteen.cells[1]).toBe(16);
    expect(sixteen.format("compact").startsWith("AG.")).toBe(true);
  });

  test("the example of the spec reads as a 9x9 board", () => {
    const text = `53..7....6..195....98....6.8...6...34..8.3..17...2...6.6....28....419..5....8..79`;
    const board = Board.parse(text);
    expect(board.boxSide).toBe(3);
    expect(board.format("compact")).toBe(text);
    expect(() => board.checkGivens()).not.toThrow();
  });

  test("text that is not a board is refused", () => {
    expect(() => Board.parse("123")).toThrow(InvalidBoardError);
    expect(() => Board.parse("")).toThrow(InvalidBoardError);
    expect(() => Board.parse("12x4341221434321")).toThrow(InvalidBoardError);
    // A value above n in a 4x4 board.
    expect(() => Board.parse("5234341221434321")).toThrow(InvalidBoardError);
    expect(() => Board.parse(`${"1".repeat(82)}`)).toThrow(InvalidBoardError);
  });
});
