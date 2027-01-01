/**
 * Landing transactions (spec 7.2 "Landing transactions"): sign, send, resend,
 * confirm, and sign again only when the earlier version can no longer land.
 *
 * The rules, as implemented:
 *
 * - A transaction has landed when its signature reaches confirmed commitment,
 *   with or without an error.
 * - A signed transaction is resent unchanged until it lands or can no longer
 *   land. It can no longer land when the finalized block height is past its
 *   last valid block height AND a status query with history search, answered at
 *   or after the slot of that finalized block, finds no status for it.
 * - Only then is the action signed again, with a new blockhash and a price
 *   doubled, within the cap. So within one call two versions never both land.
 * - A read that fails proves nothing. The transport the environment carries
 *   repeats failed reads for up to two minutes (spec 7.2 "Failed reads"; see
 *   `retry.ts`). If the finalized height or the status query still cannot be
 *   read, or the call is aborted after a signature was made, the call ends with
 *   `OutcomeUnknownError` and never signs again.
 * - Only the first send of a signed transaction is simulated, on a state at
 *   least as new as the call has seen; a resend skips the simulation. A
 *   simulation that fails only because the node does not know the blockhash
 *   yet, or has not reached the slot, says nothing: the transaction is sent
 *   again. One that says the transaction was already processed means it
 *   landed: its status is looked up and the call never ends with an error for it.
 * - A transaction that ran out of compute, in the simulation or after landing,
 *   is signed again once with twice the limit; that counts as a signature.
 * - With a separate fee payer the wallet signs first; if what it returns
 *   differs in any byte of the message, the fee payer does not sign and
 *   nothing is sent (`WalletChangedTransactionError`).
 * - Timers can run late: a browser throttles them in a background tab, from
 *   once a second to once a minute. Resends and polls then come later. Nothing
 *   depends on their timing: a transaction is judged expired by block height
 *   and a status query, never by elapsed time, so late timers delay a call and
 *   change no outcome.
 * - If the wallet replaced the blockhash, nothing is sent
 *   (`WalletChangedBlockhashError`). Any other change is sent as returned and
 *   the fee reported is that of the returned transaction.
 */

import {
  type Address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  type Instruction,
  isFullySignedTransaction,
  isTransactionModifyingSigner,
  isTransactionPartialSigner,
  partiallySignTransactionMessageWithSigners,
  pipe,
  type Signature,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Transaction,
  type TransactionSigner,
} from "@solana/kit";
import {
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import { LAMPORTS_PER_SIGNATURE } from "./constants.ts";
import {
  AbortedError,
  isAlreadyProcessed,
  isBlockhashNotFound,
  isComputeExhausted,
  NetworkError,
  OutcomeUnknownError,
  type SignedAttempt,
  SigningFailedError,
  TransactionFailedError,
  type TransactionFailure,
  WalletChangedBlockhashError,
  WalletChangedTransactionError,
  WalletUnsupportedError,
} from "./errors.ts";
import {
  MAX_COMPUTE_UNIT_LIMIT,
  priceForSigning,
  priorityFeeLamports,
  startingPrice,
} from "./fees.ts";
import { COMPUTE_BUDGET_PROGRAM } from "./programs.ts";
import { DEFAULT_READ_TIMEOUT_MS, floorOf, isRetrying, type Marks, withRetries } from "./retry.ts";
import {
  type Commitment,
  percentile75,
  requestTimeout,
  type Scheduler,
  type SignatureStatus,
  type Transport,
  TransportSendError,
} from "./transport.ts";

/** What a transaction is for, in progress reports. */
export type TxLabel =
  | "create-bounty"
  | "commit"
  | "reveal"
  | "reveal-and-claim"
  | "claim"
  | "close-bounty"
  | "close-submission"
  | "submit-proof"
  | "close-winner-record"
  /** Brings a proof upload to the size of the proof, creating it when there is none. */
  | "open-proof-upload"
  /** Writes one part of a proof to its upload. */
  | "write-proof-upload"
  /** Closes a proof upload that won nothing. */
  | "close-proof-upload";

/**
 * One report of the progress callback (spec 7.2 "Progress"). Reports of one
 * transaction share a `txId`. Reports are made in order, except `finalized`,
 * which can arrive after the call has ended.
 */
export type ProgressReport =
  /** A signature was made: the transaction, its blockhash and fee. A second one for a `txId` is a new signature after expiry. */
  | {
      readonly type: "signed";
      readonly txId: string;
      readonly label: TxLabel;
      /** 1 for the first signature of the transaction, 2 for the next, and so on. */
      readonly signing: number;
      readonly signature: Signature;
      readonly blockhash: string;
      readonly lastValidBlockHeight: bigint;
      readonly computeUnitLimit: number;
      /** Micro-lamports per compute unit of the signed transaction. */
      readonly priceMicroLamports: bigint;
      /** Base fee plus priority fee of the signed transaction, in lamports. */
      readonly feeLamports: bigint;
      readonly feePayer: Address;
      /** True when the cap on the priority fee limited the price. */
      readonly capped: boolean;
    }
  /** The node accepted the first send. `preflight` says whether its simulation ran. */
  | {
      readonly type: "sent";
      readonly txId: string;
      readonly signature: Signature;
      readonly preflight: "passed" | "skipped" | "unknown";
    }
  /** An unchanged resend. */
  | {
      readonly type: "resent";
      readonly txId: string;
      readonly signature: Signature;
      readonly resend: number;
    }
  /** The first status at each level: `processed`, `confirmed`, `finalized`. */
  | {
      readonly type: "processed" | "confirmed" | "finalized";
      readonly txId: string;
      readonly signature: Signature;
      readonly slot: bigint;
      readonly computeUnitsConsumed?: bigint;
    }
  /** The transaction can no longer land: the call will sign again or end. */
  | {
      readonly type: "expired";
      readonly txId: string;
      readonly signature: Signature;
      readonly lastValidBlockHeight: bigint;
    }
  /** A failure: refused signature, failed simulation, or a landed error. `landed` says whether a fee was paid. */
  | {
      readonly type: "failed";
      readonly txId: string;
      readonly signature: Signature | null;
      readonly landed: boolean;
      readonly stage: "build" | "signature" | "preflight" | "execution" | "expiry";
      readonly error: TransactionFailure | null;
      readonly message: string;
    }
  /** `solve` in proof mode started proving (spec 7.5). No transaction exists yet. */
  | {
      readonly type: "proving";
      readonly action: string;
      readonly scheme: number;
      readonly boxSide: 2 | 3 | 4;
    }
  /** Proving ended: the time it took, in milliseconds, and the size of the proof in bytes. */
  | {
      readonly type: "proved";
      readonly action: string;
      readonly scheme: number;
      readonly boxSide: 2 | 3 | 4;
      readonly provingMs: number;
      readonly proofBytes: number;
    }
  /**
   * How much of the proof its upload holds, by a read of the upload (spec 7.5 "Proofs that are
   * uploaded"): before each round of writing, and when all of it is there.
   */
  | {
      readonly type: "uploaded";
      readonly action: string;
      /** Parts that are written. */
      readonly written: number;
      /** Parts of the proof, one transaction each. */
      readonly parts: number;
    }
  /** The last report of an action. */
  | {
      readonly type: "outcome";
      readonly action: string;
      /**
       * `landed`: the action's transaction landed. `failed`: it ended with an error. `unknown`: it was
       * signed but it is not known whether it landed. `not-sent`: nothing was sent because nothing was
       * needed, or a win was found that the action did not land itself (`solve`'s `alreadyWon`).
       */
      readonly outcome: "landed" | "failed" | "unknown" | "not-sent";
      readonly signatures: readonly Signature[];
    };

/** Receives progress reports. A throwing callback is ignored. */
export type ProgressCallback = (report: ProgressReport) => void;

/** Everything landing needs besides the transaction. */
export interface LandingEnvironment {
  readonly transport: Transport;
  readonly scheduler: Scheduler;
  /** Milliseconds between status polls. */
  readonly pollMs: number;
  /** Milliseconds a failed read is repeated for before the call gives up (spec 7.2 "Failed reads"). Default two minutes. */
  readonly readTimeoutMs?: number;
  /** The slots the running call has seen: the first send's simulation must reflect them (spec 7.2 "Old answers"). */
  readonly marks?: Marks;
  /** @deprecated Ignored. Failed reads are repeated for `readTimeoutMs` (spec 7.2 "Failed reads"). */
  readonly readRetries?: number;
}

/** One transaction to land. */
export interface LandingSpec {
  readonly label: TxLabel;
  readonly txId: string;
  readonly feePayer: TransactionSigner;
  /**
   * Every signer the transaction's instructions name. They are collected from
   * the instructions' account metas; this list is only checked for being able
   * to sign and be returned (not sign-and-send only).
   */
  readonly signers: readonly TransactionSigner[];
  /**
   * Whether the fee payer is separate from the actor: the wallet then signs alone first and the fee
   * payer signs once, after the comparison (spec 7.2 "What the wallet changed"). Default: separate
   * when no signer is the fee payer.
   */
  readonly separateFeePayer?: boolean;
  /**
   * The instruction the action is about, found by its program and first data
   * byte in the signed message. A failure at a later index is reported with
   * `TransactionFailedError.anchorIndex` set (a claim that follows a reveal).
   */
  readonly anchor?: { readonly program: Address; readonly discriminator: number };
  /** Accounts whose recent prioritization fees set the starting price. */
  readonly feeAccounts: readonly Address[];
  /** The cap on the priority fee in lamports (spec 7.2). */
  readonly feeCap: bigint;
  /** Signatures allowed: a number, or null to sign again until `canSignAgain` says stop. */
  readonly maxSignings: number | null;
  /**
   * Builds the instructions and compute limit for the `signing`th signature (0
   * first). Called before each signature; may read the chain.
   */
  prepare(signing: number): Promise<{ instructions: readonly Instruction[]; computeUnits: number }>;
  /**
   * Whether the unchanged transaction may be resent now. Not asked for a
   * transaction that has a status. Default: always.
   */
  canResend?(): Promise<boolean>;
  /**
   * Asked before signing again: false stops the call with `deadlineError()`,
   * since every earlier version is known to have expired.
   */
  canSignAgain?(): Promise<boolean>;
  /** The error that ends the call when `canSignAgain` says stop. */
  deadlineError?(): Error;
  /**
   * Called with each signature and its last valid block height after signing
   * and before the first send. If it throws, nothing is sent and the call
   * ends with that error.
   */
  beforeSend?(attempt: SignedAttempt): Promise<void>;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ProgressCallback | undefined;
}

/** A transaction that landed without error. */
export interface Landed {
  readonly signature: Signature;
  readonly slot: bigint;
  /** Every signature made for this transaction, the landed one last. */
  readonly signatures: readonly Signature[];
  readonly attempts: readonly SignedAttempt[];
  readonly computeUnitLimit: number;
  readonly feeLamports: bigint;
  readonly computeUnitsConsumed?: bigint | undefined;
  /** Resolves when the transaction is finalized, or with null if it was not seen finalized in time or the call was aborted. Never rejects. */
  readonly finalized: Promise<{ readonly slot: bigint } | null>;
}

export function report(callback: ProgressCallback | undefined, value: ProgressReport): void {
  if (!callback) return;
  try {
    callback(value);
  } catch {
    // A failing callback must not change what the call does.
  }
}

/** Reports the start or the end of proving, or the parts of an upload. */
export function reportProving(
  callback: ProgressCallback | undefined,
  value: Extract<ProgressReport, { type: "proving" | "proved" | "uploaded" }>,
): void {
  report(callback, value);
}

/** Reports the outcome that ends an action. */
export function reportOutcome(
  callback: ProgressCallback | undefined,
  action: string,
  outcome: "landed" | "failed" | "unknown" | "not-sent",
  signatures: readonly Signature[],
): void {
  report(callback, { type: "outcome", action, outcome, signatures });
}

export class ReadFailure extends Error {
  constructor(cause: unknown) {
    super("A read failed.", { cause });
    this.name = "ReadFailure";
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason ?? new Error("aborted");
}

/**
 * The environment with a transport that repeats failed reads (spec 7.2 "Failed reads"). A transport
 * that is wrapped already keeps its own policy, budget and marks; a plain one is wrapped here, for
 * `readTimeoutMs` (default two minutes) in all.
 */
export function repeatingReads(environment: LandingEnvironment, signal: AbortSignal | undefined) {
  if (isRetrying(environment.transport)) return environment;
  return {
    ...environment,
    transport: withRetries(environment.transport, {
      scheduler: environment.scheduler,
      signal,
      timeoutMs: environment.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
      ...(environment.marks === undefined ? {} : { marks: environment.marks }),
    }),
  };
}

/** A read made by the landing loop failed after the transport's repeats. */
export async function read<T>(
  signal: AbortSignal | undefined,
  action: () => Promise<T>,
): Promise<T> {
  throwIfAborted(signal);
  try {
    return await action();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ReadFailure(error);
  }
}

/**
 * The least time a block takes, in milliseconds. A transaction cannot have
 * expired before `blocks left * MIN_BLOCK_MS` has passed since the finalized
 * height was read, so the loop asks for the finalized block only then.
 */
const FEE_READ_TIMEOUT_MS = 15_000;
export const MIN_BLOCK_MS = 300;
export const MAX_QUIET_MS = 60_000;

/**
 * How long the first send, which is simulated, is waited for before it counts as sent, in
 * milliseconds (spec 7.2 "Simulation"). Nothing is resent before it has answered or this time is
 * over.
 */
export const FIRST_SEND_WAIT_MS = 5_000;

/** How a transaction ended: it landed, or it can no longer land. */
export type Resolution =
  { readonly kind: "landed"; readonly status: SignatureStatus } | { readonly kind: "expired" };

/**
 * Polls until `attempt` has landed (a status at confirmed or finalized) or can
 * no longer land (spec 7.2 "Resending"). `onTick` runs each round in which
 * there is no status, to resend. `onStatus` sees each status.
 *
 * @throws ReadFailure when a read fails, or the signal's reason when aborted.
 */
async function resolve(
  environment: LandingEnvironment,
  attempt: SignedAttempt,
  signal: AbortSignal | undefined,
  hooks: {
    onNoStatus?: (round: number) => Promise<void>;
    onStatus?: (status: SignatureStatus) => void;
  },
): Promise<Resolution> {
  const { transport } = environment;
  // Two rules say when the finalized block is read again, whichever comes first:
  // - the slots of the answers: a block takes one slot at most, so once the highest
  //   `contextSlot` seen has moved by the blocks that were left at the last read of
  //   the finalized block, the transaction can have expired. The slots do move while the
  //   loop pauses or a request is held up, which is why this rule is not delayed by rate
  //   limits, slow requests or late timers;
  // - the planned pauses, counted from the scheduler, never from the local clock.
  // The status is asked first and the finalized block after it: the status answer is then
  // at or after the slot of that block (the node's tip is ahead of its finalized block), and
  // the proof of expiry does not wait for another status request.
  let elapsed = 0;
  let nextFinalizedRead = 0;
  let highSlot = 0n;
  let blocksLeft: bigint | null = null;
  let finalizedSlot = 0n;
  // The slot of the first finalized block seen past `lastValidBlockHeight`. From then on every
  // status answer at or after that slot that finds nothing proves the expiry: the finalized block
  // is not read again, so a status node that stays a few slots behind a newer finalized block
  // cannot keep the proof away.
  let expiredAt: bigint | null = null;
  for (let round = 0; ; round++) {
    const answer = await read(signal, () =>
      transport.getSignatureStatuses([attempt.signature], {
        searchTransactionHistory: true,
        // While the expiry waits for its proof, an answer that neither finds nothing at or after it
        // nor shows the transaction confirmed is a failed read: repeated within the call's read
        // time, then the call ends unresolved.
        ...(expiredAt === null ? {} : { minContextSlot: expiredAt }),
      }),
    );
    if (answer.contextSlot > highSlot) highSlot = answer.contextSlot;
    const status = answer.statuses[0] ?? null;
    if (status !== null) {
      hooks.onStatus?.(status);
      if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") {
        return { kind: "landed", status };
      }
    } else if (expiredAt !== null && answer.contextSlot >= expiredAt) {
      return { kind: "expired" };
    }
    // Not confirmed yet: the expiry is looked for, also while a node shows the transaction as
    // processed (a processed status can stay for ever on a node that is behind). Only an answer
    // that finds nothing proves it.
    const slotsSaySo = blocksLeft !== null && highSlot - finalizedSlot >= blocksLeft;
    if (expiredAt === null && (elapsed >= nextFinalizedRead || slotsSaySo)) {
      const finalized = await read(signal, () => transport.getFinalizedBlock());
      if (finalized.slot > highSlot) highSlot = finalized.slot;
      finalizedSlot = finalized.slot;
      blocksLeft = attempt.lastValidBlockHeight - finalized.blockHeight;
      if (blocksLeft < 0n) {
        expiredAt = finalized.slot;
        if (status === null && answer.contextSlot >= expiredAt) return { kind: "expired" };
      }
      // The trigger is set anew from the blocks still left.
      nextFinalizedRead =
        blocksLeft > 0n
          ? elapsed + Math.min(MAX_QUIET_MS, Number(blocksLeft) * MIN_BLOCK_MS)
          : elapsed + environment.pollMs;
    }
    // Resends go out only while there is no status.
    if (status === null) await hooks.onNoStatus?.(round);
    await environment.scheduler.sleep(environment.pollMs, signal);
    elapsed += environment.pollMs;
  }
}

/** Reads of the compute budget settings and the blockhash in a signed transaction. */
export interface SignedInspection {
  readonly blockhash: string | null;
  readonly computeUnitLimit: number | null;
  readonly priceMicroLamports: bigint | null;
  readonly signatureCount: number | null;
}

/** Reads what a signed transaction commits to, from its message bytes. Null fields when the message cannot be read. */
export function inspectSigned(transaction: Transaction): SignedInspection {
  try {
    const compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    if (compiled.version === 1) {
      return {
        blockhash: null,
        computeUnitLimit: null,
        priceMicroLamports: null,
        signatureCount: null,
      };
    }
    let limit: number | null = null;
    let price: bigint | null = null;
    for (const instruction of compiled.instructions) {
      if (compiled.staticAccounts[instruction.programAddressIndex] !== COMPUTE_BUDGET_PROGRAM) {
        continue;
      }
      const data = instruction.data;
      if (data === undefined || data.length === 0) continue;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      if (data[0] === 2 && data.length === 5) limit = view.getUint32(1, true);
      if (data[0] === 3 && data.length === 9) price = view.getBigUint64(1, true);
    }
    return {
      blockhash: "lifetimeToken" in compiled ? String(compiled.lifetimeToken) : null,
      computeUnitLimit: limit,
      priceMicroLamports: price,
      signatureCount: compiled.header.numSignerAccounts,
    };
  } catch {
    return {
      blockhash: null,
      computeUnitLimit: null,
      priceMicroLamports: null,
      signatureCount: null,
    };
  }
}

/** The index of the first instruction of `program` whose data starts with `discriminator` in a signed transaction, or null. */
export function findInstructionIndex(
  transaction: Transaction,
  program: Address,
  discriminator: number,
): number | null {
  try {
    const compiled = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    if (compiled.version === 1) return null;
    const index = compiled.instructions.findIndex(
      (instruction) =>
        compiled.staticAccounts[instruction.programAddressIndex] === program &&
        instruction.data !== undefined &&
        instruction.data[0] === discriminator,
    );
    return index < 0 ? null : index;
  } catch {
    return null;
  }
}

export function assertSignersCanReturn(signers: readonly TransactionSigner[]): void {
  for (const signer of signers) {
    if (!isTransactionModifyingSigner(signer) && !isTransactionPartialSigner(signer)) {
      throw new WalletUnsupportedError(signer.address);
    }
  }
}

export function alreadyProcessedMessage(error: Error): boolean {
  return /already (been )?processed/i.test(error.message);
}

/** Whether two byte arrays hold the same bytes. */
export function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Has the fee payer sign a transaction the identity's wallet has signed. The
 * fee payer signs only the exact message it was shown.
 *
 * @throws SigningFailedError, WalletChangedTransactionError, AbortedError.
 */
async function signAsFeePayer(
  transaction: Transaction,
  payer: TransactionSigner,
  signal: AbortSignal | undefined,
): Promise<Transaction> {
  const config = signal ? { abortSignal: signal } : undefined;
  if (isTransactionPartialSigner(payer)) {
    const [dictionary] = await payer.signTransactions([transaction as never], config);
    const signature = dictionary?.[payer.address];
    if (!signature) throw new SigningFailedError("The fee payer did not sign the transaction.");
    return Object.freeze({
      ...transaction,
      signatures: { ...transaction.signatures, [payer.address]: signature },
    });
  }
  if (isTransactionModifyingSigner(payer)) {
    const [modified] = await payer.modifyAndSignTransactions([transaction as never], config);
    if (!modified || !sameBytes(modified.messageBytes, transaction.messageBytes)) {
      throw new WalletChangedTransactionError("fee payer");
    }
    return modified;
  }
  throw new WalletUnsupportedError(payer.address);
}

/**
 * The instructions with every account that carries `signer` as its signer turned into a plain
 * account of the same address and role, so that signing through the instructions' signers never
 * asks `signer` for a signature.
 */
export function withoutSigner(
  instructions: readonly Instruction[],
  signer: TransactionSigner,
): readonly Instruction[] {
  return instructions.map((instruction) => {
    const accounts = instruction.accounts;
    if (accounts === undefined) return instruction;
    return {
      ...instruction,
      accounts: accounts.map((account) =>
        "signer" in account && (account.signer as TransactionSigner).address === signer.address
          ? { address: account.address, role: account.role }
          : account,
      ),
    };
  });
}

/**
 * Lands one transaction, signing again only after the earlier version can no
 * longer land. See the module comment for the rules.
 *
 * @throws TransactionFailedError for a refused signature, a failed simulation,
 * a landed error, or when no version landed within the allowed signatures.
 * @throws WalletUnsupportedError, WalletChangedBlockhashError, SigningFailedError
 * before anything is sent.
 * @throws OutcomeUnknownError when the call stopped with a signed transaction
 * that may still land.
 * @throws AbortedError when aborted with nothing in flight, or whatever
 * `deadlineError` and `beforeSend` throw.
 */
export async function landTransaction(
  given: LandingEnvironment,
  spec: LandingSpec,
): Promise<Landed> {
  const environment = repeatingReads(given, spec.signal);
  const { transport } = environment;
  const attempts: SignedAttempt[] = [];
  const { signal, onProgress, txId, label } = spec;
  assertSignersCanReturn([spec.feePayer, ...spec.signers]);

  let start: bigint | null = null;
  // Signings so far, signings that were made because an earlier version expired (they raise the
  // price), and whether the compute limit was already doubled once.
  let expiries = 0;
  let limitRaised = false;
  const separatePayer =
    spec.separateFeePayer ??
    !spec.signers.some((signer) => signer.address === spec.feePayer.address);

  const unknown = (cause: unknown): OutcomeUnknownError => new OutcomeUnknownError(attempts, cause);

  for (let signing = 0; ; signing++) {
    if (spec.maxSignings !== null && signing >= spec.maxSignings) {
      const message = `No version of the transaction landed after ${signing} signatures; each expired.`;
      report(onProgress, {
        type: "failed",
        txId,
        signature: attempts.at(-1)?.signature ?? null,
        landed: false,
        stage: "expiry",
        error: null,
        message,
      });
      throw new TransactionFailedError(message, {
        signature: attempts.at(-1)?.signature ?? null,
        landed: false,
        stage: "expiry",
        failure: null,
      });
    }
    if (signal?.aborted) throw new AbortedError({ cause: signal.reason });
    if (signing > 0 && spec.canSignAgain && !(await spec.canSignAgain())) {
      throw (
        spec.deadlineError?.() ??
        new TransactionFailedError("The deadline passed before any version landed.", {
          signature: attempts.at(-1)?.signature ?? null,
          landed: false,
          stage: "expiry",
          failure: null,
        })
      );
    }

    const built = await spec.prepare(signing);
    const prepared = limitRaised
      ? { ...built, computeUnits: Math.min(MAX_COMPUTE_UNIT_LIMIT, built.computeUnits * 2) }
      : built;

    if (start === null) {
      // The price is an input, not evidence about a transaction: the read is repeated for a
      // short time, and when it still fails the price starts at its floor (and doubles with each
      // new signature), so a lasting failure delays a call by seconds, never by minutes.
      let fees: readonly bigint[] = [];
      try {
        fees = await withRetries(transport, {
          scheduler: environment.scheduler,
          signal,
          timeoutMs: FEE_READ_TIMEOUT_MS,
        }).getRecentPrioritizationFees(spec.feeAccounts);
      } catch (cause) {
        if (cause instanceof AbortedError || signal?.aborted) throw new AbortedError({ cause });
      }
      start = startingPrice(percentile75(fees));
    }
    const price = priceForSigning(start, expiries, prepared.computeUnits, spec.feeCap);
    const wanted = start * 2n ** BigInt(expiries);

    let blockhash: Awaited<ReturnType<Transport["getLatestBlockhash"]>>;
    try {
      blockhash = await transport.getLatestBlockhash("confirmed");
    } catch (cause) {
      if (cause instanceof AbortedError) throw cause;
      throw new NetworkError("The latest blockhash could not be read.", { cause });
    }

    const instructions = [
      getSetComputeUnitLimitInstruction({ units: prepared.computeUnits }),
      getSetComputeUnitPriceInstruction({ microLamports: price }),
      ...prepared.instructions,
    ];
    const lifetime = {
      blockhash: blockhash.blockhash as Parameters<
        typeof setTransactionMessageLifetimeUsingBlockhash
      >[0]["blockhash"],
      lastValidBlockHeight: blockhash.lastValidBlockHeight,
    };

    let signed: Transaction;
    try {
      if (!separatePayer) {
        const message = pipe(
          createTransactionMessage({ version: "legacy" }),
          (m) => setTransactionMessageFeePayerSigner(spec.feePayer, m),
          (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
          (m) => appendTransactionMessageInstructions(instructions, m),
        );
        signed = await partiallySignTransactionMessageWithSigners(
          message,
          signal ? { abortSignal: signal } : undefined,
        );
      } else {
        // A separate fee payer: the wallet signs first, and the fee payer signs only a message
        // that is byte for byte the one built here (spec 6 row 31).
        const message = pipe(
          createTransactionMessage({ version: "legacy" }),
          (m) => setTransactionMessageFeePayer(spec.feePayer.address, m),
          (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
          // The fee payer signs once, after the comparison below, also when it appears as a signer
          // of an instruction (a token account it pays for): in the wallet's pass it must not sign.
          (m) =>
            appendTransactionMessageInstructions(withoutSigner(instructions, spec.feePayer), m),
        );
        const expected = compileTransaction(message).messageBytes;
        const walletSigned = await partiallySignTransactionMessageWithSigners(
          message,
          signal ? { abortSignal: signal } : undefined,
        );
        if (!sameBytes(walletSigned.messageBytes, expected)) {
          throw new WalletChangedTransactionError("wallet");
        }
        signed = await signAsFeePayer(walletSigned, spec.feePayer, signal);
      }
    } catch (cause) {
      if (cause instanceof WalletChangedTransactionError) throw cause;
      if (cause instanceof WalletUnsupportedError) throw cause;
      if (signal?.aborted) throw new AbortedError({ cause });
      const wrapped =
        cause instanceof SigningFailedError
          ? cause
          : new SigningFailedError("The wallet did not sign the transaction.", { cause });
      report(onProgress, {
        type: "failed",
        txId,
        signature: null,
        landed: false,
        stage: "signature",
        error: null,
        message: wrapped.message,
      });
      throw wrapped;
    }
    if (!isFullySignedTransaction(signed)) {
      const wrapped = new SigningFailedError(
        "The signers did not provide every signature the transaction needs.",
      );
      report(onProgress, {
        type: "failed",
        txId,
        signature: null,
        landed: false,
        stage: "signature",
        error: null,
        message: wrapped.message,
      });
      throw wrapped;
    }

    const inspected = inspectSigned(signed);
    if (inspected.blockhash !== blockhash.blockhash) {
      throw new WalletChangedBlockhashError(blockhash.blockhash, inspected.blockhash);
    }
    const signature = getSignatureFromTransaction(signed);
    const anchorIndex = spec.anchor
      ? findInstructionIndex(signed, spec.anchor.program, spec.anchor.discriminator)
      : null;
    // Compute that runs out after the anchor instruction (the reveal) does not double the limit:
    // the caller signs the anchor again alone, at once, with its own limit (spec 7.2 "A claim that
    // fails"). Only when the anchor itself runs out are both signed again with twice the limit.
    const afterAnchor = (failure: TransactionFailure | null): boolean =>
      anchorIndex !== null &&
      failure?.instructionIndex !== null &&
      failure?.instructionIndex !== undefined &&
      failure.instructionIndex > anchorIndex;
    const attempt: SignedAttempt = {
      signature,
      lastValidBlockHeight: blockhash.lastValidBlockHeight,
    };
    attempts.push(attempt);

    const reportedLimit = inspected.computeUnitLimit ?? prepared.computeUnits;
    const reportedPrice = inspected.priceMicroLamports ?? price;
    const feeLamports =
      BigInt(inspected.signatureCount ?? 1) * LAMPORTS_PER_SIGNATURE +
      priorityFeeLamports(reportedPrice, reportedLimit);
    report(onProgress, {
      type: "signed",
      txId,
      label,
      signing: signing + 1,
      signature,
      blockhash: blockhash.blockhash,
      lastValidBlockHeight: blockhash.lastValidBlockHeight,
      computeUnitLimit: reportedLimit,
      priceMicroLamports: reportedPrice,
      feeLamports,
      feePayer: spec.feePayer.address,
      capped: price < wanted,
    });

    if (spec.beforeSend) {
      try {
        await spec.beforeSend(attempt);
      } catch (error) {
        // Nothing was sent for this signature. Every earlier one is known to have expired.
        attempts.pop();
        throw error;
      }
    }

    // The first send, which is simulated, is waited for up to FIRST_SEND_WAIT_MS, and nothing is
    // resent before it has answered or that time is over (spec 7.2 "Simulation"). A simulation
    // that fails within that time ends the attempt: nothing of this version was sent, so signing
    // again, or failing with `landed: false`, cannot put two versions on the chain. After that
    // time the transaction counts as sent, and a failed simulation that arrives later is ignored:
    // a resend may have taken it to the chain, so only its status or its expiry decides. Any other
    // failure of the first send leaves it unknown whether the node took the transaction, and the
    // loop resends and watches the status (spec 7.2 "Failed reads").
    /** Ends the attempt when the simulation of the first send failed in time: signs again or throws. */
    const failedSimulation = (error: TransportSendError): void => {
      if (isComputeExhausted(error.failure) && !limitRaised && !afterAnchor(error.failure)) {
        // A limit that is too low: sign again once with twice the limit (spec 7.2).
        limitRaised = true;
        report(onProgress, {
          type: "failed",
          txId,
          signature,
          landed: false,
          stage: "preflight",
          error: error.failure,
          message: "The simulation ran out of compute; signing again with twice the limit.",
        });
        return;
      }
      const wrapped = new TransactionFailedError(
        `The transaction failed its simulation: ${error.failure?.summary ?? error.message}`,
        {
          signature,
          landed: false,
          stage: "preflight",
          failure: error.failure,
          anchorIndex,
          cause: error,
        },
      );
      report(onProgress, {
        type: "failed",
        txId,
        signature,
        landed: false,
        stage: "preflight",
        error: error.failure,
        message: wrapped.message,
      });
      throw wrapped;
    };
    let simulationFailed: TransportSendError | null = null;
    let counted = false;
    // Once the version has landed or expired nothing about its sends is reported any more, and the
    // sends still outstanding are given up (their answers cannot change the outcome).
    let closed = false;
    const sends = new AbortController();
    const sendReport = (event: ProgressReport) => {
      if (!closed) report(onProgress, event);
    };
    const firstSend = (async () => {
      try {
        const seen = environment.marks ? floorOf(environment.marks, "confirmed") : 0n;
        const sent = await transport.sendTransaction(signed, signature, {
          simulate: true,
          signal: sends.signal,
          ...(seen > 0n ? { minContextSlot: seen } : {}),
        });
        sendReport({ type: "sent", txId, signature, preflight: sent.preflight });
      } catch (error) {
        if (
          error instanceof TransportSendError &&
          error.sendKind === "preflight-failed" &&
          !isBlockhashNotFound(error.failure) &&
          !isAlreadyProcessed(error.failure) &&
          !alreadyProcessedMessage(error)
        ) {
          if (!counted) simulationFailed = error;
          return;
        }
        sendReport({ type: "sent", txId, signature, preflight: "unknown" });
      }
    })();
    {
      const stop = new AbortController();
      try {
        await Promise.race([
          firstSend,
          requestTimeout(environment.scheduler, FIRST_SEND_WAIT_MS, stop.signal).catch(() => {}),
        ]);
      } finally {
        stop.abort();
      }
    }
    counted = true;
    if (simulationFailed !== null) {
      failedSimulation(simulationFailed);
      continue;
    }

    let resends = 0;
    const seen = new Set<string>();
    let resolution: Resolution;
    try {
      resolution = await resolve(environment, attempt, signal, {
        onStatus(status) {
          const stages: Commitment[] = ["processed", "confirmed", "finalized"];
          const reached = stages.indexOf(status.confirmationStatus);
          for (const [index, stage] of stages.entries()) {
            if (index > reached || seen.has(stage)) continue;
            seen.add(stage);
            report(onProgress, {
              type: stage as "processed" | "confirmed" | "finalized",
              txId,
              signature,
              slot: status.slot,
              ...(status.computeUnitsConsumed === undefined
                ? {}
                : { computeUnitsConsumed: status.computeUnitsConsumed }),
            });
          }
        },
        async onNoStatus(round) {
          if (round % 2 === 1) return;
          if (spec.canResend && !(await spec.canResend())) return;
          // Not awaited: an earlier send that gets no answer does not hold back the next resend
          // or the status polls, and a resend that fails changes nothing (the status decides).
          transport
            .sendTransaction(signed, signature, { simulate: false, signal: sends.signal })
            .then(
              () => {
                resends++;
                sendReport({ type: "resent", txId, signature, resend: resends });
              },
              () => {},
            );
        },
      });
    } catch (error) {
      closed = true;
      throw unknown(error instanceof ReadFailure ? (error.cause ?? error) : error);
    }
    closed = true;
    sends.abort();
    if (resolution.kind === "expired") {
      report(onProgress, {
        type: "expired",
        txId,
        signature,
        lastValidBlockHeight: attempt.lastValidBlockHeight,
      });
      expiries++;
      continue;
    }

    const { status } = resolution;
    if (
      status.err !== null &&
      isComputeExhausted(status.err) &&
      !limitRaised &&
      !afterAnchor(status.err)
    ) {
      limitRaised = true;
      report(onProgress, {
        type: "failed",
        txId,
        signature,
        landed: true,
        stage: "execution",
        error: status.err,
        message: "The transaction ran out of compute; signing again with twice the limit.",
      });
      continue;
    }
    if (status.err !== null) {
      const wrapped = new TransactionFailedError(
        `The transaction landed with an error: ${status.err.summary}`,
        {
          signature,
          landed: true,
          stage: "execution",
          failure: status.err,
          anchorIndex,
          slot: status.slot,
        },
      );
      report(onProgress, {
        type: "failed",
        txId,
        signature,
        landed: true,
        stage: "execution",
        error: status.err,
        message: wrapped.message,
      });
      throw wrapped;
    }

    const finalized = watchFinalization(
      environment,
      attempt,
      status,
      seen,
      txId,
      signal,
      onProgress,
    );
    return {
      signature,
      slot: status.slot,
      signatures: attempts.map((a) => a.signature),
      attempts: [...attempts],
      computeUnitLimit: reportedLimit,
      feeLamports,
      computeUnitsConsumed: status.computeUnitsConsumed,
      finalized,
    };
  }
}

/** Rounds `watchFinalization` polls before giving up. */
const FINALIZATION_ROUNDS = 120;

async function watchFinalization(
  environment: LandingEnvironment,
  attempt: SignedAttempt,
  landed: SignatureStatus,
  seen: Set<string>,
  txId: string,
  signal: AbortSignal | undefined,
  onProgress: ProgressCallback | undefined,
): Promise<{ slot: bigint } | null> {
  const done = (slot: bigint) => {
    if (!seen.has("finalized")) {
      seen.add("finalized");
      report(onProgress, { type: "finalized", txId, signature: attempt.signature, slot });
    }
    return { slot };
  };
  if (landed.confirmationStatus === "finalized") return done(landed.slot);
  try {
    for (let round = 0; round < FINALIZATION_ROUNDS; round++) {
      await environment.scheduler.sleep(environment.pollMs, signal);
      const answer = await environment.transport.getSignatureStatuses([attempt.signature], {
        searchTransactionHistory: true,
      });
      const status = answer.statuses[0] ?? null;
      if (status?.confirmationStatus === "finalized") return done(status.slot);
    }
  } catch {
    // Aborted or unreadable: finalization stays unreported.
  }
  return null;
}

/**
 * Waits until every attempt has landed or can no longer land, for pending
 * commits (spec 7.2 "Pending commits"). Sends nothing.
 *
 * @returns Whether any of them landed, and the latest slot in which one landed
 * without an error, or null (spec 7.2 "Old answers": a later read of the
 * Submission must reflect that slot).
 * @throws OutcomeUnknownError when a read fails or the signal aborts: they are
 * still unresolved.
 */
export async function settleAttempts(
  given: LandingEnvironment,
  attempts: readonly SignedAttempt[],
  signal: AbortSignal | undefined,
): Promise<{ landed: boolean; slot: bigint | null }> {
  const environment = repeatingReads(given, signal);
  let landed = false;
  let slot: bigint | null = null;
  for (const attempt of attempts) {
    try {
      const resolution = await resolve(environment, attempt, signal, {});
      if (resolution.kind === "landed") {
        landed = true;
        if (resolution.status.err === null && (slot === null || resolution.status.slot > slot)) {
          slot = resolution.status.slot;
        }
      }
    } catch (error) {
      throw new OutcomeUnknownError(
        attempts,
        error instanceof ReadFailure ? (error.cause ?? error) : error,
      );
    }
  }
  return { landed, slot };
}
