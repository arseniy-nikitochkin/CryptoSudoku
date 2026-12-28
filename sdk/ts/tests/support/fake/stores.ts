/**
 * Stores for the tests: a spy that logs to the world and can refuse, and a fake
 * `Storage` that can be full, silent, or throw.
 */

import {
  type SignedAttempt,
  type SolutionIdentity,
  type SolutionStore,
  SolutionStoreError,
  type StoredSolution,
} from "../../../src/index.ts";
import type { FakeWorld } from "./world.ts";

type Op = "put" | "get" | "list" | "addPending" | "clearPending" | "delete";

export interface SpyStore extends SolutionStore {
  readonly inner: SolutionStore;
  readonly ops: { op: Op; identity?: SolutionIdentity }[];
  /** Every attempt handed to `addPending`, in order. */
  readonly pendingWrites: SignedAttempt[];
  /** Makes an operation refuse with a `SolutionStoreError`; `null` stops refusing. */
  refuse(op: Op, times?: number | "always"): void;
  allow(op: Op): void;
}

export function spyStore(inner: SolutionStore, world?: FakeWorld): SpyStore {
  const refusals = new Map<Op, number>();
  const ops: SpyStore["ops"] = [];
  const pendingWrites: SignedAttempt[] = [];
  const check = (op: Op, identity?: SolutionIdentity) => {
    ops.push({ op, ...(identity ? { identity } : {}) });
    world?.log.push(`store:${op}`);
    const left = refusals.get(op) ?? 0;
    if (left > 0) {
      if (left !== Number.POSITIVE_INFINITY) refusals.set(op, left - 1);
      throw new SolutionStoreError(
        op === "put"
          ? "write"
          : op === "list" || op === "get"
            ? "read"
            : op === "delete"
              ? "delete"
              : "pending",
        `The test store refuses ${op}.`,
      );
    }
  };
  return {
    kind: inner.kind,
    inner,
    ops,
    pendingWrites,
    refuse(op, times = "always") {
      refusals.set(op, times === "always" ? Number.POSITIVE_INFINITY : times);
    },
    allow(op) {
      refusals.delete(op);
    },
    async put(e: StoredSolution) {
      check("put", e);
      return inner.put(e);
    },
    async get(identity) {
      check("get", identity);
      return inner.get(identity);
    },
    async list(filter) {
      check("list");
      return inner.list(filter);
    },
    async addPending(identity, attempt) {
      check("addPending", identity);
      pendingWrites.push(attempt);
      return inner.addPending(identity, attempt);
    },
    async clearPending(identity, signatures, landedSlot) {
      check("clearPending", identity);
      return inner.clearPending(identity, signatures, landedSlot);
    },
    async delete(identity) {
      check("delete", identity);
      return inner.delete(identity);
    },
  };
}

export interface StorageFaults {
  /** Total characters of keys and values the storage holds at most; a write beyond it throws. */
  quota?: number;
  /** `setItem` does nothing, without an error. */
  ignoreWrites?: boolean;
  /** Every `getItem` throws. */
  throwOnRead?: boolean;
  /** Every `setItem` throws. */
  throwOnWrite?: boolean;
  /** Every `removeItem` throws. */
  throwOnRemove?: boolean;
}

/** A `Storage` in memory with the failures a browser has. */
export class FakeStorage implements Storage {
  readonly faults: StorageFaults;
  private readonly map = new Map<string, string>();

  constructor(faults: StorageFaults = {}) {
    this.faults = faults;
  }

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    if (this.faults.throwOnRead) throw new DOMException("denied", "SecurityError");
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    if (this.faults.throwOnRemove) throw new DOMException("denied", "SecurityError");
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.faults.throwOnWrite) throw new DOMException("denied", "SecurityError");
    if (this.faults.ignoreWrites) return;
    if (this.faults.quota !== undefined) {
      let used = 0;
      for (const [k, v] of this.map) if (k !== key) used += k.length + v.length;
      if (used + key.length + value.length > this.faults.quota) {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
    }
    this.map.set(key, value);
  }

  [name: string]: unknown;
}
