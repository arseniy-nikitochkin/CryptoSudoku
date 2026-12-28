/**
 * Boards for the tests, built independently of the app's engine: a
 * pattern-based solved grid, relabelled and shuffled from a small seeded
 * generator, so a bug in the engine cannot hide in its own test data.
 */

export type Side = 2 | 3 | 4;
export const SIDES: readonly Side[] = [2, 3, 4];

export function n(box: Side): number {
  return box * box;
}
export function cellsOf(box: Side): number {
  return n(box) * n(box);
}

/** mulberry32. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], next: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [items[i], items[j]] = [items[j] as T, items[i] as T];
  }
  return items;
}

function linePerm(box: number, next: () => number): number[] {
  const bands = shuffle(
    Array.from({ length: box }, (_, i) => i),
    next,
  );
  const out: number[] = [];
  for (const band of bands) {
    const inner = shuffle(
      Array.from({ length: box }, (_, i) => i),
      next,
    );
    for (const i of inner) out.push(band * box + i);
  }
  return out;
}

/** A valid solved board for `seed`. */
export function solved(box: Side, seed: number): Uint8Array {
  const next = rng(seed);
  const side = n(box);
  const digits = shuffle(
    Array.from({ length: side }, (_, i) => i + 1),
    next,
  );
  const rows = linePerm(box, next);
  const cols = linePerm(box, next);
  const out = new Uint8Array(side * side);
  let k = 0;
  for (const r of rows)
    for (const c of cols)
      out[k++] = digits[(box * (r % box) + Math.floor(r / box) + c) % side] as number;
  return out;
}

/** Keeps each cell of `board` with probability `keep`. */
export function subset(board: Uint8Array, keep: number, seed: number): Uint8Array {
  const next = rng(seed);
  return board.map((v) => (next() < keep ? v : 0));
}

/** A well-known 9x9 puzzle with exactly one solution, and that solution. */
export const PUZZLE_9 =
  "530070000600195000098000060800060003400803001700020006060000280000419005000080079";
export const SOLUTION_9 =
  "534678912672195348198342567859761423426853791713924856961537284287419635345286179";

export function fromDigits(text: string): Uint8Array {
  return Uint8Array.from(text, (ch) => Number(ch));
}

/** Independent validity check: every unit holds 1..n once. */
export function isValidSolution(box: Side, cells: Uint8Array): boolean {
  const side = n(box);
  if (cells.length !== side * side) return false;
  const units: number[][] = [];
  for (let u = 0; u < side; u++) {
    const row: number[] = [];
    const col: number[] = [];
    const bx: number[] = [];
    for (let i = 0; i < side; i++) {
      row.push(u * side + i);
      col.push(i * side + u);
      const br = Math.floor(u / box) * box + Math.floor(i / box);
      const bc = (u % box) * box + (i % box);
      bx.push(br * side + bc);
    }
    units.push(row, col, bx);
  }
  return units.every((cellsInUnit) => {
    const seen = new Set(cellsInUnit.map((i) => cells[i]));
    return (
      seen.size === side && [...seen].every((v) => (v as number) >= 1 && (v as number) <= side)
    );
  });
}
