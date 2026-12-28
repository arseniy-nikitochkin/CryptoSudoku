/**
 * The Kit signer an action signs with on devnet (spec 8 "Wallet", "Who
 * acts"). A wallet's signer is passed on as it is. The devnet demo key's
 * guarded signer signs only message bytes the app approved
 * (`approveForDemoKey`); the wrapper below approves a transaction only after
 * checking the message it is about to sign, decoded from the bytes, never from
 * the instruction objects that built it:
 * - an action of the app is running for this key;
 * - the key is the fee payer;
 * - no address lookup table is used;
 * - every instruction is this program's, the compute-budget program's, or the
 *   creation of an associated token account.
 * Anything else is refused and nothing is signed. The approval is withdrawn
 * when signing does not happen. These checks guard against the app's own
 * mistakes; the guard itself refuses anything not approved.
 */

import {
  type Address,
  isTransactionPartialSigner,
  type TransactionPartialSigner,
  type TransactionSigner,
} from "@solana/kit";
import { approveForDemoKey } from "../../features/wallet/devnetKey.ts";
import { ChainError } from "../errors.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID, COMPUTE_BUDGET_PROGRAM_ID } from "../program.ts";
import type { Signer } from "../types.ts";
import { decodeMessage } from "./message.ts";

/** The demo key's check refused a transaction: nothing was signed. */
export class DemoKeyCheckError extends Error {
  constructor(reason: string) {
    super(`The devnet demo key does not sign this transaction: ${reason}.`);
    this.name = "DemoKeyCheckError";
  }
}

/** Why the demo key must not sign `messageBytes`, or null when it may. */
export function demoKeyRefusal(
  messageBytes: Uint8Array | ArrayLike<number>,
  key: Address,
  program: Address,
  acting: boolean,
): string | null {
  if (!acting) return "no action of the app is running for it";
  const message = decodeMessage(messageBytes);
  if (message === null || message.version === 1) return "the message cannot be read";
  if (message.feePayer !== key) return "it is not the fee payer";
  if (message.lookupTables > 0) return "the message uses an address lookup table";
  for (const instruction of message.instructions) {
    if (instruction.program === program) continue;
    if (instruction.program === COMPUTE_BUDGET_PROGRAM_ID) continue;
    // Create (no data, or 0) and CreateIdempotent (1).
    const first = instruction.data[0];
    if (
      instruction.program === ASSOCIATED_TOKEN_PROGRAM_ID &&
      instruction.data.length <= 1 &&
      (first === undefined || first === 0 || first === 1)
    ) {
      continue;
    }
    return `it calls ${instruction.program}`;
  }
  return null;
}

function demoSigner(
  inner: TransactionPartialSigner,
  program: Address,
  isActing: (address: Address) => boolean,
): TransactionPartialSigner {
  return Object.freeze({
    address: inner.address,
    async signTransactions(transactions, config) {
      const withdraw: (() => void)[] = [];
      try {
        for (const transaction of transactions) {
          const refusal = demoKeyRefusal(
            transaction.messageBytes,
            inner.address,
            program,
            isActing(inner.address),
          );
          if (refusal !== null) throw new DemoKeyCheckError(refusal);
          withdraw.push(approveForDemoKey(transaction.messageBytes));
        }
        return await inner.signTransactions(transactions, config);
      } finally {
        // The guard spends an approval when it signs; one left over is withdrawn.
        for (const undo of withdraw) undo();
      }
    },
  } satisfies TransactionPartialSigner);
}

/**
 * The Kit signers of one gateway's actions. The demo key's wrapper is made
 * once per key object and kept by this instance only, so it checks the
 * actions of this gateway, never those of a gateway created before it.
 */
export class KitSigners {
  private readonly wrapped = new WeakMap<TransactionSigner, TransactionPartialSigner>();
  private readonly program: Address;
  private readonly isActing: (address: Address) => boolean;

  constructor(program: Address, isActing: (address: Address) => boolean) {
    this.program = program;
    this.isActing = isActing;
  }

  /**
   * The Kit signer for `signer`, or a `ChainError` "wallet-unsupported" when it
   * cannot act on devnet: chosen on another network, or without a Kit signer.
   */
  for(signer: Signer): TransactionSigner {
    const inner = signer.transactionSigner;
    if (signer.network !== "devnet" || inner === undefined || inner.address !== signer.address) {
      throw new ChainError({ kind: "wallet-unsupported", address: signer.address });
    }
    if (signer.kind === "wallet") return inner;
    if (!isTransactionPartialSigner(inner)) {
      throw new ChainError({ kind: "wallet-unsupported", address: signer.address });
    }
    const known = this.wrapped.get(inner);
    if (known) return known;
    const made = demoSigner(inner, this.program, this.isActing);
    this.wrapped.set(inner, made);
    return made;
  }
}
