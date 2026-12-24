/**
 * When the stored solution goes (spec 7.2 "Solution storage": between commit
 * and reveal the solver must still have it; 14.1: a solver who loses it gets
 * nothing; 8: it is kept only in this browser; the rule itself is written in
 * the `ChainGateway` contract). Nothing deletes a solution that a reveal may
 * still need, and everything that cannot be used any more is eventually
 * swept, no sooner than 32 slots after a sweep first found it.
 *
 * The simulation's own sweep is replaced by a no-op while a test checks the
 * deletion after a finalized reveal, so that only that path can act; the real
 * sweep is called by hand, with the clock paused and moved by whole slots.
 */

import { getAddressDecoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address, Signer, StoredSolution } from "../../src/chain/index.ts";
import { toHex } from "../../src/chain/index.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";

type Sweeper = { sweepStoredSolutions: () => Promise<void> };

let sim: Sim;
let sweep: () => Promise<void>;
beforeEach(async () => {
  sim = await boot();
  const gw = sim.gw as unknown as Sweeper;
  const real = gw.sweepStoredSolutions.bind(gw);
  // The clock's own ticks would sweep at slot multiples of 25; the tests call it by hand.
  gw.sweepStoredSolutions = async () => {};
  sweep = real;
});
afterEach(() => sim.gw.dispose());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Moves the chain clock by exactly `slots` slots (the clock must be paused). */
function advanceSlots(slots: number): void {
  const before = sim.gw.clock.slot;
  sim.gw.clock.advance((slots * 400 - 1) / 1000);
  expect(sim.gw.clock.slot - before).toBe(slots);
}

async function committed(winners = 2) {
  const creator = await sim.signer();
  const solver = await sim.signer();
  const p = puzzle(2, 5);
  const made = await createSol(sim, creator, p, { winners });
  await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
  return { creator, solver, p, made };
}

const kept = (bounty: Address, solver: Signer) => sim.store.get(bounty, solver.address);

describe("after a reveal", () => {
  it("the entry survives the confirmed reveal and goes once it is finalized", async () => {
    const { solver, made } = await committed();
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.simulation.advanceClock(20);
    // Freeze the slots at the reveal's confirmation: finality is 32 slots away.
    const off = sim.gw.subscribe((e) => {
      if (e.type === "tx.confirmed") sim.gw.simulation.setPaused(true);
    });
    const result = await sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    off();
    expect(result.winner).toBe(true);
    expect(await kept(made.bounty, solver)).not.toBeNull();
    await sleep(50);
    expect(await kept(made.bounty, solver)).not.toBeNull();

    sim.gw.simulation.setPaused(false);
    await sim.gw.simulation.advanceClock(20);
    await vi.waitFor(async () => expect(await kept(made.bounty, solver)).toBeNull(), {
      timeout: 5_000,
    });
  });

  it("a reveal that fails leaves the entry where it is", async () => {
    const { solver, made } = await committed();
    // Reveals are not open yet: the early check refuses, and nothing is deleted.
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).rejects.toMatchObject({
      detail: { kind: "precheck", error: "RevealNotOpen" },
    });
    await sim.gw.simulation.advanceClock(60);
    await sleep(50);
    expect(await kept(made.bounty, solver)).not.toBeNull();
  });
});

describe("after closeSubmission", () => {
  it("the entry survives the confirmed close and goes once it is finalized", async () => {
    const { solver, made } = await committed();
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await sim.gw.simulation.advanceClock(60);
    const off = sim.gw.subscribe((e) => {
      if (e.type === "tx.confirmed") sim.gw.simulation.setPaused(true);
    });
    await sim.gw.closeSubmission({ bounty: made.bounty }, { signer: solver });
    off();
    expect(await kept(made.bounty, solver)).not.toBeNull();
    await sleep(50);
    expect(await kept(made.bounty, solver)).not.toBeNull();

    sim.gw.simulation.setPaused(false);
    await sim.gw.simulation.advanceClock(20);
    await vi.waitFor(async () => expect(await kept(made.bounty, solver)).toBeNull(), {
      timeout: 5_000,
    });
  });
});

describe("the sweep", () => {
  it("never deletes the entry while a Committed submission can still be revealed", async () => {
    const { solver, made } = await committed();
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    sim.gw.simulation.setPaused(true);
    for (let round = 0; round < 4; round++) {
      await sweep();
      advanceSlots(40);
      await sweep();
      await sleep(20);
      expect(await kept(made.bounty, solver), `round ${round}`).not.toBeNull();
    }
  });

  it("keeps an entry for a bounty this world does not know", async () => {
    const solver = await sim.signer();
    const unknown = getAddressDecoder().decode(new Uint8Array(32).fill(9));
    const entry: StoredSolution = {
      bounty: unknown,
      solver: solver.address,
      boxSide: 2,
      solution: new Uint8Array(16).fill(1),
      commitment: toHex(new Uint8Array(32).fill(3)),
      storedAt: 1,
    };
    await sim.store.put(entry);
    sim.gw.simulation.setPaused(true);
    for (let i = 0; i < 4; i++) {
      await sweep();
      advanceSlots(40);
      await sleep(10);
    }
    await sweep();
    await sleep(20);
    expect(await sim.store.get(unknown, solver.address)).not.toBeNull();
  });

  it("deletes an entry no sooner than 32 slots after a sweep first found it unusable", async () => {
    const { solver, made } = await committed();
    // Past the reveal deadline at the finalized clock too: the entry is unusable.
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await sim.gw.simulation.advanceClock(60);
    sim.gw.simulation.setPaused(true);

    await sweep(); // first finds it
    await sleep(20);
    expect(await kept(made.bounty, solver)).not.toBeNull();
    advanceSlots(31);
    await sweep();
    await sleep(20);
    expect(await kept(made.bounty, solver), "31 slots after it was found").not.toBeNull();
    advanceSlots(1);
    await sweep();
    await vi.waitFor(async () => expect(await kept(made.bounty, solver)).toBeNull(), {
      timeout: 2_000,
    });
  });

  it("keeps an entry with no submission before the commit deadline, deletes it after", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 7);
    const made = await createSol(sim, creator, p);
    await sim.store.put({
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2,
      solution: p.solution,
      commitment: toHex(new Uint8Array(32).fill(5)),
      storedAt: 1,
    });
    sim.gw.simulation.setPaused(true);
    // Before the commit deadline a commit may be on its way: the entry is never found unusable.
    for (let i = 0; i < 4; i++) {
      await sweep();
      advanceSlots(33);
      await sleep(10);
    }
    await sweep();
    await sleep(20);
    expect(await sim.store.get(made.bounty, solver.address)).not.toBeNull();

    sim.gw.simulation.setPaused(false);
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    await sim.gw.simulation.advanceClock(60);
    sim.gw.simulation.setPaused(true);
    await sweep();
    advanceSlots(32);
    await sweep();
    await vi.waitFor(
      async () => expect(await sim.store.get(made.bounty, solver.address)).toBeNull(),
      { timeout: 2_000 },
    );
  });
});

describe("never deleted while a Committed submission can still be revealed", () => {
  it("the close of an earlier bounty's submission does not delete the entry of the new bounty at the same address", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const first = await createSol(sim, creator, p, { id: 77n });
    await sim.gw.commit({ bounty: first.bounty, solution: p.solution }, { signer: solver });
    // The first bounty runs out and is closed with nothing paid.
    await sim.gw.simulation.jumpTo(first.bounty, "reveal-deadline");
    await sim.gw.closeBounty({ bounty: first.bounty }, { signer: creator });
    expect(sim.gw.world.bounties.has(first.bounty)).toBe(false);
    // The same creator and id make a new bounty at the same address.
    const second = await createSol(sim, creator, p, { id: 77n });
    expect(second.bounty).toBe(first.bounty);

    // The solver closes the stale submission of the old bounty, then commits to the new one
    // before the close is finalized.
    await sim.gw.closeSubmission({ bounty: second.bounty }, { signer: solver });
    await sim.gw.commit({ bounty: second.bounty, solution: p.solution }, { signer: solver });
    const status = await sim.gw.getSolverStatus(second.bounty, solver.address);
    expect(status?.submission?.state).toBe(1);
    expect(status?.solutionStored).toBe(true);

    // The earlier close is finalized now; the new commit's entry must survive it.
    await sim.gw.simulation.advanceClock(20);
    await sleep(200);
    expect(await kept(second.bounty, solver)).not.toBeNull();
    expect((await sim.gw.getSolverStatus(second.bounty, solver.address))?.solutionStored).toBe(
      true,
    );
  });
});
