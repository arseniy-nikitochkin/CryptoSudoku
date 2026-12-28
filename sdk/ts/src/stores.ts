/**
 * Solution storage (spec 7.2 "Solution storage", 8 "Stored solutions").
 *
 * Between commit and reveal the solver must still have the solution. An entry
 * is identified by the bounty, the solver, the bounty's `created_slot` at
 * commit and the commitment. `put` never overwrites: an entry with another
 * identity is another entry, and one with the same identity is kept as it is.
 * The entry also records the signature and last valid block height of each
 * commit sent for it, written before the commit is sent (spec 7.2 "Pending
 * commits").
 */

import type { Address, Signature } from "@solana/kit";
import { bytesEqual, fromHex, toHex } from "./bytes.ts";
import { type SignedAttempt, SolutionStoreError } from "./errors.ts";

/** What identifies a stored solution. */
export interface SolutionIdentity {
  readonly bounty: Address;
  readonly solver: Address;
  /** The bounty's `created_slot` at the commit. */
  readonly createdSlot: bigint;
  /** The 32-byte commitment. */
  readonly commitment: Uint8Array;
}

/** A stored solution. */
export interface StoredSolution extends SolutionIdentity {
  /** The solution, `n * n` cells. */
  readonly solution: Uint8Array;
  /** Commits sent for this entry that were not yet known to have landed or expired. */
  readonly pending: readonly SignedAttempt[];
  /**
   * The slot of the latest commit for this bounty and solver known to have
   * landed. A later `commit` decides on a Bounty and a Submission read at or
   * after it (spec 7.2 "Old answers"). Absent in entries written before it was
   * recorded, and until a commit lands.
   */
  readonly landedSlot?: bigint;
}

/** Which kind of store holds the entries. */
export type SolutionStoreKind = "memory" | "browser-storage" | "file";

/**
 * Where solutions are kept. Every method rejects with `SolutionStoreError` when
 * the store refuses; the SDK then stops a commit unless memory-only was allowed.
 */
export interface SolutionStore {
  readonly kind: SolutionStoreKind;
  /**
   * Writes `entry` unless an entry with the same identity exists, which stays
   * as it is. Never touches an entry with another identity.
   *
   * @returns `created` true when this call wrote it, and the entry now stored.
   */
  put(entry: StoredSolution): Promise<{ created: boolean; entry: StoredSolution }>;
  /** The entry with this identity, or null. */
  get(identity: SolutionIdentity): Promise<StoredSolution | null>;
  /** The entries of a bounty and/or solver; all when no filter is given. */
  list(filter?: { bounty?: Address; solver?: Address }): Promise<readonly StoredSolution[]>;
  /** Adds a pending commit to an existing entry. Rejects when the entry does not exist. */
  addPending(identity: SolutionIdentity, attempt: SignedAttempt): Promise<void>;
  /**
   * Removes pending commits by signature from an existing entry, and, when
   * `landedSlot` is given, records it as the entry's `landedSlot` unless the
   * entry already holds a later one. A missing entry is not an error.
   */
  clearPending(
    identity: SolutionIdentity,
    signatures: readonly Signature[],
    landedSlot?: bigint,
  ): Promise<void>;
  /** Deletes the entry with this identity; a missing entry is not an error. */
  delete(identity: SolutionIdentity): Promise<void>;
}

/** The key of an identity, stable across stores. */
export function identityKey(identity: SolutionIdentity): string {
  return `${identity.bounty}.${identity.solver}.${identity.createdSlot}.${toHex(identity.commitment)}`;
}

/** Whether two identities are the same. */
export function sameIdentity(a: SolutionIdentity, b: SolutionIdentity): boolean {
  return (
    a.bounty === b.bounty &&
    a.solver === b.solver &&
    a.createdSlot === b.createdSlot &&
    bytesEqual(a.commitment, b.commitment)
  );
}

/** Serializes an entry to JSON text, for stores that write text. */
export function serializeEntry(entry: StoredSolution): string {
  return JSON.stringify({
    version: 1,
    bounty: entry.bounty,
    solver: entry.solver,
    createdSlot: entry.createdSlot.toString(),
    commitment: toHex(entry.commitment),
    solution: toHex(entry.solution),
    pending: entry.pending.map((p) => ({
      signature: p.signature,
      lastValidBlockHeight: p.lastValidBlockHeight.toString(),
    })),
    ...(entry.landedSlot === undefined ? {} : { landedSlot: entry.landedSlot.toString() }),
  });
}

/**
 * The entry after `clearPending`: the signatures removed and `landedSlot`
 * recorded when it is later than the one held.
 */
export function settleEntry(
  entry: StoredSolution,
  signatures: readonly Signature[],
  landedSlot?: bigint,
): StoredSolution {
  const later =
    landedSlot !== undefined && (entry.landedSlot === undefined || landedSlot > entry.landedSlot)
      ? landedSlot
      : entry.landedSlot;
  return {
    ...entry,
    pending: entry.pending.filter((p) => !signatures.includes(p.signature)),
    ...(later === undefined ? {} : { landedSlot: later }),
  };
}

/**
 * Reads an entry written by `serializeEntry`.
 *
 * @returns The entry, or null when the text is not one.
 */
export function parseEntry(text: string): StoredSolution | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (value.version !== 1) return null;
    const pending = Array.isArray(value.pending) ? value.pending : [];
    const landedSlot =
      value.landedSlot === undefined || value.landedSlot === null
        ? undefined
        : BigInt(String(value.landedSlot));
    return {
      bounty: String(value.bounty) as Address,
      solver: String(value.solver) as Address,
      createdSlot: BigInt(String(value.createdSlot)),
      commitment: fromHex(String(value.commitment)),
      solution: fromHex(String(value.solution)),
      pending: pending.map((p: { signature: unknown; lastValidBlockHeight: unknown }) => ({
        signature: String(p.signature) as Signature,
        lastValidBlockHeight: BigInt(String(p.lastValidBlockHeight)),
      })),
      ...(landedSlot === undefined ? {} : { landedSlot }),
    };
  } catch {
    return null;
  }
}

/** Whether an entry passes a `list` filter. */
export function matchesFilter(
  entry: StoredSolution,
  filter?: { bounty?: Address; solver?: Address },
): boolean {
  return (
    (filter?.bounty === undefined || entry.bounty === filter.bounty) &&
    (filter?.solver === undefined || entry.solver === filter.solver)
  );
}

function copy(entry: StoredSolution): StoredSolution {
  return {
    ...entry,
    commitment: new Uint8Array(entry.commitment),
    solution: new Uint8Array(entry.solution),
    pending: [...entry.pending],
  };
}

/** A store in the page's or process's memory. Lost when it ends. */
export function createMemorySolutionStore(): SolutionStore {
  const entries = new Map<string, StoredSolution>();
  return {
    kind: "memory",
    async put(entry) {
      const key = identityKey(entry);
      const existing = entries.get(key);
      if (existing) return { created: false, entry: copy(existing) };
      entries.set(key, copy(entry));
      return { created: true, entry: copy(entry) };
    },
    async get(identity) {
      const entry = entries.get(identityKey(identity));
      return entry ? copy(entry) : null;
    },
    async list(filter) {
      return [...entries.values()].filter((e) => matchesFilter(e, filter)).map(copy);
    },
    async addPending(identity, attempt) {
      const key = identityKey(identity);
      const entry = entries.get(key);
      if (!entry) {
        throw new SolutionStoreError("pending", "No stored solution to record a commit on.");
      }
      entries.set(key, { ...entry, pending: [...entry.pending, attempt] });
    },
    async clearPending(identity, signatures, landedSlot) {
      const key = identityKey(identity);
      const entry = entries.get(key);
      if (!entry) return;
      entries.set(key, settleEntry(entry, signatures, landedSlot));
    },
    async delete(identity) {
      entries.delete(identityKey(identity));
    },
  };
}

/**
 * A store in `localStorage` (or another `Storage`). One key per entry under
 * `prefix`. A write that the browser refuses, or that does not read back,
 * rejects with `SolutionStoreError`. The browser does not make a
 * read-then-write atomic across tabs.
 *
 * @param options.storage The `Storage` to use; default `globalThis.localStorage`.
 * @param options.prefix Key prefix; default `sudoku-bounty/solution/`.
 */
export function createBrowserSolutionStore(
  options: { storage?: Storage; prefix?: string } = {},
): SolutionStore {
  const prefix = options.prefix ?? "sudoku-bounty/solution/";
  const storage = (): Storage => {
    try {
      const found = options.storage ?? globalThis.localStorage;
      if (found) return found;
    } catch (cause) {
      throw new SolutionStoreError("read", "The browser refused access to its storage.", cause);
    }
    throw new SolutionStoreError("read", "There is no browser storage.");
  };
  const run = <T>(operation: SolutionStoreError["operation"], action: (s: Storage) => T): T => {
    try {
      return action(storage());
    } catch (error) {
      if (error instanceof SolutionStoreError) throw error;
      throw new SolutionStoreError(operation, "The browser storage refused the operation.", error);
    }
  };
  const load = (s: Storage, key: string): StoredSolution | null => {
    const text = s.getItem(prefix + key);
    return text === null ? null : parseEntry(text);
  };
  const save = (s: Storage, entry: StoredSolution): void => {
    const key = prefix + identityKey(entry);
    const text = serializeEntry(entry);
    s.setItem(key, text);
    if (s.getItem(key) !== text) throw new Error("The write did not read back.");
  };
  return {
    kind: "browser-storage",
    async put(entry) {
      return run("write", (s) => {
        const existing = load(s, identityKey(entry));
        if (existing) return { created: false, entry: existing };
        save(s, entry);
        return { created: true, entry: copy(entry) };
      });
    },
    async get(identity) {
      return run("read", (s) => load(s, identityKey(identity)));
    },
    async list(filter) {
      return run("read", (s) => {
        const out: StoredSolution[] = [];
        for (let i = 0; i < s.length; i++) {
          const key = s.key(i);
          if (key === null || !key.startsWith(prefix)) continue;
          const text = s.getItem(key);
          const entry = text === null ? null : parseEntry(text);
          if (entry && matchesFilter(entry, filter)) out.push(entry);
        }
        return out;
      });
    },
    async addPending(identity, attempt) {
      run("pending", (s) => {
        const entry = load(s, identityKey(identity));
        if (!entry) {
          throw new SolutionStoreError("pending", "No stored solution to record a commit on.");
        }
        save(s, { ...entry, pending: [...entry.pending, attempt] });
      });
    },
    async clearPending(identity, signatures, landedSlot) {
      run("pending", (s) => {
        const entry = load(s, identityKey(identity));
        if (!entry) return;
        save(s, settleEntry(entry, signatures, landedSlot));
      });
    },
    async delete(identity) {
      run("delete", (s) => s.removeItem(prefix + identityKey(identity)));
    },
  };
}
