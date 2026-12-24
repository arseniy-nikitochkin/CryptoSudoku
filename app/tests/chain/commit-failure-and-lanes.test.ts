/**
 * A failed commit and the stored solution (the `ChainGateway` contract on
 * spec 7.2 "Solution storage"): it removes only its own entry, only when the
 * chain does not hold that entry's commitment and the send is known not to
 * have landed, and it puts back the entry it replaced. And the queue: actions
 * on one bounty by one signer run one at a time, in call order (spec 8: while
 * a commit is pending the app sends no other).
 */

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
  /** Cancels the commit once its solution is stored, optionally writing `foreign` first. */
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

  it("an entry another writer put meanwhile (same key, other commitment) is left alone", async () => {
    const { solver, made } = await afterFirstCommit();
    const foreign = {
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2 as const,
      solution: filler(),
      commitment: toHex(new Uint8Array(32).fill(0xee)),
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
    const after = await sim.store.get(made.bounty, solver.address);
    expect(after?.commitment).toBe(foreign.commitment);
    expect(after?.storedAt).toBe(123);
  });

  it("an entry with the same commitment but another storedAt is not its own", async () => {
    const { solver, made } = await afterFirstCommit();
    // The commitment this commit will make; another writer stores the same one, at another time.
    const ownCommitment = toHex(await computeCommitment(made.bounty, solver.address, filler()));
    const other = {
      bounty: made.bounty,
      solver: solver.address,
      boxSide: 2 as const,
      solution: filler(),
      commitment: ownCommitment,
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
    // Neither removed nor replaced by the entry the failed commit had replaced.
    const after = await sim.store.get(made.bounty, solver.address);
    expect(after?.commitment).toBe(ownCommitment);
    expect(after?.storedAt).toBe(1);
  });

  it("when the chain already holds its commitment, the entry stays and nothing older is put back", async () => {
    const { solver, made, p, first } = await afterFirstCommit();
    // Make the replaced entry recognisable: it is older than any new one.
    const old = await sim.store.get(made.bounty, solver.address);
    if (!old) throw new Error("missing entry");
    await sim.store.put({ ...old, storedAt: 1 });
    // The same solution again: the same commitment as on chain. Cancel it after it stored.
    const controller = cancelAfterStoring();
    await expect(
      sim.gw.commit(
        { bounty: made.bounty, solution: p.solution },
        { signer: solver, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ detail: { kind: "cancelled" } });
    const after = await sim.store.get(made.bounty, solver.address);
    expect(after?.commitment).toBe(toHex(first.commitment));
    // Its own entry stayed (storedAt is the new commit's, not the older 1).
    expect(after?.storedAt).toBeGreaterThan(1);
  });
});

describe("actions on one bounty by one signer run one at a time, in call order", () => {
  const ids = (events: readonly ChainEvent[], kind: string) =>
    events
      .filter((e) => e.type === "operation.started" && e.operation.kind === kind)
      .map((e) => e.operationId);

  it("the second commit starts its first step after the first operation finished", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const from = sim.events.length;
    const a = sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const b = sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const [ra, rb] = await Promise.all([a, b]);
    const events = sim.events.slice(from);
    const [idA, idB] = ids(events, "commit");
    expect(idA).toBeDefined();
    expect(idB).toBeDefined();
    const aFinished = events.findIndex(
      (e) => e.type === "operation.finished" && e.operationId === idA,
    );
    const bFirstStep = events.findIndex((e) => e.type === "step.started" && e.operationId === idB);
    expect(aFinished).toBeGreaterThan(-1);
    expect(bFirstStep).toBeGreaterThan(aFinished);
    // In call order: the first call took the earlier sequence number.
    expect(ra.seq).toBeLessThan(rb.seq);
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
    const b = sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver, signal: controller.signal },
    );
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
    const [, idB] = ids(events, "commit");
    expect(events.some((e) => e.type === "step.started" && e.operationId === idB)).toBe(false);
    expect(events.some((e) => e.type === "tx.built" && e.operationId === idB)).toBe(false);
    expect(
      events.find((e) => e.type === "operation.finished" && e.operationId === idB),
    ).toMatchObject({ outcome: "cancelled" });
    // Only one commit landed.
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(1);
  });
});
