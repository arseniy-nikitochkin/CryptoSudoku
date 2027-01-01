/**
 * Chain reads shared by the actions. Each wraps a failed read in
 * `NetworkError`, and reads accounts through the one reader of `accounts.ts`.
 */

import type { Address } from "@solana/kit";
import {
  type BountyAccount,
  decodeBounty,
  decodeProofUpload,
  decodeSubmission,
  decodeWinnerRecord,
  deriveSubmission,
  deriveWinnerRecord,
  type ProofUploadAccount,
  type SubmissionAccount,
  unwrapAccount,
  type WinnerRecordAccount,
} from "./accounts.ts";
import { readSnapshot, readSnapshotAt, readSnapshots } from "./assets.ts";
import { decodeClockData } from "./clock.ts";
import { CLOCK_SYSVAR_ADDRESS } from "./constants.ts";
import type { SdkContext } from "./context.ts";
import { AbortedError, InvalidAccountError, NetworkError } from "./errors.ts";
import type { AccountSnapshot, Commitment } from "./transport.ts";

/** The chain's clock at a commitment. */
export interface ChainTime {
  /** `Clock.unix_timestamp`, in seconds. */
  readonly now: number;
  readonly slot: bigint;
}

/**
 * Reads the Clock sysvar at `commitment`. Every phase decision uses this and
 * never the local clock (spec 7.2).
 *
 * @throws NetworkError.
 */
export async function readClock(ctx: SdkContext, commitment: Commitment): Promise<ChainTime> {
  try {
    const { value } = await ctx.transport.getClock(commitment);
    return { now: Number(value.unixTimestamp), slot: value.slot };
  } catch (cause) {
    if (cause instanceof AbortedError) throw cause;
    throw new NetworkError(`Could not read the chain's clock at ${commitment}.`, { cause });
  }
}

/**
 * Reads a Bounty.
 *
 * @param minContextSlot The answer must reflect this slot or a later one.
 * @throws InvalidAccountError when absent, malformed, of another version or mode.
 */
export async function readBounty(
  ctx: SdkContext,
  address: Address,
  commitment: Commitment,
  minContextSlot?: bigint,
): Promise<BountyAccount> {
  return unwrapAccount(
    decodeBounty(
      address,
      await readSnapshot(ctx.transport, address, commitment, minContextSlot),
      ctx.program,
    ),
  );
}

/** A solver's Submission: absent, or decoded. */
export interface SubmissionRead {
  readonly address: Address;
  readonly submission: SubmissionAccount | null;
  /** The slot the answer reflects. */
  readonly contextSlot: bigint;
}

/**
 * Reads the Submission of `solver` on `bounty`. An absent account, including
 * lamports sent to the address, is `null` (spec 5.3 "Existence").
 *
 * @param minContextSlot The answer must reflect this slot or a later one.
 * @throws InvalidAccountError when the account is owned by the program but malformed.
 */
export async function readSubmission(
  ctx: SdkContext,
  bounty: Address,
  solver: Address,
  commitment: Commitment,
  minContextSlot?: bigint,
): Promise<SubmissionRead> {
  const { address } = await deriveSubmission(bounty, solver, ctx.program);
  const { value, contextSlot } = await readSnapshotAt(
    ctx.transport,
    address,
    commitment,
    minContextSlot,
  );
  const result = decodeSubmission(address, value, ctx.program);
  if (result.ok) return { address, submission: result.account, contextSlot };
  if (result.error.reason === "not-found") return { address, submission: null, contextSlot };
  throw result.error;
}

/**
 * Reads the WinnerRecord of `solver` on `bounty`. An absent account, including lamports sent to
 * the address, is `null` (spec 5.3 "Existence").
 *
 * @throws InvalidAccountError when the account is owned by the program but malformed.
 */
export async function readWinnerRecord(
  ctx: SdkContext,
  bounty: Address,
  solver: Address,
  commitment: Commitment,
  minContextSlot?: bigint,
): Promise<WinnerRecordAccount | null> {
  const { address } = await deriveWinnerRecord(bounty, solver, ctx.program);
  const { value } = await readSnapshotAt(ctx.transport, address, commitment, minContextSlot);
  return winnerRecordOrNull(decodeWinnerRecord(address, value, ctx.program));
}

function winnerRecordOrNull(result: ReturnType<typeof decodeWinnerRecord>) {
  if (result.ok) return result.account;
  if (result.error.reason === "not-found") return null;
  throw result.error;
}

/**
 * Reads the ProofUpload at `address`. An absent account, including lamports sent to the address,
 * is `null` (spec 5.3 "Existence").
 *
 * @throws InvalidAccountError when the account is owned by the program but malformed.
 */
export async function readProofUpload(
  ctx: SdkContext,
  address: Address,
  minContextSlot?: bigint,
): Promise<ProofUploadAccount | null> {
  const { value } = await readSnapshotAt(ctx.transport, address, "confirmed", minContextSlot);
  const result = decodeProofUpload(address, value, ctx.program);
  if (result.ok) return result.account;
  if (result.error.reason === "not-found") return null;
  throw result.error;
}

/** The clock, a Bounty and a solver's winner record from one answer. */
export interface ProofRead {
  readonly clock: ChainTime;
  readonly bounty: BountyAccount;
  readonly record: WinnerRecordAccount | null;
  /** The slot the answer reflects. */
  readonly contextSlot: bigint;
  /** The other accounts asked for, in that order. */
  readonly others: readonly (AccountSnapshot | null)[];
}

/**
 * Reads the clock, the Bounty and the solver's winner record in one request, so that they
 * describe one moment (spec 7.5 "solve", step 1).
 *
 * @param others More accounts to read in the same request.
 * @throws InvalidAccountError when the Bounty is absent, malformed, of another version or of a
 * mode this SDK does not know, or the record is malformed. @throws NetworkError.
 */
export async function readProofState(
  ctx: SdkContext,
  bounty: Address,
  solver: Address,
  commitment: Commitment,
  minContextSlot?: bigint,
  others: readonly Address[] = [],
): Promise<ProofRead> {
  const record = await deriveWinnerRecord(bounty, solver, ctx.program);
  const { value, contextSlot } = await readSnapshots(
    ctx.transport,
    [CLOCK_SYSVAR_ADDRESS as Address, bounty, record.address, ...others],
    commitment,
    minContextSlot,
  );
  const [clockAccount = null, bountyAccount = null, recordAccount = null, ...rest] = value;
  const account = unwrapAccount(decodeBounty(bounty, bountyAccount, ctx.program));
  if (clockAccount === null) throw new NetworkError("The clock could not be read.");
  const clock = decodeClockData(clockAccount.data);
  return {
    clock: { now: Number(clock.unixTimestamp), slot: clock.slot },
    bounty: account,
    record: winnerRecordOrNull(decodeWinnerRecord(record.address, recordAccount, ctx.program)),
    contextSlot,
    others: rest,
  };
}

/** Whether an error says an account is absent. */
export function isAbsent(error: unknown): boolean {
  return error instanceof InvalidAccountError && error.reason === "not-found";
}
