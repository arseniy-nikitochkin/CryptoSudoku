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
  [
    "a refusal of the preflight simulation",
    {
      kind: "program",
      error: "BountyFull",
      code: null,
      instruction: "submit_uploaded_proof_sol",
      instructionIndex: 0,
      checkId: "free-slot",
      landed: false,
      txId: "tx-1",
      signature: null,
      slot: null,
    },
  ],
  [
    "the app's own early check",
    { kind: "precheck", error: "BountyExpired", instruction: null, checkId: "open" },
  ],
  [
    "an early check of the client",
    { kind: "client-check", check: "cpi-guard", raw: "CpiGuard is on", instruction: null },
  ],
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
      expect(text).not.toMatch(/No fee was paid/i);
      expect(text).not.toMatch(/stopped before landing, so no fee was paid/i);
      expect(text).not.toMatch(/app's own check stops it before sending/i);
      expect(text).not.toMatch(/preflight simulation caught it/i);
    }
  });
});

describe("a submission that may still land (spec 8, 14.1)", () => {
  const SENT = { upload: "left", submitSent: true } as const;
  const MAY_LAND: ReadonlyArray<readonly [string, ChainErrorDetail]> = [
    [
      "an unknown outcome",
      {
        kind: "outcome-unknown",
        action: "prove-and-submit",
        signatures: ["sig"],
        bounty: null,
        ...SENT,
      },
    ],
    [
      "a network error that may have landed",
      { kind: "network", reason: "timeout", raw: "x", txId: "t", mayHaveLanded: true, ...SENT },
    ],
  ];

  it.each(MAY_LAND)(
    "%s, left: waits about a minute and neither proves again nor closes the upload",
    (_n, detail) => {
      const p = person(detail);
      expect(p).toMatch(/about a minute/i);
      expect(p).toMatch(/do not press Prove and submit again/i);
      expect(p).toMatch(/do not close the upload/i);
      expect(p).not.toContain("The proof was not submitted.");
      const n = narrator(detail);
      expect(n).toMatch(/about a minute/i);
      expect(n).toMatch(/prove nothing again/i);
      expect(n).toMatch(/leave the upload open/i);
      expect(n).not.toContain("The proof was not submitted.");
    },
  );

  it.each(MAY_LAND)("%s, closed: the deposit came back, and no wait is asked", (_n, detail) => {
    for (const say of [person, narrator]) {
      const text = say({ ...detail, upload: "closed" });
      expect(text).toMatch(/came back/);
      expect(text).not.toMatch(/minute/i);
    }
  });

  it.each([
    [
      "an unknown outcome whose submission was not sent",
      MAY_LAND[0]?.[1],
      { submitSent: undefined },
    ],
    ["a network error that cannot have landed", MAY_LAND[1]?.[1], { mayHaveLanded: false }],
    ["an expiry", { kind: "expired", txId: "t", attempts: 3 } as ChainErrorDetail, {}],
    ["a landed failure", ENDINGS[0]?.[1], {}],
    ["a wallet that declined", { kind: "wallet-rejected", txId: "t" } as ChainErrorDetail, {}],
    ["a stop", { kind: "cancelled" } as ChainErrorDetail, {}],
  ] as const)("%s: the advice is as before, with no wait", (_n, base, over) => {
    const detail = { ...(base as ChainErrorDetail), ...SENT, ...over } as ChainErrorDetail;
    for (const say of [person, narrator]) {
      const text = say(detail);
      expect(text).toMatch(/may still hold its deposit/);
      expect(text).not.toMatch(/minute/i);
      expect(text).not.toMatch(/do not close|leave the upload open/i);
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
