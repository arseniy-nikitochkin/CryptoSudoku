/**
 * The transport the app gives the SDK, wrapped for three things the SDK does
 * not do or report:
 * - the genesis gate (spec 8 "Genesis hash"): no request goes out until the
 *   endpoint is confirmed as devnet; a request refused by the gate is not
 *   repeated;
 * - a read the node refused for its rate limit, with the pause it named (spec 8
 *   "Refreshing");
 * - the instructions of each transaction sent, by signature, read from the
 *   message bytes, so that a failure names the instruction that failed and a
 *   landed transaction its checks (spec 8 "Showing what happens on-chain").
 *
 * The RPC transport puts a `Retry-After` header into `retryAfterMs`. A browser
 * shows that header to a page only when the endpoint lists it in
 * `Access-Control-Expose-Headers`; otherwise the pause is unknown and the
 * refresh waits the 10 seconds of spec 8.
 */

import type { Signature, Transaction } from "@solana/kit";
import {
  type Read,
  type ReadOptions,
  type Transport,
  TransportReadError,
  TransportSendError,
} from "@sudoku-bounty/sdk";
import { decodeMessage, type MessageInstruction } from "./message.ts";

/** Hears what the wrapped transport sees. */
export interface TransportObserver {
  /** A read was refused for the node's rate limit; `retryAfterMs` is the pause it named, or null. */
  rateLimited(retryAfterMs: number | null): void;
}

/** A transaction this transport sent, as read from its message. */
export interface SentMessage {
  readonly instructions: readonly MessageInstruction[];
  /** Accounts listed in the message. */
  readonly accounts: number;
  readonly signers: number;
  /** The serialized transaction: its signatures and message. */
  readonly sizeBytes: number;
}

/** A wrapped transport and what it recorded. */
export interface ObservedTransport {
  readonly transport: Transport;
  /** The instructions of a transaction this transport sent, or null when it sent none with this signature. */
  instructionsOf(signature: string): readonly MessageInstruction[] | null;
  /** A transaction this transport sent, or null; also null when its message could not be read. */
  sentOf(signature: string): SentMessage | null;
  /** Hears each signature as its transaction goes out, before the node answers. */
  onSend(listener: (signature: string) => void): () => void;
}

/** Transactions remembered for naming a failure. */
const REMEMBERED = 256;

function rateLimit(error: unknown): { limited: boolean; retryAfterMs: number | null } {
  if (error instanceof TransportReadError) {
    return { limited: error.reason === "rate-limited", retryAfterMs: error.retryAfterMs };
  }
  const candidate = error as { retryAfterMs?: unknown; context?: { statusCode?: unknown } } | null;
  const status = candidate?.context?.statusCode;
  const asked = typeof candidate?.retryAfterMs === "number" ? candidate.retryAfterMs : null;
  return { limited: status === 429, retryAfterMs: asked };
}

/**
 * Wraps `inner`. `gate` resolves once the endpoint is confirmed as devnet and
 * rejects otherwise; every request waits for it.
 */
export function observeTransport(
  inner: Transport,
  observer: TransportObserver,
  gate: () => Promise<void>,
): ObservedTransport {
  const sent = new Map<string, SentMessage | null>();
  const sendListeners = new Set<(signature: string) => void>();
  const note = (error: unknown) => {
    const { limited, retryAfterMs } = rateLimit(error);
    if (limited) observer.rateLimited(retryAfterMs);
  };
  const watch = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      await gate();
    } catch (cause) {
      // A refusal: the SDK does not repeat it.
      throw new TransportReadError("refused", "The RPC endpoint is not confirmed as devnet.", {
        cause,
      });
    }
    try {
      return await call();
    } catch (error) {
      note(error);
      throw error;
    }
  };
  const record = (transaction: Transaction, signature: Signature) => {
    if (sent.has(signature)) return;
    const decoded = decodeMessage(transaction.messageBytes);
    const signatures = Object.keys(transaction.signatures).length;
    sent.set(
      signature,
      decoded === null
        ? null
        : {
            instructions: decoded.instructions,
            accounts: decoded.staticAccounts,
            signers: decoded.signers,
            // A compact length (one byte below 128), the signatures, the message.
            sizeBytes: 1 + 64 * signatures + transaction.messageBytes.length,
          },
    );
    if (sent.size > REMEMBERED) {
      const oldest = sent.keys().next().value;
      if (oldest !== undefined) sent.delete(oldest);
    }
    for (const listener of [...sendListeners]) listener(signature);
  };
  const transport: Transport = {
    getClock: (...args) => watch(() => inner.getClock(...args)),
    getAccount: (...args) => watch(() => inner.getAccount(...args)),
    getAccounts: (...args) => watch(() => inner.getAccounts(...args)),
    getProgramAccounts: (...args) => watch(() => inner.getProgramAccounts(...args)),
    getLatestBlockhash: (...args) => watch(() => inner.getLatestBlockhash(...args)),
    getFinalizedBlock: (...args) => watch(() => inner.getFinalizedBlock(...args)),
    async sendTransaction(transaction, signature, options) {
      try {
        await gate();
      } catch (cause) {
        // Refused before it left this page: nothing was forwarded.
        throw new TransportSendError("rejected", "The RPC endpoint is not confirmed as devnet.", {
          cause,
        });
      }
      record(transaction, signature);
      return inner.sendTransaction(transaction, signature, options);
    },
    getSignatureStatuses: (...args) => watch(() => inner.getSignatureStatuses(...args)),
    getRecentPrioritizationFees: (...args) =>
      watch(() => inner.getRecentPrioritizationFees(...args)),
    getMinimumBalanceForRentExemption: (...args) =>
      watch(() => inner.getMinimumBalanceForRentExemption(...args)),
  };
  return {
    transport,
    instructionsOf: (signature) => {
      const message = sent.get(signature);
      if (message === undefined) return null;
      return message?.instructions ?? [];
    },
    sentOf: (signature) => sent.get(signature) ?? null,
    onSend(listener) {
      sendListeners.add(listener);
      return () => sendListeners.delete(listener);
    },
  };
}

/**
 * `inner` with every account read and clock read answered at or after `floor`:
 * the slot is asked of the node, and an older answer fails as "unavailable",
 * which the SDK repeats like any failed read (spec 7.2 "Old answers").
 */
export function atOrAfter(inner: Transport, floor: bigint): Transport {
  const raise = (options: ReadOptions): ReadOptions =>
    options.minContextSlot !== undefined && options.minContextSlot >= floor
      ? options
      : { ...options, minContextSlot: floor };
  const check = <T>(read: Read<T>): Read<T> => {
    if (read.contextSlot < floor) {
      throw new TransportReadError(
        "unavailable",
        `The node answered at slot ${read.contextSlot}, before slot ${floor}.`,
      );
    }
    return read;
  };
  return {
    ...inner,
    getClock: async (commitment, signal) => check(await inner.getClock(commitment, signal)),
    getAccount: async (address, options) => check(await inner.getAccount(address, raise(options))),
    getAccounts: async (addresses, options) =>
      addresses.length === 0
        ? inner.getAccounts(addresses, options)
        : check(await inner.getAccounts(addresses, raise(options))),
    getProgramAccounts: async (program, filters, options) =>
      check(await inner.getProgramAccounts(program, filters, raise(options))),
  };
}
