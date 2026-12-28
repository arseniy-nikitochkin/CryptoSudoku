/**
 * Several tabs of one browser (spec 8 "Before the SDK exists", "Solver mode"):
 * two gateways over one `localStorage` and one stand-in for `navigator.locks`
 * (happy-dom has none). Transactions apply one at a time and never hand out a
 * sequence number twice; a transaction landed in one tab survives a save in
 * the other; no second commit is sent for one wallet and bounty while one is
 * pending in any tab; and the simulated creators and solvers run in one tab
 * only, and stop when turned off.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChainEvent,
  createMemorySolutionStore,
  isChainError,
  type Signer,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { WORLD_STORAGE_KEY } from "../../src/chain/simulated/world.ts";
import { stubWebLocks } from "../helpers/locks.ts";
import { createInput, puzzle } from "../helpers/sim.ts";

let open: SimulatedGateway[] = [];
beforeEach(() => {
  localStorage.clear();
  stubWebLocks();
});
afterEach(() => {
  for (const gw of open) gw.dispose();
  open = [];
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function tab(bots = false): Promise<SimulatedGateway> {
  const gw = await createSimulatedGateway({
    persist: true,
    bots,
    solutionStore: createMemorySolutionStore(),
  });
  gw.simulation.setSpeed(16);
  open.push(gw);
  return gw;
}

/** What a browser does when another tab saved: tells this tab's listeners. */
function otherTabSaved(): void {
  window.dispatchEvent(new StorageEvent("storage", { key: WORLD_STORAGE_KEY }));
}

const settle = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: unknown) => e,
  );
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function twoTabsWithABounty() {
  const a = await tab();
  const b = await tab();
  const creator = await a.simulation.addDemoSigner("creator");
  const p = puzzle(2, 6);
  const made = await a.createBounty(createInput(p), { signer: creator });
  otherTabSaved();
  expect(b.world.bounties.has(made.bounty)).toBe(true);
  const s1 = await a.simulation.addDemoSigner("solver 1");
  const s2 = await b.simulation.addDemoSigner("solver 2");
  otherTabSaved();
  return { a, b, made, p, s1: s1 as Signer, s2: s2 as Signer };
}

describe("transactions of two tabs apply one at a time", () => {
  it("commits started together in both tabs get distinct sequence numbers and none is lost", async () => {
    const { a, b, made, p, s1, s2 } = await twoTabsWithABounty();
    const s3 = (await a.simulation.addDemoSigner("solver 3")) as Signer;
    otherTabSaved();
    const results = await Promise.all([
      a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 }),
      b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s2 }),
      a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s3 }),
    ]);
    expect(results.map((r) => r.seq).sort()).toEqual([0, 1, 2]);
    otherTabSaved();
    for (const gw of [a, b]) {
      expect((await gw.getBountyStatus(made.bounty))?.commits).toBe(3);
      const seqs = [...gw.world.submissions.values()]
        .filter((s) => s.bounty === made.bounty)
        .map((s) => s.seq)
        .sort();
      expect(seqs).toEqual([0, 1, 2]);
    }
  });

  it("a transaction landed in one tab survives a save in the other", async () => {
    const { a, b, made, p, s1, s2 } = await twoTabsWithABounty();
    await a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 });
    // Tab b has not been told yet; its own commit saves its world.
    await b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s2 });
    otherTabSaved();
    const stored = JSON.parse(localStorage.getItem(WORLD_STORAGE_KEY) ?? "null") as unknown;
    expect(stored).not.toBeNull();
    for (const gw of [a, b]) {
      const seqs = [...gw.world.submissions.values()]
        .filter((s) => s.bounty === made.bounty)
        .map((s) => s.seq)
        .sort();
      expect(seqs).toEqual([0, 1]);
    }
    // The next save from tab a keeps both.
    a.persistNow();
    await sleep(20);
    otherTabSaved();
    expect((await b.getBountyStatus(made.bounty))?.commits).toBe(2);
  });
});

describe("one commit at a time per wallet and bounty, across tabs", () => {
  it("while a commit is pending in one tab, another tab's commit is refused with commit-pending and sends nothing", async () => {
    const { a, b, made, p, s1 } = await twoTabsWithABounty();
    const events: ChainEvent[] = [];
    b.subscribe((e) => events.push(e));
    const pending = a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 });
    const refused = await settle(
      b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 }),
    );
    expect(isChainError(refused) && refused.detail).toEqual({
      kind: "commit-pending",
      bounty: made.bounty,
      solver: s1.address,
    });
    expect(events.some((e) => e.type === "tx.built")).toBe(false);
    expect((await pending).seq).toBe(0);
    otherTabSaved();
    expect((await b.getBountyStatus(made.bounty))?.commits).toBe(1);
  });

  it("once the pending commit is over, the other tab may commit again", async () => {
    const { a, b, made, p, s1 } = await twoTabsWithABounty();
    await a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 });
    otherTabSaved();
    await expect(
      b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 }),
    ).resolves.toMatchObject({ alreadyCommitted: true, seq: 0 });
  });

  it("another wallet on the same bounty, or the same wallet on another bounty, is not refused", async () => {
    const { a, b, made, p, s1, s2 } = await twoTabsWithABounty();
    const creator = (await a.simulation.addDemoSigner("creator 2")) as Signer;
    const other = await a.createBounty(createInput(p), { signer: creator });
    otherTabSaved();
    const results = await Promise.all([
      a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 }),
      b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s2 }),
      b.commit({ bounty: other.bounty, solution: p.solution }, { signer: s2 }),
    ]);
    expect(results).toHaveLength(3);
  });

  it("a closed tab does not leave a commit pending: after dispose the lock is free", async () => {
    const { a, b, made, p, s1 } = await twoTabsWithABounty();
    const pending = settle(a.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 }));
    a.dispose();
    await pending;
    otherTabSaved();
    const result = await settle(
      b.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 }),
    );
    expect(isChainError(result) && result.detail.kind).not.toBe("commit-pending");
  });
});

describe("the simulated creators and solvers run in one tab only", () => {
  /** Operations started by a simulated actor. */
  function botOperations(gw: SimulatedGateway): ChainEvent[] {
    const seen: ChainEvent[] = [];
    gw.subscribe((e) => {
      if (
        e.type === "operation.started" &&
        (e.operation.actor.role === "simulated-creator" ||
          e.operation.actor.role === "simulated-solver")
      )
        seen.push(e);
    });
    return seen;
  }

  it("two tabs with the actors on: only the tab that holds the bots lock acts", async () => {
    const a = await tab(true);
    const b = await tab(true);
    const fromA = botOperations(a);
    const fromB = botOperations(b);
    await vi.waitFor(() => expect(fromA.length + fromB.length).toBeGreaterThan(0), {
      timeout: 15_000,
      interval: 100,
    });
    await sleep(1_500);
    // Exactly one of the two tabs acted: they share one world, and one set of actors.
    expect([fromA.length > 0, fromB.length > 0].filter(Boolean)).toHaveLength(1);
  }, 20_000);

  it("turning them off stops them", async () => {
    const a = await tab(true);
    const fromA = botOperations(a);
    await vi.waitFor(() => expect(fromA.length).toBeGreaterThan(0), {
      timeout: 15_000,
      interval: 100,
    });
    a.simulation.setBotsEnabled(false);
    // An action begun just before may still finish; none begins after a moment.
    await sleep(200);
    const after = fromA.length;
    await sleep(2_500);
    expect(fromA.length).toBe(after);
    expect(a.simulation.botsEnabled()).toBe(false);
  }, 25_000);

  it("when the tab that runs them closes, the other takes over", async () => {
    const a = await tab(true);
    const b = await tab(true);
    const fromB = botOperations(b);
    a.dispose();
    await vi.waitFor(() => expect(fromB.length).toBeGreaterThan(0), {
      timeout: 15_000,
      interval: 100,
    });
  }, 20_000);
});
