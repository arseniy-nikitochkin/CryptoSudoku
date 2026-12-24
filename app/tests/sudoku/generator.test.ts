import { describe, expect, it } from "vitest";
import {
  type BoxSide,
  checkGivens,
  checkSolution,
  countSolutions,
  DIFFICULTIES,
  generatePuzzle,
} from "../../src/sudoku/index.ts";
import { isValidSolution, n, SIDES } from "../helpers/boards.ts";

const SEEDS = ["alpha", 7];

describe("generatePuzzle", () => {
  for (const box of SIDES) {
    for (const difficulty of DIFFICULTIES) {
      for (const seed of box === 4 ? SEEDS.slice(0, 1) : SEEDS) {
        it(`${n(box)}x${n(box)} ${difficulty}, seed ${seed}: givens and solution pass 5.5`, () => {
          const puzzle = generatePuzzle({ boxSide: box as BoxSide, difficulty, seed });
          expect(puzzle.boxSide).toBe(box);
          expect(puzzle.givens).toHaveLength(box ** 4);
          expect(puzzle.solution).toHaveLength(box ** 4);
          expect(checkGivens(box, puzzle.givens)).toEqual({ ok: true });
          expect(checkSolution(box, puzzle.givens, puzzle.solution)).toEqual({ ok: true });
          expect(isValidSolution(box, puzzle.solution)).toBe(true);
          expect(puzzle.givens.filter((v) => v !== 0).length).toBe(puzzle.givensCount);
          // Every filled given equals the solution.
          puzzle.givens.forEach((v, i) => {
            if (v !== 0) expect(puzzle.solution[i]).toBe(v);
          });
          if (box !== 4) {
            expect(puzzle.uniqueness).toBe("proved");
            expect(puzzle.unique).toBe(true);
            expect(countSolutions(box, puzzle.givens, 2, { timeLimitMs: 20_000 })).toMatchObject({
              count: 1,
              gaveUp: null,
            });
          } else {
            expect(["proved", "multiple", "unknown"]).toContain(puzzle.uniqueness);
            expect(puzzle.unique).toBe(puzzle.uniqueness === "proved");
            // A "proved" report is checked by an independent count, not taken on trust.
            if (puzzle.uniqueness === "proved")
              expect(countSolutions(4, puzzle.givens, 2, { timeLimitMs: 60_000 })).toMatchObject({
                count: 1,
                gaveUp: null,
              });
          }
        });
      }
    }
  }

  it("the same seed gives the same 4x4 and 9x9 puzzle; another seed another one", () => {
    for (const box of [2, 3] as const) {
      const a = generatePuzzle({ boxSide: box, difficulty: "medium", seed: "same" });
      const b = generatePuzzle({ boxSide: box, difficulty: "medium", seed: "same" });
      const c = generatePuzzle({ boxSide: box, difficulty: "medium", seed: "other" });
      expect([...a.givens]).toEqual([...b.givens]);
      expect([...a.solution]).toEqual([...b.solution]);
      expect([...c.solution]).not.toEqual([...a.solution]);
    }
  });

  it("a 16x16 that did not prove uniqueness says so (spec 8)", () => {
    const puzzle = generatePuzzle({ boxSide: 4, difficulty: "hard", seed: "u", budgetMs: 200 });
    expect(puzzle.unique).toBe(puzzle.uniqueness === "proved");
    expect(checkSolution(4, puzzle.givens, puzzle.solution).ok).toBe(true);
    if (puzzle.uniqueness === "proved")
      expect(countSolutions(4, puzzle.givens, 2, { timeLimitMs: 60_000 })).toMatchObject({
        count: 1,
        gaveUp: null,
      });
  }, 120_000);

  it("harder presets leave fewer givens on 9x9", () => {
    const counts = DIFFICULTIES.map(
      (d) => generatePuzzle({ boxSide: 3, difficulty: d, seed: "levels" }).givensCount,
    );
    expect(counts[0]).toBeGreaterThanOrEqual(counts[1] as number);
    expect(counts[1]).toBeGreaterThanOrEqual(counts[2] as number);
  });
});
