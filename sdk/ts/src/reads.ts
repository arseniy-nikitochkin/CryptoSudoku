/**
 * Reads that need no wallet: `getStatus`, `listBounties`, `listSubmissions`,
 * `listWinnerRecords`, `describeAsset`, and the pruning of stored solutions
 * (spec 7.2, 7.3, 7.5, 8).
 */

import type { Address } from "@solana/kit";
import {
  type AssetKind,
  addressBytes,
  assetKindOf,
  BOUNTY_OFFSET,
  type BountyAccount,
  type BountyMode,
  decodeBounty,
  decodeProofUpload,
  decodeSubmission,
  decodeWinnerRecord,
  deriveSubmission,
  PROOF_UPLOAD_OFFSET,
  type ProofUploadAccount,
  requireMode,
  SUBMISSION_OFFSET,
  type SubmissionAccount,
  tokenProgramOf,
  unwrapAccount,
  WINNER_RECORD_OFFSET,
  type WinnerRecordAccount,
} from "./accounts.ts";
import {
  type BountyPhase,
  belongsToBounty,
  type CommitRevealNextAction,
  type CommitRevealPhase,
  type CreatorAction,
  canStillWin,
  commitReveal,
  isWinner,
  type ProofNextAction,
  type ProofPhase,
  type ProofSolverOutcome,
  proofMode,
  type SolverOutcome,
  solverOutcome,
  wonThisInstance,
} from "./admission.ts";
import { type AssetDescription, readMint, readSnapshots } from "./assets.ts";
import type { BoxSide } from "./board.ts";
import { bytesEqual } from "./bytes.ts";
import { type ChainTime, readBounty, readClock, readProofState } from "./chain.ts";
import { decodeClockData } from "./clock.ts";
import { computeCommitment } from "./commitment.ts";
import {
  BOUNTY_DISCRIMINATOR,
  BOUNTY_SIZE,
  CLOCK_SYSVAR_ADDRESS,
  MODE_COMMIT_REVEAL,
  MODE_PROOF,
  PROOF_UPLOAD_DISCRIMINATOR,
  REVEAL_GAP,
  SUBMISSION_DISCRIMINATOR,
  SUBMISSION_SIZE,
  WINNER_RECORD_DISCRIMINATOR,
  WINNER_RECORD_SIZE,
} from "./constants.ts";
import { type SdkContext, scope } from "./context.ts";
import { AbortedError, InvalidInputError, NetworkError } from "./errors.ts";
import { type ProofScheme, proofScheme } from "./provers.ts";
import type { SolutionStoreKind, StoredSolution } from "./stores.ts";
import type { AccountFilter, AccountSnapshot, Commitment } from "./transport.ts";

/** The deadlines of a commit-reveal bounty, in unix seconds (spec 5.2, 5.4). */
export interface Deadlines {
  readonly commitDeadline: number;
  /** `commitDeadline + REVEAL_GAP`. */
  readonly revealOpens: number;
  readonly revealDeadline: number;
}

/** The deadlines of a proof-mode bounty (spec 7.5 "Status"): no commit deadline, no reveal. */
export interface ProofDeadlines {
  readonly commitDeadline: 0;
  readonly revealOpens: null;
  /** The expiry. */
  readonly revealDeadline: number;
}

/** The caller's own submission on one commit-reveal bounty and what to do next (spec 7.2). */
export interface CommitRevealSolverStatus {
  readonly mode: "commit-reveal";
  readonly solver: Address;
  /** The Submission, or null when none exists. Lamports sent to its address do not make one. */
  readonly submission: SubmissionAccount | null;
  /** Whether the Submission belongs to this instance of the bounty (`bounty_created_slot`). */
  readonly belongsToThisInstance: boolean;
  /** The stored commitment of the Submission. */
  readonly commitment: Uint8Array | null;
  readonly seq: number | null;
  readonly isWinner: boolean;
  readonly outcome: SolverOutcome;
  readonly nextAction: CommitRevealNextAction;
  /** Whether a stored solution matches the Submission's commitment and `bounty_created_slot`. Null without a Committed submission of this instance. */
  readonly solutionStored: boolean | null;
  /** Which store holds it. */
  readonly solutionStorage: SolutionStoreKind | null;
}

/**
 * The caller's own side of one proof-mode bounty (spec 7.5 "Status"): the winner record and what
 * to do next. A proof-mode bounty has no Submission, so the fields of one are null.
 */
export interface ProofSolverStatus {
  readonly mode: "proof";
  readonly solver: Address;
  /** The winner record at the address for `(bounty, solver)`, of this instance or an earlier one; null when none exists. */
  readonly winnerRecord: WinnerRecordAccount | null;
  /** Whether the winner record belongs to this instance of the bounty (`bounty_created_slot`). */
  readonly belongsToThisInstance: boolean;
  /** Whether the wallet has won this instance; a proof-mode winner is paid when it wins. */
  readonly isWinner: boolean;
  readonly outcome: ProofSolverOutcome;
  readonly nextAction: ProofNextAction;
  readonly submission: null;
  readonly commitment: null;
  readonly seq: null;
  readonly solutionStored: null;
  readonly solutionStorage: null;
}

/** The caller's own side of one bounty, in either mode; `mode` tells them apart. */
export type SolverStatus = CommitRevealSolverStatus | ProofSolverStatus;

/** What a status says in both modes. */
interface BountyStatusFields {
  readonly bounty: Address;
  readonly account: BountyAccount;
  readonly assetKind: AssetKind;
  /** The clock the status was computed with, and the commitment it was read at. */
  readonly clock: ChainTime & { readonly commitment: Commitment };
  /** Commits so far; `0` in proof mode. */
  readonly commits: number;
  /** The winners' sequence numbers; empty in proof mode, where each winner has a record. */
  readonly winners: readonly number[];
  readonly winnersLen: number;
  readonly maxWinners: number;
  readonly claimed: number;
  /** Winners not yet paid: `winnersLen - claimed`. */
  readonly unpaidWinners: number;
  readonly refunded: boolean;
  readonly winnersFinal: boolean;
  readonly prize: {
    readonly perWinner: bigint;
    readonly total: bigint;
    /** What a refund would return now. */
    readonly refundable: bigint;
  };
  readonly creatorAction: CreatorAction;
  /**
   * The mint of a token bounty with its freeze and close authorities (spec 8 "Warnings"), read by
   * `getStatus`; null for a SOL bounty, in listings, and when the mint cannot be read (closed).
   */
  readonly mint: AssetDescription | null;
  /**
   * The slot of the one answer `getStatus` read the clock, the Bounty and the Submission from
   * (spec 7.2 "Status computed for the caller"). Absent in listings.
   */
  readonly contextSlot?: bigint;
}

/** A commit-reveal bounty's state as computed for the caller (spec 7.2 "Status computed for the caller"). */
export interface CommitRevealBountyStatus extends BountyStatusFields {
  readonly mode: "commit-reveal";
  readonly phase: CommitRevealPhase;
  readonly deadlines: Deadlines;
  /** The caller's, or the given solver's, submission. Absent when no identity is connected and no solver was given. */
  readonly solver?: CommitRevealSolverStatus;
}

/**
 * A proof-mode bounty's state as computed for the caller (spec 7.5 "Status"): phase `open` until
 * the expiry or the last slot, then `settlement` while prizes can be returned, `closed` once all N
 * are won. Its commit deadline is 0, and it has no commits and no list of sequence numbers.
 */
export interface ProofBountyStatus extends BountyStatusFields {
  readonly mode: "proof";
  readonly phase: ProofPhase;
  /** The one scheme the bounty accepts (spec 15.2). */
  readonly scheme: number;
  /** The scheme's entry in this SDK's table; null for a scheme it does not know. */
  readonly schemeInfo: ProofScheme | null;
  /** Unix seconds: proofs are accepted before it (spec 15.10). */
  readonly expiry: number;
  readonly deadlines: ProofDeadlines;
  /** The caller's, or the given solver's, side with its winner record. Absent when no identity is connected and no solver was given. */
  readonly solver?: ProofSolverStatus;
}

/** A bounty's state as computed for the caller, in either mode; `mode` tells them apart. */
export type BountyStatus = CommitRevealBountyStatus | ProofBountyStatus;

/** Builds the status of a bounty from what was read, without the solver's side. Pure. */
export function computeBountyStatus(
  account: BountyAccount,
  clock: ChainTime,
  commitment: Commitment,
): BountyStatus {
  const common = statusFields(account, clock, commitment);
  if (account.mode === MODE_PROOF) {
    return {
      ...common,
      mode: "proof",
      phase: proofMode.phase(account, clock.now),
      scheme: account.scheme,
      schemeInfo: proofScheme(account.scheme),
      expiry: account.revealDeadline,
      deadlines: { commitDeadline: 0, revealOpens: null, revealDeadline: account.revealDeadline },
    };
  }
  return {
    ...common,
    mode: "commit-reveal",
    phase: commitReveal.phase(account, clock.now),
    deadlines: {
      commitDeadline: account.commitDeadline,
      revealOpens: account.commitDeadline + REVEAL_GAP,
      revealDeadline: account.revealDeadline,
    },
  };
}

function statusFields(
  account: BountyAccount,
  clock: ChainTime,
  commitment: Commitment,
): BountyStatusFields {
  // The refund and close follow the same rule in both modes (spec 15.10).
  const admission = account.mode === MODE_PROOF ? proofMode : commitReveal;
  return {
    bounty: account.address,
    account,
    assetKind: assetKindOf(account.asset),
    clock: { ...clock, commitment },
    commits: account.commitCount,
    winners: account.winners,
    winnersLen: account.winnersLen,
    maxWinners: account.maxWinners,
    claimed: account.claimed,
    unpaidWinners: account.winnersLen - account.claimed,
    refunded: account.refunded,
    winnersFinal: admission.winnersFinal(account, clock.now),
    prize: {
      perWinner: account.prizePerWinner,
      total: account.prizePerWinner * BigInt(account.maxWinners),
      refundable: account.refunded
        ? 0n
        : BigInt(account.maxWinners - account.winnersLen) * account.prizePerWinner,
    },
    creatorAction: admission.creatorAction(account, clock.now),
    mint: null,
  };
}

/**
 * Finds the stored solution that matches a Submission: same bounty, solver,
 * commitment and `bounty_created_slot` (spec 8 "Stored solutions"), whose solution has `cells`
 * cells and gives the commitment. An entry where it does not is skipped, as if absent, and the
 * other store is still looked at (spec 7.2 "Solution storage").
 */
export async function findStoredSolution(
  ctx: SdkContext,
  submission: SubmissionAccount,
  cells: number,
): Promise<{ entry: StoredSolution; kind: SolutionStoreKind } | null> {
  const filter = { bounty: submission.bounty, solver: submission.solver };
  const look = async (store: SdkContext["store"]): Promise<StoredSolution | null> => {
    for (const entry of await store.list(filter)) {
      if (
        entry.createdSlot !== submission.bountyCreatedSlot ||
        !bytesEqual(entry.commitment, submission.commitment) ||
        entry.solution.length !== cells
      ) {
        continue;
      }
      const given = await computeCommitment(submission.bounty, submission.solver, entry.solution);
      if (bytesEqual(given, submission.commitment)) return entry;
    }
    return null;
  };
  // A store that cannot be listed does not hide a match in the other one: a solution kept in
  // memory because the directory is broken must stay revealable. The error is thrown only when
  // no store has a match.
  let failure: { error: unknown } | null = null;
  for (const [store, kind] of [
    [ctx.store, ctx.store.kind],
    [ctx.memoryStore, "memory" as const],
  ] as const) {
    try {
      const entry = await look(store);
      if (entry) return { entry, kind };
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
  return null;
}

/** Options of `getStatus`. */
export interface GetStatusOptions {
  /** Whose submission to include; default the connected identity's. */
  readonly solver?: Address;
  /** The commitment to read at; default `confirmed`. */
  readonly commitment?: Commitment;
  /** The answer must reflect this slot or a later one (spec 7.2 "Old answers"). */
  readonly minContextSlot?: bigint;
  /** Stops the repeating of failed reads. */
  readonly signal?: AbortSignal;
}

/**
 * The status of a bounty: phase, deadlines, commits, winners, and the caller's
 * own submission and next action; in proof mode the scheme, the expiry and the
 * caller's winner record (spec 7.5 "Status"). With no identity connected and no
 * `solver` given the caller's side is left out (a fee payer alone does not make
 * one, spec 7.3). A token bounty also reports its mint's freeze and close
 * authorities.
 *
 * The clock, the Bounty and the Submission come from one `getAccounts` request,
 * so that they describe one moment; the mint is a second request. The status
 * carries the slot of that answer (`contextSlot`). In proof mode the clock, the
 * Bounty and the winner record come from one answer, a second request at or
 * after the slot of the first.
 *
 * @throws InvalidAccountError when the bounty is absent, malformed, of another
 * version or of a mode this SDK does not handle, or the Submission or the
 * winner record is malformed.
 * @throws NetworkError after failed reads were repeated for the read timeout.
 */
export async function getStatus(
  root: SdkContext,
  bounty: Address,
  options: GetStatusOptions = {},
): Promise<BountyStatus> {
  const ctx = scope(root, options.signal);
  const commitment = options.commitment ?? "confirmed";
  const solver = options.solver ?? ctx.identityAddress();
  const submissionAddress =
    solver === null ? null : (await deriveSubmission(bounty, solver, ctx.program)).address;
  let floor = options.minContextSlot;
  for (let round = 0; ; round++) {
    const read = await readSnapshots(
      ctx.transport,
      submissionAddress === null
        ? [CLOCK_SYSVAR_ADDRESS as Address, bounty]
        : [CLOCK_SYSVAR_ADDRESS as Address, bounty, submissionAddress],
      commitment,
      floor,
    );
    const [clockAccount = null, bountyAccount = null, submissionAccount = null] = read.value;
    const account = unwrapAccount(decodeBounty(bounty, bountyAccount, ctx.program));
    if (clockAccount === null) throw new NetworkError("The clock could not be read.");
    const clockData = decodeClockData(clockAccount.data);
    const clock: ChainTime = { now: Number(clockData.unixTimestamp), slot: clockData.slot };
    if (account.mode === MODE_COMMIT_REVEAL) {
      return commitRevealStatus(ctx, account, clock, commitment, read.contextSlot, {
        solver,
        submissionAddress,
        submissionAccount,
      });
    }
    if (solver === null) {
      return withMint(ctx, proofStatus(account, clock, commitment, read.contextSlot, null));
    }
    // Proof mode: the clock, the Bounty and the caller's winner record of one answer (spec 7.5).
    const proof = await readProofState(ctx, bounty, solver, commitment, read.contextSlot);
    if (proof.bounty.mode === MODE_PROOF) {
      return withMint(
        ctx,
        proofStatus(proof.bounty, proof.clock, commitment, proof.contextSlot, {
          solver,
          record: proof.record,
        }),
      );
    }
    // The bounty was closed and created again in the other mode between the two answers.
    if (round >= 2) {
      throw new NetworkError(`The bounty at ${bounty} changed its mode while it was read.`);
    }
    floor = proof.contextSlot;
  }
}

/** The status of a token bounty with its mint read (a second request); a closed mint leaves it null. */
async function withMint<T extends BountyStatus>(ctx: SdkContext, status: T): Promise<T> {
  if (status.account.asset === 0) return status;
  try {
    return {
      ...status,
      mint: (await readMint(ctx.transport, status.account.mint, status.clock.commitment))
        .description,
    };
  } catch (error) {
    // A closed or unreadable mint leaves the field null; `describeAsset` says why.
    if (error instanceof AbortedError) throw error;
    return status;
  }
}

async function commitRevealStatus(
  ctx: SdkContext,
  account: BountyAccount,
  clock: ChainTime,
  commitment: Commitment,
  contextSlot: bigint,
  own: {
    solver: Address | null;
    submissionAddress: Address | null;
    submissionAccount: AccountSnapshot | null;
  },
): Promise<CommitRevealBountyStatus> {
  const computed = computeBountyStatus(account, clock, commitment);
  if (computed.mode !== "commit-reveal") throw new Error("unreachable: mode 0 status");
  let status: CommitRevealBountyStatus = { ...computed, contextSlot };
  let submission: SubmissionAccount | null = null;
  if (own.submissionAddress !== null) {
    const decoded = decodeSubmission(own.submissionAddress, own.submissionAccount, ctx.program);
    if (decoded.ok) submission = decoded.account;
    else if (decoded.error.reason !== "not-found") throw decoded.error;
  }
  status = await withMint(ctx, status);
  const solver = own.solver;
  if (solver === null) return status;
  const isOwn = submission !== null && belongsToBounty(account, submission);
  let stored: { entry: StoredSolution; kind: SolutionStoreKind } | null = null;
  if (submission !== null && isOwn && submission.state === 1) {
    try {
      stored = await findStoredSolution(ctx, submission, account.cells.length);
    } catch {
      stored = null;
    }
  }
  return {
    ...status,
    solver: {
      mode: "commit-reveal",
      solver,
      submission,
      belongsToThisInstance: isOwn,
      commitment: submission?.commitment ?? null,
      seq: submission?.seq ?? null,
      isWinner: submission !== null && isOwn && isWinner(account, submission.seq),
      outcome: solverOutcome(account, submission, clock.now),
      nextAction: commitReveal.solverAction(account, submission, clock.now),
      solutionStored:
        submission !== null && isOwn && submission.state === 1 ? stored !== null : null,
      solutionStorage: stored !== null ? stored.kind : null,
    },
  };
}

/** The status of a proof-mode bounty, with the solver's side when one is given. Pure. */
function proofStatus(
  account: BountyAccount,
  clock: ChainTime,
  commitment: Commitment,
  contextSlot: bigint,
  own: { solver: Address; record: WinnerRecordAccount | null } | null,
): ProofBountyStatus {
  const computed = computeBountyStatus(account, clock, commitment);
  if (computed.mode !== "proof") throw new Error("unreachable: mode 1 status");
  const status: ProofBountyStatus = { ...computed, contextSlot };
  if (own === null) return status;
  const won = wonThisInstance(account, own.record);
  return {
    ...status,
    solver: {
      mode: "proof",
      solver: own.solver,
      winnerRecord: own.record,
      belongsToThisInstance: won,
      isWinner: won,
      outcome: won ? "won-paid" : "none",
      nextAction: proofMode.solverAction(account, own.record, clock.now),
      submission: null,
      commitment: null,
      seq: null,
      solutionStored: null,
      solutionStorage: null,
    },
  };
}

/** Filters of `listBounties` (spec 7.3, 7.5 "Listings"). */
export interface BountyFilter {
  /**
   * Phases of either mode: `commit`, `gap` and `reveal` are commit-reveal phases, `open` a
   * proof-mode one, and `settlement` and `closed` match both.
   */
  readonly phase?: BountyPhase | readonly BountyPhase[];
  readonly boxSide?: BoxSide;
  /** `"SOL"`, `"spl-token"`, `"token-2022"` or a mint address. */
  readonly asset?: "SOL" | "spl-token" | "token-2022" | Address;
  readonly creator?: Address;
  /** Bounties where this address has a Submission (commit-reveal) or a winner record (proof mode). */
  readonly solver?: Address;
  /** Only bounties of this mode; both when absent. */
  readonly mode?: BountyMode;
}

function dataFilters(size: number, discriminator: number): AccountFilter[] {
  return [{ dataSize: size }, { offset: 0, bytes: Uint8Array.of(discriminator) }];
}

async function programAccounts(ctx: SdkContext, filters: AccountFilter[], commitment: Commitment) {
  try {
    return (await ctx.transport.getProgramAccounts(ctx.program, filters, { commitment })).value;
  } catch (cause) {
    if (cause instanceof AbortedError) throw cause;
    throw new NetworkError("Could not list the program's accounts.", { cause });
  }
}

/**
 * Lists bounties of both modes that this SDK can handle, with their status, or of one mode with
 * `mode` (spec 7.5 "Listings"). A proof-mode bounty is listed whether or not a prover for its
 * scheme is registered. Accounts that are malformed, of another version or of a mode this SDK does
 * not know are left out, as is any lamport-only address (spec 7.2 "Mode-aware", 5.3 "Existence").
 * Needs no wallet.
 *
 * @throws InvalidInputError for a malformed filter. @throws NetworkError.
 */
export async function listBounties(
  root: SdkContext,
  filter: BountyFilter = {},
  commitment: Commitment = "confirmed",
  signal?: AbortSignal,
): Promise<BountyStatus[]> {
  if (filter.mode !== undefined && filter.mode !== "commit-reveal" && filter.mode !== "proof") {
    throw new InvalidInputError("mode", 'mode must be "commit-reveal" or "proof".');
  }
  const ctx = scope(root, signal);
  const phases = filter.phase === undefined ? null : ([] as BountyPhase[]).concat(filter.phase);
  const commitRevealToo = filter.mode !== "proof";
  const proofToo = filter.mode !== "commit-reveal";
  let snapshots: { address: Address; account: AccountSnapshot | null }[];
  if (filter.solver !== undefined) {
    const bounties = new Set<Address>();
    if (commitRevealToo) {
      const submissions = await programAccounts(
        ctx,
        [
          ...dataFilters(SUBMISSION_SIZE, SUBMISSION_DISCRIMINATOR),
          { offset: SUBMISSION_OFFSET.solver, bytes: addressBytes(filter.solver) },
        ],
        commitment,
      );
      for (const snapshot of submissions) {
        const decoded = decodeSubmission(snapshot.address, snapshot, ctx.program);
        if (decoded.ok) bounties.add(decoded.account.bounty);
      }
    }
    if (proofToo) {
      const records = await programAccounts(
        ctx,
        [
          ...dataFilters(WINNER_RECORD_SIZE, WINNER_RECORD_DISCRIMINATOR),
          { offset: WINNER_RECORD_OFFSET.solver, bytes: addressBytes(filter.solver) },
        ],
        commitment,
      );
      for (const snapshot of records) {
        const decoded = decodeWinnerRecord(snapshot.address, snapshot, ctx.program);
        if (decoded.ok) bounties.add(decoded.account.bounty);
      }
    }
    const addresses = [...bounties];
    const read = await readSnapshots(ctx.transport, addresses, commitment);
    snapshots = addresses.map((address, i) => ({ address, account: read.value[i] ?? null }));
  } else {
    const filters: AccountFilter[] = dataFilters(BOUNTY_SIZE, BOUNTY_DISCRIMINATOR);
    if (filter.mode !== undefined) {
      filters.push({
        offset: BOUNTY_OFFSET.mode,
        bytes: Uint8Array.of(filter.mode === "proof" ? MODE_PROOF : MODE_COMMIT_REVEAL),
      });
    }
    if (filter.creator !== undefined) {
      filters.push({ offset: BOUNTY_OFFSET.creator, bytes: addressBytes(filter.creator) });
    }
    snapshots = (await programAccounts(ctx, filters, commitment)).map((account) => ({
      address: account.address,
      account,
    }));
  }
  if (snapshots.length === 0) return [];
  const clock = await readClock(ctx, commitment);
  const out: BountyStatus[] = [];
  for (const { address, account } of snapshots) {
    const decoded = decodeBounty(address, account, ctx.program);
    if (!decoded.ok) continue;
    const bounty = decoded.account;
    if (filter.creator !== undefined && bounty.creator !== filter.creator) continue;
    if (filter.boxSide !== undefined && bounty.boxSide !== filter.boxSide) continue;
    if (filter.asset !== undefined) {
      const kind = assetKindOf(bounty.asset);
      const wanted = filter.asset === "SOL" ? "sol" : filter.asset;
      if (wanted !== kind && wanted !== bounty.mint) continue;
    }
    const status = computeBountyStatus(bounty, clock, commitment);
    if (filter.mode !== undefined && status.mode !== filter.mode) continue;
    if (phases !== null && !phases.includes(status.phase)) continue;
    out.push(status);
  }
  return out;
}

/** One submission of a bounty. */
export interface SubmissionListing {
  readonly submission: SubmissionAccount;
  readonly belongsToThisInstance: boolean;
  readonly isWinner: boolean;
  /** A claim would be accepted now: the prize is open (`seq < N` or past the reveal deadline). */
  readonly claimableNow: boolean;
  /** A verified winner whose prize has not been paid: the Submission closes on claim. */
  readonly unpaidWinner: boolean;
}

/**
 * Lists the Submissions of a commit-reveal bounty instance. A winner that appears here has
 * not been paid, since a claim closes the Submission (spec 5.3). Malformed
 * accounts and those of an earlier instance are left out. A proof-mode bounty
 * has no Submissions: its winners are listed by `listWinnerRecords`.
 *
 * @throws InvalidAccountError when the bounty is unusable, or in proof mode ("unsupported-mode").
 * @throws NetworkError.
 */
export async function listSubmissions(
  root: SdkContext,
  input: { bounty: Address; winnersOnly?: boolean },
  commitment: Commitment = "confirmed",
  signal?: AbortSignal,
): Promise<SubmissionListing[]> {
  if (!input || typeof input.bounty !== "string") {
    throw new InvalidInputError("bounty", "bounty must be an address.");
  }
  const ctx = scope(root, signal);
  const account = await readBounty(ctx, input.bounty, commitment);
  requireMode(account, MODE_COMMIT_REVEAL, "listSubmissions");
  const clock = await readClock(ctx, commitment);
  const snapshots = await programAccounts(
    ctx,
    [
      ...dataFilters(SUBMISSION_SIZE, SUBMISSION_DISCRIMINATOR),
      { offset: SUBMISSION_OFFSET.bounty, bytes: addressBytes(input.bounty) },
    ],
    commitment,
  );
  const out: SubmissionListing[] = [];
  for (const snapshot of snapshots) {
    const decoded = decodeSubmission(snapshot.address, snapshot, ctx.program);
    if (!decoded.ok) continue;
    const submission = decoded.account;
    if (!belongsToBounty(account, submission)) continue;
    const winner = submission.state === 2 && isWinner(account, submission.seq);
    if (input.winnersOnly && !winner) continue;
    out.push({
      submission,
      belongsToThisInstance: true,
      isWinner: winner,
      claimableNow:
        winner && (submission.seq < account.maxWinners || clock.now >= account.revealDeadline),
      unpaidWinner: winner,
    });
  }
  return out.sort((a, b) => a.submission.seq - b.submission.seq);
}

/** One winner record (spec 7.5 "Winner records"). */
export interface WinnerRecordListing {
  readonly record: WinnerRecordAccount;
  /**
   * Whether `close_winner_record` would return its rent now: no Bounty exists at its address, or
   * the one there is another instance (spec 15.10).
   */
  readonly recoverable: boolean;
}

/**
 * Finds winner records (spec 7.5 "Winner records"). By `bounty`: the winners of that proof-mode
 * bounty's instance, none of them recoverable. By `solver`: the records whose rent can be
 * recovered, those whose bounty instance no longer exists. Malformed accounts are left out, and
 * so is a record whose address holds a Bounty this SDK cannot read.
 *
 * @throws InvalidInputError unless exactly one of `bounty` and `solver` is given.
 * @throws InvalidAccountError when the bounty is unusable, or in commit-reveal ("unsupported-mode").
 * @throws NetworkError.
 */
export async function listWinnerRecords(
  root: SdkContext,
  input: { readonly bounty: Address } | { readonly solver: Address },
  commitment: Commitment = "confirmed",
  signal?: AbortSignal,
): Promise<WinnerRecordListing[]> {
  const given = (input ?? {}) as { bounty?: unknown; solver?: unknown };
  const byBounty = typeof given.bounty === "string";
  const bySolver = typeof given.solver === "string";
  if (byBounty === bySolver) {
    throw new InvalidInputError("input", "Give exactly one of bounty and solver.");
  }
  const ctx = scope(root, signal);
  const recordFilters = dataFilters(WINNER_RECORD_SIZE, WINNER_RECORD_DISCRIMINATOR);
  if (byBounty) {
    const address = given.bounty as Address;
    const account = await readBounty(ctx, address, commitment);
    requireMode(account, MODE_PROOF, "listWinnerRecords");
    const snapshots = await programAccounts(
      ctx,
      [...recordFilters, { offset: WINNER_RECORD_OFFSET.bounty, bytes: addressBytes(address) }],
      commitment,
    );
    const out: WinnerRecordListing[] = [];
    for (const snapshot of snapshots) {
      const decoded = decodeWinnerRecord(snapshot.address, snapshot, ctx.program);
      if (!decoded.ok || !wonThisInstance(account, decoded.account)) continue;
      out.push({ record: decoded.account, recoverable: false });
    }
    return out;
  }
  const solver = given.solver as Address;
  const snapshots = await programAccounts(
    ctx,
    [...recordFilters, { offset: WINNER_RECORD_OFFSET.solver, bytes: addressBytes(solver) }],
    commitment,
  );
  const records: WinnerRecordAccount[] = [];
  for (const snapshot of snapshots) {
    const decoded = decodeWinnerRecord(snapshot.address, snapshot, ctx.program);
    if (decoded.ok) records.push(decoded.account);
  }
  if (records.length === 0) return [];
  const addresses = [...new Set(records.map((record) => record.bounty))];
  const read = await readSnapshots(ctx.transport, addresses, commitment);
  const bounties = new Map(addresses.map((address, i) => [address, read.value[i] ?? null]));
  const out: WinnerRecordListing[] = [];
  for (const record of records) {
    const decoded = decodeBounty(record.bounty, bounties.get(record.bounty) ?? null, ctx.program);
    const recoverable = decoded.ok
      ? !wonThisInstance(decoded.account, record)
      : decoded.error.reason === "not-found";
    if (recoverable) out.push({ record, recoverable });
  }
  return out;
}

/**
 * The proof uploads of a solver, on every bounty (spec 7.5 "Winner records"): those a `solve` is
 * writing now, and forgotten ones, whose rent `recoverRent` returns. Malformed accounts are left
 * out.
 *
 * @throws NetworkError.
 */
export async function listProofUploads(
  root: SdkContext,
  input: { readonly solver: Address },
  commitment: Commitment = "confirmed",
  signal?: AbortSignal,
): Promise<ProofUploadAccount[]> {
  if (!input || typeof input.solver !== "string") {
    throw new InvalidInputError("solver", "solver must be an address.");
  }
  const snapshots = await programAccounts(
    scope(root, signal),
    // No filter by size: it is the proof's.
    [
      { offset: 0, bytes: Uint8Array.of(PROOF_UPLOAD_DISCRIMINATOR) },
      { offset: PROOF_UPLOAD_OFFSET.solver, bytes: addressBytes(input.solver) },
    ],
    commitment,
  );
  const out: ProofUploadAccount[] = [];
  for (const snapshot of snapshots) {
    const decoded = decodeProofUpload(snapshot.address, snapshot, root.program);
    if (!decoded.ok) continue;
    const { proof: _bytes, ...upload } = decoded.account;
    out.push(upload);
  }
  return out;
}

/**
 * Reads a mint and describes it (spec 5.6, 8): token program, decimals, freeze
 * authority, close authority and rejected extensions.
 *
 * @throws UnsupportedMintError when the account is not a readable mint.
 * @throws NetworkError.
 */
export async function describeAsset(
  root: SdkContext,
  mint: Address,
  commitment: Commitment = "confirmed",
  signal?: AbortSignal,
): Promise<AssetDescription> {
  const ctx = scope(root, signal);
  return (await readMint(ctx.transport, mint, commitment)).description;
}

/** The token program of a token asset kind. */
export function tokenProgramFor(kind: "spl-token" | "token-2022"): Address {
  return tokenProgramOf(kind === "spl-token" ? 1 : 2);
}

/** Why an entry was or was not pruned. */
export interface PruneResult {
  readonly deleted: readonly StoredSolution[];
  readonly kept: readonly StoredSolution[];
}

/**
 * Deletes stored solutions that spec 8 ("Stored solutions") allows deleting.
 * For each entry the clock, the Bounty and the solver's Submission are read
 * together, in one `getAccounts` request at finalized commitment that must be
 * answered at or after the entry's `created_slot` (separate reads can come
 * from nodes that lag each other, and a finalized answer from before the
 * bounty's creation shows no Bounty). Without such an answer the entry is kept.
 * An entry is deleted when one of these holds on that answer:
 * - no Bounty exists at its address, or its `created_slot` differs from the entry's;
 * - the Bounty's `refunded` is set;
 * - the finalized clock is at or after `reveal_deadline`;
 * - the finalized clock is at or after `commit_deadline` and the solver's
 *   Submission is not `Committed` with the entry's commitment and slot.
 *
 * An entry with a commit pending is kept, and so is one whose Bounty is
 * malformed or of another version.
 *
 * A read that still fails after the repeats ends the call; that entry and the
 * ones after it are kept. One store must hold the solutions of one cluster only: a bounty of
 * another cluster does not exist on the one the client is connected to, so its entries would be
 * deleted. @throws NetworkError @throws AbortedError.
 */
export async function pruneSolutions(
  root: SdkContext,
  filter: { bounty?: Address; solver?: Address } = {},
  options: { signal?: AbortSignal } = {},
): Promise<PruneResult> {
  const ctx = scope(root, options.signal);
  const entries = await ctx.store.list(filter);
  const deleted: StoredSolution[] = [];
  const kept: StoredSolution[] = [];
  for (const entry of entries) {
    let remove = false;
    if (entry.pending.length === 0) {
      remove = await mayDelete(ctx, entry);
    }
    if (remove) {
      await ctx.store.delete(entry);
      deleted.push(entry);
    } else {
      kept.push(entry);
    }
  }
  return { deleted, kept };
}

async function mayDelete(ctx: SdkContext, entry: StoredSolution): Promise<boolean> {
  const submission = await deriveSubmission(entry.bounty, entry.solver, ctx.program);
  const { value } = await readSnapshots(
    ctx.transport,
    [CLOCK_SYSVAR_ADDRESS as Address, entry.bounty, submission.address],
    "finalized",
    entry.createdSlot,
  );
  const [clockAccount = null, bountyAccount = null, submissionAccount = null] = value;
  if (clockAccount === null) throw new NetworkError("The clock could not be read.");
  const now = Number(decodeClockData(clockAccount.data).unixTimestamp);
  const decoded = decodeBounty(entry.bounty, bountyAccount, ctx.program);
  if (!decoded.ok) return decoded.error.reason === "not-found";
  const bounty = decoded.account;
  if (bounty.createdSlot !== entry.createdSlot) return true;
  if (bounty.refunded) return true;
  if (now >= bounty.revealDeadline) return true;
  if (now < bounty.commitDeadline) return false;
  const read = decodeSubmission(submission.address, submissionAccount, ctx.program);
  if (!read.ok) return read.error.reason === "not-found";
  const held = read.account;
  return !(
    held.state === 1 &&
    held.bountyCreatedSlot === entry.createdSlot &&
    bytesEqual(held.commitment, entry.commitment)
  );
}

export { canStillWin };
