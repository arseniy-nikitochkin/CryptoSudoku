// Boards for the flow tests, written from the rule of spec 5.5 and not taken from
// the SDK: cell (r, c) of a solved board holds (b * (r mod b) + floor(r / b) + c) mod n + 1,
// where b is the box side and n = b * b.

import { Board } from "../../../src/index.ts";

export type Side = 2 | 3 | 4;

export const SIDES: readonly Side[] = [2, 3, 4];

/** A solved board. */
export function solved(boxSide: Side): Uint8Array {
  const n = boxSide * boxSide;
  const cells = new Uint8Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      cells[r * n + c] = ((boxSide * (r % boxSide) + Math.floor(r / boxSide) + c) % n) + 1;
    }
  }
  return cells;
}

/** The solved board with every third cell blank: the givens of a test bounty. */
export function givens(boxSide: Side): Uint8Array {
  const cells = solved(boxSide);
  for (let i = 0; i < cells.length; i += 3) cells[i] = 0;
  return cells;
}

/** A `Board` of the givens above. */
export function board(boxSide: Side): Board {
  return Board.fromCells(givens(boxSide), boxSide);
}

/** A valid solution of `board(boxSide)`. */
export function solution(boxSide: Side): Uint8Array {
  return solved(boxSide);
}

/** A solution that fills every cell with a value from 1 to n and breaks exactly the row/column/box rules. */
export function brokenSolution(boxSide: Side): Uint8Array {
  const cells = solved(boxSide);
  // Swap two cells of one row that sit in different columns and different boxes: the row still
  // holds each value once, but two columns and two boxes now hold a value twice.
  const a = 0;
  const b = boxSide * boxSide - 1;
  const t = cells[a] ?? 0;
  cells[a] = cells[b] ?? 0;
  cells[b] = t;
  return cells;
}
