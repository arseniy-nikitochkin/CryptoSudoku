// The error constants against the code table of spec 5.7: every code from 6000
// to 6040, each once, with its own message. The proof-mode errors of 15.10 and
// 15.11 are 6032 to 6040.

import { describe, expect, test } from "vitest";
import * as generated from "../src/generated/index.ts";
import { getSudokuBountyErrorMessage, type SudokuBountyError } from "../src/generated/index.ts";

/** Spec 5.7, code by code. */
const TABLE: [number, string][] = [
  [6000, "UNSUPPORTED_VERSION"],
  [6001, "UNSUPPORTED_MODE"],
  [6002, "INVALID_BOARD"],
  [6003, "INVALID_GIVENS"],
  [6004, "INVALID_WINNER_COUNT"],
  [6005, "INVALID_PRIZE"],
  [6006, "INVALID_SCHEDULE"],
  [6007, "AMOUNT_OVERFLOW"],
  [6008, "WRONG_ASSET"],
  [6009, "UNSUPPORTED_TOKEN_PROGRAM"],
  [6010, "UNSUPPORTED_MINT_EXTENSION"],
  [6011, "VAULT_MISMATCH"],
  [6012, "DEPOSIT_MISMATCH"],
  [6013, "DESTINATION_NOT_OWNED"],
  [6014, "COMMIT_CLOSED"],
  [6015, "REVEAL_NOT_OPEN"],
  [6016, "REVEAL_CLOSED"],
  [6017, "CLAIM_NOT_OPEN"],
  [6018, "CLOSE_NOT_ALLOWED"],
  [6019, "COMMITMENT_MISMATCH"],
  [6020, "INVALID_SOLUTION"],
  [6021, "ALREADY_VERIFIED"],
  [6022, "STALE_SUBMISSION"],
  [6023, "NOT_A_WINNER"],
  [6024, "ACCOUNT_NOT_WRITABLE"],
  [6025, "INVALID_ACCOUNT_SIZE"],
  [6026, "INVALID_SOLUTION_LENGTH"],
  [6027, "NOT_VERIFIED"],
  [6028, "BOUNTY_MISMATCH"],
  [6029, "DUPLICATE_ACCOUNTS"],
  [6030, "MINT_MISMATCH"],
  [6031, "INVALID_VAULT"],
  [6032, "UNSUPPORTED_SCHEME"],
  [6033, "BOUNTY_EXPIRED"],
  [6034, "BOUNTY_FULL"],
  [6035, "ALREADY_WON"],
  [6036, "INVALID_PROOF_LENGTH"],
  [6037, "INVALID_PROOF_POINT"],
  [6038, "INVALID_PROOF"],
  [6039, "INVALID_VERIFYING_KEY"],
  [6040, "UPLOAD_OUT_OF_BOUNDS"],
];

const constants = Object.entries(generated).filter(([name]) => name.startsWith("SUDOKU_BOUNTY_ERROR__"));

describe("error constants", () => {
  test("each name has the code of the spec", () => {
    for (const [code, name] of TABLE) {
      const value = (generated as Record<string, unknown>)[`SUDOKU_BOUNTY_ERROR__${name}`];
      expect(value, name).toBe(code);
    }
  });

  test("there are exactly 41 constants, 6000 to 6040, each once", () => {
    expect(constants).toHaveLength(41);
    expect(constants.map(([, v]) => v as number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 41 }, (_, i) => 6000 + i),
    );
  });

  test("the proof-mode errors 6032 to 6039 are named as in spec 5.7", () => {
    const names = [
      "UnsupportedScheme", "BountyExpired", "BountyFull", "AlreadyWon",
      "InvalidProofLength", "InvalidProofPoint", "InvalidProof", "InvalidVerifyingKey",
    ];
    names.forEach((camel, i) => {
      const upper = camel.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase();
      expect((generated as Record<string, unknown>)[`SUDOKU_BOUNTY_ERROR__${upper}`], camel).toBe(6032 + i);
    });
  });

  test("every error has a message, and no two are the same", () => {
    const messages = constants.map(([, v]) => getSudokuBountyErrorMessage(v as SudokuBountyError));
    expect(messages.every((m) => typeof m === "string" && m.length > 0)).toBe(true);
    expect(new Set(messages).size).toBe(41);
  });
});
