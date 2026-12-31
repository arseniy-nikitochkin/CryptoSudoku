/**
 * The admission methods (plan 2.5, spec 7.2 "Mode-aware"): what decides who
 * wins and when. Two ship: commit-reveal (mode 0) and proof mode (mode 1).
 * This module holds the pure rules: phase from the clock and the deadlines
 * (5.4, 7.5 "Status"), and the solver's and creator's next action. Nothing
 * here reads the chain.
 */

import type { BountyAccount, SubmissionAccount, WinnerRecordAccount } from "./accounts.ts";
import { MODE_COMMIT_REVEAL, MODE_PROOF, REVEAL_GAP } from "./constants.ts";

/** Commit-reveal phases from the clock (spec 5.4). */
export type CommitRevealPhase = "commit" | "gap" | "reveal" | "settlement" | "closed";

/** Proof-mode phases (spec 7.5 "Status"). */
export type ProofPhase = "open" | "settlement" | "closed";

/** The phase of a bounty of either mode. */
export type BountyPhase = CommitRevealPhase | ProofPhase;

/**
 * The solver's result (spec 8 "Solver mode"). A paid winner's submission is
 * closed by the claim, so the chain alone shows "none" for it afterwards.
 */
export type SolverOutcome = "none" | "pending" | "won-unpaid" | "not-a-winner" | "missed";

/** Proof mode: the solver's result. A winner is paid in the transaction that wins (spec 15.10). */
export type ProofSolverOutcome = "none" | "won-paid";

/** A commit-reveal solver's next allowed action and when it opens; times are unix seconds. */
export type CommitRevealNextAction =
  | { readonly kind: "commit"; readonly closesAt: number }
  | { readonly kind: "reveal"; readonly closesAt: number; readonly alsoClaims: boolean }
  | { readonly kind: "claim"; readonly reason: "seq-below-n" | "reveal-deadline-passed" }
  | {
      readonly kind: "recover-rent";
      readonly reason: "missed-reveal" | "cannot-win" | "not-a-winner" | "stale";
    }
  | {
      readonly kind: "wait";
      readonly waitsFor: "reveal" | "claim";
      readonly opensAt: number;
      /** While commits are open, a committed solver may commit again until this time; else null. */
      readonly commitAgainUntil: number | null;
    }
  | {
      readonly kind: "nothing";
      readonly reason: "commit-closed" | "paid" | "bounty-closed";
    };

/** A proof-mode solver's next allowed action (spec 7.5 "Status"); times are unix seconds. */
export type ProofNextAction =
  /** Prove and submit, before the expiry, while a slot is free. */
  | { readonly kind: "solve"; readonly closesAt: number }
  /** A winner record of an earlier instance of the bounty: its rent can be recovered. */
  | { readonly kind: "recover-rent"; readonly reason: "stale" }
  | { readonly kind: "nothing"; readonly reason: "paid" | "bounty-full" | "bounty-expired" };

/** The solver's next allowed action, in either mode. */
export type SolverNextAction = CommitRevealNextAction | ProofNextAction;

/** What the creator can do now (spec 5.3 `close_bounty_*`). */
export type CreatorAction =
  | { readonly kind: "close"; readonly refund: bigint; readonly closesAccounts: boolean }
  | { readonly kind: "pay-winners"; readonly unpaid: number }
  | { readonly kind: "wait"; readonly until: number }
  | { readonly kind: "nothing" };

/**
 * One admission method. Each mode has its own implementation, so adding a
 * mode does not touch the others. The type parameters are the solver's own
 * account (a Submission, a winner record), the next actions and the phases;
 * the defaults are those of commit-reveal.
 */
export interface AdmissionMethod<
  TOwn = SubmissionAccount,
  TNext extends SolverNextAction = CommitRevealNextAction,
  TPhase extends BountyPhase = CommitRevealPhase,
> {
  /** The `mode` value it handles. */
  readonly mode: number;
  /** The phase at `now`. */
  phase(bounty: BountyAccount, now: number): TPhase;
  /** Whether the winners list can no longer change, so the refund and close may run. */
  winnersFinal(bounty: BountyAccount, now: number): boolean;
  /** The solver's next action; `own` null when the solver has no account of this mode. */
  solverAction(bounty: BountyAccount, own: TOwn | null, now: number): TNext;
  /** The creator's next action. */
  creatorAction(bounty: BountyAccount, now: number): CreatorAction;
}

/** The proof-mode admission method's type. */
export type ProofAdmissionMethod = AdmissionMethod<
  WinnerRecordAccount,
  ProofNextAction,
  ProofPhase
>;

/** Whether `seq` is in the winners list. */
export function isWinner(bounty: BountyAccount, seq: number): boolean {
  return bounty.winners.includes(seq);
}

/** Whether a submission with `seq` could still enter the winners list (spec 5.3 `reveal`). */
export function canStillWin(bounty: BountyAccount, seq: number): boolean {
  const highest = bounty.winners[bounty.winners.length - 1];
  return bounty.winnersLen < bounty.maxWinners || (highest !== undefined && seq < highest);
}

/** Whether the submission belongs to this instance of the bounty (`bounty_created_slot`). */
export function belongsToBounty(bounty: BountyAccount, submission: SubmissionAccount): boolean {
  return submission.bountyCreatedSlot === bounty.createdSlot;
}

/** The commit-reveal admission method (mode 0). */
export const commitReveal: AdmissionMethod = {
  mode: MODE_COMMIT_REVEAL,

  phase(bounty, now) {
    if (bounty.claimed === bounty.maxWinners) return "closed";
    if (now >= bounty.revealDeadline && bounty.refunded && bounty.claimed === bounty.winnersLen) {
      return "closed";
    }
    if (now < bounty.commitDeadline) return "commit";
    if (now < bounty.commitDeadline + REVEAL_GAP) return "gap";
    if (now < bounty.revealDeadline) return "reveal";
    return "settlement";
  },

  winnersFinal(bounty, now) {
    return now >= bounty.revealDeadline || bounty.claimed === bounty.maxWinners;
  },

  solverAction(bounty, submission, now) {
    const opensAt = bounty.commitDeadline + REVEAL_GAP;
    const revealOpen = now >= opensAt && now < bounty.revealDeadline && !bounty.refunded;
    if (submission === null) {
      return now < bounty.commitDeadline
        ? { kind: "commit", closesAt: bounty.commitDeadline }
        : { kind: "nothing", reason: "commit-closed" };
    }
    if (!belongsToBounty(bounty, submission)) {
      return { kind: "recover-rent", reason: "stale" };
    }
    if (submission.state === 1) {
      if (revealOpen) {
        return canStillWin(bounty, submission.seq)
          ? {
              kind: "reveal",
              closesAt: bounty.revealDeadline,
              alsoClaims: submission.seq < bounty.maxWinners,
            }
          : { kind: "recover-rent", reason: "cannot-win" };
      }
      if (now < opensAt) {
        return {
          kind: "wait",
          waitsFor: "reveal",
          opensAt,
          commitAgainUntil: now < bounty.commitDeadline ? bounty.commitDeadline : null,
        };
      }
      return { kind: "recover-rent", reason: "missed-reveal" };
    }
    if (isWinner(bounty, submission.seq)) {
      if (submission.seq < bounty.maxWinners) return { kind: "claim", reason: "seq-below-n" };
      if (now >= bounty.revealDeadline) return { kind: "claim", reason: "reveal-deadline-passed" };
      return {
        kind: "wait",
        waitsFor: "claim",
        opensAt: bounty.revealDeadline,
        commitAgainUntil: null,
      };
    }
    return { kind: "recover-rent", reason: "not-a-winner" };
  },

  creatorAction(bounty, now) {
    const unpaid = bounty.winnersLen - bounty.claimed;
    if (!this.winnersFinal(bounty, now)) return { kind: "wait", until: bounty.revealDeadline };
    const refund = bounty.refunded
      ? 0n
      : BigInt(bounty.maxWinners - bounty.winnersLen) * bounty.prizePerWinner;
    if (unpaid > 0) {
      return refund > 0n
        ? { kind: "close", refund, closesAccounts: false }
        : { kind: "pay-winners", unpaid };
    }
    return { kind: "close", refund, closesAccounts: true };
  },
};

/** Whether a winner record shows that its wallet won this instance of the bounty. */
export function wonThisInstance(
  bounty: BountyAccount,
  record: WinnerRecordAccount | null,
): boolean {
  return record !== null && record.bountyCreatedSlot === bounty.createdSlot;
}

/** Whether a proof-mode bounty takes proofs now: before the expiry, not refunded, a slot free (spec 15.10). */
export function proofOpen(bounty: BountyAccount, now: number): boolean {
  return now < bounty.revealDeadline && !bounty.refunded && bounty.winnersLen < bounty.maxWinners;
}

/**
 * The proof-mode admission method (mode 1, spec 7.5 "Status", 15.10). A verified proof takes the
 * next free slot and is paid at once, so `winnersLen` and `claimed` rise together and one close
 * refunds and closes. `revealDeadline` is the expiry.
 */
export const proofMode: ProofAdmissionMethod = {
  mode: MODE_PROOF,

  phase(bounty, now) {
    // All N won, or the unwon prizes went back: nothing more can be won or returned.
    if (bounty.winnersLen >= bounty.maxWinners || bounty.refunded) return "closed";
    return now < bounty.revealDeadline ? "open" : "settlement";
  },

  winnersFinal(bounty, now) {
    return now >= bounty.revealDeadline || bounty.claimed === bounty.maxWinners;
  },

  solverAction(bounty, record, now) {
    if (wonThisInstance(bounty, record)) return { kind: "nothing", reason: "paid" };
    if (proofOpen(bounty, now)) return { kind: "solve", closesAt: bounty.revealDeadline };
    if (record !== null) return { kind: "recover-rent", reason: "stale" };
    return {
      kind: "nothing",
      reason: bounty.winnersLen >= bounty.maxWinners ? "bounty-full" : "bounty-expired",
    };
  },

  creatorAction(bounty, now) {
    // The rule of `close_bounty_*` is the same in both modes (spec 15.10); no winner is unpaid.
    return commitReveal.creatorAction(bounty, now);
  },
};

/** The admission method for a mode, or null for one this SDK does not know. */
export function admissionFor(mode: number): AdmissionMethod | ProofAdmissionMethod | null {
  return mode === commitReveal.mode ? commitReveal : mode === proofMode.mode ? proofMode : null;
}

/** The result of a solver's submission (spec 8). */
export function solverOutcome(
  bounty: BountyAccount,
  submission: SubmissionAccount | null,
  now: number,
): SolverOutcome {
  if (submission === null || !belongsToBounty(bounty, submission)) return "none";
  if (submission.state === 2) {
    if (isWinner(bounty, submission.seq)) return "won-unpaid";
    return "not-a-winner";
  }
  const over =
    now >= bounty.revealDeadline || bounty.refunded || !canStillWin(bounty, submission.seq);
  return over && now >= bounty.commitDeadline ? "missed" : "pending";
}
