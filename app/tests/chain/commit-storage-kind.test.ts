/**
 * Where a committed solution is kept, as the gateway reports it (spec 7.2
 * "Solution storage", 8 warnings): in browser storage when it accepts the
 * write, in memory when it refuses, and the solver status says which, with the
 * memory-only warning. An entry that no longer matches the chain is a mismatch
 * while commits are open and missing afterwards.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserSolutionStore,
  type SolutionStore,
  type StoredSolution,
  toHex,
} from "../../src/chain/index.ts";
import { createSimulatedGateway } from "../../src/chain/simulated/simulated-gateway.ts";
import { createSol, puzzle } from "../helpers/sim.ts";

class Storage {
  readonly map = new Map<string, string>();
  refuse = false;
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.refuse) throw new Error("QuotaExceededError");
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

let storage: Storage;
let store: SolutionStore;
let gw: Awaited<ReturnType<typeof createSimulatedGateway>>;
beforeEach(async () => {
  storage = new Storage();
  vi.stubGlobal("localStorage", storage);
  store = createBrowserSolutionStore({ namespace: "kind-test" });
  // The world is kept in memory: only the solution store uses the stubbed storage.
  gw = await createSimulatedGateway({ persist: false, bots: false, solutionStore: store });
  gw.simulation.setSpeed(16);
});
afterEach(() => {
  gw.dispose();
  vi.unstubAllGlobals();
});

async function setup() {
  const creator = await gw.simulation.addDemoSigner();
  const solver = await gw.simulation.addDemoSigner();
  const p = puzzle(2, 5);
  const made = await createSol({ gw } as never, creator, p);
  return { solver, p, made };
}

describe("storage kind", () => {
  it("browser storage that accepts the write: reported as local-storage, no memory-only warning", async () => {
    const { solver, p, made } = await setup();
    const result = await gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    expect(result.storage).toBe("local-storage");
    const status = await gw.getSolverStatus(made.bounty, solver.address);
    expect(status?.solutionStored).toBe(true);
    expect(status?.solutionStorage).toBe("local-storage");
    expect(status?.warnings.map((w) => w.kind)).toEqual(["solution-stored-locally"]);
  });

  it("browser storage that refuses the write: kept in memory, and the status warns", async () => {
    const { solver, p, made } = await setup();
    storage.refuse = true;
    const result = await gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    expect(result.storage).toBe("memory");
    const status = await gw.getSolverStatus(made.bounty, solver.address);
    expect(status?.solutionStored).toBe(true);
    expect(status?.solutionStorage).toBe("memory");
    expect(status?.warnings.map((w) => w.kind)).toEqual([
      "solution-stored-locally",
      "solution-memory-only",
    ]);
  });
});

describe("an entry that no longer matches the chain", () => {
  async function committed() {
    const s = await setup();
    await gw.commit({ bounty: s.made.bounty, solution: s.p.solution }, { signer: s.solver });
    const entry = (await store.get(s.made.bounty, s.solver.address)) as StoredSolution;
    // Another browser re-committed: this one holds no entry for the Submission's commitment.
    // (Putting an entry with another commitment adds a second entry, so the matching one goes.)
    await store.delete(s.made.bounty, s.solver.address, {
      commitment: entry.commitment,
      bountyCreatedSlot: entry.bountyCreatedSlot ?? null,
    });
    await store.put({ ...entry, commitment: toHex(new Uint8Array(32).fill(1)) });
    return s;
  }

  it("while commits are open: solution-mismatch, and not counted as stored", async () => {
    const { made, solver } = await committed();
    const status = await gw.getSolverStatus(made.bounty, solver.address);
    expect(status?.solutionStored).toBe(false);
    expect(status?.solutionStorage).toBeNull();
    expect(status?.warnings.map((w) => w.kind)).toEqual(["solution-mismatch"]);
  });

  it("after the commit deadline: solution-missing", async () => {
    const { made, solver } = await committed();
    await gw.simulation.jumpTo(made.bounty, "commit-deadline");
    const status = await gw.getSolverStatus(made.bounty, solver.address);
    expect(status?.solutionStored).toBe(false);
    expect(status?.warnings.map((w) => w.kind)).toEqual(["solution-missing"]);
  });
});
