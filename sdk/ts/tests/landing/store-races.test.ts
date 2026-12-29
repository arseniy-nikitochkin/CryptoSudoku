/**
 * Spec 7.2 "Solution storage" (several saves of one identity at once; a file that is not an entry
 * is read again for up to half a second before it is set aside) and the SDK row of 9.
 *
 * `node:fs/promises` is wrapped so that a test can make `link` fail (a file system without hard
 * links), hold back the write of the entry's own file (`<identity>.json`) after the file has been
 * created, and make that write fail. Other writers are imitated with plain files in the directory.
 */

import { mkdtemp, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const fault = vi.hoisted(() => ({
  linkFails: false,
  /** Holds the first write of an entry's own file, after the file exists. */
  hold: null as null | {
    taken: boolean;
    started: () => void;
    gate: Promise<void>;
    failAfter: boolean;
  },
  /** Fails the next open of an entry's own file. */
  failOpen: false,
  /** Makes the write or the sync of every temporary file (a name that is not `*.json`) fail. */
  failTemp: null as null | "write" | "sync",
  /** Called once, when an entry's own file is read for the first time after it was set. */
  onFirstRead: null as null | (() => void),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    link: async (...args: Parameters<typeof original.link>) => {
      if (fault.linkFails) {
        throw Object.assign(new Error("operation not supported"), { code: "ENOTSUP" });
      }
      return original.link(...args);
    },
    readFile: async (...args: Parameters<typeof original.readFile>) => {
      if (String(args[0]).endsWith(".json") && fault.onFirstRead) {
        const call = fault.onFirstRead;
        fault.onFirstRead = null;
        call();
      }
      return original.readFile(...args);
    },
    open: async (...args: Parameters<typeof original.open>) => {
      const own = String(args[0]).endsWith(".json");
      if (own && fault.failOpen) {
        fault.failOpen = false;
        throw Object.assign(new Error("input/output error"), { code: "EIO" });
      }
      const handle = await original.open(...args);
      if (!own && fault.failTemp) {
        const kind = fault.failTemp;
        if (kind === "write") {
          handle.writeFile = (async () => {
            throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
          }) as typeof handle.writeFile;
        } else {
          handle.sync = (async () => {
            throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
          }) as typeof handle.sync;
        }
      }
      const hold = fault.hold;
      if (own && hold && !hold.taken) {
        hold.taken = true;
        const write = handle.writeFile.bind(handle);
        handle.writeFile = (async (...rest: Parameters<typeof write>) => {
          hold.started();
          await hold.gate;
          if (hold.failAfter) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
          return write(...rest);
        }) as typeof handle.writeFile;
      }
      return handle;
    },
  };
});

import {
  identityKey,
  type SolutionStore,
  SolutionStoreError,
  type StoredSolution,
  serializeEntry,
} from "../../src/index.ts";
import { createFileSolutionStore } from "../../src/node.ts";
import { attempt, SOLUTION_A, SOLUTION_B } from "../support/fake/fixtures.ts";
import { newKey } from "../support/fake/wallets.ts";

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function identityEntry(solution: Uint8Array, tag = 1): Promise<StoredSolution> {
  return {
    bounty: (await newKey()).address,
    solver: (await newKey()).address,
    createdSlot: 777n,
    commitment: new Uint8Array(32).fill(tag),
    solution,
    pending: [],
  };
}

/** The same identity with another solution, as a second save of one commit would carry. */
const sameIdentity = (e: StoredSolution, solution: Uint8Array): StoredSolution => ({
  ...e,
  solution,
});

const pathOf = (dir: string, e: StoredSolution) => join(dir, `${identityKey(e)}.json`);

/** Arms a hold on the next write of an entry's own file. */
function armHold(failAfter = false) {
  let release = () => {};
  let started = () => {};
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  fault.hold = { taken: false, started, gate, failAfter };
  const reachedWrite = Promise.race([
    startedPromise,
    delay(3_000).then(() => {
      throw new Error("the first save never reached the write of the entry's own file");
    }),
  ]);
  return { release, reachedWrite };
}

/** Resolves when the save under test first reads the entry's file, which it finds damaged. */
function armFirstRead() {
  const seen = new Promise<void>((resolve) => {
    fault.onFirstRead = resolve;
  });
  return Promise.race([
    seen,
    delay(3_000).then(() => {
      throw new Error("the save never read the entry's file");
    }),
  ]);
}

async function setup(linkFails: boolean) {
  fault.linkFails = linkFails;
  fault.hold = null;
  fault.failOpen = false;
  fault.onFirstRead = null;
  fault.failTemp = null;
  const dir = await mkdtemp(join(tmpdir(), "sudoku-races-"));
  return dir;
}

/**
 * The save under test gives up on a file that is not an entry half a second after it first reads
 * it. An observation made later than `LATE_MS` after that read proves nothing about correct code
 * (the test's own timers ran late on a loaded machine), so the case is run again from a fresh
 * directory, up to 8 times.
 */
const LATE_MS = 350;

async function untilOnTime(body: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    if (await body()) return;
  }
  throw new Error("The machine was too slow to observe this case in time, 8 attempts in a row.");
}

/** Ends a case that came late: waits for the save to end, and reports the case as not observed. */
async function abandon(save: Promise<unknown>): Promise<false> {
  await save.catch(() => {});
  return false;
}

/** Whether `promise` has settled yet, without waiting for it. */
function watch<T>(promise: Promise<T>) {
  const state = { settled: false };
  promise.then(
    () => {
      state.settled = true;
    },
    () => {
      state.settled = true;
    },
  );
  return state;
}

type Opened = (dir: string) => [SolutionStore, SolutionStore];
const oneStore: Opened = (dir) => {
  const store = createFileSolutionStore(dir);
  return [store, store];
};
const twoStores: Opened = (dir) => [createFileSolutionStore(dir), createFileSolutionStore(dir)];

describe("two saves of one identity at once, without hard links, while the first is writing", () => {
  const cases: [string, Opened, number][] = [
    ["one store, a short hold", oneStore, 150],
    ["one store, a hold of over half a second", oneStore, 1_100],
    ["two stores on one directory, a short hold", twoStores, 150],
    ["two stores on one directory, a hold of over half a second", twoStores, 1_100],
  ];
  it.each(cases)(
    "%s: one creates, the other finds the entry, nothing is set aside",
    async (_n, open, holdMs) => {
      const dir = await setup(true);
      const [first, second] = open(dir);
      const a = await identityEntry(SOLUTION_A);
      const b = sameIdentity(a, SOLUTION_B);
      const hold = armHold();
      const firstPut = first.put(a);
      await hold.reachedWrite;
      // The first save has created its file and is still writing: the file exists and is empty.
      expect((await readFile(pathOf(dir, a))).length).toBe(0);
      const secondPut = second.put(b);
      const secondState = watch(secondPut);
      await delay(Math.min(holdMs - 50, 400));
      expect(
        secondState.settled,
        "the second save finished while the first was still writing",
      ).toBe(false);
      await delay(holdMs - Math.min(holdMs - 50, 400));
      hold.release();
      const [r1, r2] = await Promise.all([firstPut, secondPut]);
      expect([r1.created, r2.created].sort()).toEqual([false, true]);
      expect(r1.created).toBe(true);
      expect(r2.entry.solution).toEqual(SOLUTION_A);
      expect(r1.entry.solution).toEqual(SOLUTION_A);
      expect(await readdir(dir)).toEqual([`${identityKey(a)}.json`]);
      expect((await first.get(a))?.solution).toEqual(SOLUTION_A);
      expect(await readFile(pathOf(dir, a), "utf8")).toBe(serializeEntry(a));
    },
  );

  it("a save that fails does not fail or block the next one", async () => {
    const dir = await setup(true);
    const store = createFileSolutionStore(dir);
    const a = await identityEntry(SOLUTION_A);
    fault.failOpen = true;
    await expect(store.put(a)).rejects.toBeInstanceOf(SolutionStoreError);
    const again = await Promise.race([store.put(a), delay(3_000).then(() => "blocked" as const)]);
    expect(again).not.toBe("blocked");
    expect(again).toMatchObject({ created: true });
    expect((await store.get(a))?.solution).toEqual(SOLUTION_A);
  });

  it("a save that fails after its file was created does not fail or block the next one, also one that waits for it", async () => {
    const dir = await setup(true);
    const [first, second] = twoStores(dir);
    const a = await identityEntry(SOLUTION_A);
    const hold = armHold(true);
    const firstPut = first.put(a);
    const firstOutcome = firstPut.then(
      () => "ok",
      (error: unknown) => error,
    );
    await hold.reachedWrite;
    const waiting = second.put(sameIdentity(a, SOLUTION_B));
    const waitingOutcome = waiting.then(
      (r) => r,
      (error: unknown) => error,
    );
    await delay(50);
    hold.release();
    expect(await firstOutcome).toBeInstanceOf(SolutionStoreError);
    const result = await Promise.race([
      waitingOutcome,
      delay(4_000).then(() => "blocked" as const),
    ]);
    expect(result, "the waiting save").toMatchObject({ created: true });
    // And a save after both.
    const later = await first.put(sameIdentity(a, SOLUTION_A));
    expect(later.created).toBe(false);
    expect((await first.get(a))?.solution).toEqual(SOLUTION_B);
  });
});

describe.each([
  ["without hard links", true],
  ["with hard links", false],
])("a writer in another process, imitated by a file (%s)", (_name, linkFails) => {
  it.each([
    ["empty", (text: string) => text.slice(0, 0)],
    ["cut", (text: string) => text.slice(0, 40)],
  ])(
    "a file that is %s at first and whole a moment later: not created, that entry returned, nothing set aside",
    async (_k, damage) => {
      await untilOnTime(async () => {
        const dir = await setup(linkFails);
        const store = createFileSolutionStore(dir);
        const theirs = await identityEntry(SOLUTION_A);
        const target = pathOf(dir, theirs);
        await writeFile(target, damage(serializeEntry(theirs)));
        const read = armFirstRead();
        const mine = store.put(sameIdentity(theirs, SOLUTION_B));
        const state = watch(mine);
        await read;
        const t0 = Date.now();
        await delay(120);
        const gaveUp = state.settled;
        const aside = (await readdir(dir)).filter((n) => n.includes(".unreadable-"));
        const content = await readFile(target, "utf8").catch(() => null);
        if (Date.now() - t0 > LATE_MS) return abandon(mine);
        expect(gaveUp, "the save gave up on a file that was still being written").toBe(false);
        expect(aside).toEqual([]);
        expect(content).toBe(damage(serializeEntry(theirs)));
        await writeFile(target, serializeEntry(theirs));
        if (Date.now() - t0 > LATE_MS) return abandon(mine);
        const result = await mine;
        expect(result.created).toBe(false);
        expect(result.entry.solution).toEqual(SOLUTION_A);
        expect(await readdir(dir)).toEqual([`${identityKey(theirs)}.json`]);
        expect(await readFile(target, "utf8")).toBe(serializeEntry(theirs));
        return true;
      });
    },
  );

  it("a file that stays damaged is set aside with its bytes kept, after waiting, and the entry is written", async () => {
    await untilOnTime(async () => {
      const dir = await setup(linkFails);
      const store = createFileSolutionStore(dir);
      const mineEntry = await identityEntry(SOLUTION_B);
      const target = pathOf(dir, mineEntry);
      const damaged = serializeEntry(mineEntry).slice(0, 25);
      await writeFile(target, damaged);
      const read = armFirstRead();
      const put = store.put(mineEntry);
      const state = watch(put);
      await read;
      const t0 = Date.now();
      await delay(200);
      const gaveUp = state.settled;
      const content = await readFile(target, "utf8").catch(() => null);
      if (Date.now() - t0 > LATE_MS) return abandon(put);
      expect(gaveUp, "set aside before the file was read again").toBe(false);
      expect(content).toBe(damaged);
      const result = await put;
      // Only this save runs here, so the wait is bounded: half a second, with room for a slow disk.
      expect(Date.now() - t0).toBeLessThan(5_000);
      expect(result.created).toBe(true);
      expect(await readFile(target, "utf8")).toBe(serializeEntry(mineEntry));
      const names = (await readdir(dir)).sort();
      const aside = names.filter((n) => n.includes(".unreadable-"));
      expect(names).toHaveLength(2);
      expect(aside).toHaveLength(1);
      expect(aside[0]?.startsWith(`${identityKey(mineEntry)}.json.unreadable-`)).toBe(true);
      expect(await readFile(join(dir, aside[0] as string), "utf8")).toBe(damaged);
      return true;
    });
  });

  it("a damaged file that disappears meanwhile: the entry is written, nothing is set aside", async () => {
    await untilOnTime(async () => {
      const dir = await setup(linkFails);
      const store = createFileSolutionStore(dir);
      const mineEntry = await identityEntry(SOLUTION_B);
      const target = pathOf(dir, mineEntry);
      await writeFile(target, "");
      const read = armFirstRead();
      const put = store.put(mineEntry);
      const state = watch(put);
      await read;
      const t0 = Date.now();
      await delay(120);
      const gaveUp = state.settled;
      const exists = await readFile(target).then(
        () => true,
        () => false,
      );
      if (Date.now() - t0 > LATE_MS) return abandon(put);
      expect(gaveUp, "set aside before the file was read again").toBe(false);
      expect(exists).toBe(true);
      await unlink(target);
      if (Date.now() - t0 > LATE_MS) return abandon(put);
      const result = await put;
      expect(result.created).toBe(true);
      expect(await readdir(dir)).toEqual([`${identityKey(mineEntry)}.json`]);
      expect(await readFile(target, "utf8")).toBe(serializeEntry(mineEntry));
      return true;
    });
  });
});

describe("with hard links, saves of one identity at once", () => {
  it.each([
    ["one store", oneStore],
    ["two stores on one directory", twoStores],
  ])("%s: exactly one creates the entry", async (_n, open) => {
    const dir = await setup(false);
    const [first, second] = open(dir);
    const a = await identityEntry(SOLUTION_A);
    const results = await Promise.all([
      first.put(a),
      second.put(sameIdentity(a, SOLUTION_B)),
      first.put(sameIdentity(a, SOLUTION_B)),
      second.put(a),
    ]);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    const winner = results.find((r) => r.created);
    for (const r of results) expect(r.entry.solution).toEqual(winner?.entry.solution);
    expect(await readdir(dir)).toEqual([`${identityKey(a)}.json`]);
    expect((await first.get(a))?.solution).toEqual(winner?.entry.solution);
  });
});

describe("a failed write of a temporary file", () => {
  it.each([
    ["without hard links", true, "write"],
    ["without hard links", true, "sync"],
    ["with hard links", false, "write"],
    ["with hard links", false, "sync"],
  ] as const)(
    "%s, failing in %s: a new entry fails the save and leaves the directory empty",
    async (_n, linkFails, kind) => {
      const dir = await setup(linkFails);
      const store = createFileSolutionStore(dir);
      const e = await identityEntry(SOLUTION_A);
      fault.failTemp = kind;
      await expect(store.put(e)).rejects.toBeInstanceOf(SolutionStoreError);
      expect(await readdir(dir)).toEqual([]);
      // And the next save, once the disk has room, creates the entry.
      fault.failTemp = null;
      expect((await store.put(e)).created).toBe(true);
    },
  );

  it.each(["write", "sync"] as const)(
    "failing in %s: an update fails, the entry stays as it was and no temporary file is left",
    async (kind) => {
      const dir = await setup(false);
      const store = createFileSolutionStore(dir);
      const e = await identityEntry(SOLUTION_A);
      await store.put(e);
      const before = await readFile(pathOf(dir, e), "utf8");
      fault.failTemp = kind;
      await expect(store.addPending(e, attempt("a".repeat(88), 5n))).rejects.toBeInstanceOf(
        SolutionStoreError,
      );
      await expect(store.clearPending(e, [], 5n)).rejects.toBeInstanceOf(SolutionStoreError);
      fault.failTemp = null;
      expect(await readFile(pathOf(dir, e), "utf8")).toBe(before);
      expect(await readdir(dir)).toEqual([`${identityKey(e)}.json`]);
    },
  );
});
