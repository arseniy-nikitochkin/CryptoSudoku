/**
 * What the screens say of a result that devnet may not know (spec 8 "Devnet",
 * "What a closed account no longer tells"; 7.2 "Revealing again"): a reveal
 * says it won only when `winner` is true; a closed submission whose end the
 * chain no longer tells is "closed, result not known" and never won or missed;
 * a payout with no slot or signature, and a commit with no sequence number,
 * are shown without those and without "null". The gateway is a fake devnet one.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { RevealResult } from "../../src/chain/gateway.ts";
import { until } from "../helpers/app.tsx";
import { solved } from "../helpers/boards.ts";
import { actAs, body, openDevnet, press, teardownDevnet } from "../helpers/devnetApp.tsx";
import {
  BOUNTY,
  commitmentOf,
  committedStatus,
  createFakeDevnet,
  makeBounty,
  makeSolverStatus,
  NOW,
  revealResult,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const REVEALABLE = () =>
  makeSolverStatus({
    outcome: "pending",
    seq: 3,
    nextAction: { kind: "reveal", closesAt: NOW + 5_000, alsoClaims: false },
    solutionStored: true,
    solutionStorage: "local-storage",
  });

async function revealWith(result: Partial<RevealResult>): Promise<string> {
  const fake = createFakeDevnet();
  fake.on("getBounty", async () => makeBounty({ phase: "reveal" }));
  fake.on("getSolverStatus", async () => REVEALABLE());
  fake.on("reveal", async () => revealResult(result));
  await openDevnet(`/bounties/${BOUNTY}`, { fake });
  await actAs(SOLVER);
  await until(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
  await press(/^Reveal solution$/);
  await until(() => expect(document.querySelector("[data-reveal-result]")).not.toBeNull());
  return document.querySelector("[data-reveal-result]")?.textContent ?? "";
}

/** A win, a slot held, or a payout, said of the solver ("Whether you won is not known" is not one). */
const CLAIMS_A_WIN =
  /(?<!whether )you won|you hold a winner slot|you were paid|was paid\.|prize can be claimed/i;

describe("a reveal says a win only when it is known", () => {
  // Every combination of `winner`, `notSent`, `claimDue` and `claimed` that the contract allows
  // (gateway.ts, `RevealResult`): `winner` is null only when the submission was gone, which is
  // what `submission-closed` says; `claimDue` and `claimed` need a reveal that landed or an earlier
  // one that was verified; a claim in the same transaction pays, so it means a win.
  const UNKNOWN: ReadonlyArray<[string, Partial<RevealResult>]> = [
    ["sent, submission gone before it could be read", { winner: null }],
    ["not sent: submission closed", { winner: null, notSent: "submission-closed", signatures: [] }],
    [
      "not sent: submission closed, a claim said due",
      { winner: null, notSent: "submission-closed", claimDue: true, signatures: [] },
    ],
    ["sent, winner null with a claim said due", { winner: null, claimDue: true }],
  ];

  it.each(UNKNOWN)("%s: no win, no slot and no payout is claimed", async (_name, result) => {
    const said = await revealWith(result);
    expect(said).not.toMatch(CLAIMS_A_WIN);
    expect(said).toMatch(/not known/i);
  });

  const NOT_A_WINNER: ReadonlyArray<[string, Partial<RevealResult>]> = [
    ["sent, valid but not a winner", { winner: false }],
    ["earlier reveal verified, not a winner", { winner: false, notSent: "already-verified" }],
  ];

  it.each(NOT_A_WINNER)(
    "%s: says the solution is valid and others hold the slots",
    async (_n, result) => {
      const said = await revealWith(result);
      expect(said).not.toMatch(CLAIMS_A_WIN);
      expect(said).toMatch(/others hold the winner slots/i);
    },
  );

  it("not sent because an earlier reveal was verified: says nothing was sent and why", async () => {
    const said = await revealWith({ winner: false, notSent: "already-verified", signatures: [] });
    expect(said).toMatch(/(nothing|no reveal) was sent/i);
    expect(said).toMatch(/earlier reveal/i);
  });

  it("not sent because the submission is closed: says it was paid or closed, and nothing about a win", async () => {
    const said = await revealWith({ winner: null, notSent: "submission-closed", signatures: [] });
    expect(said).toMatch(/(nothing|no reveal) was sent/i);
    expect(said).toMatch(/no longer exists/i);
    expect(said).toMatch(/paid or closed/i);
    expect(said).not.toMatch(/(?<!whether )you won|you hold a winner slot|you were paid/i);
  });

  const WON: ReadonlyArray<[string, Partial<RevealResult>, RegExp]> = [
    [
      "sent, winner, claim due",
      { winner: true, claimDue: true },
      /winner slot.*claimed after the reveal deadline/i,
    ],
    [
      "earlier reveal verified, winner, claim due",
      { winner: true, claimDue: true, notSent: "already-verified", signatures: [] },
      /winner slot.*claimed after the reveal deadline/i,
    ],
    [
      "sent with its claim: paid",
      { winner: true, claimed: true, prize: 500_000_000n },
      /you won, and 0\.5 SOL was paid/i,
    ],
  ];

  it.each(WON)("%s: says the win", async (_name, result, expected) => {
    const said = await revealWith(result);
    expect(said).toMatch(expected);
  });
});

describe("a submission that is closed and whose end is not known", () => {
  const closedStatus = () =>
    makeSolverStatus({
      outcome: "closed-unknown",
      seq: 1,
      nextAction: { kind: "nothing", reason: "bounty-closed" },
    });

  it("the bounty page says it is closed and does not say whether the solver won or missed", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty({ phase: "closed" }));
    fake.on("getSolverStatus", async () => closedStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-outcome]")).not.toBeNull());
    const outcome = document.querySelector("[data-outcome]") as HTMLElement;
    expect(outcome.getAttribute("data-outcome")).toBe("closed-unknown");
    expect(outcome.textContent).toMatch(/closed/i);
    expect(outcome.textContent).toMatch(/does not say whether you won/i);
    expect(outcome.textContent).not.toMatch(
      /you won and|were paid|did not reveal|missed|not among/i,
    );
  });

  it("the submissions list labels it closed, not won, not missed", async () => {
    const fake = createFakeDevnet();
    fake.on("listSolverStatuses", async () => [closedStatus()]);
    fake.on("getBounty", async () => makeBounty({ phase: "closed" }));
    await openDevnet("/me?tab=submissions", { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("li[data-outcome]")).not.toBeNull());
    const row = document.querySelector("li[data-outcome]") as HTMLElement;
    expect(row.getAttribute("data-outcome")).toBe("closed-unknown");
    expect(row.textContent).toMatch(/Submission closed/);
    expect(row.textContent).not.toMatch(/Won|Missed|Not a winner/);
  });
});

describe("what the chain no longer tells", () => {
  it("a payout with no slot and no signature is shown by its amount alone", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty({ phase: "closed" }));
    fake.on("getSolverStatus", async () =>
      makeSolverStatus({
        outcome: "won-paid",
        seq: 0,
        isWinner: true,
        paid: { amount: 500_000_000n, slot: null, signature: null },
        nextAction: { kind: "nothing", reason: "paid" },
      }),
    );
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-outcome=won-paid]")).not.toBeNull());
    const said = document.querySelector("[data-outcome=won-paid]")?.textContent ?? "";
    expect(said).toMatch(/you won and were paid 0\.5 SOL/i);
    expect(body()).not.toMatch(/\bnull\b|undefined|NaN/);
  });

  it("a payout with no slot and no signature is shown in the submissions list without them", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty({ phase: "closed" }));
    fake.on("listSolverStatuses", async () => [
      makeSolverStatus({
        outcome: "won-paid",
        seq: 0,
        paid: { amount: 500_000_000n, slot: null, signature: null },
        nextAction: { kind: "nothing", reason: "paid" },
      }),
    ]);
    await openDevnet("/me?tab=submissions", { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("li[data-outcome=won-paid]")).not.toBeNull());
    expect(body()).not.toMatch(/\bnull\b|undefined|NaN/);
    expect(document.querySelector("li[data-outcome=won-paid]")?.textContent).toMatch(
      /Won and paid/,
    );
  });

  it("a commit whose number could not be read back says so, and gives no number", async () => {
    const { commitResult } = await import("../helpers/fakeDevnet.ts");
    const fake = createFakeDevnet();
    const first = solved(2, 3);
    const committed = await commitmentOf(BOUNTY, SOLVER, first);
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    fake.on("commit", async () => commitResult({ seq: null, commitment: committed }));
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    const { pasteBoard } = await import("../helpers/devnetApp.tsx");
    await pasteBoard([...first].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    const said = document.querySelector("[data-committed]")?.textContent ?? "";
    expect(said).toMatch(/commit number could not be read back/i);
    expect(said).not.toMatch(/as number/i);
    expect(said).not.toMatch(/\bnull\b|NaN|undefined/);
  });

  it("a submission with no sequence number shows no number, on the page and in the list", async () => {
    const fake = createFakeDevnet();
    const status = makeSolverStatus({
      outcome: "pending",
      seq: null,
      nextAction: {
        kind: "wait",
        waitsFor: "reveal",
        opensAt: NOW + 3_660,
        commitAgainUntil: null,
      },
    });
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => status);
    fake.on("listSolverStatuses", async () => [status]);
    const opened = await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-outcome=pending]")).not.toBeNull());
    expect(document.querySelector("[data-outcome=pending]")?.textContent).not.toMatch(
      /Commit number|null|NaN|undefined/,
    );
    await opened.app.router.navigate({ to: "/me", search: { tab: "submissions" } });
    await until(() => expect(document.querySelector("li[data-outcome=pending]")).not.toBeNull());
    expect(document.querySelector("li[data-outcome=pending]")?.textContent).not.toMatch(
      /#|null|NaN|undefined/,
    );
  });

  it("a winner whose solver is not known, and who was paid, is listed without an address or the word unknown", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () =>
      makeBounty({
        phase: "closed",
        winners: [{ seq: 0, solver: null, paid: true, claimableNow: false }],
      }),
    );
    fake.on("getSolverStatus", async () => makeSolverStatus({ outcome: "none" }));
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(body()).toContain("#0"));
    expect(body()).not.toMatch(/unknown solver/i);
    expect(body()).not.toMatch(/\bnull\b|undefined/);
  });
});

void committedStatus;
