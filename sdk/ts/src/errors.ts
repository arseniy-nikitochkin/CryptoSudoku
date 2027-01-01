/**
 * Typed errors (spec 7.2 "Typed errors"). Every error the SDK throws on
 * purpose is a `SudokuBountyError` with a `kind` to switch on. Errors from the
 * program are mapped to their names (spec 5.7) and carried by
 * `TransactionFailedError.programError`.
 */

import {
  type Address,
  isSolanaError,
  type Signature,
  SOLANA_ERROR__INSTRUCTION_ERROR__COMPUTATIONAL_BUDGET_EXCEEDED,
  SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ACCOUNT_OWNER,
  SOLANA_ERROR__INSTRUCTION_ERROR__PROGRAM_FAILED_TO_COMPLETE,
  SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
} from "@solana/kit";

/** What a failed transaction reports, in one shape for every transport. */
export interface TransactionFailure {
  /** The error as the node or LiteSVM reported it, for logging. */
  readonly raw: unknown;
  /** Index of the failing instruction in the transaction, when the error names one. */
  readonly instructionIndex: number | null;
  /** The custom program error code of an instruction error, when it is one. */
  readonly customCode: number | null;
  /** A short description, for messages. */
  readonly summary: string;
}

/**
 * Whether a failure says only that the node does not know the transaction's
 * blockhash. A simulation that fails so says nothing about the transaction
 * (spec 7.2 "How a call ends"): it is resent, not reported as a failure.
 */
export function isBlockhashNotFound(failure: TransactionFailure | null): boolean {
  if (failure === null) return false;
  const raw = failure.raw;
  if (typeof raw === "string") return raw.includes("BlockhashNotFound");
  if (isSolanaError(raw)) {
    let current: unknown = raw;
    for (let depth = 0; depth < 8 && isSolanaError(current); depth++) {
      if (isSolanaError(current, SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND)) return true;
      current = current.cause;
    }
    return false;
  }
  if (raw !== null && typeof raw === "object") return "BlockhashNotFound" in raw;
  return false;
}

/** Whether a failure says the node already processed the transaction: it landed, so its status is looked up (spec 7.2 "Simulation"). */
export function isAlreadyProcessed(failure: TransactionFailure | null): boolean {
  if (failure === null) return false;
  const raw = failure.raw;
  if (typeof raw === "string") return raw.includes("AlreadyProcessed");
  if (isSolanaError(raw)) {
    let current: unknown = raw;
    for (let depth = 0; depth < 8 && isSolanaError(current); depth++) {
      if (isSolanaError(current, SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED)) return true;
      current = current.cause;
    }
    return false;
  }
  if (raw !== null && typeof raw === "object") return "AlreadyProcessed" in raw;
  return false;
}

/**
 * Whether a failure is an instruction that ran out of compute units: the runtime reports it as
 * `ComputationalBudgetExceeded`, or as `ProgramFailedToComplete` when a program's own code (or a
 * program it calls) runs out. Both names count, as text, as a JSON error and as a `SolanaError`.
 */
export function isComputeExhausted(failure: TransactionFailure | null): boolean {
  if (failure === null) return false;
  return (
    hasRuntimeError(
      failure.raw,
      ["ComputationalBudgetExceeded", "ProgramFailedToComplete"],
      (error) =>
        isSolanaError(error, SOLANA_ERROR__INSTRUCTION_ERROR__COMPUTATIONAL_BUDGET_EXCEEDED) ||
        isSolanaError(error, SOLANA_ERROR__INSTRUCTION_ERROR__PROGRAM_FAILED_TO_COMPLETE),
    ) ||
    (!isSolanaError(failure.raw) &&
      /exceeded (CUs|maximum number of instructions|compute)/i.test(failure.summary))
  );
}

/**
 * Whether a failure is an account that belongs to another program than the one called expects. For
 * a submission from an upload this is what an upload that was closed meanwhile looks like.
 */
export function isWrongOwner(failure: TransactionFailure | null): boolean {
  return (
    failure !== null &&
    hasRuntimeError(failure.raw, ["InvalidAccountOwner"], (error) =>
      isSolanaError(error, SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ACCOUNT_OWNER),
    )
  );
}

/** Whether a raw failure is one of the runtime's errors: by name, in text or JSON, or by its code. */
function hasRuntimeError(
  raw: unknown,
  NAMES: readonly string[],
  coded: (error: unknown) => boolean,
): boolean {
  const text = (value: unknown): boolean => {
    if (typeof value === "string") return NAMES.some((name) => value.includes(name));
    if (Array.isArray(value)) return value.some(text);
    if (value !== null && typeof value === "object") {
      if (NAMES.some((name) => name in value)) return true;
      return Object.values(value).some(text);
    }
    return false;
  };
  if (isSolanaError(raw)) {
    let current: unknown = raw;
    for (let depth = 0; depth < 8 && isSolanaError(current); depth++) {
      if (coded(current)) return true;
      current = current.cause;
    }
    return false;
  }
  return text(raw);
}

/** Program error names by code (spec 5.7). */
export const PROGRAM_ERROR_NAMES: Readonly<Record<number, string>> = {
  6000: "UnsupportedVersion",
  6001: "UnsupportedMode",
  6002: "InvalidBoard",
  6003: "InvalidGivens",
  6004: "InvalidWinnerCount",
  6005: "InvalidPrize",
  6006: "InvalidSchedule",
  6007: "AmountOverflow",
  6008: "WrongAsset",
  6009: "UnsupportedTokenProgram",
  6010: "UnsupportedMintExtension",
  6011: "VaultMismatch",
  6012: "DepositMismatch",
  6013: "DestinationNotOwned",
  6014: "CommitClosed",
  6015: "RevealNotOpen",
  6016: "RevealClosed",
  6017: "ClaimNotOpen",
  6018: "CloseNotAllowed",
  6019: "CommitmentMismatch",
  6020: "InvalidSolution",
  6021: "AlreadyVerified",
  6022: "StaleSubmission",
  6023: "NotAWinner",
  6024: "AccountNotWritable",
  6025: "InvalidAccountSize",
  6026: "InvalidSolutionLength",
  6027: "NotVerified",
  6028: "BountyMismatch",
  6029: "DuplicateAccounts",
  6030: "MintMismatch",
  6031: "InvalidVault",
  6032: "UnsupportedScheme",
  6033: "BountyExpired",
  6034: "BountyFull",
  6035: "AlreadyWon",
  6036: "InvalidProofLength",
  6037: "InvalidProofPoint",
  6038: "InvalidProof",
  6039: "InvalidVerifyingKey",
  6040: "UploadOutOfBounds",
};

/** The program error name for a custom code, or null when the code is not the program's. */
export function programErrorName(code: number): string | null {
  return PROGRAM_ERROR_NAMES[code] ?? null;
}

/** Every kind of error the SDK throws on purpose. */
export type ErrorKind =
  | "invalid-input"
  | "invalid-board"
  | "invalid-schedule"
  | "unsupported-scheme"
  | "unsupported-mint"
  | "token-account"
  | "wallet-required"
  | "wallet-unsupported"
  | "wallet-changed-blockhash"
  | "wallet-changed-transaction"
  | "signing-failed"
  | "invalid-account"
  | "wrong-phase"
  | "bounty-exists"
  | "commit-pending"
  | "replace-required"
  | "solution-store"
  | "solution-not-found"
  | "solution-mismatch"
  | "invalid-state"
  | "upload-in-use"
  | "prover-required"
  | "prover"
  | "transaction-failed"
  | "outcome-unknown"
  | "aborted"
  | "network";

/** Base class of the SDK's errors. */
export class SudokuBountyError extends Error {
  /** What went wrong, to switch on. */
  readonly kind: ErrorKind;

  constructor(kind: ErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.kind = kind;
  }
}

/** Whether `error` is a `SudokuBountyError`, of `kind` when given. */
export function isSudokuBountyError(error: unknown, kind?: ErrorKind): error is SudokuBountyError {
  return error instanceof SudokuBountyError && (kind === undefined || error.kind === kind);
}

/** An argument is out of range or of the wrong shape. Nothing was sent. */
export class InvalidInputError extends SudokuBountyError {
  /** The argument. */
  readonly field: string;
  constructor(field: string, message: string) {
    super("invalid-input", message);
    this.field = field;
  }
}

/** The board's givens or a solution break the rules of spec 5.5. Nothing was sent. */
export class InvalidBoardError extends SudokuBountyError {
  readonly reason: "length" | "out-of-range" | "repeat" | "given-mismatch" | "empty" | "size";
  /** The cell where the check stopped, row-major from 0, or null for a length failure. */
  readonly cell: number | null;
  /** For a repeat: the earlier cell in the same unit holding the same value. */
  readonly firstCell: number | null;
  constructor(
    reason: InvalidBoardError["reason"],
    message: string,
    cell: number | null = null,
    firstCell: number | null = null,
  ) {
    super("invalid-board", message);
    this.reason = reason;
    this.cell = cell;
    this.firstCell = firstCell;
  }
}

/** A schedule breaks the limits of spec 5.2 or 7.2. Nothing was sent. */
export class InvalidScheduleError extends SudokuBountyError {
  constructor(message: string) {
    super("invalid-schedule", message);
  }
}

/**
 * A proof-mode schedule names a scheme that is not in the SDK's table, or not for the board size
 * (spec 7.5 "Creating"). Nothing was sent.
 */
export class UnsupportedSchemeError extends SudokuBountyError {
  readonly scheme: number;
  readonly boxSide: number;
  /** `unknown`: not in the table. `board-size`: in the table, without this board size. */
  readonly reason: "unknown" | "board-size";
  constructor(scheme: number, boxSide: number, reason: UnsupportedSchemeError["reason"]) {
    super(
      "unsupported-scheme",
      reason === "unknown"
        ? `Scheme ${String(scheme)} is not a proof scheme this SDK knows.`
        : `Scheme ${scheme} has no key for a board of box side ${boxSide}.`,
    );
    this.scheme = scheme;
    this.boxSide = boxSide;
    this.reason = reason;
  }
}

/** A mint cannot be used for a bounty, or cannot be read (spec 5.6). Nothing was sent. */
export class UnsupportedMintError extends SudokuBountyError {
  readonly mint: Address;
  readonly reason: "not-found" | "wrong-owner" | "malformed" | "uninitialized" | "extension";
  /** For `extension`: the rejected extensions, by name, or `unknown:<type>`. */
  readonly extensions: readonly string[];
  constructor(
    mint: Address,
    reason: UnsupportedMintError["reason"],
    message: string,
    extensions: readonly string[] = [],
  ) {
    super("unsupported-mint", message);
    this.mint = mint;
    this.reason = reason;
    this.extensions = extensions;
  }
}

/** A token account the action needs is missing or would make the transfer fail. Nothing was sent. */
export class TokenAccountError extends SudokuBountyError {
  readonly role: "source" | "destination" | "vault";
  readonly account: Address;
  readonly reason:
    | "missing"
    | "insufficient-balance"
    | "cpi-guard"
    | "frozen"
    | "memo-required"
    | "malformed"
    | "wrong-owner"
    | "wrong-mint";
  constructor(
    role: TokenAccountError["role"],
    account: Address,
    reason: TokenAccountError["reason"],
    message: string,
  ) {
    super("token-account", message);
    this.role = role;
    this.account = account;
    this.reason = reason;
  }
}

/** No wallet is connected. Reads work without one; actions need it. */
export class WalletRequiredError extends SudokuBountyError {
  constructor(options?: { cause?: unknown }) {
    super("wallet-required", "No wallet is connected, and this action needs one to sign.", options);
  }
}

/** The wallet can only sign and send by itself, so the SDK could not resend (spec 7.3). */
export class WalletUnsupportedError extends SudokuBountyError {
  readonly address: Address;
  constructor(address: Address) {
    super(
      "wallet-unsupported",
      `The signer ${address} can only sign and send by itself. The SDK needs to send and resend transactions itself, so it needs a signer that returns the signed transaction.`,
    );
    this.address = address;
  }
}

/** The wallet replaced the blockhash, so the SDK could not tell when the transaction expires (spec 7.2). Nothing was sent. */
export class WalletChangedBlockhashError extends SudokuBountyError {
  readonly expected: string;
  readonly returned: string | null;
  constructor(expected: string, returned: string | null) {
    super(
      "wallet-changed-blockhash",
      "The wallet replaced the transaction's blockhash. The SDK cannot tell when such a transaction expires, so it sent nothing.",
    );
    this.expected = expected;
    this.returned = returned;
  }
}

/** The wallet refused to sign, or signing failed. Nothing was sent. */
export class SigningFailedError extends SudokuBountyError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("signing-failed", message, options);
  }
}

/**
 * An account is missing or is not what the program writes (spec 5.3 "Existence", "Mode"), or a
 * bounty is of the other mode than the action (`unsupported-mode`, spec 7.2 "Mode-aware").
 * Nothing was sent.
 */
export class InvalidAccountError extends SudokuBountyError {
  readonly address: Address;
  readonly reason:
    | "not-found"
    | "wrong-owner"
    | "wrong-size"
    | "wrong-discriminator"
    | "unsupported-version"
    | "unsupported-mode"
    | "unsupported-asset"
    | "unsupported-state";
  /** The version, mode or asset value that was refused. */
  readonly value: number | null;
  constructor(
    address: Address,
    reason: InvalidAccountError["reason"],
    message: string,
    value: number | null = null,
  ) {
    super("invalid-account", message);
    this.address = address;
    this.reason = reason;
    this.value = value;
  }
}

/**
 * `createBounty` was given an `id` whose Bounty already exists at its address: it may be the
 * bounty an earlier call whose outcome was unknown was creating. Once the call has seen it, it
 * signs nothing more (spec 7.2 "How a call ends").
 */
export class BountyExistsError extends SudokuBountyError {
  readonly bounty: Address;
  readonly id: bigint;
  /** The signature of the failed create when the Bounty appeared only after it was signed; else null. */
  readonly signature: Signature | null;
  /** Whether that failed create landed (and paid its fee); false when nothing was signed. */
  readonly landed: boolean;
  /**
   * @param failed Given when the Bounty was found only after a create was signed and failed: the
   * error of that transaction is the `cause`, and a fee may have been paid.
   */
  constructor(
    bounty: Address,
    id: bigint,
    failed?: { signature: Signature | null; landed: boolean; cause: unknown },
  ) {
    super(
      "bounty-exists",
      failed === undefined
        ? `An account already exists at ${bounty}, the address of id ${id}, so no new create was signed. If an earlier create with this id was unknown, this may be that bounty: read it with getStatus.`
        : `An account already exists at ${bounty}, the address of id ${id}, and this create failed${failed.landed ? " after it landed, so its fee was paid" : ""}. It may be the bounty an earlier create with this id made: read it with getStatus.`,
      failed === undefined ? undefined : { cause: failed.cause },
    );
    this.bounty = bounty;
    this.id = id;
    this.signature = failed?.signature ?? null;
    this.landed = failed?.landed ?? false;
  }
}

/** The chain's clock says the action is not allowed now (spec 5.4). Nothing was sent. */
export class WrongPhaseError extends SudokuBountyError {
  readonly action: "create" | "commit" | "reveal" | "claim" | "close" | "recover" | "solve";
  /** The program error this would raise, by name. */
  readonly programError: string;
  /** Unix time when the action opens, when it is not open yet. */
  readonly opensAt: number | null;
  /** Unix time when the action closed, when it has closed. */
  readonly closedAt: number | null;
  /** The clock read, in unix seconds. */
  readonly now: number;
  constructor(
    action: WrongPhaseError["action"],
    programError: string,
    message: string,
    now: number,
    opensAt: number | null,
    closedAt: number | null,
  ) {
    super("wrong-phase", message);
    this.action = action;
    this.programError = programError;
    this.now = now;
    this.opensAt = opensAt;
    this.closedAt = closedAt;
  }
}

/** A commit for this bounty and solver is pending (spec 7.2 "Pending commits"). Nothing was sent. */
export class CommitPendingError extends SudokuBountyError {
  readonly bounty: Address;
  readonly solver: Address;
  constructor(bounty: Address, solver: Address) {
    super(
      "commit-pending",
      "A commit for this bounty and solver is still pending. Wait for the call that sent it to end.",
    );
    this.bounty = bounty;
    this.solver = solver;
  }
}

/** The solver already holds a different committed solution; committing again needs `replace` (spec 7.2). Nothing was sent. */
export class ReplaceRequiredError extends SudokuBountyError {
  readonly existingCommitment: Uint8Array;
  readonly seq: number;
  constructor(existingCommitment: Uint8Array, seq: number) {
    super(
      "replace-required",
      "This solver already has a different solution committed on this bounty. Committing again replaces it and takes a later sequence number. Pass its commitment as replace to do that, or replace: true for any.",
    );
    this.existingCommitment = existingCommitment;
    this.seq = seq;
  }
}

/** The solution store refused an operation (spec 7.2 "Solution storage"). */
export class SolutionStoreError extends SudokuBountyError {
  readonly operation: "write" | "read" | "pending" | "delete";
  constructor(operation: SolutionStoreError["operation"], message: string, cause?: unknown) {
    super("solution-store", message, { cause });
    this.operation = operation;
  }
}

/** No stored solution matches the Submission on chain, and none was passed (spec 8 "Stored solutions"). Nothing was sent. */
export class SolutionNotFoundError extends SudokuBountyError {
  readonly commitment: Uint8Array;
  constructor(commitment: Uint8Array) {
    super(
      "solution-not-found",
      "No stored solution matches the commitment on chain. Pass the solution to reveal it.",
    );
    this.commitment = commitment;
  }
}

/** A solution passed in does not give the commitment on chain. Nothing was sent. */
export class SolutionMismatchError extends SudokuBountyError {
  constructor() {
    super("solution-mismatch", "This solution does not give the commitment stored on chain.");
  }
}

/** The on-chain state does not allow the action, for a reason the clock does not explain. Nothing was sent. */
export class InvalidStateError extends SudokuBountyError {
  readonly reason:
    | "no-submission"
    | "stale-submission"
    | "not-committed"
    | "not-verified"
    | "already-verified"
    | "cannot-win"
    | "not-a-winner"
    | "not-creator"
    | "not-recoverable"
    | "bounty-full"
    | "already-won"
    /** Another client of this wallet closed or resized the proof upload while `solve` wrote it. */
    | "upload-changed"
    /** A part of the proof was not written within the signatures allowed to it. */
    | "upload-incomplete"
    /** The scheme's proof is uploaded in many transactions: there is no instruction-level `solve`. */
    | "upload-required";
  /** The program error this would raise, by name, when there is one. */
  readonly programError: string | null;
  constructor(reason: InvalidStateError["reason"], message: string, programError: string | null) {
    super("invalid-state", message);
    this.reason = reason;
    this.programError = programError;
  }
}

/**
 * Another `solve` of this client is using this wallet's proof upload for the bounty right now (spec
 * 7.5 "Proofs that are uploaded"). Nothing was sent. Wait for it, then call again.
 */
export class UploadInUseError extends SudokuBountyError {
  readonly bounty: Address;
  readonly solver: Address;
  constructor(bounty: Address, solver: Address) {
    super("upload-in-use", `A solve of ${solver} on ${bounty} is using its proof upload.`);
    this.bounty = bounty;
    this.solver = solver;
  }
}

/**
 * No prover registered with the client proves for the bounty's scheme and board size (spec 7.5
 * "solve"). Nothing was proved or sent.
 */
export class ProverRequiredError extends SudokuBountyError {
  readonly scheme: number;
  readonly boxSide: number;
  constructor(scheme: number, boxSide: number) {
    super(
      "prover-required",
      `No prover for scheme ${scheme} and box side ${boxSide} is registered with this client: pass one in sudokuBounty({ provers }).`,
    );
    this.scheme = scheme;
    this.boxSide = boxSide;
  }
}

/**
 * The prover failed: a module or key that did not load, a key whose hash is not the one the
 * prover carries, or a failure while proving. The prover's own error is the `cause`. Nothing was
 * sent for this proof.
 */
export class ProverError extends SudokuBountyError {
  readonly scheme: number;
  readonly boxSide: number;
  constructor(scheme: number, boxSide: number, message: string, options?: { cause?: unknown }) {
    super("prover", message, options);
    this.scheme = scheme;
    this.boxSide = boxSide;
  }
}

/**
 * A transaction was refused or landed with an error. `landed` says whether a
 * fee was paid: false for a refused signature or a failed simulation (spec 7.2
 * "How a call ends").
 */
export class TransactionFailedError extends SudokuBountyError {
  readonly signature: Signature | null;
  readonly landed: boolean;
  readonly stage: "build" | "signature" | "preflight" | "execution" | "expiry";
  readonly failure: TransactionFailure | null;
  /**
   * The position, in the signed transaction as returned by the wallet, of the
   * instruction the action is about (the `reveal` of a reveal), or null when
   * the action names none or it is not in the message. A failure at a later
   * index is in an instruction that follows it (spec 7.2 "How a call ends").
   */
  readonly anchorIndex: number | null;
  /** The slot the transaction landed in, when `landed` is true; null otherwise. */
  readonly slot: bigint | null;
  /** The program's error, by name and code, when the failure is one. */
  readonly programError: { readonly name: string; readonly code: number } | null;
  constructor(
    message: string,
    details: {
      signature: Signature | null;
      landed: boolean;
      stage: TransactionFailedError["stage"];
      failure: TransactionFailure | null;
      anchorIndex?: number | null;
      slot?: bigint | null;
      cause?: unknown;
    },
  ) {
    super("transaction-failed", message, { cause: details.cause });
    this.slot = details.slot ?? null;
    this.anchorIndex = details.anchorIndex ?? null;
    this.signature = details.signature;
    this.landed = details.landed;
    this.stage = details.stage;
    this.failure = details.failure;
    const code = details.failure?.customCode ?? null;
    const name = code === null ? null : programErrorName(code);
    this.programError = code !== null && name !== null ? { name, code } : null;
  }
}

/**
 * The wallet, or the fee payer, returned a transaction whose message is not the
 * one the SDK built, and a separate fee payer is in use. The fee payer did not
 * sign and nothing was sent (spec 7.2 "What the wallet changed", 6 row 31).
 */
export class WalletChangedTransactionError extends SudokuBountyError {
  /** Who returned the changed message. */
  readonly changedBy: "wallet" | "fee payer";
  constructor(changedBy: "wallet" | "fee payer") {
    super(
      "wallet-changed-transaction",
      `The ${changedBy} changed the transaction. The fee payer did not sign it and nothing was sent.`,
    );
    this.changedBy = changedBy;
  }
}

/** A transaction that was signed, with the last block height at which it can still land. */
export interface SignedAttempt {
  readonly signature: Signature;
  readonly lastValidBlockHeight: bigint;
}

/**
 * The call stopped before the outcome was known (spec 7.2 "How a call ends").
 * Every transaction signed for it is listed, with its last valid block height:
 * none can land once the finalized block height is past that and no status
 * exists for it.
 */
export class OutcomeUnknownError extends SudokuBountyError {
  readonly attempts: readonly SignedAttempt[];
  /**
   * For a create: the address of the bounty the call was creating, and its `id`. Calling
   * `createBounty` again with the same `id` while this bounty exists cannot deposit a second prize
   * (spec 7.2 "How a call ends"). Null for every other action.
   */
  bounty: Address | null = null;
  id: bigint | null = null;
  constructor(attempts: readonly SignedAttempt[], cause: unknown) {
    super(
      "outcome-unknown",
      "The call stopped before it was known whether the transaction landed. Check the signatures before trying again.",
      { cause },
    );
    this.attempts = attempts;
  }

  /** Records the bounty a create was making. Returns this error. */
  forCreate(bounty: Address, id: bigint): this {
    this.bounty = bounty;
    this.id = id;
    return this;
  }
}

/** The caller aborted before anything was signed. */
export class AbortedError extends SudokuBountyError {
  constructor(options?: { cause?: unknown }) {
    super("aborted", "The call was aborted.", options);
  }
}

/** A read failed before anything was signed. */
export class NetworkError extends SudokuBountyError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("network", message, options);
  }
}
