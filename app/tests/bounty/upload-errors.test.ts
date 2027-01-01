/**
 * What an action that ended without a win says of the upload it left (spec 7.5 "when an upload
 * stays", 8): `upload` "left" or "closed" on the error's detail, and `submitSent` when the
 * transaction that submits the proof was sent. Both the person's sentence (`describeError`) and
 * the narrator's (`failureText`) are held to it, for each ending of a run: a failure that landed,
 * an expiry, an outcome that is not known, a wallet that declined, the network, a stop.
 *
 * - "The proof was not submitted." is said only without `submitSent`.
 * - A sentence that says nothing was sent or that no fee was paid is about the proof, not its
 *   parts, so it is left out once parts of it were sent.
 * - "closed" says the deposit came back; "left" says it may still be held, and where to close it.
 * - Closing an upload from "My submissions" (`close-submission`) carries no `upload`.
 */

import { describe, expect, it } from "vitest";
import { ChainError, type ChainErrorDetail } from "../../src/chain/errors.ts";
import { failureText } from "../../src/features/activity/narrator.ts";
import { describeError } from "../../src/features/bounty/errors.ts";

const ENDINGS: ReadonlyArray<readonly [string, ChainErrorDetail]> = [
  [
    "a landed failure",
    {
      kind: "program",
      error: "InvalidProof",
      code: null,
      instruction: "submit_uploaded_proof_sol",
      instructionIndex: 0,
      checkId: "verify",
      landed: true,
      txId: "tx-1",
      signature: "sig",
      slot: 9,
    },
  ],
  ["an expiry", { kind: "expired", txId: "tx-1", attempts: 3 }],
  [
    "an outcome that is not known",
    { kind: "outcome-unknown", action: "prove-and-submit", signatures: ["sig"], bounty: null },
  ],
  ["a wallet that declined", { kind: "wallet-rejected", txId: "tx-1" }],
  [
    "the network",
    {
      kind: "network",
      reason: "unreachable",
      raw: "fetch failed",
      txId: "tx-1",
      mayHaveLanded: true,
    },
  ],
  ["a stop", { kind: "cancelled" }],
];

const person = (detail: ChainErrorDetail) => describeError(new ChainError(detail)).summary;
const narrator = (detail: ChainErrorDetail) => failureText(detail);

const CLOSED_PERSON = "What had been uploaded was closed again, and its deposit came back.";
const CLOSED_NARRATOR = "The upload was closed and its deposit came back.";

describe.each(ENDINGS)("%s", (_name, detail) => {
  it("without `upload` says nothing of an upload, and never that the proof was not submitted", () => {
    for (const text of [person(detail), narrator(detail)]) {
      expect(text).not.toMatch(/upload/i);
      expect(text).not.toContain("The proof was not submitted.");
    }
  });

  it.each([
    ["person", person, CLOSED_PERSON],
    ["narrator", narrator, CLOSED_NARRATOR],
  ] as const)(
    "closed, %s: says the proof was not submitted and the deposit came back",
    (_w, say, closed) => {
      const text = say({ ...detail, upload: "closed" });
      expect(text).toContain("The proof was not submitted.");
      expect(text).toContain(closed);
      expect(text).not.toMatch(/may still hold/);
    },
  );

  it.each([
    ["person", person],
    ["narrator", narrator],
  ] as const)(
    "left, %s: says the proof was not submitted and that the upload may still hold its deposit",
    (_w, say) => {
      const text = say({ ...detail, upload: "left" });
      expect(text).toContain("The proof was not submitted.");
      expect(text).toMatch(/may still hold its deposit/);
      expect(text).toContain("My submissions");
      expect(text).not.toMatch(/came back/);
    },
  );

  it.each([
    ["person", person],
    ["narrator", narrator],
  ] as const)(
    "with `submitSent`, %s: the proof was sent, so it is not said to be unsubmitted",
    (_w, say) => {
      for (const upload of ["left", "closed"] as const) {
        const text = say({ ...detail, upload, submitSent: true });
        expect(text, upload).not.toContain("The proof was not submitted.");
        expect(text, upload).toMatch(upload === "left" ? /may still hold/ : /came back/);
      }
    },
  );

  it("leaves out what is said of nothing being sent, whatever the ending: parts of the proof were", () => {
    for (const say of [person, narrator]) {
      const text = say({ ...detail, upload: "left" });
      expect(text).not.toMatch(/Nothing was sent/);
      expect(text).not.toMatch(/Nothing changed on-chain/);
      expect(text).not.toMatch(/No fee was paid/);
    }
  });
});

describe("what each ending keeps of its own reason", () => {
  it("a landed failure still names the check and the error, with the fee paid", () => {
    const text = person({
      ...(ENDINGS[0]?.[1] as ChainErrorDetail),
      upload: "closed",
      submitSent: true,
    });
    expect(text).toMatch(/did not pass/);
    expect(text).toMatch(/fee was paid/);
  });

  it("an expiry still says it did not land in its attempts", () => {
    const text = person({ kind: "expired", txId: "t", attempts: 3, upload: "left" });
    expect(text).toMatch(/3 attempts/);
  });

  it("a wallet that declined still says so", () => {
    expect(person({ kind: "wallet-rejected", txId: "t", upload: "closed" })).toMatch(/declined/);
    expect(narrator({ kind: "wallet-rejected", txId: "t", upload: "closed" })).toMatch(/declined/);
  });
});

describe("closing an upload from My submissions", () => {
  it("has no upload of its own to report: an error of it carries no `upload`, and says nothing of one left", () => {
    const error = new ChainError({
      kind: "outcome-unknown",
      action: "close-submission",
      signatures: ["sig"],
      bounty: null,
    });
    expect(error.detail.upload).toBeUndefined();
    expect(describeError(error).summary).not.toMatch(
      /may still hold its deposit|was not submitted/,
    );
  });
});
