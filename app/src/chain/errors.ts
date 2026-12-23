/**
 * Typed errors of every `ChainGateway` action (spec 7.2 "Typed errors").
 * Program failures carry the 5.7 name; the UI writes its own sentence from
 * `detail` and the error table in `program.ts`.
 */

import type { Address } from "@solana/kit";
import {
  type ErrorName,
  type ExternalInstructionName,
  errorInfo,
  type InstructionName,
} from "./program.ts";

/** Why an action failed. */
export type ChainErrorDetail =
  /**
   * The program (or a program it called) rejected an instruction. `landed` is
   * false when the RPC's preflight simulation rejected it, so no fee was paid.
   */
  | {
      readonly kind: "program";
      readonly error: ErrorName;
      readonly code: number | null;
      /** The failing instruction: one of this program's, or of a program the transaction also calls. */
      readonly instruction: InstructionName | ExternalInstructionName;
      readonly instructionIndex: number;
      /** The failing check, where known; on a real network see `checksForError`. */
      readonly checkId: string | null;
      readonly landed: boolean;
      readonly txId: string;
      readonly signature: string | null;
      readonly slot: number | null;
    }
  /**
   * The client's own early check, made before sending so that a mistake costs
   * no fee (spec 7.2 "Early failure"). `error` names the 5.7 error the program
   * would raise, and `checkId` the instruction check it stands in for.
   */
  | {
      readonly kind: "precheck";
      readonly error: ErrorName;
      readonly instruction: InstructionName | null;
      readonly checkId: string | null;
    }
  /** The transaction never landed: its blockhash expired after every resend (spec 7.2 "Landing transactions"). */
  | { readonly kind: "expired"; readonly txId: string; readonly attempts: number }
  /** The transaction cannot be sent: too large, or the fee payer cannot pay the fee. */
  | {
      readonly kind: "transaction";
      readonly error: "TransactionTooLarge" | "InsufficientFundsForFee";
      readonly txId: string;
      readonly sizeBytes: number | null;
    }
  /** The wallet declined to sign. */
  | { readonly kind: "wallet-rejected"; readonly txId: string }
  /** The reveal needs the stored solution and none is in this browser (spec 7.2 "Solution storage"). */
  | { readonly kind: "solution-missing"; readonly bounty: Address; readonly solver: Address }
  | {
      readonly kind: "not-found";
      readonly what: "bounty" | "submission" | "mint" | "winner-record";
      readonly address: Address;
    }
  /** The action was cancelled through its `AbortSignal` before it sent anything. */
  | { readonly kind: "cancelled" }
  /** The devnet gateway: waits for the TypeScript SDK (M7) and the devnet deployment (M8). */
  | {
      readonly kind: "not-wired";
      readonly waitsFor: readonly ["M7", "M8"];
      readonly action: string;
    }
  /** No gateway can run here: on the server, or without WebCrypto or storage. */
  | { readonly kind: "unavailable"; readonly reason: "server" | "crypto" };

function describe(detail: ChainErrorDetail): string {
  switch (detail.kind) {
    case "program":
      return `${detail.instruction} failed with ${detail.error}: ${errorInfo(detail.error).message}`;
    case "precheck":
      return `${detail.error}: ${errorInfo(detail.error).message}`;
    case "expired":
      return `transaction expired after ${detail.attempts} attempts`;
    case "transaction":
      return `${detail.error}: ${errorInfo(detail.error).message}`;
    case "wallet-rejected":
      return "the wallet declined to sign";
    case "solution-missing":
      return "the solution for this bounty is not stored in this browser";
    case "not-found":
      return `${detail.what} ${detail.address} not found`;
    case "cancelled":
      return "cancelled";
    case "not-wired":
      return `${detail.action} on devnet waits for the TypeScript SDK (M7) and the devnet deployment (M8)`;
    case "unavailable":
      return detail.reason === "server"
        ? "the chain gateway runs only in the browser"
        : "WebCrypto is not available";
  }
}

/** The error every gateway action rejects with. */
export class ChainError extends Error {
  readonly detail: ChainErrorDetail;

  constructor(detail: ChainErrorDetail) {
    super(describe(detail));
    this.name = "ChainError";
    this.detail = detail;
  }

  /** The 5.7 name, when the failure has one. */
  get errorName(): ErrorName | null {
    const d = this.detail;
    return d.kind === "program" || d.kind === "precheck" || d.kind === "transaction"
      ? d.error
      : null;
  }
}

/** Rejection of every devnet action until M7 and M8 (spec 8 "A network switch shows devnet as not yet available"). */
export class NotWiredError extends ChainError {
  constructor(action: string) {
    super({ kind: "not-wired", waitsFor: ["M7", "M8"], action });
    this.name = "NotWiredError";
  }
}

/** Whether `value` is a `ChainError`. */
export function isChainError(value: unknown): value is ChainError {
  return value instanceof ChainError;
}
