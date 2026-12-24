/**
 * Keeps a solver's solution between commit and reveal (spec 7.2 "Solution
 * storage", 8 "The solution is stored only in this browser until reveal").
 *
 * The browser store uses `localStorage` and falls back to memory, entry by
 * entry, when storage is missing (server rendering) or refuses a write
 * (private mode, quota). A refused write does not hide what `localStorage`
 * already holds: reads keep looking there, and the copy the refused write
 * would have replaced is removed so it cannot shadow the newer one in memory.
 * Entries are keyed by network, bounty and solver. Storage is read at call
 * time, never at import, and every access to it is guarded. The solution
 * never leaves the browser (spec 8).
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
  /** Hex of the commitment that was sent, to check before revealing. */
  readonly commitment: string;
  /** Local `Date.now()` when stored. */
  readonly storedAt: number;
}

/** The interface of spec 7.2; the SDK will offer memory, file and browser-storage implementations. */
export interface SolutionStore {
  /** Where the next entry would be kept. */
  readonly kind: () => SolutionStorageKind;
  get(bounty: Address, solver: Address): Promise<StoredSolution | null>;
  /** Where the entry of `(bounty, solver)` is kept, or null when there is none. */
  where(bounty: Address, solver: Address): Promise<SolutionStorageKind | null>;
  put(entry: StoredSolution): Promise<void>;
  delete(bounty: Address, solver: Address): Promise<void>;
  /** Every entry of one solver. */
  list(solver: Address): Promise<readonly StoredSolution[]>;
  /** Removes every entry of this store's namespace. */
  clear(): Promise<void>;
}

interface SerializedEntry {
  readonly bounty: string;
  readonly solver: string;
  readonly boxSide: number;
  readonly solution: string;
  readonly commitment: string;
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
    storedAt: entry.storedAt,
  };
  return JSON.stringify(value);
}

/**
 * An entry read back, or null when it is unreadable or does not belong to
 * its key: another bounty or solver, a board size outside 5.5, a solution
 * that is not `n * n` bytes, or a commitment that is not 32 bytes of hex.
 */
function deserialize(text: string, bounty: Address, solver: Address): StoredSolution | null {
  try {
    const v = JSON.parse(text) as Partial<SerializedEntry> | null;
    if (typeof v !== "object" || v === null) return null;
    if (v.bounty !== bounty || v.solver !== solver) return null;
    if (typeof v.boxSide !== "number" || !isBoxSide(v.boxSide)) return null;
    if (typeof v.solution !== "string" || typeof v.commitment !== "string") return null;
    if (typeof v.storedAt !== "number" || !Number.isFinite(v.storedAt)) return null;
    const solution = fromHex(v.solution);
    if (solution.length !== v.boxSide ** 4) return null;
    if (fromHex(v.commitment).length !== 32) return null;
    return {
      bounty,
      solver,
      boxSide: v.boxSide,
      solution,
      commitment: v.commitment.toLowerCase(),
      storedAt: v.storedAt,
    };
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
  const key = (bounty: Address, solver: Address) => `${namespace}/${bounty}/${solver}`;
  return {
    kind: () => "memory",
    async get(bounty, solver) {
      return map.get(key(bounty, solver)) ?? null;
    },
    async where(bounty, solver) {
      return map.has(key(bounty, solver)) ? "memory" : null;
    },
    async put(entry) {
      map.set(key(entry.bounty, entry.solver), entry);
    },
    async delete(bounty, solver) {
      map.delete(key(bounty, solver));
    },
    async list(solver) {
      return [...map.values()].filter((e) => e.solver === solver);
    },
    async clear() {
      map.clear();
    },
  };
}

const PREFIX = "sudoku-bounty/solution/v1/";

/** `localStorage` under `sudoku-bounty/solution/v1/<namespace>/<bounty>/<solver>`, with a memory fallback. */
export function createBrowserSolutionStore(options: SolutionStoreOptions = {}): SolutionStore {
  const namespace = options.namespace ?? "simulation";
  const memory = createMemorySolutionStore(options);
  /** True after a refused write, until a write succeeds again. */
  let refused = false;
  const prefix = `${PREFIX}${namespace}/`;
  const key = (bounty: Address, solver: Address) => `${prefix}${bounty}/${solver}`;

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
  const keysOfNamespace = (storage: StorageLike): string[] => {
    const keys: string[] = [];
    try {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k?.startsWith(prefix)) keys.push(k);
      }
    } catch {
      // Unreadable storage lists nothing.
    }
    return keys;
  };
  const fromStorage = (bounty: Address, solver: Address): StoredSolution | null => {
    const storage = browserStorage();
    if (!storage) return null;
    const text = read(storage, key(bounty, solver));
    return text === null ? null : deserialize(text, bounty, solver);
  };

  return {
    kind: () => (refused || !browserStorage() ? "memory" : "local-storage"),
    async get(bounty, solver) {
      // A memory entry exists only when a later write was refused, so it is the newer one.
      return (await memory.get(bounty, solver)) ?? fromStorage(bounty, solver);
    },
    async where(bounty, solver) {
      if (await memory.where(bounty, solver)) return "memory";
      return fromStorage(bounty, solver) ? "local-storage" : null;
    },
    async put(entry) {
      const storage = browserStorage();
      const k = key(entry.bounty, entry.solver);
      if (storage) {
        try {
          storage.setItem(k, serialize(entry));
          refused = false;
          await memory.delete(entry.bounty, entry.solver);
          return;
        } catch {
          refused = true;
          // The older copy would otherwise be read once the page reloads and memory is gone.
          remove(storage, k);
        }
      }
      await memory.put(entry);
    },
    async delete(bounty, solver) {
      remove(browserStorage(), key(bounty, solver));
      await memory.delete(bounty, solver);
    },
    async list(solver) {
      const fromMemory = await memory.list(solver);
      const storage = browserStorage();
      if (!storage) return fromMemory;
      const inMemory = new Set(fromMemory.map((e) => e.bounty));
      const stored: StoredSolution[] = [];
      for (const k of keysOfNamespace(storage)) {
        const [bounty, keySolver] = k.slice(prefix.length).split("/");
        if (!bounty || keySolver !== solver || inMemory.has(bounty as Address)) continue;
        const text = read(storage, k);
        const entry = text === null ? null : deserialize(text, bounty as Address, solver);
        if (entry) stored.push(entry);
      }
      return [...stored, ...fromMemory];
    },
    async clear() {
      const storage = browserStorage();
      if (storage) for (const k of keysOfNamespace(storage)) remove(storage, k);
      await memory.clear();
    },
  };
}
