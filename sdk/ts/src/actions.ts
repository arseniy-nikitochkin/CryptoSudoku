/**
 * The actions (spec 7.3): create, commit, reveal, claim, close, recover rent.
 * Each reads the chain, checks early, builds the instructions and lands one
 * transaction through `landTransaction`, which owns the rules of spec 7.2.
 */

import type { Address, Signature, TransactionSigner } from "@solana/kit";
import { REVEAL_DISCRIMINATOR } from "@sudoku-bounty/client";
import {
  type BountyAccount,
  decodeBounty,
  deriveBounty,
  type SubmissionAccount,
} from "./accounts.ts";
import { canStillWin, isWinner } from "./admission.ts";
import { type AssetDescription, readSnapshot } from "./assets.ts";
import { assertValidSolution } from "./board.ts";
import { bytesEqual } from "./bytes.ts";
import { readBounty, readClock, readSubmission } from "./chain.ts";
import { computeCommitment } from "./commitment.ts";
import { MAX_SIGNINGS, MIN_COMMIT_WINDOW, REVEAL_GAP } from "./constants.ts";
import { type ActionOptions, type SdkContext, scope } from "./context.ts";
import {
  AbortedError,
  BountyExistsError,
  CommitPendingError,
  InvalidInputError,
  InvalidStateError,
  OutcomeUnknownError,
  ReplaceRequiredError,
  type SignedAttempt,
  SolutionMismatchError,
  SolutionNotFoundError,
  SolutionStoreError,
  TokenAccountError,
  TransactionFailedError,
  WrongPhaseError,
} from "./errors.ts";
import { defaultFeeCap, recoverRentFeeCap } from "./fees.ts";
import {
  buildClaim,
  buildClaimPart,
  buildClose,
  buildCloseSubmission,
  buildCommit,
  buildCreate,
  buildReveal,
  type ClaimSkipReason,
  type CreateBountyInput,
  type PrizeSplit,
  randomId,
  readVaultBalance,
  validateCreateInput,
} from "./instructions.ts";
import {
  type Landed,
  type LandingSpec,
  landTransaction,
  reportOutcome,
  settleAttempts,
  type TxLabel,
} from "./landing.ts";
import { findStoredSolution } from "./reads.ts";
import { FIRST_PAUSE_MS, MAX_PAUSE_MS } from "./retry.ts";
import type {
  SolutionIdentity,
  SolutionStore,
  SolutionStoreKind,
  StoredSolution,
} from "./stores.ts";

/** Fields every action result has. */
export interface ActionResult {
  /** The signature of the transaction that landed. */
  readonly signature: Signature;
  /** Every signature made for the action, in order. */
  readonly signatures: readonly Signature[];
  /** The slot the landed transaction ran in. */
  readonly slot: bigint;
  /** The fee the landed transaction paid, base plus priority, in lamports. */
  readonly feeLamports: bigint;
  /** Resolves when the transaction is finalized, or null. Never rejects. */
  readonly finalized: Promise<{ readonly slot: bigint } | null>;
}

function resultOf(landed: Landed): ActionResult {
  return {
    signature: landed.signature,
    signatures: landed.signatures,
    slot: landed.slot,
    feeLamports: landed.feeLamports,
    finalized: landed.finalized,
  };
}

/** Ends an action: reports its outcome, optionally waits for finalization. */
async function finish<T extends ActionResult>(
  action: string,
  options: ActionOptions,
  run: () => Promise<T>,
): Promise<T> {
  try {
    const result = await run();
    reportOutcome(options.onProgress, action, "landed", result.signatures);
    if (options.waitForFinalization) await result.finalized;
    return result;
  } catch (error) {
    if (error instanceof OutcomeUnknownError) {
      reportOutcome(
        options.onProgress,
        action,
        "unknown",
        error.attempts.map((a) => a.signature),
      );
    } else {
      reportOutcome(options.onProgress, action, "failed", []);
    }
    throw error;
  }
}

function spec(
  ctx: SdkContext,
  options: ActionOptions,
  label: TxLabel,
  fields: Pick<LandingSpec, "feeAccounts" | "feeCap" | "maxSignings" | "prepare"> &
    Partial<LandingSpec>,
  payer: TransactionSigner,
  signers: readonly TransactionSigner[],
): LandingSpec {
  return {
    label,
    txId: ctx.nextTxId(),
    feePayer: payer,
    signers,
    // A fee payer is separate only when the caller gave one: the client's fee payer is not the
    // actor (spec 7.3). A claim for another solver has no signer but the payer, and is no exception.
    separateFeePayer: payer.address !== ctx.signers().identity.address,
    signal: options.signal,
    onProgress: options.onProgress,
    ...fields,
    feeCap: options.maxPriorityFeeLamports ?? fields.feeCap,
  };
}

// ----------------------------------------------------------------- create

/** The result of `createBounty`. */
export interface CreateBountyResult extends ActionResult {
  readonly bounty: Address;
  readonly id: bigint;
  /** The deadlines the landed transaction carried, in unix seconds. */
  readonly commitDeadline: number;
  readonly revealDeadline: number;
  readonly prizePerWinner: bigint;
  /** When the prize was given as a total: how it rounded. */
  readonly split: PrizeSplit | null;
  /**
   * The mint of a token bounty as read for the create, with its freeze and
   * close authorities (spec 8 "Warnings"); null for a SOL bounty.
   */
  readonly mint: AssetDescription | null;
}

/**
 * Creates a bounty. Validates the board, the schedule and the mint before
 * anything is signed; a relative schedule is computed from the chain's clock
 * before each signature, and a signed create is not resent once the clock is
 * within `MIN_COMMIT_WINDOW` of its `commit_deadline` (spec 7.2).
 *
 * @throws InvalidInputError, InvalidBoardError, InvalidScheduleError,
 * UnsupportedMintError, TokenAccountError, WalletRequiredError,
 * WalletUnsupportedError, TransactionFailedError, OutcomeUnknownError.
 */
export async function createBounty(
  root: SdkContext,
  input: CreateBountyInput,
  options: ActionOptions = {},
): Promise<CreateBountyResult> {
  const ctx = scope(root, options.signal);
  const { perWinner, mint } = validateCreateInput(input);
  const { payer, identity } = ctx.signers();
  const id = input.id ?? randomId();
  const derived = await deriveBounty(identity.address, id, ctx.program);
  let last: Awaited<ReturnType<typeof buildCreate>> | null = null;
  return finish("create-bounty", options, async () => {
    try {
      const landed = await landTransaction(
        ctx.env,
        spec(
          ctx,
          options,
          "create-bounty",
          {
            feeAccounts: [derived.address],
            feeCap: defaultFeeCap(mint === null ? "sol" : "token", perWinner),
            maxSignings: MAX_SIGNINGS,
            async prepare() {
              // A Bounty at this address already: an earlier call with this id may have landed.
              // Nothing is sent, and the error carries the address.
              // Lamports sent to the address beforehand leave a system account, which is no bounty.
              const there = await readSnapshot(ctx.transport, derived.address, "confirmed");
              if (there !== null && there.owner === ctx.program) {
                throw new BountyExistsError(derived.address, id);
              }
              last = await buildCreate(ctx, input, identity, id);
              return last;
            },
            async canResend() {
              if (last === null) return true;
              const clock = await readClock(ctx, "confirmed");
              return last.commitDeadline - clock.now >= MIN_COMMIT_WINDOW;
            },
          },
          payer,
          [identity],
        ),
      );
      if (last === null) throw new Error("unreachable: landed without building");
      const built: Awaited<ReturnType<typeof buildCreate>> = last;
      return {
        ...resultOf(landed),
        bounty: built.bounty,
        id,
        commitDeadline: built.commitDeadline,
        revealDeadline: built.revealDeadline,
        prizePerWinner: built.prizePerWinner,
        split: built.split,
        mint: built.mintDescription,
      };
    } catch (error) {
      // The caller needs the address and the id to look for this bounty, and to call again with
      // the same id (spec 7.2 "How a call ends").
      if (error instanceof OutcomeUnknownError) throw error.forCreate(derived.address, id);
      // A failure of the create: another call with this id may have landed first. When a Bounty
      // is at the address now, the error says so, with the address.
      if (
        error instanceof TransactionFailedError &&
        (error.stage === "preflight" || error.stage === "execution")
      ) {
        let exists = false;
        try {
          // A landed failure binds the read to the slot it ran in. An abort here does not hide the
          // failure: the original error is thrown.
          const there = await readSnapshot(
            ctx.transport,
            derived.address,
            "confirmed",
            error.slot ?? undefined,
          );
          exists = there !== null && there.owner === ctx.program;
        } catch {
          // Unreadable, or aborted: the failure of the create stands.
        }
        if (exists) {
          throw new BountyExistsError(derived.address, id, {
            signature: error.signature,
            landed: error.landed,
            cause: error,
          });
        }
      }
      throw error;
    }
  });
}

// ----------------------------------------------------------------- commit

/** Input of `commit`. */
export interface CommitInput {
  readonly bounty: Address;
  /** The solution, `n * n` cells from 1 to `n`. */
  readonly solution: Uint8Array;
  /**
   * Replace a different solution already committed on this bounty instance (spec 7.2 "Committing
   * again"): `true` for any, or the 32-byte commitment the caller agreed to replace. When the
   * Submission holds another commitment than the one named, the call ends with
   * `ReplaceRequiredError` and nothing is sent.
   */
  readonly replace?: boolean | Uint8Array;
  /** Keep the solution in memory only when the store refuses it, instead of stopping. */
  readonly allowMemoryOnly?: boolean;
}

/** The result of `commit`. */
export interface CommitResult {
  /** True when this instance already held the same commitment: nothing was sent. */
  readonly alreadyCommitted: boolean;
  /** The commitment, 32 bytes. */
  readonly commitment: Uint8Array;
  /** The sequence number, or null when it could not be read back. */
  readonly seq: number | null;
  /** Where the solution is stored. */
  readonly storage: SolutionStoreKind;
  /** The landed transaction; null when nothing was sent. */
  readonly transaction: ActionResult | null;
}

/**
 * Commits a solution (spec 5.3, 7.2). Before signing: the solution is checked,
 * commits sent earlier for this bounty and solver are awaited, the guard on
 * committing again is applied on a Bounty and a Submission read at or after the
 * slot of any commit known to have landed, and the solution is stored. Each
 * signature's pending record is written to the stored entry before it is sent.
 * Signs again until `commit_deadline`. The slot in which the commit lands is
 * recorded with the stored solution.
 *
 * @throws InvalidBoardError, WrongPhaseError, CommitPendingError,
 * ReplaceRequiredError, InvalidStateError, SolutionStoreError,
 * TransactionFailedError, OutcomeUnknownError, and the errors of `landTransaction`.
 */
export async function commit(
  root: SdkContext,
  input: CommitInput,
  options: ActionOptions = {},
): Promise<CommitResult> {
  if (!input || typeof input.bounty !== "string") {
    throw new InvalidInputError("bounty", "bounty must be an address.");
  }
  if (!(input.solution instanceof Uint8Array)) {
    throw new InvalidInputError("solution", "solution must be a Uint8Array.");
  }
  if (input.replace instanceof Uint8Array && input.replace.length !== 32) {
    throw new InvalidInputError("replace", "A commitment to replace is 32 bytes.");
  }
  // Failed reads are repeated until the commit deadline, which is known once the Bounty and the
  // clock are read (below). Before that no deadline is known, so the reads of the first step end
  // when the call's read time (`readTimeoutMs`, one budget for the call) is spent (spec 7.2).
  const ctx = scope(root, options.signal);
  const { payer, identity } = ctx.signers();
  const solver = identity.address;
  const key = `${input.bounty}/${solver}`;
  if (ctx.pendingCommits.has(key)) throw new CommitPendingError(input.bounty, solver);
  ctx.pendingCommits.add(key);
  const signed: Signature[] = [];
  try {
    const result = await runCommit(ctx, root, input, options, payer, identity, signed);
    if (result.transaction === null) {
      reportOutcome(options.onProgress, "commit", "not-sent", []);
    } else {
      reportOutcome(options.onProgress, "commit", "landed", result.transaction.signatures);
      if (options.waitForFinalization) await result.transaction.finalized;
    }
    return result;
  } catch (error) {
    if (error instanceof OutcomeUnknownError) {
      reportOutcome(
        options.onProgress,
        "commit",
        "unknown",
        error.attempts.map((a) => a.signature),
      );
    } else {
      reportOutcome(options.onProgress, "commit", "failed", signed);
    }
    throw error;
  } finally {
    ctx.pendingCommits.delete(key);
  }
}

/** The later of two optional slots. */
function laterSlot(a: bigint | undefined, b: bigint | undefined | null): bigint | undefined {
  if (b === undefined || b === null) return a;
  return a === undefined || b > a ? b : a;
}

async function runCommit(
  initial: SdkContext,
  root: SdkContext,
  input: CommitInput,
  options: ActionOptions,
  payer: TransactionSigner,
  identity: TransactionSigner,
  signed: Signature[],
): Promise<CommitResult> {
  let ctx = initial;
  const solver = identity.address;
  const key = `${input.bounty}/${solver}`;

  // Entries held for this bounty and solver, in the store and in the client's memory.
  const stores: SolutionStore[] =
    ctx.store === ctx.memoryStore ? [ctx.store] : [ctx.store, ctx.memoryStore];
  const held: { store: SolutionStore; entry: StoredSolution }[] = [];
  for (const store of stores) {
    try {
      for (const entry of await store.list({ bounty: input.bounty, solver })) {
        held.push({ store, entry });
      }
    } catch (cause) {
      if (store === ctx.store && !input.allowMemoryOnly) {
        throw new SolutionStoreError("read", "The solution store could not be read.", cause);
      }
    }
  }

  // The latest slot in which a commit for this pair is known to have landed.
  let landedSlot = ctx.landedCommits.get(key);
  for (const { entry } of held) landedSlot = laterSlot(landedSlot, entry.landedSlot);

  // Commits sent earlier, also before a restart, must have landed or expired first.
  const earlier = held.flatMap(({ entry }) => entry.pending);
  if (earlier.length > 0) {
    const settled = await settleAttempts(ctx.env, earlier, options.signal);
    landedSlot = laterSlot(landedSlot, settled.slot);
    for (const { store, entry } of held) {
      if (entry.pending.length === 0) continue;
      try {
        // Cleared in the store that holds the entry; only the slot of a landed commit stays.
        await store.clearPending(
          entry,
          entry.pending.map((p) => p.signature),
          settled.slot ?? undefined,
        );
      } catch {
        // Resolved attempts left in the entry are settled again, harmlessly, next time.
      }
    }
  }
  if (landedSlot !== undefined) root.landedCommits.set(key, landedSlot);

  // Old answers (spec 7.2): decide on a Bounty and a Submission that reflect that slot.
  // The clock first, and for the default read time only: nothing tells a deadline before the
  // Bounty is read, and a clock that cannot be read says the node is not usable.
  const clock = await readClock(scope(ctx, options.signal), "confirmed");
  const bounty = await readBounty(ctx, input.bounty, "confirmed", landedSlot);
  if (clock.now >= bounty.commitDeadline) {
    throw new WrongPhaseError(
      "commit",
      "CommitClosed",
      "Commits closed at the commit deadline.",
      clock.now,
      null,
      bounty.commitDeadline,
    );
  }
  // From here a failing read is repeated for the time left until the deadline, by the last clock
  // read plus the pauses since.
  ctx = scope(ctx, options.signal, (bounty.commitDeadline - clock.now) * 1_000);
  assertValidSolution(bounty.boxSide, bounty.cells, input.solution);
  const commitment = await computeCommitment(input.bounty, solver, input.solution);
  const identityKeyed: SolutionIdentity = {
    bounty: input.bounty,
    solver,
    createdSlot: bounty.createdSlot,
    commitment,
  };

  // The guard on committing again (spec 7.2): a Submission of this instance in state Committed.
  const { submission, contextSlot: submissionSlot } = await readSubmission(
    ctx,
    input.bounty,
    solver,
    "confirmed",
    landedSlot,
  );
  const entry: StoredSolution = {
    ...identityKeyed,
    solution: new Uint8Array(input.solution),
    pending: [],
  };
  let storeUsed: SolutionStore = ctx.store;
  const put = async (): Promise<void> => {
    try {
      await ctx.store.put(entry);
    } catch (cause) {
      if (!input.allowMemoryOnly) {
        throw cause instanceof SolutionStoreError
          ? cause
          : new SolutionStoreError("write", "The solution store refused the write.", cause);
      }
      storeUsed = ctx.memoryStore;
      await ctx.memoryStore.put(entry);
    }
  };
  if (submission !== null && submission.bountyCreatedSlot === bounty.createdSlot) {
    if (submission.state === 2) {
      throw new InvalidStateError(
        "already-verified",
        "This solver's submission on this bounty is already verified. Committing again would replace it and lose the win.",
        "AlreadyVerified",
      );
    }
    if (bytesEqual(submission.commitment, commitment)) {
      await put();
      // This commit is on the chain: the slot of the read that found it is recorded as the slot it
      // landed by (it landed at or before it), so a later reveal knows a commit landed here.
      root.landedCommits.set(
        key,
        laterSlot(root.landedCommits.get(key), submissionSlot) ?? submissionSlot,
      );
      try {
        await storeUsed.clearPending(identityKeyed, [], submissionSlot);
      } catch {
        // The record stays missing, which is the safe side.
      }
      return {
        alreadyCommitted: true,
        commitment,
        seq: submission.seq,
        storage: storeUsed.kind,
        transaction: null,
      };
    }
    // `replace` names the commitment the caller agreed to replace, or allows any (spec 7.2).
    const agreed =
      input.replace instanceof Uint8Array
        ? bytesEqual(input.replace, submission.commitment)
        : input.replace === true;
    if (!agreed) throw new ReplaceRequiredError(submission.commitment, submission.seq);
  }

  // Stored before it is signed, never over an entry of another identity.
  await put();
  const built = await buildCommit(ctx, bounty, identity, commitment);
  const cap = defaultFeeCap(bounty.asset === 0 ? "sol" : "token", bounty.prizePerWinner);
  try {
    const landed = await landTransaction(
      ctx.env,
      spec(
        ctx,
        options,
        "commit",
        {
          feeAccounts: [bounty.address],
          feeCap: cap,
          maxSignings: null,
          async prepare() {
            return built;
          },
          async canSignAgain() {
            return (await readClock(ctx, "confirmed")).now < bounty.commitDeadline;
          },
          deadlineError: () =>
            new WrongPhaseError(
              "commit",
              "CommitClosed",
              "Commits closed before any version of the commit landed.",
              bounty.commitDeadline,
              null,
              bounty.commitDeadline,
            ),
          async beforeSend(attempt: SignedAttempt) {
            try {
              await storeUsed.addPending(identityKeyed, attempt);
            } catch (cause) {
              if (!input.allowMemoryOnly || storeUsed === ctx.memoryStore) {
                throw cause instanceof SolutionStoreError
                  ? cause
                  : new SolutionStoreError(
                      "pending",
                      "The pending commit could not be recorded.",
                      cause,
                    );
              }
              storeUsed = ctx.memoryStore;
              await ctx.memoryStore.put(entry);
              await ctx.memoryStore.addPending(identityKeyed, attempt);
            }
            // Listed only once recorded: a signature whose record failed was never sent.
            signed.push(attempt.signature);
          },
        },
        payer,
        [identity],
      ),
    );
    // The outcome is known: remove the records, keep the slot (spec 7.2 "Pending commits").
    root.landedCommits.set(key, laterSlot(root.landedCommits.get(key), landed.slot) ?? landed.slot);
    try {
      await storeUsed.clearPending(identityKeyed, landed.signatures, landed.slot);
    } catch {
      // A settled record left behind is resolved again, harmlessly, by the next commit.
    }
    const seq = await readSeq(root, input.bounty, solver, landed.slot, options.signal);
    return {
      alreadyCommitted: false,
      commitment,
      seq,
      storage: storeUsed.kind,
      transaction: resultOf(landed),
    };
  } catch (error) {
    if (!(error instanceof OutcomeUnknownError) && signed.length > 0) {
      // The outcome is known: this call's records come off the entry, which stays (spec 7.2
      // "Pending commits"). Nothing signed means no record, and a rewrite could overwrite one
      // another process adds (14.1). A failure here is ignored; the caller gets the original error.
      try {
        await storeUsed.clearPending(identityKeyed, signed);
      } catch {
        // The records stay, which is the safe side.
      }
    }
    throw error;
  }
}

/** How long reading the sequence number back is repeated, in milliseconds. */
const SEQ_READ_TIMEOUT_MS = 15_000;

async function readSeq(
  root: SdkContext,
  bounty: Address,
  solver: Address,
  slot: bigint,
  signal: AbortSignal | undefined,
): Promise<number | null> {
  // The commit has landed; failing to read its number back must not turn that into a failure.
  const ctx = scope(root, signal, SEQ_READ_TIMEOUT_MS);
  try {
    const { submission } = await readSubmission(ctx, bounty, solver, "confirmed", slot);
    return submission?.seq ?? null;
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------- reveal

/** Input of `reveal`. */
export interface RevealInput {
  readonly bounty: Address;
  /** The solution, when the stored one is missing; it must give the Submission's commitment. */
  readonly solution?: Uint8Array;
  /** Do not claim in the same transaction. */
  readonly claim?: boolean;
  /** Wait for reveals to open (default true). When false, a call before they open throws `WrongPhaseError`. */
  readonly waitForOpening?: boolean;
}

/** Why a `reveal` sent nothing (spec 7.2 "Revealing again"). */
export type RevealNotSentReason =
  /** The Submission is already `Verified`: an earlier reveal landed. */
  | "already-verified"
  /**
   * The Submission no longer exists: it was paid (a claim closes it) or closed. Nothing can be
   * revealed any more, and which of the two happened is not known.
   */
  | "submission-closed";

/**
 * The result of `reveal`. When `sent` is false this call revealed nothing, and
 * `notSent` says why. It may still have sent a claim that was due: then `claimed`
 * is true and `signature`, `slot` and `feeLamports` are those of the claim.
 * Otherwise `signature` and `slot` are null, `signatures` is empty and
 * `feeLamports` is zero.
 */
export interface RevealResult extends Omit<ActionResult, "signature" | "slot"> {
  /** The signature of the transaction that landed, the reveal or a claim alone; null when nothing was sent. */
  readonly signature: Signature | null;
  /** The slot the landed transaction ran in, or null when nothing was sent. */
  readonly slot: bigint | null;
  /** Whether this call sent the reveal. */
  readonly sent: boolean;
  /** Why the reveal was not sent; null when it was. */
  readonly notSent: RevealNotSentReason | null;
  /** The sequence number of the Submission; null when it was gone before this call read it. */
  readonly seq: number | null;
  /**
   * True when the reveal has landed, in this call or before: that puts the sequence number in the
   * winners list. Null when the Submission is gone, since it may have been paid or closed.
   */
  readonly winner: true | null;
  /** True when a transaction this call sent also paid the prize. */
  readonly claimed: boolean;
  /** True when the prize is still to be claimed (with `claim`, or later when it opens): the reveal landed without it. */
  readonly claimDue: boolean;
  readonly prize: bigint | null;
  /** Why no claim was sent with the reveal, when none was. */
  readonly claimSkipped:
    | ClaimSkipReason
    | { readonly reason: "claim-failed"; readonly programError: string | null }
    | null;
}

/** Whether a stored solution records a commit of this solver that landed on this bounty instance. */
async function recordsLandedCommit(
  ctx: SdkContext,
  bounty: Address,
  solver: Address,
  createdSlot: bigint,
): Promise<boolean> {
  for (const store of ctx.store === ctx.memoryStore ? [ctx.store] : [ctx.store, ctx.memoryStore]) {
    try {
      for (const entry of await store.list({ bounty, solver })) {
        if (entry.createdSlot === createdSlot && entry.landedSlot !== undefined) return true;
      }
    } catch {
      // A store that cannot be read records nothing here.
    }
  }
  return false;
}

/** The result of a reveal that found an earlier one landed. */
function notSentResult(seq: number | null, reason: RevealNotSentReason): RevealResult {
  return {
    signature: null,
    signatures: [],
    slot: null,
    feeLamports: 0n,
    finalized: Promise.resolve(null),
    sent: false,
    notSent: reason,
    seq,
    winner: reason === "submission-closed" ? null : true,
    claimed: false,
    claimDue: reason !== "submission-closed",
    prize: null,
    claimSkipped: null,
  };
}

/** A reveal waits at most this long between clock reads, in milliseconds. */
const MAX_WAIT_MS = 30_000;
const MIN_WAIT_MS = 1_000;

/**
 * Reveals the solution, and claims in the same transaction when `seq < N`
 * (spec 5.4). Nothing containing the solution is built, simulated or sent
 * until the Clock sysvar, read at finalized commitment, is at or past
 * `commit_deadline + REVEAL_GAP` (spec 6, row 3). Uses the stored entry that
 * matches the finalized Submission, or a given solution that gives its
 * commitment. Before signing it reads the Submission at confirmed commitment:
 * one already `Verified`, or gone because the prize was paid, means an earlier
 * reveal landed, and nothing is sent. When the claim part cannot be paid, or
 * fails, in the simulation or after landing, the reveal is sent alone and
 * `claimSkipped` says why.
 *
 * Waiting for the opening time repeats failed reads until the reveal deadline (judged by the last
 * clock read plus the time since) or until the signal aborts, and polls only when the clock can
 * have reached it.
 *
 * @throws WrongPhaseError, InvalidStateError, SolutionNotFoundError,
 * SolutionMismatchError, InvalidBoardError, TransactionFailedError,
 * OutcomeUnknownError, and the errors of `landTransaction`.
 */
export async function reveal(
  root: SdkContext,
  input: RevealInput,
  options: ActionOptions = {},
): Promise<RevealResult> {
  if (!input || typeof input.bounty !== "string") {
    throw new InvalidInputError("bounty", "bounty must be an address.");
  }
  if (input.solution !== undefined && !(input.solution instanceof Uint8Array)) {
    throw new InvalidInputError("solution", "solution must be a Uint8Array.");
  }
  const ctx = scope(root, options.signal);
  const { payer, identity } = ctx.signers();
  const solver = identity.address;
  try {
    return await runReveal(ctx, input, options, payer, identity, solver);
  } catch (error) {
    if (error instanceof OutcomeUnknownError) {
      reportOutcome(
        options.onProgress,
        "reveal",
        "unknown",
        error.attempts.map((a) => a.signature),
      );
    } else if (!(error instanceof TransactionFailedError) || error.signature === null) {
      // A refusal before anything was signed.
      reportOutcome(options.onProgress, "reveal", "failed", []);
    } else {
      reportOutcome(options.onProgress, "reveal", "failed", [error.signature]);
    }
    throw error;
  }
}

/** Thrown inside `prepare` when the Submission shows that an earlier reveal landed. */
class EarlierReveal extends Error {
  readonly reason: RevealNotSentReason;
  constructor(reason: RevealNotSentReason) {
    super(`An earlier reveal landed: ${reason}.`);
    this.name = "EarlierReveal";
    this.reason = reason;
  }
}

/**
 * The Bounty at finalized commitment, for a reveal (spec 7.2 "Chain time, not local time"). One
 * that is absent at finalized and present at confirmed was created moments ago, so reveals cannot
 * be open: a reveal that waits reads again, with the usual growing pauses, for as long as failed
 * reads are repeated or until it is aborted, and fails with `RevealNotOpen` when the Bounty is
 * still not finalized then, as one that does not wait does at once. Nothing is decided from the
 * confirmed read but that.
 */
export async function readBountyForReveal(
  ctx: SdkContext,
  address: Address,
  waitForOpening: boolean,
  signal: AbortSignal | undefined,
): Promise<BountyAccount> {
  let pause = FIRST_PAUSE_MS;
  let waited = 0;
  for (;;) {
    const finalized = decodeBounty(
      address,
      await readSnapshot(ctx.transport, address, "finalized"),
      ctx.program,
    );
    if (finalized.ok) return finalized.account;
    if (finalized.error.reason !== "not-found") throw finalized.error;
    const confirmed = decodeBounty(
      address,
      await readSnapshot(ctx.transport, address, "confirmed"),
      ctx.program,
    );
    if (!confirmed.ok) throw finalized.error;
    if (!waitForOpening || waited >= ctx.readTimeoutMs) {
      const clock = await readClock(ctx, "finalized");
      throw new WrongPhaseError(
        "reveal",
        "RevealNotOpen",
        "Reveals are not open yet: the bounty was created moments ago and is not finalized.",
        clock.now,
        confirmed.account.commitDeadline + REVEAL_GAP,
        null,
      );
    }
    const step = Math.min(pause, ctx.readTimeoutMs - waited);
    try {
      await ctx.scheduler.sleep(step, signal);
    } catch (cause) {
      throw new AbortedError({ cause });
    }
    waited += step;
    pause = Math.min(pause * 2, MAX_PAUSE_MS);
  }
}

async function runReveal(
  initial: SdkContext,
  input: RevealInput,
  options: ActionOptions,
  payer: TransactionSigner,
  identity: TransactionSigner,
  solver: Address,
): Promise<RevealResult> {
  let ctx = initial;
  // The gate, on finalized state. Nothing below runs before it passes. Until a clock is read no
  // deadline is known, so the first reads end after the default read time. After that, reads that
  // fail are repeated until the reveal deadline by the last clock read plus the time since, or
  // until an abort: a reveal that is only waiting for its time goes on.
  let waiting = scope(initial, options.signal);
  let bounty: BountyAccount = await readBountyForReveal(
    waiting,
    input.bounty,
    input.waitForOpening !== false,
    options.signal,
  );
  let waited = false;
  let gateClock = 0;
  for (;;) {
    const clock = await readClock(waiting, "finalized");
    waiting = scope(initial, options.signal, (bounty.revealDeadline - clock.now) * 1_000);
    gateClock = clock.now;
    const opensAt = bounty.commitDeadline + REVEAL_GAP;
    if (clock.now >= bounty.revealDeadline || bounty.refunded) {
      throw new WrongPhaseError(
        "reveal",
        "RevealClosed",
        "Reveals are closed.",
        clock.now,
        null,
        bounty.revealDeadline,
      );
    }
    if (clock.now >= opensAt) break;
    if (input.waitForOpening === false) {
      throw new WrongPhaseError(
        "reveal",
        "RevealNotOpen",
        "Reveals are not open yet by the chain's finalized clock.",
        clock.now,
        opensAt,
        null,
      );
    }
    // Nothing else can change before the opening time: sleep until the clock can have reached it.
    const waitMs = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, (opensAt - clock.now) * 1_000));
    try {
      await ctx.scheduler.sleep(waitMs, options.signal);
    } catch (cause) {
      throw new AbortedError({ cause });
    }
    waited = true;
  }
  // From here a failing read is repeated for the time left until the reveal deadline, by the last
  // clock read plus the pauses since (spec 7.2 "Failed reads").
  ctx = scope(waiting, options.signal, (bounty.revealDeadline - gateClock) * 1_000);
  // After a wait, the Bounty may have changed (the winners list moves); read it again.
  if (waited) bounty = await readBounty(ctx, input.bounty, "finalized");

  const finalized = await readSubmission(ctx, input.bounty, solver, "finalized");
  const submission = finalized.submission;
  if (submission === null) {
    // Gone: paid or closed. When the stored solution records a commit that landed on this bounty
    // instance, the Submission existed, so the answer is "gone"; without such a record there is
    // nothing to reveal (spec 7.2 "Revealing again").
    if (await recordsLandedCommit(ctx, input.bounty, solver, bounty.createdSlot)) {
      reportOutcome(options.onProgress, "reveal", "not-sent", []);
      return notSentResult(null, "submission-closed");
    }
    throw new InvalidStateError(
      "no-submission",
      "This solver has no submission on this bounty: either no commit was made, or the Submission was paid or closed.",
      null,
    );
  }
  if (submission.bountyCreatedSlot !== bounty.createdSlot) {
    throw new InvalidStateError(
      "stale-submission",
      "The submission belongs to an earlier bounty at this address.",
      "StaleSubmission",
    );
  }
  // `Verified` on this instance: an earlier reveal landed. Nothing is revealed again, no stored
  // solution is needed, and the call goes on to a claim that is due (spec 7.2 "Revealing again").
  const finalizedVerified = submission.state === 2;
  if (submission.state !== 1 && !finalizedVerified) {
    throw new InvalidStateError("not-committed", "The submission is not committed.", null);
  }

  let solution: Uint8Array = new Uint8Array(0);
  if (!finalizedVerified) {
    if (input.solution !== undefined) {
      const given = await computeCommitment(input.bounty, solver, input.solution);
      if (!bytesEqual(given, submission.commitment)) throw new SolutionMismatchError();
      solution = input.solution;
    } else {
      const found = await findStoredSolution(ctx, submission, bounty.cells.length);
      if (found === null) throw new SolutionNotFoundError(submission.commitment);
      solution = found.entry.solution;
    }
    assertValidSolution(bounty.boxSide, bounty.cells, solution);
    if (!canStillWin(bounty, submission.seq)) {
      throw new InvalidStateError(
        "cannot-win",
        "The winners list is full of lower sequence numbers, so this submission can no longer win.",
        "NotAWinner",
      );
    }
  }

  const wantClaim = input.claim !== false;
  const alsoClaims = wantClaim && submission.seq < bounty.maxWinners;
  let claimSkipped: RevealResult["claimSkipped"] = wantClaim
    ? alsoClaims
      ? null
      : "seq-not-below-winners"
    : "not-requested";
  const cap = defaultFeeCap(bounty.asset === 0 ? "sol" : "token", bounty.prizePerWinner);

  const attemptLanding = async (withClaim: boolean): Promise<Landed & { claimed: boolean }> => {
    let claimIncluded = false;
    const landed = await landTransaction(
      ctx.env,
      spec(
        ctx,
        options,
        withClaim ? "reveal-and-claim" : "reveal",
        {
          feeAccounts: [bounty.address],
          feeCap: cap,
          maxSignings: null,
          anchor: { program: ctx.program, discriminator: REVEAL_DISCRIMINATOR },
          async prepare() {
            // Revealing again (spec 7.2): before each signature, read the Submission at confirmed
            // commitment, at or after the slot of the finalized read that opened reveals (the
            // call's marks keep every read at or after the finalized slots it has seen). No commit
            // can land after that slot, so what shows here is the outcome of an earlier reveal.
            const now = await readSubmission(ctx, input.bounty, solver, "confirmed");
            if (now.submission === null) throw new EarlierReveal("submission-closed");
            if (
              now.submission.state === 2 &&
              now.submission.bountyCreatedSlot === bounty.createdSlot
            ) {
              throw new EarlierReveal("already-verified");
            }
            let claim = null;
            claimIncluded = false;
            if (withClaim) {
              try {
                claim = await buildClaimPart(ctx, bounty, submission, identity, payer);
                claimIncluded = true;
              } catch (error) {
                if (!(error instanceof TokenAccountError)) throw error;
                claimSkipped = skipReasonOf(error);
              }
            }
            return buildReveal(ctx, bounty, submission, identity, solution, claim);
          },
          async canSignAgain() {
            return (await readClock(ctx, "confirmed")).now < bounty.revealDeadline;
          },
          deadlineError: () =>
            new WrongPhaseError(
              "reveal",
              "RevealClosed",
              "Reveals closed before any version of the reveal landed.",
              bounty.revealDeadline,
              null,
              bounty.revealDeadline,
            ),
        },
        payer,
        [identity],
      ),
    );
    return Object.assign(landed, { claimed: claimIncluded });
  };

  const verified = (error: unknown): boolean =>
    error instanceof TransactionFailedError && error.programError?.name === "AlreadyVerified";

  /** An earlier reveal landed: nothing is revealed again, and a claim that is due goes on. */
  const afterEarlierReveal = async (
    reason: RevealNotSentReason,
    attempts: readonly Signature[],
  ): Promise<RevealResult> => {
    if (reason === "submission-closed") {
      reportOutcome(options.onProgress, "reveal", "not-sent", []);
      return notSentResult(submission.seq, reason);
    }
    if (!wantClaim) {
      reportOutcome(options.onProgress, "reveal", "not-sent", []);
      return { ...notSentResult(submission.seq, reason), claimSkipped: "not-requested" };
    }
    try {
      // The claim keeps the slots this call has seen and has its own time for failed reads.
      const { budget: _spent, ...fresh } = ctx;
      const paid = await claim(fresh, { bounty: input.bounty }, options);
      return {
        ...paid,
        sent: false,
        notSent: reason,
        seq: submission.seq,
        winner: true as const,
        claimed: true,
        claimDue: false,
        prize: paid.prize,
        claimSkipped: null,
      };
    } catch (error) {
      if (
        error instanceof InvalidStateError ||
        error instanceof WrongPhaseError ||
        error instanceof TokenAccountError ||
        error instanceof TransactionFailedError
      ) {
        reportOutcome(options.onProgress, "reveal", "not-sent", attempts);
        return {
          ...notSentResult(submission.seq, reason),
          claimSkipped:
            error instanceof TokenAccountError
              ? skipReasonOf(error)
              : { reason: "claim-failed", programError: programErrorOf(error) },
        };
      }
      throw error;
    }
  };

  if (finalizedVerified) return afterEarlierReveal("already-verified", []);

  let landed: Landed & { claimed: boolean };
  try {
    try {
      landed = await attemptLanding(alsoClaims);
    } catch (error) {
      // The reveal sits at `anchorIndex` of the signed message (a wallet may have inserted
      // instructions before it); a failure at a later index, a token account creation included,
      // is in the claim part, whether the simulation or the landed transaction reported it. The
      // reveal is then signed again alone, at once.
      const failedOnClaim =
        alsoClaims &&
        error instanceof TransactionFailedError &&
        (error.stage === "preflight" || error.stage === "execution") &&
        error.anchorIndex !== null &&
        error.failure?.instructionIndex !== null &&
        error.failure?.instructionIndex !== undefined &&
        error.failure.instructionIndex > error.anchorIndex;
      if (!failedOnClaim) throw error;
      claimSkipped = {
        reason: "claim-failed",
        programError: (error as TransactionFailedError).programError?.name ?? null,
      };
      landed = await attemptLanding(false);
    }
  } catch (error) {
    if (error instanceof EarlierReveal) return afterEarlierReveal(error.reason, []);
    // `AlreadyVerified` from a simulation or a landing is answered like a Verified Submission; when
    // the other version of the reveal took effect, the error is not one.
    if (verified(error)) {
      return afterEarlierReveal(
        "already-verified",
        [(error as TransactionFailedError).signature].flatMap((x) => (x === null ? [] : [x])),
      );
    }
    // After any failure at the reveal instruction itself, the Submission is read again: another
    // version of this reveal may have landed first (spec 7.2 "Revealing again").
    if (
      error instanceof TransactionFailedError &&
      (error.stage === "preflight" || error.stage === "execution") &&
      error.anchorIndex !== null &&
      error.failure?.instructionIndex === error.anchorIndex
    ) {
      let again: Awaited<ReturnType<typeof readSubmission>> | null = null;
      try {
        // A landed failure binds the read to the slot it ran in.
        again = await readSubmission(
          ctx,
          input.bounty,
          solver,
          "confirmed",
          error.slot ?? undefined,
        );
      } catch {
        // Unreadable, or aborted: the failure stands.
      }
      const attempts = error.signature === null ? [] : [error.signature];
      if (again !== null && again.submission === null) {
        return afterEarlierReveal("submission-closed", attempts);
      }
      if (
        again?.submission?.state === 2 &&
        again.submission.bountyCreatedSlot === bounty.createdSlot
      ) {
        return afterEarlierReveal("already-verified", attempts);
      }
    }
    throw error;
  }
  const result: RevealResult = {
    ...resultOf(landed),
    sent: true,
    notSent: null,
    seq: submission.seq,
    winner: true as const,
    claimed: landed.claimed,
    claimDue: !landed.claimed,
    prize: landed.claimed ? bounty.prizePerWinner : null,
    claimSkipped: landed.claimed ? null : claimSkipped,
  };
  reportOutcome(options.onProgress, "reveal", "landed", result.signatures);
  if (options.waitForFinalization) await result.finalized;
  return result;
}

function programErrorOf(error: unknown): string | null {
  return error instanceof TransactionFailedError ? (error.programError?.name ?? null) : null;
}

/** The reason a claim part was left out, for a destination or vault that cannot be paid. */
function skipReasonOf(error: TokenAccountError): ClaimSkipReason {
  if (error.role === "vault") return "vault-frozen";
  if (error.reason === "frozen") return "destination-frozen";
  if (error.reason === "memo-required") return "destination-memo-required";
  if (error.reason === "wrong-owner") return "destination-wrong-owner";
  return "destination-unusable";
}

// ----------------------------------------------------------------- claim

/** Input of `claim`. */
export interface ClaimInput {
  readonly bounty: Address;
  /** The solver to pay; default the caller. A claim for another solver pays only their associated token account. */
  readonly solver?: Address;
}

/** The result of `claim`. */
export interface ClaimResult extends ActionResult {
  readonly solver: Address;
  readonly prize: bigint;
  /** The Submission's rent, returned to the solver. */
  readonly rentReturned: bigint;
}

/**
 * Pays a verified winner (spec 5.3 `claim_*`). Anyone may claim for a solver;
 * the prize goes only to the solver (for a token, their associated token
 * account, created if missing).
 *
 * @throws InvalidStateError, WrongPhaseError, TokenAccountError, and the errors of `landTransaction`.
 */
export async function claim(
  root: SdkContext,
  input: ClaimInput,
  options: ActionOptions = {},
): Promise<ClaimResult> {
  if (!input || typeof input.bounty !== "string") {
    throw new InvalidInputError("bounty", "bounty must be an address.");
  }
  const ctx = scope(root, options.signal);
  const { payer, identity } = ctx.signers();
  const solver = input.solver ?? identity.address;
  const bounty = await readBounty(ctx, input.bounty, "confirmed");
  const clock = await readClock(ctx, "confirmed");
  const { submission } = await readSubmission(ctx, input.bounty, solver, "confirmed");
  if (submission === null) {
    throw new InvalidStateError(
      "no-submission",
      "The solver has no submission here; it may already have been paid.",
      null,
    );
  }
  if (submission.bountyCreatedSlot !== bounty.createdSlot) {
    throw new InvalidStateError(
      "stale-submission",
      "The submission belongs to an earlier bounty.",
      "StaleSubmission",
    );
  }
  if (submission.state !== 2) {
    throw new InvalidStateError(
      "not-verified",
      "The submission has not been revealed.",
      "NotVerified",
    );
  }
  if (!isWinner(bounty, submission.seq)) {
    throw new InvalidStateError(
      "not-a-winner",
      "The submission is not in the winners list.",
      "NotAWinner",
    );
  }
  if (!(clock.now >= bounty.revealDeadline || submission.seq < bounty.maxWinners)) {
    throw new WrongPhaseError(
      "claim",
      "ClaimNotOpen",
      "This prize can be claimed from the reveal deadline.",
      clock.now,
      bounty.revealDeadline,
      null,
    );
  }
  const signer = solver === identity.address ? identity : null;
  return finish("claim", options, async () => {
    const landed = await landTransaction(
      ctx.env,
      spec(
        ctx,
        options,
        "claim",
        {
          feeAccounts: [bounty.address],
          feeCap: defaultFeeCap(bounty.asset === 0 ? "sol" : "token", bounty.prizePerWinner),
          maxSignings: MAX_SIGNINGS,
          async prepare() {
            return buildClaim(await buildClaimPart(ctx, bounty, submission, signer, payer));
          },
        },
        payer,
        signer ? [signer] : [],
      ),
    );
    return {
      ...resultOf(landed),
      solver,
      prize: bounty.prizePerWinner,
      rentReturned: submission.lamports,
    };
  });
}

// ----------------------------------------------------------------- close

/** The result of `closeBounty`. */
export interface CloseBountyResult extends ActionResult {
  /** Unwon prizes returned to the creator by this call, in base units. */
  readonly refunded: bigint;
  /** True when the accounts were closed. */
  readonly closed: boolean;
  /** Winners still unpaid after this call: pay them with `claim`, then close again. */
  readonly unpaidWinners: number;
}

/**
 * Refunds unwon prizes and closes the bounty once every winner is paid
 * (spec 5.3 `close_bounty_*`). For a token bounty, the creator's token account
 * is created and the mint read only when tokens are transferred, so the final
 * close works after the mint has been closed.
 *
 * @throws InvalidStateError, WrongPhaseError, TokenAccountError, and the errors of `landTransaction`.
 */
export async function closeBounty(
  root: SdkContext,
  input: { readonly bounty: Address },
  options: ActionOptions = {},
): Promise<CloseBountyResult> {
  if (!input || typeof input.bounty !== "string") {
    throw new InvalidInputError("bounty", "bounty must be an address.");
  }
  const ctx = scope(root, options.signal);
  const { payer, identity } = ctx.signers();
  const bounty = await readBounty(ctx, input.bounty, "confirmed");
  if (bounty.creator !== identity.address) {
    throw new InvalidStateError("not-creator", "Only the bounty's creator can close it.", null);
  }
  const clock = await readClock(ctx, "confirmed");
  if (!(clock.now >= bounty.revealDeadline || bounty.claimed === bounty.maxWinners)) {
    throw new WrongPhaseError(
      "close",
      "CloseNotAllowed",
      "A bounty closes from the reveal deadline, or once every prize is paid.",
      clock.now,
      bounty.revealDeadline,
      null,
    );
  }
  let plan: Awaited<ReturnType<typeof buildClose>> | null = null;
  return finish("close-bounty", options, async () => {
    const landed = await landTransaction(
      ctx.env,
      spec(
        ctx,
        options,
        "close-bounty",
        {
          feeAccounts: [bounty.address],
          feeCap: defaultFeeCap(bounty.asset === 0 ? "sol" : "token", bounty.prizePerWinner),
          maxSignings: MAX_SIGNINGS,
          async prepare() {
            plan = await buildClose(
              ctx,
              bounty,
              identity,
              payer,
              await readVaultBalance(ctx, bounty),
            );
            return plan;
          },
        },
        payer,
        [identity],
      ),
    );
    const built: NonNullable<typeof plan> =
      plan ?? (await buildClose(ctx, bounty, identity, payer, null));
    let closed = built.closesAccounts;
    try {
      const after = decodeBounty(
        bounty.address,
        await readSnapshot(ctx.transport, bounty.address, "confirmed"),
        ctx.program,
      );
      closed = !after.ok && after.error.reason === "not-found";
    } catch {
      // Keep the prediction.
    }
    return {
      ...resultOf(landed),
      refunded: built.refund,
      closed,
      unpaidWinners: closed ? 0 : bounty.winnersLen - bounty.claimed,
    };
  });
}

// ----------------------------------------------------------------- recover rent

/** The result of `recoverRent`. */
export interface RecoverRentResult extends ActionResult {
  /** The Submission's rent returned to the solver, in lamports. */
  readonly rentReturned: bigint;
}

/**
 * Whether a submission will never be paid, so its rent can be recovered. The
 * program allows more (it would close a Committed submission at any time); the
 * SDK refuses to close one that can still be revealed or paid.
 */
export function recoverableReason(
  bounty: BountyAccount | null,
  submission: SubmissionAccount,
  now: number,
): string | null {
  if (bounty === null) return "the bounty no longer exists";
  if (bounty.createdSlot !== submission.bountyCreatedSlot) return "it belongs to an earlier bounty";
  if (submission.state === 1) {
    if (now >= bounty.revealDeadline || bounty.refunded) return "reveals are closed";
    if (now >= bounty.commitDeadline + REVEAL_GAP && !canStillWin(bounty, submission.seq)) {
      return "it can no longer win";
    }
    return null;
  }
  return isWinner(bounty, submission.seq) ? null : "it was not among the winners";
}

/**
 * The checks of `recoverRent`, shared with the instruction-level function: the solver's
 * Submission, the Bounty it belongs to (null when absent), and the refusal of one that can
 * still be revealed or paid.
 */
export async function recoverChecks(
  ctx: SdkContext,
  bountyAddress: Address,
  solver: Address,
): Promise<{ readonly submission: SubmissionAccount; readonly bounty: BountyAccount | null }> {
  const { submission } = await readSubmission(ctx, bountyAddress, solver, "confirmed");
  if (submission === null) {
    throw new InvalidStateError(
      "no-submission",
      "This solver has no submission on this bounty: either no commit was made, or the Submission was paid or closed.",
      null,
    );
  }
  const snapshot = await readSnapshot(ctx.transport, bountyAddress, "confirmed");
  const decoded = decodeBounty(bountyAddress, snapshot, ctx.program);
  let bounty: BountyAccount | null = null;
  if (decoded.ok) bounty = decoded.account;
  else if (decoded.error.reason !== "not-found") throw decoded.error;
  const clock = await readClock(ctx, "confirmed");
  const reason = recoverableReason(bounty, submission, clock.now);
  if (reason === null) {
    throw new InvalidStateError(
      "not-recoverable",
      "This submission can still be revealed or paid, so its rent cannot be recovered yet.",
      null,
    );
  }
  return { submission, bounty };
}

/**
 * Closes the caller's Submission that will never be paid and returns its rent
 * (spec 5.3 `close_submission`). Refuses one that can still be revealed or paid.
 *
 * @throws InvalidStateError "no-submission" or "not-recoverable", and the errors of `landTransaction`.
 */
export async function recoverRent(
  root: SdkContext,
  input: { readonly bounty: Address },
  options: ActionOptions = {},
): Promise<RecoverRentResult> {
  if (!input || typeof input.bounty !== "string") {
    throw new InvalidInputError("bounty", "bounty must be an address.");
  }
  const ctx = scope(root, options.signal);
  const { payer, identity } = ctx.signers();
  const { submission, bounty } = await recoverChecks(ctx, input.bounty, identity.address);
  return finish("close-submission", options, async () => {
    const landed = await landTransaction(
      ctx.env,
      spec(
        ctx,
        options,
        "close-submission",
        {
          feeAccounts: [input.bounty],
          feeCap: recoverRentFeeCap(submission.lamports),
          maxSignings: MAX_SIGNINGS,
          async prepare() {
            return buildCloseSubmission(ctx, identity, submission, bounty?.boxSide ?? 2);
          },
        },
        payer,
        [identity],
      ),
    );
    return { ...resultOf(landed), rentReturned: submission.lamports };
  });
}
