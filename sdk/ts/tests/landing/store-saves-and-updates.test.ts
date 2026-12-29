/**
 * Spec 7.2 "Saving at the same time": a save never changes an entry that exists, and updates of
 * one entry at the same time, within one process, lose no record and leave a whole entry. In the
 * file store all stores of one process run one after another, also when one of them was opened
 * with a differently written path to the same directory.
 */

import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  createMemorySolutionStore,
  identityKey,
  type SolutionStore,
  type StoredSolution,
} from "../../src/index.ts";
import { createFileSolutionStore } from "../../src/node.ts";
import { attempt, SOLUTION_A, SOLUTION_B } from "../support/fake/fixtures.ts";
import { newKey } from "../support/fake/wallets.ts";

async function anEntry(solution: Uint8Array): Promise<StoredSolution> {
  return {
    bounty: (await newKey()).address,
    solver: (await newKey()).address,
    createdSlot: 777n,
    commitment: new Uint8Array(32).fill(9),
    solution,
    pending: [],
  };
}

/** A signature-like string of `length` characters; they differ in length on purpose. */
const sig = (n: number, length: number) =>
  `${String(n).padStart(3, "0")}${"x".repeat(length)}`.slice(0, length) as Signature;

describe("a later save of an existing entry keeps its records", () => {
  it.each([
    [
      "file store",
      async () => createFileSolutionStore(await mkdtemp(join(tmpdir(), "sudoku-sv-"))),
    ],
    ["memory store", async () => createMemorySolutionStore()],
  ])("%s: pending records and the landed slot are returned as they are", async (_n, open) => {
    const store: SolutionStore = await open();
    const first = await anEntry(SOLUTION_A);
    expect((await store.put(first)).created).toBe(true);
    await store.addPending(first, attempt(sig(1, 88), 500n));
    await store.addPending(first, attempt(sig(2, 87), 600n));
    await store.clearPending(first, [sig(1, 88)], 4242n);
    const before = await store.get(first);
    expect(before?.pending).toEqual([attempt(sig(2, 87), 600n)]);
    expect(before?.landedSlot).toBe(4242n);

    const again = await store.put({ ...first, solution: SOLUTION_B });
    expect(again.created).toBe(false);
    expect(again.entry).toEqual(before);
    expect(await store.get(first)).toEqual(before);
    expect(await store.list()).toEqual([before]);
  });
});

describe("many updates of one entry at once, from stores opened with different paths", () => {
  const paths: [string, (dir: string) => string][] = [
    ["a path with /./", (dir) => `${dir}/./`],
    ["a relative path", (dir) => relative(process.cwd(), dir)],
  ];
  it.each(paths)("%s: no record is lost and the entry stays whole", async (_n, spell) => {
    const dir = await mkdtemp(join(tmpdir(), "sudoku-upd-"));
    const stores = [createFileSolutionStore(dir), createFileSolutionStore(spell(dir))];
    const e = await anEntry(SOLUTION_A);
    await stores[0]?.put(e);

    const count = 40;
    const attempts = Array.from({ length: count }, (_v, i) =>
      attempt(sig(i, 60 + (i % 29)), BigInt(1_000 + i)),
    );
    await Promise.all(attempts.map((a, i) => (stores[i % 2] as SolutionStore).addPending(e, a)));
    const afterAdds = await stores[1]?.get(e);
    expect(afterAdds?.solution).toEqual(SOLUTION_A);
    expect(afterAdds?.pending.map((p) => p.signature).sort()).toEqual(
      attempts.map((a) => a.signature).sort(),
    );

    // Half of them cleared at once, each with a landed slot: the other half stays, the latest
    // slot stays.
    const cleared = attempts.filter((_a, i) => i % 2 === 0);
    await Promise.all(
      cleared.map((a, i) =>
        (stores[i % 2] as SolutionStore).clearPending(e, [a.signature], BigInt(50 + i)),
      ),
    );
    const done = await stores[0]?.get(e);
    expect(done?.pending.map((p) => p.signature).sort()).toEqual(
      attempts
        .filter((_a, i) => i % 2 === 1)
        .map((a) => a.signature)
        .sort(),
    );
    expect(done?.landedSlot).toBe(BigInt(50 + cleared.length - 1));
    expect(done?.solution).toEqual(SOLUTION_A);

    // One whole file, nothing left over.
    expect(await readdir(dir)).toEqual([`${identityKey(e)}.json`]);
    const parsed = JSON.parse(await readFile(join(dir, `${identityKey(e)}.json`), "utf8"));
    expect(parsed.pending).toHaveLength(count / 2);
  });
});

describe("the temporary files of an update", () => {
  it("an existing <entry>.json.tmp is left as it is: temporary names are not shared", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sudoku-tmp-"));
    const store = createFileSolutionStore(dir);
    const e = await anEntry(SOLUTION_A);
    await store.put(e);
    const old = join(dir, `${identityKey(e)}.json.tmp`);
    await writeFile(old, "another process's half-written update");
    await store.addPending(e, attempt(sig(1, 88), 500n));
    await store.clearPending(e, [sig(1, 88)], 9n);
    expect(await readFile(old, "utf8")).toBe("another process's half-written update");
    expect((await store.get(e))?.landedSlot).toBe(9n);
    expect((await readdir(dir)).sort()).toEqual(
      [`${identityKey(e)}.json`, `${identityKey(e)}.json.tmp`].sort(),
    );
  });
});
