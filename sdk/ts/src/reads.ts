/**
 * Reads that need no wallet: `getStatus`, `listBounties`, `listSubmissions`,
 * `describeAsset`, and the pruning of stored solutions (spec 7.2, 7.3, 8).
 */

import type { Address } from "@solana/kit";
import {
  type AssetKind,
  addressBytes,
  assetKindOf,
  BOUNTY_OFFSET,
  type BountyAccount,
  decodeBounty,
  decodeSubmission,
  deriveSubmission,
  SUBMISSION_OFFSET,
  type SubmissionAccount,
  tokenProgramOf,
  unwrapAccount,
} from "./accounts.ts";
import {
  type AdmissionMethod,
  admissionFor,
  type BountyPhase,
  belongsToBounty,
  type CreatorAction,
  canStillWin,
  commitReveal,
  isWinner,
  type SolverNextAction,
  type SolverOutcome,
  solverOutcome,
} from "./admission.ts";
import { type AssetDescription, readMint, readSnapshots } from "./assets.ts";
import type { BoxSide } from "./board.ts";
import { bytesEqual } from "./bytes.ts";
import { type ChainTime, readBounty, readClock } from "./chain.ts";
import { decodeClockData } from "./clock.ts";
import { computeCommitment } from "./commitment.ts";
import {
  BOUNTY_DISCRIMINATOR,
  BOUNTY_SIZE,
  CLOCK_SYSVAR_ADDRESS,
  REVEAL_GAP,
  SUBMISSION_DISCRIMINATOR,
  SUBMISSION_SIZE,
} from "./constants.ts";
import { type SdkContext, scope } from "./context.ts";
import { AbortedError, InvalidInputError, NetworkError } from "./errors.ts";
import type { SolutionStoreKind, StoredSolution } from "./stores.ts";
import type { AccountFilter, AccountSnapshot, Commitment } from "./transport.ts";

/** The deadlines of a bounty, in unix seconds (spec 5.2, 5.4). */
export interface Deadlines {
  readonly commitDeadline: number;
  /** `commitDeadline + REVEAL_GAP`. */
  readonly revealOpens: number;
  readonly revealDeadline: number;
}

/** The caller's own submission on one bounty and what to do next (spec 7.2). */
export interface SolverStatus {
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
  readonly nextAction: SolverNextAction;
  /** Whether a stored solution matches the Submission's commitment and `bounty_created_slot`. Null without a Committed submission of this instance. */
  readonly solutionStored: boolean | null;
  /** Which store holds it. */
  readonly solutionStorage: SolutionStoreKind | null;
}

/** A bounty's state as computed for the caller (spec 7.2 "Status computed for the caller"). */
export interface BountyStatus {
  readonly bounty: Address;
  readonly account: BountyAccount;
  readonly assetKind: AssetKind;
  readonly phase: BountyPhase;
  /** The clock the status was computed with, and the commitment it was read at. */
  readonly clock: ChainTime & { readonly commitment: Commitment };
  readonly deadlines: Deadlines;
  readonly commits: number;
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
  /** The caller's, or the given solver's, submission. Absent when no identity is connected and no solver was given. */
  readonly solver?: SolverStatus;
}

function method(bounty: BountyAccount): AdmissionMethod {
  const found = admissionFor(bounty.mode);
  // decodeBounty refuses unknown modes, so this holds.
  return found ?? commitReveal;
}

/** Builds the status of a bounty from what was read. Pure. */
export function computeBountyStatus(
  account: BountyAccount,
  clock: ChainTime,
  commitment: Commitment,
): BountyStatus {
  const admission = method(account);
  return {
    bounty: account.address,
    account,
    assetKind: assetKindOf(account.asset),
    phase: admission.phase(account, clock.now),
    clock: { ...clock, commitment },
    deadlines: {
      commitDeadline: account.commitDeadline,
      revealOpens: account.commitDeadline + REVEAL_GAP,
      revealDeadline: account.revealDeadline,
    },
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
 * own submission and next action. With no identity connected and no `solver`
 * given the submission is left out (a fee payer alone does not make one, spec
 * 7.3). A token bounty also reports its mint's freeze and close authorities.
 *
 * The clock, the Bounty and the Submission come from one `getAccounts` request,
 * so that they describe one moment; the mint is a second request. The status
 * carries the slot of that answer (`contextSlot`).
 *
 * @throws InvalidAccountError when the bounty is absent, malformed, of another
 * version or of a mode this SDK does not handle, or the Submission is malformed.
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
  const read = await readSnapshots(
    ctx.transport,
    submissionAddress === null
      ? [CLOCK_SYSVAR_ADDRESS as Address, bounty]
      : [CLOCK_SYSVAR_ADDRESS as Address, bounty, submissionAddress],
    commitment,
    options.minContextSlot,
  );
  const [clockAccount = null, bountyAccount = null, submissionAccount = null] = read.value;
  const account = unwrapAccount(decodeBounty(bounty, bountyAccount, ctx.program));
  if (clockAccount === null) throw new NetworkError("The clock could not be read.");
  const clockData = decodeClockData(clockAccount.data);
  const clock: ChainTime = { now: Number(clockData.unixTimestamp), slot: clockData.slot };
  let status: BountyStatus = {
    ...computeBountyStatus(account, clock, commitment),
    contextSlot: read.contextSlot,
  };
  let submission: SubmissionAccount | null = null;
  if (submissionAddress !== null) {
    const decoded = decodeSubmission(submissionAddress, submissionAccount, ctx.program);
    if (decoded.ok) submission = decoded.account;
    else if (decoded.error.reason !== "not-found") throw decoded.error;
  }
  if (account.asset !== 0) {
    try {
      status = {
        ...status,
        mint: (await readMint(ctx.transport, account.mint, commitment)).description,
      };
    } catch (error) {
      // A closed or unreadable mint leaves the field null; `describeAsset` says why.
      if (error instanceof AbortedError) throw error;
    }
  }
  if (solver === null) return status;
  const admission = method(account);
  const own = submission !== null && belongsToBounty(account, submission);
  let stored: { entry: StoredSolution; kind: SolutionStoreKind } | null = null;
  if (submission !== null && own && submission.state === 1) {
    try {
      stored = await findStoredSolution(ctx, submission, account.cells.length);
    } catch {
      stored = null;
    }
  }
  return {
    ...status,
    solver: {
      solver,
      submission,
      belongsToThisInstance: own,
      commitment: submission?.commitment ?? null,
      seq: submission?.seq ?? null,
      isWinner: submission !== null && own && isWinner(account, submission.seq),
      outcome: solverOutcome(account, submission, clock.now),
      nextAction: admission.solverAction(account, submission, clock.now),
      solutionStored: submission !== null && own && submission.state === 1 ? stored !== null : null,
      solutionStorage: stored !== null ? stored.kind : null,
    },
  };
}

/** Filters of `listBounties` (spec 7.3). */
export interface BountyFilter {
  readonly phase?: BountyPhase | readonly BountyPhase[];
  readonly boxSide?: BoxSide;
  /** `"SOL"`, `"spl-token"`, `"token-2022"` or a mint address. */
  readonly asset?: "SOL" | "spl-token" | "token-2022" | Address;
  readonly creator?: Address;
  /** Bounties where this address has a Submission. */
  readonly solver?: Address;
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
 * Lists bounties that this SDK can handle, with their status. Accounts that
 * are malformed, of another version or of another mode are left out, as is any
 * lamport-only address (spec 7.2 "Mode-aware", 5.3 "Existence"). Needs no wallet.
 *
 * @throws InvalidInputError for a malformed filter. @throws NetworkError.
 */
export async function listBounties(
  root: SdkContext,
  filter: BountyFilter = {},
  commitment: Commitment = "confirmed",
  signal?: AbortSignal,
): Promise<BountyStatus[]> {
  const ctx = scope(root, signal);
  const phases = filter.phase === undefined ? null : ([] as BountyPhase[]).concat(filter.phase);
  let snapshots: { address: Address; account: AccountSnapshot | null }[];
  if (filter.solver !== undefined) {
    const submissions = await programAccounts(
      ctx,
      [
        ...dataFilters(SUBMISSION_SIZE, SUBMISSION_DISCRIMINATOR),
        { offset: SUBMISSION_OFFSET.solver, bytes: addressBytes(filter.solver) },
      ],
      commitment,
    );
    const bounties = new Set<Address>();
    for (const snapshot of submissions) {
      const decoded = decodeSubmission(snapshot.address, snapshot, ctx.program);
      if (decoded.ok) bounties.add(decoded.account.bounty);
    }
    const addresses = [...bounties];
    const read = await readSnapshots(ctx.transport, addresses, commitment);
    snapshots = addresses.map((address, i) => ({ address, account: read.value[i] ?? null }));
  } else {
    const filters: AccountFilter[] = [
      ...dataFilters(BOUNTY_SIZE, BOUNTY_DISCRIMINATOR),
      { offset: BOUNTY_OFFSET.mode, bytes: Uint8Array.of(0) },
    ];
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
 * Lists the Submissions of a bounty instance. A winner that appears here has
 * not been paid, since a claim closes the Submission (spec 5.3). Malformed
 * accounts and those of an earlier instance are left out.
 *
 * @throws InvalidAccountError when the bounty is unusable. @throws NetworkError.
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
