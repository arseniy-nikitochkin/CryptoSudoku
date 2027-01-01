import { ChainError, submissionMayLand } from "../../chain/errors.ts";
import type { OperationKind } from "../../chain/events.ts";
import { type ErrorName, errorInfo } from "../../chain/program.ts";
import { isModuleNotFetched } from "../../lib/moduleNotFetched.ts";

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
  /**
   * "notice" for what is not a failure: an outcome that is not known, or a
   * create that had landed already. The default is a failure.
   */
  readonly tone?: "failure" | "notice";
  /** Signatures to show, for an outcome that is not known. */
  readonly signatures?: readonly string[];
  /** A bounty to link to. */
  readonly bounty?: string;
};

/** What each operation is called in a sentence about its outcome. */
const OPERATIONS: Record<OperationKind, string> = {
  "create-bounty": "creation of the bounty",
  commit: "commit",
  reveal: "reveal",
  "reveal-and-claim": "reveal and claim",
  claim: "claim",
  "close-bounty": "close",
  "close-submission": "recovery of the rent",
  "prove-and-submit": "proof submission",
  airdrop: "airdrop",
  "mint-test-tokens": "minting of test tokens",
  "move-clock": "move of the clock",
  reset: "reset",
};

/** Sentences for the errors a person is most likely to meet; the rest use the table's own words. */
const SENTENCES: Partial<Record<ErrorName, string>> = {
  InvalidBoard: "This board size is not supported. Use 4×4, 9×9 or 16×16.",
  InvalidGivens:
    "The puzzle has a given that breaks the rules: a value repeats in a row, column or box, or one is too large.",
  InvalidWinnerCount: "The number of winners must be from 1 to 32.",
  InvalidPrize: "The prize per winner must be more than zero.",
  InvalidSchedule:
    "The deadlines are outside the allowed range: commits stay open at least a minute, and reveals at least an hour after a one-minute gap. A proof-mode bounty stays open at least an hour. No deadline may be more than a year away.",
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
  InsufficientFundsForRent:
    "This account would be left with less SOL than Solana requires an account to hold. Add SOL first.",
  AlreadyWon: "This wallet has already won this bounty, and a wallet wins it once.",
  BountyFull: "Every prize of this bounty has been won.",
  BountyExpired: "This bounty has expired: proofs are accepted only before its expiry.",
  UnsupportedScheme:
    "The program on this network has no key to check proofs of this scheme for this board size.",
  InvalidProof: "The program checked the proof, and it did not pass.",
  InvalidProofLength: "The proof does not have the length the program reads.",
  InvalidProofPoint: "Part of the proof is not a valid point, so the program could not check it.",
  UploadOutOfBounds: "A part of the proof would not fit in its upload.",
  InvalidVerifyingKey: "The program's key for this scheme is damaged, so it cannot check proofs.",
};

/** A creation the deployed program refused for its mode or scheme (spec 8 "A program without the scheme"). */
function refusedKind(instruction: string | null, error: ErrorName): boolean {
  return (
    (instruction === "create_bounty_sol" || instruction === "create_bounty_token") &&
    (error === "UnsupportedScheme" || error === "UnsupportedMode")
  );
}

const REFUSED_KIND =
  "The program on this network does not accept this kind of bounty yet. Nothing was deposited.";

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
  submit_uploaded_proof_sol: "the proof submission",
  submit_uploaded_proof_token: "the proof submission",
  resize_proof_upload: "opening the proof upload",
  write_proof_upload: "writing a part of the proof",
  close_proof_upload: "closing the proof upload",
  submit_proof_token: "the proof submission",
  close_winner_record: "closing the winner record",
};

/**
 * True when part of the app could not be fetched. After a deploy the files of
 * the previous version are gone, so a page opened before it fails this way;
 * reloading gets the new version.
 */
export function isStaleBuildError(error: unknown): boolean {
  return error instanceof Error && isModuleNotFetched(error.message);
}

/** True when a prover's files could not be loaded, which a reload can cure (spec 8 "After a deploy"). */
export function isProverNotLoaded(error: unknown): boolean {
  return (
    error instanceof ChainError &&
    error.detail.kind === "client-check" &&
    error.detail.check === "prover-not-loaded"
  );
}

/** What is left of a proof whose upload had begun when the run ended (spec 7.5). */
const UPLOAD_LEFT: Record<"left" | "closed" | "may-land", string> = {
  closed: "What had been uploaded was closed again, and its deposit came back.",
  left: "What had been uploaded may still hold its deposit. If you have not won, close it on the “My submissions” page to get the deposit back. While the bounty is open you can also press Prove and submit again, which goes on with it.",
  // Closing or rewriting the upload now would make the submission fail (spec 14.1).
  "may-land":
    "What had been uploaded may still hold its deposit, and the proof can still arrive for about a minute. Until then, do not press Prove and submit again, and do not close the upload: either would stop it. After that, if you have not won, close the upload on the “My submissions” page to get its deposit back.",
};

/** A sentence that says nothing was sent or changed: false once parts of a proof were. */
const NOTHING_SENT =
  / ?(Nothing was sent(, so no fee was paid| now)?\.|Nothing changed( on-chain)?[^.]*\.|It was stopped before landing, so no fee was paid\.)( Try again\.)?/g;

/** {@link describeAny}, and for a proof that is uploaded what the run left behind. */
export function describeError(
  error: unknown,
  options: { readonly memoryOnly?: boolean; readonly reading?: boolean } = {},
): PlainError {
  const plain = describeAny(error, options);
  const detail = error instanceof ChainError ? error.detail : null;
  if (detail?.upload === undefined) return plain;
  const left = detail.upload === "left" && submissionMayLand(detail) ? "may-land" : detail.upload;
  const reason = plain.summary.replace(NOTHING_SENT, "").trim();
  const submitted = detail.submitSent ? "" : " The proof was not submitted.";
  return { ...plain, quiet: false, summary: `${reason}${submitted} ${UPLOAD_LEFT[left]}` };
}

/**
 * Says a failed action in plain words. Every `ChainError` detail has a sentence. With `reading`
 * the error is of a screen's own read, which is repeated by itself: whether something was sent
 * is not its business (spec 8 "Refreshing").
 */
function describeAny(
  error: unknown,
  options: { readonly memoryOnly?: boolean; readonly reading?: boolean } = {},
): PlainError {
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
      if (refusedKind(d.instruction, d.error))
        return { summary: `${REFUSED_KIND} ${fee}`, name: d.error, quiet: false };
      return { summary: `${lead} ${sentenceFor(d.error)} ${fee}`, name: d.error, quiet: false };
    }
    case "precheck":
      // Not a failure: a win from earlier, for example of a call whose outcome was not known.
      if (d.error === "AlreadyWon")
        return {
          summary:
            "This wallet has already won this bounty and was paid when it won. Nothing more was sent.",
          name: null,
          quiet: false,
          tone: "notice",
        };
      if (refusedKind(d.instruction, d.error))
        return { summary: `${REFUSED_KIND} Nothing was sent.`, name: d.error, quiet: false };
      return {
        summary: options.reading
          ? sentenceFor(d.error)
          : `${sentenceFor(d.error)} Nothing was sent.`,
        name: d.error,
        quiet: false,
      };
    case "expired":
      if (d.bountyOver) {
        return {
          summary: `The transaction was sent, in ${d.attempts} ${d.attempts === 1 ? "attempt" : "attempts"}, but ${d.bountyOver === "full" ? "the last prize went to someone else" : "the bounty was closed"} before it landed. ${d.feePaid ? "Only the fee of an earlier attempt, which failed on-chain, was paid." : "Nothing changed on-chain, and no fee was paid."} Trying again cannot win it.`,
          name: "BlockhashExpired",
          quiet: false,
        };
      }
      return {
        summary: d.phaseOver
          ? `The transaction was sent, in ${d.attempts} ${d.attempts === 1 ? "attempt" : "attempts"}, but did not land before the deadline. ${d.feePaid ? "Only the fee of an earlier attempt, which failed on-chain, was paid." : "Nothing changed on-chain, and no fee was paid."} It cannot be sent again: the phase it needed is over.`
          : `The transaction did not land, even after ${d.attempts} attempts. ${d.feePaid ? "The fee of an earlier attempt, which failed on-chain, was paid; nothing else changed." : "Nothing changed."} Try again.`,
        name: "BlockhashExpired",
        quiet: false,
      };
    case "transaction":
      return {
        summary: d.landed
          ? `${sentenceFor(d.error)} The transaction landed, so the fee was paid, but nothing changed.`
          : sentenceFor(d.error),
        name: d.error,
        quiet: false,
      };
    case "wallet-rejected":
      return {
        summary: "The wallet declined to sign. Nothing changed on-chain.",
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
          "Nothing was sent: the commitment on-chain changed, or the app read an older one. The chain holds another commitment from this account on this bounty than the app expected, for example from another tab, or because an earlier read was behind. Press Commit to read the warning again for what the chain holds now.",
        name: null,
        quiet: false,
      };
    case "outcome-unknown": {
      const create = d.action === "create-bounty";
      return {
        summary: `It is not known whether the ${OPERATIONS[d.action]} landed. It was signed, and the network has not said what became of it. ${
          d.signatures.length > 0
            ? `Its ${d.signatures.length === 1 ? "signature is" : "signatures are"} below, to look up in an explorer. `
            : ""
        }The page reads the chain again by itself.${
          create
            ? options.memoryOnly
              ? " While this page stays open, and until the app has told you that the bounty exists, pressing Create again cannot deposit twice: the app looks for the earlier bounty first. After a reload, or from another tab, it can, because this browser could not keep the record."
              : " Until the app has told you that the bounty exists, in this tab or another, pressing Create again cannot deposit twice: the app looks for the earlier bounty first and sends nothing when it exists."
            : ""
        }`,
        name: null,
        quiet: false,
        tone: "notice",
        signatures: d.signatures,
        ...(d.bounty ? { bounty: d.bounty } : {}),
      };
    }
    case "bounty-exists": {
      const sent =
        d.signature === null
          ? "Nothing was sent now."
          : d.landed
            ? "This create was signed and sent, but the bounty existed, so it failed on-chain and its fee was paid. Its signature is below."
            : "This create was signed before the bounty was seen. Its signature is below.";
      return {
        summary: `An earlier create of yours had landed, so the bounty exists. It has the settings of that earlier create (board, prize, winners, schedule), not those in the form now. ${sent} Press Create again only for another bounty, with another deposit.`,
        name: null,
        quiet: false,
        tone: "notice",
        bounty: d.bounty,
        ...(d.signature !== null ? { signatures: [d.signature] } : {}),
      };
    }
    case "create-pending":
      return {
        summary:
          "Another create from this account is still running in this browser, in this tab or another. This one was refused, not queued, and nothing was sent. Wait for the other to end, then press Create again if you still need to.",
        name: null,
        quiet: false,
      };
    case "wallet-unsupported":
      return {
        summary:
          "This wallet cannot be used: it can only sign and send by itself, or it cannot sign. The app has to send and resend its own transactions. Nothing was sent. Connect another wallet or use the devnet demo key.",
        name: null,
        quiet: false,
      };
    case "unavailable":
      return {
        summary:
          d.reason === "server"
            ? "Chain actions run only in the browser."
            : "This browser has no WebCrypto, which the chain gateway needs.",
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
      if (options.reading) {
        return {
          summary: `${lead} This is about reading the chain, not about anything you sent. It is read again by itself.`,
          name: null,
          quiet: false,
        };
      }
      const outcome = d.mayHaveLanded
        ? "The transaction was sent and may still have landed: check before you try again."
        : "Nothing was sent. Try again.";
      // A transaction that may still land is not a failure: its outcome is not known.
      return {
        summary: `${lead} ${outcome}`,
        name: null,
        quiet: false,
        ...(d.mayHaveLanded ? { tone: "notice" as const } : {}),
      };
    }
    case "client-check":
      if (d.check === "prover-required") {
        return {
          summary:
            "This app has no prover for this bounty's scheme and board size, so it cannot be solved here. Nothing was sent.",
          name: d.check,
          quiet: false,
        };
      }
      if (d.check === "upload-in-use") {
        return {
          summary:
            "A proof for this bounty is being uploaded from this page. Wait until that run has ended, then try again.",
          name: d.check,
          quiet: false,
        };
      }
      if (d.check === "state:upload-changed") {
        return {
          summary:
            "The proof upload was closed or changed by something else, for example this account in another tab. Nothing was paid. Close the other run, then try again.",
          name: d.check,
          quiet: false,
        };
      }
      if (d.check === "state:upload-incomplete") {
        return {
          summary:
            "A part of the proof could not be written, even after three tries. Nothing was paid. Try again in a moment.",
          name: d.check,
          quiet: false,
        };
      }
      if (d.check === "prover-not-loaded") {
        return {
          summary:
            "The prover could not be loaded, so no proof was made and nothing was sent. A newer version of the app is probably out: reload the page to get it. Reloading clears the digits you entered.",
          name: null,
          quiet: false,
        };
      }
      if (d.check === "prover") {
        return {
          summary: `The prover in this browser stopped with an error, so no proof was made (${d.raw.replace(/\.$/, "")}). Nothing was sent. Try again.`,
          name: d.check,
          quiet: false,
        };
      }
      if (d.check.startsWith("solution-store:")) {
        return {
          summary:
            "This browser would not let the app read or save your stored solution. Nothing was sent. Free some space for this site, or try again.",
          name: d.check,
          quiet: false,
        };
      }
      return {
        summary: options.reading
          ? `The app could not read this: ${d.raw.replace(/\.?$/, ".")}`
          : `The app refused to send this: ${d.raw.replace(/\.?$/, ".")} Nothing was sent.`,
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
