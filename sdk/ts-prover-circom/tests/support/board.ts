/**
 * The board rules written again from the specification (15.3, 15.12), for the
 * tests: which cells see each other, a valid grid, how givens are packed, and a
 * grid that breaks exactly one rule.
 */

export const BOX_SIDES = [2, 3, 4] as const;
export type Box = (typeof BOX_SIDES)[number];

export const NAMES: Readonly<Record<Box, string>> = { 2: "4x4", 3: "9x9", 4: "16x16" };

export function sees(box: number, i: number, j: number): boolean {
  const n = box * box;
  const [ri, ci, rj, cj] = [Math.floor(i / n), i % n, Math.floor(j / n), j % n];
  if (ri === rj || ci === cj) return true;
  return (
    Math.floor(ri / box) === Math.floor(rj / box) && Math.floor(ci / box) === Math.floor(cj / box)
  );
}

/** The same valid grid as the program's fixtures. */
export function solution(box: number): number[] {
  const n = box * box;
  const cells: number[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) cells.push(((box * (r % box) + Math.floor(r / box) + c) % n) + 1);
  }
  return cells;
}

/** Every third cell of the grid is a given, as in the program's fixtures. */
export function givensOf(cells: readonly number[]): number[] {
  return cells.map((cell, i) => (i % 3 === 0 ? cell : 0));
}

export function conflicts(box: number, cells: readonly number[]): number {
  let count = 0;
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      if (cells[i] === cells[j] && sees(box, i, j)) count++;
    }
  }
  return count;
}

/** Chunks of 31 bytes, each read as a little-endian number (spec 15.3). */
export function pack(bytes: readonly (number | bigint)[]): bigint[] {
  const out: bigint[] = [];
  for (let start = 0; start < bytes.length; start += 31) {
    let value = 0n;
    bytes.slice(start, start + 31).forEach((byte, k) => {
      value += BigInt(byte) << BigInt(8 * k);
    });
    out.push(value);
  }
  return out;
}

export function walletBytes(seed = 3): number[] {
  return Array.from({ length: 32 }, (_, i) => (seed + 7 * i) % 256);
}

/** The pairs of cells that see each other, and those that do not, thinned by a stride each. */
export function pairs(box: number, seeStride: number, otherStride: number) {
  const cells = box ** 4;
  const see: [number, number][] = [];
  const other: [number, number][] = [];
  let nSee = 0;
  let nOther = 0;
  for (let i = 0; i < cells; i++) {
    for (let j = i + 1; j < cells; j++) {
      if (sees(box, i, j)) {
        if (nSee++ % seeStride === 0) see.push([i, j]);
      } else if (nOther++ % otherStride === 0) other.push([i, j]);
    }
  }
  return { see, other };
}

/**
 * A grid of values 1 to n in which cells i and j are equal and every other pair
 * that sees each other differs, or null. It colours the board's graph with the
 * two cells made one node, trying the values of `guide` first.
 */
export function merged(
  box: number,
  i: number,
  j: number,
  guide: readonly number[],
): number[] | null {
  const cells = box ** 4;
  const n = box * box;
  const node = Array.from({ length: cells }, (_, c) => c);
  node[j] = i;
  const adjacent: Set<number>[] = Array.from({ length: cells }, () => new Set());
  for (let a = 0; a < cells; a++) {
    for (let b = a + 1; b < cells; b++) {
      const [na, nb] = [node[a] as number, node[b] as number];
      if (sees(box, a, b) && na !== nb) {
        adjacent[na]?.add(nb);
        adjacent[nb]?.add(na);
      }
    }
  }
  const colour = new Array<number>(cells).fill(0);
  let budget = 200_000;
  const search = (): boolean => {
    let best = -1;
    let bestFree = Number.POSITIVE_INFINITY;
    let bestTaken = new Set<number>();
    for (let c = 0; c < cells; c++) {
      if (node[c] !== c || colour[c] !== 0) continue;
      const taken = new Set<number>();
      for (const other of adjacent[c] as Set<number>)
        if (colour[other] !== 0) taken.add(colour[other] as number);
      const free = n - taken.size;
      if (free < bestFree) [best, bestFree, bestTaken] = [c, free, taken];
    }
    if (best < 0) return true;
    if (--budget < 0 || bestFree === 0) return false;
    const first = guide[best] as number;
    const order = [first, ...Array.from({ length: n }, (_, v) => v + 1).filter((v) => v !== first)];
    for (const value of order) {
      if (bestTaken.has(value)) continue;
      colour[best] = value;
      if (search()) return true;
      colour[best] = 0;
    }
    return false;
  };
  if (!search()) return null;
  return node.map((representative) => colour[representative] as number);
}
