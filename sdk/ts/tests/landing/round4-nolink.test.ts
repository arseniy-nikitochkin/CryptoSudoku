/**
 * L9: the file store on a file system without hard links. `link` fails; an entry is still created
 * and never overwritten.
 */

import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    link: async () => {
      throw Object.assign(new Error("operation not supported"), { code: "ENOTSUP" });
    },
  };
});

import { createFileSolutionStore } from "../../src/node.ts";
import { commitmentOf, entry, SOLUTION_A, SOLUTION_B } from "../support/fake/fixtures.ts";
import { scenario } from "../support/fake/scenario.ts";

describe("L9: the file store without hard links", () => {
  async function setup() {
    const s = await scenario();
    const dir = await mkdtemp(join(tmpdir(), "sudoku-nolink-"));
    const store = createFileSolutionStore(dir);
    const make = async (solution: Uint8Array) =>
      entry({
        bounty: s.bounty.address,
        solver: s.solver.address,
        createdSlot: s.createdSlot,
        commitment: await commitmentOf(s.bounty.address, s.solver.address, SOLUTION_A),
        solution,
      });
    return { dir, store, make };
  }

  it("a new entry is created", async () => {
    const { store, make } = await setup();
    const first = await make(SOLUTION_A);
    const result = await store.put(first);
    expect(result.created).toBe(true);
    expect((await store.get(first))?.solution).toEqual(SOLUTION_A);
  });

  it("an entry with the same identity is never overwritten", async () => {
    const { store, make } = await setup();
    await store.put(await make(SOLUTION_A));
    const again = await store.put(await make(SOLUTION_B));
    expect(again.created).toBe(false);
    expect(again.entry.solution).toEqual(SOLUTION_A);
    expect((await store.list())[0]?.solution).toEqual(SOLUTION_A);
  });

  it("two puts of one identity at once create exactly one", async () => {
    const { store, make, dir } = await setup();
    const results = await Promise.all([
      store.put(await make(SOLUTION_A)),
      store.put(await make(SOLUTION_B)),
    ]);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect((await readdir(dir)).length).toBe(1);
  });
});
