/**
 * The actions (spec 7.3, 7.5): create, commit, reveal, claim, close, recover rent, and solve,
 * which commits in commit-reveal and proves, submits and is paid in proof mode.
 * Each reads the chain, checks early, builds the instructions and lands one
 * transaction through `landTransaction`, which owns the rules of spec 7.2.
 */

import type { Address, Signature, TransactionSigner } from "@solana/kit";
import {
  REVEAL_DISCRIMINATOR,
  SUBMIT_PROOF_SOL_DISCRIMINATOR,
  SUBMIT_PROOF_TOKEN_DISCRIMINATOR,
  SUBMIT_UPLOADED_PROOF_SOL_DISCRIMINATOR,
  SUBMIT_UPLOADED_PROOF_TOKEN_DISCRIMINATOR,
} from "@sudoku-bounty/client";
import {
  type BountyAccount,
  type BountyMode,
  decodeBounty,
  deriveBounty,
  deriveProofUpload,
  deriveWinnerRecord,
  modeName,
  type ProofUploadAccount,
  requireMode,
  type SubmissionAccount,
  type WinnerRecordAccount,
} from "./accounts.ts";
import { canStillWin, isWinner, wonThisInstance } from "./admission.ts";
import { type AssetDescription, readSnapshot } from "./assets.ts";
import { assertValidSolution, type BoxSide } from "./board.ts";
import { bytesEqual } from "./bytes.ts";
import {
  isAbsent,
  type ProofRead,
  readBounty,
  readClock,
  readProofState,
  readProofUpload,
  readSubmission,
  readWinnerRecord,
} from "./chain.ts";
import { computeCommitment } from "./commitment.ts";
import {
  MAX_SIGNINGS,
  MIN_COMMIT_WINDOW,
  MIN_PROOF_WINDOW,
  MODE_COMMIT_REVEAL,
  REVEAL_GAP,
} from "./constants.ts";
import { type ActionOptions, type SdkContext, scope } from "./context.ts";
import {
  AbortedError,
  BountyExistsError,
  CommitPendingError,
  InvalidAccountError,
  InvalidInputError,
  InvalidStateError,
  isWrongOwner,
  OutcomeUnknownError,
  ProverError,
  ProverRequiredError,
  ReplaceRequiredError,
  type SignedAttempt,
  SolutionMismatchError,
  SolutionNotFoundError,
  SolutionStoreError,
  TokenAccountError,
  TransactionFailedError,
  UploadInUseError,
  WrongPhaseError,
} from "./errors.ts";
import { defaultFeeCap, recoverRentFeeCap } from "./fees.ts";
import {
  type Built,
  buildClaim,
  buildClaimPart,
  buildClose,
  buildCloseSubmission,
  buildCloseUpload,
  buildCloseWinnerRecord,
  buildCommit,
  buildCreate,
  buildReveal,
  buildSubmitProof,
  type ClaimSkipReason,
  type CreateBountyInput,
  type PrizeSplit,
  prepareTokenPayout,
  randomId,
  readVaultBalance,
  validateCreateInput,
} from "./instructions.ts";
import {
  type Landed,
  type LandingSpec,
  landTransaction,
  type ProgressCallback,
  reportOutcome,
  reportProving,
  settleAttempts,
  type TxLabel,
} from "./landing.ts";
import { proofScheme, proverFor, type SolutionProver } from "./provers.ts";
import { findStoredSolution } from "./reads.ts";
import { FIRST_PAUSE_MS, MAX_PAUSE_MS } from "./retry.ts";
import type {
  SolutionIdentity,
  SolutionStore,
  SolutionStoreKind,
  StoredSolution,
} from "./stores.ts";
import {
  closeAfter,
  closesUpload,
  MAX_UPLOADED_PROOF,
  ProofUpload,
  type UploadCall,
} from "./uploads.ts";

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
  /** The mode, from the form of the schedule (spec 7.5 "Creating"). */
  readonly mode: BountyMode;
  /** The proof scheme; `0` in commit-reveal. */
  readonly scheme: number;
  /**
   * The deadlines the landed transaction carried, in unix seconds. In proof mode
   * `commitDeadline` is 0 and `revealDeadline` is the expiry.
   */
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
 * within `MIN_COMMIT_WINDOW` of its `commit_deadline` (spec 7.2). A schedule that
 * names a `scheme` makes a proof-mode bounty: the scheme must be in the SDK's
 * table for the board size, and a signed create is not resent once the clock is
 * within `MIN_PROOF_WINDOW` of the expiry (spec 7.5 "Creating").
 *
 * @throws InvalidInputError, InvalidBoardError, InvalidScheduleError,
 * UnsupportedSchemeError, UnsupportedMintError, TokenAccountError, WalletRequiredError,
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
              return last.mode === MODE_COMMIT_REVEAL
                ? last.commitDeadline - clock.now >= MIN_COMMIT_WINDOW
                : last.revealDeadline - clock.now >= MIN_PROOF_WINDOW;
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
        mode: modeName(built.mode),
        scheme: built.scheme,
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
 * recorded with the stored solution. A proof-mode bounty is refused before
 * anything is stored or sent: use `solve`.
 *
 * @throws InvalidAccountError, InvalidBoardError, WrongPhaseError, CommitPendingError,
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
  requireMode(bounty, MODE_COMMIT_REVEAL, "commit");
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
 * have reached it. A proof-mode bounty is refused before anything is sent.
 *
 * @throws InvalidAccountError, WrongPhaseError, InvalidStateError, SolutionNotFoundError,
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
  requireMode(bounty, MODE_COMMIT_REVEAL, "reveal");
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
  if (waited) {
    bounty = await readBounty(ctx, input.bounty, "finalized");
    requireMode(bounty, MODE_COMMIT_REVEAL, "reveal");
  }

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
 * account, created if missing). A proof-mode bounty pays in `solve` and is refused here.
 *
 * @throws InvalidAccountError, InvalidStateError, WrongPhaseError, TokenAccountError, and the
 * errors of `landTransaction`.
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
  requireMode(bounty, MODE_COMMIT_REVEAL, "claim");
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
  /** Which account was closed (spec 7.5 "Winner records"). */
  readonly closed: "proof-upload" | "submission" | "winner-record";
  /** The closed account's rent returned to the solver, in lamports. */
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

/** What `recoverRent` closes, with the Bounty at the address it names (null when absent). */
export type RecoverTarget =
  | {
      readonly kind: "proof-upload";
      readonly upload: ProofUploadAccount;
      readonly bounty: null;
    }
  | {
      readonly kind: "submission";
      readonly submission: SubmissionAccount;
      readonly bounty: BountyAccount | null;
    }
  | {
      readonly kind: "winner-record";
      readonly record: WinnerRecordAccount;
      readonly bounty: BountyAccount | null;
    };

/** The Bounty at an address, or null when none exists there. @throws InvalidAccountError for an unusable one. */
async function bountyOrNull(ctx: SdkContext, address: Address): Promise<BountyAccount | null> {
  const decoded = decodeBounty(
    address,
    await readSnapshot(ctx.transport, address, "confirmed"),
    ctx.program,
  );
  if (decoded.ok) return decoded.account;
  if (decoded.error.reason !== "not-found") throw decoded.error;
  return null;
}

/**
 * The checks of `recoverRent`, shared with the instruction-level function (spec 7.5 "Winner
 * records"). The solver's proof upload comes first, at any time, then its Submission: one that will
 * never be paid is closed. Otherwise
 * the solver's winner record, which can be closed once no Bounty of its instance exists (spec
 * 15.10). A Submission that can still be revealed or paid, and a record the program would keep,
 * are refused.
 *
 * @throws InvalidStateError "no-submission" when the solver has neither account here,
 * "not-recoverable" when the one there cannot be closed yet. @throws InvalidAccountError for an
 * unusable Bounty. @throws NetworkError.
 */
export async function recoverChecks(
  ctx: SdkContext,
  bountyAddress: Address,
  solver: Address,
): Promise<RecoverTarget> {
  const uploadAddress = await deriveProofUpload(bountyAddress, solver, ctx.program);
  const upload = await readProofUpload(ctx, uploadAddress.address);
  if (upload !== null) return { kind: "proof-upload", upload, bounty: null };
  const { submission } = await readSubmission(ctx, bountyAddress, solver, "confirmed");
  let bounty: BountyAccount | null | undefined;
  let refusal: InvalidStateError;
  if (submission !== null) {
    bounty = await bountyOrNull(ctx, bountyAddress);
    const clock = await readClock(ctx, "confirmed");
    if (recoverableReason(bounty, submission, clock.now) !== null) {
      return { kind: "submission", submission, bounty };
    }
    refusal = new InvalidStateError(
      "not-recoverable",
      "This submission can still be revealed or paid, so its rent cannot be recovered yet.",
      null,
    );
  } else {
    refusal = new InvalidStateError(
      "no-submission",
      "This solver has no submission on this bounty: either no commit was made, or the Submission was paid or closed.",
      null,
    );
  }
  // The address may also hold a winner record, of a proof-mode instance at this address.
  const record = await readWinnerRecord(ctx, bountyAddress, solver, "confirmed");
  if (record === null) throw refusal;
  if (bounty === undefined) bounty = await bountyOrNull(ctx, bountyAddress);
  if (bounty === null || !wonThisInstance(bounty, record)) {
    return { kind: "winner-record", record, bounty };
  }
  if (submission !== null) throw refusal;
  throw new InvalidStateError(
    "not-recoverable",
    "This winner record belongs to the bounty that still exists: it keeps the wallet from winning that bounty again, so the program keeps it until the bounty is closed.",
    "CloseNotAllowed",
  );
}

/**
 * Closes the caller's Submission that will never be paid, or else its winner record once the
 * bounty instance it belongs to is closed, and returns the rent (spec 5.3 `close_submission`,
 * 15.10 `close_winner_record`). The result says which. When the address holds one of each, one
 * call closes the Submission and the next the record.
 *
 * The caller's proof upload on the bounty is closed before either, at any time, unless a `solve` of
 * this client is using it. A `solve` of another client, on another device say, cannot be seen from
 * here: closing its upload ends it without a win.
 *
 * @throws UploadInUseError.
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
  const target = await recoverChecks(ctx, input.bounty, identity.address);
  const label = RECOVER_LABELS[target.kind];
  const rent = accountOf(target).lamports;
  // Held while an upload is closed, so that no `solve` of this client starts on it.
  const release =
    target.kind === "proof-upload" ? claimUpload(ctx, input.bounty, identity.address) : () => {};
  return finish(label, options, async () => {
    const landed = await landTransaction(
      ctx.env,
      spec(
        ctx,
        options,
        label,
        {
          feeAccounts: [input.bounty],
          feeCap: recoverRentFeeCap(rent),
          maxSignings: MAX_SIGNINGS,
          async prepare() {
            return buildRecover(ctx, identity, target);
          },
        },
        payer,
        [identity],
      ),
    );
    return { ...resultOf(landed), closed: target.kind, rentReturned: rent };
  }).finally(release);
}

const RECOVER_LABELS: Readonly<Record<RecoverTarget["kind"], TxLabel>> = {
  "proof-upload": "close-proof-upload",
  submission: "close-submission",
  "winner-record": "close-winner-record",
};

function accountOf(target: RecoverTarget) {
  if (target.kind === "proof-upload") return target.upload;
  return target.kind === "submission" ? target.submission : target.record;
}

/**
 * Takes the wallet's proof upload on a bounty for one call of this client, and returns what gives
 * it back.
 *
 * @throws UploadInUseError when a call holds it.
 */
export function claimUpload(ctx: SdkContext, bounty: Address, solver: Address): () => void {
  const key = `${bounty}/${solver}`;
  if (ctx.uploading.has(key)) throw new UploadInUseError(bounty, solver);
  ctx.uploading.add(key);
  return () => ctx.uploading.delete(key);
}

/** The instruction that closes what `recoverChecks` chose. */
export function buildRecover(
  ctx: SdkContext,
  solver: TransactionSigner,
  target: RecoverTarget,
): Built {
  if (target.kind === "proof-upload") return buildCloseUpload(ctx, target.upload.address, solver);
  const boxSide = target.bounty?.boxSide ?? 2;
  return target.kind === "submission"
    ? buildCloseSubmission(ctx, solver, target.submission, boxSide)
    : buildCloseWinnerRecord(ctx, solver, target.record, boxSide);
}

// ----------------------------------------------------------------- solve

/** Input of `solve`. */
export interface SolveInput {
  readonly bounty: Address;
  /**
   * The solution, `n * n` cells from 1 to `n`. In proof mode it is held for the call only: it is
   * never stored, sent or reported (spec 7.5).
   */
  readonly solution: Uint8Array;
  /** Commit-reveal only, as `commit`'s; ignored in proof mode. */
  readonly replace?: boolean | Uint8Array;
  /** Commit-reveal only, as `commit`'s; ignored in proof mode. */
  readonly allowMemoryOnly?: boolean;
}

/** `solve` on a commit-reveal bounty: it was `commit`. Go on with `reveal`. */
export interface CommitSolveResult extends CommitResult {
  readonly mode: "commit-reveal";
}

/**
 * `solve` on a proof-mode bounty: the proof landed and paid the prize. When `alreadyWon` is true,
 * this wallet's winner record showed a win that this call did not see land: a version this call
 * signed earlier, or another call or process with the same wallet. `signature` and `slot` are
 * null, and `signatures` lists what this call signed. `feeLamports` is zero because what those
 * versions cost, if any landed, is not known.
 */
export interface ProofSolveResult extends Omit<ActionResult, "signature" | "slot"> {
  readonly mode: "proof";
  readonly signature: Signature | null;
  readonly slot: bigint | null;
  readonly alreadyWon: boolean;
  /** The prize per winner, in base units. */
  readonly prize: bigint;
  readonly scheme: number;
  /** The time proving took, in milliseconds. */
  readonly provingMs: number;
  /** The size of the proof, in bytes. */
  readonly proofBytes: number;
  readonly winnerRecord: Address;
}

/** The result of `solve`; `mode` says which it was. */
export type SolveResult = CommitSolveResult | ProofSolveResult;

/** Thrown inside `prepare` when a re-read shows that this wallet has won the instance. */
class EarlierWin extends Error {
  constructor() {
    super("This wallet has won the bounty instance already.");
    this.name = "EarlierWin";
  }
}

/**
 * The proof-mode checks of `solve` before anything is proved (spec 7.5 step 1), shared with the
 * instruction-level function, in this order: won by this wallet, expired or refunded, full, the
 * solution, a registered prover, and for a token bounty the solver's token account.
 *
 * @returns The prover to use.
 * @throws WrongPhaseError, InvalidStateError, InvalidBoardError, ProverRequiredError, TokenAccountError.
 */
export async function solveChecks(
  ctx: SdkContext,
  read: ProofRead,
  solution: Uint8Array,
  payer: TransactionSigner,
  solver: Address,
): Promise<SolutionProver> {
  const { bounty } = read;
  assertCanSolve(read);
  assertValidSolution(bounty.boxSide, bounty.cells, solution);
  const prover = requireProver(ctx, bounty);
  if (bounty.asset !== 0) {
    await prepareTokenPayout(ctx, { ...bounty, asset: bounty.asset }, solver, payer);
  }
  return prover;
}

/**
 * The read of `solve` (spec 7.5 step 1). The winner record outlives the Bounty: when the Bounty is
 * gone and the record is there, the answer is that this wallet has won, not that nothing is found.
 *
 * @throws InvalidStateError "already-won", and the errors of `readProofState`.
 */
export async function readForSolve(
  ctx: SdkContext,
  bounty: Address,
  solver: Address,
): Promise<ProofRead> {
  try {
    return await readProofState(ctx, bounty, solver, "confirmed");
  } catch (error) {
    if (!isAbsent(error)) throw error;
    if ((await readWinnerRecord(ctx, bounty, solver, "confirmed")) === null) throw error;
    throw new InvalidStateError(
      "already-won",
      "The bounty is closed, and this wallet's winner record shows that it won a bounty at this address. The record's rent can be recovered.",
      "AlreadyWon",
    );
  }
}

/** The refusals of `solve` that the read alone decides. */
function assertCanSolve(read: ProofRead): void {
  const { bounty, clock, record } = read;
  // First, because a win may have taken the last slot, and outlasts the expiry.
  if (wonThisInstance(bounty, record)) {
    throw new InvalidStateError(
      "already-won",
      "This wallet has already won this bounty, and a wallet wins it once.",
      "AlreadyWon",
    );
  }
  if (clock.now >= bounty.revealDeadline || bounty.refunded) {
    throw new WrongPhaseError(
      "solve",
      "BountyExpired",
      "The bounty has expired: proofs are accepted only before its expiry.",
      clock.now,
      null,
      bounty.revealDeadline,
    );
  }
  if (bounty.winnersLen >= bounty.maxWinners) {
    throw new InvalidStateError(
      "bounty-full",
      "Every prize of this bounty has been won.",
      "BountyFull",
    );
  }
}

/** The registered prover for a bounty's scheme and board size. @throws ProverRequiredError. */
function requireProver(ctx: SdkContext, bounty: BountyAccount): SolutionProver {
  const prover = proverFor(ctx.provers, bounty.scheme, bounty.boxSide);
  if (prover === null) throw new ProverRequiredError(bounty.scheme, bounty.boxSide);
  return prover;
}

/** Elapsed-time clock, in milliseconds. */
function nowMs(): number {
  return globalThis.performance?.now() ?? Date.now();
}

/**
 * Runs the prover for `wallet` (spec 7.5 step 2). An abort ends the wait at once with
 * `AbortedError`; any other failure becomes `ProverError` with the prover's error as its `cause`.
 * The prover is given copies, so nothing it keeps aliases the caller's arrays.
 */
export async function runProver(
  prover: SolutionProver,
  bounty: BountyAccount,
  solution: Uint8Array,
  wallet: Address,
  signal: AbortSignal | undefined,
): Promise<{ proof: Uint8Array; provingMs: number }> {
  const scheme = bounty.scheme;
  const boxSide: BoxSide = bounty.boxSide;
  if (signal?.aborted) throw new AbortedError({ cause: signal.reason });
  const started = nowMs();
  let rejectAborted: (error: AbortedError) => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    rejectAborted = reject;
  });
  const onAbort = (): void => rejectAborted(new AbortedError({ cause: signal?.reason }));
  signal?.addEventListener("abort", onAbort, { once: true });
  let proof: unknown;
  try {
    const proving = Promise.resolve().then(() =>
      prover.prove({
        boxSide,
        givens: new Uint8Array(bounty.cells),
        solution: new Uint8Array(solution),
        wallet,
        ...(signal === undefined ? {} : { signal }),
      }),
    );
    // A proof that ends after an abort is not used; its rejection is not left unhandled.
    proving.catch(() => {});
    proof = await (signal === undefined ? proving : Promise.race([proving, aborted]));
  } catch (error) {
    if (error instanceof AbortedError) throw error;
    if (signal?.aborted) throw new AbortedError({ cause: signal.reason });
    const detail = error instanceof Error ? `: ${error.message}` : ".";
    throw new ProverError(scheme, boxSide, `The prover for scheme ${scheme} failed${detail}`, {
      cause: error,
    });
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  if (!(proof instanceof Uint8Array) || proof.length === 0) {
    throw new ProverError(
      scheme,
      boxSide,
      `The prover for scheme ${scheme} returned no proof bytes.`,
    );
  }
  if (isUploaded(scheme) && proof.length > MAX_UPLOADED_PROOF) {
    throw new ProverError(
      scheme,
      boxSide,
      `The prover for scheme ${scheme} returned ${proof.length} bytes, more than a proof of it can have.`,
    );
  }
  return { proof, provingMs: nowMs() - started };
}

/**
 * Solves a bounty (spec 7.5 "solve"). It reads the mode first.
 *
 * In commit-reveal it is `commit`, with its checks, storage and errors; go on with `reveal`.
 *
 * In proof mode it proves, submits and is paid in one call. One read of the clock, the Bounty and
 * the caller's winner record refuses, before proving, a wallet that has won this instance (also
 * when the Bounty is closed), a bounty that has expired or is full, a wrong solution and a scheme without a registered prover
 * for the board size; for a token bounty the solver's token account is checked as a claim does.
 * Proving is reported by `proving` and `proved`. The transaction is signed again until the expiry,
 * each time with the same proof; before each signature after the first, the Bounty and the
 * winner record are read again. A win of this instance seen then, or after a failure with
 * `AlreadyWon` or `BountyFull`, ends the call with success and nothing more sent.
 *
 * The proof of a scheme with `uploaded` in `PROOF_SCHEMES` does not fit one transaction. It is
 * written to an upload account of the wallet first, in about 50 transactions that are handed to the
 * wallet together, and the one that submits it closes the upload. The wallet needs its rent for that
 * time, about 0.126 SOL. A call that ends without a win closes the upload, except after an abort, a
 * lost connection, an unknown outcome or a refused signature: `recoverRent` then does.
 *
 * @throws InvalidInputError, InvalidAccountError, WrongPhaseError ("BountyExpired"),
 * InvalidStateError ("bounty-full", "already-won"), InvalidBoardError, ProverRequiredError,
 * ProverError, TokenAccountError, AbortedError, TransactionFailedError, OutcomeUnknownError,
 * UploadInUseError, InvalidStateError ("upload-changed", "upload-incomplete"), and in
 * commit-reveal the errors of `commit`.
 */
export async function solve(
  root: SdkContext,
  input: SolveInput,
  options: ActionOptions = {},
): Promise<SolveResult> {
  if (!input || typeof input.bounty !== "string") {
    throw new InvalidInputError("bounty", "bounty must be an address.");
  }
  if (!(input.solution instanceof Uint8Array)) {
    throw new InvalidInputError("solution", "solution must be a Uint8Array.");
  }
  const ctx = scope(root, options.signal);
  const { payer, identity } = ctx.signers();
  const signed: Signature[] = [];
  let first: ProofRead;
  try {
    first = await readForSolve(ctx, input.bounty, identity.address);
  } catch (error) {
    reportOutcome(options.onProgress, "solve", "failed", []);
    throw error;
  }
  if (first.bounty.mode === MODE_COMMIT_REVEAL) {
    const committed = await commit(
      ctx,
      {
        bounty: input.bounty,
        solution: input.solution,
        ...(input.replace === undefined ? {} : { replace: input.replace }),
        ...(input.allowMemoryOnly === undefined ? {} : { allowMemoryOnly: input.allowMemoryOnly }),
      },
      options,
    );
    return { ...committed, mode: "commit-reveal" };
  }
  try {
    const result = await runSolveProof(ctx, input, options, payer, identity, first, signed);
    reportOutcome(
      options.onProgress,
      "solve",
      result.alreadyWon ? "not-sent" : "landed",
      result.signatures,
    );
    if (options.waitForFinalization) await result.finalized;
    return result;
  } catch (error) {
    if (error instanceof OutcomeUnknownError) {
      reportOutcome(
        options.onProgress,
        "solve",
        "unknown",
        error.attempts.map((a) => a.signature),
      );
    } else {
      reportOutcome(options.onProgress, "solve", "failed", signed);
    }
    throw error;
  }
}

async function runSolveProof(
  ctx: SdkContext,
  input: SolveInput,
  options: ActionOptions,
  payer: TransactionSigner,
  identity: TransactionSigner,
  first: ProofRead,
  signed: Signature[],
): Promise<ProofSolveResult> {
  const solver = identity.address;
  const bounty = first.bounty;
  const { scheme } = bounty;
  const prover = await solveChecks(ctx, first, input.solution, payer, solver);
  if (!isUploaded(scheme)) {
    return proveAndSubmit(ctx, input, options, payer, identity, bounty, prover, signed, false);
  }
  // One `solve` of this client at a time writes this wallet's upload on the bounty.
  const release = claimUpload(ctx, bounty.address, solver);
  try {
    return await proveAndSubmit(ctx, input, options, payer, identity, bounty, prover, signed, true);
  } finally {
    release();
  }
}

/** Whether the scheme's proof is uploaded before it is submitted (spec 7.5). */
export function isUploaded(scheme: number): boolean {
  return proofScheme(scheme)?.uploaded === true;
}

/** Steps 2 to 4 of `solve` in proof mode. */
async function proveAndSubmit(
  ctx: SdkContext,
  input: SolveInput,
  options: ActionOptions,
  payer: TransactionSigner,
  identity: TransactionSigner,
  bounty: BountyAccount,
  prover: SolutionProver,
  signed: Signature[],
  uploaded: boolean,
): Promise<ProofSolveResult> {
  const solver = identity.address;
  const { scheme, boxSide } = bounty;
  reportProving(options.onProgress, { type: "proving", action: "solve", scheme, boxSide });
  const { proof, provingMs } = await runProver(
    prover,
    bounty,
    input.solution,
    solver,
    options.signal,
  );
  reportProving(options.onProgress, {
    type: "proved",
    action: "solve",
    scheme,
    boxSide,
    provingMs,
    proofBytes: proof.length,
  });

  const record = await deriveWinnerRecord(bounty.address, solver, ctx.program);
  const common = {
    mode: "proof" as const,
    prize: bounty.prizePerWinner,
    scheme,
    provingMs,
    proofBytes: proof.length,
    winnerRecord: record.address,
  };
  const earlierWin = (): ProofSolveResult => ({
    ...common,
    signature: null,
    slot: null,
    signatures: [...signed],
    feeLamports: 0n,
    finalized: Promise.resolve(null),
    alreadyWon: true,
  });
  const track: ProgressCallback = (report) => {
    if (report.type === "signed") signed.push(report.signature);
    options.onProgress?.(report);
  };
  const feeCap =
    options.maxPriorityFeeLamports ??
    defaultFeeCap(bounty.asset === 0 ? "sol" : "token", bounty.prizePerWinner);
  /** Lands one submission of the proof, signed again until the expiry. */
  const submit = (): Promise<Landed> =>
    landTransaction(
      ctx.env,
      spec(
        ctx,
        options,
        "submit-proof",
        {
          feeAccounts: [bounty.address],
          feeCap,
          maxSignings: null,
          anchor: {
            program: ctx.program,
            discriminator: submitDiscriminator(bounty.asset === 0, uploaded),
          },
          onProgress: track,
          async prepare(signing) {
            // Every earlier version can no longer land (spec 7.2 "Signing again"); what shows now
            // is what landed from elsewhere, or the bounty's end (spec 7.5 step 4).
            if (signing > 0 && (await recheckSolve(ctx, bounty, solver)) === "won") {
              throw new EarlierWin();
            }
            return buildSubmitProof(ctx, bounty, identity, payer, uploaded ? null : proof);
          },
          async canSignAgain() {
            return (await readClock(ctx, "confirmed")).now < bounty.revealDeadline;
          },
          deadlineError: () =>
            new WrongPhaseError(
              "solve",
              "BountyExpired",
              "The bounty expired before any version of the proof landed.",
              bounty.revealDeadline,
              null,
              bounty.revealDeadline,
            ),
        },
        payer,
        [identity],
      ),
    );
  const upload: UploadCall = {
    ctx,
    options: { ...options, onProgress: track },
    payer,
    solver: identity,
    bounty,
    feeCap,
    recheck: (slot, others) => recheckSolve(ctx, bounty, solver, slot, others),
  };
  try {
    const landed = uploaded ? await submitFromUpload(upload, proof, submit) : await submit();
    return { ...resultOf(landed), signatures: [...signed], ...common, alreadyWon: false };
  } catch (error) {
    const result = await winBehind(error);
    if (uploaded && (result !== null || closesUpload(error))) await closeAfter(upload);
    if (result !== null) return result;
    throw error;
  }

  /** The success behind an error: a win of this wallet that the call did not land itself. */
  async function winBehind(error: unknown): Promise<ProofSolveResult | null> {
    if (error instanceof EarlierWin) return earlierWin();
    // `AlreadyWon` from a simulation or a landing: the record is read again, at or after the slot
    // the failure ran in, and a win of this instance is the call's success (spec 7.5 step 4).
    // `BountyFull` too: the program checks fullness first, so when this wallet's win from
    // elsewhere took the last slot, the failure is `BountyFull`, not `AlreadyWon`.
    if (
      error instanceof TransactionFailedError &&
      (error.stage === "preflight" || error.stage === "execution") &&
      (error.programError?.name === "AlreadyWon" || error.programError?.name === "BountyFull")
    ) {
      let won = false;
      try {
        // With its own time for failed reads: the landing may have spent the call's.
        const { budget: _spent, ...fresh } = ctx;
        const reread = scope(fresh, options.signal);
        won = (await recheckSolve(reread, bounty, solver, error.slot ?? undefined)) === "won";
      } catch {
        // Unreadable, aborted, or the bounty is gone without this wallet's record: the failure stands.
      }
      if (won) return earlierWin();
    }
    return null;
  }
}

function submitDiscriminator(sol: boolean, uploaded: boolean): number {
  if (uploaded) {
    return sol
      ? SUBMIT_UPLOADED_PROOF_SOL_DISCRIMINATOR
      : SUBMIT_UPLOADED_PROOF_TOKEN_DISCRIMINATOR;
  }
  return sol ? SUBMIT_PROOF_SOL_DISCRIMINATOR : SUBMIT_PROOF_TOKEN_DISCRIMINATOR;
}

/**
 * Writes the proof to its upload and submits it from there (spec 7.5 "Proofs that are uploaded").
 *
 * @throws EarlierWin when this wallet has won meanwhile, and the errors of the steps.
 */
async function submitFromUpload(
  call: UploadCall,
  proof: Uint8Array,
  submit: () => Promise<Landed>,
): Promise<Landed> {
  const upload = await ProofUpload.of(call, proof);
  for (let refused: unknown = null; ; ) {
    const written = await upload.write();
    if (written === "won") throw new EarlierWin();
    // The verifier refused the bytes the upload holds, and they are the proof's.
    if (refused !== null && !written.changed) throw refused;
    try {
      return await submit();
    } catch (error) {
      const name = programErrorOf(error);
      const gone = error instanceof TransactionFailedError && isWrongOwner(error.failure);
      if (name !== "InvalidProof" && name !== "InvalidProofLength" && !gone) throw error;
      // A late write of an earlier call, or another client, may have changed or closed the upload
      // after the last look.
      const slot = error instanceof TransactionFailedError ? error.slot : null;
      if (slot != null) upload.landed(slot);
      refused = error;
    }
  }
}

/**
 * Reads the Bounty and the winner record again (spec 7.5 step 4): `won` when this wallet has won
 * the instance `bounty`, else what was read, when the call can go on. `others` are more accounts to
 * read in the same request.
 *
 * @throws InvalidAccountError "not-found" when the bounty is gone or another instance holds its
 * address, InvalidStateError "bounty-full" when the last slot went to someone else,
 * WrongPhaseError "BountyExpired" when the expiry passed or the prizes were refunded.
 */
async function recheckSolve(
  ctx: SdkContext,
  bounty: BountyAccount,
  solver: Address,
  minContextSlot?: bigint,
  others: readonly Address[] = [],
): Promise<"won" | ProofRead> {
  let now: ProofRead;
  try {
    now = await readProofState(ctx, bounty.address, solver, "confirmed", minContextSlot, others);
  } catch (error) {
    if (!isAbsent(error)) throw error;
    // The bounty is gone; the record outlives it, and says whether this wallet won it.
    const record = await readWinnerRecord(ctx, bounty.address, solver, "confirmed");
    if (wonThisInstance(bounty, record)) return "won";
    throw error;
  }
  if (wonThisInstance(bounty, now.record)) return "won";
  if (now.bounty.createdSlot !== bounty.createdSlot) {
    throw new InvalidAccountError(
      bounty.address,
      "not-found",
      `The bounty this proof was made for was closed, and another bounty now holds its address ${bounty.address}.`,
    );
  }
  if (now.bounty.winnersLen >= now.bounty.maxWinners) {
    throw new InvalidStateError(
      "bounty-full",
      "The last prize of this bounty went to another solver before this proof landed.",
      "BountyFull",
    );
  }
  if (now.bounty.refunded || now.clock.now >= now.bounty.revealDeadline) {
    throw new WrongPhaseError(
      "solve",
      "BountyExpired",
      "The bounty expired before any version of the proof landed.",
      now.clock.now,
      null,
      now.bounty.revealDeadline,
    );
  }
  return now;
}
