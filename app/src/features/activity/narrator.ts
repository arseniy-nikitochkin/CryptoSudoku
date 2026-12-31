/**
 * Every sentence the activity views say, in one place, so the wording can be
 * reviewed and changed together. The model (`model.ts`) holds facts; this
 * module turns them into short, present-tense, plain words per spec 5.3, 5.4,
 * 5.7, 7.2, 8 and 15. It says so when something is simulated, provisional, a
 * stub, or not simulated, and it adds no behaviour the spec does not have.
 *
 * Pure: no React, no DOM, no clock reads. Times are the chain's (spec 7.2),
 * passed in by the caller.
 */

import type { Address } from "@solana/kit";
import {
  type BalanceReason,
  type BoardCheckDetail,
  type ChainErrorDetail,
  type CheckKind,
  type CheckStatus,
  type ErrorName,
  type ExternalInstructionName,
  errorInfo,
  INSTRUCTIONS,
  type InstructionName,
  type OperationKind,
  type Party,
  type ProgramLabel,
  type StepKind,
  schemeById,
  type TxLabel,
} from "../../chain/index.ts";
import { formatDuration, formatInteger, formatUnits, shortenAddress } from "../../lib/format.ts";
import { verifyStepTopic } from "../proof/figures.ts";
import type {
  ActivityState,
  CheckView,
  LogEntry,
  OperationView,
  TxStageName,
  TxView,
} from "./model.ts";
import { currentStep, currentTx } from "./model.ts";

// ---------------------------------------------------------------- formatting

/** Slots between landing and finality (Solana's 32, as the simulation uses). */
export const FINALITY_SLOTS = 32;

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** The chain's unix time as a time of day: 1734963125 -> "14:32:05". */
export function chainTime(unixSeconds: number): string {
  return timeFormat.format(new Date(unixSeconds * 1000));
}

/** A slot with grouped digits: "380,411,672". */
export function slotText(slot: number): string {
  return formatInteger(slot);
}

/** Lamports in SOL with every significant digit: 5000n -> "0.000005 SOL". */
export function solText(lamports: bigint): string {
  return `${formatUnits(lamports, 9)} SOL`;
}

/** An amount of SOL or of a token. */
export function amountText(
  amount: bigint,
  asset: "SOL" | Address,
  decimals: number,
  symbols?: ReadonlyMap<string, string>,
): string {
  if (asset === "SOL") return solText(amount);
  const symbol = symbols?.get(asset) ?? `tokens of ${shortenAddress(asset)}`;
  return `${formatUnits(amount, decimals)} ${symbol}`;
}

/**
 * An amount in a result, in the unit the result names: `asset` is "SOL" or a mint. A token whose
 * decimals are not known is named without the amount, which would read as another one.
 */
function resultAmount(
  amount: bigint,
  result: Readonly<Record<string, unknown>>,
  symbols?: ReadonlyMap<string, string>,
): string {
  const { asset, decimals } = result;
  if (typeof asset !== "string" || asset === "SOL") return solText(amount);
  if (typeof decimals !== "number")
    return `an amount of ${symbols?.get(asset) ?? `tokens of ${shortenAddress(asset)}`}`;
  return amountText(amount, asset as Address, decimals, symbols);
}

/** Seconds as words, at least one second: 12.8 -> "13 s". */
export function secondsText(seconds: number): string {
  return formatDuration(Math.max(1, Math.round(seconds)));
}

// ---------------------------------------------------------------- names

const OPERATION_TITLES: Readonly<Record<OperationKind, string>> = {
  "create-bounty": "Create bounty",
  commit: "Commit",
  reveal: "Reveal",
  "reveal-and-claim": "Reveal and claim",
  claim: "Claim",
  "close-bounty": "Close bounty",
  "close-submission": "Recover rent",
  "prove-and-submit": "Prove and submit",
  airdrop: "Airdrop",
  "mint-test-tokens": "Mint test tokens",
  "move-clock": "Move the clock",
  reset: "Reset the simulation",
};

/** The title of an operation. */
export function operationTitle(op: OperationView): string {
  return op.kind ? OPERATION_TITLES[op.kind] : "Earlier activity";
}

/** Who acts: "You", "You · Demo key 1", "Kite · simulated creator", "Simulation control". */
export function actorText(op: OperationView): string {
  const actor = op.info?.actor;
  if (!actor) return "Unknown actor";
  switch (actor.role) {
    case "user":
      if (actor.signerKind === "wallet") return "You, through your wallet's address";
      return actor.name ? `You · ${actor.name}` : "You";
    case "simulated-creator":
      return `${actor.name ?? "A creator"} · simulated creator`;
    case "simulated-solver":
      return `${actor.name ?? "A solver"} · simulated solver`;
    case "tester":
      return "Simulation control";
  }
}

const TX_LABELS: Readonly<Record<TxLabel, string>> = {
  "create-bounty": "Create bounty",
  commit: "Commit",
  reveal: "Reveal",
  "reveal-and-claim": "Reveal and claim",
  claim: "Claim",
  "close-bounty": "Close bounty",
  "close-submission": "Close submission",
  "create-token-account": "Create token account",
  "submit-proof": "Submit proof",
  "open-proof-buffer": "Open proof buffer",
  "write-proof-chunk": "Write proof chunk",
  "verify-proof-step": "Verify proof step",
  "submit-buffered-proof": "Finish proof and pay",
  "close-winner-record": "Close winner record",
  airdrop: "Airdrop",
  "mint-test-tokens": "Mint test tokens",
};

/** What a transaction is for. */
export function txLabelText(tx: TxView): string {
  if (!tx.label) return "Transaction";
  const base = TX_LABELS[tx.label];
  if (tx.chunkIndex !== null) return `${base} ${tx.chunkIndex + 1}`;
  if (tx.verifyIndex !== null) return `${base} ${tx.verifyIndex + 1}`;
  return base;
}

/** True for the transactions of the simulation's chunked STARK preview (provisional, spec 8). */
export function isPreviewTx(tx: TxView): boolean {
  return tx.instructions.some((ix) => ix.provisional);
}

const PROGRAMS: Readonly<Record<ProgramLabel, string>> = {
  "sudoku-bounty": "Sudoku Bounty",
  "compute-budget": "Compute Budget",
  system: "System",
  "associated-token": "Associated Token Account",
  "spl-token": "SPL Token",
  "token-2022": "Token-2022",
};

/** A program's display name. */
export function programText(program: ProgramLabel): string {
  return PROGRAMS[program];
}

const EXTERNAL: Readonly<Record<ExternalInstructionName, string>> = {
  SetComputeUnitLimit: "Set compute-unit limit",
  SetComputeUnitPrice: "Set priority fee",
  CreateIdempotent: "Create token account if missing",
  Transfer: "Transfer",
  MintTo: "Mint to",
};

/** An instruction's display name: the catalogue label, or the other program's. */
export function instructionText(name: InstructionName | ExternalInstructionName): string {
  if (name in INSTRUCTIONS) return INSTRUCTIONS[name as InstructionName].label;
  return EXTERNAL[name as ExternalInstructionName] ?? name;
}

const STAGES: Readonly<Record<TxStageName, string>> = {
  built: "Built",
  "awaiting-signature": "Signature",
  signed: "Signed",
  sent: "Sent",
  processed: "Processed",
  confirmed: "Confirmed",
  finalized: "Finalized",
};

/** A stage's short name. */
export function stageText(stage: TxStageName): string {
  return STAGES[stage];
}

const CHECK_STATUS: Readonly<Record<CheckStatus, string>> = {
  pass: "Passed",
  fail: "Failed",
  skipped: "Does not apply",
  "not-simulated": "Not simulated",
  "inferred-pass": "Passed, inferred",
  "inferred-fail": "Failed, inferred",
};

/** A check status in words. */
export function checkStatusText(status: CheckStatus | "pending" | "not-reached"): string {
  if (status === "pending") return "Waiting";
  if (status === "not-reached") return "Not reached";
  return CHECK_STATUS[status];
}

const CHECK_KINDS: Readonly<Record<CheckKind, string>> = {
  account: "account",
  argument: "argument",
  state: "state",
  time: "time",
  funds: "funds",
};

/** A check kind in words. */
export function checkKindText(kind: CheckKind): string {
  return CHECK_KINDS[kind];
}

const STEP_LABELS: Readonly<Record<StepKind, string>> = {
  "read-accounts": "Read accounts",
  "validate-board": "Check the board",
  "validate-solution": "Check the solution",
  "check-schedule": "Check the schedule",
  "check-mint": "Read the mint",
  "check-phase": "Check the phase",
  "derive-addresses": "Derive addresses",
  "compute-commitment": "Hash the solution",
  "check-earlier-commit": "Look for an earlier commit",
  "store-solution": "Store the solution",
  "load-solution": "Load the solution",
  "delete-solution": "Delete the stored solution",
  "wait-for-finalized-clock": "Wait for the finalized clock",
  "load-prover": "Load prover",
  "compute-witness": "Witness",
  prove: "Prove",
  serialise: "Serialise",
  "upload-proof": "Upload",
  "verify-proof": "Verify",
};

/** A local step's short name. */
export function stepText(step: StepKind): string {
  return STEP_LABELS[step];
}

const BALANCE_REASONS: Readonly<Record<BalanceReason, string>> = {
  deposit: "prize pool deposit",
  prize: "prize",
  refund: "refund of unwon prizes",
  "rent-deposit": "rent deposit",
  "rent-return": "rent returned",
  "vault-sweep": "what was left in the vault",
  fee: "transaction fee",
  airdrop: "airdrop",
  mint: "test tokens minted",
};

/** Why money moved. */
export function balanceReasonText(reason: BalanceReason): string {
  return BALANCE_REASONS[reason];
}

const ROLES: Readonly<Record<Party["role"], string>> = {
  creator: "creator",
  solver: "solver",
  payer: "fee payer",
  bounty: "bounty account",
  vault: "vault",
  submission: "submission",
  "winner-record": "winner record",
  "proof-buffer": "proof buffer",
  "token-account": "token account",
  network: "network",
  faucet: "faucet",
};

/** One side of a movement of money: "you", "the bounty account", "the network". */
export function partyText(
  party: Party | null,
  reason: BalanceReason,
  userAddress: Address | null,
): string {
  if (party === null)
    return reason === "fee" ? "the network" : reason === "mint" ? "the mint" : "nobody";
  if (userAddress !== null && party.address === userAddress) return "you";
  return `the ${ROLES[party.role]}`;
}

/** The address of the person at this browser, when they started the operation. */
export function userAddressOf(op: OperationView): Address | null {
  const actor = op.info?.actor;
  return actor?.role === "user" ? actor.address : null;
}

const ACCOUNT_KINDS: Readonly<Record<string, string>> = {
  bounty: "Bounty",
  submission: "Submission",
  vault: "Vault",
  "token-account": "Token account",
  "winner-record": "Winner record",
  "proof-buffer": "Proof buffer",
};

/** An account kind's display name. */
export function accountKindText(kind: string): string {
  return ACCOUNT_KINDS[kind] ?? kind;
}

// ---------------------------------------------------------------- what each check protects against

/** The family of an instruction, for the sentences shared by its SOL and token variants. */
function family(instruction: InstructionName): string {
  if (instruction.startsWith("create_bounty")) return "create";
  if (instruction.startsWith("claim")) return "claim";
  if (instruction.startsWith("close_bounty")) return "close";
  if (instruction.startsWith("submit_proof")) return "submit";
  if (instruction.startsWith("submit_buffered_proof")) return "final";
  return instruction;
}

/** What a check protects against, by check id, unless its instruction says otherwise. */
const PURPOSE_BY_ID: Readonly<Record<string, string>> = {
  signer: "Only the holder of the key can act for this address.",
  writable: "An account the instruction changes must be passed as writable.",
  "system-program": "A look-alike program in that slot could fake a transfer.",
  "ata-program": "A look-alike program in that slot could fake the vault.",
  "token-program": "Only SPL Token and Token-2022 may move the prize.",
  "bounty-exists":
    "Lamports sent to an address do not make a bounty: it must be this program's account.",
  "bounty-account":
    "A wrong type, an old layout or a forged address is refused before anything is read.",
  mode: "A commit-reveal instruction never acts on a bounty in another mode.",
  "submission-exists": "There must be a submission to act on.",
  "submission-account": "A wrong type or an old layout is refused.",
  "submission-address":
    "The address comes from the bounty and the solver, never from stored fields, so nobody can use another solver's submission.",
  "same-instance": "A submission left from an earlier bounty at the same address does not count.",
  asset: "A SOL instruction never acts on a token bounty, or the reverse.",
  rent: "The payer covers the new account's rent deposit and gets it back when it closes.",
  pay: "A prize comes out of the pool, never out of the rent deposit.",
  mint: "Only the mint stored at creation.",
  vault: "Only the vault stored at creation.",
  "mint-account": "The mint must be a real mint of the token program.",
  "destination-not-vault": "Paying the vault into itself would hide a missing payment.",
  "destination-account": "The destination must be a real token account.",
  "destination-owner": "A prize or refund goes only to an account its payee controls.",
  "destination-ata":
    "When someone else sends the claim, the prize goes only to the solver's own associated token account.",
  "buffer-exists": "There must be a proof buffer to write to.",
  "buffer-owner":
    "A buffer is bound to one signer and one bounty, so nobody can write into someone else's.",
};

/** Sentences specific to one instruction family, by `family:id`. */
const PURPOSE: Readonly<Record<string, string>> = {
  "create:mode": "Phase 1 bounties are commit-reveal: mode and schemes must be zero.",
  "create:mode-proof":
    "Preview only: the simulation accepts proof mode here, and the real program refuses it today.",
  "create:board-size": "A board is 4×4, 9×9 or 16×16, one byte per cell.",
  "create:givens": "Givens that already break the rules make the puzzle unsolvable.",
  "create:winner-count": "From 1 to 32 winners keeps the winners list bounded.",
  "create:prize": "A prize of zero pays nobody.",
  "create:total":
    "The pool is the prize times the winners; an overflow would fund less than it promises.",
  "create:schedule":
    "Solvers need time: at least a minute of commits, a 60 s gap, then an hour of reveals.",
  "create:schedule-proof": "Preview only: one expiry, at least a minute and at most a year away.",
  "create:bounty-address":
    "The address comes from the creator and the id, so nobody else can create this bounty.",
  "create:bounty-unused": "An existing bounty is never overwritten.",
  "create:mint-extensions":
    "Extensions that take fees, hook transfers or move tokens from the vault would break the escrow.",
  "create:vault-address": "The vault is the bounty's own associated token account.",
  "create:source-not-vault": "The deposit must come from outside the vault.",
  "create:rent": "The creator pays the bounty account's rent deposit and gets it back at close.",
  "create:vault-rent": "The creator pays the vault's rent deposit and gets it back at close.",
  "create:vault-fresh": "A vault left from an earlier mint could be frozen or non-transferable.",
  "create:deposit": "The creator must actually hold the whole prize pool.",
  "create:deposit-exact": "The vault must hold exactly what the bounty promises.",
  "commit:open":
    "Commits close at the deadline, so their order is fixed before any solution is shown.",
  "commit:counter": "Each commit takes the next sequence number.",
  "commit:submission-account": "A commit may replace this solver's earlier commit, nothing else.",
  "commit:rent":
    "First commit only: the solver pays the submission's rent deposit, returned later.",
  "reveal:opened":
    "Reveals open only after the 60 s gap, so a revealed solution cannot be copied into a late commit.",
  "reveal:not-closed": "Reveals stop at the reveal deadline, and after a refund.",
  "reveal:committed": "Each submission is revealed once.",
  "reveal:can-win": "A submission that can no longer win does not get in.",
  "reveal:length": "The solution has one byte per cell.",
  "reveal:commitment":
    "The solution must hash to what was committed, so a solution seen later cannot be swapped in.",
  "reveal:solution":
    "The program checks the rules itself: every given kept, each value once in every row, column and box.",
  "claim:verified": "Only a revealed and verified submission is paid.",
  "claim:winner": "Only the N lowest verified sequence numbers win.",
  "claim:open":
    "A number below N can never be pushed out, so it is paid at once; any other waits for the reveal deadline.",
  "claim:unpaid": "No prize is paid twice.",
  "close:creator": "Only the creator closes the bounty.",
  "close:final": "The winners list must be final, so no winner loses an unpaid prize.",
  "close:destination-owner": "A refund goes only to a token account the creator controls.",
  "close_submission:bounty-match":
    "The bounty passed in must be the one the submission belongs to.",
  "close_submission:never-paid":
    "A submission that may still be paid cannot be closed: a winner leaves only through claim.",
  "submit:mode": "A proof is accepted only by a proof-mode bounty.",
  "submit:open": "No proof after expiry or after the refund.",
  "submit:free-slot": "After the Nth winner nothing more can be won.",
  "submit:scheme": "The program must hold a key for the bounty's scheme and board size.",
  "submit:record-address": "The winner record's address comes from the bounty and the signer.",
  "submit:one-per-wallet": "One slot per wallet, however many proofs it sends.",
  "submit:public-inputs":
    "The program builds the public inputs from the givens and the signer, so a copied proof pays only its maker.",
  "submit:verify":
    "The verifier accepts the proof only under the key for this scheme and board size, and only for these public inputs.",
  "submit:record-rent": "The solver pays the winner record's rent deposit.",
  "final:mode": "Again in the final transaction: the bounty is in proof mode.",
  "final:open": "Again: the bounty has not expired and no refund has run.",
  "final:free-slot": "Again: a winner slot is still free.",
  "final:scheme": "Again: the program holds a key for the bounty's scheme.",
  "final:one-per-wallet": "Again: this wallet holds no slot yet.",
  "final:verified": "Every verification step must have passed.",
  "final:record-rent": "The solver pays the winner record's rent deposit.",
  "open_proof_buffer:mode": "Uploads are only for proof-mode bounties.",
  "open_proof_buffer:open": "No upload after expiry or after the refund.",
  "open_proof_buffer:free-slot": "No upload once every slot is taken.",
  "open_proof_buffer:scheme": "The program must hold a key for the bounty's scheme.",
  "open_proof_buffer:one-per-wallet": "One slot per wallet.",
  "open_proof_buffer:buffer-address": "The buffer's address comes from the bounty and the signer.",
  "open_proof_buffer:buffer-rent":
    "The solver pays the buffer's rent deposit, returned at the end.",
  "write_proof_chunk:chunk-range": "A chunk must lie inside the buffer.",
  "write_proof_chunk:not-verifying": "Nothing may change once verification has started.",
  "verify_proof_step:complete": "Verification starts only when every chunk is written.",
  "verify_proof_step:step-order": "The steps run in order.",
  "verify_proof_step:verify-step": "A stub step stands in for part of a STARK verifier.",
  "close_winner_record:record-exists": "There must be a record to close.",
  "close_winner_record:record-address":
    "The record's address comes from the bounty and the signer.",
  "close_winner_record:bounty-match": "The bounty passed in must be the one the record belongs to.",
  "close_winner_record:bounty-gone":
    "A record is closed only after its bounty is closed or re-created.",
};

/** What a check protects against, in one sentence. */
export function checkPurpose(instruction: InstructionName, checkId: string): string {
  return (
    PURPOSE[`${family(instruction)}:${checkId}`] ??
    PURPOSE[`${instruction}:${checkId}`] ??
    PURPOSE_BY_ID[checkId] ??
    "Part of the instruction's rules in spec 5.3."
  );
}

/** The catalogue label of a check (`program.ts`), or its id when unknown. */
export function checkLabel(instruction: InstructionName, checkId: string): string {
  return INSTRUCTIONS[instruction]?.checks.find((c) => c.id === checkId)?.label ?? checkId;
}

// ---------------------------------------------------------------- errors

/** The name and code of an error, as "CommitClosed · 6014". */
export function errorCodeText(name: ErrorName): string {
  const info = errorInfo(name);
  if (info.source === "program") return `${name} · ${info.code}`;
  if (info.source === "cpi") return `${name} · custom ${info.code}`;
  if (info.source === "provisional") return `${name} · provisional`;
  return name;
}

/** An error's message from the 5.7 table. */
export function errorMessage(name: ErrorName): string {
  return errorInfo(name).message;
}

const UNIT_NAMES = { row: "row", column: "column", box: "box" } as const;

/** Where a board check failed, in words: "3 appears twice in row 2". Rows, columns and boxes count from 1. */
export function boardFailureText(detail: BoardCheckDetail): string {
  const side = detail.boxSide * detail.boxSide;
  const where = (cell: number) => `row ${Math.floor(cell / side) + 1}, column ${(cell % side) + 1}`;
  switch (detail.reason) {
    case "repeat":
      return detail.unit && detail.value !== null
        ? `${detail.value} appears twice in ${UNIT_NAMES[detail.unit.kind]} ${detail.unit.index + 1}.`
        : "A value repeats in a row, column or box.";
    case "given-mismatch":
      return detail.cell !== null
        ? `The given ${detail.given} at ${where(detail.cell)} was changed to ${detail.value}.`
        : "A given was changed.";
    case "empty":
      return detail.cell !== null
        ? `The cell at ${where(detail.cell)} is empty.`
        : "A cell is empty.";
    case "out-of-range":
      return detail.cell !== null
        ? `${detail.value} at ${where(detail.cell)} is above ${side}.`
        : `A value is above ${side}.`;
    case "length":
      return "The board does not have one byte per cell.";
  }
}

/** Why an action failed, in plain words. */
export function failureText(error: ChainErrorDetail): string {
  switch (error.kind) {
    case "program": {
      const check = error.checkId
        ? `“${checkLabel(error.instruction as InstructionName, error.checkId)}” fails: `
        : "";
      const fee = error.landed
        ? " The fee is paid; every other effect is rolled back."
        : " The preflight simulation caught it, so nothing was sent and no fee was paid.";
      return `${check}${errorCodeText(error.error)}. ${errorMessage(error.error)}${fee}`;
    }
    case "precheck":
      return `The app's own check stops it before sending: ${errorCodeText(error.error)}. ${errorMessage(error.error)} No fee was paid.`;
    case "expired":
      if (error.bountyOver)
        return `It was sent, in ${error.attempts} ${error.attempts === 1 ? "attempt" : "attempts"}, and ${error.bountyOver === "full" ? "the last prize went to someone else" : "the bounty was closed"} before it landed. ${error.feePaid ? "Only the fee of an earlier attempt, which failed on-chain, was paid." : "Nothing changed on-chain and no fee was paid."}`;
      return error.phaseOver
        ? `It was sent, in ${error.attempts} ${error.attempts === 1 ? "attempt" : "attempts"}, and did not land before the deadline. ${error.feePaid ? "Only the fee of an earlier attempt, which failed on-chain, was paid." : "Nothing changed on-chain and no fee was paid."} It cannot be sent again: the phase it needed is over.`
        : `It did not land in ${error.attempts} attempts and was given up. ${error.feePaid ? "The fee of an earlier attempt, which failed on-chain, was paid." : "No fee was paid."}`;
    case "transaction":
      return error.error === "TransactionTooLarge"
        ? `The transaction is ${error.sizeBytes ?? "more than 1,232"} bytes, over the 1,232-byte limit.`
        : error.error === "InsufficientFundsForRent"
          ? `The fee payer would be left with less SOL than an account must hold.${error.landed ? " The transaction landed, so the fee was paid, but nothing changed." : ""}`
          : "The fee payer cannot pay the transaction fee.";
    case "wallet-rejected":
      return "The wallet declined to sign. Nothing changed on-chain.";
    case "solution-missing":
      return "The solution for this bounty is not stored in this browser. Enter the committed solution on the board, or fill it in, then reveal.";
    case "not-found":
      return `No ${error.what.replace("-", " ")} at ${shortenAddress(error.address)}.`;
    case "cancelled":
      return "Cancelled before anything more was sent.";
    case "commit-pending":
      return "A commit from this wallet on this bounty is still pending, in this tab or another one. Nothing was sent: try again once it is confirmed or has failed.";
    case "submission-changed":
      return "The chain holds another commitment from this account than the app expected. Nothing was sent: read the warning again before committing.";
    case "outcome-unknown":
      return `It is not known whether it landed. It was signed, and the network has not said what became of it.${
        error.signatures.length > 0
          ? ` Signatures: ${error.signatures.map((signature) => shortenAddress(signature, 6)).join(", ")}.`
          : ""
      }${error.bounty ? ` Bounty: ${error.bounty}.` : ""}`;
    case "bounty-exists":
      return `An earlier create had landed: the bounty ${shortenAddress(error.bounty)} exists, with the settings of that earlier create.${
        error.signature === null
          ? " Nothing was sent now."
          : ` This create was signed (${shortenAddress(error.signature, 6)})${error.landed ? " and landed as a failure, so its fee was paid" : ""}.`
      } Press Create again only for another bounty, with another deposit.`;
    case "create-pending":
      return "Another create from this account is still running in this browser. Nothing was sent.";
    case "wallet-unsupported":
      return "The wallet can only sign and send by itself, or cannot sign, so the app cannot use it. Nothing was sent.";
    case "unavailable":
      return "The chain runs only in the browser.";
    case "unsupported-mode":
      return `The bounty uses admission mode ${error.mode}, which this client does not know.`;
    case "unknown-program-error":
      return `The program failed with an error this client does not know: ${error.raw}.${error.landed ? " The fee is paid; every other effect is rolled back." : " No fee was paid."}`;
    case "token-program-error":
      return `The token program failed${error.name === "AccountFrozen" ? ": a token account is frozen" : ` (${error.name ?? error.raw})`}.${error.landed ? " The fee is paid; every other effect is rolled back." : " No fee was paid."}`;
    case "network":
      return error.mayHaveLanded
        ? `The network failed (${error.reason}) after the transaction was sent; it may still land.`
        : `The network failed (${error.reason}); nothing was sent.`;
    case "client-check":
      return `The app's own check stops it before sending: ${error.raw}`;
  }
}

// ---------------------------------------------------------------- the narrator

/** One sentence and how to show it. */
export interface Narration {
  readonly text: string;
  readonly tone: "neutral" | "accent" | "success" | "warning" | "danger";
  /** "stage": worth announcing to a screen reader. "detail": shown only. */
  readonly level: "stage" | "detail";
  /** Marks shown next to the sentence. */
  readonly marks: readonly ("simulated" | "provisional" | "stub" | "not-simulated")[];
}

/** What the narrator needs beyond the event. */
export interface NarratorContext {
  readonly op: OperationView;
  /** Real milliseconds per slot now, to say when finality comes. */
  readonly msPerSlot: number;
  /** Token symbols by mint. */
  readonly symbols?: ReadonlyMap<string, string>;
}

const NO_MARKS: Narration["marks"] = [];

function line(
  text: string,
  tone: Narration["tone"] = "neutral",
  level: Narration["level"] = "detail",
  marks: Narration["marks"] = NO_MARKS,
): Narration {
  return { text, tone, level, marks };
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function big(value: unknown): bigint | null {
  return typeof value === "bigint" ? value : typeof value === "number" ? BigInt(value) : null;
}

function isUser(op: OperationView): boolean {
  return op.info?.actor.role === "user";
}

/** "You" for the user, else the actor's name. */
function who(op: OperationView): string {
  const actor = op.info?.actor;
  if (!actor) return "Someone";
  if (actor.role === "user") return "You";
  if (actor.role === "tester") return "The simulation";
  return actor.name ?? (actor.role === "simulated-creator" ? "A creator" : "A solver");
}

function boardSizeText(boxSide: unknown): string {
  const b = num(boxSide);
  if (b === null) return "";
  const n = b * b;
  return `${n}×${n}`;
}

function schemeText(id: unknown): string {
  const n = num(id);
  const scheme = n === null ? null : schemeById(n);
  return scheme ? scheme.label : "the chosen scheme";
}

function operationStarted(ctx: NarratorContext): Narration {
  const { op } = ctx;
  const f = op.facts;
  const user = isUser(op);
  const subject = who(op);
  switch (op.kind) {
    case "create-bounty": {
      const prize = big(f.prizePerWinner);
      const winners = num(f.maxWinners);
      const asset = f.asset === "SOL" || typeof f.asset !== "string" ? "SOL" : (f.asset as Address);
      const preview = num(f.mode) === 1;
      const money =
        prize !== null && winners !== null
          ? `: ${winners} ${winners === 1 ? "winner" : "winners"}, ${amountText(prize, asset, asset === "SOL" ? 9 : 0, ctx.symbols)} each`
          : "";
      return line(
        `${subject} ${user ? "create" : "creates"} a ${boardSizeText(f.boxSide)} ${preview ? "proof-mode bounty (preview)" : "bounty"}${asset === "SOL" ? money : ""}.`,
        "accent",
        "stage",
        preview ? ["provisional"] : NO_MARKS,
      );
    }
    case "commit":
      return line(
        `${subject} ${user ? "commit" : "commits"} a solution: only a hash of it goes on-chain now.`,
        "accent",
        "stage",
      );
    case "reveal":
      return line(
        `${subject} ${user ? "reveal" : "reveals"} the committed solution.`,
        "accent",
        "stage",
      );
    case "reveal-and-claim":
      return line(
        `${subject} ${user ? "reveal" : "reveals"} and ${user ? "claim" : "claims"} in one transaction: a number below N can never be pushed out of the winners (spec 5.4).`,
        "accent",
        "stage",
      );
    case "claim":
      return line(`${subject} ${user ? "claim" : "claims"} a prize.`, "accent", "stage");
    case "close-bounty":
      return line(
        `${subject} ${user ? "close" : "closes"} the bounty: unwon prizes go back to the creator, and the accounts close once every winner is paid.`,
        "accent",
        "stage",
      );
    case "close-submission":
      return line(
        `${subject} ${user ? "recover" : "recovers"} the rent of a submission or winner record that has no further use.`,
        "accent",
        "stage",
      );
    case "prove-and-submit":
      return op.simulated
        ? line(
            `${subject} ${user ? "prove" : "proves"} the solution with ${schemeText(f.scheme)} and ${user ? "submit" : "submits"} it. On the simulation the prover is a stub.`,
            "accent",
            "stage",
            ["stub"],
          )
        : line(
            `${subject} ${user ? "prove" : "proves"} the solution with ${schemeText(f.scheme)} in this browser and ${user ? "submit" : "submits"} the proof. The solution stays in the browser.`,
            "accent",
            "stage",
          );
    case "airdrop":
      return line(
        `The simulation's faucet sends ${big(f.lamports) !== null ? solText(big(f.lamports) as bigint) : "SOL"}.`,
        "neutral",
        "stage",
        ["simulated"],
      );
    case "mint-test-tokens":
      return line("The simulation mints test tokens.", "neutral", "stage", ["simulated"]);
    case "move-clock":
      return line(
        `The simulation moves its clock forward${num(f.seconds) !== null ? ` by ${formatDuration(num(f.seconds) as number)}` : ""}. Time never goes back.`,
        "neutral",
        "stage",
        ["simulated"],
      );
    case "reset":
      return line("The simulation starts a new world.", "neutral", "stage", ["simulated"]);
    case null:
      return line("Earlier events of this action are no longer in the history.");
  }
}

function stepStarted(
  event: Extract<LogEntry["event"], { type: "step.started" }>,
  ctx: NarratorContext,
): Narration | null {
  const { op } = ctx;
  const d = event.detail;
  const user = isUser(op);
  switch (event.step) {
    case "read-accounts":
      return line("The app reads the bounty's account from the chain.");
    case "validate-board":
      return line(
        "The app checks the givens against the rules of spec 5.5 before sending, so a mistake costs no fee.",
      );
    case "validate-solution":
      return line(
        user
          ? "The app checks your solution in this browser before anything is sent."
          : "The solver's app checks the solution before sending.",
      );
    case "check-schedule":
      return line(
        num(d.mode) === 1
          ? "The app checks the expiry: at least a minute and at most a year away (preview)."
          : "The app checks the schedule: at least a minute of commits, a 60 s gap, an hour of reveals.",
      );
    case "check-mint":
      return line("The app reads the mint and its extensions (spec 5.6).");
    case "check-phase": {
      const opens = num(d.opens);
      const closes = num(d.closes);
      if (d.again === true)
        return line(
          "The app checks again that reveals are still open and the unwon prizes were not refunded while it waited.",
        );
      return line(
        opens !== null
          ? `The app checks the phase: reveals open at ${chainTime(opens)}${closes !== null ? ` and close at ${chainTime(closes)}` : ""} on the chain's clock.`
          : "The app checks the phase.",
      );
    }
    case "derive-addresses":
      return line(
        "The app derives the program addresses from their seeds. Nobody holds a key for them.",
      );
    case "compute-commitment":
      return line(
        "The app hashes the solution with the bounty's address and the solver's: SHA-256, with no salt (spec 5.5).",
      );
    case "check-earlier-commit":
      return line(
        "The app looks for an earlier commit of this wallet on this bounty: committing again takes the next sequence number, behind every commit made since (spec 8).",
      );
    case "store-solution":
      return line(
        "The solution is stored in this browser until the reveal, under its commitment. It never leaves it (spec 8).",
      );
    case "load-solution":
      return line(
        user
          ? "The app loads the stored solution that matches your commitment on-chain."
          : "The solver loads the stored solution.",
      );
    case "delete-solution":
      return line("The stored solution is deleted: it is public on-chain now.");
    case "wait-for-finalized-clock": {
      const until = num(d.until);
      return line(
        `The app waits until the finalized clock, 32 slots behind, passes ${until !== null ? chainTime(until) : "the opening time"}, so the reveal cannot land early (spec 7.2).`,
        "neutral",
        "stage",
      );
    }
    case "load-prover":
      return line(
        "The prover module loads. A stub stands in for it; its timing is a placeholder.",
        "neutral",
        "stage",
        ["stub"],
      );
    case "compute-witness":
      return line(
        "The stub builds the witness: it checks the solution as a real prover would, and stops if there is none.",
        "neutral",
        "detail",
        ["stub"],
      );
    case "prove": {
      if (!event.placeholder || !op.simulated) {
        const ms = num(d.measuredMs);
        return line(
          `The prover makes the proof in this browser${ms !== null ? `. For this board size it was measured at ${ms < 1_000 ? `${formatInteger(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`}` : ""}. Only when it starts and ends is reported.`,
          "neutral",
          "stage",
        );
      }
      return line(
        "The stub “proves”: it waits a placeholder time and writes random bytes. They are not a proof.",
        "neutral",
        "stage",
        ["stub"],
      );
    }
    case "serialise":
      return line("The stub's bytes are serialised for the transaction.", "neutral", "detail", [
        "stub",
      ]);
    case "upload-proof": {
      const chunks = num(d.chunks);
      const bytes = num(d.chunkBytes);
      return line(
        `The proof goes up in ${chunks ?? "several"} chunks${bytes ? ` of ${formatInteger(bytes)} bytes` : ""}, 4 at a time, to a buffer bound to the solver. Illustrative design (spec 15.2).`,
        "neutral",
        "stage",
        ["provisional"],
      );
    }
    case "verify-proof": {
      const steps = num(d.steps);
      const units = num(d.computeUnits);
      const limit = num(d.stepLimit);
      const why =
        units !== null && limit !== null
          ? ` The preview assumes about ${formatInteger(units)} compute units, a placeholder above the 1,400,000 one transaction allows, so each step uses at most ${formatInteger(limit)}.`
          : "";
      return line(
        `Verification is spread over ${steps ?? "several"} transactions.${why} Illustrative design (spec 8, 15.7).`,
        "neutral",
        "stage",
        ["provisional"],
      );
    }
  }
}

function stepFinished(
  event: Extract<LogEntry["event"], { type: "step.finished" }>,
  ctx: NarratorContext,
): Narration | null {
  const d = event.detail;
  if (!event.ok) {
    const error = typeof d.error === "string" ? d.error : null;
    if (event.step === "prove" && !ctx.op.simulated)
      return line(
        "The prover stopped before the proof was made. Nothing was sent, so no fee was paid.",
        "danger",
        "stage",
      );
    if (event.step === "compute-witness" || event.step === "prove")
      return line(
        "No witness exists: the solution breaks the rules, so no proof can be made and nothing is sent.",
        "danger",
        "stage",
        ["stub"],
      );
    return line(
      `${stepText(event.step)} stops${error ? ` with ${error}` : ""}. Nothing was sent, so no fee was paid.`,
      "danger",
      "stage",
    );
  }
  switch (event.step) {
    case "compute-commitment":
      return typeof d.commitment === "string"
        ? line(`Commitment ${shortenAddress(d.commitment, 6)}.`)
        : null;
    case "check-earlier-commit":
      if (d.earlier === "same")
        return line("This commitment is on-chain already, so there is nothing to send.");
      if (d.earlier === "replaced")
        return line(
          "An earlier commitment is on-chain. The new one replaces it, as confirmed, and takes the next sequence number.",
          "warning",
        );
      return line("No earlier commit on this bounty.");
    case "store-solution": {
      const already = d.created === false;
      return d.storage === "memory"
        ? line(
            `${already ? "Already kept" : "Kept"} in memory only: closing this tab loses it, and the reveal needs it.`,
            "warning",
          )
        : line(`${already ? "Already stored" : "Stored"} in this browser's local storage.`);
    }
    case "check-schedule": {
      const commit = num(d.commitDeadline);
      const reveal = num(d.revealDeadline);
      if (commit === null || reveal === null) return null;
      return num(ctx.op.facts.mode) === 1
        ? line(`It expires at ${chainTime(reveal)}.`)
        : line(
            `Commits close at ${chainTime(commit)}; reveals run from ${chainTime(commit + 60)} to ${chainTime(reveal)}.`,
          );
    }
    case "wait-for-finalized-clock":
      return line("The finalized clock has passed the opening time.");
    default:
      return null;
  }
}

function checkNarration(
  event: Extract<LogEntry["event"], { type: "check" }>,
  entry: LogEntry,
  ctx: NarratorContext,
): Narration | null {
  const label = checkLabel(event.instruction, event.checkId);
  if (event.status === "not-simulated") {
    return entry.firstNotSimulated
      ? line(
          "Account checks such as signers, writable flags and addresses are not simulated: they cannot fail from this app's inputs (spec 8).",
          "neutral",
          "detail",
          ["not-simulated"],
        )
      : null;
  }
  if (event.status === "fail" || event.status === "inferred-fail") {
    const err = event.error ? ` ${errorCodeText(event.error)}.` : "";
    const where = event.detail ? ` ${boardFailureText(event.detail)}` : "";
    const run =
      event.run === "preflight" ? "The preflight simulation finds that it fails" : "Fails";
    return line(`${run}: ${label}.${err}${where}`, "danger", "stage");
  }
  // A pass: say what was checked, with the deadline where one is known.
  const f = ctx.op.facts;
  const fam = family(event.instruction);
  const commitDeadline = num(f.commitDeadline);
  const opens = num(f.opens);
  const closes = num(f.closes) ?? num(f.revealDeadline);
  if (fam === "commit" && event.checkId === "open" && commitDeadline !== null)
    return line(`The program checks the commit window: open until ${chainTime(commitDeadline)}.`);
  if (fam === "reveal" && event.checkId === "opened" && opens !== null)
    return line(`The program checks that reveals are open: they opened at ${chainTime(opens)}.`);
  if (fam === "reveal" && event.checkId === "not-closed" && closes !== null)
    return line(
      `The program checks that reveals have not closed: open until ${chainTime(closes)}.`,
    );
  if (fam === "reveal" && event.checkId === "commitment")
    return line("The program hashes the revealed solution: it matches the commitment.");
  if (fam === "reveal" && event.checkId === "solution")
    return line(
      "The program checks the sudoku rules itself: the solution is valid for this board.",
    );
  if (fam === "submit" && event.checkId === "verify" && ctx.op.simulated)
    return line(
      "The stub verifier accepts: it found the tag made for this wallet and board. It verifies no proof.",
      "neutral",
      "detail",
      ["stub"],
    );
  const inferred = event.status === "inferred-pass" ? " (inferred from success)" : "";
  return line(`Checks: ${label}${inferred}.`);
}

function txNarration(event: LogEntry["event"], ctx: NarratorContext): Narration | null {
  const { op } = ctx;
  if (!("txId" in event) || event.txId === null) return null;
  const tx = op.txs[event.txId];
  const name = tx ? txLabelText(tx) : "The transaction";
  const preview = tx ? isPreviewTx(tx) : false;
  const marks: Narration["marks"] = preview ? ["provisional"] : NO_MARKS;
  switch (event.type) {
    case "tx.built":
      return line(
        `The app builds the ${name.toLowerCase()} transaction: ${formatInteger(event.sizeBytes)} of ${formatInteger(event.maxSizeBytes)} bytes, a limit of ${formatInteger(event.computeUnitLimit)} compute units, a fee of ${solText(event.feeLamports)}.`,
        "neutral",
        "detail",
        marks,
      );
    case "tx.awaiting-signature": {
      if (!isUser(op)) return line(`${who(op)}'s key signs.`, "neutral", "detail", ["simulated"]);
      // On a real network the wallet is asked, and the demo key signs by itself.
      const sim: Narration["marks"] = op.simulated ? ["simulated"] : NO_MARKS;
      const signer =
        event.signerKind === "wallet"
          ? op.simulated
            ? "The simulation signs for your wallet's address without asking your wallet"
            : "Your wallet signs"
          : op.simulated
            ? "Your demo key signs"
            : "Your devnet demo key signs";
      if (tx?.label === "commit")
        return line(
          `${signer} the commit. It carries only a hash of your solution, so nobody watching can copy it.`,
          "neutral",
          "stage",
          sim,
        );
      if (tx?.label === "reveal" || tx?.label === "reveal-and-claim")
        return line(
          `${signer} the reveal. It carries your solution in the clear: commits are closed, so it can no longer be copied into one.`,
          "neutral",
          "stage",
          sim,
        );
      if (tx?.label === "submit-proof" || tx?.label === "submit-buffered-proof")
        return line(
          `${signer} the submission. It carries the proof, never the solution.`,
          "neutral",
          "stage",
          sim,
        );
      return line(`${signer} the ${name.toLowerCase()} transaction.`, "neutral", "stage", sim);
    }
    case "tx.signed":
      return line(`Signed: ${shortenAddress(event.signature, 6)}.`);
    case "tx.sent":
      if (event.preflight === "unknown")
        return line(
          "Sent. The node did not say whether its preflight simulation ran it first.",
          "neutral",
          "stage",
        );
      return event.preflight === "passed"
        ? line(
            "Sent. The RPC's preflight simulation ran it first and found no error.",
            "neutral",
            "stage",
          )
        : line(
            "Sent without the preflight simulation: the program decides, and the fee is paid either way.",
            "warning",
            "stage",
          );
    case "tx.resent":
      return line(
        `Signed again with a fresh blockhash and resent: attempt ${event.attempt} of 4, priority fee raised to ${formatInteger(event.priorityFeeMicroLamports)} micro-lamports per unit.`,
        "warning",
        "stage",
      );
    case "tx.expired":
      return line(
        event.lastValidSlot === null
          ? "It did not land before its blockhash expired. Nothing was charged."
          : `It did not land by slot ${slotText(event.lastValidSlot)}, when its blockhash expired. Nothing was charged.`,
        "warning",
        "stage",
      );
    case "tx.processed":
      return line(
        event.computeUnits === null
          ? `Landed in slot ${slotText(event.landedSlot)}.`
          : `Landed in slot ${slotText(event.landedSlot)}: ${formatInteger(event.computeUnits)} compute units used.`,
        "accent",
        "stage",
        marks,
      );
    case "tx.confirmed": {
      const seconds = (FINALITY_SLOTS * ctx.msPerSlot) / 1000;
      return line(
        `Confirmed at slot ${slotText(event.slot)}. Finalized in about ${secondsText(seconds)}.`,
        "accent",
        "stage",
      );
    }
    case "tx.finalized":
      return line(
        `Finalized: slot ${slotText(event.landedSlot)} can no longer be rolled back.`,
        "success",
        "detail",
      );
    case "tx.failed":
      return line(failureText(event.error), "danger", "stage");
    case "balance": {
      const me = userAddressOf(op);
      const amount = amountText(event.amount, event.asset, event.decimals, ctx.symbols);
      if (event.reason === "fee")
        return line(`The fee of ${amount} is paid by ${partyText(event.from, event.reason, me)}.`);
      return line(
        `${amount} moves from ${partyText(event.from, event.reason, me)} to ${partyText(event.to, event.reason, me)}: ${balanceReasonText(event.reason)}.`,
        event.reason === "prize" ? "success" : "neutral",
        event.reason === "prize" || event.reason === "refund" ? "stage" : "detail",
      );
    }
    case "account": {
      const kind = accountKindText(event.account);
      const fields = event.fields.length > 0 ? `: ${event.fields.join(", ")}` : "";
      const verb =
        event.change === "created"
          ? "is created"
          : event.change === "closed"
            ? "is closed, and its rent goes back"
            : "is written";
      return line(
        `${kind} ${shortenAddress(event.address)} ${verb}${event.change === "written" ? fields : ""}.`,
        "neutral",
        "detail",
        event.provisional ? ["provisional"] : NO_MARKS,
      );
    }
    default:
      return null;
  }
}

function finished(
  event: Extract<LogEntry["event"], { type: "operation.finished" }>,
  ctx: NarratorContext,
): Narration {
  const { op } = ctx;
  if (event.outcome === "cancelled") return line("Cancelled.", "warning", "stage");
  // Not a failure: nothing is known about it, so it is not called one (spec 8 "Devnet").
  if (event.outcome === "unknown")
    return line(
      event.error ? failureText(event.error) : "It is not known whether it landed.",
      "warning",
      "stage",
    );
  if (event.outcome === "failed")
    return line(event.error ? failureText(event.error) : "It failed.", "danger", "stage");
  const r = event.result ?? {};
  const paid = (amount: bigint) => resultAmount(amount, r, ctx.symbols);
  const user = isUser(op);
  switch (event.kind) {
    case "create-bounty": {
      const commit = num(r.commitDeadline);
      const reveal = num(r.revealDeadline);
      if (num(op.facts.mode) === 1)
        return line(
          `The bounty is open${reveal !== null ? ` until ${chainTime(reveal)}` : ""}. Preview: the real program refuses proof mode today.`,
          "success",
          "stage",
          ["provisional"],
        );
      return line(
        `The bounty is live and holds the prize${commit !== null ? `. Commits close at ${chainTime(commit)}` : ""}.`,
        "success",
        "stage",
      );
    }
    case "commit": {
      const seq = num(r.seq);
      if (r.alreadyCommitted === true)
        return line(
          `Already committed with this solution${seq !== null ? `, sequence number ${seq}` : ""}. Nothing was sent; the solution is stored in this browser for the reveal.`,
          "success",
          "stage",
        );
      return line(
        seq !== null
          ? `Committed with sequence number ${seq}. Lower numbers rank first.`
          : "Committed.",
        "success",
        "stage",
      );
    }
    case "reveal":
    case "reveal-and-claim": {
      const prize = big(r.prize);
      // `notSent`: an earlier reveal had landed, so none was sent; a claim sent alone paid.
      const earlier = typeof r.notSent === "string";
      if (r.claimed === true && prize !== null)
        return line(
          earlier
            ? `No reveal was sent, because an earlier one had landed. ${user ? "Your" : "The"} claim was sent and paid ${paid(prize)}.`
            : `${user ? "You are" : `${who(op)} is`} a winner and paid ${paid(prize)} in the same transaction.`,
          "success",
          "stage",
        );
      // A win is said only when it is known: `winner` is null when the submission was gone.
      return line(
        r.winner === true
          ? `Verified and in the winners list. The prize can be claimed once the claim opens.`
          : r.winner === false
            ? "Verified, but not among the winners."
            : "Whether it is among the winners is not known: the submission was gone before it could be read.",
        r.winner === true ? "success" : "neutral",
        "stage",
      );
    }
    case "claim":
      return line(
        big(r.prize) !== null
          ? `Paid ${paid(big(r.prize) as bigint)}, and the submission's rent returned.`
          : "Paid.",
        "success",
        "stage",
      );
    case "close-bounty": {
      const refunded = big(r.refunded) ?? 0n;
      const refund =
        refunded > 0n
          ? `${paid(refunded)} of unwon prizes went back to the creator. `
          : "No prize was left to refund. ";
      return line(
        `${refund}${r.closed === true ? "The accounts are closed and their rent returned." : "The accounts stay open until every winner is paid."}`,
        "success",
        "stage",
      );
    }
    case "close-submission":
      return line("The rent is back with the solver.", "success", "stage");
    case "prove-and-submit": {
      const prize = big(r.prize);
      const txs = num(r.transactions);
      if (r.alreadyWon === true)
        return line(
          "This wallet had already won this bounty and was paid then, so nothing more was sent.",
          "success",
          "stage",
        );
      if (!ctx.op.simulated)
        return line(
          `The program checked the proof, recorded the winner and paid${prize !== null ? ` ${paid(prize)}` : ""} in one transaction.`,
          "success",
          "stage",
        );
      return line(
        `Paid${prize !== null ? ` ${paid(prize)}` : ""} after ${txs ?? 1} ${txs === 1 ? "transaction" : "transactions"}. On the simulation the prover is a stub.`,
        "success",
        "stage",
        ["stub"],
      );
    }
    case "move-clock":
      return line("The clock has moved.", "neutral", "detail", ["simulated"]);
    default:
      return line("Done.", "success", "detail");
  }
}

/** The sentence for one log entry, or null when it has none. */
export function narrate(entry: LogEntry, ctx: NarratorContext): Narration | null {
  const event = entry.event;
  switch (event.type) {
    case "operation.started":
      return operationStarted(ctx);
    case "operation.finished":
      return finished(event, ctx);
    case "step.started":
      return stepStarted(event, ctx);
    case "step.finished":
      return stepFinished(event, ctx);
    case "step.progress":
      return null;
    case "check":
      return checkNarration(event, entry, ctx);
    case "proof.generated":
      if (!event.stub)
        return line(
          `The proof is ready: ${formatInteger(event.bytes)} bytes${event.provingMs !== null ? `, made in ${event.provingMs < 1_000 ? `${formatInteger(Math.round(event.provingMs))} ms` : `${(event.provingMs / 1_000).toFixed(1)} s`}` : ""}. It fits one transaction.`,
          "neutral",
          "stage",
        );
      return event.delivery === "chunked"
        ? line(
            `The stub made ${formatInteger(event.bytes)} bytes of random data labelled as a proof. Too large for one transaction, it goes in ${event.chunks} chunks.`,
            "neutral",
            "stage",
            ["stub", "provisional"],
          )
        : line(
            `The stub made ${formatInteger(event.bytes)} bytes of random data labelled as a proof. It fits one transaction.`,
            "neutral",
            "stage",
            ["stub"],
          );
    case "chunk":
      if (event.stage === "failed")
        return line(`Chunk ${event.index + 1} fails.`, "danger", "stage", ["provisional"]);
      if (event.stage === "sending")
        return line(
          `Chunk 1 of ${event.total} is on its way. Up to 4 travel at once, each in its own transaction.`,
          "neutral",
          "detail",
          ["provisional"],
        );
      return line(`All ${event.total} chunks are written and confirmed.`, "accent", "stage", [
        "provisional",
      ]);
    case "verify.step":
      if (event.stage === "sending")
        return line(
          `Verification step ${event.index + 1} of ${event.total} is sent: ${verifyStepTopic(event.index, event.total).toLowerCase()}, about ${formatInteger(event.computeUnits)} placeholder compute units.`,
          "neutral",
          "detail",
          ["provisional", "stub"],
        );
      if (event.stage === "failed")
        return line(`Verification step ${event.index + 1} fails.`, "danger", "stage", [
          "provisional",
        ]);
      return line(`Step ${event.index + 1} passes.`, "neutral", "detail", ["provisional", "stub"]);
    case "clock.moved":
      return line(
        `The clock moves from slot ${slotText(event.from.slot)} to ${slotText(event.to.slot)}, ${chainTime(event.to.unixTimestamp)} on the chain.`,
        "neutral",
        "stage",
        ["simulated"],
      );
    default:
      return txNarration(event, ctx);
  }
}

// ---------------------------------------------------------------- summaries

/** The operation's state in a few words: "confirmed", "awaiting signature". */
export function operationStatusText(op: OperationView, slot: number | null): string {
  if (op.status === "failed") return "failed";
  if (op.status === "cancelled") return "cancelled";
  if (op.status === "unknown") return "outcome not known";
  const tx = currentTx(op);
  if (op.status === "succeeded") {
    if (tx && tx.status === "succeeded" && !tx.stages.finalized && tx.landedSlot !== null) {
      return "confirmed";
    }
    return "done";
  }
  const step = currentStep(op);
  if (tx && tx.status === "pending" && (!step || step.startedSeq < tx.lastSeq)) {
    const latest = tx.attempts[tx.attempts.length - 1];
    if (latest?.expired && !latest.sent) return "resending";
    switch (tx.stage) {
      case "built":
        return "built";
      case "awaiting-signature":
        return "awaiting signature";
      case "signed":
        return "signed";
      case "sent":
        return slot !== null && tx.lastValidSlot !== null && slot > tx.lastValidSlot - 8
          ? "about to expire"
          : "sent";
      case "processed":
        return "processed";
      default:
        return tx.stage ?? "starting";
    }
  }
  return step ? stepText(step.step).toLowerCase() : "starting";
}

/** Seconds until a confirmed transaction is finalized, from the clock. */
export function secondsToFinality(tx: TxView, slot: number, msPerSlot: number): number | null {
  if (tx.landedSlot === null || tx.stages.finalized || tx.status !== "succeeded") return null;
  const left = tx.landedSlot + FINALITY_SLOTS - slot;
  return Math.max(0, (left * msPerSlot) / 1000);
}

/** One line for the dock's peek: "Commit · confirmed · finalizing in 9 s". */
export function peekText(
  op: OperationView,
  clock: { readonly slot: number; readonly msPerSlot: number } | null,
): string {
  const title = operationTitle(op);
  const status = operationStatusText(op, clock?.slot ?? null);
  const tx = currentTx(op);
  if (clock && tx && op.status === "succeeded") {
    const left = secondsToFinality(tx, clock.slot, clock.msPerSlot);
    if (left !== null) return `${title} · confirmed · finalizing in ${secondsText(left)}`;
    return `${title} · finalized`;
  }
  if (op.proof && op.status === "running") {
    const { chunkCounts, chunkTotal, verifySteps, verifyTotal } = op.proof;
    if (verifyTotal > 0 && verifySteps.length > 0) {
      const done = verifySteps.filter((s) => s.stage === "confirmed").length;
      return `${title} · verifying ${done} of ${verifyTotal}`;
    }
    if (chunkTotal > 0 && chunkCounts.confirmed < chunkTotal && chunkCounts.queued < chunkTotal)
      return `${title} · ${chunkCounts.confirmed} of ${chunkTotal} chunks`;
  }
  return `${title} · ${status}`;
}

/** The newest operation the person at this browser started, else the newest of anyone. */
export function peekOperation(state: ActivityState): OperationView | null {
  let newest: OperationView | null = null;
  for (const id of state.order) {
    const op = state.operations[id];
    if (!op) continue;
    if (op.info?.actor.role === "user") return op;
    newest ??= op;
  }
  return newest;
}

/** The status sentence of a check row: what happened, in words. */
export function checkRowText(check: CheckView | null, notReached: boolean): string {
  if (check) return checkStatusText(check.status);
  return checkStatusText(notReached ? "not-reached" : "pending");
}
