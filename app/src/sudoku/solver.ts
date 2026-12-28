/**
 * An exact sudoku solver for 4x4, 9x9 and 16x16 boards.
 *
 * Depth-first search over bitmask candidates: at each node it places naked
 * singles and hidden singles until nothing changes, then branches on the empty
 * cell with the fewest candidates. It is deterministic unless given a random
 * source, which only reorders the candidates tried. It can count solutions up
 * to a limit, so `countSolutions(..., 2)` tells a unique puzzle from one with
 * several. Every search has a time limit and an optional node limit, and says
 * plainly when it gave up rather than finishing (spec 8, "Board input").
 *
 * The solver is for the app's own use: generating puzzles and filling in a
 * solution for testing. The program never solves anything (spec 5.5, "No
 * solvability check").
 */

import { type BoxSide, boardSide, geometry } from "./board.ts";
import type { Random } from "./random.ts";
import { checkGivens, type InvalidBoardFailure, type InvalidGivensFailure } from "./rules.ts";

/** The auto-fill gives up after this long (spec 8, "Board input"). */
export const DEFAULT_SOLVE_TIME_LIMIT_MS = 10_000;

/** How long a search may run. */
export interface SearchLimits {
  /** Wall-clock limit in milliseconds. `solve` defaults to 10 s; `countSolutions` to the same. */
  readonly timeLimitMs?: number;
  /** Limit on search nodes, for deterministic tests. */
  readonly maxNodes?: number;
}

/** Options for `solve`. */
export interface SolveOptions extends SearchLimits {
  /** Reorders the candidates tried, to find a random solution of a puzzle with several. */
  readonly random?: Random;
}

/** Why a search stopped before it finished. */
export type GiveUpReason = "time-limit" | "node-limit";

/** Outcome of `solve`. "no-solution" means the search finished and found none; "gave-up" means it did not finish. */
export type SolveResult =
  | {
      readonly status: "solved";
      readonly solution: Uint8Array;
      readonly nodes: number;
      readonly elapsedMs: number;
    }
  | { readonly status: "no-solution"; readonly nodes: number; readonly elapsedMs: number }
  | {
      readonly status: "gave-up";
      readonly reason: GiveUpReason;
      readonly nodes: number;
      readonly elapsedMs: number;
    }
  | {
      readonly status: "invalid-givens";
      readonly check: InvalidBoardFailure | InvalidGivensFailure;
      readonly elapsedMs: number;
    };

/** Outcome of `countSolutions`. `count` is exact (capped at the limit) unless `gaveUp` is set, then it is a lower bound. */
export interface CountResult {
  readonly count: number;
  readonly limit: number;
  readonly gaveUp: GiveUpReason | null;
  readonly nodes: number;
  readonly elapsedMs: number;
}

/** Whether a puzzle has exactly one solution, as far as a bounded search could tell. */
export type Uniqueness = "unique" | "multiple" | "none" | "unknown";

/** Milliseconds from a monotonic clock where one exists. Read at call time, so importing is safe anywhere. */
export function nowMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : Date.now();
}

function popcount(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/** Index of the single set bit, plus one: the value it stands for. */
function bitValue(bit: number): number {
  return 32 - Math.clz32(bit);
}

class Search {
  private readonly n: number;
  private readonly cells: number;
  private readonly full: number;
  private readonly rowOf: Uint8Array;
  private readonly columnOf: Uint8Array;
  private readonly boxOf: Uint8Array;
  /** Cells of unit `u` at `[u * n, u * n + n)`: rows, then columns, then boxes. */
  private readonly units: Int16Array;
  private readonly values: Uint8Array[] = [];
  private readonly rows: Int32Array[] = [];
  private readonly columns: Int32Array[] = [];
  private readonly boxes: Int32Array[] = [];
  private readonly empty: number[] = [];

  nodes = 0;
  count = 0;
  /** The solutions found, at most the limit of the last run. */
  solutions: Uint8Array[] = [];
  gaveUp: GiveUpReason | null = null;
  private limit = 1;
  private deadline = Number.POSITIVE_INFINITY;
  private maxNodes = Number.POSITIVE_INFINITY;
  private random: Random | null = null;

  constructor(boxSide: BoxSide) {
    const g = geometry(boxSide);
    this.n = boardSide(boxSide);
    this.cells = g.cellCount;
    this.full = (1 << this.n) - 1;
    this.rowOf = g.rowOf;
    this.columnOf = g.columnOf;
    this.boxOf = g.boxOf;
    this.units = new Int16Array(3 * this.n * this.n);
    let k = 0;
    for (const list of [g.rows, g.columns, g.boxes]) {
      for (const unit of list) for (const cell of unit) this.units[k++] = cell;
    }
  }

  private ensureLevel(depth: number): void {
    while (this.values.length <= depth) {
      this.values.push(new Uint8Array(this.cells));
      this.rows.push(new Int32Array(this.n));
      this.columns.push(new Int32Array(this.n));
      this.boxes.push(new Int32Array(this.n));
      this.empty.push(0);
    }
  }

  /** Runs the search from `givens`, which must already pass the givens check. */
  run(givens: Uint8Array, limit: number, limits: SearchLimits, random: Random | null): void {
    this.nodes = 0;
    this.count = 0;
    this.solutions = [];
    this.gaveUp = null;
    this.limit = limit;
    this.random = random;
    this.deadline = nowMs() + (limits.timeLimitMs ?? DEFAULT_SOLVE_TIME_LIMIT_MS);
    this.maxNodes = limits.maxNodes ?? Number.POSITIVE_INFINITY;
    this.ensureLevel(0);
    const values = this.values[0] as Uint8Array;
    const rows = this.rows[0] as Int32Array;
    const columns = this.columns[0] as Int32Array;
    const boxes = this.boxes[0] as Int32Array;
    rows.fill(0);
    columns.fill(0);
    boxes.fill(0);
    let empty = 0;
    for (let i = 0; i < this.cells; i++) {
      const value = givens[i] ?? 0;
      values[i] = value;
      if (value === 0) {
        empty++;
        continue;
      }
      const bit = 1 << (value - 1);
      const r = this.rowOf[i] ?? 0;
      const c = this.columnOf[i] ?? 0;
      const b = this.boxOf[i] ?? 0;
      rows[r] = (rows[r] ?? 0) | bit;
      columns[c] = (columns[c] ?? 0) | bit;
      boxes[b] = (boxes[b] ?? 0) | bit;
    }
    this.empty[0] = empty;
    this.search(0);
  }

  private stopped(): boolean {
    return this.count >= this.limit || this.gaveUp !== null;
  }

  private place(depth: number, cell: number, bit: number): void {
    const values = this.values[depth] as Uint8Array;
    const rows = this.rows[depth] as Int32Array;
    const columns = this.columns[depth] as Int32Array;
    const boxes = this.boxes[depth] as Int32Array;
    const r = this.rowOf[cell] ?? 0;
    const c = this.columnOf[cell] ?? 0;
    const b = this.boxOf[cell] ?? 0;
    values[cell] = bitValue(bit);
    rows[r] = (rows[r] ?? 0) | bit;
    columns[c] = (columns[c] ?? 0) | bit;
    boxes[b] = (boxes[b] ?? 0) | bit;
    this.empty[depth] = (this.empty[depth] ?? 0) - 1;
  }

  private candidates(depth: number, cell: number): number {
    const rows = this.rows[depth] as Int32Array;
    const columns = this.columns[depth] as Int32Array;
    const boxes = this.boxes[depth] as Int32Array;
    return (
      this.full &
      ~(
        (rows[this.rowOf[cell] ?? 0] ?? 0) |
        (columns[this.columnOf[cell] ?? 0] ?? 0) |
        (boxes[this.boxOf[cell] ?? 0] ?? 0)
      )
    );
  }

  /** Places naked and hidden singles until none is left. Returns false on a contradiction. */
  private propagate(depth: number): boolean {
    const values = this.values[depth] as Uint8Array;
    const rows = this.rows[depth] as Int32Array;
    const columns = this.columns[depth] as Int32Array;
    const boxes = this.boxes[depth] as Int32Array;
    const { n, full, units } = this;
    for (;;) {
      let changed = false;
      for (let i = 0; i < this.cells; i++) {
        if (values[i] !== 0) continue;
        const cand = this.candidates(depth, i);
        if (cand === 0) return false;
        if ((cand & (cand - 1)) === 0) {
          this.place(depth, i, cand);
          changed = true;
        }
      }
      for (let u = 0; u < 3 * n; u++) {
        const base = u * n;
        let once = 0;
        let twice = 0;
        for (let k = 0; k < n; k++) {
          const i = units[base + k] ?? 0;
          if (values[i] !== 0) continue;
          const cand = this.candidates(depth, i);
          twice |= once & cand;
          once |= cand;
        }
        const used =
          u < n ? (rows[u] ?? 0) : u < 2 * n ? (columns[u - n] ?? 0) : (boxes[u - 2 * n] ?? 0);
        if ((once | used) !== full) return false;
        let hidden = once & ~twice;
        while (hidden !== 0) {
          const bit = hidden & -hidden;
          hidden ^= bit;
          let placed = false;
          for (let k = 0; k < n; k++) {
            const i = units[base + k] ?? 0;
            if (values[i] === 0 && (this.candidates(depth, i) & bit) !== 0) {
              this.place(depth, i, bit);
              placed = true;
              break;
            }
          }
          // The only cell for this value took another value earlier in this loop.
          if (!placed) return false;
          changed = true;
        }
      }
      if (!changed) return true;
    }
  }

  private search(depth: number): void {
    this.nodes++;
    if (this.nodes > this.maxNodes) {
      this.gaveUp = "node-limit";
      return;
    }
    if ((this.nodes & 63) === 0 && nowMs() > this.deadline) {
      this.gaveUp = "time-limit";
      return;
    }
    if (!this.propagate(depth)) return;
    const values = this.values[depth] as Uint8Array;
    if (this.empty[depth] === 0) {
      this.count++;
      this.solutions.push(values.slice());
      return;
    }
    let best = -1;
    let bestCount = 99;
    let bestCand = 0;
    for (let i = 0; i < this.cells; i++) {
      if (values[i] !== 0) continue;
      const cand = this.candidates(depth, i);
      const count = popcount(cand);
      if (count < bestCount) {
        best = i;
        bestCount = count;
        bestCand = cand;
        if (count === 2) break;
      }
    }
    const bits: number[] = [];
    for (let m = bestCand; m !== 0; m &= m - 1) bits.push(m & -m);
    if (this.random) this.random.shuffle(bits);
    this.ensureLevel(depth + 1);
    const next = depth + 1;
    for (const bit of bits) {
      (this.values[next] as Uint8Array).set(values);
      (this.rows[next] as Int32Array).set(this.rows[depth] as Int32Array);
      (this.columns[next] as Int32Array).set(this.columns[depth] as Int32Array);
      (this.boxes[next] as Int32Array).set(this.boxes[depth] as Int32Array);
      this.empty[next] = this.empty[depth] ?? 0;
      this.place(next, best, bit);
      this.search(next);
      if (this.stopped()) return;
    }
  }
}

const searches = new Map<BoxSide, Search>();

function searchFor(boxSide: BoxSide): Search {
  let search = searches.get(boxSide);
  if (!search) {
    search = new Search(boxSide);
    searches.set(boxSide, search);
  }
  return search;
}

function requireLength(boxSide: BoxSide, givens: Uint8Array): void {
  const side = boardSide(boxSide);
  if (givens.length !== side * side) {
    throw new RangeError(`a ${side}x${side} board has ${side * side} cells, got ${givens.length}`);
  }
}

/**
 * Finds one solution. Gives up after `timeLimitMs` (10 s by default, spec 8)
 * and says so; "no-solution" is reported only when the search finished.
 */
export function solve(
  boxSide: BoxSide,
  givens: Uint8Array,
  options: SolveOptions = {},
): SolveResult {
  const started = nowMs();
  const check = checkGivens(boxSide, givens);
  if (!check.ok) return { status: "invalid-givens", check, elapsedMs: nowMs() - started };
  const search = searchFor(boxSide);
  search.run(givens, 1, options, options.random ?? null);
  const elapsedMs = nowMs() - started;
  const solution = search.solutions[0];
  if (solution) return { status: "solved", solution, nodes: search.nodes, elapsedMs };
  if (search.gaveUp)
    return { status: "gave-up", reason: search.gaveUp, nodes: search.nodes, elapsedMs };
  return { status: "no-solution", nodes: search.nodes, elapsedMs };
}

/**
 * Counts solutions, stopping at `limit`. Givens that fail the givens check
 * have no solution and count 0. A wrong cell count throws `RangeError`.
 */
export function countSolutions(
  boxSide: BoxSide,
  givens: Uint8Array,
  limit = 2,
  limits: SearchLimits = {},
): CountResult {
  requireLength(boxSide, givens);
  const started = nowMs();
  if (!checkGivens(boxSide, givens).ok) {
    return { count: 0, limit, gaveUp: null, nodes: 0, elapsedMs: nowMs() - started };
  }
  const search = searchFor(boxSide);
  search.run(givens, limit, limits, null);
  return {
    count: search.count,
    limit,
    gaveUp: search.gaveUp,
    nodes: search.nodes,
    elapsedMs: nowMs() - started,
  };
}

/** Up to `limit` solutions, with the same stopping rules as `countSolutions`. */
export function findSolutions(
  boxSide: BoxSide,
  givens: Uint8Array,
  limit: number,
  limits: SearchLimits = {},
): {
  readonly solutions: readonly Uint8Array[];
  readonly gaveUp: GiveUpReason | null;
  readonly nodes: number;
} {
  requireLength(boxSide, givens);
  if (!checkGivens(boxSide, givens).ok) return { solutions: [], gaveUp: null, nodes: 0 };
  const search = searchFor(boxSide);
  search.run(givens, limit, limits, null);
  return { solutions: search.solutions, gaveUp: search.gaveUp, nodes: search.nodes };
}

/** "unique", "multiple" or "none" when the bounded search finished; "unknown" when it gave up first. */
export function checkUniqueness(
  boxSide: BoxSide,
  givens: Uint8Array,
  limits: SearchLimits = {},
): Uniqueness {
  const result = countSolutions(boxSide, givens, 2, limits);
  if (result.count >= 2) return "multiple";
  if (result.gaveUp) return "unknown";
  return result.count === 1 ? "unique" : "none";
}

/**
 * A random completely filled valid grid. The diagonal boxes, which share no
 * row or column, are filled with random permutations first; the rest is
 * solved with shuffled candidates, restarting on the rare stall.
 */
export function randomSolvedGrid(boxSide: BoxSide, random: Random): Uint8Array {
  const g = geometry(boxSide);
  const side = g.side;
  for (let attempt = 0; attempt < 50; attempt++) {
    const cells = new Uint8Array(g.cellCount);
    for (let d = 0; d < boxSide; d++) {
      const box = g.boxes[d * boxSide + d] ?? [];
      const values = random.shuffle(Array.from({ length: side }, (_, i) => i + 1));
      box.forEach((cell, i) => {
        cells[cell] = values[i] ?? 0;
      });
    }
    const result = solve(boxSide, cells, { random, maxNodes: 20_000, timeLimitMs: 2_000 });
    if (result.status === "solved") return result.solution;
  }
  throw new Error("could not fill a grid");
}
