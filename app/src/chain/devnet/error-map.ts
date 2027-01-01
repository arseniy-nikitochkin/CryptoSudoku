/**
 * The SDK's errors as `ChainError`s (spec 7.2 "Typed errors", 8 "Showing what
 * happens on-chain"). Every `ErrorKind` has a case, so that a kind added to
 * the SDK does not compile until it is mapped. A failure that maps to no name
 * the app knows keeps the raw error.
 *
 * Which program failed is read from the message that was sent, by the failing
 * instruction's index: a custom code of 6000 or more at one of this program's
 * instructions is a 5.7 error; a lower code there comes from a program it
 * called. A SOL instruction calls only the System program. A token
 * instruction calls the System program and a token program: codes 0 to 8 are
 * the System program's and the token program's alike, so they stay raw; a
 * higher code is the token program's. An instruction of a token program or of
 * the associated token program, sent directly, failed there.
 */

import {
  type Address,
  isSolanaError,
  SOLANA_ERROR__INSTRUCTION_ERROR__ACCOUNT_ALREADY_INITIALIZED,
  SOLANA_ERROR__INSTRUCTION_ERROR__ARITHMETIC_OVERFLOW,
  SOLANA_ERROR__INSTRUCTION_ERROR__INCORRECT_AUTHORITY,
  SOLANA_ERROR__INSTRUCTION_ERROR__INCORRECT_PROGRAM_ID,
  SOLANA_ERROR__INSTRUCTION_ERROR__INSUFFICIENT_FUNDS,
  SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ACCOUNT_DATA,
  SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ACCOUNT_OWNER,
  SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_INSTRUCTION_DATA,
  SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_SEEDS,
  SOLANA_ERROR__INSTRUCTION_ERROR__MISSING_REQUIRED_SIGNATURE,
  SOLANA_ERROR__INSTRUCTION_ERROR__NOT_ENOUGH_ACCOUNT_KEYS,
  SOLANA_ERROR__INSTRUCTION_ERROR__UNINITIALIZED_ACCOUNT,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  SOLANA_ERROR__TRANSACTION_ERROR__ACCOUNT_NOT_FOUND,
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE,
  SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT,
  SOLANA_ERROR__TRANSACTION_ERROR__INVALID_ACCOUNT_FOR_FEE,
} from "@solana/kit";
import {
  BountyExistsError,
  CommitPendingError,
  InvalidAccountError,
  InvalidBoardError,
  InvalidInputError,
  InvalidStateError,
  isSudokuBountyError,
  OutcomeUnknownError,
  ProverError,
  ReplaceRequiredError,
  SolutionStoreError,
  TokenAccountError,
  TransactionFailedError,
  type TransactionFailure,
  TransportReadError,
  UnsupportedMintError,
  UnsupportedSchemeError,
  WalletUnsupportedError,
  WrongPhaseError,
} from "@sudoku-bounty/sdk";
import { isModuleNotFetched } from "../../lib/moduleNotFetched.ts";
import { toHex } from "../commitment.ts";
import { ChainError, type ChainErrorDetail } from "../errors.ts";
import type { OperationKind } from "../events.ts";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  checksForError,
  decodeInstructionError,
  ERRORS,
  type ErrorName,
  type InstructionName,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "../program.ts";
import { type MessageInstruction, nameInstruction } from "./message.ts";
import { DemoKeyCheckError } from "./signer.ts";

/** What an error is mapped with. */
export interface ErrorContext {
  /** The operation, or null for a read. */
  readonly action: OperationKind | null;
  readonly program: Address;
  readonly signer: Address | null;
  readonly bounty: Address | null;
  /** The signer's Submission address on the bounty, when known. */
  readonly submission: Address | null;
  /** The bounty's asset, when known: it picks the SOL or token instruction. */
  readonly asset: "sol" | "token" | null;
  /** The bounty's admission mode, when known: it picks the account whose rent is recovered. */
  readonly mode?: number | null;
  /** Whether the proof of the bounty's scheme is uploaded first, when known (7.5). */
  readonly uploads?: boolean;
  readonly tokenProgram: Address | null;
  /** The transaction a failure belongs to, by signature; the last one when none is given. */
  txIdOf(signature: string | null): string | null;
  /** Signatures made for a transaction. */
  attemptsOf(txId: string | null): number;
  instructionsOf(signature: string): readonly MessageInstruction[] | null;
}

/** A failed transaction as the progress report or the error gives it. */
export interface FailureInfo {
  readonly txId: string;
  readonly signature: string | null;
  readonly landed: boolean;
  readonly stage: "build" | "signature" | "preflight" | "execution" | "expiry";
  readonly slot: number | null;
  readonly message: string;
}

const KNOWN_ERRORS = new Set<string>(ERRORS.map((e) => e.name));
const TOKEN_INSTRUCTIONS = new Set<InstructionName>([
  "create_bounty_token",
  "claim_token",
  "close_bounty_token",
  "submit_proof_token",
  "submit_uploaded_proof_token",
]);

/** Standard instruction errors of 5.7, by Kit's error code. */
const STANDARD_BY_CODE = new Map<number, string>([
  [SOLANA_ERROR__INSTRUCTION_ERROR__MISSING_REQUIRED_SIGNATURE, "MissingRequiredSignature"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__INCORRECT_PROGRAM_ID, "IncorrectProgramId"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_SEEDS, "InvalidSeeds"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__ACCOUNT_ALREADY_INITIALIZED, "AccountAlreadyInitialized"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ACCOUNT_OWNER, "InvalidAccountOwner"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_ACCOUNT_DATA, "InvalidAccountData"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__UNINITIALIZED_ACCOUNT, "UninitializedAccount"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__INCORRECT_AUTHORITY, "IncorrectAuthority"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__INVALID_INSTRUCTION_DATA, "InvalidInstructionData"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__NOT_ENOUGH_ACCOUNT_KEYS, "NotEnoughAccountKeys"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__ARITHMETIC_OVERFLOW, "ArithmeticOverflow"],
  [SOLANA_ERROR__INSTRUCTION_ERROR__INSUFFICIENT_FUNDS, "InsufficientFunds"],
]);

function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== undefined && current !== null; depth++) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rawOf(failure: TransactionFailure): string {
  const raw = failure.raw;
  if (typeof raw === "string") return raw;
  if (isSolanaError(raw) || raw instanceof Error) return failure.summary;
  try {
    return JSON.stringify(raw, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
  } catch {
    return failure.summary;
  }
}

/** The names a node has for a fee payer that is not there or cannot pay (spec 8 "An account that cannot pay"). */
const CANNOT_PAY_FEE = [
  "InsufficientFundsForFee",
  "InvalidAccountForFee",
  "AccountNotFound",
] as const;

/** A transaction error that is not an instruction's: the fee payer cannot pay. */
function cannotPayFee(failure: TransactionFailure): boolean {
  if (failure.instructionIndex !== null) return false;
  const raw = failure.raw;
  if (isSolanaError(raw)) {
    return causes(raw).some(
      (e) =>
        isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE) ||
        isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__INVALID_ACCOUNT_FOR_FEE) ||
        isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__ACCOUNT_NOT_FOUND),
    );
  }
  // A name of its own, not part of another: `ProgramAccountNotFound` is about a program.
  if (typeof raw === "string") return CANNOT_PAY_FEE.some((n) => n === raw);
  if (raw !== null && typeof raw === "object") return CANNOT_PAY_FEE.some((n) => n in raw);
  return false;
}

/**
 * A transaction refused because it would leave its fee payer, the first account, below the
 * rent-exempt minimum. For another account the error stays raw: adding SOL here does not help.
 */
function feePayerBelowRent(failure: TransactionFailure): boolean {
  if (failure.instructionIndex !== null) return false;
  const raw = failure.raw;
  if (isSolanaError(raw)) {
    return causes(raw).some(
      (e) =>
        isSolanaError(e, SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_RENT) &&
        Number(e.context.accountIndex) === 0,
    );
  }
  if (raw === null || typeof raw !== "object") return false;
  const inner = (raw as { InsufficientFundsForRent?: { account_index?: unknown } })
    .InsufficientFundsForRent;
  return inner !== undefined && Number(inner.account_index) === 0;
}

/** The standard error an instruction failed with, by name, or null. */
function standardName(failure: TransactionFailure): string | null {
  const raw = failure.raw;
  if (isSolanaError(raw)) {
    for (const e of causes(raw)) {
      if (!isSolanaError(e)) break;
      const name = STANDARD_BY_CODE.get(e.context.__code);
      if (name) return name;
    }
    return null;
  }
  if (raw !== null && typeof raw === "object") {
    const inner = (raw as { InstructionError?: unknown }).InstructionError;
    if (Array.isArray(inner) && typeof inner[1] === "string") return inner[1];
  }
  return null;
}

function firstCheck(instruction: InstructionName, error: ErrorName): string | null {
  return checksForError(instruction, error)[0]?.id ?? null;
}

/** The instruction an early check stands in for. */
function instructionFor(context: ErrorContext): InstructionName | null {
  const variant = <S extends string, T extends string>(sol: S, token: T) =>
    context.asset === "sol" ? sol : context.asset === "token" ? token : null;
  switch (context.action) {
    case "create-bounty":
      return variant("create_bounty_sol", "create_bounty_token");
    case "commit":
      return "commit";
    case "reveal":
    case "reveal-and-claim":
      return "reveal";
    case "claim":
      return variant("claim_sol", "claim_token");
    case "close-bounty":
      return variant("close_bounty_sol", "close_bounty_token");
    case "close-submission":
      return context.mode === 1 ? "close_winner_record" : "close_submission";
    case "prove-and-submit":
      return context.uploads
        ? variant("submit_uploaded_proof_sol", "submit_uploaded_proof_token")
        : variant("submit_proof_sol", "submit_proof_token");
    default:
      return null;
  }
}

function precheck(name: string, context: ErrorContext, raw: string): ChainErrorDetail {
  const instruction = instructionFor(context);
  if (!KNOWN_ERRORS.has(name)) return { kind: "client-check", check: name, raw, instruction };
  const error = name as ErrorName;
  return {
    kind: "precheck",
    error,
    instruction,
    checkId: instruction === null ? null : firstCheck(instruction, error),
  };
}

/** The error of a failed transaction, from what the node or LiteSVM reported. */
export function failureDetail(
  failure: TransactionFailure | null,
  info: FailureInfo,
  context: ErrorContext,
): ChainErrorDetail {
  const { txId, signature, landed, slot } = info;
  switch (info.stage) {
    case "signature":
      return { kind: "wallet-rejected", txId };
    case "expiry":
      return { kind: "expired", txId, attempts: Math.max(1, context.attemptsOf(txId)) };
    case "build":
      return { kind: "client-check", check: "build", raw: info.message, instruction: null };
    case "preflight":
    case "execution":
      break;
  }
  const raw = failure === null ? info.message : rawOf(failure);
  const unknown = (code: number | null, index: number | null): ChainErrorDetail => ({
    kind: "unknown-program-error",
    code,
    raw,
    instructionIndex: index,
    landed,
    txId,
    signature,
    slot,
  });
  if (failure === null) return unknown(null, null);
  if (cannotPayFee(failure)) {
    return { kind: "transaction", error: "InsufficientFundsForFee", txId, sizeBytes: null };
  }
  if (feePayerBelowRent(failure)) {
    return {
      kind: "transaction",
      error: "InsufficientFundsForRent",
      txId,
      sizeBytes: null,
      landed,
    };
  }
  const index = failure.instructionIndex;
  if (index === null) return unknown(failure.customCode, null);
  const instruction = signature === null ? undefined : context.instructionsOf(signature)?.[index];
  const named = instruction ? nameInstruction(instruction, context.program) : null;
  const code = failure.customCode;
  const tokenError = (tokenProgram: Address, name: string | null): ChainErrorDetail => ({
    kind: "token-program-error",
    tokenProgram,
    code,
    name,
    raw,
    instructionIndex: index,
    landed,
    txId,
    signature,
    slot,
  });
  const program = (error: ErrorName): ChainErrorDetail | null =>
    named === null
      ? null
      : {
          kind: "program",
          error,
          code,
          instruction: named.name,
          instructionIndex: index,
          checkId: named.own ? firstCheck(named.name, error) : null,
          landed,
          txId,
          signature,
          slot,
        };
  const direct =
    instruction?.program === TOKEN_PROGRAM_ID ||
    instruction?.program === TOKEN_2022_PROGRAM_ID ||
    instruction?.program === ASSOCIATED_TOKEN_PROGRAM_ID
      ? instruction.program
      : null;
  if (code !== null) {
    if (named?.own) {
      if (code >= 6000) {
        const name = decodeInstructionError({ custom: code });
        return (name && program(name)) || unknown(code, index);
      }
      if (!TOKEN_INSTRUCTIONS.has(named.name)) {
        const name = decodeInstructionError({ custom: code, program: "system" });
        return (name && program(name)) || unknown(code, index);
      }
      if (code > 8 && context.tokenProgram !== null) return tokenError(context.tokenProgram, null);
      return unknown(code, index);
    }
    if (direct !== null) return tokenError(direct, null);
    return unknown(code, index);
  }
  const standard = standardName(failure);
  if (standard !== null) {
    const name = decodeInstructionError({ standard });
    const mapped = name === null ? null : program(name);
    if (mapped) return mapped;
    if (direct !== null) return tokenError(direct, standard);
  }
  return unknown(null, index);
}

/** Why the network failed, from the error and its causes. */
function networkReason(error: unknown): "unreachable" | "rate-limited" | "rpc-error" | "timeout" {
  for (const e of causes(error)) {
    if (e instanceof TransportReadError) {
      if (e.reason === "rate-limited") return "rate-limited";
      if (e.message.startsWith("No answer within")) return "timeout";
      if (e.reason !== "unavailable") return "rpc-error";
      continue;
    }
    if (isSolanaError(e, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
      return e.context.statusCode === 429 ? "rate-limited" : "rpc-error";
    }
    if (e instanceof DOMException && e.name === "TimeoutError") return "timeout";
    // `fetch` rejects with a TypeError when the endpoint cannot be reached.
    if (e instanceof TypeError) return "unreachable";
  }
  return "rpc-error";
}

function rawChain(error: unknown): string {
  return causes(error)
    .map(messageOf)
    .filter((m, i, all) => m !== "" && all.indexOf(m) === i)
    .join(": ");
}

/**
 * Whether a prover failed because one of its files could not be loaded, as after a deploy: its
 * code, its worker's script, its module or a key (`sdk/ts/provers/shared`). A file the server
 * could not give at the moment (429, 5xx) is not one of them: trying again can work.
 */
function proverNotLoaded(error: unknown): boolean {
  return causes(error)
    .map(messageOf)
    .some((m) => isModuleNotFetched(m) || /could not be loaded( \((404|410)\))?\.$/.test(m));
}

function isAbort(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

/** Any error of an action or a read, as a `ChainError`. */
export function toChainError(error: unknown, context: ErrorContext): ChainError {
  if (error instanceof ChainError) return error;
  const raw = messageOf(error);
  if (!isSudokuBountyError(error)) {
    if (error instanceof DemoKeyCheckError) {
      return new ChainError({ kind: "client-check", check: "demo-key", raw, instruction: null });
    }
    if (isAbort(error)) return new ChainError({ kind: "cancelled" });
    return new ChainError({ kind: "client-check", check: "unexpected", raw, instruction: null });
  }
  const detail = ((): ChainErrorDetail => {
    switch (error.kind) {
      case "invalid-input": {
        const field = error instanceof InvalidInputError ? error.field : "";
        if (field === "winners") return precheck("InvalidWinnerCount", context, raw);
        if (field === "prize") {
          return precheck(/overflow/i.test(raw) ? "AmountOverflow" : "InvalidPrize", context, raw);
        }
        if (
          ["commitFor", "revealFor", "commitDeadline", "revealDeadline", "schedule"].includes(field)
        ) {
          return precheck("InvalidSchedule", context, raw);
        }
        return { kind: "client-check", check: `invalid-input:${field}`, raw, instruction: null };
      }
      case "invalid-board": {
        const reason = error instanceof InvalidBoardError ? error.reason : null;
        if (context.action === "create-bounty") {
          return precheck(reason === "size" ? "InvalidBoard" : "InvalidGivens", context, raw);
        }
        const name = reason === "length" ? "InvalidSolutionLength" : "InvalidSolution";
        // In proof mode the board is checked before proving, by no instruction (5.5, 7.5).
        if (context.action === "prove-and-submit") {
          return { kind: "precheck", error: name, instruction: null, checkId: null };
        }
        return {
          kind: "precheck",
          error: name,
          instruction: "reveal",
          checkId: firstCheck("reveal", name),
        };
      }
      case "invalid-schedule":
        return precheck("InvalidSchedule", context, raw);
      case "unsupported-mint": {
        if (!(error instanceof UnsupportedMintError)) break;
        if (error.reason === "not-found")
          return { kind: "not-found", what: "mint", address: error.mint };
        if (error.reason === "extension") return precheck("UnsupportedMintExtension", context, raw);
        if (error.reason === "wrong-owner")
          return precheck("UnsupportedTokenProgram", context, raw);
        return {
          kind: "client-check",
          check: `mint:${error.reason}`,
          raw,
          instruction: instructionFor(context),
        };
      }
      case "token-account": {
        if (!(error instanceof TokenAccountError)) break;
        if (error.role === "source" && error.reason === "insufficient-balance") {
          return precheck("TokenInsufficientFunds", context, raw);
        }
        return {
          kind: "client-check",
          check: `token-account:${error.role}:${error.reason}`,
          raw,
          instruction: instructionFor(context),
        };
      }
      case "wallet-required":
        return { kind: "wallet-unsupported", address: context.signer ?? ("" as Address) };
      case "wallet-unsupported":
        return {
          kind: "wallet-unsupported",
          address:
            error instanceof WalletUnsupportedError
              ? error.address
              : (context.signer ?? ("" as Address)),
        };
      case "wallet-changed-blockhash":
      case "wallet-changed-transaction":
        return { kind: "client-check", check: error.kind, raw, instruction: null };
      case "signing-failed":
        if (causes(error).some((e) => e instanceof DemoKeyCheckError)) {
          return {
            kind: "client-check",
            check: "demo-key",
            raw: rawChain(error),
            instruction: null,
          };
        }
        return { kind: "wallet-rejected", txId: context.txIdOf(null) ?? "" };
      case "invalid-account": {
        if (!(error instanceof InvalidAccountError)) break;
        if (error.reason === "not-found") {
          const what = error.address === context.submission ? "submission" : "bounty";
          return { kind: "not-found", what, address: error.address };
        }
        if (error.reason === "unsupported-mode") {
          return { kind: "unsupported-mode", bounty: error.address, mode: error.value ?? -1 };
        }
        return { kind: "client-check", check: `account:${error.reason}`, raw, instruction: null };
      }
      case "wrong-phase":
        return precheck(error instanceof WrongPhaseError ? error.programError : "", context, raw);
      case "bounty-exists":
        if (!(error instanceof BountyExistsError)) break;
        return {
          kind: "bounty-exists",
          bounty: error.bounty,
          signature: error.signature,
          landed: error.landed,
        };
      case "commit-pending":
        if (!(error instanceof CommitPendingError)) break;
        return { kind: "commit-pending", bounty: error.bounty, solver: error.solver };
      case "replace-required":
        return {
          kind: "submission-changed",
          bounty: context.bounty ?? ("" as Address),
          solver: context.signer ?? ("" as Address),
          commitment:
            error instanceof ReplaceRequiredError ? toHex(error.existingCommitment) : null,
        };
      case "solution-store": {
        const operation = error instanceof SolutionStoreError ? error.operation : "write";
        return {
          kind: "client-check",
          check: `solution-store:${operation}`,
          raw,
          instruction: null,
        };
      }
      case "solution-not-found":
        return {
          kind: "solution-missing",
          bounty: context.bounty ?? ("" as Address),
          solver: context.signer ?? ("" as Address),
        };
      case "solution-mismatch":
        return {
          kind: "precheck",
          error: "CommitmentMismatch",
          instruction: "reveal",
          checkId: firstCheck("reveal", "CommitmentMismatch"),
        };
      case "invalid-state": {
        if (!(error instanceof InvalidStateError)) break;
        if (error.programError !== null) return precheck(error.programError, context, raw);
        if (error.reason === "no-submission" && context.submission !== null) {
          return { kind: "not-found", what: "submission", address: context.submission };
        }
        return {
          kind: "client-check",
          check: `state:${error.reason}`,
          raw,
          instruction: instructionFor(context),
        };
      }
      case "transaction-failed": {
        if (!(error instanceof TransactionFailedError)) break;
        const txId = context.txIdOf(error.signature) ?? "";
        return failureDetail(
          error.failure,
          {
            txId,
            signature: error.signature,
            landed: error.landed,
            stage: error.stage,
            slot: error.slot === null ? null : Number(error.slot),
            message: raw,
          },
          context,
        );
      }
      case "outcome-unknown": {
        if (!(error instanceof OutcomeUnknownError)) break;
        return {
          kind: "outcome-unknown",
          action: context.action ?? "create-bounty",
          signatures: error.attempts.map((a) => a.signature),
          bounty: error.bounty ?? context.bounty,
        };
      }
      case "aborted":
        return { kind: "cancelled" };
      case "network":
        return {
          kind: "network",
          reason: networkReason(error),
          raw: rawChain(error),
          txId: null,
          mayHaveLanded: false,
        };
      case "unsupported-scheme":
        if (!(error instanceof UnsupportedSchemeError)) break;
        return precheck("UnsupportedScheme", context, raw);
      case "upload-in-use":
        return { kind: "client-check", check: "upload-in-use", raw, instruction: null };
      case "prover-required":
        return {
          kind: "client-check",
          check: "prover-required",
          raw,
          instruction: instructionFor(context),
        };
      case "prover":
        if (!(error instanceof ProverError)) break;
        return {
          kind: "client-check",
          check: proverNotLoaded(error) ? "prover-not-loaded" : "prover",
          raw,
          instruction: null,
        };
      default: {
        const unmapped: never = error.kind;
        return { kind: "client-check", check: String(unmapped), raw, instruction: null };
      }
    }
    // A kind whose class did not match: keep the raw text.
    return { kind: "client-check", check: error.kind, raw, instruction: null };
  })();
  return new ChainError(detail);
}
