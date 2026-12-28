/**
 * Chain reads shared by the actions. Each wraps a failed read in
 * `NetworkError`, and reads accounts through the one reader of `accounts.ts`.
 */

import type { Address } from "@solana/kit";
import {
  type BountyAccount,
  decodeBounty,
  decodeSubmission,
  deriveSubmission,
  type SubmissionAccount,
  unwrapAccount,
} from "./accounts.ts";
import { readSnapshot, readSnapshotAt } from "./assets.ts";
import type { SdkContext } from "./context.ts";
import { AbortedError, InvalidAccountError, NetworkError } from "./errors.ts";
import type { Commitment } from "./transport.ts";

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

/** Whether an error says an account is absent. */
export function isAbsent(error: unknown): boolean {
  return error instanceof InvalidAccountError && error.reason === "not-found";
}
