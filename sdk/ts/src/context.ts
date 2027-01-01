/**
 * What every action shares: the transport, the scheduler, the store, the
 * signers (read lazily) and the per-client pending-commit set.
 */

import type { Address, TransactionSigner } from "@solana/kit";
import { WalletRequiredError } from "./errors.ts";
import type { LandingEnvironment, ProgressCallback } from "./landing.ts";
import type { SolutionProver } from "./provers.ts";
import { type Budget, createMarks, type Marks, withRetries } from "./retry.ts";
import type { SolutionStore } from "./stores.ts";
import type { Scheduler, Transport } from "./transport.ts";

/** The signers of a client: who pays fees, and who acts. Often the same wallet. */
export interface Signers {
  readonly payer: TransactionSigner;
  readonly identity: TransactionSigner;
}

/** Options every sending action takes. */
export interface ActionOptions {
  /** Called with each progress report (spec 7.2 "Progress"). */
  readonly onProgress?: ProgressCallback;
  /** Aborts the call. After a signature was made this ends it with `OutcomeUnknownError`. */
  readonly signal?: AbortSignal;
  /**
   * Cap on the priority fee in lamports, replacing the default of spec 7.2.
   * It limits the total, not the price per unit.
   */
  readonly maxPriorityFeeLamports?: bigint;
  /** Resolve only once the transaction is finalized (default: resolve at confirmed). */
  readonly waitForFinalization?: boolean;
}

/** The shared state of one client. */
export interface SdkContext {
  readonly transport: Transport;
  readonly scheduler: Scheduler;
  /** The program's address. */
  readonly program: Address;
  readonly store: SolutionStore;
  /** The client's memory store: where a commit allowed to be memory-only keeps its solution. */
  readonly memoryStore: SolutionStore;
  /** The provers registered with the client (spec 7.5 "Provers"); empty when none. */
  readonly provers: readonly SolutionProver[];
  readonly env: LandingEnvironment;
  /** Reads the signers. @throws WalletRequiredError when no wallet is connected. */
  signers(): Signers;
  /** The identity's address, or null when no wallet is connected. Never throws. */
  identityAddress(): Address | null;
  /** `bounty/solver` keys of commits this client has pending. */
  readonly pendingCommits: Set<string>;
  /** The slot of the latest commit this client saw land, by `bounty/solver` (spec 7.2 "Old answers"). */
  readonly landedCommits: Map<string, bigint>;
  /** `bounty/solver` keys of the proof uploads that a `solve` of this client is using (spec 7.5). */
  readonly uploading: Set<string>;
  /** Milliseconds a failed read is repeated for (spec 7.2 "Failed reads"). */
  readonly readTimeoutMs: number;
  /** The slots the running call has seen; set by `scope`. */
  readonly marks?: Marks;
  /** The time the running call has spent repeating failed reads; set by `scope`. */
  readonly budget?: Budget;
  nextTxId(): string;
}

/**
 * The context an action runs with: every read of its transport is repeated by
 * the rule of spec 7.2 "Failed reads", no read uses an answer older than the
 * call has already seen ("Old answers"), pauses stop when `signal` aborts, and
 * the landing environment shares that transport.
 *
 * Scoping a context that is already scoped keeps its marks, so the slots seen
 * so far still bind.
 *
 * @param timeoutMs The time left to repeat failed reads, from now, for a call that knows its
 * deadline (`commit` and `reveal`); by default the call's read time (`readTimeoutMs`) in all. The
 * time is one budget for the call, shared by every scope made from this one.
 */
export function scope(
  ctx: SdkContext,
  signal: AbortSignal | undefined,
  timeoutMs?: number,
): SdkContext {
  const marks: Marks = ctx.marks ?? createMarks();
  const budget: Budget = ctx.budget ?? { spent: 0 };
  const limit = timeoutMs === undefined ? ctx.readTimeoutMs : budget.spent + timeoutMs;
  const transport = withRetries(ctx.transport, {
    scheduler: ctx.scheduler,
    signal,
    timeoutMs: limit,
    budget,
    marks,
  });
  return { ...ctx, marks, budget, transport, env: { ...ctx.env, transport, marks } };
}

/**
 * Reads the signers of a client through getters that may throw. The actor is
 * `identity` and the fee payer is `payer`; neither stands in for the other
 * (spec 7.3), so an action fails when either is missing.
 *
 * @throws WalletRequiredError.
 */
export function readSigners(read: () => { payer: unknown; identity?: unknown }): Signers {
  try {
    const { payer, identity } = read();
    if (!payer || !identity) throw new WalletRequiredError();
    return { payer: payer as TransactionSigner, identity: identity as TransactionSigner };
  } catch (cause) {
    if (cause instanceof WalletRequiredError) throw cause;
    throw new WalletRequiredError({ cause });
  }
}
