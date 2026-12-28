/**
 * Spec 9, App row: devnet through the SDK against the real program on LiteSVM,
 * "create, commit, reveal with its claim, a claim for another solver, close and
 * recover rent, for SOL and a token", from the gateway's own actions. Spec 5.4
 * for what each step pays, 8 "Devnet" for who acts. Balances are read from the
 * chain, never from a result: lamports of the program's accounts, token
 * balances of the associated token accounts and of the vault.
 */

import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { computeCommitment, toHex } from "../../src/chain/commitment.ts";
import { ChainError } from "../../src/chain/errors.ts";
import {
  adapterWorld,
  BOUNTY_SIZE,
  createInput,
  feesPaid,
  GAP,
  PROGRAM_ID,
  rejection,
  SOLUTION,
  SUBMISSION_SIZE,
  setupAdapterEnv,
  submissionOf,
  trace,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

const TOKEN_FUNDING = 1_000_000_000n;

describe.each(["sol", "spl", "t22"] as const)("a whole bounty through the gateway, %s", (kind) => {
  it("create, three commits, reveal with its claim, reveal and a later claim for another solver, close with the refund, recover rent", async () => {
    const w = await adapterWorld();
    const gw = w.gateway();
    const t = trace(gw);
    const asset = await w.asset(kind);
    const creator = await w.actor("creator");
    const [a, b, c, d] = await Promise.all([
      w.actor("A"),
      w.actor("B"),
      w.actor("C"),
      w.actor("D"),
    ]);
    if (!asset.isSol) await asset.fund(creator.address, TOKEN_FUNDING);
    const prize = asset.isSol ? 100_000_000n : 5_000_000n;
    const winners = 3;
    const total = prize * BigInt(winners);
    const bal = (who: Address) => asset.balance(who);
    const rentBounty = w.base.rent(BOUNTY_SIZE);
    const rentSub = w.base.rent(SUBMISSION_SIZE);

    // ---- create: the deposit is on the chain exactly
    const lamportsBefore = w.svm.getBalance(creator.address) ?? 0n;
    const tokensBefore = await bal(creator.address);
    const created = await gw.createBounty(createInput({ prize: asset.prize(prize), winners }), {
      signer: creator.signer,
    });
    const bounty = created.bounty;
    expect(w.bountiesOnChain()).toEqual([bounty]);
    expect(created.signatures).toHaveLength(1);
    expect(w.base.dataOf(bounty).length).toBe(BOUNTY_SIZE);
    let vault: Address | null = null;
    let rentVault = 0n;
    if (asset.isSol) {
      expect(w.base.lamportsOf(bounty)).toBe(rentBounty + total);
    } else {
      expect(w.base.lamportsOf(bounty)).toBe(rentBounty);
      vault = await asset.ata(bounty);
      expect(vault).not.toBeNull();
      expect(w.base.tokenBalance(vault as Address)).toBe(total);
      rentVault = w.base.lamportsOf(vault as Address);
      expect(await bal(creator.address)).toBe(tokensBefore - total);
    }
    const createFee = feesPaid(t).get(creator.address) ?? 0n;
    expect(w.svm.getBalance(creator.address)).toBe(
      lamportsBefore - createFee - rentBounty - rentVault - (asset.isSol ? total : 0n),
    );
    expect(created.commitDeadline).toBe(Number(w.base.unix()) + 600);

    // ---- commits: sequence numbers 0, 1, 2, 3 in the order they landed
    const solvers = [a, b, c, d];
    for (const [i, who] of solvers.entries()) {
      const before = w.svm.getBalance(who.address) ?? 0n;
      const feeBefore = feesPaid(t).get(who.address) ?? 0n;
      const result = await gw.commit({ bounty, solution: SOLUTION }, { signer: who.signer });
      expect(result.seq).toBe(i);
      expect(result.alreadyCommitted).toBe(false);
      const submission = await submissionOf(bounty, who.address);
      expect(w.base.dataOf(submission).length).toBe(SUBMISSION_SIZE);
      expect(w.base.lamportsOf(submission)).toBe(rentSub);
      const fee = (feesPaid(t).get(who.address) ?? 0n) - feeBefore;
      expect(w.svm.getBalance(who.address)).toBe(before - fee - rentSub);
    }
    const commitmentA = await computeCommitment(bounty, a.address, SOLUTION);
    expect(toHex(commitmentA)).toHaveLength(64);

    // ---- reveals open after the gap
    const opens = created.commitDeadline + GAP;
    w.setUnix(opens + 1);

    // A (seq 0 < 3): reveal and claim in one transaction.
    const a0 = await bal(a.address);
    const aLamports = w.svm.getBalance(a.address) ?? 0n;
    const aFees = feesPaid(t).get(a.address) ?? 0n;
    // The screen reads the solver's status first, which says that this reveal also claims.
    const statusA = await gw.getSolverStatus(bounty, a.address);
    expect(statusA?.nextAction).toMatchObject({ kind: "reveal", alsoClaims: true });
    const revealA = await gw.reveal({ bounty }, { signer: a.signer });
    expect(revealA.signatures).toHaveLength(1);
    expect(revealA.claimed).toBe(true);
    expect(revealA.claimDue).toBe(false);
    expect(revealA.prize).toBe(prize);
    const subA = await submissionOf(bounty, a.address);
    expect(w.base.exists(subA)).toBe(false);
    expect(await bal(a.address)).toBe(
      asset.isSol
        ? a0 + prize + rentSub - ((feesPaid(t).get(a.address) ?? 0n) - aFees)
        : a0 + prize,
    );
    if (asset.isSol) {
      expect(w.svm.getBalance(a.address)).toBe(
        aLamports + prize + rentSub - ((feesPaid(t).get(a.address) ?? 0n) - aFees),
      );
    }
    const operationA = t.events.find(
      (e) => e.type === "operation.started" && e.operationId === revealA.operationId,
    );
    expect(operationA?.type === "operation.started" && operationA.operation.kind).toBe(
      "reveal-and-claim",
    );
    // The one transaction carried both instructions: the checks shown cover both.
    const instructionsChecked = new Set(
      t.events.flatMap((e) =>
        e.type === "check" && e.operationId === revealA.operationId ? [e.instruction] : [],
      ),
    );
    expect(instructionsChecked.has("reveal")).toBe(true);
    expect(instructionsChecked.has(asset.isSol ? "claim_sol" : "claim_token")).toBe(true);

    // D (seq 3, not below 3): the reveal wins a place, the claim waits for the reveal deadline.
    const d0 = await bal(d.address);
    const dFee0 = feesPaid(t).get(d.address) ?? 0n;
    const revealD = await gw.reveal({ bounty }, { signer: d.signer });
    expect(revealD.winner).toBe(true);
    expect(revealD.claimDue).toBe(true);
    expect(revealD.claimed).toBe(false);
    expect(revealD.prize).toBeNull();
    const subD = await submissionOf(bounty, d.address);
    expect(w.base.exists(subD)).toBe(true);
    const dFee = (feesPaid(t).get(d.address) ?? 0n) - dFee0;
    expect(await bal(d.address)).toBe(asset.isSol ? d0 - dFee : d0);
    // A claim now is refused before it is signed: D is a winner that waits.
    const askedBefore = creator.asked();
    const early = await rejection(
      gw.claim({ bounty, solver: d.address }, { signer: creator.signer }),
    );
    expect(early).toBeInstanceOf(ChainError);
    expect((early as ChainError).detail).toMatchObject({ kind: "precheck", error: "ClaimNotOpen" });
    expect(creator.asked()).toBe(askedBefore);
    expect(await bal(d.address)).toBe(asset.isSol ? d0 - dFee : d0);
    expect(w.base.exists(subD)).toBe(true);

    // ---- after the reveal deadline
    w.setUnix(created.revealDeadline + 1);
    const creatorFeesBefore = feesPaid(t).get(creator.address) ?? 0n;
    const dLamports = w.svm.getBalance(d.address) ?? 0n;
    const claimD = await gw.claim({ bounty, solver: d.address }, { signer: creator.signer });
    expect(claimD.solver).toBe(d.address);
    expect(claimD.prize).toBe(prize);
    expect(claimD.rentReturned).toBe(rentSub);
    if (!asset.isSol) expect(await bal(d.address)).toBe(prize);
    expect(w.base.exists(subD)).toBe(false);
    if (asset.isSol) {
      expect(w.svm.getBalance(d.address)).toBe(dLamports + prize + rentSub);
    } else {
      // The creator signed as payer and paid for D's token account: D's lamports are not touched by the claim.
      expect(w.svm.getBalance(d.address)).toBe(dLamports + rentSub);
    }

    // B never revealed: recovers its rent.
    const bBefore = w.svm.getBalance(b.address) ?? 0n;
    const bFees = feesPaid(t).get(b.address) ?? 0n;
    const recoverB = await gw.closeSubmission({ bounty }, { signer: b.signer });
    expect(recoverB.rentReturned).toBe(rentSub);
    const subB = await submissionOf(bounty, b.address);
    expect(w.base.exists(subB)).toBe(false);
    expect(w.svm.getBalance(b.address)).toBe(
      bBefore + rentSub - ((feesPaid(t).get(b.address) ?? 0n) - bFees),
    );

    // The creator closes: one prize of three was not won and returns; A and D are paid, so it closes.
    const creatorLamports = w.svm.getBalance(creator.address) ?? 0n;
    const creatorTokens = await bal(creator.address);
    const closed = await gw.closeBounty({ bounty }, { signer: creator.signer });
    expect(closed.closed).toBe(true);
    expect(closed.refunded).toBe(prize);
    expect(w.base.exists(bounty)).toBe(false);
    if (vault) expect(w.base.exists(vault)).toBe(false);
    expect((feesPaid(t).get(creator.address) ?? 0n) - creatorFeesBefore).toBeGreaterThan(0n);
    if (asset.isSol) {
      // Refund of one prize, the Bounty's rent and what else it held: everything left.
      expect(w.svm.getBalance(creator.address)).toBe(
        creatorLamports + rentBounty + prize - closeFeeOf(t, creator.address, closed.operationId),
      );
    } else {
      expect(await bal(creator.address)).toBe(creatorTokens + prize);
      expect(w.svm.getBalance(creator.address)).toBe(
        creatorLamports +
          rentBounty +
          rentVault -
          closeFeeOf(t, creator.address, closed.operationId),
      );
    }

    // C, which never revealed either, recovers its rent although the Bounty is gone.
    const subC = await submissionOf(bounty, c.address);
    expect(w.base.exists(subC)).toBe(true);
    const cBefore = w.svm.getBalance(c.address) ?? 0n;
    const cFees = feesPaid(t).get(c.address) ?? 0n;
    const recoverC = await gw.closeSubmission({ bounty }, { signer: c.signer });
    expect(recoverC.rentReturned).toBe(rentSub);
    expect(w.base.exists(subC)).toBe(false);
    expect(w.svm.getBalance(c.address)).toBe(
      cBefore + rentSub - ((feesPaid(t).get(c.address) ?? 0n) - cFees),
    );

    // Everything the program held is gone: nothing left of the three people's submissions or the bounty.
    expect(w.bountiesOnChain()).toEqual([]);
    expect(w.svm.getProgramAccounts(PROGRAM_ID)).toEqual([]);

    // Every operation of the run ended as it should.
    const finished = t.events.filter((e) => e.type === "operation.finished");
    const notSucceeded = finished.filter((e) => e.outcome !== "succeeded");
    // The one that did not succeed is the early claim, which was refused before anything was signed.
    expect(notSucceeded).toHaveLength(1);
    expect(notSucceeded[0]?.outcome).toBe("failed");
  });
});

/** The fee one operation paid, from its events. */
function closeFeeOf(t: ReturnType<typeof trace>, who: Address, operationId: string): bigint {
  void who;
  return t.events
    .filter((e) => e.operationId === operationId && e.type === "tx.processed")
    .reduce((sum, e) => sum + (e.type === "tx.processed" ? e.feeLamports : 0n), 0n);
}
