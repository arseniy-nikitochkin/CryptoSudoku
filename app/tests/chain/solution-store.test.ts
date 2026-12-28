/**
 * The browser solution store (spec 7.2 "Solution storage": between commit and
 * reveal the solver must still have the solution; 8: it is kept only in this
 * browser). A refused or failing storage must never lose or hide an entry, and
 * an entry that does not belong to its key must never be handed back.
 */

import { type Address, getAddressDecoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserSolutionStore,
  createMemorySolutionStore,
  type SolutionStore,
  type StoredSolution,
  toHex,
} from "../../src/chain/index.ts";

/** A storage the test can make refuse. */
class FakeStorage {
  readonly map = new Map<string, string>();
  failSet = false;
  failGet = false;
  failRemove = false;
  failEnumerate = false;
  get length(): number {
    if (this.failEnumerate) throw new Error("enumeration refused");
    return this.map.size;
  }
  key(index: number): string | null {
    if (this.failEnumerate) throw new Error("enumeration refused");
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    if (this.failGet) throw new Error("read refused");
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    if (this.failRemove) throw new Error("remove refused");
    this.map.delete(key);
  }
}

function address(seed: number): Address {
  const bytes = new Uint8Array(32);
  bytes[0] = seed;
  bytes[31] = 0x42;
  return getAddressDecoder().decode(bytes);
}

const BOUNTY_A = address(1);
const BOUNTY_B = address(2);
const SOLVER = address(3);
const OTHER_SOLVER = address(4);

function entry(over: Partial<StoredSolution> = {}): StoredSolution {
  const solution = new Uint8Array(16);
  for (let i = 0; i < 16; i++) solution[i] = (i % 4) + 1;
  return {
    bounty: BOUNTY_A,
    solver: SOLVER,
    boxSide: 2,
    solution,
    commitment: toHex(new Uint8Array(32).fill(7)),
    storedAt: 1_000,
    ...over,
  };
}

/** The exact serialized form of an entry, for planting corrupt copies. */
function planted(e: StoredSolution, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    bounty: e.bounty,
    solver: e.solver,
    boxSide: e.boxSide,
    solution: toHex(e.solution),
    commitment: e.commitment,
    storedAt: e.storedAt,
    ...over,
  });
}

let storage: FakeStorage;
let store: SolutionStore;

/** The one storage key that holds an entry. */
function keyOf(
  bounty: Address,
  solver: Address,
  commitment: string = entry().commitment,
  slot: number | null = null,
): string {
  return `sudoku-bounty/solution/v2/test/${bounty}/${solver}/${commitment}/${slot ?? "-"}`;
}

/** The earlier format, one entry per bounty and solver, which the store still reads. */
function legacyKeyOf(bounty: Address, solver: Address): string {
  return `sudoku-bounty/solution/v1/test/${bounty}/${solver}`;
}

beforeEach(() => {
  storage = new FakeStorage();
  vi.stubGlobal("localStorage", storage);
  store = createBrowserSolutionStore({ namespace: "test" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("where an entry is kept", () => {
  it("reports local-storage, memory or nothing, and kind() follows the last write", async () => {
    expect(await store.where(BOUNTY_A, SOLVER)).toBeNull();
    expect(store.kind()).toBe("local-storage");
    await store.put(entry());
    expect(await store.where(BOUNTY_A, SOLVER)).toBe("local-storage");
    storage.failSet = true;
    await store.put(entry({ bounty: BOUNTY_B }));
    expect(await store.where(BOUNTY_B, SOLVER)).toBe("memory");
    // The first entry is still where it was.
    expect(await store.where(BOUNTY_A, SOLVER)).toBe("local-storage");
    expect(store.kind()).toBe("memory");
    storage.failSet = false;
    // The same identity again does not write, so kind() keeps what the last write said.
    await store.put(entry());
    expect(store.kind()).toBe("memory");
    await store.put(entry({ commitment: toHex(new Uint8Array(32).fill(8)) }));
    expect(store.kind()).toBe("local-storage");
  });

  it("is memory only for every entry when the browser has no storage", async () => {
    vi.stubGlobal("localStorage", undefined);
    const bare = createBrowserSolutionStore({ namespace: "test" });
    expect(bare.kind()).toBe("memory");
    await bare.put(entry());
    expect(await bare.where(BOUNTY_A, SOLVER)).toBe("memory");
    expect((await bare.get(BOUNTY_A, SOLVER))?.commitment).toBe(entry().commitment);
  });

  it("the memory store keeps the first copy when the same identity is put again", async () => {
    const memory = createMemorySolutionStore({ namespace: "test" });
    expect(await memory.put(entry({ storedAt: 1 }))).toEqual({ storage: "memory", created: true });
    expect(await memory.put(entry({ storedAt: 2 }))).toEqual({ storage: "memory", created: false });
    expect((await memory.get(BOUNTY_A, SOLVER))?.storedAt).toBe(1);
  });

  it("the memory store reports memory", async () => {
    const memory = createMemorySolutionStore({ namespace: "test" });
    expect(await memory.where(BOUNTY_A, SOLVER)).toBeNull();
    await memory.put(entry());
    expect(await memory.where(BOUNTY_A, SOLVER)).toBe("memory");
  });
});

describe("after a refused write", () => {
  it("existing entries stay readable, listable and deletable", async () => {
    const first = entry();
    await store.put(first);
    storage.failSet = true;
    const second = entry({ bounty: BOUNTY_B, storedAt: 2_000 });
    await store.put(second);

    expect((await store.get(BOUNTY_A, SOLVER))?.storedAt).toBe(1_000);
    expect((await store.get(BOUNTY_B, SOLVER))?.storedAt).toBe(2_000);
    const listed = await store.list(SOLVER);
    expect(listed.map((e) => e.bounty).sort()).toEqual([BOUNTY_A, BOUNTY_B].sort());

    await store.delete(BOUNTY_A, SOLVER);
    expect(storage.map.has(keyOf(BOUNTY_A, SOLVER))).toBe(false);
    expect(await store.get(BOUNTY_A, SOLVER)).toBeNull();
    await store.delete(BOUNTY_B, SOLVER);
    expect(await store.get(BOUNTY_B, SOLVER)).toBeNull();
    expect(await store.list(SOLVER)).toEqual([]);
  });

  it("a refused write leaves the earlier copy in place, so a reload still reads it (spec 8)", async () => {
    const earlier = entry({ commitment: toHex(new Uint8Array(32).fill(1)) });
    await store.put(earlier);
    storage.failSet = true;
    const newer = entry({ commitment: toHex(new Uint8Array(32).fill(2)), storedAt: 5_000 });
    expect((await store.put(newer)).storage).toBe("memory");
    // This page reads the newer one from memory, and both are kept.
    expect((await store.get(BOUNTY_A, SOLVER))?.commitment).toBe(newer.commitment);
    expect((await store.entries(BOUNTY_A, SOLVER)).map((e) => e.commitment)).toEqual([
      newer.commitment,
      earlier.commitment,
    ]);
    // The earlier copy is still in storage.
    expect(storage.map.has(keyOf(BOUNTY_A, SOLVER, earlier.commitment))).toBe(true);
    // A reload: memory is gone, and the earlier copy is read.
    storage.failSet = false;
    const reloaded = createBrowserSolutionStore({ namespace: "test" });
    expect((await reloaded.get(BOUNTY_A, SOLVER))?.commitment).toBe(earlier.commitment);
  });

  it("putting the same identity again writes nothing and keeps the first copy", async () => {
    const first = entry({ storedAt: 1_000 });
    expect(await store.put(first)).toEqual({ storage: "local-storage", created: true });
    const before = storage.map.get(keyOf(BOUNTY_A, SOLVER));
    expect(await store.put(entry({ storedAt: 9_000 }))).toEqual({
      storage: "local-storage",
      created: false,
    });
    expect(storage.map.get(keyOf(BOUNTY_A, SOLVER))).toBe(before);
    expect((await store.get(BOUNTY_A, SOLVER))?.storedAt).toBe(1_000);
  });

  it("an entry with another commitment or another created_slot is a second entry, never an overwrite", async () => {
    const a = entry({ bountyCreatedSlot: 10 });
    const otherCommitment = entry({
      bountyCreatedSlot: 10,
      commitment: toHex(new Uint8Array(32).fill(2)),
      storedAt: 2_000,
    });
    const otherSlot = entry({ bountyCreatedSlot: 11, storedAt: 3_000 });
    for (const e of [a, otherCommitment, otherSlot])
      expect((await store.put(e)).created).toBe(true);
    expect(await store.entries(BOUNTY_A, SOLVER)).toHaveLength(3);
    const id = { commitment: a.commitment, bountyCreatedSlot: 10 };
    expect((await store.get(BOUNTY_A, SOLVER, id))?.storedAt).toBe(1_000);
    expect(
      (await store.get(BOUNTY_A, SOLVER, { commitment: a.commitment, bountyCreatedSlot: 11 }))
        ?.storedAt,
    ).toBe(3_000);
    expect(
      (
        await store.get(BOUNTY_A, SOLVER, {
          commitment: otherCommitment.commitment,
          bountyCreatedSlot: 10,
        })
      )?.storedAt,
    ).toBe(2_000);
    // Deleting one identity deletes only it.
    await store.delete(BOUNTY_A, SOLVER, id);
    expect((await store.entries(BOUNTY_A, SOLVER)).map((e) => e.storedAt)).toEqual([3_000, 2_000]);
  });

  it("an entry kept by the earlier version (v1) is still read, as one without a recorded slot", async () => {
    const old = entry({ storedAt: 500 });
    storage.map.set(legacyKeyOf(BOUNTY_A, SOLVER), planted(old));
    const read = await store.get(BOUNTY_A, SOLVER, {
      commitment: old.commitment,
      bountyCreatedSlot: 77,
    });
    expect(read?.commitment).toBe(old.commitment);
    expect(read?.bountyCreatedSlot ?? null).toBeNull();
    expect([...(read?.solution ?? [])]).toEqual([...old.solution]);
    expect((await store.list(SOLVER)).map((e) => e.storedAt)).toEqual([500]);
    // Another commitment is not matched by it.
    expect(
      await store.get(BOUNTY_A, SOLVER, {
        commitment: toHex(new Uint8Array(32).fill(9)),
        bountyCreatedSlot: 77,
      }),
    ).toBeNull();
  });

  it("a write that succeeds again drops the memory copy it supersedes", async () => {
    storage.failSet = true;
    await store.put(entry({ storedAt: 1 }));
    storage.failSet = false;
    await store.put(entry({ storedAt: 2 }));
    expect(await store.where(BOUNTY_A, SOLVER)).toBe("local-storage");
    expect((await store.get(BOUNTY_A, SOLVER))?.storedAt).toBe(2);
  });
});

describe("a stored copy that cannot be trusted", () => {
  it("a corrupt stored copy does not hide the memory copy", async () => {
    storage.failSet = true;
    await store.put(entry({ storedAt: 9 }));
    storage.map.set(keyOf(BOUNTY_A, SOLVER), "{not json");
    expect((await store.get(BOUNTY_A, SOLVER))?.storedAt).toBe(9);
    const listed = await store.list(SOLVER);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.storedAt).toBe(9);
  });

  it("a valid but older stored copy does not shadow the newer memory copy", async () => {
    storage.failSet = true;
    await store.put(entry({ storedAt: 9 }));
    storage.map.set(keyOf(BOUNTY_A, SOLVER), planted(entry({ storedAt: 1 })));
    expect((await store.get(BOUNTY_A, SOLVER))?.storedAt).toBe(9);
    expect(await store.where(BOUNTY_A, SOLVER)).toBe("memory");
    const listed = await store.list(SOLVER);
    expect(listed.map((e) => e.storedAt)).toEqual([9]);
  });

  const mismatches: [string, (e: StoredSolution) => string][] = [
    ["a different bounty than its key", (e) => planted(e, { bounty: BOUNTY_B })],
    ["a different solver than its key", (e) => planted(e, { solver: OTHER_SOLVER })],
    ["a solution one byte short", (e) => planted(e, { solution: toHex(e.solution.slice(1)) })],
    [
      "a solution one byte long",
      (e) => planted(e, { solution: toHex(new Uint8Array([...e.solution, 1])) }),
    ],
    ["a board size outside 5.5", (e) => planted(e, { boxSide: 5 })],
    ["a board size that does not match the solution length", (e) => planted(e, { boxSide: 3 })],
    ["a commitment of 31 bytes", (e) => planted(e, { commitment: toHex(new Uint8Array(31)) })],
    ["a commitment that is not hex", (e) => planted(e, { commitment: "zz".repeat(32) })],
    ["no storedAt", (e) => planted(e, { storedAt: undefined })],
    ["JSON null", () => "null"],
    ["JSON that is not an entry", () => "[1,2,3]"],
    ["text that is not JSON", () => "garbage"],
  ];
  for (const [name, make] of mismatches) {
    it(`reads as null when it has ${name}`, async () => {
      storage.map.set(keyOf(BOUNTY_A, SOLVER), make(entry()));
      expect(await store.get(BOUNTY_A, SOLVER)).toBeNull();
      expect(await store.where(BOUNTY_A, SOLVER)).toBeNull();
      expect(await store.list(SOLVER)).toEqual([]);
    });
  }

  it("a good entry reads back with its commitment in lower case", async () => {
    const e = entry();
    storage.map.set(
      keyOf(BOUNTY_A, SOLVER),
      planted(e, { commitment: e.commitment.toUpperCase() }),
    );
    const read = await store.get(BOUNTY_A, SOLVER);
    expect(read?.commitment).toBe(e.commitment);
    expect([...(read?.solution ?? [])]).toEqual([...e.solution]);
  });
});

describe("a storage that throws", () => {
  it("a throwing getItem gives null, not a rejection", async () => {
    await store.put(entry());
    storage.failGet = true;
    await expect(store.get(BOUNTY_A, SOLVER)).resolves.toBeNull();
    await expect(store.where(BOUNTY_A, SOLVER)).resolves.toBeNull();
    await expect(store.list(SOLVER)).resolves.toEqual([]);
  });

  it("a storage that cannot be enumerated lists only what memory holds", async () => {
    storage.failSet = true;
    await store.put(entry({ bounty: BOUNTY_B }));
    storage.failSet = false;
    storage.failEnumerate = true;
    const listed = await store.list(SOLVER);
    expect(listed.map((e) => e.bounty)).toEqual([BOUNTY_B]);
  });

  it("a storage that refuses to remove keeps the stored entry, and delete still resolves", async () => {
    await store.put(entry());
    storage.failRemove = true;
    await expect(store.delete(BOUNTY_A, SOLVER)).resolves.toBeUndefined();
    expect(storage.map.has(keyOf(BOUNTY_A, SOLVER))).toBe(true);
    expect((await store.get(BOUNTY_A, SOLVER))?.commitment).toBe(entry().commitment);
  });
});

describe("namespaces and owners", () => {
  it("lists only the solver's entries of its own namespace, and clear removes only that namespace", async () => {
    await store.put(entry());
    await store.put(entry({ solver: OTHER_SOLVER }));
    const elsewhere = createBrowserSolutionStore({ namespace: "devnet" });
    await elsewhere.put(entry({ bounty: BOUNTY_B }));
    expect((await store.list(SOLVER)).map((e) => e.bounty)).toEqual([BOUNTY_A]);
    await store.clear();
    expect(await store.list(SOLVER)).toEqual([]);
    expect(await store.list(OTHER_SOLVER)).toEqual([]);
    expect((await elsewhere.list(SOLVER)).map((e) => e.bounty)).toEqual([BOUNTY_B]);
  });
});

describe("asking the browser to keep its storage (spec 8)", () => {
  it("navigator.storage.persist() is requested once, by the first write", async () => {
    vi.resetModules();
    const persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", { storage: { persist } });
    const fresh = await import("../../src/chain/solution-store.ts");
    const fresher = fresh.createBrowserSolutionStore({ namespace: "test" });
    expect(persist).not.toHaveBeenCalled();
    await fresher.put(entry());
    expect(persist).toHaveBeenCalledTimes(1);
    await fresher.put(entry({ commitment: toHex(new Uint8Array(32).fill(3)) }));
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("a refusal of persist() or a missing StorageManager does not stop the write", async () => {
    vi.resetModules();
    vi.stubGlobal("navigator", {
      storage: {
        persist: async () => {
          throw new Error("denied");
        },
      },
    });
    const fresh = await import("../../src/chain/solution-store.ts");
    const s = fresh.createBrowserSolutionStore({ namespace: "test" });
    expect(await s.put(entry())).toEqual({ storage: "local-storage", created: true });
    expect(await s.where(BOUNTY_A, SOLVER)).toBe("local-storage");
  });
});
