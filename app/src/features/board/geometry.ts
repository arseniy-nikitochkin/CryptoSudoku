import type { BoardSide, BoxSide, MoveDirection, UnitKind, UnitRef } from "./types.ts";

/*
 * Positions on a board: rows, columns, boxes and peers. Cells are numbered row
 * by row from 0 (spec 5.5). This is layout, not the rules engine: the only rule
 * here is whether a full unit holds each value once, used to time the
 * completion animations.
 */

/** Precomputed positions for one board size. */
export type Geometry = {
  boxSide: BoxSide;
  side: BoardSide;
  cellCount: number;
  rowOf: Uint8Array;
  colOf: Uint8Array;
  boxOf: Uint8Array;
  /** Cell indices of each row, column and box. */
  units: Record<UnitKind, number[][]>;
};

const cache = new Map<BoxSide, Geometry>();

/** Board side for a box side: 4, 9 or 16. */
export function sideOf(boxSide: BoxSide): BoardSide {
  return (boxSide * boxSide) as BoardSide;
}

/** Box side for a board side: 2, 3 or 4. */
export function boxSideOf(side: BoardSide): BoxSide {
  return (side === 4 ? 2 : side === 9 ? 3 : 4) as BoxSide;
}

/** Whether a number is a supported box side. */
export function isBoxSide(value: number): value is BoxSide {
  return value === 2 || value === 3 || value === 4;
}

/** Positions for a board with this box side. Computed once per size. */
export function geometry(boxSide: BoxSide): Geometry {
  const cached = cache.get(boxSide);
  if (cached) return cached;
  const side = sideOf(boxSide);
  const cellCount = side * side;
  const rowOf = new Uint8Array(cellCount);
  const colOf = new Uint8Array(cellCount);
  const boxOf = new Uint8Array(cellCount);
  const units: Record<UnitKind, number[][]> = {
    row: Array.from({ length: side }, () => []),
    column: Array.from({ length: side }, () => []),
    box: Array.from({ length: side }, () => []),
  };
  for (let i = 0; i < cellCount; i++) {
    const r = Math.floor(i / side);
    const c = i % side;
    const b = Math.floor(r / boxSide) * boxSide + Math.floor(c / boxSide);
    rowOf[i] = r;
    colOf[i] = c;
    boxOf[i] = b;
    units.row[r]?.push(i);
    units.column[c]?.push(i);
    units.box[b]?.push(i);
  }
  const made: Geometry = { boxSide, side, cellCount, rowOf, colOf, boxOf, units };
  cache.set(boxSide, made);
  return made;
}

/** The row, the column and the box that hold a cell. */
export function unitsOfCell(g: Geometry, index: number): UnitRef[] {
  return [
    { kind: "row", index: g.rowOf[index] ?? 0 },
    { kind: "column", index: g.colOf[index] ?? 0 },
    { kind: "box", index: g.boxOf[index] ?? 0 },
  ];
}

/** Cell indices of a unit. */
export function unitCells(g: Geometry, unit: UnitRef): readonly number[] {
  return g.units[unit.kind][unit.index] ?? [];
}

/** Whether two different cells share a row, a column or a box. */
export function arePeers(g: Geometry, a: number, b: number): boolean {
  return (
    a !== b && (g.rowOf[a] === g.rowOf[b] || g.colOf[a] === g.colOf[b] || g.boxOf[a] === g.boxOf[b])
  );
}

/** Whether a unit is full and holds each value from 1 to n exactly once. */
export function unitIsComplete(cells: ArrayLike<number>, g: Geometry, unit: UnitRef): boolean {
  let seen = 0;
  for (const i of unitCells(g, unit)) {
    const v = cells[i] ?? 0;
    if (v < 1 || v > g.side) return false;
    const bit = 1 << (v - 1);
    if (seen & bit) return false;
    seen |= bit;
  }
  return true;
}

/** Whether every cell is filled and every unit is complete. */
export function boardIsSolved(cells: ArrayLike<number>, g: Geometry): boolean {
  for (let i = 0; i < g.cellCount; i++) if (!cells[i]) return false;
  for (let k = 0; k < g.side; k++) {
    if (!unitIsComplete(cells, g, { kind: "row", index: k })) return false;
    if (!unitIsComplete(cells, g, { kind: "column", index: k })) return false;
    if (!unitIsComplete(cells, g, { kind: "box", index: k })) return false;
  }
  return true;
}

/** Units of `index` in which its value appears more than once. */
export function repeatsAt(cells: ArrayLike<number>, g: Geometry, index: number): UnitRef[] {
  const v = cells[index] ?? 0;
  if (!v) return [];
  return unitsOfCell(g, index).filter((unit) => {
    let count = 0;
    for (const i of unitCells(g, unit)) if (cells[i] === v) count++;
    return count > 1;
  });
}

/**
 * The cell the selection moves to. Arrows stop at the edges. With `toEmpty`,
 * an arrow skips filled cells and stops on the next empty one in that
 * direction, or stays put when there is none.
 */
export function moveTarget(
  g: Geometry,
  from: number,
  direction: MoveDirection,
  toEmpty: boolean,
  cells: ArrayLike<number>,
): number {
  const n = g.side;
  const r = g.rowOf[from] ?? 0;
  const c = g.colOf[from] ?? 0;
  switch (direction) {
    case "row-start":
      return r * n;
    case "row-end":
      return r * n + n - 1;
    case "first":
      return 0;
    case "last":
      return g.cellCount - 1;
    case "previous":
      return from > 0 ? from - 1 : from;
  }
  const [dr, dc] =
    direction === "up"
      ? [-1, 0]
      : direction === "down"
        ? [1, 0]
        : direction === "left"
          ? [0, -1]
          : [0, 1];
  let row = r + dr;
  let col = c + dc;
  while (row >= 0 && row < n && col >= 0 && col < n) {
    const i = row * n + col;
    if (!toEmpty || !cells[i]) return i;
    row += dr;
    col += dc;
  }
  return from;
}

/** One-based name of a unit, as read to people: "Row 3", "Box 4". */
export function unitName(unit: UnitRef): string {
  const name = unit.kind === "row" ? "Row" : unit.kind === "column" ? "Column" : "Box";
  return `${name} ${unit.index + 1}`;
}

/** One-based position of a cell, as read to people: "row 3, column 5". */
export function cellName(g: Geometry, index: number): string {
  return `row ${(g.rowOf[index] ?? 0) + 1}, column ${(g.colOf[index] ?? 0) + 1}`;
}
