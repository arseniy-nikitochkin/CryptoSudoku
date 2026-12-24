/**
 * The narrator (spec 8 "Showing what happens on-chain"): one sentence per
 * event kind it covers, and a check event's sentence names the check and the
 * error of spec 5.7.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ActivityState,
  createActivityState,
  foldActivity,
  type OperationView,
  reduceActivity,
  selectOperations,
} from "../../src/features/activity/model.ts";
import { narrate, operationTitle } from "../../src/features/activity/narrator.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";
import { ev, info, resetSeq } from "./helpers.ts";

let sim: Sim;
beforeEach(async () => {
  resetSeq();
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const CTX = { msPerSlot: 400 } as const;

/** Every sentence of an operation's log, in order. */
function sentences(op: OperationView): string[] {
  return op.log
    .map((entry) => narrate(entry, { op, ...CTX })?.text)
    .filter((t): t is string => typeof t === "string");
}

function opOf(state: ActivityState, kind: OperationView["kind"]): OperationView {
  const op = selectOperations(state, (o) => o.kind === kind)[0];
  if (!op) throw new Error(`no ${kind} operation`);
  return op;
}

describe("sentences for a real run", () => {
  it("create, commit and reveal-and-claim are told in order with their own facts", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p, { winners: 2 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    const state = foldActivity(createActivityState(), sim.events);

    const create = sentences(opOf(state, "create-bounty"));
    expect(create[0]).toMatch(/^You create a 4×4 bounty: 2 winners, .* each\.$/);
    expect(
      create.some((s) =>
        /The app builds the create bounty transaction: [\d,]+ of 1,232 bytes/.test(s),
      ),
    ).toBe(true);
    expect(create.some((s) => s.startsWith("Landed in slot "))).toBe(true);
    expect(
      create.some((s) => /^The bounty is live and holds the prize\. Commits close at /.test(s)),
    ).toBe(true);

    const commit = sentences(opOf(state, "commit"));
    expect(commit[0]).toBe("You commit a solution: only a hash of it goes on-chain now.");
    expect(commit.some((s) => s.startsWith("Commitment "))).toBe(true);
    expect(commit).toContain(
      "Kept in memory only: closing this tab loses it, and the reveal needs it.",
    );
    expect(commit).toContain(
      "Sent. The RPC's preflight simulation ran it first and found no error.",
    );
    expect(commit.some((s) => /^Confirmed at slot .* Finalized in about /.test(s))).toBe(true);
    expect(commit).toContain("Committed with sequence number 0. Lower numbers rank first.");

    const reveal = sentences(opOf(state, "reveal-and-claim"));
    expect(reveal[0]).toMatch(/^You reveal and claim in one transaction/);
    // Spec 7.2: the solver must still have the solution until it can no longer be used. The
    // operation itself deletes nothing; the deletion waits for the reveal to be finalized.
    expect(reveal).not.toContain("The stored solution is deleted: it is public on-chain now.");
    expect(
      reveal.some((s) => /^You are a winner and paid .* in the same transaction\.$/.test(s)),
    ).toBe(true);
    expect(reveal.some((s) => s.startsWith("The program hashes the revealed solution"))).toBe(true);
  });

  it("an unchecked send is said to skip the preflight, and a failing check names the check and the error", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw
      .reveal({ bounty: made.bounty }, { signer: solver, unchecked: true })
      .catch(() => {});
    const state = foldActivity(createActivityState(), sim.events);
    const text = sentences(opOf(state, "reveal-and-claim"));
    expect(text).toContain(
      "Sent without the preflight simulation: the program decides, and the fee is paid either way.",
    );
    const fail = text.find((s) => s.startsWith("Fails: "));
    expect(fail).toBeDefined();
    expect(fail).toContain("RevealNotOpen · 6015");
    // The last sentence is the failure of the whole action, with the fee said.
    expect(text.at(-1)).toContain("RevealNotOpen · 6015");
    expect(text.at(-1)).toContain("The fee is paid; every other effect is rolled back.");
  });
});

describe("sentences for single events", () => {
  /** The operation's start, then each event built by `make` (so sequence numbers increase). */
  function stateWith(
    kind: Parameters<typeof info>[1],
    make: () => ReturnType<typeof ev>[] = () => [],
    over = {},
  ) {
    let state = reduceActivity(
      createActivityState(),
      ev("op", "operation.started", { operation: info("op", kind, over) }),
    );
    for (const e of make()) state = reduceActivity(state, e);
    return state;
  }
  function last(state: ActivityState): string {
    const op = state.operations.op as OperationView;
    const entry = op.log.at(-1);
    if (!entry) throw new Error("no log entry");
    return narrate(entry, { op, ...CTX })?.text ?? "";
  }

  it("a failing check says which check and which error, with its number from 5.7", () => {
    const state = stateWith("reveal", () => [
      ev("op", "check", {
        txId: "t",
        run: "execution",
        instructionIndex: 0,
        instruction: "reveal",
        checkId: "commitment",
        kind: "state",
        status: "fail",
        error: "CommitmentMismatch",
      }),
    ]);
    const text = last(state);
    expect(text).toMatch(/^Fails: .+\. CommitmentMismatch · \d+\.$/);
    // The check is named by its catalogue label, not by its bare id.
    expect(text).not.toMatch(/^Fails: commitment\./);
  });

  it("a check that failed in the preflight says it was the preflight", () => {
    const state = stateWith("commit", () => [
      ev("op", "check", {
        txId: "t",
        run: "preflight",
        instructionIndex: 0,
        instruction: "commit",
        checkId: "open",
        kind: "state",
        status: "fail",
        error: "CommitClosed",
      }),
    ]);
    expect(last(state)).toMatch(
      /^The preflight simulation finds that it fails: .+\. CommitClosed · 6014\.$/,
    );
  });

  it("a failing board check says where the rule broke", () => {
    const state = stateWith("reveal", () => [
      ev("op", "check", {
        txId: "t",
        run: "execution",
        instructionIndex: 0,
        instruction: "reveal",
        checkId: "solution",
        kind: "state",
        status: "fail",
        error: "InvalidSolution",
        detail: {
          kind: "board",
          boxSide: 2,
          reason: "repeat",
          cell: 1,
          firstCell: 0,
          value: 3,
          given: null,
          unit: { kind: "row", index: 0 },
        },
      }),
    ]);
    expect(last(state)).toContain("3 appears twice in row 1.");
  });

  it("the finalized-clock wait is explained with the opening time", () => {
    const state = stateWith("reveal", () => [
      ev("op", "step.started", {
        stepId: "s",
        step: "wait-for-finalized-clock",
        detail: { until: 1_700_000_100 },
        placeholder: false,
      }),
    ]);
    expect(last(state)).toMatch(
      /^The app waits until the finalized clock, 32 slots behind, passes .+, so the reveal cannot land early \(spec 7\.2\)\.$/,
    );
  });

  it("a moved clock gives both slots, and a cancelled action says cancelled", () => {
    const moved = stateWith("move-clock", () => [
      ev("op", "clock.moved", {
        from: { slot: 10, unixTimestamp: 1_700_000_000 },
        to: { slot: 500, unixTimestamp: 1_700_000_200 },
        reason: "advance",
      }),
    ]);
    expect(last(moved)).toMatch(/^The clock moves from slot 10 to 500, .+ on the chain\.$/);
    const cancelled = stateWith("commit", () => [
      ev("op", "operation.finished", {
        kind: "commit",
        outcome: "cancelled",
        error: null,
        result: null,
      }),
    ]);
    expect(last(cancelled)).toBe("Cancelled.");
  });

  it("a tx.failed that landed says the fee is paid; one refused before landing says no fee was paid", () => {
    const failed = (landed: boolean) =>
      stateWith("commit", () => [
        ev("op", "tx.failed", {
          txId: "t",
          signature: null,
          landedSlot: landed ? 9 : null,
          landed,
          stage: landed ? "execution" : "preflight",
          error: {
            kind: "program",
            error: "CommitClosed",
            instruction: "commit",
            checkId: "open",
            landed,
          },
          computeUnits: null,
          feeLamports: 5_000n,
        }),
      ]);
    expect(last(failed(true))).toContain("The fee is paid; every other effect is rolled back.");
    expect(last(failed(false))).toContain("nothing was sent and no fee was paid");
  });

  it("the titles of the operations are the ones a person reads", () => {
    const op = stateWith("close-bounty").operations.op as OperationView;
    expect(operationTitle(op)).toBe("Close bounty");
  });
});
