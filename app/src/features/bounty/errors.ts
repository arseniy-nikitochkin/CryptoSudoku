import { ChainError } from "../../chain/errors.ts";
import { type ErrorName, errorInfo } from "../../chain/program.ts";

/** An action that needs an account was started with none chosen. */
export class NoSignerError extends Error {
  constructor() {
    super("Choose who acts first: use a demo key, or connect a wallet.");
    this.name = "NoSignerError";
  }
}

/** An error written for a person. */
export type PlainError = {
  /** What happened, in a sentence or two. */
  readonly summary: string;
  /** The 5.7 error name, or the error's own name, for those who want it. */
  readonly name: string | null;
  /** True for something the person did on purpose, such as cancelling. */
  readonly quiet: boolean;
};

/** Sentences for the errors a person is most likely to meet; the rest use the table's own words. */
const SENTENCES: Partial<Record<ErrorName, string>> = {
  InvalidBoard: "This board size is not supported. Use 4×4, 9×9 or 16×16.",
  InvalidGivens:
    "The puzzle has a given that breaks the rules: a value repeats in a row, column or box, or one is too large.",
  InvalidWinnerCount: "The number of winners must be from 1 to 32.",
  InvalidPrize: "The prize per winner must be more than zero.",
  InvalidSchedule:
    "The deadlines are outside the allowed range: commits stay open at least a minute, and reveals at least an hour after a one-minute gap.",
  AmountOverflow: "The prize times the number of winners is too large to hold.",
  UnsupportedMintExtension:
    "This token has an extension the program does not accept, so a bounty cannot be paid in it.",
  UnsupportedMode: "This bounty's admission mode is not one the program accepts.",
  CommitClosed: "Commits for this bounty have closed.",
  RevealNotOpen: "Reveals have not opened yet.",
  RevealClosed: "The reveal window is over, or the unwon prizes were already refunded.",
  ClaimNotOpen: "This winner can be paid only after the reveal deadline.",
  CloseNotAllowed: "This cannot be closed yet, or not by this action.",
  CommitmentMismatch: "The stored solution does not match what was committed.",
  InvalidSolution: "The solution breaks the rules of the puzzle.",
  AlreadyVerified: "This submission has already been revealed.",
  NotAWinner: "This submission does not hold a winner slot.",
  NotVerified: "This submission has not been revealed yet, so it cannot be paid.",
  SystemInsufficientLamports:
    "This account has too little SOL for the deposit, the rent and the fee.",
  TokenInsufficientFunds: "This account has too few tokens for the deposit.",
  InsufficientFunds: "This account has too little SOL for the move.",
  InsufficientFundsForFee: "This account cannot pay the transaction fee. Add SOL first.",
  AlreadyWon: "This account already holds a winner slot on this bounty.",
  NoFreeSlot: "Every winner slot is taken.",
  BountyExpired: "This bounty has expired.",
  SchemeNotAccepted: "This bounty does not accept that proof scheme.",
};

function sentenceFor(name: ErrorName): string {
  return SENTENCES[name] ?? errorInfo(name).message;
}

const INSTRUCTIONS: Record<string, string> = {
  create_bounty_sol: "creating the bounty",
  create_bounty_token: "creating the bounty",
  commit: "the commit",
  reveal: "the reveal",
  claim_sol: "the claim",
  claim_token: "the claim",
  close_bounty_sol: "closing the bounty",
  close_bounty_token: "closing the bounty",
  close_submission: "closing the submission",
  submit_proof_sol: "the proof submission",
  submit_proof_token: "the proof submission",
};

/*
 * The browsers' messages for a module that could not be fetched: Chrome and
 * Edge, Firefox, Safari. The same test as TanStack Router's own.
 */
const MODULE_NOT_FETCHED =
  /^(?:(?:Failed to fetch|error loading) dynamically imported module|Importing a module script failed)/;

/**
 * True when part of the app could not be fetched. After a deploy the files of
 * the previous version are gone, so a page opened before it fails this way;
 * reloading gets the new version.
 */
export function isStaleBuildError(error: unknown): boolean {
  return error instanceof Error && MODULE_NOT_FETCHED.test(error.message);
}

/** Says a failed action in plain words. Every `ChainError` detail has a sentence. */
export function describeError(error: unknown): PlainError {
  if (error instanceof NoSignerError) {
    return { summary: error.message, name: null, quiet: false };
  }
  if (isStaleBuildError(error)) {
    return {
      summary:
        "Part of the app could not be loaded. A newer version is probably out: reload the page.",
      name: null,
      quiet: false,
    };
  }
  if (!(error instanceof ChainError)) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      summary: `Something went wrong: ${message}`,
      name: error instanceof Error ? error.name : null,
      quiet: false,
    };
  }
  const d = error.detail;
  switch (d.kind) {
    case "program": {
      const what = INSTRUCTIONS[d.instruction];
      const lead = what ? `The program refused ${what}.` : "The program refused the action.";
      const fee = d.landed
        ? "The transaction landed, so the fee was paid, but nothing changed."
        : "It was stopped before landing, so no fee was paid.";
      return { summary: `${lead} ${sentenceFor(d.error)} ${fee}`, name: d.error, quiet: false };
    }
    case "precheck":
      return {
        summary: `${sentenceFor(d.error)} Nothing was sent.`,
        name: d.error,
        quiet: false,
      };
    case "expired":
      return {
        summary: `The transaction did not land, even after ${d.attempts} attempts. Nothing changed. Try again.`,
        name: "BlockhashExpired",
        quiet: false,
      };
    case "transaction":
      return { summary: sentenceFor(d.error), name: d.error, quiet: false };
    case "wallet-rejected":
      return {
        summary: "The wallet declined to sign. Nothing was sent.",
        name: null,
        quiet: false,
      };
    case "solution-missing":
      return {
        summary:
          "This browser has no stored solution for this commitment. The solution is kept only in the browser that committed it, and clearing site data removes it. To reveal, enter the solution you committed on the board, or fill it in, then reveal.",
        name: null,
        quiet: false,
      };
    case "not-found":
      return {
        summary: `No ${d.what.replace("-", " ")} was found at that address.`,
        name: null,
        quiet: false,
      };
    case "cancelled":
      return { summary: "Cancelled.", name: null, quiet: true };
    case "commit-pending":
      return {
        summary:
          "A commit from this account on this bounty is still pending, in this tab or another one. Nothing was sent. Wait until it is confirmed or has failed, then try again if you still need to.",
        name: null,
        quiet: false,
      };
    case "submission-changed":
      return {
        summary:
          "Your commitment on-chain changed after you confirmed the warning, for example through another tab or browser. Nothing was sent. Read the warning again before committing.",
        name: null,
        quiet: false,
      };
    case "not-wired":
      return {
        summary:
          "Devnet is not available yet. It waits for the TypeScript SDK (M7) and the devnet deployment (M8). Use the simulation for now.",
        name: "NotWiredError",
        quiet: false,
      };
    case "unavailable":
      return {
        summary:
          d.reason === "server"
            ? "Chain actions run only in the browser."
            : "This browser has no WebCrypto, which the simulation needs.",
        name: null,
        quiet: false,
      };
    case "unsupported-mode":
      return {
        summary: `This bounty uses admission mode ${d.mode}, which this version of the app does not know, so it neither shows nor acts on it.`,
        name: "UnsupportedMode",
        quiet: false,
      };
    case "unknown-program-error": {
      const fee = d.landed
        ? "The transaction landed, so the fee was paid, but nothing changed."
        : "It was stopped before landing, so no fee was paid.";
      return {
        summary: `The program refused the action with an error this version of the app does not know (${d.raw}). ${fee}`,
        name: d.code !== null ? `Custom(${d.code})` : null,
        quiet: false,
      };
    }
    case "token-program-error": {
      const fee = d.landed
        ? "The transaction landed, so the fee was paid, but nothing changed."
        : "It was stopped before landing, so no fee was paid.";
      const lead =
        d.name === "AccountFrozen"
          ? "The token program refused the transfer because a token account is frozen by the token's issuer."
          : `The token program refused the transfer (${d.name ?? d.raw}).`;
      return { summary: `${lead} ${fee}`, name: d.name, quiet: false };
    }
    case "network": {
      const lead =
        d.reason === "rate-limited"
          ? "The network endpoint is limiting requests."
          : d.reason === "timeout"
            ? "The network did not answer in time."
            : d.reason === "unreachable"
              ? "The network endpoint could not be reached."
              : `The network endpoint returned an error (${d.raw}).`;
      const outcome = d.mayHaveLanded
        ? "The transaction was sent and may still have landed: check before you try again."
        : "Nothing was sent. Try again.";
      return { summary: `${lead} ${outcome}`, name: null, quiet: false };
    }
    case "client-check":
      return {
        summary: `The app refused to send this: ${d.raw.replace(/\.?$/, ".")} Nothing was sent.`,
        name: d.check,
        quiet: false,
      };
  }
}

/** The `precheck` or `program` error name of a failure, for mapping it to a form field. */
export function errorNameOf(error: unknown): ErrorName | null {
  return error instanceof ChainError && error.detail.kind === "precheck"
    ? error.detail.error
    : null;
}
