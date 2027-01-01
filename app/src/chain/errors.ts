/**
 * Typed errors of every `ChainGateway` action (spec 7.2 "Typed errors").
 * Program failures carry the 5.7 name; the UI writes its own sentence from
 * `detail` and the error table in `program.ts`. A failure that maps to no
 * name the app knows keeps the raw error (spec 8 "the raw error when it maps
 * to none"): the kinds `unknown-program-error`, `token-program-error`,
 * `network` and `client-check`. The simulation never raises those four; an
 * adapter over the SDK on a real network does.
 */

import type { Address } from "@solana/kit";
import type { OperationKind } from "./events.ts";
import {
  type ErrorName,
  type ExternalInstructionName,
  errorInfo,
  type InstructionName,
} from "./program.ts";

/** Why an action failed. */
export type ChainErrorDetail = ChainErrorKind & {
  /**
   * For a proof that is uploaded (spec 7.5): what a run without a win left of the upload.
   * "closed": its account was closed again and the deposit came back. "left": the account may
   * still hold the deposit.
   */
  readonly upload?: "left" | "closed";
  /** With `upload`: the transaction that submits the proof was sent, or may have been. */
  readonly submitSent?: boolean;
};

/** Whether a run of an uploaded proof ended while the transaction that submits it can still land. */
export function submissionMayLand(detail: ChainErrorDetail): boolean {
  return (
    detail.submitSent === true &&
    (detail.kind === "outcome-unknown" || (detail.kind === "network" && detail.mayHaveLanded))
  );
}

/** What went wrong, by kind. */
export type ChainErrorKind =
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
  /**
   * The transaction never landed: its blockhash expired after every resend (spec 7.2 "Landing
   * transactions"). `phaseOver`: the phase it needed ended meanwhile, so it cannot be sent again.
   * `bountyOver`: the bounty was fully won, or closed, meanwhile, which has the same effect.
   * `feePaid`: an earlier version landed as a failure, so a fee was paid and nothing else changed.
   */
  | {
      readonly kind: "expired";
      readonly txId: string;
      readonly attempts: number;
      readonly phaseOver?: boolean;
      readonly bountyOver?: "full" | "gone";
      readonly feePaid?: boolean;
    }
  /**
   * The transaction was refused as a whole: too large, or the fee payer has too little SOL (spec 8
   * "An account that cannot pay"). `landed` when it was refused after it landed, its fee paid.
   */
  | {
      readonly kind: "transaction";
      readonly error:
        | "TransactionTooLarge"
        | "InsufficientFundsForFee"
        | "InsufficientFundsForRent";
      readonly txId: string;
      readonly sizeBytes: number | null;
      readonly landed?: boolean;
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
  /**
   * The action was cancelled before it sent its next transaction or, on the
   * simulation, before that transaction landed: through its `AbortSignal`, or
   * because the gateway was disposed, as when the selected network changes.
   * A transaction that landed earlier in the same action stays landed.
   */
  | { readonly kind: "cancelled" }
  /**
   * A commit from this signer on this bounty is still pending, in this tab or
   * another tab of this browser (spec 8, "A guard on committing again"). Another
   * commit is refused, never queued, and nothing was sent.
   */
  | { readonly kind: "commit-pending"; readonly bounty: Address; readonly solver: Address }
  /**
   * The repeat-commit guard (spec 8): the solver confirmed a commit against one
   * state of their submission, and the chain holds another now. Nothing was
   * sent; the guard asks again.
   */
  | {
      readonly kind: "submission-changed";
      readonly bounty: Address;
      readonly solver: Address;
      /** Hex of the commitment of the Committed submission on this bounty instance now, or null for none. */
      readonly commitment: string | null;
    }
  /**
   * The action was signed and it is not known whether it landed (spec 7.2 "How
   * a call ends", 8 "Devnet"). Never shown as a failure, and never as "nothing
   * was sent". `signatures` are those made for it, in order; `bounty` is the
   * bounty it was for, also for a create.
   */
  | {
      readonly kind: "outcome-unknown";
      readonly action: OperationKind;
      readonly signatures: readonly string[];
      readonly bounty: Address | null;
    }
  /**
   * An earlier create of this creator landed after all: the Bounty is at the
   * address its recorded `id` gives (spec 8 "One deposit per create"). No
   * second bounty was made. The Bounty holds what that earlier create asked
   * for, not this one. `signature` is that of this create when it was signed
   * before the Bounty was seen, else null; `landed` says whether it landed,
   * failed, and paid its fee.
   */
  | {
      readonly kind: "bounty-exists";
      readonly bounty: Address;
      readonly signature: string | null;
      readonly landed: boolean;
    }
  /** Another create of this creator runs in some tab of this browser (spec 8 "One deposit per create"). Nothing was sent. */
  | { readonly kind: "create-pending"; readonly creator: Address }
  /** The wallet can only sign and send by itself, or cannot sign (spec 7.3, 8 "Who acts"). Nothing was sent. */
  | { readonly kind: "wallet-unsupported"; readonly address: Address }
  /** No gateway can run here: on the server, or without WebCrypto or storage. */
  | { readonly kind: "unavailable"; readonly reason: "server" | "crypto" }
  /**
   * The bounty's `mode` is one this client does not know, so it neither shows
   * nor acts on it (spec 7.2 "Mode-aware"; REVIEW 8). It knows modes 0 and 1.
   */
  | { readonly kind: "unsupported-mode"; readonly bounty: Address; readonly mode: number }
  /**
   * This program failed with a custom code outside the 5.7 table, for example
   * from a newer deployment than this client knows. `raw` is the error as the
   * RPC returned it.
   */
  | {
      readonly kind: "unknown-program-error";
      readonly code: number | null;
      readonly raw: string;
      readonly instructionIndex: number | null;
      readonly landed: boolean;
      readonly txId: string;
      readonly signature: string | null;
      readonly slot: number | null;
    }
  /**
   * A token program, called by this program or directly, failed with an error
   * the app does not map to a 5.7 name, such as a frozen account (5.6, 14.1).
   * `name` is the token program's own error name where the SDK knows it, such
   * as "AccountFrozen".
   */
  | {
      readonly kind: "token-program-error";
      readonly tokenProgram: Address;
      readonly code: number | null;
      readonly name: string | null;
      readonly raw: string;
      readonly instructionIndex: number | null;
      readonly landed: boolean;
      readonly txId: string;
      readonly signature: string | null;
      readonly slot: number | null;
    }
  /**
   * The RPC endpoint or the network failed: unreachable, rate-limited, an RPC
   * error, or no answer in time. `mayHaveLanded` is true when a transaction
   * was already sent: it may have landed even though no confirmation came, so
   * nothing that depends on its outcome may be undone (see `ChainGateway`).
   */
  | {
      readonly kind: "network";
      readonly reason: "unreachable" | "rate-limited" | "rpc-error" | "timeout";
      readonly raw: string;
      readonly txId: string | null;
      readonly mayHaveLanded: boolean;
    }
  /**
   * An early check of the SDK that no 5.7 error describes (spec 7.2 "Early
   * failure"), such as a source token account with `CpiGuard` enabled, or a
   * destination that requires memos (6, row 28). Nothing was sent.
   */
  | {
      readonly kind: "client-check";
      readonly check: string;
      readonly raw: string;
      readonly instruction: InstructionName | null;
    };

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
    case "commit-pending":
      return `a commit from ${detail.solver} on bounty ${detail.bounty} is still pending`;
    case "submission-changed":
      return `the submission of ${detail.solver} on bounty ${detail.bounty} changed since the commit was confirmed`;
    case "outcome-unknown":
      return `it is not known whether the ${detail.action} landed: ${detail.signatures.join(", ")}`;
    case "bounty-exists":
      return `an earlier create landed: bounty ${detail.bounty} exists`;
    case "create-pending":
      return `another create of ${detail.creator} is still running`;
    case "wallet-unsupported":
      return `the wallet of ${detail.address} cannot return a signed transaction`;
    case "unavailable":
      return detail.reason === "server"
        ? "the chain gateway runs only in the browser"
        : "WebCrypto is not available";
    case "unsupported-mode":
      return `bounty ${detail.bounty} has mode ${detail.mode}, which this client does not know`;
    case "unknown-program-error":
      return `the program failed with an error this client does not know: ${detail.raw}`;
    case "token-program-error":
      return `the token program failed: ${detail.name ?? detail.raw}`;
    case "network":
      return `network failure (${detail.reason}): ${detail.raw}`;
    case "client-check":
      return `${detail.check}: ${detail.raw}`;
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

/** Whether `value` is a `ChainError`. */
export function isChainError(value: unknown): value is ChainError {
  return value instanceof ChainError;
}
