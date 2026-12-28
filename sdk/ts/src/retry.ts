/**
 * Repeating failed reads and refusing old answers (spec 7.2 "Failed reads",
 * "Old answers"). Every read of every action goes through a `Transport`
 * wrapped here, so both rules live in one place.
 *
 * - A read that fails is repeated with growing pauses (500 ms, doubling, at
 *   most 10 s), each lengthened by a random share and never shorter than the
 *   one before, or after the pause the node asked for (`retryAfterMs`, a
 *   `Retry-After` header; at most 60 s).
 * - "The node has not reached this slot" is a failure too: an account read
 *   whose answer has a lower `contextSlot` than it asked for is repeated.
 * - Within a call, every account read (and the clock) asks for an answer at or
 *   after the highest slot the call has seen at that commitment or a stronger
 *   one (`Marks`): a finalized slot binds confirmed reads, a confirmed one
 *   does not bind finalized reads. An older answer counts as a failed read.
 * - The repeating ends after `timeoutMs` of pauses (two minutes by default;
 *   `commit` and `reveal` give the time left until their deadline, or
 *   `Infinity`). Time is counted as the sum of the pauses asked of the
 *   `Scheduler`, never from the local clock.
 * - A rejection that says a repeat cannot change it (`retryable === false`, a
 *   malformed-request code, an HTTP 400-class status) ends the read at once.
 * - Pauses go through the `Scheduler` and stop when the signal aborts, with
 *   `AbortedError`.
 * - `sendTransaction` is never wrapped: signing and sending are not repeated here.
 */

import { AbortedError } from "./errors.ts";
import type { Commitment, ReadOptions, Scheduler, Transport } from "./transport.ts";

/** Default limit of the repeating of one read, in milliseconds. */
export const DEFAULT_READ_TIMEOUT_MS = 120_000;

const FIRST_PAUSE_MS = 500;
/** The longest pause of the growing schedule (spec 7.2 "Failed reads"). */
export const MAX_PAUSE_MS = 10_000;
const MAX_ASKED_PAUSE_MS = 60_000;

/** The highest slots a call has seen, by commitment (spec 7.2 "Old answers"). */
export interface Marks {
  confirmed: bigint;
  finalized: bigint;
}

/** Fresh marks: nothing seen yet. */
export function createMarks(): Marks {
  return { confirmed: 0n, finalized: 0n };
}

/** The slot an answer at `commitment` must reach: the highest seen at that commitment or a stronger one. */
export function floorOf(marks: Marks, commitment: Commitment): bigint {
  if (commitment === "finalized") return marks.finalized;
  const { confirmed, finalized } = marks;
  if (confirmed < finalized) return finalized;
  return confirmed;
}

/** Records an answer's slot. */
export function noteSlot(marks: Marks, commitment: Commitment, slot: bigint): void {
  if (commitment === "finalized") {
    if (slot > marks.finalized) marks.finalized = slot;
  } else if (slot > marks.confirmed) {
    marks.confirmed = slot;
  }
}

/** What the SDK repeats reads with. */
export interface RetryPolicy {
  readonly scheduler: Scheduler;
  readonly signal?: AbortSignal | undefined;
  /** Milliseconds of pauses before giving up; `Infinity` for never. */
  readonly timeoutMs: number;
  /** The slots this call has seen; a read older than them is repeated. */
  readonly marks?: Marks | undefined;
}

/** An answer older than the slot the read asked for: a repeat may bring a newer one. */
export class NotYetReachedError extends Error {
  readonly retryable = true;
  readonly retryAfterMs = null;
  constructor(wanted: bigint, answered: bigint) {
    super(`The node answered at slot ${answered}, before the slot ${wanted} the read asked for.`);
    this.name = "NotYetReachedError";
  }
}

/** JSON-RPC codes for a request the node cannot accept as written: a repeat changes nothing. */
const REFUSED_RPC_CODES: ReadonlySet<number> = new Set([-32700, -32600, -32601, -32602]);
/** HTTP statuses that refuse the request itself. */
const REFUSED_HTTP_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404, 405]);

function header(headers: unknown, name: string): string | null {
  if (headers === null || typeof headers !== "object") return null;
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === "function") {
    const value = (getter as (key: string) => unknown).call(headers, name);
    return typeof value === "string" ? value : null;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name && typeof value === "string") return value;
  }
  return null;
}

/**
 * Whether a rejected read can be repeated, and the pause the node asked for.
 * A rejection is read for `retryable`, `retryAfterMs` (milliseconds),
 * `retryAfter` (seconds), a `Retry-After` header in `headers`, a JSON-RPC
 * `code` (or `context.__code`) and an HTTP `status` or `statusCode`.
 */
export function describeReadFailure(error: unknown): {
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;
} {
  const candidate = error as
    | {
        retryable?: unknown;
        retryAfterMs?: unknown;
        retryAfter?: unknown;
        headers?: unknown;
        code?: unknown;
        status?: unknown;
        statusCode?: unknown;
        context?: { __code?: unknown; statusCode?: unknown; headers?: unknown } | undefined;
      }
    | null
    | undefined;
  const code = candidate?.context?.__code ?? candidate?.code;
  const status = candidate?.statusCode ?? candidate?.status ?? candidate?.context?.statusCode;
  const retryable =
    candidate?.retryable !== false &&
    !(typeof code === "number" && REFUSED_RPC_CODES.has(code)) &&
    !(typeof status === "number" && REFUSED_HTTP_STATUSES.has(status));
  let asked: number | null = null;
  if (typeof candidate?.retryAfterMs === "number") asked = candidate.retryAfterMs;
  else if (typeof candidate?.retryAfter === "number") asked = candidate.retryAfter * 1_000;
  else {
    const value = header(candidate?.headers ?? candidate?.context?.headers, "retry-after");
    const seconds = value === null ? Number.NaN : Number(value);
    if (Number.isFinite(seconds)) asked = seconds * 1_000;
  }
  const retryAfterMs =
    asked !== null && Number.isFinite(asked) && asked >= 0
      ? Math.min(asked, MAX_ASKED_PAUSE_MS)
      : null;
  return { retryable, retryAfterMs };
}

/**
 * The pause after the `failures`th failure: growing, never shorter than the
 * one before, at most `MAX_PAUSE_MS`, with a random share on top. A node's own
 * request wins.
 */
function pauseFor(failures: number, asked: number | null, previous: number): number {
  if (asked !== null) return asked;
  const ceiling = Math.min(MAX_PAUSE_MS, FIRST_PAUSE_MS * 2 ** Math.min(failures, 10));
  return Math.min(
    MAX_PAUSE_MS,
    Math.max(previous, Math.round(ceiling * (1 + Math.random() * 0.5))),
  );
}

/**
 * Runs `action`, repeating it while it fails and the policy allows.
 *
 * @throws The last error once the pauses add up past `timeoutMs`, or at once for
 * a refusal that says `retryable === false`; `AbortedError` when the signal aborts.
 */
export async function retryRead<T>(policy: RetryPolicy, action: () => Promise<T>): Promise<T> {
  let spent = 0;
  let previous = 0;
  for (let failures = 0; ; failures++) {
    if (policy.signal?.aborted) throw new AbortedError({ cause: policy.signal.reason });
    try {
      return await action();
    } catch (error) {
      if (policy.signal?.aborted) throw new AbortedError({ cause: policy.signal.reason });
      if (error instanceof AbortedError) throw error;
      const { retryable, retryAfterMs } = describeReadFailure(error);
      if (!retryable) throw error;
      const pause = pauseFor(failures, retryAfterMs, previous);
      if (spent + pause > policy.timeoutMs) throw error;
      spent += pause;
      if (retryAfterMs === null) previous = pause;
      try {
        await policy.scheduler.sleep(pause, policy.signal);
      } catch (abort) {
        throw new AbortedError({ cause: abort });
      }
    }
  }
}

const ORIGINAL = Symbol("sudoku-bounty.original-transport");
const wrapped = new WeakSet<object>();

/** Whether a transport was made by `withRetries`. */
export function isRetrying(transport: Transport): boolean {
  return wrapped.has(transport);
}

function checkSlot<T extends { readonly contextSlot: bigint }>(
  wanted: bigint | undefined,
  answer: T,
): T {
  if (wanted !== undefined && answer.contextSlot < wanted) {
    throw new NotYetReachedError(wanted, answer.contextSlot);
  }
  return answer;
}

/**
 * A transport whose reads are repeated by `policy`. `sendTransaction` passes
 * through untouched. Wrapping a wrapped transport wraps its original.
 */
export function withRetries(transport: Transport, policy: RetryPolicy): Transport {
  const original = (transport as { [ORIGINAL]?: Transport })[ORIGINAL] ?? transport;
  const run = <T>(action: () => Promise<T>) => retryRead(policy, action);
  const { marks } = policy;
  /** The slot to ask for: the caller's, raised to what this call has seen. */
  const effective = (options: ReadOptions): ReadOptions => {
    if (!marks) return options;
    const floor = floorOf(marks, options.commitment);
    const wanted =
      options.minContextSlot !== undefined && options.minContextSlot > floor
        ? options.minContextSlot
        : floor;
    return wanted === 0n ? options : { ...options, minContextSlot: wanted };
  };
  const seen = <T extends { readonly contextSlot: bigint }>(
    commitment: Commitment,
    answer: T,
  ): T => {
    if (marks) noteSlot(marks, commitment, answer.contextSlot);
    return answer;
  };
  const result: Transport = {
    getClock: (commitment) =>
      run(async () => {
        const wanted = marks ? floorOf(marks, commitment) : 0n;
        return seen(
          commitment,
          checkSlot(wanted === 0n ? undefined : wanted, await original.getClock(commitment)),
        );
      }),
    getAccount: (address, options) =>
      run(async () => {
        const asked = effective(options);
        return seen(
          options.commitment,
          checkSlot(asked.minContextSlot, await original.getAccount(address, asked)),
        );
      }),
    getAccounts: (addresses, options) =>
      run(async () => {
        const asked = effective(options);
        return seen(
          options.commitment,
          checkSlot(asked.minContextSlot, await original.getAccounts(addresses, asked)),
        );
      }),
    getProgramAccounts: (program, filters, options) =>
      run(async () => {
        const asked = effective(options);
        return seen(
          options.commitment,
          checkSlot(
            asked.minContextSlot,
            await original.getProgramAccounts(program, filters, asked),
          ),
        );
      }),
    getLatestBlockhash: (commitment) => run(() => original.getLatestBlockhash(commitment)),
    getFinalizedBlock: () => run(() => original.getFinalizedBlock()),
    sendTransaction: (transaction, signature, options) =>
      original.sendTransaction(transaction, signature, options),
    getSignatureStatuses: (signatures, options) =>
      run(() => original.getSignatureStatuses(signatures, options)),
    getRecentPrioritizationFees: (accounts) =>
      run(() => original.getRecentPrioritizationFees(accounts)),
    getMinimumBalanceForRentExemption: (dataSize) =>
      run(() => original.getMinimumBalanceForRentExemption(dataSize)),
  };
  (result as { [ORIGINAL]?: Transport })[ORIGINAL] = original;
  wrapped.add(result);
  return result;
}
