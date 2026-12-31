/**
 * The SDK's reads as the app's views (spec 7.2 "Status computed for the
 * caller", 7.5 "Status", 8). Phases, next actions and outcomes are the SDK's;
 * this module changes only their shape: slots and times become numbers, the
 * SDK's "recover-rent" is the app's "close-submission" (with the reason
 * "winner-record" for a winner record), its "solve" in proof mode the app's
 * "prove", and the warnings come from `status.ts`. What a closed account no
 * longer tells comes from this browser's record (spec 8 "Devnet").
 */

import type { Address } from "@solana/kit";
import type {
  BountyAccount as SdkBounty,
  CommitRevealNextAction as SdkNextAction,
  ProofNextAction as SdkProofNextAction,
  ProofSolverStatus as SdkProofSolver,
  CommitRevealSolverStatus as SdkSolver,
  BountyStatus as SdkStatus,
  SubmissionAccount as SdkSubmission,
  WinnerRecordAccount as SdkWinnerRecord,
} from "@sudoku-bounty/sdk";
import { shortAddress } from "../addresses.ts";
import { sameBoard } from "../same-board.ts";
import { bountyWarnings, nextPhaseOf, solverWarnings } from "../status.ts";
import type {
  Asset,
  BountyAccount,
  BountyStatus,
  BountyView,
  ChainClock,
  SolutionStorageKind,
  SolverNextAction,
  SolverStatus,
  SubmissionAccount,
  TokenAsset,
  WinnerEntry,
  WinnerRecordAccount,
} from "../types.ts";
import type { SubmissionRecord } from "./submission-record.ts";

export function toBountyAccount(b: SdkBounty): BountyAccount {
  return {
    address: b.address,
    discriminator: 1,
    version: 1,
    bump: b.bump,
    asset: b.asset,
    boxSide: b.boxSide,
    maxWinners: b.maxWinners,
    winnersLen: b.winnersLen,
    claimed: b.claimed,
    refunded: b.refunded,
    mode: b.mode,
    scheme: b.scheme,
    creator: b.creator,
    mint: b.mint,
    vault: b.vault,
    id: b.id,
    prizePerWinner: b.prizePerWinner,
    createdSlot: Number(b.createdSlot),
    commitDeadline: b.commitDeadline,
    revealDeadline: b.revealDeadline,
    commitCount: b.commitCount,
    winners: b.winners,
    cells: b.cells,
  };
}

export function toSubmissionAccount(s: SdkSubmission): SubmissionAccount {
  return {
    address: s.address,
    discriminator: 2,
    version: 1,
    bump: s.bump,
    state: s.state,
    bounty: s.bounty,
    solver: s.solver,
    commitment: s.commitment,
    seq: s.seq,
    bountyCreatedSlot: Number(s.bountyCreatedSlot),
  };
}

export function toWinnerRecordAccount(r: SdkWinnerRecord): WinnerRecordAccount {
  return {
    address: r.address,
    discriminator: 3,
    version: 1,
    bump: r.bump,
    bounty: r.bounty,
    solver: r.solver,
    bountyCreatedSlot: Number(r.bountyCreatedSlot),
  };
}

/**
 * The clock a status was computed with: its slot and time, with the
 * gateway's finalized reading, which a status read at confirmed does not have.
 */
export function statusClock(status: SdkStatus, base: ChainClock, observedAt: number): ChainClock {
  const slot = Number(status.clock.slot);
  return {
    ...base,
    slot,
    unixTimestamp: status.clock.now,
    finalizedSlot: Math.min(base.finalizedSlot, slot),
    finalizedUnixTimestamp: Math.min(base.finalizedUnixTimestamp, status.clock.now),
    observedAt,
  };
}

/** Other open bounties with the same board (one contains the other's filled cells) that still take commits (spec 8 warnings). */
export function sameBoardInCommit(account: SdkBounty, listing: readonly SdkStatus[]): Address[] {
  return listing
    .filter(
      (other) =>
        other.bounty !== account.address &&
        other.phase === "commit" &&
        sameBoard(account, other.account),
    )
    .map((other) => other.bounty);
}

export function toBountyStatus(
  status: SdkStatus,
  asset: Asset,
  clock: ChainClock,
  sameBoard: readonly Address[],
): BountyStatus {
  const account = toBountyAccount(status.account);
  return {
    bounty: status.bounty,
    mode: account.mode,
    phase: status.phase,
    clock,
    schedule:
      status.mode === "proof"
        ? { kind: "proof", createdSlot: account.createdSlot, expiry: status.expiry }
        : {
            kind: "commit-reveal",
            createdSlot: account.createdSlot,
            commitDeadline: status.deadlines.commitDeadline,
            revealOpens: status.deadlines.revealOpens,
            revealDeadline: status.deadlines.revealDeadline,
          },
    nextPhase: nextPhaseOf(account, status.phase, clock.unixTimestamp),
    commits: status.commits,
    winners: status.winners,
    winnersLen: status.winnersLen,
    maxWinners: status.maxWinners,
    claimed: status.claimed,
    unpaidWinners: status.unpaidWinners,
    openSlots: status.maxWinners - status.winnersLen,
    refunded: status.refunded,
    winnersFinal: status.winnersFinal,
    // A read account is open: closed bounties are not read on devnet.
    accountOpen: true,
    prize: { asset, ...status.prize },
    creatorAction: status.creatorAction,
    warnings: bountyWarnings(account, asset, sameBoard),
    simulated: false,
  };
}

/** An unpaid winner, from `listSubmissions({ winnersOnly: true })`. */
export interface UnpaidWinner {
  readonly seq: number;
  readonly solver: Address;
  readonly claimableNow: boolean;
}

/**
 * The winners list. Commit-reveal: with `unpaid` (one bounty's page) a winner
 * missing from it was paid, since a claim closes the Submission, and its
 * solver is not known. Without it (lists) no solver is read. Proof mode: the
 * wallets of the winner records of this instance (`records`, one bounty's
 * page), each paid as it won; without them the solvers are not known.
 */
export function winnerEntries(
  status: SdkStatus,
  unpaid: readonly UnpaidWinner[] | null,
  records: readonly Address[] | null = null,
): WinnerEntry[] {
  if (status.mode === "proof") {
    const solvers: readonly (Address | null)[] =
      records ?? Array.from({ length: status.winnersLen }, () => null);
    return solvers.map((solver, seq) => ({ seq, solver, paid: true, claimableNow: false }));
  }
  const allPaid = status.unpaidWinners === 0;
  return status.winners.map((seq) => {
    const open = unpaid?.find((w) => w.seq === seq);
    if (open) return { seq, solver: open.solver, paid: false, claimableNow: open.claimableNow };
    return { seq, solver: null, paid: allPaid || unpaid !== null, claimableNow: false };
  });
}

export function toBountyView(
  status: BountyStatus,
  account: SdkBounty,
  winners: readonly WinnerEntry[],
): BountyView {
  return {
    account: toBountyAccount(account),
    asset: status.prize.asset,
    status,
    winners,
    preview: false,
  };
}

function toNextAction(next: SdkNextAction): SolverNextAction {
  return next.kind === "recover-rent" ? { kind: "close-submission", reason: next.reason } : next;
}

function toProofNextAction(next: SdkProofNextAction, scheme: number): SolverNextAction {
  switch (next.kind) {
    case "solve":
      return { kind: "prove", closesAt: next.closesAt, scheme };
    case "recover-rent":
      return { kind: "close-submission", reason: "winner-record" };
    case "nothing":
      return next;
  }
}

function storageOf(kind: string | null): SolutionStorageKind | null {
  if (kind === null) return null;
  return kind === "memory" ? "memory" : "local-storage";
}

/** Inputs of `toSolverStatus`. */
export interface SolverStatusInput {
  readonly bounty: Address;
  readonly solver: Address;
  /** The status read with this solver's Submission or winner record; null when no Bounty is at the address. */
  readonly status: SdkStatus | null;
  /** The solver's Submission, still there when the Bounty is closed; null otherwise. */
  readonly left: SdkSubmission | null;
  /** The solver's winner record, still there when the Bounty is closed; null otherwise. */
  readonly leftRecord?: SdkWinnerRecord | null;
  /** This browser's record of the solver's Submission here. */
  readonly record: SubmissionRecord | null;
  /** This browser stores a solution for this bounty and solver, matching or not. */
  readonly anyStored: boolean;
  readonly sameBoard: readonly Address[];
}

/** The bounty instance a record belongs to; null when it was made before the instance was known. */
function instanceOf(record: SubmissionRecord): number | null {
  return record.createdSlot === 0n ? null : Number(record.createdSlot);
}

/**
 * The solver's status. A Submission this browser recorded and the answer no
 * longer holds is gone: won and paid when its number is in the winners list
 * of the same bounty instance, or a claim sent from this browser landed;
 * otherwise, and whenever the bounty is closed, closed with the result not
 * known. A Submission still there when the bounty is closed did not win: a
 * bounty closes only once every winner is paid, and paying closes the
 * winner's Submission. It missed when it was never revealed, else it is not a
 * winner, and its rent can be recovered. Null when neither the chain nor the
 * record knows a submission.
 */
export function toSolverStatus(input: SolverStatusInput): SolverStatus | null {
  const { status, record } = input;
  const base = {
    bounty: input.bounty,
    solver: input.solver,
    mode: 0,
    winnerRecord: null,
    simulated: false,
  } as const;
  if (status === null && input.left === null && input.leftRecord) {
    // The bounty is closed and this wallet's winner record is left: it won, was paid as it won,
    // and the record's rent can be recovered (15.10).
    const left = input.leftRecord;
    return {
      ...base,
      mode: 1,
      winnerRecord: toWinnerRecordAccount(left),
      submission: null,
      seq: null,
      createdSlot: Number(left.bountyCreatedSlot),
      isWinner: true,
      paid: null,
      outcome: "won-paid",
      nextAction: { kind: "close-submission", reason: "winner-record" },
      solutionStored: false,
      solutionStorage: null,
      warnings: [],
    };
  }
  if (status?.mode === "proof") {
    const own = status.solver;
    return own ? toProofSolverStatus(input.bounty, status, own) : null;
  }
  if (status === null && input.left !== null) {
    const left = input.left;
    const missed = left.state === 1;
    return {
      ...base,
      submission: toSubmissionAccount(left),
      seq: left.seq,
      createdSlot: Number(left.bountyCreatedSlot),
      isWinner: false,
      paid: null,
      outcome: missed ? "missed" : "not-a-winner",
      nextAction: {
        kind: "close-submission",
        reason: missed ? "missed-reveal" : "not-a-winner",
      },
      solutionStored: false,
      solutionStorage: null,
      warnings: [],
    };
  }
  if (status === null) {
    if (record === null) return null;
    const paid = record.paid;
    return {
      ...base,
      submission: null,
      seq: record.seq,
      createdSlot: instanceOf(record),
      isWinner: paid !== null,
      paid,
      outcome: paid !== null ? "won-paid" : "closed-unknown",
      nextAction:
        paid !== null
          ? { kind: "nothing", reason: "paid" }
          : { kind: "nothing", reason: "bounty-closed" },
      solutionStored: false,
      solutionStorage: null,
      warnings: [],
    };
  }
  const solver = status.solver as SdkSolver | undefined;
  if (!solver) return null;
  const account = status.account;
  const submission = solver.submission;
  const sameInstance =
    record !== null && (record.createdSlot === 0n || record.createdSlot === account.createdSlot);
  if (submission === null && sameInstance) {
    const wonByNumber = record.seq !== null && account.winners.includes(record.seq);
    const won = wonByNumber || record.paid !== null;
    return {
      ...base,
      submission: null,
      seq: record.seq,
      createdSlot: instanceOf(record),
      isWinner: won,
      paid: won
        ? {
            amount: record.paid?.amount ?? account.prizePerWinner,
            slot: record.paid?.slot ?? null,
            signature: record.paid?.signature ?? null,
          }
        : null,
      outcome: won ? "won-paid" : "closed-unknown",
      nextAction: won ? { kind: "nothing", reason: "paid" } : toNextAction(solver.nextAction),
      solutionStored: false,
      solutionStorage: null,
      warnings: [],
    };
  }
  const stored = solver.solutionStored === true;
  const storage = stored ? storageOf(solver.solutionStorage) : null;
  const own = solver.belongsToThisInstance;
  const committed = submission?.state === 1;
  return {
    ...base,
    submission: submission === null ? null : toSubmissionAccount(submission),
    seq: solver.seq,
    createdSlot: submission === null ? null : Number(submission.bountyCreatedSlot),
    isWinner: solver.isWinner,
    paid: null,
    outcome: solver.outcome,
    nextAction: toNextAction(solver.nextAction),
    solutionStored: stored,
    solutionStorage: storage,
    warnings: solverWarnings({
      revealDue: own && committed && solver.outcome === "pending",
      stored,
      storage,
      anyStored: input.anyStored,
      commitOpen: status.clock.now < account.commitDeadline,
      committed,
      sameBoardInCommit: input.sameBoard,
    }),
  };
}

/** A proof-mode solver's status: its winner record, and a winner paid as it won (7.5, 15.10). */
function toProofSolverStatus(
  bounty: Address,
  status: SdkStatus,
  own: SdkProofSolver,
): SolverStatus {
  const record = own.winnerRecord;
  const scheme = status.mode === "proof" ? status.scheme : status.account.scheme;
  return {
    bounty,
    solver: own.solver,
    mode: 1,
    submission: null,
    winnerRecord: record === null ? null : toWinnerRecordAccount(record),
    seq: null,
    createdSlot: record === null ? null : Number(record.bountyCreatedSlot),
    isWinner: own.isWinner,
    // Paid in the transaction that won: the prize per winner; its slot and signature are not read.
    paid: own.isWinner
      ? { amount: status.account.prizePerWinner, slot: null, signature: null }
      : null,
    outcome: own.outcome,
    nextAction: toProofNextAction(own.nextAction, scheme),
    solutionStored: false,
    solutionStorage: null,
    warnings: [],
    simulated: false,
  };
}

/** The asset of a token bounty whose mint cannot be read: shown by its address, in base units. */
export function unreadableMint(account: SdkBounty, tokenProgram: Address): TokenAsset {
  return {
    kind: account.asset === 1 ? "spl-token" : "token-2022",
    mint: account.mint,
    tokenProgram,
    symbol: shortAddress(account.mint),
    name: "",
    decimals: 0,
    freezeAuthority: null,
    closeAuthority: null,
    extensions: [],
    wellKnown: false,
    simulated: false,
  };
}
