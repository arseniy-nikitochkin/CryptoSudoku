/**
 * Stored solutions are identified by commitment and the bounty's created_slot
 * (spec 7.2, 8 "Stored solutions"): a commit never overwrites an entry of
 * another identity, an entry is written before the action runs, and the
 * reveal uses the entry that matches the Submission.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toHex } from "../../src/chain/index.ts";
import { solved } from "../helpers/boards.ts";
import { boot, createSol, type Puzzle, type Sim } from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

/** No givens, so that any two different solved boards are two valid solutions. */
const free = (seed: number): Puzzle => ({
  box: 2,
  givens: new Uint8Array(16),
  solution: solved(2, seed),
});

async function setup() {
  const creator = await sim.signer();
  const solver = await sim.signer();
  const p = free(1);
  const made = await createSol(sim, creator, p, { id: 5n });
  const view = await sim.gw.getBounty(made.bounty);
  return { creator, solver, p, made, slot: view?.account.createdSlot ?? -1 };
}

describe("a commit never overwrites an entry of another identity", () => {
  it("committing another solution keeps the earlier entry beside the new one", async () => {
    const { solver, p, made, slot } = await setup();
    const other = solved(2, 2);
    const first = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    const second = await sim.gw.commit(
      { bounty: made.bounty, solution: other, replaces: first.commitment },
      { signer: solver },
    );
    expect(second.seq).toBe(1);
    const entries = await sim.store.entries(made.bounty, solver.address);
    expect(entries.map((e) => [e.commitment, e.bountyCreatedSlot]).sort()).toEqual(
      [
        [toHex(first.commitment), slot],
        [toHex(second.commitment), slot],
      ].sort(),
    );
    const earlier = entries.find((e) => e.commitment === toHex(first.commitment));
    expect([...(earlier?.solution ?? [])]).toEqual([...p.solution]);
  });

  it("the same solution on a re-created bounty (another created_slot) is a second entry", async () => {
    const { creator, solver, p, made, slot } = await setup();
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    // Stop the sweep from tidying: the entry of the old instance may go later, never by this commit.
    const again = await createSol(sim, creator, p, { id: 5n });
    expect(again.bounty).toBe(made.bounty);
    const newSlot = (await sim.gw.getBounty(again.bounty))?.account.createdSlot ?? -1;
    expect(newSlot).not.toBe(slot);
    await sim.gw.closeSubmission({ bounty: again.bounty }, { signer: solver });
    const result = await sim.gw.commit(
      { bounty: again.bounty, solution: p.solution },
      { signer: solver },
    );
    // Same commitment (it binds neither slot nor instance), so the guard counts the stale Submission as none.
    expect(result.alreadyCommitted).toBe(false);
    const entries = await sim.store.entries(again.bounty, solver.address);
    const slots = entries.map((e) => e.bountyCreatedSlot).sort();
    expect(entries.every((e) => e.commitment === toHex(result.commitment))).toBe(true);
    expect(slots).toContain(newSlot);
  });
});

describe("the entry is written before the action runs", () => {
  it("the store is written before the transaction is built, and the entry exists when the commit fails", async () => {
    const { solver, p, made } = await setup();
    const order: string[] = [];
    const put = sim.store.put.bind(sim.store);
    vi.spyOn(sim.store, "put").mockImplementation(async (entry) => {
      order.push("put");
      return put(entry);
    });
    sim.gw.subscribe((e) => {
      if (e.type === "tx.built") order.push("tx.built");
      if (e.type === "tx.sent") order.push("tx.sent");
    });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    expect(order.slice(0, 3)).toEqual(["put", "tx.built", "tx.sent"]);
  });

  it("an aborted commit that never reached the chain has been written first, and the abort removes it", async () => {
    const { solver, p, made } = await setup();
    const controller = new AbortController();
    let seen = false;
    sim.gw.subscribe((e) => {
      if (e.type === "step.finished" && e.step === "store-solution") {
        void sim.store.get(made.bounty, solver.address).then((found) => {
          seen = found !== null;
        });
        controller.abort();
      }
    });
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: p.solution },
        { signer: solver, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ detail: { kind: "cancelled" } });
    expect(seen).toBe(true);
    expect(await sim.store.get(made.bounty, solver.address)).toBeNull();
  });
});

describe("the reveal uses the entry that matches the Submission", () => {
  it("another entry, newer, with another commitment is not used", async () => {
    const { solver, p, made, slot } = await setup();
    const result = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    await sim.store.put({
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2,
      solution: solved(2, 3),
      commitment: toHex(new Uint8Array(32).fill(0xaa)),
      bountyCreatedSlot: slot,
      storedAt: Date.now() + 1_000_000,
    });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).resolves.toMatchObject(
      {
        winner: true,
        seq: result.seq,
      },
    );
  });

  it("an entry with the same commitment for another created_slot is not used (its solution is wrong here)", async () => {
    const { solver, p, made, slot } = await setup();
    const result = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    // Same commitment, another bounty instance, a newer copy whose bytes cannot be the committed ones.
    await sim.store.put({
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2,
      solution: solved(2, 4),
      commitment: toHex(result.commitment),
      bountyCreatedSlot: slot + 7,
      storedAt: Date.now() + 1_000_000,
    });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).resolves.toMatchObject(
      {
        winner: true,
      },
    );
  });

  it("after a recommit, the reveal uses the later commitment's entry, though the earlier one is newer in storage", async () => {
    const { solver, p, made } = await setup();
    const other = solved(2, 2);
    const first = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    await sim.gw.commit(
      { bounty: made.bounty, solution: other, replaces: first.commitment },
      { signer: solver },
    );
    // The earlier entry is touched last: it is the newest, but the Submission holds the other.
    const earlier = (await sim.store.entries(made.bounty, solver.address)).find(
      (e) => e.commitment === toHex(first.commitment),
    );
    if (!earlier) throw new Error("no entry");
    await sim.store.delete(made.bounty, solver.address, {
      commitment: earlier.commitment,
      bountyCreatedSlot: earlier.bountyCreatedSlot ?? null,
    });
    await sim.store.put({ ...earlier, storedAt: Date.now() + 1_000_000 });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).resolves.toMatchObject(
      {
        seq: 1,
      },
    );
  });

  it("with no matching entry, the reveal fails with solution-missing, though another entry exists", async () => {
    const { solver, p, made, slot } = await setup();
    const result = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    await sim.store.delete(made.bounty, solver.address, {
      commitment: toHex(result.commitment),
      bountyCreatedSlot: slot,
    });
    await sim.store.put({
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2,
      solution: solved(2, 3),
      commitment: toHex(new Uint8Array(32).fill(0xbb)),
      bountyCreatedSlot: slot,
      storedAt: Date.now(),
    });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).rejects.toMatchObject({
      detail: { kind: "solution-missing" },
    });
  });
});
