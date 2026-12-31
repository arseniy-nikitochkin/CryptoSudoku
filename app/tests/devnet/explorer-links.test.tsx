/**
 * Links to the Solana explorer (spec 8 "Showing what happens on-chain", and the
 * end of the App row in 9): on devnet every transaction in the activity panel
 * gives its signature with a copy button of the full signature and, from when
 * it is sent, a link to its page with `?cluster=devnet`; the note of a finished
 * commit, reveal, claim, proof or close, and the solver's result with a known
 * payment, give the transaction that landed last; the signatures of an unknown
 * outcome have the link; a bounty's page has a copy button and a link for its
 * address. Each link opens a new tab with `rel="noopener noreferrer"`. The
 * simulation shows none of these links. The gateway is a fake devnet one; the
 * simulation runs for real.
 */

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ev, info } from "../activity/helpers.ts";
import { act, until } from "../helpers/app.tsx";
import { solved } from "../helpers/boards.ts";
import { actAs, openDevnet, pasteBoard, press, teardownDevnet } from "../helpers/devnetApp.tsx";
import {
  addr,
  BOUNTY,
  CREATOR,
  chainError,
  commitResult,
  createFakeDevnet,
  type FakeDevnet,
  makeBounty,
  makeSolverStatus,
  NOW,
  revealResult,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

const SIG_A = `3Xw${"9".repeat(85)}`;
const SIG_B = `2Vu${"8".repeat(85)}`;
const SIG_C = `4Yq${"7".repeat(85)}`;
const url = (kind: "tx" | "address", value: string) =>
  `https://explorer.solana.com/${kind}/${value}?cluster=devnet`;

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(teardownDevnet);

const txLinks = (scope: ParentNode = document): HTMLAnchorElement[] => [
  ...scope.querySelectorAll<HTMLAnchorElement>("a[data-explorer=tx]"),
];
const anyLinks = (scope: ParentNode = document): HTMLAnchorElement[] => [
  ...scope.querySelectorAll<HTMLAnchorElement>("a[data-explorer]"),
];
const noted = () => [...document.querySelectorAll<HTMLElement>("[data-transaction]")];

/** The link opens a new tab with no opener and no referrer, at the exact page. */
function expectLink(link: HTMLAnchorElement | undefined, href: string) {
  expect(link).toBeDefined();
  expect(link?.getAttribute("href")).toBe(href);
  expect(link?.getAttribute("target")).toBe("_blank");
  expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
}

async function copyIn(scope: ParentNode, name: RegExp) {
  const button = [...scope.querySelectorAll("button")].find((b) =>
    name.test(b.getAttribute("aria-label") ?? b.textContent ?? ""),
  );
  expect(button, `a button named ${name}`).toBeDefined();
  await act(async () => {
    fireEvent.click(button as HTMLElement);
  });
}

describe("the activity panel's transaction card, on devnet", () => {
  const actor = {
    address: SOLVER,
    role: "user" as const,
    signerKind: "wallet" as const,
    name: null,
  };
  const real = { simulated: false };
  const ID = "op-x";
  const TX = `${ID}-tx`;

  async function openPanel(fake: FakeDevnet) {
    await openDevnet("/bounties", { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-network-note=Devnet]")).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    });
    await until(() =>
      expect(document.querySelector("aside[aria-label='Chain activity']")).not.toBeNull(),
    );
  }
  const start = (fake: FakeDevnet) => {
    fake.emit(
      ev(ID, "operation.started", {
        ...real,
        operation: info(ID, "reveal", { actor, bounty: null }),
      }),
    );
    fake.emit(
      ev(ID, "tx.awaiting-signature", {
        ...real,
        txId: TX,
        attempt: 1,
        signer: SOLVER,
        signerKind: "wallet",
      }),
    );
  };
  const signed = (fake: FakeDevnet, signature = SIG_A) =>
    fake.emit(ev(ID, "tx.signed", { ...real, txId: TX, attempt: 1, signature }));
  const sent = (fake: FakeDevnet, signature = SIG_A) =>
    fake.emit(
      ev(ID, "tx.sent", { ...real, txId: TX, attempt: 1, signature, preflight: "unknown" }),
    );
  const card = () => document.querySelector(`[data-tx='${TX}']`) as HTMLElement;

  it("has no link before the transaction is sent, but already the signature to copy in full", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      start(fake);
      signed(fake);
    });
    await until(() => expect(card()).not.toBeNull());
    expect(card().querySelector("[title]")?.getAttribute("title")).toBe(SIG_A);
    expect(anyLinks(card())).toEqual([]);
    expect(anyLinks()).toEqual([]);
    await copyIn(card(), /copy signature/i);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(SIG_A);
  });

  it("links to the exact page of the devnet explorer once it is sent", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      start(fake);
      signed(fake);
      sent(fake);
    });
    await until(() => expect(txLinks(card())).toHaveLength(1));
    expectLink(txLinks(card())[0], url("tx", SIG_A));
    expect(card().querySelector("[data-explorer=tx]")?.textContent).toMatch(/explorer/i);
  });

  it("the copy button writes the full signature, not the shortened one", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      start(fake);
      signed(fake);
      sent(fake);
    });
    await until(() => expect(txLinks(card())).toHaveLength(1));
    await copyIn(card(), /copy signature/i);
    expect(writeText).toHaveBeenCalledWith(SIG_A);
    expect(SIG_A.length).toBeGreaterThan(80);
  });

  it("after a resend it links the signature of the attempt that landed, not the first", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      start(fake);
      signed(fake);
      sent(fake);
      fake.emit(
        ev(ID, "tx.expired", {
          ...real,
          txId: TX,
          attempt: 1,
          signature: SIG_A,
          lastValidSlot: 4_300,
        }),
      );
      fake.emit(
        ev(ID, "tx.resent", {
          ...real,
          txId: TX,
          attempt: 2,
          signature: SIG_B,
          priorityFeeMicroLamports: 2_000,
          feeLamports: 6_000n,
          lastValidSlot: 4_400,
          reason: "expired",
        }),
      );
      fake.emit(
        ev(ID, "tx.processed", {
          ...real,
          txId: TX,
          signature: SIG_B,
          landedSlot: 4_321,
          computeUnits: null,
          feeLamports: 6_000n,
        }),
      );
    });
    await until(() => expect(txLinks(card())).toHaveLength(1));
    expectLink(txLinks(card())[0], url("tx", SIG_B));
    expect(card().innerHTML).not.toContain(url("tx", SIG_A));
    await copyIn(card(), /copy signature/i);
    expect(writeText).toHaveBeenLastCalledWith(SIG_B);
  });

  it("a second attempt that is signed but not yet sent has no link, though the first was sent and expired", async () => {
    const fake = createFakeDevnet();
    await openPanel(fake);
    await act(async () => {
      start(fake);
      signed(fake);
      sent(fake);
      fake.emit(
        ev(ID, "tx.expired", {
          ...real,
          txId: TX,
          attempt: 1,
          signature: SIG_A,
          lastValidSlot: 4_300,
        }),
      );
      fake.emit(ev(ID, "tx.signed", { ...real, txId: TX, attempt: 2, signature: SIG_B }));
    });
    await until(() => expect(card().querySelector(`[title='${SIG_B}']`)).not.toBeNull());
    expect(txLinks(card())).toEqual([]);
    expect(card().innerHTML).not.toContain(url("tx", SIG_B));
  });
});

describe("the note of a finished action, on devnet", () => {
  async function openBounty(setup: (fake: FakeDevnet) => void, as = SOLVER) {
    const fake = createFakeDevnet();
    setup(fake);
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(as);
    return fake;
  }
  const revealable = () =>
    makeSolverStatus({
      outcome: "pending",
      seq: 3,
      nextAction: { kind: "reveal", closesAt: NOW + 5_000, alsoClaims: false },
      solutionStored: true,
      solutionStorage: "local-storage",
    });

  it("a commit: the link and copy button are for the last signature", async () => {
    await openBounty((fake) => {
      fake.on("getBounty", async () => makeBounty());
      fake.on("getSolverStatus", async () => makeSolverStatus());
      fake.on("commit", async () => commitResult({ signatures: [SIG_A, SIG_B] }));
    });
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pasteBoard([...solved(2, 3)].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(noted()).toHaveLength(1));
    const note = noted()[0] as HTMLElement;
    expect(note.getAttribute("data-transaction")).toBe(SIG_B);
    expect(txLinks(note)).toHaveLength(1);
    expectLink(txLinks(note)[0], url("tx", SIG_B));
    await copyIn(note, /copy signature/i);
    expect(writeText).toHaveBeenCalledWith(SIG_B);
    expect(document.body.innerHTML).not.toContain(url("tx", SIG_A));
  });

  it("a reveal: the link is for the transaction that landed last", async () => {
    await openBounty((fake) => {
      fake.on("getBounty", async () => makeBounty({ phase: "reveal" }));
      fake.on("getSolverStatus", async () => revealable());
      fake.on("reveal", async () => revealResult({ signatures: [SIG_A, SIG_C] }));
    });
    await until(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
    await press(/^Reveal solution$/);
    await until(() => expect(noted()).toHaveLength(1));
    expect(noted()[0]?.getAttribute("data-transaction")).toBe(SIG_C);
    expectLink(txLinks()[0], url("tx", SIG_C));
    expect(txLinks()).toHaveLength(1);
  });

  it("a reveal that sent nothing shows no signature and no link", async () => {
    await openBounty((fake) => {
      fake.on("getBounty", async () => makeBounty({ phase: "reveal" }));
      fake.on("getSolverStatus", async () => revealable());
      fake.on("reveal", async () =>
        revealResult({ winner: false, notSent: "already-verified", signatures: [] }),
      );
    });
    await until(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
    await press(/^Reveal solution$/);
    await until(() => expect(document.querySelector("[data-reveal-result]")).not.toBeNull());
    expect(document.querySelector("[data-reveal-result]")?.textContent).toMatch(
      /no reveal was sent/i,
    );
    expect(noted()).toEqual([]);
    expect(txLinks()).toEqual([]);
  });

  it("a claim", async () => {
    await openBounty((fake) => {
      fake.on("getBounty", async () => makeBounty({ phase: "closed" }));
      fake.on("getSolverStatus", async () =>
        makeSolverStatus({
          outcome: "pending",
          seq: 0,
          isWinner: true,
          nextAction: { kind: "claim", reason: "reveal-deadline-passed" } as never,
        }),
      );
      fake.on("claim", async () => ({
        operationId: "op-claim",
        signatures: [SIG_A, SIG_B],
        slot: 5_004,
        simulated: false,
        solver: SOLVER,
        prize: 500_000_000n,
        rentReturned: 0n,
      }));
    });
    await until(() => expect(document.querySelector("[data-next=claim]")).not.toBeNull());
    await press(/^Claim prize$/);
    await until(() => expect(noted()).toHaveLength(1));
    expectLink(txLinks()[0], url("tx", SIG_B));
  });

  it("a close, for the creator", async () => {
    await openBounty((fake) => {
      fake.on("getBounty", async () =>
        makeBounty({
          phase: "closed",
          creatorAction: { kind: "close", refund: 0n, closesAccounts: true },
        }),
      );
      fake.on("getSolverStatus", async () => makeSolverStatus({ outcome: "none" }));
      fake.on("closeBounty", async () => ({
        operationId: "op-close",
        signatures: [SIG_A, SIG_B],
        slot: 5_005,
        simulated: false,
        refunded: 0n,
        closed: true,
      }));
    }, CREATOR);
    await until(() => expect(document.querySelector("[data-creator=close]")).not.toBeNull());
    await press(/^Close bounty$/);
    await until(() => expect(noted()).toHaveLength(1));
    expect(noted()[0]?.getAttribute("data-transaction")).toBe(SIG_B);
    expectLink(txLinks()[0], url("tx", SIG_B));
  });

  describe("a proof in proof mode", () => {
    function proofBounty() {
      const view = makeBounty();
      const account = { ...view.account, mode: 1, scheme: 1 };
      return {
        ...view,
        account,
        status: {
          ...view.status,
          mode: 1,
          schedule: { kind: "proof" as const, createdSlot: 100, expiry: NOW + 3_600 },
        },
      };
    }
    const proofResult = (over: Record<string, unknown> = {}) => ({
      operationId: "op-prove",
      signatures: [SIG_A, SIG_B],
      slot: 5_006,
      simulated: false,
      scheme: 1,
      proofBytes: 256,
      provingMs: 1_000,
      prize: 500_000_000n,
      transactions: 1,
      computeUnits: null,
      alreadyWon: false,
      stub: false,
      ...over,
    });
    const open = (result: ReturnType<typeof proofResult>) =>
      openBounty((fake) => {
        fake.on("getBounty", async () => proofBounty());
        fake.on("getSolverStatus", async () =>
          makeSolverStatus({
            mode: 1,
            nextAction: { kind: "prove", closesAt: NOW + 3_600, scheme: 1 },
          }),
        );
        fake.on("proveAndSubmit", async () => result);
      });

    it("shows the transaction that paid, with its link and the full signature to copy", async () => {
      await open(proofResult());
      await until(() => expect(document.querySelector("[data-next=prove]")).not.toBeNull());
      await pasteBoard([...solved(2, 3)].join(""));
      await press(/^Prove and submit$/);
      await until(() => expect(document.querySelector("[data-prove-result=paid]")).not.toBeNull());
      const note = document.querySelector("[data-prove-result=paid]") as HTMLElement;
      const mine = note.querySelector("[data-transaction]") as HTMLElement;
      expect(mine.getAttribute("data-transaction")).toBe(SIG_B);
      expect(txLinks(note)).toHaveLength(1);
      expectLink(txLinks(note)[0], url("tx", SIG_B));
      await copyIn(mine, /copy signature/i);
      expect(writeText).toHaveBeenCalledWith(SIG_B);
    });

    it("a proof that was already won elsewhere sent nothing of its own and shows no link", async () => {
      await open(proofResult({ signatures: [], alreadyWon: true, prize: 0n }));
      await until(() => expect(document.querySelector("[data-next=prove]")).not.toBeNull());
      await pasteBoard([...solved(2, 3)].join(""));
      await press(/^Prove and submit$/);
      await until(() =>
        expect(document.querySelector("[data-prove-result=already-won]")).not.toBeNull(),
      );
      expect(noted()).toEqual([]);
      expect(txLinks()).toEqual([]);
    });
  });
});

describe("paying the unpaid winners, on devnet", () => {
  const W1 = addr(14);
  const W2 = addr(15);
  const done = (operationId: string, signatures: string[], over: Record<string, unknown> = {}) => ({
    operationId,
    signatures,
    slot: 5_010,
    simulated: false,
    ...over,
  });

  it("gives one transaction for each claim that landed and one for the close, each with its link", async () => {
    const fake = createFakeDevnet();
    let claims = 0;
    const winners = (paid: boolean) => [
      { seq: 0, solver: W1, paid, claimableNow: !paid },
      { seq: 1, solver: W2, paid, claimableNow: !paid },
    ];
    fake.on("getBounty", async () => {
      const view = makeBounty({
        phase: "closed",
        winners: winners(claims === 2),
        creatorAction: { kind: "pay-winners", unpaid: 2 },
        unpaidWinners: claims === 2 ? 0 : 2,
      });
      return view;
    });
    fake.on("getSolverStatus", async () => makeSolverStatus({ outcome: "none" }));
    fake.on("claim", async () => {
      claims += 1;
      return {
        ...done(`op-claim-${claims}`, claims === 1 ? [SIG_A, SIG_B] : [SIG_C]),
        solver: claims === 1 ? W1 : W2,
        prize: 1n,
        rentReturned: 0n,
      };
    });
    const OTHER = `5Zr${"6".repeat(85)}`;
    fake.on("closeBounty", async () => ({
      ...done("op-close", [OTHER]),
      refunded: 0n,
      closed: true,
    }));
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(CREATOR);
    await until(() => expect(document.querySelector("[data-creator=pay-winners]")).not.toBeNull());
    await press(/^Pay 2 unpaid winners$/);
    await until(() => expect(noted()).toHaveLength(3));
    expect(noted().map((n) => n.getAttribute("data-transaction"))).toEqual([SIG_B, SIG_C, OTHER]);
    const links = txLinks();
    expect(links).toHaveLength(3);
    expectLink(links[0], url("tx", SIG_B));
    expectLink(links[1], url("tx", SIG_C));
    expectLink(links[2], url("tx", OTHER));
  });

  it("a claim that failed gives no transaction of its own", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () =>
      makeBounty({
        phase: "closed",
        winners: [{ seq: 0, solver: W1, paid: false, claimableNow: true }],
        creatorAction: { kind: "pay-winners", unpaid: 1 },
        unpaidWinners: 1,
      }),
    );
    fake.on("getSolverStatus", async () => makeSolverStatus({ outcome: "none" }));
    fake.on("claim", async () => {
      throw await chainError({
        kind: "precheck",
        error: "NotVerified",
        checkId: "verified",
      } as never);
    });
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(CREATOR);
    await until(() => expect(document.querySelector("[data-creator=pay-winners]")).not.toBeNull());
    await press(/^Pay 1 unpaid winner$/);
    await until(() => expect(fake.callsOf("claim")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(noted()).toEqual([]);
    expect(txLinks()).toEqual([]);
  });
});

describe("a clipboard that refuses, on devnet", () => {
  it("shows the full signature, to copy by hand", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty({ phase: "closed" }));
    fake.on("getSolverStatus", async () =>
      makeSolverStatus({
        outcome: "won-paid",
        seq: 0,
        isWinner: true,
        paid: { amount: 500_000_000n, slot: 4_000, signature: SIG_A },
        nextAction: { kind: "nothing", reason: "paid" },
      }),
    );
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(noted()).toHaveLength(1));
    const note = noted()[0] as HTMLElement;
    expect(note.textContent).not.toContain(SIG_A);
    await copyIn(note, /copy signature/i);
    await until(() => expect(note.textContent).toContain(SIG_A));
    expect(writeText).toHaveBeenCalledWith(SIG_A);
  });

  it("shows the full address, to copy by hand", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("a[data-explorer=address]")).not.toBeNull());
    const heading = document.querySelector("h1") as HTMLElement;
    expect(heading.textContent).not.toContain(BOUNTY);
    await copyIn(heading, /copy bounty/i);
    await until(() => expect(heading.textContent).toContain(BOUNTY));
  });
});

describe("the page of a bounty that is not there, on devnet", () => {
  const addressLinks = () => [
    ...document.querySelectorAll<HTMLAnchorElement>("a[data-explorer=address]"),
  ];

  it("one that a read does not find has the copy button and the link to its address", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => null);
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(addressLinks()).toHaveLength(1));
    expectLink(addressLinks()[0], url("address", BOUNTY));
    await copyIn(document.body, /copy bounty/i);
    expect(writeText).toHaveBeenCalledWith(BOUNTY);
  });

  it("one that was shown and is then closed has them too", async () => {
    const fake = createFakeDevnet();
    let gone = false;
    fake.on("getBounty", async () => (gone ? null : makeBounty()));
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("h1")?.textContent).toContain("Bounty"));
    gone = true;
    await act(async () => {
      fake.change();
    });
    await until(() => expect(document.body.textContent).toMatch(/This bounty is closed/));
    expect(addressLinks()).toHaveLength(1);
    expectLink(addressLinks()[0], url("address", BOUNTY));
    await copyIn(document.body, /copy bounty/i);
    expect(writeText).toHaveBeenCalledWith(BOUNTY);
  });

  it("on the simulation neither has a link", async () => {
    await openDevnet(`/bounties/${BOUNTY}`, { remember: "simulation" });
    await until(
      () => expect(document.body.textContent).toMatch(/no bounty at this address/i),
      10_000,
    );
    expect(anyLinks()).toEqual([]);
    expect(document.querySelector("a[href*='explorer.solana.com']")).toBeNull();
  });
});

describe("the solver's result, on devnet", () => {
  const won = (signature: string | null) =>
    makeSolverStatus({
      outcome: "won-paid",
      seq: 0,
      isWinner: true,
      paid: { amount: 500_000_000n, slot: 4_000, signature },
      nextAction: { kind: "nothing", reason: "paid" },
    });
  async function open(signature: string | null) {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty({ phase: "closed" }));
    fake.on("getSolverStatus", async () => won(signature));
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-outcome=won-paid]")).not.toBeNull());
  }

  it("with the payment's signature gives its link and copy button", async () => {
    await open(SIG_A);
    await until(() => expect(noted()).toHaveLength(1));
    expect(noted()[0]?.getAttribute("data-transaction")).toBe(SIG_A);
    expect(txLinks()).toHaveLength(1);
    expectLink(txLinks()[0], url("tx", SIG_A));
    await copyIn(noted()[0] as HTMLElement, /copy signature/i);
    expect(writeText).toHaveBeenCalledWith(SIG_A);
  });

  it("without it gives no link and no signature", async () => {
    await open(null);
    expect(noted()).toEqual([]);
    expect(txLinks()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/\bnull\b|undefined/);
  });
});

describe("an outcome that is not known, on devnet", () => {
  it("gives every signature it names its link, and the signatures stay in the text", async () => {
    const SIGNATURES = [SIG_A, SIG_B];
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    fake.on("commit", async () => {
      throw await chainError({
        kind: "outcome-unknown",
        action: "commit",
        signatures: SIGNATURES,
        bounty: BOUNTY,
      });
    });
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pasteBoard([...solved(2, 3)].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const notice = document.querySelector("[data-error]") as HTMLElement;
    for (const signature of SIGNATURES) expect(notice.textContent).toContain(signature);
    const links = txLinks(notice);
    expect(links).toHaveLength(2);
    expectLink(links[0], url("tx", SIG_A));
    expectLink(links[1], url("tx", SIG_B));
  });
});

describe("a bounty's page, on devnet", () => {
  async function open() {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("a[data-explorer=address]")).not.toBeNull());
  }

  it("links the address to the explorer, in a new tab", async () => {
    await open();
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a[data-explorer=address]")];
    expect(links).toHaveLength(1);
    expectLink(links[0], url("address", BOUNTY));
  });

  it("has a button that copies the bounty's full address", async () => {
    await open();
    const heading = document.querySelector("h1") as HTMLElement;
    await copyIn(heading, /copy bounty/i);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(BOUNTY);
  });
});

describe("the simulation", () => {
  it("shows none of these links: not on the bounty's page, in a note or in the activity panel", async () => {
    const opened = await openDevnet("/bounties", { remember: "simulation" });
    const { loadGateway } = await import("../../src/features/wallet/gateway.ts");
    const gw =
      (await loadGateway()) as unknown as import("../../src/chain/simulated/simulated-gateway.ts").SimulatedGateway;
    expect(gw.simulated).toBe(true);
    const creator = await gw.simulation.addDemoSigner("creator");
    const solver = await gw.simulation.addDemoSigner("solver");
    const made = await gw.createBounty(
      {
        boxSide: 2,
        givens: new Uint8Array(16),
        prize: { asset: "SOL", perWinner: 1_000_000_000n },
        winners: 2,
        schedule: { commitFor: 3_600, revealFor: 3_600 },
      },
      { signer: creator },
    );
    const { setActiveSigner } = await import("../../src/features/wallet/signer.ts");
    await act(async () => {
      setActiveSigner(solver);
      await opened.app.router.navigate({ to: `/bounties/${made.bounty}` });
    });
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull(), 10_000);
    await pasteBoard([...solved(2, 3)].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-committed]")).not.toBeNull(), 15_000);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open activity" }));
    });
    await until(() => expect(document.querySelector("[data-tx]")).not.toBeNull(), 10_000);
    // The page, the note of the commit and the transaction cards are all there; no link is.
    expect(document.querySelector("h1")?.textContent).toContain("Bounty");
    expect(anyLinks()).toEqual([]);
    expect(noted()).toEqual([]);
    expect(document.querySelector("a[href*='explorer.solana.com']")).toBeNull();
  });
});
