/**
 * What a 16x16 generation reports when its repair search cannot finish or
 * keeps finding a second solution (spec 8: the puzzle says when uniqueness is
 * not proved). With a real solver the repair always succeeds in practice, so
 * the search is replaced to force each outcome.
 */

import { describe, expect, it, vi } from "vitest";

const control = vi.hoisted(() => ({ mode: "real" as "real" | "gave-up" | "two" }));

vi.mock("../../src/sudoku/solver.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/sudoku/solver.ts")>();
  return {
    ...real,
    findSolutions: (
      ...args: Parameters<typeof real.findSolutions>
    ): ReturnType<typeof real.findSolutions> => {
      if (control.mode === "gave-up") return { solutions: [], gaveUp: "time-limit", nodes: 0 };
      if (control.mode === "two") {
        const a = new Uint8Array(256).fill(1);
        const b = new Uint8Array(256).fill(2);
        return { solutions: [a, b], gaveUp: null, nodes: 0 };
      }
      return real.findSolutions(...args);
    },
  };
});

const { generatePuzzle } = await import("../../src/sudoku/index.ts");

describe("16x16 generation out of budget reports what it did not prove", () => {
  it("a repair search that gives up reports unknown, and unique is false", () => {
    control.mode = "gave-up";
    const puzzle = generatePuzzle({ boxSide: 4, difficulty: "hard", seed: "g", budgetMs: 1 });
    expect(puzzle.uniqueness).toBe("unknown");
    expect(puzzle.unique).toBe(false);
  }, 60_000);

  it("a repair that always finds a second solution reports multiple, and unique is false", () => {
    control.mode = "two";
    const puzzle = generatePuzzle({ boxSide: 4, difficulty: "hard", seed: "m", budgetMs: 1 });
    expect(puzzle.uniqueness).toBe("multiple");
    expect(puzzle.unique).toBe(false);
  }, 60_000);

  it("a repair that finishes reports proved", () => {
    control.mode = "real";
    const puzzle = generatePuzzle({ boxSide: 4, difficulty: "hard", seed: "p", budgetMs: 1 });
    expect(puzzle.uniqueness).toBe("proved");
    expect(puzzle.unique).toBe(true);
  }, 60_000);
});
