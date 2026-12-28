// Whole lifecycles in LiteSVM with the real program and the real token programs, written
// once and run for each asset of the token matrix. Every balance is checked exactly, with
// the relayer paying fees so that an actor's balance moves only by what the program does.

import type { Address } from "@solana/kit";
import { findSubmissionPda } from "@sudoku-bounty/client";
import { describe, expect, it } from "vitest";
import { InvalidAccountError, InvalidStateError, WrongPhaseError } from "../../../src/index.ts";
import { type AssetKind, makeAsset } from "./assets.ts";
import { board, solution } from "./boards.ts";
import { rejectsWith } from "./expect.ts";
import { Ledger } from "./ledger.ts";
import { BOUNTY_SIZE, createWorld, NOW, PROGRAM_ID, SUBMISSION_SIZE } from "./world.ts";

export const GAP = 60n;
export const COMMIT_FOR = 600;
export const REVEAL_FOR = 7_200;

/** The prize per winner of each asset: 0.1 SOL, or 5 tokens of 6 decimals. */
export function prizeOf(kind: AssetKind): bigint {
  return kind === "sol" ? 100_000_000n : 5_000_000n;
}

const TOKEN_FUNDING = 1_000_000_000n;

export async function setup(kind: AssetKind, solvers: number, boxSide: 2 | 3 | 4) {
  const world = await createWorld();
  const asset = await makeAsset(world, kind);
  const creator = await world.actor();
  const people = await Promise.all(Array.from({ length: solvers }, () => world.actor()));
  if (!asset.isSol) await asset.fund(creator.address, TOKEN_FUNDING);
  const creatorClient = world.client(creator);
  const clients = people.map((p) => world.client(p));
  const reader = world.readClient();
  const ledger = new Ledger(world, asset);
  await ledger.track(creator.address, "creator");
  for (const [i, p] of people.entries()) await ledger.track(p.address, `solver ${i}`);
  return {
    world,
    asset,
    creator,
    people,
    creatorClient,
    clients,
    reader,
    ledger,
    board: board(boxSide),
    solution: solution(boxSide),
    boxSide,
    prize: prizeOf(kind),
  };
}

export type Setup = Awaited<ReturnType<typeof setup>>;

/** Creates the bounty and checks the deposit exactly. */
export async function create(s: Setup, winners: number) {
  const { world, asset, creator, ledger, prize } = s;
  const input = {
    board: s.board,
    prize: asset.prize(prize),
    winners,
    schedule: { commitFor: COMMIT_FOR, revealFor: REVEAL_FOR },
    // A fixed id, so every run takes the same bump and the same compute use.
    id: 1_000_003n,
  };
  const created = await s.creatorClient.sudokuBounty.createBounty(input);
  const commitDeadline = Number(NOW) + COMMIT_FOR;
  const revealDeadline = commitDeadline + Number(GAP) + REVEAL_FOR;
  expect(created.commitDeadline).toBe(commitDeadline);
  expect(created.revealDeadline).toBe(revealDeadline);
  expect(created.prizePerWinner).toBe(prize);
  expect(created.split).toBeNull();

  const total = prize * BigInt(winners);
  const account = world.svm.getAccount(created.bounty);
  expect(account.exists).toBe(true);
  if (!account.exists) throw new Error("unreachable");
  expect(account.programAddress).toBe(PROGRAM_ID);
  expect(account.data.length).toBe(BOUNTY_SIZE);
  const rentBounty = world.rent(BOUNTY_SIZE);
  await ledger.track(created.bounty, "bounty");
  let vault: Address | null = null;
  let rentVault = 0n;
  if (asset.isSol) {
    // The prize lamports sit in the Bounty account on top of the rent deposit.
    expect(world.lamportsOf(created.bounty)).toBe(rentBounty + total);
    ledger.lamports(creator.address, -(rentBounty + total));
  } else {
    expect(world.lamportsOf(created.bounty)).toBe(rentBounty);
    vault = await asset.ata(created.bounty);
    if (vault === null) throw new Error("unreachable");
    expect(world.exists(vault)).toBe(true);
    // The creator paid the vault's rent, whatever size the token program made it.
    rentVault = world.lamportsOf(vault);
    expect(rentVault).toBe(world.rent(world.dataOf(vault).length));
    expect(world.tokenBalance(vault)).toBe(total);
    ledger.lamports(creator.address, -(rentBounty + rentVault));
    ledger.tokens(creator.address, -total);
    await ledger.track(vault, "vault");
  }
  await ledger.check("after create");
  return { ...created, vault, rentVault, rentBounty, total, commitDeadline, revealDeadline };
}

export type Created = Awaited<ReturnType<typeof create>>;

export async function submissionAddress(bounty: Address, solver: Address) {
  return (await findSubmissionPda({ bounty, solver }))[0];
}

export function addr(s: Setup, i: number): Address {
  const p = s.people[i];
  if (!p) throw new Error("no such solver");
  return p.address;
}

export function sdk(s: Setup, i: number) {
  const c = s.clients[i];
  if (!c) throw new Error("no such solver");
  return c.sudokuBounty;
}

/** Commits in the given order; sequence numbers are 0, 1, 2 ... in that order. */
export async function commitAll(s: Setup, c: Created, order: number[]) {
  const rentSub = s.world.rent(SUBMISSION_SIZE);
  for (const [at, i] of order.entries()) {
    const result = await sdk(s, i).commit({ bounty: c.bounty, solution: s.solution });
    expect(result.alreadyCommitted).toBe(false);
    expect(result.seq).toBe(at);
    expect(result.transaction).not.toBeNull();
    s.ledger.lamports(addr(s, i), -rentSub);
    const sub = await submissionAddress(c.bounty, addr(s, i));
    expect(s.world.dataOf(sub).length).toBe(SUBMISSION_SIZE);
    expect(s.world.lamportsOf(sub)).toBe(rentSub);
  }
  await s.ledger.check("after commits");
}

/** A prize left the bounty for `to`: the Bounty's lamports for SOL, the vault's tokens otherwise. */
export function paidOut(s: Setup, c: Created, to: Address, prize: bigint, rentBack: bigint) {
  s.ledger.prize(to, prize);
  s.ledger.lamports(to, rentBack);
  s.ledger.prize(c.bounty, -prize);
}

/** The Bounty (and vault) closed: the creator gets their rent and whatever the bounty still holds. */
export function closed(s: Setup, c: Created, leftoverPrizes: bigint) {
  s.ledger.lamports(s.creator.address, c.rentBounty + c.rentVault);
  s.ledger.prize(s.creator.address, leftoverPrizes);
  s.ledger.expectGone(c.bounty, "closed bounty");
  if (c.vault) s.ledger.expectGone(c.vault, "closed vault");
}

export function registerLifecycles(kind: AssetKind) {
  describe(`lifecycle with ${kind}`, () => {
    it("N = 2: reveals out of order, a winner displaced, early close once both prizes are paid", async () => {
      const s = await setup(kind, 5, 3);
      const { world, ledger, prize } = s;
      const rentSub = world.rent(SUBMISSION_SIZE);
      const c = await create(s, 2);
      const reader = s.reader.sudokuBounty;

      // Created: the commit phase, nothing committed, the creator told to wait.
      const fresh = await s.creatorClient.sudokuBounty.getStatus(c.bounty);
      expect(fresh.phase).toBe("commit");
      expect(fresh.commits).toBe(0);
      expect(fresh.winners).toEqual([]);
      expect(fresh.winnersLen).toBe(0);
      expect(fresh.maxWinners).toBe(2);
      expect(fresh.claimed).toBe(0);
      expect(fresh.refunded).toBe(false);
      expect(fresh.winnersFinal).toBe(false);
      expect(fresh.deadlines).toEqual({
        commitDeadline: c.commitDeadline,
        revealOpens: c.commitDeadline + 60,
        revealDeadline: c.revealDeadline,
      });
      expect(fresh.prize).toEqual({ perWinner: prize, total: c.total, refundable: c.total });
      expect(fresh.creatorAction).toMatchObject({ kind: "wait", until: c.revealDeadline });
      expect(fresh.account.creator).toBe(s.creator.address);
      expect(fresh.account.cells).toEqual(s.board.cells);
      if (s.asset.isSol) {
        expect(fresh.assetKind).toBe("sol");
      } else {
        expect(fresh.assetKind).toBe(kind === "spl" ? "spl-token" : "token-2022");
        expect(fresh.account.mint).toBe(s.asset.mint);
        expect(fresh.account.vault).toBe(c.vault);
      }
      // The caller's own submission: none, and the next action is to commit.
      expect(fresh.solver?.submission).toBeNull();
      expect(fresh.solver?.nextAction).toEqual({ kind: "commit", closesAt: c.commitDeadline });

      // Five commits, in this order: sequence numbers 0 to 4.
      await commitAll(s, c, [0, 1, 2, 3, 4]);
      const afterCommits = await reader.getStatus(c.bounty, { solver: addr(s, 2) });
      expect(afterCommits.commits).toBe(5);
      expect(afterCommits.solver?.seq).toBe(2);
      expect(afterCommits.solver?.belongsToThisInstance).toBe(true);
      expect(afterCommits.solver?.outcome).toBe("pending");
      expect(afterCommits.solver?.commitment).toHaveLength(32);
      expect(afterCommits.solver?.nextAction).toEqual({
        kind: "wait",
        waitsFor: "reveal",
        opensAt: c.commitDeadline + 60,
        commitAgainUntil: c.commitDeadline,
      });
      // A reader holds no solution; the solver's own client does.
      expect(afterCommits.solver?.solutionStored).toBe(false);
      const own = await sdk(s, 2).getStatus(c.bounty);
      expect(own.solver?.solutionStored).toBe(true);
      expect(own.solver?.solutionStorage).toBe("memory");

      // The same solution committed again sends nothing.
      const sentBefore = world.sent.length;
      const again = await sdk(s, 1).commit({ bounty: c.bounty, solution: s.solution });
      expect(again.alreadyCommitted).toBe(true);
      expect(again.transaction).toBeNull();
      expect(again.seq).toBe(1);
      expect(world.sent.length).toBe(sentBefore);

      // The commit deadline passes: commits close, reveals are not open yet.
      world.setUnix(BigInt(c.commitDeadline));
      const gap = await reader.getStatus(c.bounty, { solver: addr(s, 0) });
      expect(gap.phase).toBe("gap");
      expect(gap.solver?.nextAction).toEqual({
        kind: "wait",
        waitsFor: "reveal",
        opensAt: c.commitDeadline + 60,
        commitAgainUntil: null,
      });
      const late = await world.actor();
      const closedCommit = await rejectsWith(
        world.client(late).sudokuBounty.commit({ bounty: c.bounty, solution: s.solution }),
        WrongPhaseError,
      );
      expect(closedCommit.programError).toBe("CommitClosed");
      // A reveal before the gap has passed sends nothing: the solution is not published.
      const sentAtGap = world.sent.length;
      const early = await rejectsWith(
        sdk(s, 0).reveal({ bounty: c.bounty, waitForOpening: false }),
        WrongPhaseError,
      );
      expect(early.programError).toBe("RevealNotOpen");
      expect(early.opensAt).toBe(c.commitDeadline + 60);
      expect(world.sent.length).toBe(sentAtGap);
      await ledger.check("in the gap");

      // Reveals open.
      world.setUnix(BigInt(c.commitDeadline) + GAP);
      expect((await reader.getStatus(c.bounty)).phase).toBe("reveal");
      const opens = (i: number) => reader.getStatus(c.bounty, { solver: addr(s, i) });
      expect((await opens(0)).solver?.nextAction).toEqual({
        kind: "reveal",
        closesAt: c.revealDeadline,
        alsoClaims: true,
      });
      expect((await opens(3)).solver?.nextAction).toEqual({
        kind: "reveal",
        closesAt: c.revealDeadline,
        alsoClaims: false,
      });

      // Solver 3 (seq 3, not below N = 2) reveals alone: the prize waits for the reveal deadline.
      const r3 = await sdk(s, 3).reveal({ bounty: c.bounty });
      expect(r3).toMatchObject({
        seq: 3,
        winner: true,
        claimed: false,
        prize: null,
        claimSkipped: "seq-not-below-winners",
      });
      const st3 = await opens(3);
      expect(st3.winners).toEqual([3]);
      expect(st3.winnersLen).toBe(1);
      expect(st3.solver?.isWinner).toBe(true);
      expect(st3.solver?.outcome).toBe("won-unpaid");
      expect(st3.solver?.nextAction).toEqual({
        kind: "wait",
        waitsFor: "claim",
        opensAt: c.revealDeadline,
        commitAgainUntil: null,
      });
      const listed = await reader.listSubmissions({ bounty: c.bounty, winnersOnly: true });
      expect(listed.map((l) => l.submission.seq)).toEqual([3]);
      expect(listed[0]).toMatchObject({ isWinner: true, claimableNow: false, unpaidWinner: true });
      // Claiming it now is refused: that prize opens at the reveal deadline.
      const sentBeforeClaim = world.sent.length;
      const notOpen = await rejectsWith(sdk(s, 3).claim({ bounty: c.bounty }), WrongPhaseError);
      expect(notOpen.programError).toBe("ClaimNotOpen");
      expect(notOpen.opensAt).toBe(c.revealDeadline);
      expect(world.sent.length).toBe(sentBeforeClaim);

      // Solver 2 (seq 2) too.
      const r2 = await sdk(s, 2).reveal({ bounty: c.bounty });
      expect(r2).toMatchObject({ seq: 2, claimed: false, claimSkipped: "seq-not-below-winners" });
      expect((await reader.getStatus(c.bounty)).winners).toEqual([2, 3]);

      // Solver 4 (seq 4) cannot win: the list is full of lower numbers. Nothing is sent.
      const sentBeforeLoser = world.sent.length;
      const cannot = await rejectsWith(sdk(s, 4).reveal({ bounty: c.bounty }), InvalidStateError);
      expect(cannot.reason).toBe("cannot-win");
      expect(cannot.programError).toBe("NotAWinner");
      expect(world.sent.length).toBe(sentBeforeLoser);
      expect((await opens(4)).solver?.nextAction).toEqual({
        kind: "recover-rent",
        reason: "cannot-win",
      });

      // Solver 1 (seq 1 < N) reveals and is paid in the same transaction; seq 3 is pushed out.
      const sentBeforeR1 = world.sent.length;
      const r1 = await sdk(s, 1).reveal({ bounty: c.bounty });
      expect(world.sent.length).toBe(sentBeforeR1 + 1);
      expect(r1).toMatchObject({ seq: 1, claimed: true, prize, claimSkipped: null });
      paidOut(s, c, addr(s, 1), prize, rentSub);
      // The claim closed the Submission: a second claim cannot exist.
      expect(world.exists(await submissionAddress(c.bounty, addr(s, 1)))).toBe(false);
      const afterR1 = await reader.getStatus(c.bounty);
      expect(afterR1.winners).toEqual([1, 2]);
      expect(afterR1.claimed).toBe(1);
      expect(afterR1.unpaidWinners).toBe(1);
      await ledger.check("after solver 1 is paid");

      // Solver 3, pushed out, is no winner any more.
      const st3b = await opens(3);
      expect(st3b.solver?.isWinner).toBe(false);
      expect(st3b.solver?.outcome).toBe("not-a-winner");
      expect(st3b.solver?.nextAction).toEqual({ kind: "recover-rent", reason: "not-a-winner" });
      const notWinner = await rejectsWith(sdk(s, 3).claim({ bounty: c.bounty }), InvalidStateError);
      expect(notWinner.programError).toBe("NotAWinner");

      // Solver 0 (seq 0): paid at reveal; all N prizes are now paid.
      const r0 = await sdk(s, 0).reveal({ bounty: c.bounty });
      expect(r0).toMatchObject({ seq: 0, claimed: true, prize });
      paidOut(s, c, addr(s, 0), prize, rentSub);
      const full = await reader.getStatus(c.bounty);
      expect(full.winners).toEqual([0, 1]);
      expect(full.claimed).toBe(2);
      expect(full.unpaidWinners).toBe(0);
      expect(full.phase).toBe("closed");
      expect(full.winnersFinal).toBe(true);
      expect(full.creatorAction).toMatchObject({ kind: "close", refund: 0n, closesAccounts: true });

      // A solver whose submission cannot win gets the rent back at once, with the bounty still open.
      const rec4 = await sdk(s, 4).recoverRent({ bounty: c.bounty });
      expect(rec4.rentReturned).toBe(rentSub);
      ledger.lamports(addr(s, 4), rentSub);
      await ledger.check("before the close");

      // All prizes paid before the reveal deadline: the creator closes at once, with no refund.
      expect(world.unix()).toBeLessThan(BigInt(c.revealDeadline));
      const done = await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
      expect(done).toMatchObject({ refunded: 0n, closed: true, unpaidWinners: 0 });
      expect(world.exists(c.bounty)).toBe(false);
      if (c.vault) expect(world.exists(c.vault)).toBe(false);
      closed(s, c, 0n);
      await ledger.check("after the close");

      // Solvers 2 and 3 were pushed out: their rent comes back once no Bounty exists.
      for (const i of [2, 3]) {
        const rec = await sdk(s, i).recoverRent({ bounty: c.bounty });
        expect(rec.rentReturned).toBe(rentSub);
        ledger.lamports(addr(s, i), rentSub);
      }
      await ledger.check("after every recovery");
      for (const i of [0, 1, 2, 3, 4]) {
        expect(world.exists(await submissionAddress(c.bounty, addr(s, i)))).toBe(false);
      }
      // The bounty is gone: reading it is a typed error, never an empty answer.
      const gone = await rejectsWith(reader.getStatus(c.bounty), InvalidAccountError);
      expect(gone.reason).toBe("not-found");
    });

    it("N = 4: fewer winners than N, a refund with a winner unpaid, a claim for another solver, the final close", async () => {
      const s = await setup(kind, 5, 2);
      const { world, ledger, prize } = s;
      const rentSub = world.rent(SUBMISSION_SIZE);
      const c = await create(s, 4);
      const reader = s.reader.sudokuBounty;
      await commitAll(s, c, [0, 1, 2, 3, 4]);

      world.setUnix(BigInt(c.commitDeadline) + GAP);
      // Solver 4 (seq 4, not below N = 4): reveal alone.
      const r4 = await sdk(s, 4).reveal({ bounty: c.bounty });
      expect(r4).toMatchObject({ seq: 4, claimed: false, claimSkipped: "seq-not-below-winners" });
      // Solver 3 (seq 3 < N) reveals without the claim, and claims by itself afterwards.
      const r3 = await sdk(s, 3).reveal({ bounty: c.bounty, claim: false });
      expect(r3).toMatchObject({
        seq: 3,
        claimed: false,
        prize: null,
        claimSkipped: "not-requested",
      });
      const st3 = await reader.getStatus(c.bounty, { solver: addr(s, 3) });
      expect(st3.solver?.nextAction).toEqual({ kind: "claim", reason: "seq-below-n" });
      expect(st3.solver?.outcome).toBe("won-unpaid");
      const claim3 = await sdk(s, 3).claim({ bounty: c.bounty });
      expect(claim3).toMatchObject({ solver: addr(s, 3), prize, rentReturned: rentSub });
      paidOut(s, c, addr(s, 3), prize, rentSub);
      // Solver 0 reveals and is paid in one transaction.
      const r0 = await sdk(s, 0).reveal({ bounty: c.bounty });
      expect(r0).toMatchObject({ seq: 0, claimed: true, prize });
      paidOut(s, c, addr(s, 0), prize, rentSub);
      // Solvers 1 and 2 never reveal.
      await ledger.check("after the reveals");
      const mid = await reader.getStatus(c.bounty);
      expect(mid.winners).toEqual([0, 3, 4]);
      expect(mid.claimed).toBe(2);
      expect(mid.unpaidWinners).toBe(1);

      // Before the reveal deadline: solver 4's prize and the close are both refused, nothing is sent.
      const sentBefore = world.sent.length;
      const claimEarly = await rejectsWith(sdk(s, 4).claim({ bounty: c.bounty }), WrongPhaseError);
      expect(claimEarly.programError).toBe("ClaimNotOpen");
      const closeEarly = await rejectsWith(
        s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty }),
        WrongPhaseError,
      );
      expect(closeEarly.programError).toBe("CloseNotAllowed");
      expect(world.sent.length).toBe(sentBefore);

      // The reveal deadline: reveals close, the settlement begins.
      world.setUnix(BigInt(c.revealDeadline));
      const settle = await reader.getStatus(c.bounty, { solver: addr(s, 1) });
      expect(settle.phase).toBe("settlement");
      expect(settle.winnersFinal).toBe(true);
      expect(settle.prize.refundable).toBe(prize);
      expect(settle.creatorAction).toMatchObject({
        kind: "close",
        refund: prize,
        closesAccounts: false,
      });
      expect(settle.solver?.outcome).toBe("missed");
      expect(settle.solver?.nextAction).toEqual({ kind: "recover-rent", reason: "missed-reveal" });
      const lateReveal = await rejectsWith(sdk(s, 1).reveal({ bounty: c.bounty }), WrongPhaseError);
      expect(lateReveal.programError).toBe("RevealClosed");

      // The creator refunds the one unwon prize; the bounty stays open for the unpaid winner.
      const refund = await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
      expect(refund).toMatchObject({ refunded: prize, closed: false, unpaidWinners: 1 });
      ledger.prize(s.creator.address, prize);
      ledger.prize(c.bounty, -prize);
      await ledger.check("after the refund");
      expect(world.exists(c.bounty)).toBe(true);
      const afterRefund = await reader.getStatus(c.bounty);
      expect(afterRefund.refunded).toBe(true);
      expect(afterRefund.prize.refundable).toBe(0n);
      expect(afterRefund.creatorAction).toEqual({ kind: "pay-winners", unpaid: 1 });

      // Someone else claims for solver 4: the prize goes to solver 4 alone, and so does the rent.
      const forOther = await sdk(s, 1).claim({ bounty: c.bounty, solver: addr(s, 4) });
      expect(forOther).toMatchObject({ solver: addr(s, 4), prize, rentReturned: rentSub });
      paidOut(s, c, addr(s, 4), prize, rentSub);
      await ledger.check("after the claim for another solver");
      const twice = await rejectsWith(
        sdk(s, 1).claim({ bounty: c.bounty, solver: addr(s, 4) }),
        InvalidStateError,
      );
      expect(twice.reason).toBe("no-submission");

      // The last winner is paid: the creator closes the accounts, nothing more to refund.
      const final = await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
      expect(final).toMatchObject({ refunded: 0n, closed: true, unpaidWinners: 0 });
      closed(s, c, 0n);
      await ledger.check("after the final close");
      expect(world.exists(c.bounty)).toBe(false);

      // Solvers 1 and 2 recover their rent.
      for (const i of [1, 2]) {
        const rec = await sdk(s, i).recoverRent({ bounty: c.bounty });
        expect(rec.rentReturned).toBe(rentSub);
        ledger.lamports(addr(s, i), rentSub);
      }
      await ledger.check("after every recovery");
    });

    it("no winner: everything is refunded and closed, and every solver recovers its rent", async () => {
      const s = await setup(kind, 2, 2);
      const { world, ledger, prize } = s;
      const rentSub = world.rent(SUBMISSION_SIZE);
      const c = await create(s, 2);
      const reader = s.reader.sudokuBounty;
      await commitAll(s, c, [0, 1]);

      world.setUnix(BigInt(c.revealDeadline));
      const st = await reader.getStatus(c.bounty, { solver: addr(s, 0) });
      expect(st.phase).toBe("settlement");
      expect(st.winners).toEqual([]);
      expect(st.creatorAction).toMatchObject({
        kind: "close",
        refund: 2n * prize,
        closesAccounts: true,
      });
      const lateCommit = await rejectsWith(
        sdk(s, 0).commit({ bounty: c.bounty, solution: s.solution, replace: true }),
        WrongPhaseError,
      );
      expect(lateCommit.programError).toBe("CommitClosed");

      // A committed solver that missed the reveal takes the rent back while the bounty is open.
      const rec = await sdk(s, 0).recoverRent({ bounty: c.bounty });
      expect(rec.rentReturned).toBe(rentSub);
      ledger.lamports(addr(s, 0), rentSub);

      const done = await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
      expect(done).toMatchObject({ refunded: 2n * prize, closed: true, unpaidWinners: 0 });
      closed(s, c, 2n * prize);
      await ledger.check("after the close");
      expect(world.exists(c.bounty)).toBe(false);

      const rec1 = await sdk(s, 1).recoverRent({ bounty: c.bounty });
      expect(rec1.rentReturned).toBe(rentSub);
      ledger.lamports(addr(s, 1), rentSub);
      await ledger.check("after the last recovery");
    });

    if (kind !== "sol") {
      it("the final close of a token bounty works after the mint and the creator's token account were closed", async () => {
        const s = await setup(kind, 1, 2);
        const { world, asset, ledger, prize } = s;
        const rentSub = world.rent(SUBMISSION_SIZE);
        const c = await create(s, 1);
        await commitAll(s, c, [0]);
        world.setUnix(BigInt(c.commitDeadline) + GAP);
        const r = await sdk(s, 0).reveal({ bounty: c.bounty });
        expect(r).toMatchObject({ seq: 0, claimed: true, prize });
        paidOut(s, c, addr(s, 0), prize, rentSub);
        await ledger.check("after the only prize is paid");

        // The issuer closes the mint and the creator closes their token account: nothing is left to
        // transfer, and no token account could be created for the mint any more.
        const creatorAta = await asset.ata(s.creator.address);
        if (!creatorAta || !asset.mint) throw new Error("unreachable");
        world.remove(asset.mint);
        world.remove(creatorAta);
        const creatorLamports = world.lamportsOf(s.creator.address);
        expect(world.tokenBalance(c.vault as Address)).toBe(0n);
        const sentBefore = world.sent.length;
        const done = await s.creatorClient.sudokuBounty.closeBounty({ bounty: c.bounty });
        expect(world.sent.length).toBe(sentBefore + 1);
        expect(done).toMatchObject({ refunded: 0n, closed: true, unpaidWinners: 0 });
        expect(world.exists(c.bounty)).toBe(false);
        expect(world.exists(c.vault as Address)).toBe(false);
        // The creator's rent (Bounty and vault) is back; the token account stayed closed.
        expect(world.lamportsOf(s.creator.address)).toBe(
          creatorLamports + c.rentBounty + c.rentVault,
        );
        expect(world.exists(creatorAta)).toBe(false);
      });
    }
  });
}
