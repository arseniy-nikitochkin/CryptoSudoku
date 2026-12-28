/**
 * Board geometry and cell helpers (spec 5.5).
 *
 * A board is a `Uint8Array` of `n * n` bytes in row-major order, where
 * `n = boxSide * boxSide` and `0` is an empty cell (spec 5.5, "Encoding").
 * Boxes are numbered row by row, like cells, as in `sudoku-core`.
 */

/** Side of one box: 2, 3 or 4 (spec 5.1 `box_side`). */
export type BoxSide = 2 | 3 | 4;

/** Side of the board, `boxSide²`: 4, 9 or 16 (spec 5.5, "Sizes"). */
export type BoardSide = 4 | 9 | 16;

/** The three supported box sides, smallest first (spec 5.5). */
export const BOX_SIDES: readonly BoxSide[] = [2, 3, 4];

/** Whether `value` is a supported box side (spec 5.5). */
export function isBoxSide(value: unknown): value is BoxSide {
  return value === 2 || value === 3 || value === 4;
}

/** Board side for a box side: 2 gives 4, 3 gives 9, 4 gives 16 (spec 5.5). */
export function boardSide(boxSide: BoxSide): BoardSide {
  return (boxSide * boxSide) as BoardSide;
}

/** Number of cells, `n * n`: 16, 81 or 256 (spec 5.5). */
export function cellCount(boxSide: BoxSide): number {
  const side = boxSide * boxSide;
  return side * side;
}

/** The box side whose board has `count` cells, or `null` (spec 5.5). */
export function boxSideForCellCount(count: number): BoxSide | null {
  if (count === 16) return 2;
  if (count === 81) return 3;
  if (count === 256) return 4;
  return null;
}

/** A short label for a board size: "4x4", "9x9" or "16x16". */
export function boardLabel(boxSide: BoxSide): "4x4" | "9x9" | "16x16" {
  return boxSide === 2 ? "4x4" : boxSide === 3 ? "9x9" : "16x16";
}

/** A row, a column or a box: the three kinds of unit each value appears in once (spec 5.5). */
export type UnitKind = "row" | "column" | "box";

/** One unit of the board, numbered from 0 (boxes row by row). */
export interface Unit {
  readonly kind: UnitKind;
  readonly index: number;
}

/** Precomputed indices for one board size; shared, never mutate. */
export interface Geometry {
  readonly boxSide: BoxSide;
  readonly side: BoardSide;
  readonly cellCount: number;
  /** Row of each cell. */
  readonly rowOf: Uint8Array;
  /** Column of each cell. */
  readonly columnOf: Uint8Array;
  /** Box of each cell. */
  readonly boxOf: Uint8Array;
  /** Cells of each row, left to right. */
  readonly rows: readonly (readonly number[])[];
  /** Cells of each column, top to bottom. */
  readonly columns: readonly (readonly number[])[];
  /** Cells of each box, row-major inside the box. */
  readonly boxes: readonly (readonly number[])[];
  /** For each cell, the other cells that share its row, column or box, ascending. */
  readonly peers: readonly (readonly number[])[];
}

const geometries = new Map<BoxSide, Geometry>();

/** Geometry for a box side, built once and cached. */
export function geometry(boxSide: BoxSide): Geometry {
  const cached = geometries.get(boxSide);
  if (cached) return cached;
  const side = boardSide(boxSide);
  const count = side * side;
  const rowOf = new Uint8Array(count);
  const columnOf = new Uint8Array(count);
  const boxOf = new Uint8Array(count);
  const rows: number[][] = [];
  const columns: number[][] = [];
  const boxes: number[][] = [];
  for (let u = 0; u < side; u++) {
    rows.push([]);
    columns.push([]);
    boxes.push([]);
  }
  for (let index = 0; index < count; index++) {
    const row = Math.floor(index / side);
    const column = index % side;
    const box = Math.floor(row / boxSide) * boxSide + Math.floor(column / boxSide);
    rowOf[index] = row;
    columnOf[index] = column;
    boxOf[index] = box;
    rows[row]?.push(index);
    columns[column]?.push(index);
    boxes[box]?.push(index);
  }
  const peers: number[][] = [];
  for (let index = 0; index < count; index++) {
    const set = new Set<number>([
      ...(rows[rowOf[index] ?? 0] ?? []),
      ...(columns[columnOf[index] ?? 0] ?? []),
      ...(boxes[boxOf[index] ?? 0] ?? []),
    ]);
    set.delete(index);
    peers.push([...set].sort((a, b) => a - b));
  }
  const built: Geometry = {
    boxSide,
    side,
    cellCount: count,
    rowOf,
    columnOf,
    boxOf,
    rows,
    columns,
    boxes,
    peers,
  };
  geometries.set(boxSide, built);
  return built;
}

/** Row of the cell at `index`. */
export function rowOf(boxSide: BoxSide, index: number): number {
  return Math.floor(index / boardSide(boxSide));
}

/** Column of the cell at `index`. */
export function columnOf(boxSide: BoxSide, index: number): number {
  return index % boardSide(boxSide);
}

/** Box of the cell at `index`; boxes are numbered row by row (as `sudoku-core`'s `box_of`). */
export function boxOf(boxSide: BoxSide, index: number): number {
  const side = boardSide(boxSide);
  const row = Math.floor(index / side);
  const column = index % side;
  return Math.floor(row / boxSide) * boxSide + Math.floor(column / boxSide);
}

/** Index of the cell at `row`, `column`. */
export function cellIndex(boxSide: BoxSide, row: number, column: number): number {
  return row * boardSide(boxSide) + column;
}

/** The cells of one unit. */
export function unitCells(boxSide: BoxSide, unit: Unit): readonly number[] {
  const g = geometry(boxSide);
  const list = unit.kind === "row" ? g.rows : unit.kind === "column" ? g.columns : g.boxes;
  return list[unit.index] ?? [];
}

/** The three units that contain a cell: its row, its column and its box. */
export function unitsOf(boxSide: BoxSide, index: number): readonly [Unit, Unit, Unit] {
  return [
    { kind: "row", index: rowOf(boxSide, index) },
    { kind: "column", index: columnOf(boxSide, index) },
    { kind: "box", index: boxOf(boxSide, index) },
  ];
}

/** The cells that share a row, column or box with `index` (cached). */
export function peersOf(boxSide: BoxSide, index: number): readonly number[] {
  return geometry(boxSide).peers[index] ?? [];
}

/** A new empty board. */
export function emptyCells(boxSide: BoxSide): Uint8Array {
  return new Uint8Array(cellCount(boxSide));
}

/** Whether two boards hold the same bytes. */
export function cellsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Number of non-empty cells. */
export function countFilled(cells: Uint8Array): number {
  let filled = 0;
  for (const value of cells) if (value !== 0) filled++;
  return filled;
}
