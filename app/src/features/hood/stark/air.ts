/**
 * The toy STARK's AIR for a 4x4 sudoku: the trace, its constraints and the
 * public columns the verifier computes from the givens.
 *
 * The trace has 16 rows, one per cell in reading order, and four columns:
 * - `v`, the cell's value;
 * - `zRow`, `zColumn`, `zBox`: running products of (γ − v) over the cells of
 *   the cell's row, column and box that come before it in reading order, so 1
 *   at the unit's first cell. At the unit's last cell, `z · (γ − v)` must equal
 *   `T = (γ−1)(γ−2)(γ−3)(γ−4)`: a grand product per unit.
 *
 * Every constraint holds on a set of rows, chosen by a public 0/1 selector
 * column, so the composition is divisible by the trace domain's vanishing
 * polynomial `x¹⁶ − 1` exactly when every constraint holds on its rows.
 */

import { add, mul, P, pow, sub } from "./field.ts";
import { PERMUTATION_GAMMA, TRACE_LENGTH } from "./params.ts";

/** The trace columns, in leaf order. */
export const TRACE_COLUMNS = ["v", "zRow", "zColumn", "zBox"] as const;

/** A trace column. */
export type TraceColumnKey = (typeof TRACE_COLUMNS)[number];

/** The constraints, in the order the prover checks them on each row. */
export const CONSTRAINT_KEYS = [
  "range",
  "given",
  "row-start",
  "row-step",
  "row-end",
  "column-start",
  "column-step",
  "column-end",
  "box-start",
  "box-step-right",
  "box-step-wrap",
  "box-end",
] as const;

/** A constraint. */
export type ConstraintKey = (typeof CONSTRAINT_KEYS)[number];

/** A constraint, as drawn beside the trace. */
export interface ConstraintInfo {
  readonly key: ConstraintKey;
  readonly label: string;
  /** The rule in symbols, `next(·)` reading a later row. */
  readonly formula: string;
  readonly kind: "range" | "boundary" | "permutation";
  readonly unit: "cell" | "row" | "column" | "box";
  /** Trace rows it applies on. */
  readonly rows: readonly number[];
  /** How many rows ahead its `next(·)` reads; 0 when it reads only its own row. */
  readonly next: 0 | 1 | 3 | 4;
  /** Degree in x of selector times rule, with every column of degree 15. Below 64 for blowup 4. */
  readonly degree: number;
}

/** Where a trace row's cell sits on the board. */
export interface CellPosition {
  readonly row: number;
  readonly column: number;
  readonly box: number;
}

/** The board position of trace row `i`. */
export function cellOf(i: number): CellPosition {
  const row = Math.floor(i / 4);
  const column = i % 4;
  return { row, column, box: Math.floor(row / 2) * 2 + Math.floor(column / 2) };
}

/** `T = (γ−1)(γ−2)(γ−3)(γ−4)`, the grand product of a unit holding 1..4. */
export function permutationTarget(gamma: number = PERMUTATION_GAMMA): number {
  return mul(mul(sub(gamma, 1), sub(gamma, 2)), mul(sub(gamma, 3), sub(gamma, 4)));
}

/**
 * Checks that γ makes the grand product exact for 4x4: among the 35 multisets
 * of four values in 1..4, only {1,2,3,4} has product T. Returns the clashing
 * multisets (none for the fixed γ) and how many were checked.
 */
export function permutationCheckIsExact(gamma: number = PERMUTATION_GAMMA): {
  readonly exact: boolean;
  readonly multisets: number;
  readonly clashes: readonly (readonly number[])[];
} {
  const target = permutationTarget(gamma);
  const clashes: number[][] = [];
  let multisets = 0;
  for (let a = 1; a <= 4; a++)
    for (let b = a; b <= 4; b++)
      for (let c = b; c <= 4; c++)
        for (let d = c; d <= 4; d++) {
          multisets++;
          const m = [a, b, c, d];
          if (m.join() === "1,2,3,4") continue;
          const product = m.reduce((acc, v) => mul(acc, sub(gamma, v)), 1);
          if (product === target) clashes.push(m);
        }
  return { exact: target !== 0 && clashes.length === 0, multisets, clashes };
}

const ALL_ROWS = Array.from({ length: TRACE_LENGTH }, (_, i) => i);
const rowsWhere = (test: (i: number, p: CellPosition) => boolean): number[] =>
  ALL_ROWS.filter((i) => test(i, cellOf(i)));

/** The constraints for a board's givens (only `given` depends on them). */
export function constraintsFor(givens: readonly number[]): readonly ConstraintInfo[] {
  const perm = (
    key: ConstraintKey,
    unit: "row" | "column" | "box",
    label: string,
    formula: string,
    rows: number[],
    next: 0 | 1 | 3 | 4,
    degree: number,
  ): ConstraintInfo => ({ key, label, formula, kind: "permutation", unit, rows, next, degree });
  return [
    {
      key: "range",
      label: "Value in 1..4",
      formula: "(v−1)(v−2)(v−3)(v−4) = 0",
      kind: "range",
      unit: "cell",
      rows: ALL_ROWS,
      next: 0,
      degree: 60,
    },
    {
      key: "given",
      label: "Equals the given",
      formula: "v = given",
      kind: "boundary",
      unit: "cell",
      rows: rowsWhere((i) => (givens[i] ?? 0) !== 0),
      next: 0,
      degree: 30,
    },
    perm(
      "row-start",
      "row",
      "Row product starts at 1",
      "zRow = 1",
      rowsWhere((_, c) => c.column === 0),
      0,
      30,
    ),
    perm(
      "row-step",
      "row",
      "Row product steps right",
      "next(zRow) = zRow·(γ − v)",
      rowsWhere((_, c) => c.column !== 3),
      1,
      45,
    ),
    perm(
      "row-end",
      "row",
      "Row holds 1..4",
      "zRow·(γ − v) = T",
      rowsWhere((_, c) => c.column === 3),
      0,
      45,
    ),
    perm(
      "column-start",
      "column",
      "Column product starts at 1",
      "zColumn = 1",
      rowsWhere((_, c) => c.row === 0),
      0,
      30,
    ),
    perm(
      "column-step",
      "column",
      "Column product steps down",
      "next₄(zColumn) = zColumn·(γ − v)",
      rowsWhere((_, c) => c.row !== 3),
      4,
      45,
    ),
    perm(
      "column-end",
      "column",
      "Column holds 1..4",
      "zColumn·(γ − v) = T",
      rowsWhere((_, c) => c.row === 3),
      0,
      45,
    ),
    perm(
      "box-start",
      "box",
      "Box product starts at 1",
      "zBox = 1",
      rowsWhere((_, c) => c.row % 2 === 0 && c.column % 2 === 0),
      0,
      30,
    ),
    perm(
      "box-step-right",
      "box",
      "Box product steps right",
      "next(zBox) = zBox·(γ − v)",
      rowsWhere((_, c) => c.column % 2 === 0),
      1,
      45,
    ),
    perm(
      "box-step-wrap",
      "box",
      "Box product moves to the box's second row",
      "next₃(zBox) = zBox·(γ − v)",
      rowsWhere((_, c) => c.row % 2 === 0 && c.column % 2 === 1),
      3,
      45,
    ),
    perm(
      "box-end",
      "box",
      "Box holds 1..4",
      "zBox·(γ − v) = T",
      rowsWhere((_, c) => c.row % 2 === 1 && c.column % 2 === 1),
      0,
      45,
    ),
  ];
}

/** The values the constraints read at one point: the row and the later rows they look at. */
export interface Frame {
  readonly v: number;
  readonly zRow: number;
  /** zRow one row ahead. */
  readonly zRowNext: number;
  readonly zColumn: number;
  /** zColumn four rows ahead. */
  readonly zColumnNext: number;
  readonly zBox: number;
  /** zBox one row ahead. */
  readonly zBoxNext1: number;
  /** zBox three rows ahead. */
  readonly zBoxNext3: number;
  /** The public given-value column. */
  readonly given: number;
}

/** The rule of each constraint at a frame, without its selector: zero where it holds. */
export function constraintBodies(frame: Frame, gamma: number = PERMUTATION_GAMMA): number[] {
  const { v, zRow, zRowNext, zColumn, zColumnNext, zBox, zBoxNext1, zBoxNext3, given } = frame;
  const factor = sub(gamma, v);
  const target = permutationTarget(gamma);
  const range = mul(mul(sub(v, 1), sub(v, 2)), mul(sub(v, 3), sub(v, 4)));
  return [
    range,
    sub(v, given),
    sub(zRow, 1),
    sub(zRowNext, mul(zRow, factor)),
    sub(mul(zRow, factor), target),
    sub(zColumn, 1),
    sub(zColumnNext, mul(zColumn, factor)),
    sub(mul(zColumn, factor), target),
    sub(zBox, 1),
    sub(zBoxNext1, mul(zBox, factor)),
    sub(zBoxNext3, mul(zBox, factor)),
    sub(mul(zBox, factor), target),
  ];
}

/** A public column the verifier derives from the givens: selectors and given values. */
export interface PublicColumn {
  readonly key: "given-value" | `selector:${ConstraintKey}`;
  readonly label: string;
  /** One value per trace row. */
  readonly values: readonly number[];
}

/**
 * The public columns, in a fixed order: the given values, then one 0/1
 * selector per constraint (the range selector is all ones).
 */
export function publicColumnsFor(
  givens: readonly number[],
  constraints: readonly ConstraintInfo[],
): readonly PublicColumn[] {
  return [
    {
      key: "given-value",
      label: "Given value (0 where empty)",
      values: ALL_ROWS.map((i) => givens[i] ?? 0),
    },
    ...constraints.map((c) => {
      const on = new Set(c.rows);
      return {
        key: `selector:${c.key}` as const,
        label: `Rows of "${c.label}"`,
        values: ALL_ROWS.map((i) => (on.has(i) ? 1 : 0)),
      };
    }),
  ];
}

/**
 * The composition at one point: `Σⱼ αʲ · selectorⱼ · ruleⱼ`. `selectors` are
 * the selector columns' values at the point, in constraint order.
 */
export function composeAt(
  frame: Frame,
  selectors: readonly number[],
  alpha: number,
  gamma: number = PERMUTATION_GAMMA,
): { readonly value: number; readonly bodies: readonly number[] } {
  const bodies = constraintBodies(frame, gamma);
  let value = 0;
  bodies.forEach((body, j) => {
    value = add(value, mul(pow(alpha, j), mul(selectors[j] ?? 0, body)));
  });
  return { value, bodies };
}

/** The trace columns for a filled board: values, then the three running products. */
export function buildTraceColumns(
  cells: readonly number[],
  gamma: number = PERMUTATION_GAMMA,
): Record<TraceColumnKey, number[]> {
  const v = cells.map((c) => c % P);
  const zRow = new Array<number>(TRACE_LENGTH).fill(1);
  const zColumn = new Array<number>(TRACE_LENGTH).fill(1);
  const zBox = new Array<number>(TRACE_LENGTH).fill(1);
  const runRow = [1, 1, 1, 1];
  const runColumn = [1, 1, 1, 1];
  const runBox = [1, 1, 1, 1];
  for (let i = 0; i < TRACE_LENGTH; i++) {
    const { row, column, box } = cellOf(i);
    zRow[i] = runRow[row] ?? 1;
    zColumn[i] = runColumn[column] ?? 1;
    zBox[i] = runBox[box] ?? 1;
    const factor = sub(gamma, v[i] ?? 0);
    runRow[row] = mul(runRow[row] ?? 1, factor);
    runColumn[column] = mul(runColumn[column] ?? 1, factor);
    runBox[box] = mul(runBox[box] ?? 1, factor);
  }
  return { v, zRow, zColumn, zBox };
}

/** The frame at trace row `i`, reading later rows cyclically as the polynomials do. */
export function traceFrame(
  columns: Record<TraceColumnKey, readonly number[]>,
  givens: readonly number[],
  i: number,
): Frame {
  const at = (column: readonly number[], offset: number) =>
    column[(i + offset) % TRACE_LENGTH] ?? 0;
  return {
    v: at(columns.v, 0),
    zRow: at(columns.zRow, 0),
    zRowNext: at(columns.zRow, 1),
    zColumn: at(columns.zColumn, 0),
    zColumnNext: at(columns.zColumn, 4),
    zBox: at(columns.zBox, 0),
    zBoxNext1: at(columns.zBox, 1),
    zBoxNext3: at(columns.zBox, 3),
    given: givens[i] ?? 0,
  };
}
