/**
 * The program as the app knows it: the constants of spec 5.2, the error
 * table of 5.7, and a catalogue of instructions (5.3) with their accounts and
 * their checks in the order `program/src` runs them.
 *
 * Checks carry a `kind`. The simulation evaluates "argument", "state", "time"
 * and "funds" checks; "account" checks (signer, writable, owner layout, PDA,
 * program ids, distinct accounts) cannot fail from the app's own inputs and
 * are reported as not simulated (spec 8). On a real network an adapter maps
 * a failure's error back to checks with `checksForError`.
 *
 * Proof mode follows 15.10: `create_bounty_*` with mode 1, `submit_proof_*`
 * and `close_winner_record`. Everything marked `provisional: true` belongs to
 * the simulation's chunked STARK preview (spec 8): the program has no such
 * instructions, so their names, order and errors are the simulation's own.
 */

import { address } from "@solana/kit";

// ---------------------------------------------------------------- constants (spec 5.2, 5.1)

/** Bound on `max_winners` and on the winners list (5.2). */
export const MAX_WINNERS = 32;
/** `commit_deadline` is at least this far after creation, in seconds (5.2). */
export const MIN_COMMIT_WINDOW = 60;
/** Reveals open this long after `commit_deadline`, in seconds (5.2). */
export const REVEAL_GAP = 60;
/** Reveals stay open at least this long, in seconds (5.2). */
export const MIN_REVEAL_WINDOW = 3_600;
/** A proof-mode bounty's expiry is at least this far after creation, in seconds (15.10). */
export const MIN_PROOF_WINDOW = 3_600;
/** `reveal_deadline` is at most this far after creation, in seconds: 365 days (5.2). */
export const MAX_SCHEDULE = 31_536_000;
/** Domain prefix of the commitment (5.5). */
export const COMMIT_DOMAIN = "sudoku-bounty/commit/v1";
/** Size of a Bounty account in bytes (5.1). */
export const BOUNTY_ACCOUNT_SIZE = 536;
/** Size of a Submission account in bytes (5.1). */
export const SUBMISSION_ACCOUNT_SIZE = 112;
/** Size of a WinnerRecord account in bytes (15.10). */
export const WINNER_RECORD_SIZE = 75;
/** `discriminator` of a Bounty (5.1). */
export const BOUNTY_DISCRIMINATOR = 1;
/** `discriminator` of a Submission (5.1). */
export const SUBMISSION_DISCRIMINATOR = 2;
/** `discriminator` of a WinnerRecord (15.10). */
export const WINNER_RECORD_DISCRIMINATOR = 3;
/** `version` of both layouts (5.1). */
export const LAYOUT_VERSION = 1;
/** First PDA seed of a Bounty: `["bounty", creator, id]` (5.1). */
export const BOUNTY_SEED = "bounty";
/** First PDA seed of a Submission: `["submission", bounty, solver]` (5.1). */
export const SUBMISSION_SEED = "submission";
/** First PDA seed of a WinnerRecord: `["winner", bounty, solver]` (15.10). */
export const WINNER_RECORD_SEED = "winner";
/** Solana's transaction size limit in bytes (5.8). */
export const MAX_TRANSACTION_SIZE = 1_232;
/** Default compute-unit limit per instruction (5.8). */
export const DEFAULT_COMPUTE_UNITS_PER_INSTRUCTION = 200_000;
/** Compute-unit limit per transaction (15.1). */
export const MAX_COMPUTE_UNITS_PER_TRANSACTION = 1_400_000;

/**
 * The simulation's program id: a placeholder, so that a simulated address never
 * looks like a real one. The devnet adapter uses the SDK's program address.
 */
export const PROGRAM_ID = address("SudokuBountyP1aceho1der11111111111111111111");
/** System Program. */
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");
/** SPL Token program. */
export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/** Token-2022 program. */
export const TOKEN_2022_PROGRAM_ID = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/** Associated Token Account program. */
export const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
/** Compute Budget program. */
export const COMPUTE_BUDGET_PROGRAM_ID = address("ComputeBudget111111111111111111111111111111");
/** The all-zero address stored as `mint` and `vault` of a SOL bounty (5.1). */
export const ZERO_ADDRESS = SYSTEM_PROGRAM_ID;

// ---------------------------------------------------------------- errors (spec 5.7)

/** The program's own errors, codes 6000 to 6039 (5.7, 15.10). */
export type ProgramErrorName =
  | "UnsupportedVersion"
  | "UnsupportedMode"
  | "InvalidBoard"
  | "InvalidGivens"
  | "InvalidWinnerCount"
  | "InvalidPrize"
  | "InvalidSchedule"
  | "AmountOverflow"
  | "WrongAsset"
  | "UnsupportedTokenProgram"
  | "UnsupportedMintExtension"
  | "VaultMismatch"
  | "DepositMismatch"
  | "DestinationNotOwned"
  | "CommitClosed"
  | "RevealNotOpen"
  | "RevealClosed"
  | "ClaimNotOpen"
  | "CloseNotAllowed"
  | "CommitmentMismatch"
  | "InvalidSolution"
  | "AlreadyVerified"
  | "StaleSubmission"
  | "NotAWinner"
  | "AccountNotWritable"
  | "InvalidAccountSize"
  | "InvalidSolutionLength"
  | "NotVerified"
  | "BountyMismatch"
  | "DuplicateAccounts"
  | "MintMismatch"
  | "InvalidVault"
  | "UnsupportedScheme"
  | "BountyExpired"
  | "BountyFull"
  | "AlreadyWon"
  | "InvalidProofLength"
  | "InvalidProofPoint"
  | "InvalidProof"
  | "InvalidVerifyingKey";

/** Standard Solana program errors the program returns where they describe a check exactly (5.7). */
export type StandardErrorName =
  | "MissingRequiredSignature"
  | "IncorrectProgramId"
  | "InvalidSeeds"
  | "AccountAlreadyInitialized"
  | "InvalidAccountOwner"
  | "InvalidAccountData"
  | "UninitializedAccount"
  | "IncorrectAuthority"
  | "InvalidInstructionData"
  | "NotEnoughAccountKeys"
  | "ArithmeticOverflow"
  | "InsufficientFunds";

/** Errors of the System and token programs that surface through cross-program calls (custom code 1 in both). */
export type CpiErrorName = "SystemInsufficientLamports" | "TokenInsufficientFunds";

/** Errors of the transaction rather than an instruction. */
export type TransactionErrorName =
  | "InsufficientFundsForFee"
  | "InsufficientFundsForRent"
  | "BlockhashExpired"
  | "TransactionTooLarge";

/** Errors of the simulation's chunked STARK preview, which the program does not have (spec 8). */
export type ProvisionalErrorName = "ProofBufferMismatch" | "ProofIncomplete";

/** Every error name the app can show. */
export type ErrorName =
  ProgramErrorName | StandardErrorName | CpiErrorName | TransactionErrorName | ProvisionalErrorName;

/** Where an error comes from. */
export type ErrorSource = "program" | "standard" | "cpi" | "transaction" | "provisional";

/** One row of the error table. */
export interface ErrorInfo {
  readonly name: ErrorName;
  /** Custom code for program errors (6000+), the custom code of a CPI error, otherwise null. */
  readonly code: number | null;
  readonly source: ErrorSource;
  /** The group of 5.7, or a group of this app for errors 5.7 does not list. */
  readonly group:
    | "accounts"
    | "creation"
    | "tokens"
    | "phase"
    | "submission"
    | "checks"
    | "standard"
    | "cpi"
    | "transaction"
    | "proof";
  /** Plain words, for the narrator. */
  readonly message: string;
  readonly provisional: boolean;
}

const programErrors: readonly [ProgramErrorName, ErrorInfo["group"], string][] = [
  [
    "UnsupportedVersion",
    "accounts",
    "The account has a layout version this program does not read.",
  ],
  [
    "UnsupportedMode",
    "accounts",
    "The admission mode is not handled here, or a commit-reveal bounty was given a proof scheme.",
  ],
  [
    "InvalidBoard",
    "creation",
    "The box side is not 2, 3 or 4, or the board does not have one byte per cell.",
  ],
  [
    "InvalidGivens",
    "creation",
    "A given is above the board side, or a filled value repeats in a row, column or box.",
  ],
  ["InvalidWinnerCount", "creation", "The number of winners is not from 1 to 32."],
  ["InvalidPrize", "creation", "The prize per winner is zero."],
  ["InvalidSchedule", "creation", "The deadlines break the bounds of spec 5.2."],
  [
    "AmountOverflow",
    "creation",
    "Prize per winner times the number of winners does not fit in 64 bits.",
  ],
  ["WrongAsset", "tokens", "The instruction's asset does not match the bounty's."],
  ["UnsupportedTokenProgram", "tokens", "The token program is neither SPL Token nor Token-2022."],
  [
    "UnsupportedMintExtension",
    "tokens",
    "The Token-2022 mint carries an extension outside the allowlist.",
  ],
  ["VaultMismatch", "tokens", "The vault is not the bounty's vault."],
  ["DepositMismatch", "tokens", "The vault did not grow by exactly the deposited total."],
  ["DestinationNotOwned", "tokens", "The destination token account does not belong to the payee."],
  ["CommitClosed", "phase", "The commit phase is over."],
  ["RevealNotOpen", "phase", "Reveals have not opened yet."],
  ["RevealClosed", "phase", "Reveals are over, or the unwon prizes were already refunded."],
  ["ClaimNotOpen", "phase", "This winner can be paid only from the reveal deadline."],
  [
    "CloseNotAllowed",
    "phase",
    "This bounty or submission cannot be closed now, or ever by this path.",
  ],
  [
    "CommitmentMismatch",
    "submission",
    "The revealed solution does not hash to the stored commitment.",
  ],
  ["InvalidSolution", "submission", "The revealed solution is not valid for the board."],
  ["AlreadyVerified", "submission", "This submission has already been revealed."],
  [
    "StaleSubmission",
    "submission",
    "The submission belongs to an earlier bounty at the same address.",
  ],
  [
    "NotAWinner",
    "submission",
    "The submission does not hold, or can no longer win, a winner slot.",
  ],
  ["AccountNotWritable", "checks", "An account that is written was not passed as writable."],
  ["InvalidAccountSize", "checks", "A Bounty or Submission does not have its exact layout size."],
  ["InvalidSolutionLength", "checks", "The revealed solution does not have one byte per cell."],
  ["NotVerified", "checks", "The submission has not been revealed, so it cannot be paid."],
  ["BountyMismatch", "checks", "The bounty account is not the one the submission belongs to."],
  [
    "DuplicateAccounts",
    "checks",
    "Two token accounts that must differ are the same, such as a destination and the vault.",
  ],
  ["MintMismatch", "checks", "The mint is not the bounty's mint."],
  ["InvalidVault", "tokens", "The vault does not look like a fresh associated token account."],
  [
    "UnsupportedScheme",
    "proof",
    "This program cannot check proofs of the bounty's scheme for its board size.",
  ],
  ["BountyExpired", "proof", "The bounty has expired, or its unwon prizes were refunded."],
  ["BountyFull", "proof", "Every winner slot is taken."],
  ["AlreadyWon", "proof", "This wallet has already won this bounty."],
  ["InvalidProofLength", "proof", "The proof does not have the length its scheme fixes."],
  ["InvalidProofPoint", "proof", "A point of the proof is not a valid point of its group."],
  ["InvalidProof", "proof", "The proof does not hold for this wallet and these givens."],
  [
    "InvalidVerifyingKey",
    "proof",
    "A verifying key in this program does not fit its scheme and board size.",
  ],
];

const otherErrors: readonly ErrorInfo[] = [
  ...(
    [
      ["MissingRequiredSignature", "A required signature is missing."],
      ["IncorrectProgramId", "A program account is not the expected program."],
      ["InvalidSeeds", "An address is not the expected program-derived address."],
      ["AccountAlreadyInitialized", "Something already exists at that address."],
      [
        "InvalidAccountOwner",
        "The account does not exist, or is not owned by the expected program.",
      ],
      ["InvalidAccountData", "The account does not hold the expected type of data."],
      ["UninitializedAccount", "The account is not initialized."],
      ["IncorrectAuthority", "The signer is not the account's authority."],
      ["InvalidInstructionData", "The instruction's data could not be decoded."],
      ["NotEnoughAccountKeys", "The instruction was given too few accounts."],
      ["ArithmeticOverflow", "A counter or amount would overflow."],
      ["InsufficientFunds", "An account holds too few lamports for the move."],
    ] as const
  ).map(
    ([name, message]): ErrorInfo => ({
      name,
      code: null,
      source: "standard",
      group: "standard",
      message,
      provisional: false,
    }),
  ),
  {
    name: "SystemInsufficientLamports",
    code: 1,
    source: "cpi",
    group: "cpi",
    message: "The payer holds too few lamports for this transfer or rent deposit.",
    provisional: false,
  },
  {
    name: "TokenInsufficientFunds",
    code: 1,
    source: "cpi",
    group: "cpi",
    message: "The token account holds too few tokens for this transfer.",
    provisional: false,
  },
  {
    name: "InsufficientFundsForFee",
    code: null,
    source: "transaction",
    group: "transaction",
    message: "The fee payer cannot pay the transaction fee.",
    provisional: false,
  },
  {
    name: "InsufficientFundsForRent",
    code: null,
    source: "transaction",
    group: "transaction",
    message: "The fee payer would be left with less SOL than an account must hold.",
    provisional: false,
  },
  {
    name: "BlockhashExpired",
    code: null,
    source: "transaction",
    group: "transaction",
    message: "The transaction did not land before its blockhash expired.",
    provisional: false,
  },
  {
    name: "TransactionTooLarge",
    code: null,
    source: "transaction",
    group: "transaction",
    message: "The transaction is larger than 1,232 bytes.",
    provisional: false,
  },
  ...(
    [
      [
        "ProofBufferMismatch",
        "The proof buffer does not belong to this signer and bounty, or the chunk does not fit.",
      ],
      ["ProofIncomplete", "The uploaded proof is not complete, or not fully verified."],
    ] as const
  ).map(
    ([name, message]): ErrorInfo => ({
      name,
      code: null,
      source: "provisional",
      group: "proof",
      message,
      provisional: true,
    }),
  ),
];

/** Every error the app knows, program errors first in code order (5.7). */
export const ERRORS: readonly ErrorInfo[] = [
  ...programErrors.map(
    ([name, group, message], index): ErrorInfo => ({
      name,
      code: 6000 + index,
      source: "program",
      group,
      message,
      provisional: false,
    }),
  ),
  ...otherErrors,
];

const errorsByName = new Map<ErrorName, ErrorInfo>(ERRORS.map((e) => [e.name, e]));

/** The table row of an error. */
export function errorInfo(name: ErrorName): ErrorInfo {
  const info = errorsByName.get(name);
  if (!info) throw new RangeError(`unknown error ${name}`);
  return info;
}

/** The program error with this custom code (6000 to 6039), or null. */
export function programErrorByCode(code: number): ErrorInfo | null {
  return ERRORS.find((e) => e.source === "program" && e.code === code) ?? null;
}

/**
 * Names an instruction error as a real network reports it: a custom code, or
 * the name of a standard error. A custom code below 6000 comes from a called
 * program; codes 1 of the System and token programs are named when the caller
 * says which program raised them. Unknown codes give null: show the raw error.
 */
export function decodeInstructionError(
  raw:
    | { readonly custom: number; readonly program?: "system" | "token" }
    | { readonly standard: string },
): ErrorName | null {
  if ("standard" in raw) {
    const info = errorsByName.get(raw.standard as ErrorName);
    return info && info.source === "standard" ? info.name : null;
  }
  if (raw.custom >= 6000) return programErrorByCode(raw.custom)?.name ?? null;
  if (raw.custom === 1 && raw.program === "system") return "SystemInsufficientLamports";
  if (raw.custom === 1 && raw.program === "token") return "TokenInsufficientFunds";
  return null;
}

// ---------------------------------------------------------------- instruction catalogue (spec 5.3)

/** The program's instructions (5.3, 15.10), and the simulation's STARK preview's (provisional). */
export type InstructionName =
  | "create_bounty_sol"
  | "create_bounty_token"
  | "commit"
  | "reveal"
  | "claim_sol"
  | "claim_token"
  | "close_bounty_sol"
  | "close_bounty_token"
  | "close_submission"
  | "submit_proof_sol"
  | "submit_proof_token"
  | "open_proof_buffer"
  | "write_proof_chunk"
  | "verify_proof_step"
  | "submit_buffered_proof_sol"
  | "submit_buffered_proof_token"
  | "close_winner_record";

/** Instructions of other programs that the app's transactions carry (Compute Budget, System, ATA, token). */
export type ExternalInstructionName =
  "SetComputeUnitLimit" | "SetComputeUnitPrice" | "CreateIdempotent" | "Transfer" | "MintTo";

/**
 * What a check looks at. Only "account" checks are not simulated (spec 8).
 * - account: signer, writable, account layout and address, program ids, distinct accounts.
 * - argument: the instruction's own arguments (board, amounts, mode).
 * - state: what accounts hold (existence, mode, submission state, winners, hashes).
 * - time: phase and deadline checks against the chain's clock.
 * - funds: a transfer or rent deposit the payer must cover.
 */
export type CheckKind = "account" | "argument" | "state" | "time" | "funds";

/** One check an instruction makes, in order. */
export interface CheckSpec {
  /** Unique within its instruction; shared by the SOL and token variants of the same check. */
  readonly id: string;
  /** Short and concrete, for the checklist. */
  readonly label: string;
  readonly kind: CheckKind;
  /** False for "account" checks: the simulation reports them as not simulated. */
  readonly simulated: boolean;
  /** Where the rule is stated. */
  readonly specRef: string;
  /** The error it raises, or null when it cannot fail. */
  readonly error: ErrorName | null;
  /** Further errors the same check can raise. */
  readonly otherErrors: readonly ErrorName[];
  /** When the check runs at all, if not always. */
  readonly when: string | null;
  readonly provisional: boolean;
}

/** One account of an instruction (5.3: **s** signer, **w** writable). */
export interface AccountSpec {
  readonly name: string;
  readonly signer: boolean;
  readonly writable: boolean;
  /** May be absent: the bounty and vault at creation, the submission at commit, the bounty in `close_submission` (5.3). */
  readonly mayBeAbsent: boolean;
}

/** One argument, in instruction-data order after the discriminator byte (5.3). */
export interface ArgSpec {
  readonly name: string;
  readonly type: "u8" | "u16" | "u32" | "u64" | "i64" | "[u8; 32]" | "bytes";
}

/** One instruction of the catalogue. */
export interface InstructionSpec {
  readonly name: InstructionName;
  readonly label: string;
  /** First byte of the instruction data (5.3); null for provisional ones. */
  readonly discriminator: number | null;
  readonly specRef: string;
  readonly args: readonly ArgSpec[];
  readonly accounts: readonly AccountSpec[];
  readonly checks: readonly CheckSpec[];
  /** What it does once every check has passed, in order. */
  readonly effects: readonly string[];
  readonly provisional: boolean;
}

interface CheckOptions {
  readonly otherErrors?: readonly ErrorName[];
  readonly when?: string;
  readonly provisional?: boolean;
}

function check(
  id: string,
  kind: CheckKind,
  label: string,
  error: ErrorName | null,
  specRef: string,
  options: CheckOptions = {},
): CheckSpec {
  return {
    id,
    label,
    kind,
    simulated: kind !== "account",
    specRef,
    error,
    otherErrors: options.otherErrors ?? [],
    when: options.when ?? null,
    provisional: options.provisional ?? false,
  };
}

function acct(name: string, flags: "" | "s" | "w" | "sw", mayBeAbsent = false): AccountSpec {
  return { name, signer: flags.includes("s"), writable: flags.includes("w"), mayBeAbsent };
}

const LAYOUT_ERRORS: readonly ErrorName[] = [
  "UnsupportedVersion",
  "InvalidAccountSize",
  "InvalidSeeds",
];
const MINT_ERRORS: readonly ErrorName[] = ["InvalidAccountData", "UninitializedAccount"];

// Checks shared by several instructions. Ids are local to an instruction.
const bountyExists = (ref: string) =>
  check(
    "bounty-exists",
    "state",
    "The bounty exists (an account of this program)",
    "InvalidAccountOwner",
    ref,
  );
const bountyLayout = (ref: string) =>
  check(
    "bounty-account",
    "account",
    "The bounty account has the right type, version, size and address",
    "InvalidAccountData",
    ref,
    {
      otherErrors: LAYOUT_ERRORS,
    },
  );
const submissionExists = (ref: string, note = "") =>
  check("submission-exists", "state", `The submission exists${note}`, "InvalidAccountOwner", ref);
const submissionLayout = (ref: string) =>
  check(
    "submission-account",
    "account",
    "The submission account has the right type, version and size",
    "InvalidAccountData",
    ref,
    {
      otherErrors: ["UnsupportedVersion", "InvalidAccountSize"],
    },
  );
const commitRevealMode = (ref: string) =>
  check("mode", "state", "The bounty is in commit-reveal mode (mode 0)", "UnsupportedMode", ref);

const createArgChecks: readonly CheckSpec[] = [
  check(
    "mode",
    "argument",
    "The mode is 0 or 1, and a commit-reveal bounty names no scheme",
    "UnsupportedMode",
    "5.3 create_bounty_*, 15.10",
  ),
  check(
    "board-size",
    "argument",
    "Box side is 2, 3 or 4 and the board has n × n cells",
    "InvalidBoard",
    "5.3, 5.5",
  ),
  check(
    "givens",
    "argument",
    "Givens are 0 to n, with no value repeated in a row, column or box",
    "InvalidGivens",
    "5.5",
  ),
  check(
    "winner-count",
    "argument",
    "Winner count is from 1 to 32",
    "InvalidWinnerCount",
    "5.3, 5.2",
  ),
  check("prize", "argument", "Prize per winner is above zero", "InvalidPrize", "5.3"),
  check(
    "total",
    "argument",
    "Prize per winner × winners fits in 64 bits",
    "AmountOverflow",
    "5.3, 5.6",
  ),
  check(
    "schedule",
    "time",
    "Commit deadline ≥ now + 60 s; reveal deadline ≥ commit deadline + 60 s gap + 1 h, and ≤ now + 365 days",
    "InvalidSchedule",
    "5.3, 5.2",
    { when: "commit-reveal" },
  ),
  check(
    "scheme",
    "argument",
    "The scheme is one this program has a key for, at this board size",
    "UnsupportedScheme",
    "15.10",
    { when: "proof mode" },
  ),
  check(
    "schedule-proof",
    "time",
    "Commit deadline is 0; the expiry is at least 1 h and at most 365 days away",
    "InvalidSchedule",
    "15.10",
    { when: "proof mode" },
  ),
  check(
    "bounty-address",
    "account",
    "The bounty address is the PDA of (creator, id)",
    "InvalidSeeds",
    "5.3",
  ),
  check(
    "bounty-unused",
    "state",
    "No bounty exists at that address yet",
    "AccountAlreadyInitialized",
    "5.3, 6 row 14",
  ),
];

const createSol: InstructionSpec = {
  name: "create_bounty_sol",
  label: "Create bounty (SOL)",
  discriminator: 0,
  specRef: "5.3 create_bounty_sol",
  args: [
    { name: "id", type: "u64" },
    { name: "box_side", type: "u8" },
    { name: "max_winners", type: "u8" },
    { name: "mode", type: "u8" },
    { name: "scheme", type: "u16" },
    { name: "prize_per_winner", type: "u64" },
    { name: "commit_deadline", type: "i64" },
    { name: "reveal_deadline", type: "i64" },
    { name: "cells", type: "bytes" },
  ],
  accounts: [acct("creator", "sw"), acct("bounty", "w", true), acct("system program", "")],
  checks: [
    check("signer", "account", "The creator signed", "MissingRequiredSignature", "5.3"),
    check("writable", "account", "Creator and bounty are writable", "AccountNotWritable", "5.3"),
    check(
      "system-program",
      "account",
      "The System Program id is correct",
      "IncorrectProgramId",
      "5.3",
    ),
    ...createArgChecks,
    check(
      "rent",
      "funds",
      "The creator can pay the bounty account's rent deposit",
      "SystemInsufficientLamports",
      "5.1",
    ),
    check(
      "deposit",
      "funds",
      "The creator can pay the prize pool into the bounty",
      "SystemInsufficientLamports",
      "5.6",
    ),
  ],
  effects: [
    "Create the Bounty account; the creator pays its rent",
    "Write the state, with created_slot set to this slot",
    "Move prize × winners lamports from the creator into the bounty",
  ],
  provisional: false,
};

const createToken: InstructionSpec = {
  name: "create_bounty_token",
  label: "Create bounty (token)",
  discriminator: 1,
  specRef: "5.3 create_bounty_token",
  args: createSol.args,
  accounts: [
    acct("creator", "sw"),
    acct("bounty", "w", true),
    acct("mint", ""),
    acct("creator token account", "w"),
    acct("vault", "w", true),
    acct("token program", ""),
    acct("associated token program", ""),
    acct("system program", ""),
  ],
  checks: [
    check("signer", "account", "The creator signed", "MissingRequiredSignature", "5.3"),
    check(
      "writable",
      "account",
      "Creator, bounty, creator token account and vault are writable",
      "AccountNotWritable",
      "5.3",
    ),
    check(
      "ata-program",
      "account",
      "The Associated Token Account program id is correct",
      "IncorrectProgramId",
      "5.3",
    ),
    check(
      "system-program",
      "account",
      "The System Program id is correct",
      "IncorrectProgramId",
      "5.3",
    ),
    ...createArgChecks,
    check(
      "token-program",
      "account",
      "The token program is SPL Token or Token-2022",
      "UnsupportedTokenProgram",
      "5.3, 5.6",
    ),
    check(
      "mint-account",
      "account",
      "The token program owns the mint, and it is an initialized mint",
      "InvalidAccountOwner",
      "5.6",
      {
        otherErrors: MINT_ERRORS,
      },
    ),
    check(
      "mint-extensions",
      "state",
      "Every mint extension is on the allowlist of 5.6",
      "UnsupportedMintExtension",
      "5.6",
    ),
    check(
      "vault-address",
      "account",
      "The vault is the bounty's associated token account for this mint",
      "VaultMismatch",
      "5.1, 5.6",
    ),
    check(
      "source-not-vault",
      "account",
      "The creator's token account is not the vault",
      "DuplicateAccounts",
      "5.3",
    ),
    check(
      "rent",
      "funds",
      "The creator can pay the bounty account's rent deposit",
      "SystemInsufficientLamports",
      "5.1",
    ),
    check(
      "vault-rent",
      "funds",
      "The creator can pay the vault's rent deposit",
      "SystemInsufficientLamports",
      "5.1",
    ),
    check(
      "vault-fresh",
      "state",
      "The vault looks like a fresh associated token account",
      "InvalidVault",
      "5.6",
    ),
    check(
      "deposit",
      "funds",
      "The creator's token account holds the prize pool",
      "TokenInsufficientFunds",
      "5.6",
    ),
    check(
      "deposit-exact",
      "state",
      "The vault balance grew by exactly the total",
      "DepositMismatch",
      "5.6",
    ),
  ],
  effects: [
    "Create the Bounty account; the creator pays its rent",
    "Write the state, with created_slot set to this slot",
    "Create the vault with the idempotent create; the creator pays its rent",
    "TransferChecked prize × winners from the creator's token account into the vault",
  ],
  provisional: false,
};

const commitSpec: InstructionSpec = {
  name: "commit",
  label: "Commit",
  discriminator: 2,
  specRef: "5.3 commit",
  args: [{ name: "commitment", type: "[u8; 32]" }],
  accounts: [
    acct("solver", "sw"),
    acct("bounty", "w"),
    acct("submission", "w", true),
    acct("system program", ""),
  ],
  checks: [
    check("signer", "account", "The solver signed", "MissingRequiredSignature", "5.3"),
    check(
      "writable",
      "account",
      "Solver, bounty and submission are writable",
      "AccountNotWritable",
      "5.3",
    ),
    check(
      "system-program",
      "account",
      "The System Program id is correct",
      "IncorrectProgramId",
      "5.3",
    ),
    bountyExists("5.3"),
    bountyLayout("5.3"),
    commitRevealMode("5.3 Mode"),
    check(
      "open",
      "time",
      "Commits are open: now is before the commit deadline",
      "CommitClosed",
      "5.3 commit, 5.4",
    ),
    check(
      "counter",
      "state",
      "The sequence counter has room for one more",
      "ArithmeticOverflow",
      "5.3",
    ),
    check(
      "submission-address",
      "account",
      "The submission address is the PDA of (bounty, signer)",
      "InvalidSeeds",
      "5.3 commit",
    ),
    check(
      "submission-account",
      "account",
      "The submission address is unused or holds a valid submission",
      "AccountAlreadyInitialized",
      "5.3 commit",
      { otherErrors: ["InvalidAccountData", "UnsupportedVersion", "InvalidAccountSize"] },
    ),
    check(
      "rent",
      "funds",
      "The solver can pay the submission's rent deposit",
      "SystemInsufficientLamports",
      "5.1",
      {
        when: "first commit only",
      },
    ),
  ],
  effects: [
    "Create the Submission if none exists; the solver pays its rent",
    "Store the commitment, state Committed, seq = commit_count, and the bounty's created_slot",
    "Increment commit_count",
  ],
  provisional: false,
};

const revealSpec: InstructionSpec = {
  name: "reveal",
  label: "Reveal",
  discriminator: 3,
  specRef: "5.3 reveal",
  args: [{ name: "solution", type: "bytes" }],
  accounts: [acct("solver", "s"), acct("bounty", "w"), acct("submission", "w")],
  checks: [
    check("signer", "account", "The solver signed", "MissingRequiredSignature", "5.3"),
    check("writable", "account", "Bounty and submission are writable", "AccountNotWritable", "5.3"),
    bountyExists("5.3"),
    bountyLayout("5.3"),
    commitRevealMode("5.3 Mode"),
    check(
      "opened",
      "time",
      "Reveals are open: now is at or past the commit deadline plus the 60 s gap",
      "RevealNotOpen",
      "5.3 reveal, 5.4",
      {
        otherErrors: ["ArithmeticOverflow"],
      },
    ),
    check(
      "not-closed",
      "time",
      "Reveals have not closed: now is before the reveal deadline, and no refund has run",
      "RevealClosed",
      "5.3 reveal",
    ),
    submissionExists("5.3"),
    submissionLayout("5.3"),
    check(
      "submission-address",
      "account",
      "The submission is the PDA of (bounty, signer)",
      "InvalidSeeds",
      "5.3 reveal",
    ),
    check(
      "committed",
      "state",
      "The submission is committed and not yet revealed",
      "AlreadyVerified",
      "5.3 reveal",
    ),
    check(
      "same-instance",
      "state",
      "The submission was made for this bounty instance (created slot matches)",
      "StaleSubmission",
      "5.3 reveal, 6 row 15",
    ),
    check(
      "can-win",
      "state",
      "The submission can still win: the list has room, or its number is below the highest winner",
      "NotAWinner",
      "5.3 reveal",
    ),
    check(
      "length",
      "argument",
      "The solution has one byte per cell",
      "InvalidSolutionLength",
      "5.3 reveal",
    ),
    check(
      "commitment",
      "state",
      "The solution hashes to the stored commitment",
      "CommitmentMismatch",
      "5.3 reveal, 5.5",
    ),
    check(
      "solution",
      "argument",
      "The solution matches the givens and holds 1 to n once in every row, column and box",
      "InvalidSolution",
      "5.5",
      { otherErrors: ["InvalidBoard"] },
    ),
  ],
  effects: [
    "Set the submission to Verified",
    "Insert its number into the sorted winners list; drop the highest past N",
  ],
  provisional: false,
};

const claimShared = (asset: "sol" | "token"): CheckSpec[] => [
  bountyExists("5.3"),
  bountyLayout("5.3"),
  check(
    "asset",
    "state",
    asset === "sol" ? "The bounty's asset is SOL" : "The bounty's asset matches the token program",
    "WrongAsset",
    "5.3 Asset",
  ),
  commitRevealMode("5.3 Mode"),
  submissionExists("5.3", " (it is closed once paid)"),
  submissionLayout("5.3"),
  check(
    "submission-address",
    "account",
    "The submission is the PDA of (bounty, payee)",
    "InvalidSeeds",
    "5.3 claim_*",
  ),
  check(
    "verified",
    "state",
    "The submission has been revealed and verified",
    "NotVerified",
    "5.3 claim_*",
  ),
  check(
    "same-instance",
    "state",
    "The submission was made for this bounty instance (created slot matches)",
    "StaleSubmission",
    "5.3 claim_*",
  ),
  check(
    "winner",
    "state",
    "Its sequence number is in the winners list",
    "NotAWinner",
    "5.3 claim_*",
  ),
  check(
    "open",
    "time",
    "Claim is open: now is past the reveal deadline, or its number is below N",
    "ClaimNotOpen",
    "5.3 claim_*, 5.4",
  ),
];

const claimSol: InstructionSpec = {
  name: "claim_sol",
  label: "Claim (SOL)",
  discriminator: 4,
  specRef: "5.3 claim_sol",
  args: [],
  accounts: [acct("solver", "w"), acct("bounty", "w"), acct("submission", "w")],
  checks: [
    check(
      "writable",
      "account",
      "Solver, bounty and submission are writable",
      "AccountNotWritable",
      "5.3",
    ),
    ...claimShared("sol"),
    check(
      "unpaid",
      "state",
      "A won prize is still unpaid (settlement guard)",
      "NotAWinner",
      "4, plan 2.5",
    ),
    check(
      "pay",
      "funds",
      "The bounty holds the prize above its rent deposit",
      "InsufficientFunds",
      "5.6, 6 row 22",
    ),
  ],
  effects: [
    "Pay prize_per_winner to the solver",
    "Increment claimed",
    "Close the submission; its rent returns to the solver",
  ],
  provisional: false,
};

const claimToken: InstructionSpec = {
  name: "claim_token",
  label: "Claim (token)",
  discriminator: 5,
  specRef: "5.3 claim_token",
  args: [],
  accounts: [
    acct("solver", "w"),
    acct("bounty", "w"),
    acct("submission", "w"),
    acct("mint", ""),
    acct("vault", "w"),
    acct("solver token account", "w"),
    acct("token program", ""),
  ],
  checks: [
    check(
      "writable",
      "account",
      "Solver, bounty, submission, vault and destination are writable",
      "AccountNotWritable",
      "5.3",
    ),
    check(
      "token-program",
      "account",
      "The token program is SPL Token or Token-2022",
      "UnsupportedTokenProgram",
      "5.3",
    ),
    ...claimShared("token"),
    check("mint", "account", "The mint is the bounty's mint", "MintMismatch", "5.3 Asset"),
    check(
      "vault",
      "account",
      "The vault is the bounty's vault",
      "VaultMismatch",
      "5.3 Asset, 6 row 11",
    ),
    check(
      "mint-account",
      "account",
      "The mint is an initialized mint of the token program",
      "InvalidAccountOwner",
      "5.6",
      {
        otherErrors: MINT_ERRORS,
      },
    ),
    check(
      "destination-not-vault",
      "account",
      "The destination is not the vault",
      "DuplicateAccounts",
      "5.3",
    ),
    check(
      "destination-account",
      "account",
      "The destination is a token account of the token program",
      "InvalidAccountOwner",
      "5.6",
      {
        otherErrors: MINT_ERRORS,
      },
    ),
    check(
      "destination-owner",
      "account",
      "The destination's authority is the solver",
      "DestinationNotOwned",
      "5.6, 6 row 21",
    ),
    check(
      "destination-ata",
      "account",
      "Sent by someone else: the destination is the solver's associated token account",
      "DestinationNotOwned",
      "5.3, 6 row 26",
      { when: "the solver did not sign" },
    ),
    check(
      "unpaid",
      "state",
      "A won prize is still unpaid (settlement guard)",
      "NotAWinner",
      "4, plan 2.5",
    ),
    check("pay", "funds", "The vault holds the prize", "TokenInsufficientFunds", "5.6"),
  ],
  effects: [
    "TransferChecked prize_per_winner from the vault, signed by the bounty PDA",
    "Increment claimed",
    "Close the submission; its rent returns to the solver",
  ],
  provisional: false,
};

const closeShared: readonly CheckSpec[] = [bountyExists("5.3"), bountyLayout("5.3")];

const closeFinal = check(
  "final",
  "time",
  "Winners are final: now is past the reveal deadline, or all N prizes are paid",
  "CloseNotAllowed",
  "5.3 close_bounty_*, 5.4",
  { otherErrors: ["UnsupportedMode"] },
);

const closeSol: InstructionSpec = {
  name: "close_bounty_sol",
  label: "Close bounty (SOL)",
  discriminator: 6,
  specRef: "5.3 close_bounty_sol",
  args: [],
  accounts: [acct("creator", "sw"), acct("bounty", "w")],
  checks: [
    check("signer", "account", "The creator signed", "MissingRequiredSignature", "5.3"),
    check("writable", "account", "Creator and bounty are writable", "AccountNotWritable", "5.3"),
    ...closeShared,
    check("asset", "state", "The bounty's asset is SOL", "WrongAsset", "5.3 Asset"),
    check(
      "creator",
      "state",
      "The signer is the bounty's creator",
      "IncorrectAuthority",
      "5.3 close_bounty_*",
    ),
    closeFinal,
  ],
  effects: [
    "Refund (once): pay (N − winners) × prize back to the creator and set refunded",
    "If every winner is paid: close the bounty, returning all its lamports to the creator",
  ],
  provisional: false,
};

const closeToken: InstructionSpec = {
  name: "close_bounty_token",
  label: "Close bounty (token)",
  discriminator: 7,
  specRef: "5.3 close_bounty_token",
  args: [],
  accounts: [
    acct("creator", "sw"),
    acct("bounty", "w"),
    acct("mint", ""),
    acct("vault", "w"),
    acct("creator token account", "w"),
    acct("token program", ""),
  ],
  checks: [
    check("signer", "account", "The creator signed", "MissingRequiredSignature", "5.3"),
    check(
      "writable",
      "account",
      "Creator, bounty, vault and creator token account are writable",
      "AccountNotWritable",
      "5.3",
    ),
    check(
      "token-program",
      "account",
      "The token program is SPL Token or Token-2022",
      "UnsupportedTokenProgram",
      "5.3",
    ),
    ...closeShared,
    check(
      "asset",
      "state",
      "The bounty's asset matches the token program",
      "WrongAsset",
      "5.3 Asset",
    ),
    check(
      "creator",
      "state",
      "The signer is the bounty's creator",
      "IncorrectAuthority",
      "5.3 close_bounty_*",
    ),
    closeFinal,
    check("mint", "account", "The mint address is the bounty's mint", "MintMismatch", "5.3"),
    check("vault", "account", "The vault is the bounty's vault", "VaultMismatch", "5.3"),
    check(
      "destination-not-vault",
      "account",
      "The creator's token account is not the vault",
      "DuplicateAccounts",
      "5.3",
    ),
    check(
      "destination-owner",
      "account",
      "The creator's token account is a token account of this program with the creator as authority",
      "DestinationNotOwned",
      "5.3 close_bounty_token, 5.6",
      {
        otherErrors: ["InvalidAccountOwner", ...MINT_ERRORS],
        when: "only when tokens are transferred",
      },
    ),
  ],
  effects: [
    "Refund (once): TransferChecked (N − winners) × prize to the creator and set refunded",
    "If every winner is paid: send what is left in the vault to the creator, close the vault, close the bounty",
  ],
  provisional: false,
};

const closeSubmission: InstructionSpec = {
  name: "close_submission",
  label: "Close submission",
  discriminator: 8,
  specRef: "5.3 close_submission",
  args: [],
  accounts: [acct("solver", "sw"), acct("submission", "w"), acct("bounty", "", true)],
  checks: [
    check("signer", "account", "The solver signed", "MissingRequiredSignature", "5.3"),
    check("writable", "account", "Solver and submission are writable", "AccountNotWritable", "5.3"),
    submissionExists("5.3"),
    submissionLayout("5.3"),
    check(
      "submission-address",
      "account",
      "The submission is the PDA of (its bounty, signer)",
      "InvalidSeeds",
      "5.3 close_submission, 6 row 9",
    ),
    check(
      "bounty-match",
      "account",
      "The bounty account is the one the submission names",
      "BountyMismatch",
      "5.3 close_submission",
    ),
    check(
      "never-paid",
      "state",
      "It can never be paid: only committed, its bounty is gone or re-created, or verified but not a winner",
      "CloseNotAllowed",
      "5.3 close_submission",
      { otherErrors: ["UnsupportedMode"] },
    ),
  ],
  effects: ["Close the submission; its rent returns to the solver"],
  provisional: false,
};

// ---------------------------------------------------------------- proof mode (spec 15.10)

const proofRef = "15.10 submit_proof_*";
/** The chunked STARK preview's instructions are the simulation's own (spec 8). */
const P = { provisional: true } as const;
const previewRef = "8, 15.7 (simulation only)";

const proofHeader = (asset: "sol" | "token"): CheckSpec[] => [
  check("signer", "account", "The solver signed", "MissingRequiredSignature", proofRef),
  check(
    "writable",
    "account",
    asset === "sol"
      ? "Solver, bounty and winner record are writable"
      : "Solver, bounty, winner record, vault and destination are writable",
    "AccountNotWritable",
    proofRef,
  ),
  check(
    "system-program",
    "account",
    "The System Program id is correct",
    "IncorrectProgramId",
    proofRef,
  ),
  ...(asset === "token"
    ? [
        check(
          "token-program",
          "account",
          "The token program is SPL Token or Token-2022",
          "UnsupportedTokenProgram",
          proofRef,
        ),
      ]
    : []),
  bountyExists(proofRef),
  bountyLayout(proofRef),
  check(
    "asset",
    "state",
    asset === "sol" ? "The bounty's asset is SOL" : "The bounty's asset matches the token program",
    "WrongAsset",
    proofRef,
  ),
];

/** Checks of 15.10 from the mode to the winner record. `again` for the preview's final transaction. */
const proofAdmission = (again = false, options: CheckOptions = {}): CheckSpec[] => {
  const re = (text: string) => (again ? `Again: ${text[0]?.toLowerCase()}${text.slice(1)}` : text);
  return [
    check(
      "mode",
      "state",
      re("The bounty is in proof mode (mode 1)"),
      "UnsupportedMode",
      proofRef,
      options,
    ),
    check(
      "open",
      "time",
      re("Now is before the expiry, and no refund has run"),
      "BountyExpired",
      proofRef,
      options,
    ),
    check("free-slot", "state", re("A winner slot is free"), "BountyFull", proofRef, options),
    check(
      "scheme",
      "state",
      re("This program has a key for the bounty's scheme and board size"),
      "UnsupportedScheme",
      proofRef,
      options,
    ),
    check(
      "record-address",
      "account",
      re("The winner record is the PDA of (bounty, signer)"),
      "InvalidSeeds",
      "15.10 Winner record",
      options,
    ),
    check(
      "one-per-wallet",
      "state",
      re("This wallet has no winner record of this bounty instance"),
      "AlreadyWon",
      "15.2, 15.10",
      { ...options, otherErrors: ["AccountAlreadyInitialized"] },
    ),
  ];
};

const tokenDestinationChecks = (options: CheckOptions = {}): CheckSpec[] => [
  check("mint", "account", "The mint is the bounty's mint", "MintMismatch", proofRef, options),
  check("vault", "account", "The vault is the bounty's vault", "VaultMismatch", proofRef, options),
  check(
    "mint-account",
    "account",
    "The mint is an initialized mint of the token program",
    "InvalidAccountOwner",
    "5.6",
    { ...options, otherErrors: MINT_ERRORS },
  ),
  check(
    "destination-not-vault",
    "account",
    "The destination is not the vault",
    "DuplicateAccounts",
    proofRef,
    options,
  ),
  check(
    "destination-account",
    "account",
    "The destination is a token account of the token program",
    "InvalidAccountOwner",
    "5.6",
    { ...options, otherErrors: MINT_ERRORS },
  ),
  check(
    "destination-owner",
    "account",
    "The destination's authority is the solver",
    "DestinationNotOwned",
    proofRef,
    options,
  ),
];

const proofPayChecks = (asset: "sol" | "token", options: CheckOptions = {}): CheckSpec[] => [
  check(
    "record-rent",
    "funds",
    "The solver can pay the winner record's rent deposit",
    "SystemInsufficientLamports",
    "15.10 Winner record",
    options,
  ),
  asset === "sol"
    ? check(
        "pay",
        "funds",
        "The bounty holds the prize above its rent deposit",
        "InsufficientFunds",
        "4, 5.6",
        options,
      )
    : check("pay", "funds", "The vault holds the prize", "TokenInsufficientFunds", "5.6", options),
];

const submitProof = (asset: "sol" | "token"): InstructionSpec => ({
  name: asset === "sol" ? "submit_proof_sol" : "submit_proof_token",
  label: asset === "sol" ? "Submit proof (SOL)" : "Submit proof (token)",
  discriminator: asset === "sol" ? 9 : 10,
  specRef: proofRef,
  args: [{ name: "proof", type: "bytes" }],
  accounts: [
    acct("solver", "sw"),
    acct("bounty", "w"),
    acct("winner record", "w", true),
    ...(asset === "token"
      ? [
          acct("mint", ""),
          acct("vault", "w"),
          acct("solver token account", "w"),
          acct("token program", ""),
        ]
      : []),
    acct("system program", ""),
  ],
  checks: [
    ...proofHeader(asset),
    ...proofAdmission(),
    check(
      "public-inputs",
      "state",
      "The program builds the public inputs from the signer's address and the givens",
      null,
      "15.3",
    ),
    ...(asset === "token" ? tokenDestinationChecks() : []),
    check(
      "verify",
      "state",
      "The scheme's verifier accepts the proof under its key for this board size",
      "InvalidProof",
      "15.10, 15.11",
      { otherErrors: ["InvalidProofLength", "InvalidProofPoint", "InvalidVerifyingKey"] },
    ),
    ...proofPayChecks(asset),
  ],
  effects: [
    "Create the winner record, or overwrite one of an earlier instance; the solver pays its rent",
    "Increment winners_len, then pay one prize through the settlement routine, which increments claimed",
  ],
  provisional: false,
});

const openProofBuffer: InstructionSpec = {
  name: "open_proof_buffer",
  label: "Open proof buffer (preview)",
  discriminator: null,
  specRef: previewRef,
  args: [{ name: "proof_len", type: "u32" }],
  accounts: [
    acct("solver", "sw"),
    acct("bounty", ""),
    acct("proof buffer", "w", true),
    acct("system program", ""),
  ],
  checks: [
    check("signer", "account", "The solver signed", "MissingRequiredSignature", previewRef, P),
    bountyExists(previewRef),
    bountyLayout(previewRef),
    ...proofAdmission(false, P),
    check(
      "buffer-address",
      "account",
      "The buffer address is the PDA of (bounty, signer)",
      "InvalidSeeds",
      previewRef,
      P,
    ),
    check(
      "buffer-rent",
      "funds",
      "The solver can pay the buffer's rent deposit",
      "SystemInsufficientLamports",
      previewRef,
      P,
    ),
  ],
  effects: [
    "Create a buffer bound to the signer and this bounty instance; the solver pays its rent",
  ],
  provisional: true,
};

const bufferChecks: readonly CheckSpec[] = [
  check("buffer-exists", "state", "The proof buffer exists", "InvalidAccountOwner", previewRef, P),
  check(
    "buffer-owner",
    "account",
    "The buffer belongs to the signer and this bounty",
    "ProofBufferMismatch",
    previewRef,
    P,
  ),
];

const writeProofChunk: InstructionSpec = {
  name: "write_proof_chunk",
  label: "Write proof chunk (preview)",
  discriminator: null,
  specRef: previewRef,
  args: [
    { name: "offset", type: "u32" },
    { name: "bytes", type: "bytes" },
  ],
  accounts: [acct("solver", "s"), acct("proof buffer", "w")],
  checks: [
    check("signer", "account", "The solver signed", "MissingRequiredSignature", previewRef, P),
    ...bufferChecks,
    check(
      "chunk-range",
      "argument",
      "The chunk lies inside the buffer",
      "ProofBufferMismatch",
      previewRef,
      P,
    ),
    check(
      "not-verifying",
      "state",
      "Verification has not started",
      "ProofBufferMismatch",
      previewRef,
      P,
    ),
  ],
  effects: ["Write the bytes at the offset"],
  provisional: true,
};

const verifyProofStep: InstructionSpec = {
  name: "verify_proof_step",
  label: "Verify proof step (preview)",
  discriminator: null,
  specRef: previewRef,
  args: [{ name: "step", type: "u8" }],
  accounts: [acct("solver", "s"), acct("bounty", ""), acct("proof buffer", "w")],
  checks: [
    check("signer", "account", "The solver signed", "MissingRequiredSignature", previewRef, P),
    ...bufferChecks,
    check("complete", "state", "Every chunk has been written", "ProofIncomplete", previewRef, P),
    check("step-order", "state", "Steps run in order", "ProofIncomplete", previewRef, P),
    check("verify-step", "state", "This verification step accepts", "InvalidProof", previewRef, P),
  ],
  effects: ["Record the step as passed"],
  provisional: true,
};

const submitBufferedProof = (asset: "sol" | "token"): InstructionSpec => ({
  name: asset === "sol" ? "submit_buffered_proof_sol" : "submit_buffered_proof_token",
  label:
    asset === "sol"
      ? "Finish proof and pay (SOL, preview)"
      : "Finish proof and pay (token, preview)",
  discriminator: null,
  specRef: `${previewRef}: the checks of 15.10 again in the final transaction`,
  args: [],
  accounts: [
    acct("solver", "sw"),
    acct("bounty", "w"),
    acct("winner record", "w", true),
    acct("proof buffer", "w"),
    ...(asset === "token"
      ? [
          acct("mint", ""),
          acct("vault", "w"),
          acct("solver token account", "w"),
          acct("token program", ""),
        ]
      : []),
    acct("system program", ""),
  ],
  checks: [
    ...proofHeader(asset).map((c) => ({ ...c, provisional: true })),
    ...proofAdmission(true, P),
    ...bufferChecks,
    check("verified", "state", "Every verification step passed", "ProofIncomplete", previewRef, P),
    ...(asset === "token" ? tokenDestinationChecks(P) : []),
    ...proofPayChecks(asset, P),
  ],
  effects: [
    "Create the winner record; the solver pays its rent",
    "Pay one prize through the settlement routine",
    "Close the buffer; its rent returns to the solver",
  ],
  provisional: true,
});

const closeWinnerRecord: InstructionSpec = {
  name: "close_winner_record",
  label: "Close winner record",
  discriminator: 11,
  specRef: "15.10 close_winner_record",
  args: [],
  accounts: [acct("solver", "sw"), acct("winner record", "w"), acct("bounty", "", true)],
  checks: [
    check("signer", "account", "The solver signed", "MissingRequiredSignature", "15.10"),
    check(
      "writable",
      "account",
      "Solver and winner record are writable",
      "AccountNotWritable",
      "15.10",
    ),
    check("record-exists", "state", "The winner record exists", "InvalidAccountOwner", "15.10"),
    check(
      "record-account",
      "account",
      "The winner record has the right type, version and size",
      "InvalidAccountData",
      "15.10",
      { otherErrors: ["UnsupportedVersion", "InvalidAccountSize"] },
    ),
    check(
      "record-address",
      "account",
      "The record is the PDA of (its bounty, signer)",
      "InvalidSeeds",
      "15.10",
    ),
    check(
      "bounty-match",
      "account",
      "The bounty account is the one the record names",
      "BountyMismatch",
      "15.10",
    ),
    check(
      "bounty-gone",
      "state",
      "No bounty of the record's instance exists: it is closed or was re-created",
      "CloseNotAllowed",
      "15.10",
    ),
  ],
  effects: ["Close the record; its rent returns to the solver"],
  provisional: false,
};

/** Every instruction, by name. */
export const INSTRUCTIONS: Readonly<Record<InstructionName, InstructionSpec>> = {
  create_bounty_sol: createSol,
  create_bounty_token: createToken,
  commit: commitSpec,
  reveal: revealSpec,
  claim_sol: claimSol,
  claim_token: claimToken,
  close_bounty_sol: closeSol,
  close_bounty_token: closeToken,
  close_submission: closeSubmission,
  submit_proof_sol: submitProof("sol"),
  submit_proof_token: submitProof("token"),
  open_proof_buffer: openProofBuffer,
  write_proof_chunk: writeProofChunk,
  verify_proof_step: verifyProofStep,
  submit_buffered_proof_sol: submitBufferedProof("sol"),
  submit_buffered_proof_token: submitBufferedProof("token"),
  close_winner_record: closeWinnerRecord,
};

/** One check of one instruction; throws for an unknown id. */
export function checkSpec(instruction: InstructionName, id: string): CheckSpec {
  const found = INSTRUCTIONS[instruction].checks.find((c) => c.id === id);
  if (!found) throw new RangeError(`no check ${id} in ${instruction}`);
  return found;
}

/**
 * The checks of an instruction that can raise `error`, in order: the check or
 * checks a failed transaction's error code maps to on a real network (spec 8).
 * Empty when the error maps to none, e.g. `BlockhashExpired`: show the raw error.
 */
export function checksForError(
  instruction: InstructionName,
  error: ErrorName,
): readonly CheckSpec[] {
  return INSTRUCTIONS[instruction].checks.filter(
    (c) => c.error === error || c.otherErrors.includes(error),
  );
}

/** For every instruction, every error to the ids of the checks that can raise it. */
export const ERROR_CHECKS: Readonly<
  Record<InstructionName, Readonly<Partial<Record<ErrorName, readonly string[]>>>>
> = Object.fromEntries(
  Object.values(INSTRUCTIONS).map((spec) => {
    const map: Partial<Record<ErrorName, string[]>> = {};
    for (const c of spec.checks) {
      for (const e of [c.error, ...c.otherErrors]) {
        if (e === null) continue;
        const ids = map[e] ?? [];
        ids.push(c.id);
        map[e] = ids;
      }
    }
    return [spec.name, map];
  }),
) as unknown as Record<InstructionName, Partial<Record<ErrorName, readonly string[]>>>;

/** Instruction data size in bytes, discriminator included (5.3): used for transaction sizes. */
export function instructionDataSize(name: InstructionName, variable = 0): number {
  switch (name) {
    case "create_bounty_sol":
    case "create_bounty_token":
      // id 8, box_side 1, max_winners 1, mode 1, scheme 2, prize 8, deadlines 16, cells u32 + n².
      return 1 + 8 + 1 + 1 + 1 + 2 + 8 + 8 + 8 + 4 + variable;
    case "commit":
      return 1 + 32;
    case "reveal":
      return 1 + 4 + variable;
    case "submit_proof_sol":
    case "submit_proof_token":
      return 1 + 4 + variable;
    case "open_proof_buffer":
      return 1 + 4;
    case "write_proof_chunk":
      return 1 + 4 + 4 + variable;
    case "verify_proof_step":
      return 1 + 1;
    default:
      return 1;
  }
}

/**
 * Compute units measured per instruction and box side (docs/compute.md,
 * Mollusk; phase 1 on 2026-12-21, proof mode on 2026-12-31 on the devnet
 * build with the first scheme's proofs). The simulation reports these as
 * consumed. A token row is the SPL Token figure.
 */
export const MEASURED_COMPUTE_UNITS: Readonly<
  Partial<Record<InstructionName, Readonly<Record<2 | 3 | 4, number>>>>
> = {
  create_bounty_sol: { 2: 4_980, 3: 11_155, 4: 27_460 },
  create_bounty_token: { 2: 20_811, 3: 26_986, 4: 43_291 },
  commit: { 2: 2_722, 3: 2_722, 4: 2_722 },
  reveal: { 2: 3_672, 3: 14_016, 4: 41_870 },
  claim_sol: { 2: 869, 3: 869, 4: 869 },
  claim_token: { 2: 4_551, 3: 4_551, 4: 4_551 },
  close_bounty_sol: { 2: 640, 3: 640, 4: 640 },
  close_bounty_token: { 2: 5_189, 3: 5_189, 4: 5_189 },
  close_submission: { 2: 416, 3: 416, 4: 416 },
  submit_proof_sol: { 2: 90_191, 3: 100_437, 4: 131_050 },
  submit_proof_token: { 2: 91_766, 3: 102_012, 4: 132_625 },
  close_winner_record: { 2: 431, 3: 431, 4: 431 },
};
