/**
 * Puzzle generation for the creator form (spec 8, "Board input"): a puzzle
 * whose givens pass the check of 5.5 and have exactly one solution; for 16x16
 * it says when uniqueness was not proved.
 *
 * Method: fill a random valid grid, then empty cells in symmetric pairs (cell
 * `i` with cell `n² - 1 - i`) in random order, then single cells, keeping a
 * removal only when the solver proves the puzzle still has exactly one
 * solution. A proof that takes too long counts as a failed removal, so the
 * cell stays. 4x4 and 9x9 stop at the budget with what they proved, so they
 * are always unique. 16x16, if the budget ends before the target, empties the
 * remaining cells down to the target without proof, then spends a short extra
 * time repairing: while a check finds two solutions, it fills back one cell
 * where they differ. `unique` is false when that does not end in a proof.
 *
 * Difficulty here only sets the target number of givens. The numbers are
 * this app's choice (provisional, not in the spec).
 */

import { type BoxSide, cellCount } from "./board.ts";
import { createRandom, randomSeed } from "./random.ts";
import { countSolutions, findSolutions, nowMs, randomSolvedGrid } from "./solver.ts";

/** The three presets of the creator form. */
export type Difficulty = "easy" | "medium" | "hard";

/** The presets in order of difficulty. */
export const DIFFICULTIES: readonly Difficulty[] = ["easy", "medium", "hard"];

/** Target number of givens per size and preset. Provisional: the app's choice, not the spec's. */
export const TARGET_GIVENS: Readonly<Record<BoxSide, Readonly<Record<Difficulty, number>>>> = {
  2: { easy: 8, medium: 6, hard: 4 },
  3: { easy: 38, medium: 30, hard: 25 },
  4: { easy: 150, medium: 125, hard: 100 },
};

/** Default time budget per size, in milliseconds. Provisional. */
export const DEFAULT_BUDGET_MS: Readonly<Record<BoxSide, number>> = {
  2: 1_000,
  3: 2_000,
  4: 2_500,
};

/** Longest a single removal's proof may take before the cell is kept, in milliseconds. */
const PROOF_CAP_MS: Readonly<Record<BoxSide, number>> = { 2: 100, 3: 250, 4: 150 };

/** Extra time a 16x16 gets after the budget to repair and prove, in milliseconds. */
const REPAIR_MS = 1_000;

/** Options for `generatePuzzle`. */
export interface GenerateOptions {
  readonly boxSide: BoxSide;
  readonly difficulty: Difficulty;
  /** Same seed, size, difficulty and budget: same puzzle, unless the budget cut a proof short. A fresh seed is drawn when absent. */
  readonly seed?: string | number;
  /** Time budget in milliseconds; defaults to `DEFAULT_BUDGET_MS`. */
  readonly budgetMs?: number;
}

/**
 * How sure the generator is that the puzzle has one solution.
 * "proved": exactly one. "multiple": a 16x16 still had two when the repair time ran out.
 * "unknown": the last 16x16 check did not finish.
 */
export type GeneratedUniqueness = "proved" | "multiple" | "unknown";

/** A generated puzzle and its solution. */
export interface GeneratedPuzzle {
  readonly boxSide: BoxSide;
  readonly difficulty: Difficulty;
  /** The seed used; pass it back to get the same puzzle. */
  readonly seed: string;
  readonly givens: Uint8Array;
  /** A valid solution: the grid the givens were taken from. */
  readonly solution: Uint8Array;
  /** True when exactly one solution was proved. Always true for 4x4 and 9x9; may be false for 16x16 (spec 8). */
  readonly unique: boolean;
  readonly uniqueness: GeneratedUniqueness;
  readonly givensCount: number;
  readonly targetGivens: number;
  readonly elapsedMs: number;
}

/** Generates a puzzle; see the module comment for the method and its guarantees. */
export function generatePuzzle(options: GenerateOptions): GeneratedPuzzle {
  const started = nowMs();
  const { boxSide, difficulty } = options;
  const seed = options.seed === undefined ? randomSeed() : String(options.seed);
  const random = createRandom(`${seed}/${boxSide}/${difficulty}`);
  const deadline = started + (options.budgetMs ?? DEFAULT_BUDGET_MS[boxSide]);
  const target = TARGET_GIVENS[boxSide][difficulty];
  const total = cellCount(boxSide);

  const solution = randomSolvedGrid(boxSide, random);
  const givens = solution.slice();
  let filled = total;

  /** Empties `cells` if the puzzle stays provably unique. False once the budget is spent. */
  const tryRemove = (cells: readonly number[]): boolean => {
    const remaining = deadline - nowMs();
    if (remaining <= 0) return false;
    for (const cell of cells) givens[cell] = 0;
    const result = countSolutions(boxSide, givens, 2, {
      timeLimitMs: Math.min(remaining, PROOF_CAP_MS[boxSide]),
    });
    if (result.gaveUp === null && result.count === 1) {
      filled -= cells.length;
    } else {
      for (const cell of cells) givens[cell] = solution[cell] ?? 0;
    }
    return true;
  };

  const pairs: [number, number][] = [];
  for (let i = 0; i <= total - 1 - i; i++) pairs.push([i, total - 1 - i]);
  random.shuffle(pairs);
  let inBudget = true;
  for (const [a, b] of pairs) {
    if (filled <= target) break;
    const cells = a === b || filled - 2 < target ? [a] : [a, b];
    if (!tryRemove(cells)) {
      inBudget = false;
      break;
    }
  }
  if (inBudget && filled > target) {
    for (const cell of random.shuffle(Array.from({ length: total }, (_, i) => i))) {
      if (filled <= target) break;
      if (givens[cell] === 0) continue;
      if (!tryRemove([cell])) break;
    }
  }

  let uniqueness: GeneratedUniqueness = "proved";
  if (boxSide === 4 && filled > target && nowMs() >= deadline) {
    // 16x16 out of budget: reach the target without proof, then repair.
    for (const cell of random.shuffle(Array.from({ length: total }, (_, i) => i))) {
      if (filled <= target) break;
      if (givens[cell] === 0) continue;
      givens[cell] = 0;
      filled--;
    }
    const repairDeadline = nowMs() + REPAIR_MS;
    uniqueness = "unknown";
    for (;;) {
      const remaining = repairDeadline - nowMs();
      if (remaining <= 0) break;
      const found = findSolutions(boxSide, givens, 2, { timeLimitMs: remaining });
      if (found.gaveUp !== null) {
        uniqueness = "unknown";
        break;
      }
      if (found.solutions.length <= 1) {
        uniqueness = "proved";
        break;
      }
      uniqueness = "multiple";
      const [first, second] = found.solutions as [Uint8Array, Uint8Array];
      let differing = -1;
      for (let cell = 0; cell < total && differing < 0; cell++) {
        if (givens[cell] === 0 && first[cell] !== second[cell]) differing = cell;
      }
      if (differing < 0) break;
      givens[differing] = solution[differing] ?? 0;
      filled++;
    }
  }
  return {
    boxSide,
    difficulty,
    seed,
    givens,
    solution,
    unique: uniqueness === "proved",
    uniqueness,
    givensCount: filled,
    targetGivens: target,
    elapsedMs: nowMs() - started,
  };
}
