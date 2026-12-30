/**
 * Keeps a solver's solutions between commit and reveal (spec 7.2 "Solution
 * storage", 8 "Stored solutions").
 *
 * - Each entry records the solution, its commitment, the bounty and solver
 *   addresses and the bounty's `created_slot` at the commit. The commitment
 *   and that slot identify it: the commitment does not bind `created_slot`, so
 *   a re-created bounty with the same solver and solution gives the same
 *   commitment.
 * - A write never touches an entry with another identity, and a write the
 *   browser refuses leaves every earlier copy in place; the new entry is then
 *   kept in this page's memory.
 * - Entries written by the earlier version of this store, one per bounty and
 *   solver under `sudoku-bounty/solution/v1/`, are read too, so that nobody
 *   loses a stored solution on upgrade. They carry no `created_slot`, which is
 *   reported as null and matches any slot.
 *
 * The browser store uses `localStorage` and falls back to memory, entry by
 * entry, when storage is missing (server rendering) or refuses a write
 * (private mode, quota). It asks the browser once to keep its storage
 * (`navigator.storage.persist()`). Storage is read at call time, never at
 * import, and every access to it is guarded. The solution never leaves the
 * browser (spec 8).
 */

import type { Address } from "@solana/kit";
import { type BoxSide, isBoxSide } from "../sudoku/board.ts";
import { fromHex, toHex } from "./commitment.ts";
import type { SolutionStorageKind } from "./types.ts";

export type { SolutionStorageKind } from "./types.ts";

/** One stored solution. */
export interface StoredSolution {
  readonly bounty: Address;
  readonly solver: Address;
  readonly boxSide: BoxSide;
  readonly solution: Uint8Array;
  /** Hex of the commitment, lower case. */
  readonly commitment: string;
  /**
   * The bounty's `created_slot` at the commit. With the commitment it
   * identifies the entry. Null, or absent, for an entry stored by the earlier
   * version of the app, which did not record it.
   */
  readonly bountyCreatedSlot?: number | null;
  /** Local `Date.now()` when stored. */
  readonly storedAt: number;
}

/** What identifies an entry of one bounty and solver. */
export interface SolutionIdentity {
  /** Hex of the commitment. */
  readonly commitment: string;
  /** The bounty's `created_slot` at the commit; null when not recorded. */
  readonly bountyCreatedSlot: number | null;
}

/** What `put` did. */
export interface PutResult {
  /** Where the entry of this identity is kept now. */
  readonly storage: SolutionStorageKind;
  /** False when an entry with the same identity was already stored: it was kept as it was. */
  readonly created: boolean;
}

/** The interface of spec 7.2; the SDK will offer memory, file and browser-storage implementations. */
export interface SolutionStore {
  /** Where the next new entry would be kept. */
  readonly kind: () => SolutionStorageKind;
  /**
   * The entry of `(bounty, solver)` with this identity: the one recorded with
   * this slot, else one with this commitment and no recorded slot. Without an
   * identity, the newest entry of `(bounty, solver)`.
   */
  get(bounty: Address, solver: Address, id?: SolutionIdentity): Promise<StoredSolution | null>;
  /** Where the entry `get` would return is kept, or null when there is none. */
  where(
    bounty: Address,
    solver: Address,
    id?: SolutionIdentity,
  ): Promise<SolutionStorageKind | null>;
  /** Every entry of `(bounty, solver)`, newest first. */
  entries(bounty: Address, solver: Address): Promise<readonly StoredSolution[]>;
  /** Keeps `entry` under its identity. An entry with the same identity already stored is kept as it is. */
  put(entry: StoredSolution): Promise<PutResult>;
  /**
   * Deletes the entry with exactly this identity: an entry without a recorded
   * slot is deleted only by an identity whose slot is null. Without an
   * identity, every entry of `(bounty, solver)`.
   */
  delete(bounty: Address, solver: Address, id?: SolutionIdentity): Promise<void>;
  /** Every entry of one solver. */
  list(solver: Address): Promise<readonly StoredSolution[]>;
  /** Removes every entry of this store's namespace. */
  clear(): Promise<void>;
}

/** The identity of a stored entry. */
export function identityOf(entry: StoredSolution): SolutionIdentity {
  return { commitment: entry.commitment, bountyCreatedSlot: entry.bountyCreatedSlot ?? null };
}

/** Whether `entry` is the one `id` asks for: the same commitment, and the same slot or none recorded. */
export function entryMatches(entry: StoredSolution, id: SolutionIdentity): boolean {
  const slot = entry.bountyCreatedSlot ?? null;
  return (
    entry.commitment === id.commitment.toLowerCase() &&
    (slot === null || slot === id.bountyCreatedSlot)
  );
}

function sameIdentity(entry: StoredSolution, id: SolutionIdentity): boolean {
  return (
    entry.commitment === id.commitment.toLowerCase() &&
    (entry.bountyCreatedSlot ?? null) === id.bountyCreatedSlot
  );
}

/** The best entry for `id`: one recorded with its slot, else one with no slot recorded. */
function pick(entries: readonly StoredSolution[], id: SolutionIdentity): StoredSolution | null {
  return (
    entries.find((e) => sameIdentity(e, id)) ?? entries.find((e) => entryMatches(e, id)) ?? null
  );
}

function newestFirst(entries: StoredSolution[]): StoredSolution[] {
  return entries.sort((a, b) => b.storedAt - a.storedAt);
}

function identityKey(id: SolutionIdentity): string {
  return `${id.commitment.toLowerCase()}/${id.bountyCreatedSlot ?? "-"}`;
}

interface SerializedEntry {
  readonly bounty: string;
  readonly solver: string;
  readonly boxSide: number;
  readonly solution: string;
  readonly commitment: string;
  readonly bountyCreatedSlot?: number | null;
  readonly storedAt: number;
}

interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): StorageLike | null {
  try {
    const storage = (globalThis as { localStorage?: StorageLike }).localStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

function serialize(entry: StoredSolution): string {
  const value: SerializedEntry = {
    bounty: entry.bounty,
    solver: entry.solver,
    boxSide: entry.boxSide,
    solution: toHex(entry.solution),
    commitment: entry.commitment,
    bountyCreatedSlot: entry.bountyCreatedSlot ?? null,
    storedAt: entry.storedAt,
  };
  return JSON.stringify(value);
}

/** What a storage key says the entry under it must be. */
interface KeyClaims {
  readonly bounty: Address;
  readonly solver: Address;
  /** For a key of the current format: the identity it is stored under. */
  readonly id: SolutionIdentity | null;
}

/**
 * An entry read back, or null when it is unreadable or does not belong to
 * its key: another bounty, solver or identity, a board size outside 5.5, a
 * solution that is not `n * n` bytes, or a commitment that is not 32 bytes of
 * hex.
 */
function deserialize(text: string, claims: KeyClaims): StoredSolution | null {
  try {
    const v = JSON.parse(text) as Partial<SerializedEntry> | null;
    if (typeof v !== "object" || v === null) return null;
    if (v.bounty !== claims.bounty || v.solver !== claims.solver) return null;
    if (typeof v.boxSide !== "number" || !isBoxSide(v.boxSide)) return null;
    if (typeof v.solution !== "string" || typeof v.commitment !== "string") return null;
    if (typeof v.storedAt !== "number" || !Number.isFinite(v.storedAt)) return null;
    const slot = v.bountyCreatedSlot ?? null;
    if (slot !== null && !(Number.isSafeInteger(slot) && slot >= 0)) return null;
    const solution = fromHex(v.solution);
    if (solution.length !== v.boxSide ** 4) return null;
    if (fromHex(v.commitment).length !== 32) return null;
    const entry: StoredSolution = {
      bounty: claims.bounty,
      solver: claims.solver,
      boxSide: v.boxSide,
      solution,
      commitment: v.commitment.toLowerCase(),
      bountyCreatedSlot: slot,
      storedAt: v.storedAt,
    };
    if (claims.id && !sameIdentity(entry, claims.id)) return null;
    return entry;
  } catch {
    return null;
  }
}

/** Options of the stores. */
export interface SolutionStoreOptions {
  /** Separates networks: "simulation" or "devnet". Default "simulation". */
  readonly namespace?: string;
}

/** A store that lives only as long as the page. */
export function createMemorySolutionStore(options: SolutionStoreOptions = {}): SolutionStore {
  const namespace = options.namespace ?? "simulation";
  const map = new Map<string, StoredSolution>();
  const pairKey = (bounty: Address, solver: Address) => `${namespace}/${bounty}/${solver}/`;
  const key = (bounty: Address, solver: Address, id: SolutionIdentity) =>
    `${pairKey(bounty, solver)}${identityKey(id)}`;
  const ofPair = (bounty: Address, solver: Address) =>
    newestFirst(
      [...map.entries()].filter(([k]) => k.startsWith(pairKey(bounty, solver))).map(([, e]) => e),
    );
  return {
    kind: () => "memory",
    async get(bounty, solver, id) {
      const entries = ofPair(bounty, solver);
      return id ? pick(entries, id) : (entries[0] ?? null);
    },
    async where(bounty, solver, id) {
      return (await this.get(bounty, solver, id)) ? "memory" : null;
    },
    async entries(bounty, solver) {
      return ofPair(bounty, solver);
    },
    async put(entry) {
      const k = key(entry.bounty, entry.solver, identityOf(entry));
      if (map.has(k)) return { storage: "memory", created: false };
      map.set(k, entry);
      return { storage: "memory", created: true };
    },
    async delete(bounty, solver, id) {
      if (id) {
        map.delete(key(bounty, solver, id));
        return;
      }
      for (const k of [...map.keys()]) if (k.startsWith(pairKey(bounty, solver))) map.delete(k);
    },
    async list(solver) {
      return newestFirst([...map.values()].filter((e) => e.solver === solver));
    },
    async clear() {
      map.clear();
    },
  };
}

const PREFIX = "sudoku-bounty/solution/v2/";
/** The earlier format: one entry per bounty and solver. Read, and deleted, but never written. */
const LEGACY_PREFIX = "sudoku-bounty/solution/v1/";

const PROBE_KEY = "sudoku-bounty/probe";
/** Longer than any stored entry: 256 cells as hex is 512 characters, plus keys, hashes and pending commits. */
const PROBE_LENGTH = 4096;

/**
 * Where a solution would be kept right now: "local-storage" when a test value
 * can be written, read back and removed, else "memory". Used to ask the person
 * before a commit is signed (spec 8 "Warnings"). The browser's storage when
 * none is given.
 */
export function probeStorage(
  storage: Pick<StorageLike, "getItem" | "setItem" | "removeItem"> | null = browserStorage(),
): SolutionStorageKind {
  if (storage === null) return "memory";
  try {
    // As long as the longest entry (a 16x16 solution as hex with its records, under 2 KiB), so a
    // nearly full storage that would refuse an entry refuses the probe too.
    const value = "p".repeat(PROBE_LENGTH);
    storage.setItem(PROBE_KEY, value);
    const back = storage.getItem(PROBE_KEY);
    storage.removeItem(PROBE_KEY);
    return back === value ? "local-storage" : "memory";
  } catch {
    return "memory";
  }
}

/** Asks once per page that the browser keep this origin's storage (spec 8). The devnet adapter asks through it too. */
let persistAsked = false;
export function askToPersist(): void {
  if (persistAsked) return;
  persistAsked = true;
  try {
    const storage = (
      globalThis as { navigator?: { storage?: { persist?: () => Promise<boolean> } } }
    ).navigator?.storage;
    void storage?.persist?.().catch(() => {
      // A refusal changes nothing: the entry is kept either way.
    });
  } catch {
    // No StorageManager: nothing to ask.
  }
}

/**
 * `localStorage` under
 * `sudoku-bounty/solution/v2/<namespace>/<bounty>/<solver>/<commitment>/<created_slot>`,
 * with a memory fallback, reading the earlier
 * `sudoku-bounty/solution/v1/<namespace>/<bounty>/<solver>` too.
 */
export function createBrowserSolutionStore(options: SolutionStoreOptions = {}): SolutionStore {
  const namespace = options.namespace ?? "simulation";
  const memory = createMemorySolutionStore(options);
  /** True after a refused write, until a write succeeds again. */
  let refused = false;
  const prefix = `${PREFIX}${namespace}/`;
  const legacyPrefix = `${LEGACY_PREFIX}${namespace}/`;
  const pairPrefix = (bounty: Address, solver: Address) => `${prefix}${bounty}/${solver}/`;
  const key = (bounty: Address, solver: Address, id: SolutionIdentity) =>
    `${pairPrefix(bounty, solver)}${identityKey(id)}`;
  const legacyKey = (bounty: Address, solver: Address) => `${legacyPrefix}${bounty}/${solver}`;

  const read = (storage: StorageLike, k: string): string | null => {
    try {
      return storage.getItem(k);
    } catch {
      return null;
    }
  };
  const remove = (storage: StorageLike | null, k: string): void => {
    try {
      storage?.removeItem(k);
    } catch {
      // A store that refuses to remove keeps the entry; reads still validate it.
    }
  };
  const keysStartingWith = (storage: StorageLike, start: string): string[] => {
    const keys: string[] = [];
    try {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k?.startsWith(start)) keys.push(k);
      }
    } catch {
      // Unreadable storage lists nothing.
    }
    return keys;
  };
  /** Parses a current-format key into what it claims. */
  const claimsOf = (k: string): KeyClaims | null => {
    const [bounty, solver, commitment, slotText, ...rest] = k.slice(prefix.length).split("/");
    if (!bounty || !solver || !commitment || slotText === undefined || rest.length > 0) return null;
    const slot = slotText === "-" ? null : Number(slotText);
    if (slot !== null && !(Number.isSafeInteger(slot) && slot >= 0)) return null;
    return {
      bounty: bounty as Address,
      solver: solver as Address,
      id: { commitment, bountyCreatedSlot: slot },
    };
  };
  /** The entries of `(bounty, solver)` in storage, both formats. */
  const fromStorage = (bounty: Address, solver: Address): StoredSolution[] => {
    const storage = browserStorage();
    if (!storage) return [];
    const out: StoredSolution[] = [];
    for (const k of keysStartingWith(storage, pairPrefix(bounty, solver))) {
      const claims = claimsOf(k);
      const text = claims ? read(storage, k) : null;
      const entry = claims && text !== null ? deserialize(text, claims) : null;
      if (entry) out.push(entry);
    }
    const legacy = read(storage, legacyKey(bounty, solver));
    const old = legacy === null ? null : deserialize(legacy, { bounty, solver, id: null });
    if (old && !out.some((e) => sameIdentity(e, identityOf(old)))) out.push(old);
    return out;
  };
  /**
   * The entries of `(bounty, solver)` in storage and in memory, one per
   * identity, newest first, each with where it is kept. When both hold an
   * identity, the newer copy counts; both give the same solution, which the
   * commitment binds.
   */
  const located = async (
    bounty: Address,
    solver: Address,
  ): Promise<{ readonly entry: StoredSolution; readonly kind: SolutionStorageKind }[]> => {
    const all = [
      ...fromStorage(bounty, solver).map((entry) => ({ entry, kind: "local-storage" as const })),
      ...(await memory.entries(bounty, solver)).map((entry) => ({
        entry,
        kind: "memory" as const,
      })),
    ].sort((a, b) => b.entry.storedAt - a.entry.storedAt);
    return all.filter(
      (item, i) =>
        all.findIndex((other) => sameIdentity(other.entry, identityOf(item.entry))) === i,
    );
  };
  const allOf = async (bounty: Address, solver: Address): Promise<StoredSolution[]> =>
    (await located(bounty, solver)).map((item) => item.entry);

  return {
    kind: () => (refused || !browserStorage() ? "memory" : "local-storage"),
    async get(bounty, solver, id) {
      const entries = await allOf(bounty, solver);
      return id ? pick(entries, id) : (entries[0] ?? null);
    },
    async where(bounty, solver, id) {
      const items = await located(bounty, solver);
      const entry = id
        ? pick(
            items.map((item) => item.entry),
            id,
          )
        : (items[0]?.entry ?? null);
      return items.find((item) => item.entry === entry)?.kind ?? null;
    },
    async entries(bounty, solver) {
      return allOf(bounty, solver);
    },
    async put(entry) {
      askToPersist();
      const id = identityOf(entry);
      const stored = fromStorage(entry.bounty, entry.solver).find((e) => sameIdentity(e, id));
      if (stored) return { storage: "local-storage", created: false };
      const storage = browserStorage();
      if (storage) {
        try {
          storage.setItem(key(entry.bounty, entry.solver, id), serialize(entry));
          refused = false;
          const inMemory = await memory.get(entry.bounty, entry.solver, id);
          await memory.delete(entry.bounty, entry.solver, id);
          return { storage: "local-storage", created: inMemory === null };
        } catch {
          // Refused: every earlier copy stays where it is, and this one is kept in memory.
          refused = true;
        }
      }
      return memory.put(entry);
    },
    async delete(bounty, solver, id) {
      const storage = browserStorage();
      if (!id) {
        if (storage) {
          for (const k of keysStartingWith(storage, pairPrefix(bounty, solver))) remove(storage, k);
          remove(storage, legacyKey(bounty, solver));
        }
        await memory.delete(bounty, solver);
        return;
      }
      remove(storage, key(bounty, solver, id));
      if (storage && id.bountyCreatedSlot === null) {
        const text = read(storage, legacyKey(bounty, solver));
        const old = text === null ? null : deserialize(text, { bounty, solver, id: null });
        if (old && sameIdentity(old, id)) remove(storage, legacyKey(bounty, solver));
      }
      await memory.delete(bounty, solver, id);
    },
    async list(solver) {
      const storage = browserStorage();
      const pairs = new Set<string>();
      for (const e of await memory.list(solver)) pairs.add(e.bounty);
      if (storage) {
        for (const k of keysStartingWith(storage, prefix)) {
          const claims = claimsOf(k);
          if (claims?.solver === solver) pairs.add(claims.bounty);
        }
        for (const k of keysStartingWith(storage, legacyPrefix)) {
          const [bounty, keySolver, ...rest] = k.slice(legacyPrefix.length).split("/");
          if (bounty && keySolver === solver && rest.length === 0) pairs.add(bounty);
        }
      }
      const out: StoredSolution[] = [];
      for (const bounty of pairs) out.push(...(await allOf(bounty as Address, solver)));
      return newestFirst(out);
    },
    async clear() {
      const storage = browserStorage();
      if (storage) {
        for (const k of keysStartingWith(storage, prefix)) remove(storage, k);
        for (const k of keysStartingWith(storage, legacyPrefix)) remove(storage, k);
      }
      await memory.clear();
    },
  };
}
