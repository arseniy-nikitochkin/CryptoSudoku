import { describe, expect, it } from "vitest";
import { checkGivens, checkSolution, findConflicts } from "../../src/sudoku/index.ts";
import {
  cellsOf,
  fromDigits,
  n,
  PUZZLE_9,
  SIDES,
  SOLUTION_9,
  solved,
  subset,
} from "../helpers/boards.ts";

describe("checkGivens (spec 5.5, errors of 5.7)", () => {
  for (const box of SIDES) {
    const side = n(box);
    const total = cellsOf(box);

    describe(`${side}x${side}`, () => {
      it("accepts an empty board", () => {
        expect(checkGivens(box, new Uint8Array(total))).toEqual({ ok: true });
      });

      it("accepts solved boards and subsets of them", () => {
        for (let seed = 0; seed < 8; seed++) {
          const board = solved(box, seed);
          expect(checkGivens(box, board).ok).toBe(true);
          for (const keep of [0.2, 0.5, 0.8]) {
            expect(checkGivens(box, subset(board, keep, seed * 7 + 1)).ok).toBe(true);
          }
        }
      });

      it("accepts the same value in cells that share no unit", () => {
        const cells = new Uint8Array(total);
        // Cell 0 and the last cell share no row, column or box.
        cells[0] = 1;
        cells[total - 1] = 1;
        expect(checkGivens(box, cells).ok).toBe(true);
      });

      it("rejects a repeat in a row only, with InvalidGivens", () => {
        const cells = new Uint8Array(total);
        // Same row, different columns and (for side >= box) different boxes.
        cells[0] = 1;
        cells[side - 1] = 1;
        const result = checkGivens(box, cells);
        expect(result).toMatchObject({
          ok: false,
          error: "InvalidGivens",
          reason: "repeat",
          unit: { kind: "row", index: 0 },
          value: 1,
          cell: side - 1,
          firstCell: 0,
        });
      });

      it("rejects a repeat in a column only", () => {
        const cells = new Uint8Array(total);
        cells[0] = 2;
        cells[(side - 1) * side] = 2;
        const result = checkGivens(box, cells);
        expect(result).toMatchObject({
          ok: false,
          error: "InvalidGivens",
          reason: "repeat",
          unit: { kind: "column", index: 0 },
          value: 2,
        });
      });

      it("rejects a repeat in a box only", () => {
        const cells = new Uint8Array(total);
        // (0,0) and (1,1): same box, different row and column.
        cells[0] = 1;
        cells[side + 1] = 1;
        const result = checkGivens(box, cells);
        expect(result).toMatchObject({
          ok: false,
          error: "InvalidGivens",
          reason: "repeat",
          unit: { kind: "box", index: 0 },
        });
      });

      it("rejects a value above n and accepts n", () => {
        const high = new Uint8Array(total);
        high[3] = side + 1;
        expect(checkGivens(box, high)).toMatchObject({
          ok: false,
          error: "InvalidGivens",
          reason: "out-of-range",
          cell: 3,
          value: side + 1,
        });
        const edge = new Uint8Array(total);
        edge[3] = side;
        expect(checkGivens(box, edge).ok).toBe(true);
        const way = new Uint8Array(total);
        way[0] = 255;
        expect(checkGivens(box, way)).toMatchObject({ error: "InvalidGivens" });
      });

      it("rejects wrong lengths with InvalidBoard: one short, one long, empty", () => {
        for (const len of [total - 1, total + 1, 0, total * 2]) {
          expect(checkGivens(box, new Uint8Array(len))).toMatchObject({
            ok: false,
            error: "InvalidBoard",
            reason: "length",
            expected: total,
            actual: len,
          });
        }
      });
    });
  }

  it("rejects unsupported box sides with InvalidBoard", () => {
    for (const box of [0, 1, 5, 6, 255, -1, 2.5]) {
      expect(checkGivens(box, new Uint8Array(16))).toMatchObject({
        ok: false,
        error: "InvalidBoard",
        reason: "box-side",
      });
    }
  });

  it("InvalidBoard takes precedence over a bad value", () => {
    const cells = new Uint8Array(15);
    cells[0] = 200;
    expect(checkGivens(2, cells)).toMatchObject({ error: "InvalidBoard" });
  });

  it("accepts a known 9x9 puzzle", () => {
    expect(checkGivens(3, fromDigits(PUZZLE_9)).ok).toBe(true);
  });
});

describe("checkSolution (spec 5.5, errors of 5.7)", () => {
  for (const box of SIDES) {
    const side = n(box);
    const total = cellsOf(box);

    describe(`${side}x${side}`, () => {
      it("accepts valid solutions against no, some and all givens", () => {
        for (let seed = 0; seed < 8; seed++) {
          const board = solved(box, seed);
          expect(checkSolution(box, new Uint8Array(total), board)).toEqual({ ok: true });
          expect(checkSolution(box, board, board).ok).toBe(true);
          for (const keep of [0.25, 0.6]) {
            expect(checkSolution(box, subset(board, keep, seed + 31), board).ok).toBe(true);
          }
        }
      });

      it("rejects any single-cell change of a valid solution", () => {
        const board = solved(box, 5);
        const empty = new Uint8Array(total);
        // Every cell for 4x4 and 9x9; a stride for 16x16 to keep the suite fast.
        const stride = box === 4 ? 3 : 1;
        for (let index = 0; index < total; index += stride) {
          for (let value = 1; value <= side; value++) {
            if (value === board[index]) continue;
            const changed = board.slice();
            changed[index] = value;
            expect(checkSolution(box, empty, changed)).toMatchObject({
              ok: false,
              error: "InvalidSolution",
              reason: "repeat",
            });
          }
        }
      });

      it("rejects an empty cell with InvalidSolution", () => {
        const board = solved(box, 2);
        board[total - 1] = 0;
        expect(checkSolution(box, new Uint8Array(total), board)).toMatchObject({
          ok: false,
          error: "InvalidSolution",
          reason: "empty",
          cell: total - 1,
        });
      });

      it("rejects a value above n", () => {
        const board = solved(box, 2);
        board[0] = side + 1;
        expect(checkSolution(box, new Uint8Array(total), board)).toMatchObject({
          ok: false,
          error: "InvalidSolution",
          reason: "out-of-range",
          cell: 0,
        });
      });

      it("rejects a solution that changes a given", () => {
        const board = solved(box, 3);
        const givens = new Uint8Array(total);
        givens[7] = board[7] as number;
        let seed = 100;
        let clash = solved(box, seed);
        while (clash[7] === board[7]) clash = solved(box, ++seed);
        expect(checkSolution(box, givens, clash)).toMatchObject({
          ok: false,
          error: "InvalidSolution",
          reason: "given-mismatch",
          cell: 7,
          given: board[7],
          value: clash[7],
        });
        expect(checkSolution(box, givens, board).ok).toBe(true);
      });

      it("rejects wrong solution lengths with InvalidSolution", () => {
        const board = solved(box, 4);
        const empty = new Uint8Array(total);
        for (const len of [total - 1, total + 1, 0]) {
          expect(checkSolution(box, empty, new Uint8Array(len))).toMatchObject({
            ok: false,
            error: "InvalidSolution",
            reason: "length",
            expected: total,
            actual: len,
          });
        }
        expect(checkSolution(box, empty, board).ok).toBe(true);
      });

      it("rejects givens of the wrong length with InvalidBoard", () => {
        const board = solved(box, 4);
        expect(checkSolution(box, new Uint8Array(total - 1), board)).toMatchObject({
          ok: false,
          error: "InvalidBoard",
          reason: "length",
        });
        expect(checkSolution(box, new Uint8Array(total + 1), board)).toMatchObject({
          error: "InvalidBoard",
        });
      });

      it("rejects a row repeat that is also valid elsewhere (rows only)", () => {
        // Swap two cells of one row across boxes: rows still fine, columns break.
        const board = solved(box, 6);
        const swapped = board.slice();
        [swapped[0], swapped[side - 1]] = [board[side - 1] as number, board[0] as number];
        expect(checkSolution(box, new Uint8Array(total), swapped)).toMatchObject({
          ok: false,
          error: "InvalidSolution",
        });
      });
    });
  }

  it("rejects unsupported box sides with InvalidBoard", () => {
    for (const box of [0, 1, 5, 255]) {
      expect(checkSolution(box, new Uint8Array(16), new Uint8Array(16))).toMatchObject({
        ok: false,
        error: "InvalidBoard",
        reason: "box-side",
      });
    }
  });

  it("accepts the known 9x9 solution for its puzzle and rejects it for another", () => {
    expect(checkSolution(3, fromDigits(PUZZLE_9), fromDigits(SOLUTION_9)).ok).toBe(true);
    const wrongGivens = fromDigits(PUZZLE_9);
    wrongGivens[0] = 4;
    expect(checkSolution(3, wrongGivens, fromDigits(SOLUTION_9))).toMatchObject({
      error: "InvalidSolution",
      reason: "given-mismatch",
      cell: 0,
    });
  });

  it("a repeat that exists only in a box is caught (rows and columns hold 1..n)", () => {
    // Build a Latin square that is not a sudoku: cyclic shifts by one per row.
    for (const box of SIDES) {
      const side = n(box);
      const latin = new Uint8Array(side * side);
      for (let r = 0; r < side; r++)
        for (let c = 0; c < side; c++) latin[r * side + c] = ((r + c) % side) + 1;
      const result = checkSolution(box, new Uint8Array(side * side), latin);
      expect(result).toMatchObject({ ok: false, error: "InvalidSolution", reason: "repeat" });
      if (!result.ok && result.reason === "repeat") expect(result.unit.kind).toBe("box");
    }
  });
});

describe("findConflicts", () => {
  it("marks both cells of a repeat", () => {
    const cells = new Uint8Array(81);
    cells[0] = 5;
    cells[8] = 5;
    expect([...findConflicts(3, cells)].sort((a, b) => a - b)).toEqual([0, 8]);
    expect(findConflicts(3, new Uint8Array(81)).size).toBe(0);
  });
});
