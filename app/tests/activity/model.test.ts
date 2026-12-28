/**
 * The activity reducer (spec 8 "Showing what happens on-chain"): operations,
 * their transactions' stages in order, local steps, proof chunks, and the
 * bounded history in which a pruned operation's late events are ignored.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createActivityState,
  foldActivity,
  isSettled,
  reduceActivity,
  selectOperations,
  TX_STAGES,
} from "../../src/features/activity/model.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";
import { ev, info, resetSeq, startFinish } from "./helpers.ts";

let sim: Sim;
beforeEach(async () => {
  resetSeq();
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

/** Waits (real time, 16x speed) until every transaction of the log is finalized. */
async function untilFinalized(): Promise<void> {
  const built = () => sim.events.filter((e) => e.type === "tx.built").length;
  const finalized = () => sim.events.filter((e) => e.type === "tx.finalized").length;
  for (let i = 0; i < 100 && finalized() < built(); i++)
    await new Promise((r) => setTimeout(r, 50));
  expect(finalized()).toBe(built());
}

describe("operations from a real run", () => {
  it("a create and a commit become two operations, newest first, each with its transaction's stages in order", async () => {
    const creator = await sim.signer("creator");
    const solver = await sim.signer("solver");
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const committed = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    await untilFinalized();

    const state = foldActivity(createActivityState(), sim.events);
    const ops = selectOperations(state, (o) => o.kind === "create-bounty" || o.kind === "commit");
    expect(ops.map((o) => o.kind)).toEqual(["commit", "create-bounty"]);

    const commit = ops[0];
    expect(commit?.id).toBe(committed.operationId);
    expect(commit?.status).toBe("succeeded");
    expect(commit?.partial).toBe(false);
    expect(commit?.finished?.result).toMatchObject({ seq: 0 });
    expect(commit?.txOrder).toHaveLength(1);
    const tx = commit?.txs[commit.txOrder[0] as string];
    expect(tx).toMatchObject({ label: "commit", status: "succeeded", stage: "finalized" });
    // Every stage was reached, in the order of the spec, one event after the other.
    const seqs = TX_STAGES.map((stage) => tx?.stages[stage]?.seq as number);
    expect(seqs.every((s) => typeof s === "number")).toBe(true);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(tx?.signature).toBe(committed.signatures[0]);
    expect(commit && isSettled(commit)).toBe(true);

    const create = ops[1];
    expect(create?.finished?.result).toMatchObject({
      commitDeadline: made.commitDeadline,
      revealDeadline: made.revealDeadline,
    });
    expect(create?.steps.map((s) => s.step)).toContain("validate-board");
    expect(create?.steps.every((s) => s.finished?.ok === true)).toBe(true);
  });

  it("a failed transaction is marked failed with the landed flag, the error and the failing check", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw
      .reveal({ bounty: made.bounty }, { signer: solver, unchecked: true })
      .catch(() => {});
    const state = foldActivity(createActivityState(), sim.events);
    const [reveal] = selectOperations(state, (o) => o.kind === "reveal-and-claim");
    expect(reveal?.status).toBe("failed");
    expect(reveal?.finished?.error).toMatchObject({ kind: "program", error: "RevealNotOpen" });
    const tx = reveal?.txs[reveal.txOrder[0] as string];
    expect(tx?.status).toBe("failed");
    expect(tx?.failure).toMatchObject({
      landed: true,
      stage: "execution",
      error: { error: "RevealNotOpen", checkId: "opened" },
    });
    const checks = Object.values(tx?.checks ?? {}).flat();
    expect(checks.at(-1)).toMatchObject({
      checkId: "opened",
      status: "fail",
      error: "RevealNotOpen",
    });
  });
});

describe("applying events", () => {
  it("ignores an event whose seq was already applied, returning the same state", () => {
    const [started, finished] = startFinish("op-a");
    const once = reduceActivity(createActivityState(), started as never);
    const done = reduceActivity(once, finished as never);
    expect(reduceActivity(done, started as never)).toBe(done);
    expect(reduceActivity(done, finished as never)).toBe(done);
  });

  it("an event of an operation whose start is missing makes a partial operation", () => {
    const state = reduceActivity(
      createActivityState(),
      ev("op-late", "tx.finalized", { txId: "t1", signature: "s", landedSlot: 5 }),
    );
    const op = state.operations["op-late"];
    expect(op?.partial).toBe(true);
    expect(op?.kind).toBeNull();
    expect(op?.txs.t1).toMatchObject({ stage: "finalized", partial: true, label: null });
  });

  it("a stage never moves back: a late tx.sent after finalized keeps the furthest stage", () => {
    let state = createActivityState();
    for (const e of [
      ev("op-x", "operation.started", { operation: info("op-x", "commit") }),
      ev("op-x", "tx.processed", {
        txId: "t",
        signature: "s",
        landedSlot: 9,
        computeUnits: 1,
        feeLamports: 5n,
      }),
      ev("op-x", "tx.finalized", { txId: "t", signature: "s", landedSlot: 9 }),
      ev("op-x", "tx.sent", { txId: "t", attempt: 1, signature: "s", preflight: "passed" }),
    ])
      state = reduceActivity(state, e);
    expect(state.operations["op-x"]?.txs.t?.stage).toBe("finalized");
  });

  it("proof chunks only move forward: a late written after confirmed stays confirmed, and the counts follow", () => {
    const chunk = (index: number, stage: string) =>
      ev("op-p", "chunk", {
        txId: `c${index}`,
        buffer: "Buf1111111111111111111111111111111111111111",
        index,
        total: 3,
        offset: index * 960,
        bytes: 960,
        stage,
        provisional: true,
      });
    let state = reduceActivity(
      createActivityState(),
      ev("op-p", "operation.started", {
        operation: info("op-p", "prove-and-submit", { scheme: 5 }),
      }),
    );
    for (const e of [
      chunk(0, "sending"),
      chunk(0, "confirmed"),
      chunk(0, "written"),
      chunk(1, "written"),
    ])
      state = reduceActivity(state, e);
    const proof = state.operations["op-p"]?.proof;
    expect(proof?.chunkTotal).toBe(3);
    expect(proof?.chunks.map((c) => c.stage)).toEqual(["confirmed", "written", "queued"]);
    expect(proof?.chunkCounts).toEqual({
      queued: 1,
      sending: 0,
      written: 1,
      confirmed: 1,
      failed: 0,
    });
  });
});

describe("pruning and late events", () => {
  it("keeps at most the limit, dropping the oldest finished operations and keeping running ones", () => {
    let state = createActivityState({ operations: 3 });
    // op-1 never finishes; op-2 to op-4 do.
    state = reduceActivity(
      state,
      ev("op-1", "operation.started", { operation: info("op-1", "commit") }),
    );
    for (const id of ["op-2", "op-3", "op-4"]) state = foldActivity(state, startFinish(id));
    expect(state.order).toEqual(["op-4", "op-3", "op-1"]);
    expect(Object.keys(state.operations).sort()).toEqual(["op-1", "op-3", "op-4"]);
    expect(state.forgotten).toEqual(["op-2"]);
    expect(state.operations["op-1"]?.status).toBe("running");
  });

  it("an event of a pruned operation is ignored: it does not bring the operation back", () => {
    let state = createActivityState({ operations: 2 });
    for (const id of ["op-1", "op-2", "op-3"]) state = foldActivity(state, startFinish(id));
    expect(state.order).toEqual(["op-3", "op-2"]);
    const late = ev("op-1", "tx.finalized", { txId: "t", signature: "s", landedSlot: 4 });
    const after = reduceActivity(state, late);
    expect(after.operations["op-1"]).toBeUndefined();
    expect(after.order).toEqual(["op-3", "op-2"]);
    expect(after.lastSeq).toBe(late.seq);
  });

  it("an event of an operation that was never pruned still creates it", () => {
    let state = createActivityState({ operations: 2 });
    state = foldActivity(state, startFinish("op-1"));
    const after = reduceActivity(
      state,
      ev("op-new", "tx.finalized", { txId: "t", signature: "s", landedSlot: 4 }),
    );
    expect(after.operations["op-new"]).toBeDefined();
  });

  it("the log of one operation is bounded and says how many entries were dropped", () => {
    let state = createActivityState({ logEntries: 3 });
    state = reduceActivity(
      state,
      ev("op-l", "operation.started", { operation: info("op-l", "commit") }),
    );
    for (let i = 0; i < 5; i++)
      state = reduceActivity(
        state,
        ev("op-l", "tx.signed", { txId: `t${i}`, attempt: 1, signature: `sig${i}` }),
      );
    const op = state.operations["op-l"];
    expect(op?.log).toHaveLength(3);
    expect(op?.logDropped).toBe(3);
  });
});
