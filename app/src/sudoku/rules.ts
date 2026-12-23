/**
 * The board checks of spec 5.5, ported from `crates/sudoku-core`.
 *
 * `checkGivens` and `checkSolution` return the same verdict as `check_givens`
 * and `check_solution`: they visit cells in the same row-major order and test
 * row, then column, then box, so the first failure found is the one the Rust
 * code would stop at. On top of the verdict they say which rule failed and
 * where, for the UI to point at the cell and unit.
 */

import { type BoxSide, boardSide, geometry, isBoxSide, type Unit, unitCells } from "./board.ts";

/** Why the board itself is unusable: unsupported box side or wrong byte count (5.7 `InvalidBoard`). */
export type InvalidBoardFailure =
  | {
      readonly ok: false;
      readonly error: "InvalidBoard";
      readonly reason: "box-side";
      readonly boxSide: number;
    }
  | {
      readonly ok: false;
      readonly error: "InvalidBoard";
      readonly reason: "length";
      readonly expected: number;
      readonly actual: number;
    };

/** A value appears twice in one unit; `firstCell` is the earlier cell holding it. */
export interface RepeatDetail {
  readonly reason: "repeat";
  readonly cell: number;
  readonly firstCell: number;
  readonly value: number;
  readonly unit: Unit;
}

/** Why the givens were rejected at creation (5.3 `create_bounty_*`, 5.7 `InvalidGivens`). */
export type InvalidGivensFailure =
  | {
      readonly ok: false;
      readonly error: "InvalidGivens";
      readonly reason: "out-of-range";
      readonly cell: number;
      readonly value: number;
      readonly max: number;
    }
  | ({ readonly ok: false; readonly error: "InvalidGivens" } & RepeatDetail);

/** Result of the givens check (spec 5.5, "Givens check at creation"). */
export type GivensCheck = { readonly ok: true } | InvalidBoardFailure | InvalidGivensFailure;

/** Why a solution was rejected (5.3 `reveal`, 5.7 `InvalidSolution`). */
export type InvalidSolutionFailure =
  | {
      readonly ok: false;
      readonly error: "InvalidSolution";
      readonly reason: "length";
      readonly expected: number;
      readonly actual: number;
    }
  | {
      readonly ok: false;
      readonly error: "InvalidSolution";
      readonly reason: "given-mismatch";
      readonly cell: number;
      readonly given: number;
      readonly value: number;
    }
  | {
      readonly ok: false;
      readonly error: "InvalidSolution";
      readonly reason: "empty";
      readonly cell: number;
    }
  | {
      readonly ok: false;
      readonly error: "InvalidSolution";
      readonly reason: "out-of-range";
      readonly cell: number;
      readonly value: number;
      readonly max: number;
    }
  | ({ readonly ok: false; readonly error: "InvalidSolution" } & RepeatDetail);

/** Result of the solution check (spec 5.5, "Solution check"). */
export type SolutionCheck = { readonly ok: true } | InvalidBoardFailure | InvalidSolutionFailure;

const OK = { ok: true } as const;

/** Board side if `boxSide` is supported and `cells` has one byte per cell (as `checked_board_side`). */
function checkedBoard(boxSide: number, cells: Uint8Array): InvalidBoardFailure | BoxSide {
  if (!isBoxSide(boxSide)) return { ok: false, error: "InvalidBoard", reason: "box-side", boxSide };
  const side = boardSide(boxSide);
  if (cells.length !== side * side) {
    return {
      ok: false,
      error: "InvalidBoard",
      reason: "length",
      expected: side * side,
      actual: cells.length,
    };
  }
  return boxSide;
}

/** The earlier cell in `unit` (index below `cell`) holding `value` in `cells`. */
function earlierCell(
  boxSide: BoxSide,
  unit: Unit,
  cells: Uint8Array,
  cell: number,
  value: number,
): number {
  for (const other of unitCells(boxSide, unit)) {
    if (other < cell && cells[other] === value) return other;
  }
  return cell;
}

/**
 * Marks `value` in the row, column and box of `index`, in that order, and
 * returns the first unit that already held it, or `null` (as `Seen::mark`).
 */
function markSeen(
  boxSide: BoxSide,
  rows: Uint32Array,
  columns: Uint32Array,
  boxes: Uint32Array,
  index: number,
  value: number,
): Unit | null {
  const g = geometry(boxSide);
  const bit = 1 << value;
  const row = g.rowOf[index] ?? 0;
  const column = g.columnOf[index] ?? 0;
  const box = g.boxOf[index] ?? 0;
  if (((rows[row] ?? 0) & bit) !== 0) return { kind: "row", index: row };
  rows[row] = (rows[row] ?? 0) | bit;
  if (((columns[column] ?? 0) & bit) !== 0) return { kind: "column", index: column };
  columns[column] = (columns[column] ?? 0) | bit;
  if (((boxes[box] ?? 0) & bit) !== 0) return { kind: "box", index: box };
  boxes[box] = (boxes[box] ?? 0) | bit;
  return null;
}

/**
 * The givens check of spec 5.5, as `sudoku_core::check_givens`: `boxSide` is
 * 2, 3 or 4 and `cells` has `boxSide⁴` bytes (`InvalidBoard`); every value is
 * 0 to n and no filled value repeats in a row, column or box (`InvalidGivens`).
 */
export function checkGivens(boxSide: number, cells: Uint8Array): GivensCheck {
  const checked = checkedBoard(boxSide, cells);
  if (typeof checked !== "number") return checked;
  const side = boardSide(checked);
  const rows = new Uint32Array(side);
  const columns = new Uint32Array(side);
  const boxes = new Uint32Array(side);
  for (let index = 0; index < cells.length; index++) {
    const value = cells[index] ?? 0;
    if (value > side) {
      return {
        ok: false,
        error: "InvalidGivens",
        reason: "out-of-range",
        cell: index,
        value,
        max: side,
      };
    }
    if (value !== 0) {
      const unit = markSeen(checked, rows, columns, boxes, index, value);
      if (unit) {
        const firstCell = earlierCell(checked, unit, cells, index, value);
        return {
          ok: false,
          error: "InvalidGivens",
          reason: "repeat",
          cell: index,
          firstCell,
          value,
          unit,
        };
      }
    }
  }
  return OK;
}

/**
 * The solution check of spec 5.5, as `sudoku_core::check_solution`: the givens
 * fit `boxSide` (`InvalidBoard`); the solution has n * n bytes, equals every
 * filled given, holds only 1 to n and repeats nothing in a row, column or box
 * (`InvalidSolution`).
 */
export function checkSolution(
  boxSide: number,
  givens: Uint8Array,
  solution: Uint8Array,
): SolutionCheck {
  const checked = checkedBoard(boxSide, givens);
  if (typeof checked !== "number") return checked;
  if (solution.length !== givens.length) {
    return {
      ok: false,
      error: "InvalidSolution",
      reason: "length",
      expected: givens.length,
      actual: solution.length,
    };
  }
  const side = boardSide(checked);
  const rows = new Uint32Array(side);
  const columns = new Uint32Array(side);
  const boxes = new Uint32Array(side);
  for (let index = 0; index < givens.length; index++) {
    const given = givens[index] ?? 0;
    const value = solution[index] ?? 0;
    if (given !== 0 && value !== given) {
      return {
        ok: false,
        error: "InvalidSolution",
        reason: "given-mismatch",
        cell: index,
        given,
        value,
      };
    }
    if (value === 0) return { ok: false, error: "InvalidSolution", reason: "empty", cell: index };
    if (value > side) {
      return {
        ok: false,
        error: "InvalidSolution",
        reason: "out-of-range",
        cell: index,
        value,
        max: side,
      };
    }
    const unit = markSeen(checked, rows, columns, boxes, index, value);
    if (unit) {
      const firstCell = earlierCell(checked, unit, solution, index, value);
      return {
        ok: false,
        error: "InvalidSolution",
        reason: "repeat",
        cell: index,
        firstCell,
        value,
        unit,
      };
    }
  }
  return OK;
}

/** A value that appears more than once in one unit, and the cells holding it. */
export interface Conflict {
  readonly unit: Unit;
  readonly value: number;
  readonly cells: readonly number[];
}

/** Every repeated filled value per row, column and box, for live highlighting. */
export function findConflictGroups(boxSide: BoxSide, cells: Uint8Array): Conflict[] {
  const g = geometry(boxSide);
  const conflicts: Conflict[] = [];
  const scan = (kind: Unit["kind"], units: readonly (readonly number[])[]) => {
    units.forEach((unitList, index) => {
      const byValue = new Map<number, number[]>();
      for (const cell of unitList) {
        const value = cells[cell] ?? 0;
        if (value === 0) continue;
        const list = byValue.get(value);
        if (list) list.push(cell);
        else byValue.set(value, [cell]);
      }
      for (const [value, list] of byValue) {
        if (list.length > 1) conflicts.push({ unit: { kind, index }, value, cells: list });
      }
    });
  };
  scan("row", g.rows);
  scan("column", g.columns);
  scan("box", g.boxes);
  return conflicts;
}

/** The set of cells that repeat a filled value in some row, column or box. */
export function findConflicts(boxSide: BoxSide, cells: Uint8Array): ReadonlySet<number> {
  const set = new Set<number>();
  for (const conflict of findConflictGroups(boxSide, cells))
    for (const cell of conflict.cells) set.add(cell);
  return set;
}

/** Cells whose value is above n, which neither givens nor a solution may hold (5.5). */
export function findOutOfRange(boxSide: BoxSide, cells: Uint8Array): ReadonlySet<number> {
  const side = boardSide(boxSide);
  const set = new Set<number>();
  cells.forEach((value, index) => {
    if (value > side) set.add(index);
  });
  return set;
}

/** Whether every cell holds a value (no zero). */
export function isFilled(cells: Uint8Array): boolean {
  for (const value of cells) if (value === 0) return false;
  return true;
}

/** Whether `cells` is a valid solution for `givens` (spec 5.5). */
export function isSolved(boxSide: BoxSide, givens: Uint8Array, cells: Uint8Array): boolean {
  return checkSolution(boxSide, givens, cells).ok;
}

/** Bitmask of values allowed in a cell by its filled peers: bit `v - 1` stands for value `v`. */
export function candidateMask(boxSide: BoxSide, cells: Uint8Array, index: number): number {
  const g = geometry(boxSide);
  let used = 0;
  for (const peer of g.peers[index] ?? []) {
    const value = cells[peer] ?? 0;
    if (value !== 0 && value <= g.side) used |= 1 << (value - 1);
  }
  return ((1 << g.side) - 1) & ~used;
}

/** The values set in a candidate mask, ascending. */
export function maskValues(mask: number): number[] {
  const values: number[] = [];
  for (let v = 1; mask !== 0; v++, mask >>>= 1) if (mask & 1) values.push(v);
  return values;
}
