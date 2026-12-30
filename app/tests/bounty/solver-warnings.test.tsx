/**
 * The solver's warnings on the bounty page (spec 8 "Warnings the app shows"):
 * the solution is stored only in this browser and the browser may remove it;
 * the browser refused storage, so it is held in memory only; and no stored
 * solution matches the commitment on-chain.
 */

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserSolutionStore,
  type Signer,
  type SolutionStore,
  toHex,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { solved } from "../helpers/boards.ts";
import { createSol, type Puzzle } from "../helpers/sim.ts";

const hold = vi.hoisted(() => ({ gateway: null as unknown, signer: null as unknown }));

vi.mock("../../src/features/wallet/gateway.ts", () => ({
  getNetwork: () => "simulation",
  subscribeNetwork: () => () => {},
  loadGateway: () => Promise.resolve(hold.gateway),
  whenGatewayLoaded: (cb: (g: unknown) => void) => cb(hold.gateway),
  useGatewayState: () => ({ gateway: hold.gateway, error: null }),
  useGateway: () => hold.gateway,
  useGatewayIfLoaded: () => hold.gateway,
  warmGateway: Object.assign(() => Promise.resolve(), { prefetch: "intent-and-idle" }),
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => hold.signer,
  chooseDemoKey: () => Promise.resolve(hold.signer),
}));
vi.mock("../../src/sudoku/engine-client.ts", () => ({
  EngineCancelledError: class extends Error {},
  getSudokuEngine: () => ({ prewarm: async () => {}, solve: async () => ({ status: "gave-up" }) }),
}));

const { BountyScreen } = await import("../../src/features/bounty/BountyScreen.tsx");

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
let gw: SimulatedGateway;
beforeEach(async () => {
  storage = new Storage();
  vi.stubGlobal("localStorage", storage);
  store = createBrowserSolutionStore({ namespace: "warn-test" });
  gw = await createSimulatedGateway({ persist: false, bots: false, solutionStore: store });
  gw.simulation.setSpeed(16);
});
afterEach(() => {
  cleanup();
  gw.dispose();
  vi.unstubAllGlobals();
});

async function committedBounty() {
  const creator = (await gw.simulation.addDemoSigner()) as Signer;
  const solver = (await gw.simulation.addDemoSigner()) as Signer;
  const solution = solved(2, 3);
  const p: Puzzle = { box: 2, givens: new Uint8Array(16), solution };
  const made = await createSol({ gw } as never, creator, p);
  hold.gateway = gw;
  hold.signer = solver;
  await gw.commit({ bounty: made.bounty, solution }, { signer: solver });
  const view = await gw.getBounty(made.bounty);
  if (!view) throw new Error("no bounty");
  return { made, solver, view, solution };
}

const warning = (kind: string) => document.querySelector(`[data-warning=${kind}]`);

describe("the warnings under 'Worth knowing'", () => {
  it("a stored solution: kept only in this browser until reveal, and the browser may remove it", async () => {
    const { view } = await committedBounty();
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(warning("solution-stored-locally")).not.toBeNull());
    expect(warning("solution-stored-locally")?.textContent).toContain(
      "stored only in this browser until you reveal it, and the browser may remove it",
    );
    expect(warning("solution-memory-only")).toBeNull();
    expect(warning("solution-mismatch")).toBeNull();
  });

  it("the browser refused storage: held in this page's memory only, and closing or reloading the page loses it", async () => {
    storage.refuse = true;
    const { view } = await committedBounty();
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(warning("solution-memory-only")).not.toBeNull());
    // Spec 8: "kept only in this page's memory, and closing or reloading the page loses it".
    const said = warning("solution-memory-only")?.textContent ?? "";
    expect(said).toMatch(/only in this page/);
    expect(said).toMatch(/Closing or reloading the page loses it/);
    expect(said).not.toMatch(/\btab\b/);
    // A solution in memory is not also "stored in this browser".
    expect(warning("solution-stored-locally")).toBeNull();
    expect(document.body.textContent).not.toMatch(/stored only in this browser/i);
  });

  it("no stored solution matches the commitment on-chain: the mismatch warning, and no 'stored' warning", async () => {
    const { made, solver, view, solution } = await committedBounty();
    const [entry] = await store.entries(made.bounty, solver.address);
    if (!entry) throw new Error("no entry");
    await store.delete(made.bounty, solver.address, {
      commitment: entry.commitment,
      bountyCreatedSlot: entry.bountyCreatedSlot ?? null,
    });
    await store.put({
      ...entry,
      solution: solved(2, 4),
      commitment: toHex(new Uint8Array(32).fill(1)),
    });
    expect(solution.length).toBe(16);
    render(<BountyScreen view={view} />);
    await waitFor(() => expect(warning("solution-mismatch")).not.toBeNull());
    expect(warning("solution-mismatch")?.textContent).toContain(
      "No solution stored in this browser matches your commitment on-chain",
    );
    expect(warning("solution-stored-locally")).toBeNull();
  });
});
