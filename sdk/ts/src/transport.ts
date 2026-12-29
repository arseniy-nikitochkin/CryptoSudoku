/**
 * Everything the SDK needs from the network goes through `Transport`, and all
 * waiting goes through `Scheduler` (spec 7.3). Two implementations ship: an
 * RPC one (`createRpcTransport`) and a LiteSVM one (`@sudoku-bounty/sdk/litesvm`).
 * A test can pass its own: a fake that drops, delays and lands transactions and
 * reports block heights, statuses, fees and clock values as it chooses.
 *
 * The SDK never reads the local clock for a decision. Chain time comes from
 * `getClock`; the passing of real time comes from `Scheduler.sleep`.
 *
 * Contract common to every method:
 * - A method rejects when it cannot answer. The SDK treats a rejection as "no
 *   evidence": it never concludes that a transaction did not land, or that a
 *   deadline passed, from a failed read.
 * - Every read method except `sendTransaction` may be called again with the
 *   same arguments. The SDK repeats a rejected read with growing, randomised
 *   pauses, through the `Scheduler`, for up to two minutes (spec 7.2 "Failed
 *   reads"), unless the rejection says a repeat cannot change it. A rejection
 *   is described to the SDK by these optional properties on the error:
 *   `retryable === false` ends the call at once (a malformed request, say);
 *   `retryAfterMs` is the pause the node asked for (`Retry-After`), in
 *   milliseconds. Any other rejection is repeated. `TransportReadError` carries
 *   both. How a transport reports the two cases a fake has to produce:
 *   - A node's `Retry-After`: reject with
 *     `new TransportReadError("rate-limited", "429", { retryAfterMs: 2_000 })`,
 *     or any error with a numeric `retryAfterMs` property. The SDK pauses that
 *     long (at most 60 s) instead of its own schedule, through the `Scheduler`.
 *   - "The node has not reached this slot": either reject (the RPC's -32016, as
 *     `new TransportReadError("behind", ...)` or any other error), or answer
 *     with a `contextSlot` below `options.minContextSlot`. The SDK repeats the
 *     read in both cases; it never uses an answer older than it asked for.
 *   - A refusal a repeat cannot change: reject with
 *     `new TransportReadError("refused", ...)` (or `retryable: false`); the
 *     call ends at once.
 * - Heights, slots and times are `bigint`.
 * - `commitment` is the level the answer must be at: `processed`, `confirmed`
 *   or `finalized`. A transport that cannot tell levels apart (LiteSVM) answers
 *   every level from its current state.
 * - `getAccount` and `getAccounts` answer for the Clock sysvar address
 *   (`CLOCK_SYSVAR_ADDRESS`) like any account: its data is the bincode `Clock`
 *   (slot u64 at 0, unix_timestamp i64 at 32), the same values `getClock`
 *   answers at that commitment. The SDK reads the clock, a Bounty and a
 *   Submission in one `getAccounts` call where a decision rests on all three
 *   (spec 8 "Stored solutions").
 */

import type { Address, Signature, Transaction } from "@solana/kit";
import type { TransactionFailure } from "./errors.ts";

/** How final an answer is. */
export type Commitment = "processed" | "confirmed" | "finalized";

/** An account as read from the chain. */
export interface AccountSnapshot {
  readonly address: Address;
  /** The program that owns it. */
  readonly owner: Address;
  readonly lamports: bigint;
  readonly data: Uint8Array;
  readonly executable: boolean;
}

/** An answer with the slot it was produced at (the RPC's `context.slot`). */
export interface Read<T> {
  readonly value: T;
  /** The slot the answer reflects. A read with `minContextSlot` answers at or after it. */
  readonly contextSlot: bigint;
}

/** Options of an account read. */
export interface ReadOptions {
  readonly commitment: Commitment;
  /**
   * The answer must reflect this slot or a later one. A node that has not
   * reached it rejects (the RPC's -32016) or answers with a lower
   * `contextSlot`; the SDK treats both as "not yet" and repeats the read.
   */
  readonly minContextSlot?: bigint;
  /**
   * Aborts the request: the SDK aborts it when the call is aborted and when the request has had no
   * answer for 30 seconds. Optional to honour: a transport that ignores it is still left behind
   * at once, and its late answer is dropped.
   */
  readonly signal?: AbortSignal;
}

/** The Clock sysvar. */
export interface ClockSnapshot {
  readonly slot: bigint;
  /** `Clock.unix_timestamp`, in seconds. */
  readonly unixTimestamp: bigint;
}

/** A filter of `getProgramAccounts`: data size, or bytes at an offset. All filters must match. */
export type AccountFilter =
  { readonly dataSize: number } | { readonly offset: number; readonly bytes: Uint8Array };

/** A blockhash and the last block height at which a transaction using it can land. */
export interface LatestBlockhash {
  readonly blockhash: string;
  readonly lastValidBlockHeight: bigint;
}

/** The finalized block: its height and the slot it was produced at. */
export interface FinalizedBlock {
  readonly blockHeight: bigint;
  readonly slot: bigint;
}

/** What a signature's status says. */
export interface SignatureStatus {
  /** The slot the transaction landed in. */
  readonly slot: bigint;
  /** How final it is. A status at `confirmed` or `finalized` means the transaction landed. */
  readonly confirmationStatus: Commitment;
  /** The error it landed with, or null for success. */
  readonly err: TransactionFailure | null;
  /** Compute units consumed, when the transport knows them. */
  readonly computeUnitsConsumed?: bigint;
}

/** The answer of `getSignatureStatuses`. */
export interface SignatureStatuses {
  /** The slot the answer reflects (the RPC's `context.slot`). */
  readonly contextSlot: bigint;
  /** One entry per requested signature, in order; null when the node knows none. */
  readonly statuses: readonly (SignatureStatus | null)[];
}

/** Options of `Transport.sendTransaction`. */
export interface SendOptions {
  /** Run the node's preflight simulation. Default true; false for a resend. */
  readonly simulate?: boolean;
  /** The simulation must reflect this slot or a later one. */
  readonly minContextSlot?: bigint;
  /** Aborts the request, as for `ReadOptions.signal`. A send without an answer counts as sent. */
  readonly signal?: AbortSignal;
}

/** Whether the node ran its preflight simulation on a sent transaction. */
export interface SendResult {
  readonly preflight: "passed" | "skipped";
}

/** Why `Transport.sendTransaction` failed. */
export type SendFailureKind =
  /**
   * The node's simulation of the transaction failed: it was not forwarded and
   * cannot land through this node. `failure` says why. A simulation that fails
   * only because the node does not know the blockhash yet (`BlockhashNotFound`)
   * says nothing about the transaction: the SDK resends it instead of ending
   * the call (spec 7.2 "How a call ends").
   */
  | "preflight-failed"
  /** The node refused the transaction for another reason, such as an expired blockhash. It was not forwarded. */
  | "rejected"
  /** The request failed, so whether the node took the transaction is unknown. */
  | "network";

/** Why a read failed, as far as the transport can tell. */
export type ReadFailureReason =
  /** The node's rate limit (HTTP 429). */
  | "rate-limited"
  /** The node has not reached the slot asked for, or is behind or unhealthy. */
  | "behind"
  /** The request failed or the node answered with a server error. */
  | "unavailable"
  /** The node refused the request itself; a repeat changes nothing. */
  | "refused";

/**
 * A rejected read, described for the SDK's repeat logic. A transport may throw
 * any error; this class is the way to say that a repeat is pointless
 * (`retryable: false`) or that the node asked for a pause (`retryAfterMs`).
 */
export class TransportReadError extends Error {
  readonly reason: ReadFailureReason;
  /** False for a refusal that a repeat cannot change. */
  readonly retryable: boolean;
  /** The pause the node asked for, in milliseconds, or null. */
  readonly retryAfterMs: number | null;
  constructor(
    reason: ReadFailureReason,
    message: string,
    options?: { retryAfterMs?: number | null; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "TransportReadError";
    this.reason = reason;
    this.retryable = reason !== "refused";
    this.retryAfterMs = options?.retryAfterMs ?? null;
  }
}

/** Thrown by `Transport.sendTransaction`. */
export class TransportSendError extends Error {
  readonly sendKind: SendFailureKind;
  readonly failure: TransactionFailure | null;
  readonly logs: readonly string[];
  constructor(
    sendKind: SendFailureKind,
    message: string,
    options?: { failure?: TransactionFailure | null; logs?: readonly string[]; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "TransportSendError";
    this.sendKind = sendKind;
    this.failure = options?.failure ?? null;
    this.logs = options?.logs ?? [];
  }
}

/**
 * The network, as the SDK sees it. Implement this to run the SDK against
 * anything: an RPC node, LiteSVM, or a fake.
 */
export interface Transport {
  // Every method may be given an `AbortSignal` (as `signal`, or as the last argument): it aborts
  // when the call is aborted and when the request has had no answer for 30 seconds. The SDK stops
  // waiting at once either way, so a transport that ignores the signal stays valid.

  /**
   * The Clock sysvar at `commitment`. Every phase decision uses it (spec 7.2
   * "Chain time, not local time"): `confirmed` for the schedule and for
   * deciding to sign again, `finalized` for the reveal gate.
   */
  getClock(commitment: Commitment, signal?: AbortSignal): Promise<Read<ClockSnapshot>>;

  /** One account at `options.commitment`, or null when it does not exist. */
  getAccount(address: Address, options: ReadOptions): Promise<Read<AccountSnapshot | null>>;

  /**
   * Several accounts at one commitment, in the order asked; null for a missing one. The SDK
   * never asks a transport for an empty list: it answers that itself (spec 7.2 "Old answers").
   */
  getAccounts(
    addresses: readonly Address[],
    options: ReadOptions,
  ): Promise<Read<readonly (AccountSnapshot | null)[]>>;

  /** The accounts a program owns that match every filter, at `options.commitment`. */
  getProgramAccounts(
    program: Address,
    filters: readonly AccountFilter[],
    options: ReadOptions,
  ): Promise<Read<readonly AccountSnapshot[]>>;

  /** A recent blockhash at `commitment`, with the last block height it is valid at. */
  getLatestBlockhash(commitment: Commitment, signal?: AbortSignal): Promise<LatestBlockhash>;

  /**
   * The finalized block height and the slot of that block. Used with
   * `getSignatureStatuses` to decide that a transaction can no longer land: its
   * `lastValidBlockHeight` is below `blockHeight`, and a status query answered
   * at a `contextSlot` at or after `slot` finds nothing.
   */
  getFinalizedBlock(signal?: AbortSignal): Promise<FinalizedBlock>;

  /**
   * Sends a fully signed transaction once. It must not retry on its own: the
   * SDK resends, and decides when it may sign again.
   *
   * Only the first send of a signed transaction is simulated: it asks for
   * `options.simulate` true (the default); a resend asks for false and the
   * transport skips the node's preflight simulation. The first send also gives
   * `options.minContextSlot`, the highest slot the call has seen: a simulation
   * that ran on an older state says nothing, and a node that has not reached
   * that slot rejects with `kind: "rejected"` (or any error), which the SDK
   * answers by sending again.
   *
   * Resolves when the node accepted it. Rejects with `TransportSendError`.
   * A rejection that says the transaction was already processed (a failure
   * whose raw value is `AlreadyProcessed`) means it landed: the SDK looks up
   * its status and never ends the call with an error for it.
   */
  sendTransaction(
    transaction: Transaction,
    signature: Signature,
    options?: SendOptions,
  ): Promise<SendResult>;

  /**
   * Statuses of signatures, searching the node's transaction history when
   * `searchTransactionHistory` is true. The SDK always asks for the search.
   */
  getSignatureStatuses(
    signatures: readonly Signature[],
    options: {
      readonly searchTransactionHistory: boolean;
      readonly signal?: AbortSignal;
      /**
       * Asked of the retrying wrapper only, never sent to a node (the RPC has no such option): an
       * answer below this slot is repeated like a failed read, within the call's read budget,
       * unless it shows a status at confirmed or finalized. A transport receives the options without it.
       */
      readonly minContextSlot?: bigint;
    },
  ): Promise<SignatureStatuses>;

  /**
   * Recent prioritization fees, in micro-lamports per compute unit, one per
   * recent slot, for transactions that write to all of `accounts`. May be empty.
   */
  getRecentPrioritizationFees(
    accounts: readonly Address[],
    signal?: AbortSignal,
  ): Promise<readonly bigint[]>;

  /** The rent-exempt minimum for an account with `dataSize` bytes of data. */
  getMinimumBalanceForRentExemption(dataSize: number, signal?: AbortSignal): Promise<bigint>;
}

/** All waiting goes through this, so a test runs with no real waiting. */
export interface Scheduler {
  /**
   * Resolves after about `ms` milliseconds, or rejects with the signal's
   * reason as soon as `signal` aborts.
   */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /**
   * Optional. Bounds the wait for one request: resolves after about `ms` milliseconds, or rejects
   * with the signal's reason as soon as `signal` aborts (the SDK aborts it when the request has
   * answered, and ignores the rejection). The SDK calls it once for every request it makes
   * (30 seconds for a read or a send without an answer, 5 seconds for the first send of a
   * transaction), at the moment the request starts. It must not move a simulated clock by itself:
   * a test decides when such a timer fires. A scheduler without it gets real timers.
   */
  timeout?(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Resolves after `ms` of real time, or rejects with the signal's reason when it aborts. */
function realTimeout(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The timer that bounds a request: the scheduler's `timeout` when it has one, else a real timer. */
export function requestTimeout(
  scheduler: Scheduler,
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return scheduler.timeout ? scheduler.timeout(ms, signal) : realTimeout(ms, signal);
}

/** A scheduler on real timers. */
export const realScheduler: Scheduler = {
  sleep(ms, signal) {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  },
};

/** The 75th percentile of recent fees, rounded up; zero when there are none. */
export function percentile75(fees: readonly bigint[]): bigint {
  if (fees.length === 0) return 0n;
  const sorted = [...fees].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.75) - 1);
  return sorted[index] ?? 0n;
}
