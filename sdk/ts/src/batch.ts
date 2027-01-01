/**
 * Landing the writes of a proof upload side by side (spec 7.5 "Proofs that are uploaded"), by the
 * rules of spec 7.2 that `landing.ts` follows for one transaction: a version is simulated on its
 * first send only, resent unchanged, and counts as expired only when the finalized block is past
 * its last valid block height and a status query at or after that block's slot finds nothing.
 *
 * One call signs each transaction once, all of them together, on one blockhash, so that a wallet
 * can ask its user once. Whether one that expired is signed again is for the caller, who reads the
 * upload first.
 */

import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getSignatureFromTransaction,
  type Instruction,
  isFullySignedTransaction,
  isTransactionModifyingSigner,
  isTransactionPartialSigner,
  pipe,
  setTransactionMessageFeePayer,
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
  WalletChangedBlockhashError,
  WalletChangedTransactionError,
  WalletUnsupportedError,
} from "./errors.ts";
import { priceForSigning, priorityFeeLamports, startingPrice } from "./fees.ts";
import {
  alreadyProcessedMessage,
  assertSignersCanReturn,
  FIRST_SEND_WAIT_MS,
  inspectSigned,
  type LandingEnvironment,
  MAX_QUIET_MS,
  MIN_BLOCK_MS,
  type ProgressCallback,
  ReadFailure,
  read,
  repeatingReads,
  report,
  sameBytes,
  type TxLabel,
  withoutSigner,
} from "./landing.ts";
import { floorOf } from "./retry.ts";
import {
  type Commitment,
  requestTimeout,
  type SignatureStatus,
  TransportSendError,
} from "./transport.ts";

/** Sends, resends included, between two looks at the statuses (spec 7.5). */
const SENDS_PER_ROUND = 4;
/** Rounds between two sends of one transaction. */
const RESEND_ROUNDS = 2;

/** One transaction to sign and land. */
export interface BatchItem {
  readonly txId: string;
  /** 1 for its first signature, 2 for the next. */
  readonly signing: number;
  /** How many earlier versions expired: they raise the price. */
  readonly expiries: number;
  readonly instructions: readonly Instruction[];
  readonly computeUnits: number;
}

/** What the transactions of a batch share. */
export interface BatchSpec {
  readonly label: TxLabel;
  readonly feePayer: TransactionSigner;
  /** The one signer that the instructions name. */
  readonly wallet: TransactionSigner;
  readonly separateFeePayer: boolean;
  /** The cap on the priority fee of each, in lamports. */
  readonly feeCap: bigint;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ProgressCallback | undefined;
}

/** How one transaction ended. */
export type BatchEnd =
  /** It landed without an error, in this slot. */
  | { readonly kind: "landed"; readonly slot: bigint }
  /** It can no longer land. */
  | { readonly kind: "expired" }
  /** Its simulation failed, or it landed with an error. */
  | { readonly kind: "failed"; readonly error: TransactionFailedError }
  /** It was not sent, because another one failed first. */
  | { readonly kind: "not-sent" };

/** A signed transaction on its way. */
interface Flying {
  readonly index: number;
  readonly txId: string;
  readonly transaction: Transaction;
  readonly attempt: SignedAttempt;
  /** The round of its last send. */
  sentAt: number;
  resends: number;
  readonly seen: Set<string>;
  /** True once it has ended: nothing about its sends is reported any more. */
  closed: boolean;
}

const LEVELS: readonly Commitment[] = ["processed", "confirmed", "finalized"];

/** Whether a status shows that its transaction landed. */
function landed(status: SignatureStatus | null): status is SignatureStatus {
  return status !== null && status.confirmationStatus !== "processed";
}

/**
 * Has one signer sign every transaction in one request.
 *
 * @param expectSame Refuse a changed message.
 */
async function signWith(
  signer: TransactionSigner,
  transactions: readonly Transaction[],
  signal: AbortSignal | undefined,
  expectSame: "wallet" | "fee payer" | null,
): Promise<readonly Transaction[]> {
  const config = signal ? { abortSignal: signal } : undefined;
  if (isTransactionPartialSigner(signer)) {
    const signed = await signer.signTransactions(transactions as never, config);
    return transactions.map((transaction, i) => {
      const signature = signed[i]?.[signer.address];
      if (!signature) throw new SigningFailedError("The wallet did not sign every transaction.");
      return Object.freeze({
        ...transaction,
        signatures: { ...transaction.signatures, [signer.address]: signature },
      });
    });
  }
  if (isTransactionModifyingSigner(signer)) {
    const signed = await signer.modifyAndSignTransactions(transactions as never, config);
    if (signed.length !== transactions.length) {
      throw new SigningFailedError("The wallet did not sign every transaction.");
    }
    if (
      expectSame !== null &&
      signed.some((s, i) => !sameBytes(s.messageBytes, transactions[i]?.messageBytes ?? []))
    ) {
      throw new WalletChangedTransactionError(expectSame);
    }
    return signed;
  }
  throw new WalletUnsupportedError(signer.address);
}

/**
 * Signs each item once, all together, and lands them side by side: at most four sends, resends
 * included, between two looks at their statuses. Returns how each ended, in their order, once all
 * have landed or can no longer land. After a failure nothing more is sent, and those in flight are
 * waited for (spec 7.5); one that ran out of compute stops none of the others.
 *
 * @throws SigningFailedError, WalletUnsupportedError, WalletChangedBlockhashError,
 * WalletChangedTransactionError before anything is sent.
 * @throws OutcomeUnknownError when the call is aborted or reads keep failing with transactions in
 * flight, which it names; AbortedError or NetworkError with none.
 */
export async function landBatch(
  given: LandingEnvironment,
  spec: BatchSpec,
  items: readonly BatchItem[],
): Promise<readonly BatchEnd[]> {
  const { signal, onProgress } = spec;
  const environment = repeatingReads(given, signal);
  const { transport, scheduler, pollMs } = environment;
  assertSignersCanReturn([spec.feePayer, spec.wallet]);
  const ends: BatchEnd[] = items.map(() => ({ kind: "not-sent" }));
  if (items.length === 0) return ends;
  if (signal?.aborted) throw new AbortedError({ cause: signal.reason });

  let blockhash: Awaited<ReturnType<typeof transport.getLatestBlockhash>>;
  try {
    blockhash = await transport.getLatestBlockhash("confirmed");
  } catch (cause) {
    if (cause instanceof AbortedError) throw cause;
    throw new NetworkError("The latest blockhash could not be read.", { cause });
  }
  const queue = (await signAll(spec, items, blockhash)).map((transaction, index): Flying => {
    const item = items[index] as BatchItem;
    const inspected = inspectSigned(transaction);
    if (inspected.blockhash !== blockhash.blockhash) {
      throw new WalletChangedBlockhashError(blockhash.blockhash, inspected.blockhash);
    }
    return {
      index,
      txId: item.txId,
      transaction,
      attempt: {
        signature: getSignatureFromTransaction(transaction),
        lastValidBlockHeight: blockhash.lastValidBlockHeight,
      },
      sentAt: 0,
      resends: 0,
      seen: new Set(),
      closed: false,
    };
  });
  // Signed but never sent: none of them can land.
  if (signal?.aborted) throw new AbortedError({ cause: signal.reason });
  for (const { index, txId, transaction, attempt } of queue) {
    const item = items[index] as BatchItem;
    const inspected = inspectSigned(transaction);
    const limit = inspected.computeUnitLimit ?? item.computeUnits;
    const price = inspected.priceMicroLamports ?? 0n;
    report(onProgress, {
      type: "signed",
      txId,
      label: spec.label,
      signing: item.signing,
      signature: attempt.signature,
      blockhash: blockhash.blockhash,
      lastValidBlockHeight: attempt.lastValidBlockHeight,
      computeUnitLimit: limit,
      priceMicroLamports: price,
      feeLamports:
        BigInt(inspected.signatureCount ?? 1) * LAMPORTS_PER_SIGNATURE +
        priorityFeeLamports(price, limit),
      feePayer: spec.feePayer.address,
      capped: price < startingPrice(0n) * 2n ** BigInt(item.expiries),
    });
  }

  const flying: Flying[] = [];
  const sends = new AbortController();
  let failed = false;
  // The transactions share a blockhash, so they expire together. The slot of the first finalized
  // block seen past its last valid block height: from then on a status answer at or after that slot
  // that finds nothing proves the expiry (see `resolve` in `landing.ts`).
  let expiredAt: bigint | null = null;
  let elapsed = 0;
  let nextFinalizedRead = 0;
  // The latest slot of any answer, and the last finalized block read: the slots say when to read it
  // again as well as the planned pauses do (see `resolve` in `landing.ts`).
  let highSlot = 0n;
  let lastRead: { readonly slot: bigint; readonly left: bigint } | null = null;

  const end = (entry: Flying, how: BatchEnd): void => {
    entry.closed = true;
    ends[entry.index] = how;
    const at = flying.indexOf(entry);
    if (at >= 0) flying.splice(at, 1);
  };
  const fail = (entry: Flying, error: TransactionFailedError): void => {
    report(onProgress, {
      type: "failed",
      txId: entry.txId,
      signature: entry.attempt.signature,
      landed: error.landed,
      stage: error.stage,
      error: error.failure,
      message: error.message,
    });
    // One that ran out of compute needs a higher limit, and stops none of the others.
    if (!isComputeExhausted(error.failure)) failed = true;
    end(entry, { kind: "failed", error });
  };
  const expire = (entry: Flying): void => {
    report(onProgress, {
      type: "expired",
      txId: entry.txId,
      signature: entry.attempt.signature,
      lastValidBlockHeight: entry.attempt.lastValidBlockHeight,
    });
    end(entry, { kind: "expired" });
  };

  /** Sends a group for the first time, and waits up to five seconds for the answers. */
  const sendFirst = async (group: readonly Flying[], round: number): Promise<void> => {
    if (group.length === 0) return;
    const seen = environment.marks ? floorOf(environment.marks, "confirmed") : 0n;
    const refused = new Map<Flying, TransportSendError>();
    // Once the wait is over each counts as sent, and a simulation that fails later is ignored: a
    // resend may have taken the transaction to the chain.
    let counted = false;
    const answers = group.map(async (entry) => {
      entry.sentAt = round;
      flying.push(entry);
      const { txId, attempt } = entry;
      const sent = (preflight: "passed" | "skipped" | "unknown") => {
        if (entry.closed) return;
        report(onProgress, { type: "sent", txId, signature: attempt.signature, preflight });
      };
      try {
        const answer = await transport.sendTransaction(entry.transaction, attempt.signature, {
          simulate: true,
          signal: sends.signal,
          ...(seen > 0n ? { minContextSlot: seen } : {}),
        });
        sent(answer.preflight);
      } catch (error) {
        if (
          error instanceof TransportSendError &&
          error.sendKind === "preflight-failed" &&
          !isBlockhashNotFound(error.failure) &&
          !isAlreadyProcessed(error.failure) &&
          !alreadyProcessedMessage(error)
        ) {
          if (!counted) refused.set(entry, error);
          return;
        }
        sent("unknown");
      }
    });
    const stop = new AbortController();
    try {
      await Promise.race([
        Promise.all(answers),
        requestTimeout(scheduler, FIRST_SEND_WAIT_MS, stop.signal).catch(() => {}),
      ]);
    } finally {
      stop.abort();
    }
    counted = true;
    // The node did not forward these, and nothing else has sent them: they cannot land.
    for (const [entry, error] of refused) {
      fail(
        entry,
        new TransactionFailedError(
          `The transaction failed its simulation: ${error.failure?.summary ?? error.message}`,
          {
            signature: entry.attempt.signature,
            landed: false,
            stage: "preflight",
            failure: error.failure,
            cause: error,
          },
        ),
      );
    }
  };

  /** One look at every transaction in flight: the statuses, then the finalized block when due. */
  const look = async (): Promise<void> => {
    if (flying.length === 0) return;
    const looked = [...flying];
    const answer = await read(signal, () =>
      transport.getSignatureStatuses(
        looked.map((entry) => entry.attempt.signature),
        { searchTransactionHistory: true },
      ),
    );
    if (answer.contextSlot > highSlot) highSlot = answer.contextSlot;
    for (const [i, entry] of looked.entries()) {
      let status = answer.statuses[i] ?? null;
      if (expiredAt !== null && !landed(status)) {
        if (status !== null || answer.contextSlot < expiredAt) {
          // Too old for the proof, or shown as processed only: asked again for this one alone, by
          // the rules of a single transaction, so that a node that stays behind ends the call.
          const wanted = expiredAt;
          const again = await read(signal, () =>
            transport.getSignatureStatuses([entry.attempt.signature], {
              searchTransactionHistory: true,
              minContextSlot: wanted,
            }),
          );
          status = again.statuses[0] ?? null;
        }
        if (status === null) {
          expire(entry);
          continue;
        }
      }
      if (status === null) continue;
      judge(entry, status);
    }
    const slotsSaySo = lastRead !== null && highSlot - lastRead.slot >= lastRead.left;
    if (flying.length === 0 || expiredAt !== null) return;
    if (elapsed < nextFinalizedRead && !slotsSaySo) return;
    // Read after the statuses, so the proof of an expiry waits for the next look.
    const block = await read(signal, () => transport.getFinalizedBlock());
    const left = blockhash.lastValidBlockHeight - block.blockHeight;
    if (left < 0n) expiredAt = block.slot;
    if (block.slot > highSlot) highSlot = block.slot;
    lastRead = { slot: block.slot, left };
    nextFinalizedRead =
      elapsed + Math.max(pollMs, Math.min(MAX_QUIET_MS, Number(left) * MIN_BLOCK_MS));
  };

  const judge = (entry: Flying, status: SignatureStatus): void => {
    const reached = LEVELS.indexOf(status.confirmationStatus);
    for (const [index, level] of LEVELS.entries()) {
      if (index > reached || entry.seen.has(level)) continue;
      entry.seen.add(level);
      report(onProgress, {
        type: level,
        txId: entry.txId,
        signature: entry.attempt.signature,
        slot: status.slot,
        ...(status.computeUnitsConsumed === undefined
          ? {}
          : { computeUnitsConsumed: status.computeUnitsConsumed }),
      });
    }
    if (!landed(status)) return;
    if (status.err === null) {
      end(entry, { kind: "landed", slot: status.slot });
      return;
    }
    fail(
      entry,
      new TransactionFailedError(`The transaction landed with an error: ${status.err.summary}`, {
        signature: entry.attempt.signature,
        landed: true,
        stage: "execution",
        failure: status.err,
        slot: status.slot,
      }),
    );
  };

  /** Sends again, unchanged, up to `limit` transactions that have waited longest. */
  const resend = (limit: number, round: number): void => {
    const due = flying
      .filter((entry) => round - entry.sentAt >= RESEND_ROUNDS)
      .sort((a, b) => a.sentAt - b.sentAt)
      .slice(0, limit);
    for (const entry of due) {
      entry.sentAt = round;
      const { signature } = entry.attempt;
      transport
        .sendTransaction(entry.transaction, signature, { simulate: false, signal: sends.signal })
        .then(
          () => {
            if (entry.closed) return;
            entry.resends++;
            const { txId, resends } = entry;
            report(onProgress, { type: "resent", txId, signature, resend: resends });
          },
          () => {},
        );
    }
  };

  try {
    for (let round = 0; ; round++) {
      // Once the blockhash has expired, one that was not sent cannot land any more.
      const group = expiredAt === null ? queue.splice(0, SENDS_PER_ROUND) : [];
      if (expiredAt !== null) for (const entry of queue.splice(0)) expire(entry);
      await sendFirst(group, round);
      await look();
      // Nothing more is sent after a failure, and what was sent is waited for (spec 7.5).
      if (failed) queue.length = 0;
      if (queue.length === 0 && flying.length === 0) return ends;
      resend(SENDS_PER_ROUND - group.length, round);
      await scheduler.sleep(pollMs, signal);
      elapsed += pollMs;
    }
  } catch (error) {
    const cause = error instanceof ReadFailure ? (error.cause ?? error) : error;
    if (flying.length > 0) {
      throw new OutcomeUnknownError(
        flying.map((entry) => entry.attempt),
        cause,
      );
    }
    if (signal?.aborted) throw new AbortedError({ cause: signal.reason });
    if (error instanceof ReadFailure) {
      throw new NetworkError("The chain could not be read.", { cause });
    }
    throw error;
  } finally {
    for (const entry of flying) entry.closed = true;
    sends.abort();
  }
}

/** Builds and signs every item on one blockhash: the wallet first, then a separate fee payer. */
async function signAll(
  spec: BatchSpec,
  items: readonly BatchItem[],
  blockhash: { readonly blockhash: string; readonly lastValidBlockHeight: bigint },
): Promise<readonly Transaction[]> {
  const { signal, onProgress } = spec;
  const lifetime = blockhash as Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];
  const unsigned = items.map((item): Transaction => {
    const price = priceForSigning(startingPrice(0n), item.expiries, item.computeUnits, spec.feeCap);
    return compileTransaction(
      pipe(
        createTransactionMessage({ version: "legacy" }),
        (m) => setTransactionMessageFeePayer(spec.feePayer.address, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
        (m) =>
          appendTransactionMessageInstructions(
            [
              getSetComputeUnitLimitInstruction({ units: item.computeUnits }),
              getSetComputeUnitPriceInstruction({ microLamports: price }),
              ...withoutSigner(item.instructions, spec.wallet),
            ],
            m,
          ),
      ),
    );
  });
  try {
    let signed = await signWith(
      spec.wallet,
      unsigned,
      signal,
      spec.separateFeePayer ? "wallet" : null,
    );
    if (spec.separateFeePayer) signed = await signWith(spec.feePayer, signed, signal, "fee payer");
    if (!signed.every((transaction) => isFullySignedTransaction(transaction))) {
      throw new SigningFailedError(
        "The signers did not provide every signature the transactions need.",
      );
    }
    return signed;
  } catch (cause) {
    if (cause instanceof WalletChangedTransactionError) throw cause;
    if (cause instanceof WalletUnsupportedError) throw cause;
    if (signal?.aborted) throw new AbortedError({ cause });
    const wrapped =
      cause instanceof SigningFailedError
        ? cause
        : new SigningFailedError("The wallet did not sign the transactions.", { cause });
    for (const { txId } of items) {
      report(onProgress, {
        type: "failed",
        txId,
        signature: null,
        landed: false,
        stage: "signature",
        error: null,
        message: wrapped.message,
      });
    }
    throw wrapped;
  }
}
