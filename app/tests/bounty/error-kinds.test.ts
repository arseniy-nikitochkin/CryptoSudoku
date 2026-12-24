/**
 * The error kinds an adapter over the SDK raises beyond the program's 5.7
 * names, and the words the app says for each (spec 8: a failure is shown in
 * plain words, "or the raw error when it maps to none"; 7.2 "Mode-aware": a
 * mode the client does not know is refused with a typed error). The check is
 * made on the person's sentence (`describeError`) and the narrator's
 * (`failureText`).
 */

import { getAddressDecoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { ChainError, type ChainErrorDetail } from "../../src/chain/errors.ts";
import { failureText } from "../../src/features/activity/narrator.ts";
import { describeError } from "../../src/features/bounty/errors.ts";

const BOUNTY = getAddressDecoder().decode(new Uint8Array(32).fill(1));
const TOKEN_PROGRAM = getAddressDecoder().decode(new Uint8Array(32).fill(2));

const person = (detail: ChainErrorDetail) => describeError(new ChainError(detail));

const unknownProgram = (
  over: Partial<Extract<ChainErrorDetail, { kind: "unknown-program-error" }>> = {},
) =>
  ({
    kind: "unknown-program-error",
    code: 6999,
    raw: "custom program error: 0x1b57",
    instructionIndex: 0,
    landed: true,
    txId: "tx-1",
    signature: "sig",
    slot: 5,
    ...over,
  }) satisfies ChainErrorDetail;

const tokenProgram = (
  over: Partial<Extract<ChainErrorDetail, { kind: "token-program-error" }>> = {},
) =>
  ({
    kind: "token-program-error",
    tokenProgram: TOKEN_PROGRAM,
    code: 17,
    name: "AccountFrozen",
    raw: "custom program error: 0x11",
    instructionIndex: 1,
    landed: true,
    txId: "tx-1",
    signature: "sig",
    slot: 5,
    ...over,
  }) satisfies ChainErrorDetail;

const network = (over: Partial<Extract<ChainErrorDetail, { kind: "network" }>> = {}) =>
  ({
    kind: "network",
    reason: "timeout",
    raw: "fetch failed",
    txId: "tx-1",
    mayHaveLanded: true,
    ...over,
  }) satisfies ChainErrorDetail;

describe("unsupported-mode", () => {
  const detail = { kind: "unsupported-mode", bounty: BOUNTY, mode: 7 } as const;
  it("the person is told the mode and that the app neither shows nor acts on it", () => {
    expect(person(detail)).toEqual({
      summary:
        "This bounty uses admission mode 7, which this version of the app does not know, so it neither shows nor acts on it.",
      name: "UnsupportedMode",
      quiet: false,
    });
  });
  it("the narrator says the mode", () => {
    expect(failureText(detail)).toBe(
      "The bounty uses admission mode 7, which this client does not know.",
    );
  });
  it("the error's message carries the bounty and the mode", () => {
    expect(new ChainError(detail).message).toBe(
      `bounty ${BOUNTY} has mode 7, which this client does not know`,
    );
  });
});

describe("unknown-program-error keeps the raw error", () => {
  it("landed: the raw text and code are shown and the fee is said to be paid", () => {
    const said = person(unknownProgram());
    expect(said.summary).toContain("(custom program error: 0x1b57)");
    expect(said.summary).toContain("the fee was paid, but nothing changed");
    expect(said.name).toBe("Custom(6999)");
    expect(said.quiet).toBe(false);
    expect(failureText(unknownProgram())).toBe(
      "The program failed with an error this client does not know: custom program error: 0x1b57. The fee is paid; every other effect is rolled back.",
    );
  });
  it("not landed: no fee was paid", () => {
    const said = person(unknownProgram({ landed: false }));
    expect(said.summary).toContain("no fee was paid");
    expect(said.summary).not.toContain("fee was paid, but");
    expect(failureText(unknownProgram({ landed: false }))).toMatch(/No fee was paid\.$/);
  });
  it("with no code there is no name to show", () => {
    expect(person(unknownProgram({ code: null })).name).toBeNull();
  });
});

describe("token-program-error", () => {
  it("AccountFrozen says a token account is frozen by the issuer", () => {
    const said = person(tokenProgram());
    expect(said.summary).toContain("because a token account is frozen by the token's issuer");
    expect(said.summary).toContain("the fee was paid, but nothing changed");
    expect(said.name).toBe("AccountFrozen");
    expect(failureText(tokenProgram())).toBe(
      "The token program failed: a token account is frozen. The fee is paid; every other effect is rolled back.",
    );
  });
  it("another named error shows its name; an unnamed one shows the raw error", () => {
    expect(person(tokenProgram({ name: "MintMismatch" })).summary).toContain("(MintMismatch)");
    expect(failureText(tokenProgram({ name: "MintMismatch" }))).toContain("(MintMismatch)");
    const unnamed = person(tokenProgram({ name: null, code: null, raw: "weird" }));
    expect(unnamed.summary).toContain("(weird)");
    expect(unnamed.name).toBeNull();
  });
  it("not landed: no fee was paid", () => {
    expect(person(tokenProgram({ landed: false })).summary).toContain("no fee was paid");
  });
});

describe("network", () => {
  it("mayHaveLanded true: the person is told it may still have landed and to check first", () => {
    const said = person(network());
    expect(said.summary).toContain("The network did not answer in time.");
    expect(said.summary).toContain("may still have landed: check before you try again");
    expect(said.summary).not.toContain("Nothing was sent");
    expect(failureText(network())).toBe(
      "The network failed (timeout) after the transaction was sent; it may still land.",
    );
  });
  it("mayHaveLanded false: nothing was sent, try again", () => {
    const said = person(network({ mayHaveLanded: false, txId: null }));
    expect(said.summary).toContain("Nothing was sent. Try again.");
    expect(said.summary).not.toContain("may still have landed");
    expect(failureText(network({ mayHaveLanded: false, txId: null }))).toBe(
      "The network failed (timeout); nothing was sent.",
    );
  });
  it("each reason has its own words, and an RPC error shows the raw text", () => {
    expect(person(network({ reason: "rate-limited" })).summary).toContain("limiting requests");
    expect(person(network({ reason: "unreachable" })).summary).toContain("could not be reached");
    expect(person(network({ reason: "rpc-error", raw: "-32005 node behind" })).summary).toContain(
      "returned an error (-32005 node behind)",
    );
  });
});

describe("client-check", () => {
  const detail = {
    kind: "client-check",
    check: "cpi-guard",
    raw: "The source token account has CpiGuard enabled",
    instruction: "create_bounty_token",
  } as const;
  it("says what the app refused and that nothing was sent, with the check as the name", () => {
    expect(person(detail)).toEqual({
      summary:
        "The app refused to send this: The source token account has CpiGuard enabled. Nothing was sent.",
      name: "cpi-guard",
      quiet: false,
    });
  });
  it("the narrator says the app's own check stopped it", () => {
    expect(failureText(detail)).toBe(
      "The app's own check stops it before sending: The source token account has CpiGuard enabled",
    );
  });
});
