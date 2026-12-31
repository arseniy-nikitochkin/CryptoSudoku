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
 * - The repeating ends when the pauses of the whole call add up to `timeoutMs`
 *   (two minutes by default; `commit` and `reveal`, once they have read their
 *   deadline, end at the deadline itself, judged by the clock read plus the
 *   pauses since). It is one budget per call (`Budget`), not one per read: it
 *   counts the time spent repeating failed reads, not the running time of the
 *   call. Time is counted as the sum of the pauses asked of the `Scheduler`,
 *   never from the local clock.
 * - A request that has no answer after 30 seconds (the scheduler's `timeout`, real
 *   time when it has none) counts as failed, and an abort ends the wait at once. For a
 *   read, the 30 seconds are added to the call's budget.
 * - A rejection that says a repeat cannot change it (`retryable === false`, a
 *   malformed-request code, an HTTP 400-class status) ends the read at once.
 * - Pauses go through the `Scheduler` and stop when the signal aborts, with
 *   `AbortedError`.
 * - `sendTransaction` is never repeated here: signing and sending are not repeated. It is
 *   only bounded by the 30 seconds.
 */

import { AbortedError } from "./errors.ts";
import {
  type AccountSnapshot,
  type Commitment,
  type ReadOptions,
  requestTimeout,
  type Scheduler,
  type Transport,
  TransportReadError,
  TransportSendError,
} from "./transport.ts";

/** Default limit of the repeating of one read, in milliseconds. */
export const DEFAULT_READ_TIMEOUT_MS = 120_000;

export const FIRST_PAUSE_MS = 500;
/** The longest pause of the growing schedule (spec 7.2 "Failed reads"). */
export const MAX_PAUSE_MS = 10_000;
const MAX_ASKED_PAUSE_MS = 60_000;

/** The most addresses a node takes in one `getMultipleAccounts` request. */
const MAX_ACCOUNTS = 100;

/**
 * How long a request may go without an answer, in milliseconds, before it counts as failed (spec
 * 7.2 "Failed reads"). A request that hangs is not a decision about the chain.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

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

/** The pauses spent repeating failed reads in one call, in milliseconds, summed over its reads. */
export interface Budget {
  spent: number;
}

/** What the SDK repeats reads with. */
export interface RetryPolicy {
  readonly scheduler: Scheduler;
  readonly signal?: AbortSignal | undefined;
  /** The total of pauses (`budget.spent`), in milliseconds, at which a read gives up. */
  readonly timeoutMs: number;
  /** The pauses spent so far in this call; shared by every read of it. One per read when absent. */
  readonly budget?: Budget | undefined;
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
  const budget = policy.budget ?? { spent: 0 };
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
      if (budget.spent + pause > policy.timeoutMs) throw error;
      budget.spent += pause;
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
 * Runs one request so that an abort ends the wait for its answer at once, and so that a request
 * with no answer after `REQUEST_TIMEOUT_MS` counts as failed. The request gets a signal that
 * aborts when the call aborts and when the request is given up on; a transport may use it to
 * cancel its own work, and one that ignores it is simply left behind.
 *
 * The 30 seconds are measured by the scheduler's `timeout` (a real timer when it has none),
 * started with the request. A read that times out adds the 30 seconds to `budget`: the time
 * spent waiting for a node that does not answer counts like the pauses between repeats.
 */
async function guarded<T>(
  scheduler: Scheduler,
  signal: AbortSignal | undefined,
  budget: Budget | null,
  timeoutError: () => Error,
  call: (signal: AbortSignal) => Promise<T>,
  extra?: AbortSignal,
): Promise<T> {
  const outer = [signal, extra].filter((s): s is AbortSignal => s !== undefined);
  const aborted = outer.find((s) => s.aborted);
  if (aborted) throw new AbortedError({ cause: aborted.reason });
  const stop = new AbortController();
  const { signal: combined, dispose } = anySignal([...outer, stop.signal]);
  const listeners: [AbortSignal, () => void][] = [];
  try {
    return await new Promise<T>((resolve, reject) => {
      for (const s of outer) {
        const abort = () => reject(new AbortedError({ cause: s.reason }));
        s.addEventListener("abort", abort, { once: true });
        listeners.push([s, abort]);
      }
      call(combined).then(resolve, reject);
      requestTimeout(scheduler, REQUEST_TIMEOUT_MS, stop.signal).then(
        () => {
          if (budget !== null) budget.spent += REQUEST_TIMEOUT_MS;
          reject(timeoutError());
        },
        () => {},
      );
    });
  } finally {
    for (const [s, abort] of listeners) s.removeEventListener("abort", abort);
    dispose();
    stop.abort();
  }
}

/**
 * A signal that aborts when any of `signals` does, and a `dispose` that removes what was added to
 * them. `AbortSignal.any` where it exists (it is missing in Safari before 17.4); otherwise a
 * controller that listens to each of them, until `dispose` is called.
 */
function anySignal(signals: readonly AbortSignal[]): { signal: AbortSignal; dispose: () => void } {
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([...signals]), dispose: () => {} };
  }
  const controller = new AbortController();
  const listeners: [AbortSignal, () => void][] = [];
  for (const s of signals) {
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    const onAbort = () => controller.abort(s.reason);
    s.addEventListener("abort", onAbort, { once: true });
    listeners.push([s, onAbort]);
  }
  return {
    signal: controller.signal,
    dispose: () => {
      for (const [s, onAbort] of listeners) s.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * A transport whose reads are repeated by `policy`. Every request is guarded: an abort ends the
 * wait at once, and a request without an answer after `REQUEST_TIMEOUT_MS` counts as failed (a
 * send without an answer counts as sent, so the call goes on to watch for it). Wrapping a wrapped
 * transport wraps its original.
 */
export function withRetries(transport: Transport, policy: RetryPolicy): Transport {
  const original = (transport as { [ORIGINAL]?: Transport })[ORIGINAL] ?? transport;
  const noAnswer = () => new TransportReadError("unavailable", "No answer within 30 seconds.");
  const budget = policy.budget ?? { spent: 0 };
  const run = <T>(call: (signal: AbortSignal) => Promise<T>) =>
    retryRead({ ...policy, budget }, () =>
      guarded(policy.scheduler, policy.signal, budget, noAnswer, call),
    );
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
      run(async (signal) => {
        const wanted = marks ? floorOf(marks, commitment) : 0n;
        return seen(
          commitment,
          checkSlot(
            wanted === 0n ? undefined : wanted,
            await original.getClock(commitment, signal),
          ),
        );
      }),
    getAccount: (address, options) =>
      run(async (signal) => {
        const asked = { ...effective(options), signal };
        return seen(
          options.commitment,
          checkSlot(asked.minContextSlot, await original.getAccount(address, asked)),
        );
      }),
    getAccounts: async (addresses, options) => {
      // Nothing is asked, so nothing is sent, and the empty answer cannot be old.
      if (addresses.length === 0) {
        return { value: [], contextSlot: effective(options).minContextSlot ?? 0n };
      }
      // A node takes at most `MAX_ACCOUNTS` addresses in one request, so more are split. The
      // answer is as old as its oldest part.
      const value: (AccountSnapshot | null)[] = [];
      let contextSlot: bigint | null = null;
      for (let from = 0; from < addresses.length; from += MAX_ACCOUNTS) {
        const part = addresses.slice(from, from + MAX_ACCOUNTS);
        const answer = await run(async (signal) => {
          const asked = { ...effective(options), signal };
          return seen(
            options.commitment,
            checkSlot(asked.minContextSlot, await original.getAccounts(part, asked)),
          );
        });
        value.push(...answer.value);
        if (contextSlot === null || answer.contextSlot < contextSlot) {
          contextSlot = answer.contextSlot;
        }
      }
      return { value, contextSlot: contextSlot ?? 0n };
    },
    getProgramAccounts: (program, filters, options) =>
      run(async (signal) => {
        const asked = { ...effective(options), signal };
        return seen(
          options.commitment,
          checkSlot(
            asked.minContextSlot,
            await original.getProgramAccounts(program, filters, asked),
          ),
        );
      }),
    getLatestBlockhash: (commitment) =>
      run((signal) => original.getLatestBlockhash(commitment, signal)),
    getFinalizedBlock: () => run((signal) => original.getFinalizedBlock(signal)),
    // Sent once: no repeating. A send that gets no answer in time is a "network" send error, and
    // the SDK then treats the transaction as sent (spec 7.2 "Failed reads").
    sendTransaction: (transaction, signature, options) =>
      guarded(
        policy.scheduler,
        policy.signal,
        null,
        () => new TransportSendError("network", "No answer within 30 seconds."),
        (signal) => original.sendTransaction(transaction, signature, { ...options, signal }),
        options?.signal,
      ),
    getSignatureStatuses: (signatures, options) =>
      run(async (signal) => {
        const { minContextSlot, ...asked } = options;
        const answer = await original.getSignatureStatuses(signatures, { ...asked, signal });
        // With `minContextSlot` an answer is kept when it shows a transaction confirmed or
        // finalized (evidence of its own), or finds nothing at or after that slot. Any other, an
        // older one or one that shows only `processed`, is a failed read.
        if (minContextSlot === undefined) return answer;
        const landed = answer.statuses.some(
          (status) =>
            status?.confirmationStatus === "confirmed" ||
            status?.confirmationStatus === "finalized",
        );
        if (landed) return answer;
        if (answer.statuses.some((status) => status !== null)) {
          throw new TransportReadError(
            "unavailable",
            "The node shows the transaction only as processed.",
          );
        }
        return checkSlot(minContextSlot, answer);
      }),
    getRecentPrioritizationFees: (accounts) =>
      run((signal) => original.getRecentPrioritizationFees(accounts, signal)),
    getMinimumBalanceForRentExemption: (dataSize) =>
      run((signal) => original.getMinimumBalanceForRentExemption(dataSize, signal)),
  };
  (result as { [ORIGINAL]?: Transport })[ORIGINAL] = original;
  wrapped.add(result);
  return result;
}
