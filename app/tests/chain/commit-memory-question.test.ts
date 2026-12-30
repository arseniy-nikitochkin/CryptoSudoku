/**
 * Spec 8 "Warnings", on the simulation's gateway: before the action runs, a
 * commit that would keep the solution in this page's memory only reports that
 * through `onStorage` and waits for what it returns. A rejection ends it as
 * cancelled with nothing built, sent or stored; a later commit works; with
 * working storage the callback hears "local-storage". Storage that refuses and
 * storage so full that a small value fits and an entry does not both count as
 * memory.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChainError,
  createBrowserSolutionStore,
  isChainError,
  type Signer,
  type SolutionStore,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import type { SolutionStorageKind } from "../../src/chain/types.ts";
import { solved } from "../helpers/boards.ts";
import { CappedStorage } from "../helpers/cappedStorage.ts";
import { createInput, type Puzzle } from "../helpers/sim.ts";

const SOLUTION = solved(2, 3);
let storage: CappedStorage;
let store: SolutionStore;
let gw: SimulatedGateway;
let built: () => number;
let creator: Signer;
let solver: Signer;
let made: Awaited<ReturnType<typeof gw.createBounty>>["bounty"];

beforeEach(async () => {
  storage = new CappedStorage();
  vi.stubGlobal("localStorage", storage);
  store = createBrowserSolutionStore({ namespace: "memory-question-gw" });
  gw = await createSimulatedGateway({ persist: false, bots: false, solutionStore: store });
  gw.simulation.setSpeed(16);
  creator = (await gw.simulation.addDemoSigner()) as Signer;
  solver = (await gw.simulation.addDemoSigner()) as Signer;
  let count = 0;
  gw.subscribe((e) => {
    if (e.type === "tx.built") count++;
  });
  const p: Puzzle = { box: 2, givens: new Uint8Array(16), solution: SOLUTION };
  made = (await gw.createBounty(createInput(p, { winners: 2 }), { signer: creator })).bounty;
  const atStart = count;
  built = () => count - atStart;
});
afterEach(() => {
  gw.dispose();
  vi.unstubAllGlobals();
});
const KINDS = {
  "refuses every write": () => {
    storage.refuseWrites = true;
  },
  "is so full that a small value fits and an entry does not": () => {
    storage.fillUpTo(60);
    storage.setItem("a", "bcdefghij");
    storage.removeItem("a");
    expect(() => storage.setItem("entry", "x".repeat(400))).toThrow();
  },
} as const;

describe.each(Object.entries(KINDS))("storage that %s", (_name, setUp) => {
  it("onStorage hears 'memory' before the action runs, and the commit waits for it", async () => {
    setUp();
    const heard: Array<{ kind: SolutionStorageKind; built: number }> = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = gw.commit(
      { bounty: made, solution: SOLUTION, replaces: null },
      {
        signer: solver,
        onStorage: async (kind) => {
          heard.push({ kind, built: built() });
          await gate;
        },
      },
    );
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
    expect(heard).toEqual([{ kind: "memory", built: 0 }]);
    expect(built()).toBe(0);
    expect((await gw.getBountyStatus(made))?.commits).toBe(0);
    release();
    const result = await running;
    expect(result.storage).toBe("memory");
    expect((await gw.getBountyStatus(made))?.commits).toBe(1);
  });

  it("a rejection ends it as cancelled with nothing built or stored, and a later commit works", async () => {
    setUp();
    const error = await gw
      .commit(
        { bounty: made, solution: SOLUTION, replaces: null },
        {
          signer: solver,
          onStorage: async () => {
            throw new Error("no");
          },
        },
      )
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isChainError(error)).toBe(true);
    expect((error as ChainError).detail).toMatchObject({ kind: "cancelled" });
    expect(built()).toBe(0);
    expect(await store.entries(made, solver.address)).toEqual([]);
    expect((await gw.getBountyStatus(made))?.commits).toBe(0);
    const later = await gw.commit(
      { bounty: made, solution: SOLUTION, replaces: null },
      { signer: solver, onStorage: async () => {} },
    );
    expect(later).toMatchObject({ seq: 0, alreadyCommitted: false });
    expect((await gw.getBountyStatus(made))?.commits).toBe(1);
  });
});

describe("working storage", () => {
  it("onStorage hears 'local-storage', and the commit stores the solution", async () => {
    const heard: SolutionStorageKind[] = [];
    const result = await gw.commit(
      { bounty: made, solution: SOLUTION, replaces: null },
      { signer: solver, onStorage: async (k) => void heard.push(k) },
    );
    expect(heard).toEqual(["local-storage"]);
    expect(result.storage).toBe("local-storage");
    expect(await store.entries(made, solver.address)).toHaveLength(1);
    // The test value is gone again.
    expect(storage.keysWith("sudoku-bounty/probe")).toEqual([]);
  });
});
