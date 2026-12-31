/**
 * Status computed for the caller (spec 7.2): phase from the clock and the
 * deadlines (5.4), the creator's and the solver's next action, and the
 * warnings of spec 8. Pure functions over accounts and a `ChainClock`. The
 * simulation uses all of them; the devnet adapter takes phases and next
 * actions from the SDK and uses the warnings and `nextPhaseOf` only.
 *
 * Proof mode (mode 1, spec 15.10, 7.5 "Status"): one deadline, the expiry,
 * stored in `revealDeadline`, from which unwon prizes return; winners are paid
 * at once, so `claimed == winnersLen`.
 */

import type { Address } from "@solana/kit";
import { toHex } from "./commitment.ts";
import { MAX_WINNERS, REVEAL_GAP } from "./program.ts";
import { schemeById } from "./schemes.ts";
import {
  type Asset,
  type AssetWarning,
  type BountyAccount,
  type BountyPhase,
  type BountyStatus,
  type BountyWarning,
  type ChainClock,
  type CreatorAction,
  disallowedMintExtensions,
  type SolutionStorageKind,
  type SolverNextAction,
  type SolverOutcome,
  type SolverStatus,
  type SolverWarning,
  type SubmissionAccount,
  type WinnerRecordAccount,
} from "./types.ts";

/** Whether `seq` is in the winners list (as `is_winner`). */
export function isWinner(bounty: BountyAccount, seq: number): boolean {
  return bounty.winners.includes(seq);
}

/** Whether a submission with `seq` would enter the winners list (as `can_still_win`, 5.3 `reveal`). */
export function canStillWin(bounty: BountyAccount, seq: number): boolean {
  const highest = bounty.winners[bounty.winners.length - 1];
  return bounty.winnersLen < bounty.maxWinners || (highest !== undefined && seq < highest);
}

/** The winners list after inserting `seq`, sorted, the highest dropped past N (as `insert_winner`). */
export function insertWinner(
  winners: readonly number[],
  seq: number,
  maxWinners: number,
): number[] {
  const list = [...winners, seq].sort((a, b) => a - b);
  return list.slice(0, Math.min(maxWinners, MAX_WINNERS));
}

/**
 * The mode's answer to "are the winners final?" (plan 2.5 `winners_final`):
 * the same rule in both modes (15.10 "Lifecycle"). Unknown modes: false.
 */
export function winnersFinal(bounty: BountyAccount, now: number): boolean {
  if (bounty.mode === 0 || bounty.mode === 1)
    return now >= bounty.revealDeadline || bounty.claimed === bounty.maxWinners;
  return false;
}

/** When reveals open: `commitDeadline + REVEAL_GAP` (5.4). */
export function revealOpensAt(bounty: BountyAccount): number {
  return bounty.commitDeadline + REVEAL_GAP;
}

/** The phase of a bounty at `now` (5.4; proof mode 7.5 "Status"). */
export function bountyPhase(bounty: BountyAccount, now: number, accountOpen = true): BountyPhase {
  if (!accountOpen) return "closed";
  if (bounty.mode === 1) {
    if (bounty.winnersLen >= bounty.maxWinners || bounty.refunded) return "closed";
    return now < bounty.revealDeadline ? "open" : "settlement";
  }
  if (bounty.claimed === bounty.maxWinners) return "closed";
  if (now >= bounty.revealDeadline && bounty.refunded && bounty.claimed === bounty.winnersLen)
    return "closed";
  if (now < bounty.commitDeadline) return "commit";
  if (now < revealOpensAt(bounty)) return "gap";
  if (now < bounty.revealDeadline) return "reveal";
  return "settlement";
}

/** The next phase change by the clock after `phase`, if one is due. */
export function nextPhaseOf(
  bounty: BountyAccount,
  phase: BountyPhase,
  now: number,
): BountyStatus["nextPhase"] {
  const at = (p: BountyPhase, time: number) => ({
    phase: p,
    at: time,
    inSeconds: Math.max(0, time - now),
  });
  switch (phase) {
    case "commit":
      return at("gap", bounty.commitDeadline);
    case "gap":
      return at("reveal", revealOpensAt(bounty));
    case "reveal":
      return at("settlement", bounty.revealDeadline);
    case "open":
      return at("settlement", bounty.revealDeadline);
    default:
      return null;
  }
}

/** The mint warnings of spec 8 and 5.6. Extensions are judged by the allowlist, as the program judges them. */
export function assetWarnings(asset: Asset): AssetWarning[] {
  if (asset.kind === "sol") return [];
  const warnings: AssetWarning[] = [];
  if (asset.freezeAuthority)
    warnings.push({ kind: "freeze-authority", mint: asset.mint, authority: asset.freezeAuthority });
  if (asset.closeAuthority)
    warnings.push({ kind: "close-authority", mint: asset.mint, authority: asset.closeAuthority });
  if (!asset.wellKnown) warnings.push({ kind: "not-well-known", mint: asset.mint });
  const rejected = disallowedMintExtensions(asset.extensions);
  if (rejected.length > 0)
    warnings.push({ kind: "rejected-extensions", mint: asset.mint, extensions: rejected });
  return warnings;
}

/** The bounty warnings of spec 8: the mint's, the commit count, the same board elsewhere, a one-party setup. */
export function bountyWarnings(
  b: BountyAccount,
  asset: Asset,
  sameBoardInCommit: readonly Address[],
): BountyWarning[] {
  const warnings: BountyWarning[] = [...assetWarnings(asset)];
  if (b.mode === 0 && b.commitCount >= b.maxWinners) {
    warnings.push({
      kind: "commits-at-least-winners",
      commits: b.commitCount,
      maxWinners: b.maxWinners,
    });
  }
  // Only a commit-reveal bounty has a reveal that could publish the solution.
  if (b.mode === 0 && sameBoardInCommit.length > 0)
    warnings.push({ kind: "same-board-in-commit", bounties: sameBoardInCommit });
  const scheme = b.mode === 1 ? schemeById(b.scheme) : null;
  if (scheme?.onePartySetup) warnings.push({ kind: "one-party-setup", scheme: b.scheme });
  else if (scheme?.built) warnings.push({ kind: "unaudited-verifier", scheme: b.scheme });
  return warnings;
}

/** Inputs of `solverWarnings`. */
export interface SolverWarningsInput {
  /** A reveal is still due: the submission is Committed and the result is open. */
  readonly revealDue: boolean;
  /** A stored solution matches the submission's commitment and slot. */
  readonly stored: boolean;
  /** Where that solution is kept. */
  readonly storage: SolutionStorageKind | null;
  /** This browser stores a solution for this bounty and solver, matching or not. */
  readonly anyStored: boolean;
  /** Commits are still open. */
  readonly commitOpen: boolean;
  /** The submission is Committed. */
  readonly committed: boolean;
  readonly sameBoardInCommit: readonly Address[];
}

/** The solver warnings of spec 8, in the order the screens show them. */
export function solverWarnings(input: SolverWarningsInput): SolverWarning[] {
  const warnings: SolverWarning[] = [];
  // The stored solution and its warnings matter only while a reveal is still due.
  if (input.revealDue) {
    if (input.stored) {
      warnings.push({ kind: "solution-stored-locally" });
      if (input.storage === "memory") warnings.push({ kind: "solution-memory-only" });
    } else if (input.anyStored && input.commitOpen) {
      warnings.push({ kind: "solution-mismatch" });
    } else {
      warnings.push({ kind: "solution-missing" });
    }
  }
  if (input.sameBoardInCommit.length > 0 && input.committed) {
    warnings.push({ kind: "same-board-in-commit", bounties: input.sameBoardInCommit });
  }
  return warnings;
}

/** Inputs of `computeBountyStatus`. */
export interface BountyStatusInput {
  readonly account: BountyAccount;
  readonly asset: Asset;
  readonly clock: ChainClock;
  /** False once the bounty was closed; `account` is then its last state. */
  readonly accountOpen: boolean;
  /**
   * Other bounties with the same box side and givens that still take commits.
   * Used only for a commit-reveal bounty.
   */
  readonly sameBoardInCommit: readonly Address[];
  readonly simulated: boolean;
}

/** The bounty's status for display (spec 7.2, 8). */
export function computeBountyStatus(input: BountyStatusInput): BountyStatus {
  const { account: b, clock, accountOpen } = input;
  const now = clock.unixTimestamp;
  const phase = bountyPhase(b, now, accountOpen);
  const final = winnersFinal(b, now);
  const total = b.prizePerWinner * BigInt(b.maxWinners);
  const refundable = b.refunded ? 0n : BigInt(b.maxWinners - b.winnersLen) * b.prizePerWinner;
  const deadline = b.revealDeadline;
  let creatorAction: CreatorAction;
  if (!accountOpen) creatorAction = { kind: "nothing" };
  else if (b.mode !== 0 && b.mode !== 1) creatorAction = { kind: "nothing" };
  else if (!final) creatorAction = { kind: "wait", until: deadline };
  else if (!b.refunded)
    creatorAction = {
      kind: "close",
      refund: refundable,
      closesAccounts: b.claimed === b.winnersLen,
    };
  else if (b.claimed < b.winnersLen)
    creatorAction = { kind: "pay-winners", unpaid: b.winnersLen - b.claimed };
  else creatorAction = { kind: "close", refund: 0n, closesAccounts: true };

  const warnings = bountyWarnings(b, input.asset, input.sameBoardInCommit);

  return {
    bounty: b.address,
    mode: b.mode,
    phase,
    clock,
    schedule:
      b.mode === 1
        ? { kind: "proof", createdSlot: b.createdSlot, expiry: b.revealDeadline }
        : {
            kind: "commit-reveal",
            createdSlot: b.createdSlot,
            commitDeadline: b.commitDeadline,
            revealOpens: revealOpensAt(b),
            revealDeadline: b.revealDeadline,
          },
    nextPhase: accountOpen ? nextPhaseOf(b, phase, now) : null,
    commits: b.commitCount,
    winners: b.winners,
    winnersLen: b.winnersLen,
    maxWinners: b.maxWinners,
    claimed: b.claimed,
    unpaidWinners: b.winnersLen - b.claimed,
    openSlots: b.maxWinners - b.winnersLen,
    refunded: b.refunded,
    winnersFinal: final,
    accountOpen,
    prize: { asset: input.asset, perWinner: b.prizePerWinner, total, refundable },
    creatorAction,
    warnings,
    simulated: input.simulated,
  };
}

/** Inputs of `computeSolverStatus`. */
export interface SolverStatusInput {
  readonly bountyAddress: Address;
  readonly solver: Address;
  /** The bounty's current state, or its last state if closed, or null if never seen. */
  readonly bounty: BountyAccount | null;
  readonly accountOpen: boolean;
  /** The solver's Submission at `(bounty, solver)`, if one exists. */
  readonly submission: SubmissionAccount | null;
  /** Proof mode's winner record at `(bounty, solver)`, of this instance or an earlier one, if one exists. */
  readonly winnerRecord: WinnerRecordAccount | null;
  /** The payout of this solver on this bounty instance, where known. */
  readonly paid: SolverStatus["paid"];
  /**
   * A solution this browser stores for `(bounty, solver)`, if any: the hex of
   * its commitment, the bounty's `created_slot` it was committed under, and
   * where it is kept. Pass the entry that matches the submission when there
   * is one. It counts as stored only when the commitment equals the
   * submission's and the slot equals the submission's `bounty_created_slot`;
   * a slot that is null or absent (an entry stored by an earlier version of
   * the app) matches any.
   */
  readonly storedSolution: {
    readonly commitment: string;
    readonly bountyCreatedSlot?: number | null;
    readonly storage: SolutionStorageKind;
  } | null;
  readonly clock: ChainClock;
  readonly sameBoardInCommit: readonly Address[];
  readonly simulated: boolean;
}

/** The solver's next action, when it opens, and the result so far (spec 7.2, 8). */
export function computeSolverStatus(input: SolverStatusInput): SolverStatus {
  const { bounty, submission: sub, clock } = input;
  const now = clock.unixTimestamp;
  let revealDue = false;
  let commitOpen = false;
  let outcome: SolverOutcome = "none";
  let next: SolverNextAction;
  let winner = false;
  const mode = bounty?.mode ?? 0;
  const live = bounty !== null && input.accountOpen;
  const stored = input.storedSolution;
  const storedSlot = stored?.bountyCreatedSlot ?? null;
  const storedMatches =
    stored !== null &&
    sub !== null &&
    stored.commitment.toLowerCase() === toHex(sub.commitment) &&
    (storedSlot === null || storedSlot === sub.bountyCreatedSlot);
  let solutionStored = false;

  if (bounty === null || mode === 0) {
    const sameInstance =
      sub !== null && bounty !== null && live && sub.bountyCreatedSlot === bounty.createdSlot;
    if (sub && !sameInstance) {
      // The bounty is gone or was re-created: the submission can never be paid (5.3 close_submission).
      outcome = sub.state === 2 ? "not-a-winner" : "missed";
      next = { kind: "close-submission", reason: "stale" };
    } else if (!sub) {
      if (input.paid) {
        outcome = "won-paid";
        winner = true;
        next = { kind: "nothing", reason: "paid" };
      } else if (!live || bounty === null) {
        next = { kind: "nothing", reason: "bounty-closed" };
      } else if (now < bounty.commitDeadline) {
        next = { kind: "commit", closesAt: bounty.commitDeadline };
      } else {
        next = { kind: "nothing", reason: "commit-closed" };
      }
    } else if (bounty !== null && sub.state === 1) {
      outcome = "pending";
      const opens = revealOpensAt(bounty);
      if (now < opens) {
        next = {
          kind: "wait",
          waitsFor: "reveal",
          opensAt: opens,
          commitAgainUntil: now < bounty.commitDeadline ? bounty.commitDeadline : null,
        };
      } else if (now < bounty.revealDeadline && !bounty.refunded) {
        if (canStillWin(bounty, sub.seq)) {
          next = {
            kind: "reveal",
            closesAt: bounty.revealDeadline,
            alsoClaims: sub.seq < bounty.maxWinners,
          };
        } else {
          outcome = "missed";
          next = { kind: "close-submission", reason: "cannot-win" };
        }
      } else {
        outcome = "missed";
        next = { kind: "close-submission", reason: "missed-reveal" };
      }
      // The stored solution and its warnings matter only while a reveal is still due, which "pending" means here.
      if (outcome === "pending") {
        solutionStored = storedMatches;
        revealDue = true;
        commitOpen = now < bounty.commitDeadline;
      }
    } else if (bounty !== null) {
      if (isWinner(bounty, sub.seq)) {
        winner = true;
        if (sub.seq < bounty.maxWinners) {
          outcome = "won-unpaid";
          next = { kind: "claim", reason: "seq-below-n" };
        } else if (now >= bounty.revealDeadline) {
          outcome = "won-unpaid";
          next = { kind: "claim", reason: "reveal-deadline-passed" };
        } else {
          outcome = "pending";
          next = {
            kind: "wait",
            waitsFor: "claim",
            opensAt: bounty.revealDeadline,
            commitAgainUntil: null,
          };
        }
      } else {
        outcome = "not-a-winner";
        next = { kind: "close-submission", reason: "not-a-winner" };
      }
    } else {
      next = { kind: "nothing", reason: "bounty-closed" };
    }
  } else if (mode === 1) {
    // A wallet that has won is paid in the same transaction and is offered no other proof (7.5).
    const record = input.winnerRecord;
    const recordLive = record !== null && record.bountyCreatedSlot === bounty.createdSlot;
    if (recordLive || input.paid) {
      outcome = "won-paid";
      winner = true;
      // Once the bounty is closed, the record's rent can be recovered (15.10).
      next =
        live || record === null
          ? { kind: "nothing", reason: "paid" }
          : { kind: "close-submission", reason: "winner-record" };
    } else if (live && bountyPhase(bounty, now) === "open") {
      // A record of an earlier instance at this address is overwritten by a win (15.10).
      next = { kind: "prove", closesAt: bounty.revealDeadline, scheme: bounty.scheme };
    } else if (record) {
      // A record of an earlier instance at this address: its rent can be recovered.
      next = { kind: "close-submission", reason: "winner-record" };
    } else if (!live) {
      next = { kind: "nothing", reason: "bounty-closed" };
    } else if (bounty.winnersLen >= bounty.maxWinners) {
      next = { kind: "nothing", reason: "bounty-full" };
    } else {
      next = { kind: "nothing", reason: "bounty-expired" };
    }
  } else {
    next = { kind: "nothing", reason: "unknown-mode" };
  }
  const warnings = solverWarnings({
    revealDue,
    stored: solutionStored,
    storage: stored?.storage ?? null,
    anyStored: stored !== null,
    commitOpen,
    committed: sub?.state === 1,
    sameBoardInCommit: input.sameBoardInCommit,
  });
  return {
    bounty: input.bountyAddress,
    solver: input.solver,
    mode,
    submission: sub,
    winnerRecord: input.winnerRecord,
    seq: sub?.seq ?? null,
    createdSlot: sub?.bountyCreatedSlot ?? null,
    isWinner: winner,
    paid: input.paid,
    outcome,
    nextAction: next,
    solutionStored,
    solutionStorage: solutionStored && stored !== null ? stored.storage : null,
    warnings,
    simulated: input.simulated,
  };
}
