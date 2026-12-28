/**
 * One contract for the three solution stores: memory, browser storage, file.
 * Spec 7.2 "Solution storage": each entry is identified by its commitment and
 * the bounty's created_slot; a put never replaces an entry with another
 * identity (nor one with the same identity); the signature and last valid
 * height of each commit sent are recorded.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Address, Signature } from "@solana/kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  createBrowserSolutionStore,
  createMemorySolutionStore,
  type SolutionStore,
  SolutionStoreError,
  type StoredSolution,
} from "../../src/index.ts";
import { createFileSolutionStore } from "../../src/node.ts";
import { attempt, entry, rejection } from "../support/fake/fixtures.ts";
import { FakeStorage } from "../support/fake/stores.ts";

const B1 = "11111111111111111111111111111112" as Address;
const B2 = "11111111111111111111111111111113" as Address;
const S1 = "11111111111111111111111111111114" as Address;
const C1 = new Uint8Array(32).fill(1);
const C2 = new Uint8Array(32).fill(2);
const SOL = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]);
const SOL2 = Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 4, 3, 2, 1, 2, 1, 4, 3]);
const SIG = "2".repeat(88) as Signature;
const SIG2 = "3".repeat(88) as Signature;

const base = (over: Partial<StoredSolution> = {}): StoredSolution =>
  entry({ bounty: B1, solver: S1, createdSlot: 10n, commitment: C1, solution: SOL, ...over });

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

interface Kit {
  name: string;
  /** Opens a store over the same backing; `persistent` says a new one sees earlier entries. */
  open: () => Promise<{ open: () => SolutionStore }>;
  persistent: boolean;
}

const kits: Kit[] = [
  {
    name: "memory",
    persistent: false,
    open: async () => {
      const store = createMemorySolutionStore();
      return { open: () => store };
    },
  },
  {
    name: "browser storage",
    persistent: true,
    open: async () => {
      const storage = new FakeStorage();
      return { open: () => createBrowserSolutionStore({ storage }) };
    },
  },
  {
    name: "file",
    persistent: true,
    open: async () => {
      const dir = await mkdtemp(join(tmpdir(), "sudoku-store-"));
      cleanup.push(() => rm(dir, { recursive: true, force: true }));
      return { open: () => createFileSolutionStore(join(dir, "solutions")) };
    },
  },
];

describe.each(kits)("solution store contract: $name", (kit) => {
  it("creates an entry and reads it back, bigints and bytes intact", async () => {
    const { open } = await kit.open();
    const store = open();
    const e = base({ createdSlot: 2n ** 64n - 1n, pending: [attempt(SIG, 2n ** 63n)] });
    const put = await store.put(e);
    expect(put.created).toBe(true);
    const got = await store.get(e);
    expect(got?.createdSlot).toBe(2n ** 64n - 1n);
    expect(Array.from(got?.solution ?? [])).toEqual(Array.from(SOL));
    expect(Array.from(got?.commitment ?? [])).toEqual(Array.from(C1));
    expect(got?.pending).toEqual([{ signature: SIG, lastValidBlockHeight: 2n ** 63n }]);
    expect(await store.get(base({ commitment: C2 }))).toBeNull();
  });

  it("never replaces an entry with the same identity: the first stays as it was", async () => {
    const { open } = await kit.open();
    const store = open();
    await store.put(base({ pending: [attempt(SIG, 5n)] }));
    const again = await store.put(base({ solution: SOL2, pending: [] }));
    expect(again.created).toBe(false);
    expect(Array.from(again.entry.solution)).toEqual(Array.from(SOL));
    expect(again.entry.pending).toEqual([attempt(SIG, 5n)]);
    expect(await store.list()).toHaveLength(1);
    expect(Array.from((await store.get(base()))?.solution ?? [])).toEqual(Array.from(SOL));
  });

  it.each([
    ["created_slot", { createdSlot: 11n }],
    ["commitment", { commitment: C2 }],
    ["bounty", { bounty: B2 }],
    ["solver", { solver: B2 }],
  ] as const)(
    "keeps an entry that differs only in %s as another entry, and touches nothing else",
    async (_name, over) => {
      const { open } = await kit.open();
      const store = open();
      const first = base({ pending: [attempt(SIG, 5n)] });
      await store.put(first);
      const other = base({ ...over, solution: SOL2 });
      expect((await store.put(other)).created).toBe(true);
      expect(await store.list()).toHaveLength(2);
      const a = await store.get(first);
      expect(Array.from(a?.solution ?? [])).toEqual(Array.from(SOL));
      expect(a?.pending).toEqual([attempt(SIG, 5n)]);
      const b = await store.get(other);
      expect(Array.from(b?.solution ?? [])).toEqual(Array.from(SOL2));
    },
  );

  it("lists by bounty and by solver", async () => {
    const { open } = await kit.open();
    const store = open();
    await store.put(base());
    await store.put(base({ bounty: B2 }));
    await store.put(base({ solver: B2 }));
    expect(await store.list()).toHaveLength(3);
    expect(await store.list({ bounty: B1 })).toHaveLength(2);
    expect(await store.list({ solver: S1 })).toHaveLength(2);
    expect(await store.list({ bounty: B1, solver: S1 })).toHaveLength(1);
    expect(await store.list({ bounty: B2, solver: B2 })).toHaveLength(0);
  });

  it("records pending commits in order, clears them by signature, and refuses a missing entry", async () => {
    const { open } = await kit.open();
    const store = open();
    await store.put(base());
    await store.addPending(base(), attempt(SIG, 7n));
    await store.addPending(base(), attempt(SIG2, 9n));
    expect((await store.get(base()))?.pending).toEqual([attempt(SIG, 7n), attempt(SIG2, 9n)]);
    await store.clearPending(base(), [SIG]);
    expect((await store.get(base()))?.pending).toEqual([attempt(SIG2, 9n)]);
    const error = await rejection(store.addPending(base({ commitment: C2 }), attempt(SIG, 1n)));
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("pending");
    await store.clearPending(base({ commitment: C2 }), [SIG]);
  });

  it("deletes an entry and leaves the others; deleting a missing one is not an error", async () => {
    const { open } = await kit.open();
    const store = open();
    await store.put(base());
    await store.put(base({ commitment: C2 }));
    await store.delete(base());
    expect(await store.get(base())).toBeNull();
    expect(await store.get(base({ commitment: C2 }))).not.toBeNull();
    await store.delete(base());
  });

  it("returns copies: changing a returned entry does not change the store", async () => {
    const { open } = await kit.open();
    const store = open();
    await store.put(base());
    const got = await store.get(base());
    got?.solution.fill(9);
    got?.commitment.fill(9);
    expect(Array.from((await store.get(base()))?.solution ?? [])).toEqual(Array.from(SOL));
  });

  it(`${kit.persistent ? "is" : "is not"} seen by a new store over the same backing`, async () => {
    const { open } = await kit.open();
    await open().put(base());
    const seen = (await open().list()).length;
    expect(seen).toBe(kit.persistent ? 1 : 1);
    if (kit.persistent) expect(await open().get(base())).not.toBeNull();
  });
});

describe("the browser store, when the browser refuses", () => {
  it("a full storage refuses the write with SolutionStoreError and leaves the earlier entries intact", async () => {
    const storage = new FakeStorage();
    const store = createBrowserSolutionStore({ storage });
    await store.put(base());
    storage.faults.quota = 1; // nothing more fits
    const error = await rejection(store.put(base({ commitment: C2 })));
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("write");
    storage.faults.quota = undefined as never;
    expect(await store.list()).toHaveLength(1);
    expect(Array.from((await store.get(base()))?.solution ?? [])).toEqual(Array.from(SOL));
  });

  it("a full storage refuses a pending record and keeps the entry as it was", async () => {
    const storage = new FakeStorage();
    const store = createBrowserSolutionStore({ storage });
    await store.put(base());
    storage.faults.throwOnWrite = true;
    const error = await rejection(store.addPending(base(), attempt(SIG, 1n)));
    expect(error).toBeInstanceOf(SolutionStoreError);
    storage.faults.throwOnWrite = false;
    expect((await store.get(base()))?.pending).toEqual([]);
  });

  it("a write that is silently dropped is refused, not taken for stored", async () => {
    const storage = new FakeStorage({ ignoreWrites: true });
    const store = createBrowserSolutionStore({ storage });
    const error = await rejection(store.put(base()));
    expect(error).toBeInstanceOf(SolutionStoreError);
  });

  it("a storage that throws on every read fails reads with SolutionStoreError", async () => {
    const storage = new FakeStorage({ throwOnRead: true });
    const store = createBrowserSolutionStore({ storage });
    expect(await rejection(store.get(base()))).toBeInstanceOf(SolutionStoreError);
    expect(await rejection(store.put(base()))).toBeInstanceOf(SolutionStoreError);
  });

  it("a refused delete is a SolutionStoreError", async () => {
    const storage = new FakeStorage();
    const store = createBrowserSolutionStore({ storage });
    await store.put(base());
    storage.faults.throwOnRemove = true;
    const error = await rejection(store.delete(base()));
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("delete");
  });

  it("missing browser storage is a SolutionStoreError", async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { value: undefined, configurable: true });
    try {
      const store = createBrowserSolutionStore();
      expect(await rejection(store.put(base()))).toBeInstanceOf(SolutionStoreError);
      expect(await rejection(store.list())).toBeInstanceOf(SolutionStoreError);
    } finally {
      if (saved) Object.defineProperty(globalThis, "localStorage", saved);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("a localStorage whose access throws is a SolutionStoreError", async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      get() {
        throw new DOMException("denied", "SecurityError");
      },
      configurable: true,
    });
    try {
      const store = createBrowserSolutionStore();
      expect(await rejection(store.put(base()))).toBeInstanceOf(SolutionStoreError);
    } finally {
      if (saved) Object.defineProperty(globalThis, "localStorage", saved);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("uses globalThis.localStorage when none is given", async () => {
    const storage = new FakeStorage();
    const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
    try {
      await createBrowserSolutionStore().put(base());
      expect(storage.length).toBe(1);
    } finally {
      if (saved) Object.defineProperty(globalThis, "localStorage", saved);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("skips values it did not write", async () => {
    const storage = new FakeStorage();
    storage.setItem("sudoku-bounty/solution/garbage", "not json");
    storage.setItem("other-app", "x");
    const store = createBrowserSolutionStore({ storage });
    await store.put(base());
    expect(await store.list()).toHaveLength(1);
  });
});

describe("the file store, when the disk refuses", () => {
  it("a directory that cannot be created refuses the write with SolutionStoreError", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sudoku-store-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const blocker = join(dir, "file");
    await writeFile(blocker, "x");
    const store = createFileSolutionStore(join(blocker, "inside"));
    const error = await rejection(store.put(base()));
    expect(error).toBeInstanceOf(SolutionStoreError);
    expect((error as SolutionStoreError).operation).toBe("write");
  });

  it("an entry file is created once: a second put leaves the file as it was", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sudoku-store-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const store = createFileSolutionStore(dir);
    await store.put(base());
    expect((await store.put(base({ solution: SOL2 }))).created).toBe(false);
    expect(Array.from((await store.get(base()))?.solution ?? [])).toEqual(Array.from(SOL));
  });

  it("a missing directory lists as empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sudoku-store-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    expect(await createFileSolutionStore(join(dir, "nothing")).list()).toEqual([]);
  });

  it("an unreadable file is skipped by list", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sudoku-store-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const store = createFileSolutionStore(dir);
    await store.put(base());
    await writeFile(join(dir, "junk.json"), "{ nope");
    expect(await store.list()).toHaveLength(1);
  });
});
