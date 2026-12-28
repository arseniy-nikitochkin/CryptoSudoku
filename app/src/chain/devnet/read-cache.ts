/**
 * Pieces of the devnet reads' cache (`reads.ts`, `solver-reads.ts`): what an
 * answer is kept with, the rule that an older answer never replaces a newer
 * one, and the running reads that callers share.
 */

import type { Address } from "@solana/kit";
import type { BountyStatus as SdkStatus } from "@sudoku-bounty/sdk";

/** How long a read serves before it is read again, and the refresh period. */
export const REFRESH_MS = 20_000;

/** The shared read of the program's bounties. */
export interface Listing {
  /** When the read started. */
  readonly at: number;
  /** The `invalidate` count when the read started. */
  readonly epoch: number;
  /** The slot the answer is at, never below the slot it was asked at. */
  readonly slot: bigint;
  readonly statuses: readonly SdkStatus[];
  readonly byAddress: ReadonlyMap<Address, SdkStatus>;
}

/** An answer, with what decides whether it still serves. */
export interface Kept<T> {
  /** When the read started. */
  readonly at: number;
  /** The `invalidate` count when the read started: an older one is kept only to be peeked at. */
  readonly epoch: number;
  /** The slot the answer is at or after: its context slot when known, else the slot asked for. */
  readonly slot: bigint;
  readonly value: T;
}

/**
 * Keeps `next` unless what is kept is at a higher slot, or at the same slot
 * and read later. Returns what is kept afterwards: the answer to give.
 */
export function keep<T>(map: Map<string, Kept<T>>, key: string, next: Kept<T>): Kept<T> {
  const current = map.get(key);
  if (
    current &&
    (current.slot > next.slot || (current.slot === next.slot && current.epoch > next.epoch))
  ) {
    return current;
  }
  map.set(key, next);
  return next;
}

/** Read at `epoch`, less than 20 seconds ago, and at or after `floor`. */
export function usable<T>(
  kept: Kept<T> | undefined,
  epoch: number,
  floor: bigint,
): kept is Kept<T> {
  return (
    kept !== undefined &&
    kept.epoch === epoch &&
    Date.now() - kept.at < REFRESH_MS &&
    kept.slot >= floor
  );
}

/** The higher of two slots. */
export function later(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

/**
 * Running reads by key, with the `invalidate` count of their callers. A caller
 * of the same count shares the run; a caller of a later count waits for it to
 * end and then starts a new one, so one read of a key runs at a time.
 */
export class Runs<T> {
  private readonly running = new Map<
    string,
    { readonly promise: Promise<T>; readonly epoch: number }
  >();

  run(key: string, epoch: number, start: () => Promise<T>): Promise<T> {
    const current = this.running.get(key);
    if (current && current.epoch === epoch) return current.promise;
    const promise = current ? current.promise.then(start, start) : start();
    const entry = { promise, epoch };
    this.running.set(key, entry);
    const clear = () => {
      if (this.running.get(key) === entry) this.running.delete(key);
    };
    promise.then(clear, clear);
    return promise;
  }
}

/** Runs `run` over `items`, at most `limit` at a time, in order of the results. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
