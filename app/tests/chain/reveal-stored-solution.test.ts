/**
 * The reveal and the stored solution (spec 5.3 `reveal`, 5.5, 7.2): the window
 * is checked before anything about the stored solution, the program hashes
 * the solution it is given (so a commitment from elsewhere cannot vouch for a
 * different solution), and a reveal that waits for the finalized clock can be
 * cancelled while the clock is paused.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSubmissionAddress } from "../../src/chain/addresses.ts";
import { type ChainEvent, computeCommitment } from "../../src/chain/index.ts";
import { revealIx } from "../../src/chain/simulated/instructions.ts";
import { solved } from "../helpers/boards.ts";
import { Direct } from "../helpers/direct.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";

const REVEAL_GAP = 60;

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the window comes before the stored solution", () => {
  async function committedThenLost() {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    // This browser lost the solution.
    await sim.store.delete(made.bounty, solver.address);
    return { solver, made };
  }

  it("before reveals open, a reveal with nothing stored fails with RevealNotOpen, not solution-missing", async () => {
    const { solver, made } = await committedThenLost();
    const from = sim.events.length;
    const caught = await sim.gw.reveal({ bounty: made.bounty }, { signer: solver }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(caught).toMatchObject({
      detail: {
        kind: "precheck",
        error: "RevealNotOpen",
        instruction: "reveal",
        checkId: "opened",
      },
    });
    // The stored solution was never even looked up.
    expect(
      sim.events.slice(from).some((e) => e.type === "step.started" && e.step === "load-solution"),
    ).toBe(false);
  });

  it("once reveals are open, the same reveal fails with solution-missing", async () => {
    const { solver, made } = await committedThenLost();
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).rejects.toMatchObject({
      detail: { kind: "solution-missing", bounty: made.bounty, solver: solver.address },
    });
  });
});

describe("the simulated reveal hashes the solution it is given (5.4, 5.5)", () => {
  it("another valid solution does not reveal, even beside the correct commitment (CommitmentMismatch)", async () => {
    const d = new Direct(sim);
    const creator = await sim.signer();
    const solver = await sim.signer();
    const NOW = 1_800_000_000;
    // No givens: every valid board is a solution, so the other one passes the board check.
    const first = solved(2, 1);
    const other = solved(2, 2);
    expect([...first]).not.toEqual([...other]);
    const { bounty, commitDeadline } = await d.create({
      creator: creator.address,
      now: NOW,
      givens: new Uint8Array(16),
    });
    d.succeeds(d.run([await d.commitIx(solver.address, bounty, first)], solver.address, NOW + 1));
    const { address } = await findSubmissionAddress(bounty, solver.address);
    const b = sim.gw.world.bounties.get(bounty);
    if (!b) throw new Error("missing bounty");
    const ix = revealIx(
      {
        solver: solver.address,
        bounty,
        submission: address,
        solution: other,
        // The commitment of the solution that was committed: it must not vouch for another.
        solutionCommitment: await computeCommitment(bounty, solver.address, first),
      },
      b.boxSide,
    );
    // The runtime prepares the instruction's own hash, as a transaction send does.
    await ix.prepare?.();
    d.fails(
      d.run([ix], solver.address, commitDeadline + REVEAL_GAP),
      "reveal",
      "CommitmentMismatch",
      "commitment",
    );
    // The committed solution itself still reveals.
    d.succeeds(
      d.run(
        [await d.revealIx(solver.address, bounty, first)],
        solver.address,
        commitDeadline + REVEAL_GAP,
      ),
    );
  });
});

describe("a reveal waiting for the finalized clock", () => {
  it("rejects with cancelled when aborted while the clock is paused, and sends nothing", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const opens = made.commitDeadline + REVEAL_GAP;
    sim.gw.simulation.setPaused(true);
    const now = (await sim.gw.getClock()).unixTimestamp;
    await sim.gw.simulation.advanceClock(opens + 1 - now);
    expect((await sim.gw.getClock()).finalizedUnixTimestamp).toBeLessThan(opens);

    const from = sim.events.length;
    const controller = new AbortController();
    const revealed = sim.gw
      .reveal({ bounty: made.bounty }, { signer: solver, signal: controller.signal })
      .then(
        () => null,
        (e: unknown) => e,
      );
    await sleep(200);
    const waiting = (e: ChainEvent) =>
      e.type === "step.started" && e.step === "wait-for-finalized-clock";
    expect(sim.events.slice(from).some(waiting)).toBe(true);
    controller.abort();
    // Still paused: no slot ticks, so only the abort can end the wait.
    const caught = (await revealed) as { detail?: unknown } | null;
    expect(caught?.detail).toEqual({ kind: "cancelled" });
    const mine = sim.events.slice(from);
    expect(mine.some((e) => e.type === "tx.sent")).toBe(false);
    expect(
      mine.find((e) => e.type === "step.finished" && e.step === "wait-for-finalized-clock"),
    ).toMatchObject({ ok: false });
    expect(sim.gw.simulation.isPaused()).toBe(true);
    // The stored solution is untouched.
    expect(await sim.store.get(made.bounty, solver.address)).not.toBeNull();
  });
});
