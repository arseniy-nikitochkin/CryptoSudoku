/**
 * A failed commit and the stored solution (the `ChainGateway` contract on
 * spec 7.2 "Solution storage"): it removes only its own entry, only when the
 * chain does not hold that entry's commitment and the send is known not to
 * have landed, and it puts back the entry it replaced. And the queue: actions
 * on one bounty by one signer run one at a time, in call order (spec 8: while
 * a commit is pending the app sends no other).
 */

import type { Address } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ChainEvent, computeCommitment, isChainError, toHex } from "../../src/chain/index.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A solution of the right length that the unchecked path sends as it is. */
const filler = () => new Uint8Array(16).fill(1);

async function afterFirstCommit() {
  const creator = await sim.signer();
  const solver = await sim.signer();
  const p = puzzle(2, 5);
  const made = await createSol(sim, creator, p);
  const first = await sim.gw.commit(
    { bounty: made.bounty, solution: p.solution },
    { signer: solver },
  );
  return { creator, solver, p, made, first };
}

describe("a failed commit restores what it replaced", () => {
  it("a commit refused by the program (CommitClosed) puts back the earlier entry", async () => {
    const { solver, made, first } = await afterFirstCommit();
    const before = await sim.store.get(made.bounty, solver.address);
    expect(before?.commitment).toBe(toHex(first.commitment));
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");

    const caught = await sim.gw
      .commit({ bounty: made.bounty, solution: filler() }, { signer: solver, unchecked: true })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isChainError(caught) && caught.detail).toMatchObject({
      kind: "program",
      error: "CommitClosed",
      landed: true,
    });
    const after = await sim.store.get(made.bounty, solver.address);
    expect(after?.commitment).toBe(before?.commitment);
    expect(after?.storedAt).toBe(before?.storedAt);
    expect([...(after?.solution ?? [])]).toEqual([...(before?.solution ?? [])]);
  });

  it("a first commit refused by the program leaves no entry behind", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: p.solution },
        { signer: solver, unchecked: true },
      ),
    ).rejects.toMatchObject({ detail: { kind: "program", error: "CommitClosed" } });
    expect(await sim.store.get(made.bounty, solver.address)).toBeNull();
  });

  it("an early refusal (InvalidSolution) never touches the earlier entry", async () => {
    const { solver, made, first } = await afterFirstCommit();
    const wrong = new Uint8Array(16).fill(1);
    await expect(
      sim.gw.commit({ bounty: made.bounty, solution: wrong }, { signer: solver }),
    ).rejects.toMatchObject({ detail: { kind: "precheck", error: "InvalidSolution" } });
    expect((await sim.store.get(made.bounty, solver.address))?.commitment).toBe(
      toHex(first.commitment),
    );
  });

  it("a send that expired in the simulation, where it is known never to land, removes its entry", async () => {
    const { solver, made, first } = await afterFirstCommit();
    // A second, different commit whose every send is dropped.
    sim.gw.simulation.setFaults({ dropRate: 1 });
    let finished = false;
    const failed = sim.gw
      .commit({ bounty: made.bounty, solution: filler() }, { signer: solver, unchecked: true })
      .then(
        () => null,
        (e: unknown) => e,
      )
      .finally(() => {
        finished = true;
      });
    while (!finished) {
      await sim.gw.simulation.advanceClock(5);
      await sleep(5);
    }
    const caught = await failed;
    expect(isChainError(caught) && caught.detail.kind).toBe("expired");
    sim.gw.simulation.setFaults({ dropRate: 0 });
    // The first commit's entry is back, the dropped commit's is gone.
    const after = await sim.store.get(made.bounty, solver.address);
    expect(after?.commitment).toBe(toHex(first.commitment));
  });
});

describe("a failed commit removes only its own entry", () => {
  /** Cancels the commit once its solution is stored, optionally running `onStored` first. */
  function cancelAfterStoring(onStored?: () => void): AbortController {
    const controller = new AbortController();
    const off = sim.gw.subscribe((e) => {
      if (e.type === "step.finished" && e.step === "store-solution") {
        off();
        onStored?.();
        controller.abort();
      }
    });
    return controller;
  }
  const createdSlotOf = async (bounty: Address) => {
    const view = await sim.gw.getBounty(bounty);
    if (!view) throw new Error("no bounty");
    return view.account.createdSlot;
  };
  const hasEntry = async (
    bounty: Address,
    solver: Address,
    commitment: string,
    slot: number | null,
  ) => {
    const found = await sim.store.get(bounty, solver, { commitment, bountyCreatedSlot: slot });
    return found !== null && (found.bountyCreatedSlot ?? null) === slot ? found : null;
  };

  it("an entry with another identity put meanwhile is left alone, and so is the earlier one; its own goes", async () => {
    const { solver, made, first } = await afterFirstCommit();
    const slot = await createdSlotOf(made.bounty);
    const foreign = {
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2 as const,
      solution: filler(),
      commitment: toHex(new Uint8Array(32).fill(0xee)),
      bountyCreatedSlot: slot,
      storedAt: 123,
    };
    const controller = cancelAfterStoring(() => {
      void sim.store.put(foreign);
    });
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: filler() },
        { signer: solver, unchecked: true, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ detail: { kind: "cancelled" } });
    const kept = await hasEntry(made.bounty, solver.address, foreign.commitment, slot);
    expect(kept?.storedAt).toBe(123);
    expect(
      await hasEntry(made.bounty, solver.address, toHex(first.commitment), slot),
    ).not.toBeNull();
    const own = toHex(await computeCommitment(made.bounty, solver.address, filler()));
    expect(await hasEntry(made.bounty, solver.address, own, slot)).toBeNull();
  });

  it("the same commitment recorded for another bounty instance is a different entry and is left alone", async () => {
    const { solver, made } = await afterFirstCommit();
    const slot = await createdSlotOf(made.bounty);
    const ownCommitment = toHex(await computeCommitment(made.bounty, solver.address, filler()));
    const other = {
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2 as const,
      solution: filler(),
      commitment: ownCommitment,
      bountyCreatedSlot: slot + 1,
      storedAt: 1,
    };
    const controller = cancelAfterStoring(() => {
      void sim.store.put(other);
    });
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: filler() },
        { signer: solver, unchecked: true, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ detail: { kind: "cancelled" } });
    expect((await hasEntry(made.bounty, solver.address, ownCommitment, slot + 1))?.storedAt).toBe(
      1,
    );
    expect(await hasEntry(made.bounty, solver.address, ownCommitment, slot)).toBeNull();
  });

  it("an entry with the same identity that existed before the commit is kept", async () => {
    const { solver, made } = await afterFirstCommit();
    const slot = await createdSlotOf(made.bounty);
    const ownCommitment = toHex(await computeCommitment(made.bounty, solver.address, filler()));
    await sim.store.put({
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2,
      solution: filler(),
      commitment: ownCommitment,
      bountyCreatedSlot: slot,
      storedAt: 1,
    });
    const controller = cancelAfterStoring();
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: filler() },
        { signer: solver, unchecked: true, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ detail: { kind: "cancelled" } });
    // Kept, and still the earlier copy: a write never replaces an entry of its identity.
    expect((await hasEntry(made.bounty, solver.address, ownCommitment, slot))?.storedAt).toBe(1);
  });

  it("when the chain already holds its commitment, the entry stays", async () => {
    const { solver, made, p, first } = await afterFirstCommit();
    const slot = await createdSlotOf(made.bounty);
    // Another browser committed it: this one has no entry. The guard is skipped to send the same commit.
    await sim.store.delete(made.bounty, solver.address, {
      commitment: toHex(first.commitment),
      bountyCreatedSlot: slot,
    });
    const controller = cancelAfterStoring();
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: p.solution },
        { signer: solver, unchecked: true, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ detail: { kind: "cancelled" } });
    expect(
      await hasEntry(made.bounty, solver.address, toHex(first.commitment), slot),
    ).not.toBeNull();
  });
});

describe("an identical commit sends nothing", () => {
  it("resolves with alreadyCommitted, no transaction, the same sequence number, and keeps one entry", async () => {
    const { solver, made, p, first } = await afterFirstCommit();
    const from = sim.events.length;
    const again = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    expect(again.alreadyCommitted).toBe(true);
    expect(again.seq).toBe(first.seq);
    expect(again.signatures).toEqual([]);
    const events = sim.events.slice(from);
    expect(events.some((e) => e.type === "tx.built")).toBe(false);
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(1);
    expect(await sim.store.entries(made.bounty, solver.address)).toHaveLength(1);
  });
});

describe("one commit at a time per bounty and signer (spec 8)", () => {
  it("a second commit while one is pending is refused with commit-pending, sends nothing, and the first lands", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const from = sim.events.length;
    const a = sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const b = sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const refused = await b.then(
      () => null,
      (e: unknown) => e,
    );
    expect(isChainError(refused) && refused.detail).toEqual({
      kind: "commit-pending",
      bounty: made.bounty,
      solver: solver.address,
    });
    const first = await a;
    expect(first.seq).toBe(0);
    const events = sim.events.slice(from);
    expect(events.filter((e) => e.type === "tx.built")).toHaveLength(1);
    expect(events.filter((e) => e.type === "operation.started")).toHaveLength(1);
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(1);
    // Once the first is over, a commit is accepted again.
    await expect(
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver }),
    ).resolves.toMatchObject({ alreadyCommitted: true });
  });

  it("a commit after a failed one is accepted: the pending mark goes with the failure", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: new Uint8Array(16).fill(1) },
        { signer: solver },
      ),
    ).rejects.toMatchObject({ detail: { kind: "precheck", error: "InvalidSolution" } });
    await expect(
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver }),
    ).resolves.toMatchObject({ seq: 0 });
  });

  it("the same signer committing on another bounty, or another signer on this one, is not refused", async () => {
    const creator = await sim.signer();
    const s1 = await sim.signer();
    const s2 = await sim.signer();
    const p = puzzle(2, 5);
    const one = await createSol(sim, creator, p);
    const two = await createSol(sim, creator, p);
    await expect(
      Promise.all([
        sim.gw.commit({ bounty: one.bounty, solution: p.solution }, { signer: s1 }),
        sim.gw.commit({ bounty: two.bounty, solution: p.solution }, { signer: s1 }),
        sim.gw.commit({ bounty: one.bounty, solution: p.solution }, { signer: s2 }),
      ]),
    ).resolves.toHaveLength(3);
  });
});

describe("actions on one bounty by one signer run one at a time, in call order", () => {
  const ids = (events: readonly ChainEvent[], kind: string) =>
    events
      .filter((e) => e.type === "operation.started" && e.operation.kind === kind)
      .map((e) => e.operationId);

  it("an action queued behind a commit starts its first step after the commit finished", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const from = sim.events.length;
    const a = sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    // A reveal reads the Submission the commit creates: begun first, it would not find one.
    const b = sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    const failed = b.then(
      () => null,
      (e: unknown) => e,
    );
    const ra = await a;
    const caught = await failed;
    expect(isChainError(caught) && caught.detail).toMatchObject({
      kind: "precheck",
      error: "RevealNotOpen",
    });
    const events = sim.events.slice(from);
    const idA = ids(events, "commit")[0];
    const idB = ids(events, "reveal")[0];
    expect(idA).toBeDefined();
    expect(idB).toBeDefined();
    const aFinished = events.findIndex(
      (e) => e.type === "operation.finished" && e.operationId === idA,
    );
    const bFirstStep = events.findIndex((e) => e.type === "step.started" && e.operationId === idB);
    expect(aFinished).toBeGreaterThan(-1);
    expect(bFirstStep).toBeGreaterThan(aFinished);
    expect(ra.seq).toBe(0);
  });

  it("two signers do not wait for each other", async () => {
    const creator = await sim.signer();
    const s1 = await sim.signer();
    const s2 = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const from = sim.events.length;
    await Promise.all([
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: s1 }),
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: s2 }),
    ]);
    const events = sim.events.slice(from);
    const [idA, idB] = ids(events, "commit");
    const aFinished = events.findIndex(
      (e) => e.type === "operation.finished" && e.operationId === idA,
    );
    const bFirstStep = events.findIndex((e) => e.type === "step.started" && e.operationId === idB);
    expect(bFirstStep).toBeGreaterThan(-1);
    expect(bFirstStep).toBeLessThan(aFinished);
  });

  it("the same signer on two bounties does not wait either", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const one = await createSol(sim, creator, p);
    const two = await createSol(sim, creator, p);
    const from = sim.events.length;
    await Promise.all([
      sim.gw.commit({ bounty: one.bounty, solution: p.solution }, { signer: solver }),
      sim.gw.commit({ bounty: two.bounty, solution: p.solution }, { signer: solver }),
    ]);
    const events = sim.events.slice(from);
    const [idA, idB] = ids(events, "commit");
    const aFinished = events.findIndex(
      (e) => e.type === "operation.finished" && e.operationId === idA,
    );
    expect(
      events.findIndex((e) => e.type === "step.started" && e.operationId === idB),
    ).toBeLessThan(aFinished);
  });

  it("a waiting action can be cancelled: it rejects with cancelled, does nothing, and the first still lands", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const from = sim.events.length;
    const controller = new AbortController();
    const a = sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const b = sim.gw.reveal({ bounty: made.bounty }, { signer: solver, signal: controller.signal });
    const failed = b.then(
      () => null,
      (e: unknown) => e,
    );
    controller.abort();
    const caught = await failed;
    expect(isChainError(caught) && caught.detail).toEqual({ kind: "cancelled" });
    const result = await a;
    expect(result.seq).toBe(0);

    const events = sim.events.slice(from);
    const idB = ids(events, "reveal")[0];
    expect(idB).toBeDefined();
    expect(events.some((e) => e.type === "step.started" && e.operationId === idB)).toBe(false);
    expect(events.some((e) => e.type === "tx.built" && e.operationId === idB)).toBe(false);
    expect(
      events.find((e) => e.type === "operation.finished" && e.operationId === idB),
    ).toMatchObject({ outcome: "cancelled" });
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(1);
  });

  it("cancelling a queued action does not let the next start alongside the running one", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const from = sim.events.length;
    const controller = new AbortController();
    const a = sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const b = sim.gw.reveal({ bounty: made.bounty }, { signer: solver, signal: controller.signal });
    const c = sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    const bFailed = b.then(
      () => null,
      (e: unknown) => e,
    );
    const cFailed = c.then(
      () => null,
      (e: unknown) => e,
    );
    controller.abort();
    expect(isChainError(await bFailed) && (await bFailed)).toMatchObject({
      detail: { kind: "cancelled" },
    });
    await a;
    // c ran after a, found the Submission it made, and met the closed window of the reveal.
    expect(isChainError(await cFailed) && (await cFailed)).toMatchObject({
      detail: { kind: "precheck", error: "RevealNotOpen" },
    });
    const events = sim.events.slice(from);
    const idA = ids(events, "commit")[0];
    const idC = ids(events, "reveal")[1];
    const aFinished = events.findIndex(
      (e) => e.type === "operation.finished" && e.operationId === idA,
    );
    const cFirstStep = events.findIndex((e) => e.type === "step.started" && e.operationId === idC);
    expect(aFinished).toBeGreaterThan(-1);
    expect(cFirstStep).toBeGreaterThan(aFinished);
  });
});
