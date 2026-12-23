import { describe, expect, it } from "vitest";
import {
  checkGivens,
  checkSolution,
  checkUniqueness,
  countSolutions,
  DEFAULT_SOLVE_TIME_LIMIT_MS,
  findSolutions,
  solve,
} from "../../src/sudoku/index.ts";
import { fromDigits, PUZZLE_9, SIDES, SOLUTION_9, solved, subset } from "../helpers/boards.ts";

describe("solve", () => {
  it("the default time limit is 10 s (spec 8)", () => {
    expect(DEFAULT_SOLVE_TIME_LIMIT_MS).toBe(10_000);
  });

  it("solves the known 9x9 puzzle to its known solution", () => {
    const result = solve(3, fromDigits(PUZZLE_9));
    expect(result.status).toBe("solved");
    if (result.status === "solved") {
      expect([...result.solution].join("")).toBe(SOLUTION_9);
      expect(checkSolution(3, fromDigits(PUZZLE_9), result.solution).ok).toBe(true);
    }
  });

  for (const box of SIDES) {
    it(`a solution it returns passes checkSolution (box side ${box})`, () => {
      for (let seed = 1; seed <= 3; seed++) {
        const full = solved(box, seed);
        const givens = subset(full, box === 4 ? 0.7 : 0.45, seed);
        const result = solve(box, givens, { timeLimitMs: 5_000 });
        expect(result.status).toBe("solved");
        if (result.status === "solved") {
          expect(checkSolution(box, givens, result.solution)).toEqual({ ok: true });
        }
      }
    });
  }

  it("solves an empty board of every size", () => {
    for (const box of SIDES) {
      const result = solve(box, new Uint8Array(box ** 4), { timeLimitMs: 5_000 });
      expect(result.status).toBe("solved");
      if (result.status === "solved")
        expect(checkSolution(box, new Uint8Array(box ** 4), result.solution).ok).toBe(true);
    }
  });

  it("returns the board itself when it is already complete", () => {
    const full = solved(3, 11);
    const result = solve(3, full);
    expect(result.status).toBe("solved");
    if (result.status === "solved") expect([...result.solution]).toEqual([...full]);
  });

  it("reports no-solution only when the search finished: valid givens, no completion", () => {
    // Row 0 holds 1..8 and the ninth cell of the row sees a 9 in its column: no candidate left.
    const cells = new Uint8Array(81);
    for (let c = 0; c < 8; c++) cells[c] = c + 1;
    cells[8 + 9] = 9; // (1,8) holds 9: cell (0,8) needs 9 by its row, but its column has 9.
    expect(checkGivens(3, cells).ok).toBe(true);
    const result = solve(3, cells);
    expect(result.status).toBe("no-solution");
  });

  it("reports invalid-givens with the check's verdict and does not search", () => {
    const repeat = new Uint8Array(16);
    repeat[0] = 1;
    repeat[1] = 1;
    const result = solve(2, repeat);
    expect(result.status).toBe("invalid-givens");
    if (result.status === "invalid-givens") {
      expect(result.check).toMatchObject({ ok: false, error: "InvalidGivens", reason: "repeat" });
    }
    const length = solve(2, new Uint8Array(15));
    expect(length).toMatchObject({ status: "invalid-givens", check: { error: "InvalidBoard" } });
  });

  it("gives up, not no-solution, when the node limit is reached", () => {
    const result = solve(4, new Uint8Array(256), { maxNodes: 1 });
    expect(result).toMatchObject({ status: "gave-up", reason: "node-limit" });
    const hard = solve(3, new Uint8Array(81), { maxNodes: 1 });
    expect(hard.status === "gave-up" || hard.status === "solved").toBe(true);
  });

  it("gives up with time-limit when the time limit is zero on a board that needs search", () => {
    const result = solve(4, new Uint8Array(256), { timeLimitMs: 0 });
    expect(result).toMatchObject({ status: "gave-up", reason: "time-limit" });
  });
});

describe("countSolutions and uniqueness", () => {
  it("counts exactly one for the known puzzle", () => {
    expect(countSolutions(3, fromDigits(PUZZLE_9), 2)).toMatchObject({ count: 1, gaveUp: null });
    expect(checkUniqueness(3, fromDigits(PUZZLE_9))).toBe("unique");
  });

  it("counts the four solutions of an empty-ish 4x4 up to the limit", () => {
    const empty = new Uint8Array(16);
    expect(countSolutions(2, empty, 2)).toMatchObject({ count: 2, limit: 2 });
    expect(checkUniqueness(2, empty)).toBe("multiple");
    // A 4x4 has 288 solutions in total.
    expect(countSolutions(2, empty, 1_000).count).toBe(288);
  });

  it("is none for a board without solution and 0 for invalid givens", () => {
    const cells = new Uint8Array(81);
    for (let c = 0; c < 8; c++) cells[c] = c + 1;
    cells[17] = 9;
    expect(checkUniqueness(3, cells)).toBe("none");
    const bad = new Uint8Array(16);
    bad[0] = 1;
    bad[1] = 1;
    expect(countSolutions(2, bad).count).toBe(0);
  });

  it("is unknown when the search gives up before two solutions", () => {
    expect(checkUniqueness(4, new Uint8Array(256), { maxNodes: 1 })).toBe("unknown");
  });

  it("throws RangeError on a wrong cell count", () => {
    expect(() => countSolutions(2, new Uint8Array(15))).toThrow(RangeError);
  });

  it("findSolutions returns distinct valid solutions", () => {
    const { solutions } = findSolutions(2, new Uint8Array(16), 5);
    expect(solutions).toHaveLength(5);
    expect(new Set(solutions.map((s) => [...s].join(""))).size).toBe(5);
    for (const s of solutions) expect(checkSolution(2, new Uint8Array(16), s).ok).toBe(true);
  });
});
