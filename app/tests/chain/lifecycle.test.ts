/**
 * Whole lifecycles on the simulation through the gateway (spec 5.4, 8):
 * phases against the clock, claim order, settlement, rent and prizes, and
 * the solver's and creator's status along the way. The clock is moved with
 * `advanceClock` and `jumpTo`; nothing waits in real time.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeCommitment } from "../../src/chain/commitment.ts";
import { type Address, type ChainError, isChainError, type Signer } from "../../src/chain/index.ts";
import { solved } from "../helpers/boards.ts";
import { boot, createSol, puzzle, type Sim } from "../helpers/sim.ts";

const SOL = 1_000_000_000n;
const RENT_SUBMISSION = (128n + 112n) * 6_960n;
const RENT_BOUNTY = (128n + 536n) * 6_960n;

let sim: Sim;
beforeEach(async () => {
  sim = await boot();
});
afterEach(() => sim.gw.dispose());

/** Fee lamports a landed or failed-after-landing transaction of `address` cost, from the event log. */
function feesPaid(address: Address): bigint {
  const payerOf = new Map<string, string>();
  let total = 0n;
  for (const e of sim.events) {
    if (e.type === "tx.built") payerOf.set(e.txId, e.feePayer);
    if (e.type === "tx.processed" && payerOf.get(e.txId) === address) total += e.feeLamports;
    if (e.type === "tx.failed" && e.landed && payerOf.get(e.txId) === address)
      total += e.feeLamports;
  }
  return total;
}

async function lamports(who: Signer): Promise<bigint> {
  return (await sim.gw.getBalances(who.address)).lamports;
}

async function statusOf(bounty: Address) {
  const status = await sim.gw.getBountyStatus(bounty);
  if (!status) throw new Error("no status");
  return status;
}

describe("phases follow the clock and the deadlines (5.4)", () => {
  it("moves commit, gap, reveal, settlement at exactly the deadlines", async () => {
    const creator = await sim.signer();
    const made = await createSol(sim, creator, puzzle(2, 1));
    // Stop the clock so a read after each move sees exactly that second.
    sim.gw.simulation.setPaused(true);
    const to = async (target: number) => {
      const now = (await sim.gw.getClock()).unixTimestamp;
      if (target > now) await sim.gw.simulation.advanceClock(target - now);
      return statusOf(made.bounty);
    };
    const { commitDeadline, revealDeadline } = made;
    expect((await statusOf(made.bounty)).phase).toBe("commit");
    expect((await to(commitDeadline - 1)).phase).toBe("commit");
    expect((await to(commitDeadline)).phase).toBe("gap");
    expect((await to(commitDeadline + 59)).phase).toBe("gap");
    expect((await to(commitDeadline + 60)).phase).toBe("reveal");
    expect((await to(revealDeadline - 1)).phase).toBe("reveal");
    expect((await to(revealDeadline)).phase).toBe("settlement");
    const s = await statusOf(made.bounty);
    expect(s.schedule).toMatchObject({
      kind: "commit-reveal",
      commitDeadline,
      revealOpens: commitDeadline + 60,
      revealDeadline,
    });
  });

  it("the gap between the commit deadline and the reveal window is 60 s and the window at least one hour", async () => {
    const creator = await sim.signer();
    const made = await createSol(sim, creator, puzzle(2, 1), {
      schedule: { commitFor: 100, revealFor: 3_600 },
    });
    expect(made.revealDeadline - made.commitDeadline).toBe(60 + 3_600);
  });

  it("the clock never moves back", async () => {
    const before = await sim.gw.getClock();
    await sim.gw.simulation.advanceClock(-100);
    await sim.gw.simulation.advanceClock(0);
    const after = await sim.gw.getClock();
    expect(after.unixTimestamp).toBeGreaterThanOrEqual(before.unixTimestamp);
  });

  it("jumpTo moves just past each deadline and no further back", async () => {
    const creator = await sim.signer();
    const made = await createSol(sim, creator, puzzle(2, 1));
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    expect((await statusOf(made.bounty)).phase).toBe("gap");
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    expect((await statusOf(made.bounty)).phase).toBe("reveal");
    const before = await sim.gw.getClock();
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    expect((await sim.gw.getClock()).unixTimestamp).toBeGreaterThanOrEqual(before.unixTimestamp);
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    expect((await statusOf(made.bounty)).phase).toBe("settlement");
  });
});

describe("a bounty from creation to close, SOL", () => {
  it("the first N committers win, whatever the order of the reveals; N prizes; the rest refunded", async () => {
    const creator = await sim.signer("creator");
    const [a, b, c, late] = [
      await sim.signer("a"),
      await sim.signer("b"),
      await sim.signer("c"),
      await sim.signer("late"),
    ];
    const p = puzzle(3, 8);
    const creatorStart = await lamports(creator);
    const made = await createSol(sim, creator, p, {
      winners: 2,
      prize: { asset: "SOL", perWinner: SOL },
    });
    expect(await lamports(creator)).toBe(
      creatorStart - feesPaid(creator.address) - RENT_BOUNTY - 2n * SOL,
    );

    // Commit order a, b, c: sequence numbers 0, 1, 2.
    expect(
      (await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a })).seq,
    ).toBe(0);
    expect(
      (await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b })).seq,
    ).toBe(1);
    expect(
      (await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: c })).seq,
    ).toBe(2);
    let status = await statusOf(made.bounty);
    expect(status).toMatchObject({ commits: 3, phase: "commit", winnersLen: 0 });
    // N or more commits: the app warns (spec 8).
    expect(status.warnings).toContainEqual({
      kind: "commits-at-least-winners",
      commits: 3,
      maxWinners: 2,
    });

    // Commits close at the deadline.
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    // A checked send fails in the RPC's preflight: the program's error, nothing landed, nothing paid.
    const lateBefore = await lamports(late);
    await expect(
      sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: late }),
    ).rejects.toMatchObject({ detail: { kind: "program", error: "CommitClosed", landed: false } });
    expect(await lamports(late)).toBe(lateBefore);

    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    // c reveals first: seq 2 is not below N, so it waits for the deadline.
    const rc = await sim.gw.reveal({ bounty: made.bounty }, { signer: c });
    expect(rc).toMatchObject({ seq: 2, winner: true, claimed: false, prize: null });
    // b (seq 1 < N) reveals and is paid in the same transaction.
    const bBefore = await lamports(b);
    const bFees = feesPaid(b.address);
    const rb = await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    expect(rb).toMatchObject({ seq: 1, winner: true, claimed: true, prize: SOL });
    expect(await lamports(b)).toBe(bBefore - (feesPaid(b.address) - bFees) + SOL + RENT_SUBMISSION);
    // a (seq 0) displaces c from the list.
    const ra = await sim.gw.reveal({ bounty: made.bounty }, { signer: a });
    expect(ra).toMatchObject({ seq: 0, winner: true, claimed: true, prize: SOL });
    status = await statusOf(made.bounty);
    expect(status).toMatchObject({ winners: [0, 1], winnersLen: 2, claimed: 2, phase: "closed" });

    // c is no longer a winner and its rent comes back by close_submission.
    const cs = await sim.gw.getSolverStatus(made.bounty, c.address);
    expect(cs).toMatchObject({ outcome: "not-a-winner", isWinner: false });
    expect(cs?.nextAction).toEqual({ kind: "close-submission", reason: "not-a-winner" });

    // All N prizes are paid before the reveal deadline: the creator can close at once, refund zero.
    const closed = await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    expect(closed).toMatchObject({ refunded: 0n, closed: true });
    expect((await statusOf(made.bounty)).phase).toBe("closed");
    expect(sim.gw.world.bounties.has(made.bounty)).toBe(false);
    expect(sim.gw.world.lamports.get(made.bounty) ?? 0n).toBe(0n);
    // The creator got the rent deposit back and spent only the pool and fees.
    expect(await lamports(creator)).toBe(creatorStart - feesPaid(creator.address) - 2n * SOL);

    const rent = await sim.gw.closeSubmission({ bounty: made.bounty }, { signer: c });
    expect(rent.rentReturned).toBe(RENT_SUBMISSION);
  });

  it("nobody wins: from reveal_deadline the creator takes back the whole pool and the rent", async () => {
    const creator = await sim.signer();
    const start = await lamports(creator);
    const made = await createSol(sim, creator, puzzle(2, 3), { winners: 3 });
    await expect(
      sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator }),
    ).rejects.toMatchObject({
      detail: { kind: "program", error: "CloseNotAllowed", landed: false },
    });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    const status = await statusOf(made.bounty);
    expect(status.creatorAction).toEqual({ kind: "close", refund: 3n * SOL, closesAccounts: true });
    const out = await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    expect(out).toMatchObject({ refunded: 3n * SOL, closed: true });
    expect(await lamports(creator)).toBe(start - feesPaid(creator.address));
  });

  it("fewer winners than N: the refund runs once, unpaid winners stay payable, then the bounty closes", async () => {
    const creator = await sim.signer();
    const [a, b] = [await sim.signer(), await sim.signer()];
    const p = puzzle(2, 9);
    const made = await createSol(sim, creator, p, { winners: 2 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    // Only b reveals; seq 1 < N = 2, so the same transaction pays it.
    await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    const closed = await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    // One prize was won and paid; one was not won and goes back; nothing is left to pay, so it closes.
    expect(closed).toMatchObject({ refunded: SOL, closed: true });
    // a never revealed: the bounty is gone, its submission is recoverable.
    const aStatus = await sim.gw.getSolverStatus(made.bounty, a.address);
    expect(aStatus).toMatchObject({ outcome: "missed" });
    expect(aStatus?.nextAction).toMatchObject({ kind: "close-submission" });
    const back = await sim.gw.closeSubmission({ bounty: made.bounty }, { signer: a });
    expect(back.rentReturned).toBe(RENT_SUBMISSION);
  });

  it("a winner with seq at or above N is paid only from reveal_deadline; until then the bounty stays open", async () => {
    const creator = await sim.signer();
    const [a, b] = [await sim.signer(), await sim.signer()];
    const p = puzzle(2, 9);
    const made = await createSol(sim, creator, p, { winners: 1 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    const rb = await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    expect(rb).toMatchObject({ seq: 1, winner: true, claimed: false });
    let bs = await sim.gw.getSolverStatus(made.bounty, b.address);
    expect(bs?.nextAction).toMatchObject({ kind: "wait", waitsFor: "claim" });
    // Before the deadline the claim and the close are both refused.
    await expect(sim.gw.claim({ bounty: made.bounty }, { signer: b })).rejects.toMatchObject({
      detail: { error: "ClaimNotOpen" },
    });
    await expect(
      sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator }),
    ).rejects.toMatchObject({
      detail: { error: "CloseNotAllowed" },
    });
    // a (seq 0) reveals later and displaces b.
    await sim.gw.reveal({ bounty: made.bounty }, { signer: a });
    bs = await sim.gw.getSolverStatus(made.bounty, b.address);
    expect(bs).toMatchObject({ outcome: "not-a-winner", isWinner: false });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    await expect(sim.gw.claim({ bounty: made.bounty }, { signer: b })).rejects.toMatchObject({
      detail: { error: "NotAWinner" },
    });
    expect(await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator })).toMatchObject({
      closed: true,
      refunded: 0n,
    });
  });

  it("a winner above N waits, claims after the deadline, anyone may send the claim, the prize goes to the solver", async () => {
    const creator = await sim.signer();
    const [a, b, helper] = [await sim.signer(), await sim.signer(), await sim.signer()];
    const p = puzzle(2, 9);
    const made = await createSol(sim, creator, p, { winners: 2 });
    for (const who of [a, b])
      await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: who });
    const c = await sim.signer();
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: c }); // seq 2
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: c }); // not below N
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    const before = await lamports(c);
    const paid = await sim.gw.claim({ bounty: made.bounty, solver: c.address }, { signer: helper });
    expect(paid).toMatchObject({ solver: c.address, prize: SOL, rentReturned: RENT_SUBMISSION });
    expect(await lamports(c)).toBe(before + SOL + RENT_SUBMISSION);
    expect(feesPaid(c.address)).toBeGreaterThan(0n); // c paid for its own reveal only
    const cs = await sim.gw.getSolverStatus(made.bounty, c.address);
    expect(cs).toMatchObject({ outcome: "won-paid", isWinner: true });
    expect(cs?.paid?.amount).toBe(SOL);
    // The refund covers the one prize nobody won (N = 2, one winner).
    const closed = await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    expect(closed).toMatchObject({ refunded: SOL, closed: true });
  });

  it("a recommit takes a later number, and the earlier commitment no longer reveals", async () => {
    const creator = await sim.signer();
    const [a, b] = [await sim.signer(), await sim.signer()];
    const p = puzzle(2, 9);
    // No givens, so that any two different solved boards are two valid solutions.
    const made = await createSol(sim, creator, p, { winners: 1, givens: new Uint8Array(16) });
    const other = solved(2, 10);
    expect([...other]).not.toEqual([...p.solution]);
    expect(
      (await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a })).seq,
    ).toBe(0);
    expect(
      (await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: b })).seq,
    ).toBe(1);
    // The same solution again sends nothing and keeps its number.
    expect(
      await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: a }),
    ).toMatchObject({ seq: 0, alreadyCommitted: true, signatures: [] });
    // Another solution is refused unless the caller asks to replace: an omitted `replaces` is refused like null.
    for (const replaces of [undefined, null]) {
      await expect(
        sim.gw.commit(
          { bounty: made.bounty, solution: other, ...(replaces === null ? { replaces } : {}) },
          { signer: a },
        ),
      ).rejects.toMatchObject({ detail: { kind: "submission-changed" } });
    }
    expect((await sim.gw.getBountyStatus(made.bounty))?.commits).toBe(2);
    // Asking to replace the commitment held replaces it and takes the next number, behind every commit made since.
    const recommit = await sim.gw.commit(
      {
        bounty: made.bounty,
        solution: other,
        replaces: await computeCommitment(made.bounty, a.address, p.solution),
      },
      { signer: a },
    );
    expect(recommit).toMatchObject({ seq: 2, alreadyCommitted: false });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    // The earlier solution gives the earlier commitment, which the Submission no longer holds.
    await expect(
      sim.gw.reveal({ bounty: made.bounty, solution: p.solution }, { signer: a }),
    ).rejects.toMatchObject({ detail: { kind: "precheck", error: "CommitmentMismatch" } });
    // b (seq 1) now beats a (seq 2) for the only prize.
    await sim.gw.reveal({ bounty: made.bounty }, { signer: b });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    const closed = await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator });
    expect(closed.closed).toBe(false); // b (seq 1, N = 1) is a winner above N: unpaid until claimed
    await sim.gw.claim({ bounty: made.bounty, solver: b.address }, { signer: b });
    expect(await sim.gw.closeBounty({ bounty: made.bounty }, { signer: creator })).toMatchObject({
      closed: true,
    });
  });

  it("a solver who never reveals can recover rent after the deadline; a re-created bounty leaves the old submission stale", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 9);
    const made = await createSol(sim, creator, p, { id: 77n });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-deadline");
    const missed = await sim.gw.getSolverStatus(made.bounty, solver.address);
    expect(missed).toMatchObject({ outcome: "missed" });
    expect(missed?.nextAction).toEqual({ kind: "close-submission", reason: "missed-reveal" });
    const back = await sim.gw.closeSubmission({ bounty: made.bounty }, { signer: solver });
    expect(back.rentReturned).toBe(RENT_SUBMISSION);
    expect(await sim.gw.getSolverStatus(made.bounty, solver.address)).toMatchObject({
      submission: null,
    });
  });
});

describe("the early checks refuse before anything is sent (spec 7.2)", () => {
  async function sentCount() {
    return sim.events.filter((e) => e.type === "tx.built").length;
  }

  it("commit refuses a solution that is wrong in length or against the rules, sending nothing", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    const before = await sentCount();
    const short = p.solution.slice(1);
    await expect(
      sim.gw.commit({ bounty: made.bounty, solution: short }, { signer: solver }),
    ).rejects.toMatchObject({
      detail: { kind: "precheck", error: "InvalidSolutionLength" },
    });
    const bad = p.solution.slice();
    bad[0] = bad[1] as number;
    await expect(
      sim.gw.commit({ bounty: made.bounty, solution: bad }, { signer: solver }),
    ).rejects.toMatchObject({
      detail: { kind: "precheck", error: "InvalidSolution" },
    });
    // A valid solution for other givens breaks these givens when it changes a given: find one that does.
    let other: Uint8Array | null = null;
    for (let seed = 1_000; seed < 1_100 && other === null; seed++) {
      const candidate = solved(2, seed);
      if (p.givens.some((g, i) => g !== 0 && candidate[i] !== g)) other = candidate;
    }
    expect(other, "no board that changes a given was found").not.toBeNull();
    await expect(
      sim.gw.commit({ bounty: made.bounty, solution: other as Uint8Array }, { signer: solver }),
    ).rejects.toMatchObject({
      detail: { kind: "precheck", error: "InvalidSolution" },
    });
    expect(await sentCount()).toBe(before);
    expect(feesPaid(solver.address)).toBe(0n);
  });

  it("reveal refuses before the window opens, with nothing sent", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    const before = await sentCount();
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).rejects.toMatchObject({
      detail: { kind: "precheck", error: "RevealNotOpen", checkId: "opened" },
    });
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).rejects.toMatchObject({
      detail: { kind: "precheck", error: "RevealNotOpen" },
    });
    expect(await sentCount()).toBe(before);
  });

  it("reveal with a solution that does not match the commitment is refused early", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p, { winners: 3 });
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    const before = await sentCount();
    await expect(
      sim.gw.reveal({ bounty: made.bounty, solution: solved(2, 999) }, { signer: solver }),
    ).rejects.toMatchObject({
      detail: { kind: "precheck", error: "CommitmentMismatch", checkId: "commitment" },
    });
    expect(await sentCount()).toBe(before);
  });

  it("a checked send that the program would refuse fails in the preflight: no fee, nothing landed", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.simulation.jumpTo(made.bounty, "commit-deadline");
    const before = await lamports(solver);
    const err = await sim.gw
      .commit({ bounty: made.bounty, solution: p.solution }, { signer: solver })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toMatchObject({
      detail: { kind: "program", error: "CommitClosed", landed: false },
    });
    expect(await lamports(solver)).toBe(before);
    const failed = sim.events.filter((e) => e.type === "tx.failed").at(-1);
    expect(failed).toMatchObject({ landed: false, stage: "preflight" });
  });

  it("the solution is stored in this browser until the reveal, and cleared after", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p, { winners: 1 });
    const committed = await sim.gw.commit(
      { bounty: made.bounty, solution: p.solution },
      { signer: solver },
    );
    expect(committed.storage).toBe("memory");
    const status = await sim.gw.getSolverStatus(made.bounty, solver.address);
    expect(status).toMatchObject({ solutionStored: true });
    expect(status?.warnings).toContainEqual({ kind: "solution-stored-locally" });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    await sim.gw.reveal({ bounty: made.bounty }, { signer: solver });
    expect((await sim.gw.getSolverStatus(made.bounty, solver.address))?.solutionStored).toBe(false);
  });

  it("a reveal without the stored solution says so", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 5);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    await sim.gw.simulation.jumpTo(made.bounty, "reveal-opens");
    // The browser lost it.
    await sim.store.delete(made.bounty, solver.address);
    await expect(sim.gw.reveal({ bounty: made.bounty }, { signer: solver })).rejects.toMatchObject({
      detail: { kind: "solution-missing" },
    });
  });
});

describe("warnings the app shows (spec 8)", () => {
  it("warns when the same board is still in its commit phase in another bounty", async () => {
    const creator = await sim.signer();
    const p = puzzle(2, 12);
    const first = await createSol(sim, creator, p);
    const second = await createSol(sim, creator, p);
    const status = await statusOf(first.bounty);
    expect(status.warnings).toContainEqual({
      kind: "same-board-in-commit",
      bounties: [second.bounty],
    });
  });

  it("warns about a freeze authority, a close authority, and a token that is not well known", async () => {
    const assets = await sim.gw.listAssets();
    const tusd = assets.find((a) => a.kind !== "sol" && a.symbol === "tUSD");
    const zen = assets.find((a) => a.kind !== "sol" && a.symbol === "ZEN");
    if (!tusd || !zen || tusd.kind === "sol" || zen.kind === "sol")
      throw new Error("seed mints missing");
    const creator = await sim.signer();
    const p = puzzle(2, 12);
    const a = await sim.gw.createBounty(
      {
        boxSide: 2,
        givens: p.givens,
        prize: { mint: tusd.mint, perWinner: 1_000_000n },
        winners: 1,
        schedule: { commitFor: 100, revealFor: 3_600 },
      },
      { signer: creator },
    );
    const b = await sim.gw.createBounty(
      {
        boxSide: 2,
        givens: p.givens,
        prize: { mint: zen.mint, perWinner: 1_000_000_000n },
        winners: 1,
        schedule: { commitFor: 100, revealFor: 3_600 },
      },
      { signer: creator },
    );
    expect((await statusOf(a.bounty)).warnings.map((w) => w.kind)).toContain("freeze-authority");
    const zenWarnings = (await statusOf(b.bounty)).warnings.map((w) => w.kind);
    expect(zenWarnings).toContain("close-authority");
    expect(zenWarnings).toContain("not-well-known");
    expect(zenWarnings).not.toContain("freeze-authority");
  });
});

describe("listing and modes", () => {
  it("leaves out a bounty whose mode this client does not know, and marks only a bounty of a scheme not built as a preview", async () => {
    const creator = await sim.signer();
    const made = await createSol(sim, creator, puzzle(2, 12));
    const mutable = sim.gw.world.bounties.get(made.bounty);
    if (!mutable) throw new Error("missing");
    expect(
      (await sim.gw.listBounties({ creator: creator.address })).map((v) => v.account.address),
    ).toContain(made.bounty);
    mutable.mode = 7;
    expect(
      (await sim.gw.listBounties({ creator: creator.address })).map((v) => v.account.address),
    ).not.toContain(made.bounty);
    // Spec 7.2 "Mode-aware": the SDK refuses to act on any other mode with a typed error.
    // A bounty of an unknown mode is refused, not reported as absent.
    for (const read of [
      () => sim.gw.getBounty(made.bounty),
      () => sim.gw.getBountyStatus(made.bounty),
    ]) {
      const caught = await read().then(
        () => null,
        (e: unknown) => e,
      );
      expect(isChainError(caught)).toBe(true);
      expect((caught as ChainError).detail).toEqual({
        kind: "unsupported-mode",
        bounty: made.bounty,
        mode: 7,
      });
    }
    mutable.mode = 0;
    const proofListing = await sim.gw.listBounties({ mode: 1 });
    expect(proofListing.length).toBeGreaterThan(0);
    // Every scheme of the table is built: no listed bounty is a preview, and none has a scheme above 5.
    for (const v of proofListing) {
      expect("preview" in v, `scheme ${v.account.scheme}`).toBe(false);
      expect(v.account.scheme, "a scheme of the table").toBeLessThanOrEqual(5);
    }
    expect(proofListing.some((v) => v.account.scheme >= 1 && v.account.scheme <= 3)).toBe(true);
  });
  it("leaves a bounty of an unknown mode out of the solver's list of submissions (7.2)", async () => {
    const creator = await sim.signer();
    const solver = await sim.signer();
    const p = puzzle(2, 13);
    const made = await createSol(sim, creator, p);
    await sim.gw.commit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    expect((await sim.gw.listSolverStatuses(solver.address)).map((s) => s.bounty)).toEqual([
      made.bounty,
    ]);
    const mutable = sim.gw.world.bounties.get(made.bounty);
    if (!mutable) throw new Error("missing");
    mutable.mode = 7;
    expect(await sim.gw.listSolverStatuses(solver.address)).toEqual([]);
  });
});
