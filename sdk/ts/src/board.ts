/**
 * Boards, and the givens and solution checks of spec 5.5. This is the SDK's
 * port of `sudoku-core`; it checks the same rules the program checks, so a
 * mistake costs no fee (spec 7.2 "Early failure").
 *
 * A board is `n * n` cells, one byte each, row by row, where `n = boxSide ** 2`
 * is 4, 9 or 16. In givens `0` is an empty cell; in a solution every cell is
 * from 1 to `n`.
 */

import { InvalidBoardError } from "./errors.ts";

/** The side of a box: 2, 3 or 4 (boards of 4x4, 9x9 and 16x16). */
export type BoxSide = 2 | 3 | 4;

/** How `Board.format` lays a board out. */
export type BoardFormat =
  /** One line, one character per cell, `.` for empty. */
  | "compact"
  /** One row per line, boxes separated by `|` and lines of `-`. */
  | "grid"
  /** Comma-separated numbers, `0` for empty: unambiguous for 16x16. */
  | "tokens";

/** Whether `value` is a box side. */
export function isBoxSide(value: unknown): value is BoxSide {
  return value === 2 || value === 3 || value === 4;
}

/**
 * Checks that a box side is 2, 3 or 4, the three sizes the program accepts (spec 5.3).
 *
 * @throws InvalidBoardError "size".
 */
export function assertBoxSide(boxSide: unknown): asserts boxSide is BoxSide {
  if (!isBoxSide(boxSide)) {
    throw new InvalidBoardError(
      "size",
      `The box side must be 2, 3 or 4 (a 4x4, 9x9 or 16x16 board), got ${String(boxSide)}.`,
    );
  }
}

/** The board side `n` for a box side. */
export function boardSide(boxSide: BoxSide): number {
  return boxSide * boxSide;
}

/** The number of cells for a box side: `n * n`. */
export function cellCount(boxSide: BoxSide): number {
  return boardSide(boxSide) ** 2;
}

/** The box side whose board has `count` cells, or null. */
export function boxSideForCellCount(count: number): BoxSide | null {
  return count === 16 ? 2 : count === 81 ? 3 : count === 256 ? 4 : null;
}

/** The unit of a cell for geometry helpers. */
function unitsOf(boxSide: BoxSide, index: number): readonly [number, number, number] {
  const n = boardSide(boxSide);
  const row = Math.floor(index / n);
  const column = index % n;
  const box = Math.floor(row / boxSide) * boxSide + Math.floor(column / boxSide);
  return [row, column, box];
}

/**
 * Checks that `cells` are givens for `boxSide` (spec 5.5 "Givens check at
 * creation"): `n * n` cells, each from 0 to `n`, no filled value repeating in a
 * row, column or box.
 *
 * @throws InvalidBoardError with the cell where the check stopped.
 */
export function assertValidGivens(boxSide: BoxSide, cells: Uint8Array): void {
  assertBoxSide(boxSide);
  const n = boardSide(boxSide);
  if (cells.length !== cellCount(boxSide)) {
    throw new InvalidBoardError(
      "length",
      `A ${n}x${n} board has ${cellCount(boxSide)} cells, got ${cells.length}.`,
    );
  }
  const rows: number[] = new Array(n).fill(0);
  const columns: number[] = new Array(n).fill(0);
  const boxes: number[] = new Array(n).fill(0);
  const firstRow = new Map<number, number>();
  const firstColumn = new Map<number, number>();
  const firstBox = new Map<number, number>();
  for (let i = 0; i < cells.length; i++) {
    const value = cells[i] ?? 0;
    if (value > n) {
      throw new InvalidBoardError("out-of-range", `Cell ${i} holds ${value}, above ${n}.`, i);
    }
    if (value === 0) continue;
    const [row, column, box] = unitsOf(boxSide, i);
    const bit = 1 << value;
    const kind = [
      [rows, row, firstRow, row * 32],
      [columns, column, firstColumn, column * 32],
      [boxes, box, firstBox, box * 32],
    ] as const;
    for (const [masks, unit, firsts, base] of kind) {
      if (((masks[unit] ?? 0) & bit) !== 0) {
        throw new InvalidBoardError(
          "repeat",
          `Cell ${i} repeats the value ${value} in its row, column or box.`,
          i,
          firsts.get(base + value) ?? null,
        );
      }
      masks[unit] = (masks[unit] ?? 0) | bit;
      firsts.set(base + value, i);
    }
  }
}

/**
 * Checks `solution` against the givens (spec 5.5 "Solution check"): `n * n`
 * cells, equal to the givens wherever they are filled, and every row, column
 * and box holds each value from 1 to `n` exactly once.
 *
 * @throws InvalidBoardError with the cell where the check stopped.
 */
export function assertValidSolution(
  boxSide: BoxSide,
  givens: Uint8Array,
  solution: Uint8Array,
): void {
  assertBoxSide(boxSide);
  const n = boardSide(boxSide);
  if (solution.length !== cellCount(boxSide) || givens.length !== solution.length) {
    throw new InvalidBoardError(
      "length",
      `A ${n}x${n} solution has ${cellCount(boxSide)} cells, got ${solution.length}.`,
    );
  }
  const rows: number[] = new Array(n).fill(0);
  const columns: number[] = new Array(n).fill(0);
  const boxes: number[] = new Array(n).fill(0);
  for (let i = 0; i < solution.length; i++) {
    const value = solution[i] ?? 0;
    if (value === 0) {
      throw new InvalidBoardError("empty", `Cell ${i} is empty.`, i);
    }
    if (value > n) {
      throw new InvalidBoardError("out-of-range", `Cell ${i} holds ${value}, above ${n}.`, i);
    }
    const given = givens[i] ?? 0;
    if (given !== 0 && given !== value) {
      throw new InvalidBoardError(
        "given-mismatch",
        `Cell ${i} holds ${value} but the given there is ${given}.`,
        i,
      );
    }
    const [row, column, box] = unitsOf(boxSide, i);
    const bit = 1 << value;
    if (
      ((rows[row] ?? 0) & bit) !== 0 ||
      ((columns[column] ?? 0) & bit) !== 0 ||
      ((boxes[box] ?? 0) & bit) !== 0
    ) {
      throw new InvalidBoardError(
        "repeat",
        `Cell ${i} repeats the value ${value} in its row, column or box.`,
        i,
      );
    }
    rows[row] = (rows[row] ?? 0) | bit;
    columns[column] = (columns[column] ?? 0) | bit;
    boxes[box] = (boxes[box] ?? 0) | bit;
  }
}

/** Value of one character cell: 0 for empty, null if it is not a cell symbol. */
function characterValue(ch: string): number | null {
  if (ch === "." || ch === "0") return 0;
  if (ch >= "1" && ch <= "9") return ch.charCodeAt(0) - 48;
  const upper = ch.toUpperCase();
  if (upper >= "A" && upper <= "G") return upper.charCodeAt(0) - 55;
  return null;
}

/** Value of one token: a number 0..16, `.`, or a letter A..G; null otherwise. */
function tokenValue(token: string): number | null {
  if (token === ".") return 0;
  if (/^\d{1,2}$/.test(token)) return Number(token);
  if (token.length === 1) return characterValue(token);
  return null;
}

function symbolOf(value: number): string {
  if (value <= 0) return ".";
  if (value <= 9) return String(value);
  return String.fromCharCode(55 + value);
}

/**
 * A sudoku board: its box side and cells. Immutable by convention; `cells` is a
 * copy and `Board.cells` returns it without copying again, so do not write to it.
 */
export class Board {
  /** The side of a box: 2, 3 or 4. */
  readonly boxSide: BoxSide;
  /** The cells, row by row. */
  readonly cells: Uint8Array;

  private constructor(boxSide: BoxSide, cells: Uint8Array) {
    this.boxSide = boxSide;
    this.cells = cells;
  }

  /** The board side `n`: 4, 9 or 16. */
  get side(): number {
    return boardSide(this.boxSide);
  }

  /**
   * Reads a board from text and infers its size from the cell count. Accepted:
   * one character per cell (16, 81 or 256 of them; `.` or `0` for empty,
   * `1`-`9`, and `A`-`G` for 10 to 16 on 16x16), or numbers separated by
   * commas, semicolons or spaces; `|`, `+`, `-`, `=`, brackets and quotes are
   * ignored. Values are range-checked (0 to `n`) but the givens rules of 5.5
   * are not: call `checkGivens` or `Board.fromCells` for that.
   *
   * @throws InvalidBoardError when the text is not a board.
   */
  static parse(text: string, options: { boxSide?: BoxSide } = {}): Board {
    const stripped = text.replace(/[|+\-=[\](){}"'`]/g, " ");
    const tokens = stripped.split(/[\s,;]+/).filter((t) => t.length > 0);
    const tokenMode = /[,;]/.test(stripped) || tokens.some((t) => /^\d{2}$/.test(t));
    const values: number[] = [];
    if (tokenMode) {
      for (const token of tokens) {
        const value = tokenValue(token);
        if (value === null) {
          throw new InvalidBoardError(
            "out-of-range",
            `"${token}" at cell ${values.length} is not a cell value.`,
            values.length,
          );
        }
        values.push(value);
      }
    } else {
      for (const ch of stripped) {
        if (/\s/.test(ch)) continue;
        const value = characterValue(ch);
        if (value === null) {
          throw new InvalidBoardError(
            "out-of-range",
            `"${ch}" at cell ${values.length} is not a cell symbol.`,
            values.length,
          );
        }
        values.push(value);
      }
    }
    if (options.boxSide !== undefined) assertBoxSide(options.boxSide);
    const boxSide = options.boxSide ?? boxSideForCellCount(values.length);
    if (boxSide === null || values.length !== cellCount(boxSide)) {
      throw new InvalidBoardError("size", `A board has 16, 81 or 256 cells, got ${values.length}.`);
    }
    const max = boardSide(boxSide);
    values.forEach((value, i) => {
      if (value > max) {
        throw new InvalidBoardError("out-of-range", `Cell ${i} holds ${value}, above ${max}.`, i);
      }
    });
    return new Board(boxSide, Uint8Array.from(values));
  }

  /**
   * A board from cells, with the givens check of 5.5.
   *
   * @throws InvalidBoardError when the length is not 16, 81 or 256, a value is
   * above `n`, or a value repeats in a row, column or box.
   */
  static fromCells(cells: ArrayLike<number>, boxSide?: BoxSide): Board {
    if (boxSide !== undefined) assertBoxSide(boxSide);
    const side = boxSide ?? boxSideForCellCount(cells.length);
    if (side === null) {
      throw new InvalidBoardError("size", `A board has 16, 81 or 256 cells, got ${cells.length}.`);
    }
    const copy = Uint8Array.from(cells);
    assertValidGivens(side, copy);
    return new Board(side, copy);
  }

  /**
   * Checks the cells as givens (5.5).
   *
   * @throws InvalidBoardError.
   */
  checkGivens(): void {
    assertValidGivens(this.boxSide, this.cells);
  }

  /**
   * Checks `solution` against this board's givens (5.5).
   *
   * @throws InvalidBoardError.
   */
  checkSolution(solution: Uint8Array): void {
    assertValidSolution(this.boxSide, this.cells, solution);
  }

  /** Whether `solution` passes `checkSolution`. */
  isSolution(solution: Uint8Array): boolean {
    try {
      this.checkSolution(solution);
      return true;
    } catch (error) {
      if (error instanceof InvalidBoardError) return false;
      throw error;
    }
  }

  /** Writes the board as text that `Board.parse` reads back. */
  format(style: BoardFormat = "compact"): string {
    return formatCells(this.boxSide, this.cells, style);
  }
}

/** Writes cells as text that `Board.parse` reads back; solutions have no `0`. */
export function formatCells(
  boxSide: BoxSide,
  cells: Uint8Array,
  style: BoardFormat = "compact",
): string {
  const side = boardSide(boxSide);
  if (style === "tokens") return Array.from(cells, (v) => String(v)).join(",");
  if (style === "compact") return Array.from(cells, symbolOf).join("");
  const lines: string[] = [];
  for (let row = 0; row < side; row++) {
    if (row > 0 && row % boxSide === 0) {
      const segment = "-".repeat(boxSide * 2 - 1);
      lines.push(Array.from({ length: boxSide }, () => segment).join("-+-"));
    }
    const parts: string[] = [];
    for (let box = 0; box < boxSide; box++) {
      const start = row * side + box * boxSide;
      parts.push(Array.from(cells.subarray(start, start + boxSide), symbolOf).join(" "));
    }
    lines.push(parts.join(" | "));
  }
  return lines.join("\n");
}
