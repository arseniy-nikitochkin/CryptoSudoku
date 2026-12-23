/**
 * Keeps a solver's solution between commit and reveal (spec 7.2 "Solution
 * storage", 8 "The solution is stored only in this browser until reveal").
 *
 * The browser store uses `localStorage` and falls back to memory when storage
 * is missing (server rendering) or refuses to write (private mode, quota).
 * Entries are keyed by network, bounty and solver. Storage is read at call
 * time, never at import. The solution never leaves the browser (spec 8).
 */

import type { Address } from "@solana/kit";
import type { BoxSide } from "../sudoku/board.ts";
import { fromHex, toHex } from "./commitment.ts";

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

/** Where the store keeps entries right now. */
export type SolutionStorageKind = "local-storage" | "memory";

/** The interface of spec 7.2; the SDK will offer memory, file and browser-storage implementations. */
export interface SolutionStore {
  readonly kind: () => SolutionStorageKind;
  get(bounty: Address, solver: Address): Promise<StoredSolution | null>;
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

function deserialize(text: string): StoredSolution | null {
  try {
    const v = JSON.parse(text) as SerializedEntry;
    if (v.boxSide !== 2 && v.boxSide !== 3 && v.boxSide !== 4) return null;
    return {
      bounty: v.bounty as Address,
      solver: v.solver as Address,
      boxSide: v.boxSide,
      solution: fromHex(v.solution),
      commitment: v.commitment,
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
  let fellBack = false;
  const key = (bounty: Address, solver: Address) => `${PREFIX}${namespace}/${bounty}/${solver}`;
  const usable = (): StorageLike | null => (fellBack ? null : browserStorage());
  const keysOfNamespace = (storage: StorageLike): string[] => {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(`${PREFIX}${namespace}/`)) keys.push(k);
    }
    return keys;
  };
  return {
    kind: () => (usable() ? "local-storage" : "memory"),
    async get(bounty, solver) {
      const storage = usable();
      if (!storage) return memory.get(bounty, solver);
      const text = storage.getItem(key(bounty, solver));
      return text === null ? memory.get(bounty, solver) : deserialize(text);
    },
    async put(entry) {
      const storage = usable();
      if (storage) {
        try {
          storage.setItem(key(entry.bounty, entry.solver), serialize(entry));
          return;
        } catch {
          fellBack = true;
        }
      }
      await memory.put(entry);
    },
    async delete(bounty, solver) {
      usable()?.removeItem(key(bounty, solver));
      await memory.delete(bounty, solver);
    },
    async list(solver) {
      const storage = usable();
      const fromMemory = await memory.list(solver);
      if (!storage) return fromMemory;
      const stored = keysOfNamespace(storage)
        .map((k) => deserialize(storage.getItem(k) ?? ""))
        .filter((e): e is StoredSolution => e !== null && e.solver === solver);
      return [...stored, ...fromMemory];
    },
    async clear() {
      const storage = usable();
      if (storage) for (const k of keysOfNamespace(storage)) storage.removeItem(k);
      await memory.clear();
    },
  };
}
