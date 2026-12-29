/**
 * What the bounty page says on devnet after the first round on the real network (spec 8
 * "Devnet"): "Refreshing" (a screen with nothing to show yet says why the read failed, that this
 * concerns reading and not an action, and that it is read again by itself, and never that nothing
 * was sent), "A bounty that is gone", "What a closed account no longer tells" (the reader's own
 * paid win is shown as theirs) and "A fully paid bounty". The gateway is a fake devnet one.
 */

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { WinnerEntry } from "../../src/chain/types.ts";
import { act, settle, until } from "../helpers/app.tsx";
import { solved } from "../helpers/boards.ts";
import {
  actAs,
  body,
  openDevnet,
  pasteBoard,
  press,
  teardownDevnet,
} from "../helpers/devnetApp.tsx";
import {
  addr,
  BOUNTY,
  chainError,
  createFakeDevnet,
  makeBounty,
  makeSolverStatus,
  OTHER_SOLVER,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const empty = () => document.querySelector<HTMLElement>('[data-empty="bounty"]');
const rateLimited = () =>
  chainError({
    kind: "network",
    reason: "rate-limited",
    raw: "429 Too Many Requests",
    txId: null,
    mayHaveLanded: false,
  });

describe("a bounty page whose first read fails", () => {
  it("says why, that it concerns reading, and that it is read again by itself, never that nothing was sent", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => {
      throw await rateLimited();
    });
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector('[data-empty="bounty-error"]')).not.toBeNull());
    const said = document.querySelector('[data-empty="bounty-error"]')?.textContent ?? "";
    expect(said).toMatch(/limiting requests/i);
    expect(said).toMatch(/reading/i);
    expect(said).toMatch(/not about anything you sent|not an action/i);
    expect(said).toMatch(/read again by itself/i);
    expect(said).not.toMatch(/nothing was sent/i);
  });

  it("an action's own network error, when nothing was sent, still says so", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    fake.on("commit", async () => {
      throw await rateLimited();
    });
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pasteBoard([...solved(2, 3)].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const said = document.querySelector("[data-error]")?.textContent ?? "";
    expect(said).toMatch(/limiting requests/i);
    expect(said).toMatch(/Nothing was sent/);
    expect(said).not.toMatch(/read again by itself/i);
  });
});

describe("a bounty that the page no longer finds", () => {
  it("after it showed the Bounty: says that the bounty is closed and where the rent and the prize went", async () => {
    const fake = createFakeDevnet();
    let there = true;
    fake.on("getBounty", async () => (there ? makeBounty() : null));
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    there = false;
    await act(async () => {
      fake.change();
    });
    await until(() => expect(empty()).not.toBeNull(), 8_000);
    const said = empty()?.textContent ?? "";
    expect(said).toMatch(/bounty is closed/i);
    expect(said).toMatch(/rent/i);
    expect(said).toMatch(/creator/i);
    expect(said).toMatch(/prize/i);
  });

  it("a page that never showed it does not say that it is closed as a fact, and says it may be new", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => null);
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(empty()).not.toBeNull());
    const said = empty()?.textContent ?? "";
    expect(said).not.toMatch(/bounty is closed/i);
    expect(said).not.toMatch(/went back to its creator/i);
    expect(said).toMatch(/may have been closed/i);
    expect(said).toMatch(/created a moment ago/i);
    expect(said).toMatch(/some seconds/i);
  });

  it("showing bounty A and then navigating to an absent bounty B does not call B closed", async () => {
    const A = addr(21);
    const B = addr(22);
    const fake = createFakeDevnet();
    fake.on("getBounty", async (address: string) =>
      address === A ? makeBounty({ address: A }) : null,
    );
    fake.on("getSolverStatus", async () => makeSolverStatus());
    const opened = await openDevnet(`/bounties/${A}`, { fake });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    await act(async () => {
      await opened.app.router.navigate({ to: `/bounties/${B}` });
    });
    await until(() => expect(empty()).not.toBeNull());
    const said = empty()?.textContent ?? "";
    expect(said).not.toMatch(/bounty is closed/i);
    expect(said).not.toMatch(/went back to its creator/i);
    expect(said).toMatch(/may have been closed/i);
  });

  it("a bounty shown on the simulation does not count for devnet", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => null);
    fake.on("getSolverStatus", async () => makeSolverStatus());
    // The simulation holds no bounty of its own at first: it is shown through the list when it has some.
    const opened = await openDevnet("/bounties", { fake, remember: "simulation" });
    await until(
      () => expect(document.querySelector('a[href^="/bounties/"]')).not.toBeNull(),
      10_000,
    );
    const link = document.querySelector<HTMLAnchorElement>('a[href^="/bounties/"]');
    const path = link?.getAttribute("href") ?? "";
    await act(async () => {
      await opened.app.router.navigate({ to: path });
    });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector<HTMLElement>("input[value=devnet]") as HTMLElement);
    });
    await until(() => expect(empty()).not.toBeNull(), 8_000);
    const said = empty()?.textContent ?? "";
    expect(said).not.toMatch(/bounty is closed/i);
    expect(said).not.toMatch(/went back to its creator/i);
  });
});

describe("a bounty view made by the simulation", () => {
  it("does not count as shown on devnet: a later answer without it does not say closed", async () => {
    const fake = createFakeDevnet();
    let there = true;
    fake.on("getBounty", async () => {
      if (!there) return null;
      const view = makeBounty();
      return { ...view, status: { ...view.status, simulated: true } };
    });
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    there = false;
    await act(async () => {
      fake.change();
    });
    await until(() => expect(empty()).not.toBeNull(), 8_000);
    expect(empty()?.textContent ?? "").not.toMatch(/bounty is closed/i);
  });
});

describe("a bounty shown on devnet, then a switch to the simulation and back", () => {
  it("an answer without the bounty afterwards does not make the page say that it is closed", async () => {
    const fake = createFakeDevnet();
    let there = true;
    fake.on("getBounty", async () => (there ? makeBounty() : null));
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    const radio = (value: string) =>
      document.querySelector<HTMLElement>(`input[value=${value}]`) as HTMLElement;
    await act(async () => {
      fireEvent.click(radio("simulation"));
    });
    await until(() => expect(document.querySelector("[data-prize]")).toBeNull(), 8_000);
    there = false;
    await act(async () => {
      fireEvent.click(radio("devnet"));
    });
    await until(() => expect(empty()).not.toBeNull(), 8_000);
    const said = empty()?.textContent ?? "";
    expect(said).not.toMatch(/bounty is closed/i);
    expect(said).not.toMatch(/went back to its creator/i);
    expect(said).toMatch(/may have been closed/i);
  });
});

describe("a read error of another kind on a screen", () => {
  it.each([
    [
      "client-check",
      {
        kind: "client-check",
        check: "state:wrong-account",
        raw: "This is a Submission, not a Bounty.",
        instruction: null,
      },
    ],
    [
      "precheck",
      { kind: "precheck", error: "InvalidAccountData", instruction: null, checkId: null },
    ],
  ] as const)("a %s does not say that nothing was sent", async (_kind, detail) => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => {
      throw await chainError(detail as never);
    });
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector('[data-empty="bounty-error"]')).not.toBeNull());
    const said = document.querySelector('[data-empty="bounty-error"]')?.textContent ?? "";
    expect(said.length).toBeGreaterThan(20);
    expect(said).not.toMatch(/nothing was sent/i);
  });
});

describe("the winners list after a claim closed the winner's Submission", () => {
  const winners = (): WinnerEntry[] => [
    { seq: 0, solver: null, paid: true, claimableNow: false },
    { seq: 1, solver: null, paid: true, claimableNow: false },
  ];
  const wonAndPaid = (solver: string) =>
    makeSolverStatus({
      solver: solver as never,
      outcome: "won-paid",
      seq: 1,
      createdSlot: 100,
      isWinner: true,
      paid: { amount: 500_000_000n, slot: null, signature: null },
      nextAction: { kind: "none" } as never,
    });
  const rows = () =>
    [...document.querySelectorAll<HTMLElement>("[data-winners] li")].map((li) => li.textContent);

  it("shows the reader's own paid win as theirs, and another paid winner as not known, also when another account is chosen", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () =>
      makeBounty({ phase: "settlement", maxWinners: 3, winners: winners() }),
    );
    fake.on("getSolverStatus", async (_bounty: string, solver: string) =>
      solver === SOLVER ? wonAndPaid(solver) : makeSolverStatus({ solver: solver as never }),
    );
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(rows()[1]).toMatch(/You/));
    // #1 is the reader's: their address, shortened, and "You". #0 is another's, unknown.
    expect(rows()[1]).toContain(SOLVER.slice(0, 4));
    expect(rows()[1]).not.toMatch(/solver not known/);
    expect(rows()[0]).toMatch(/solver not known/);
    expect(rows()[0]).not.toMatch(/You/);

    await actAs(OTHER_SOLVER);
    await until(() => expect(rows().every((r) => /solver not known/.test(r ?? ""))).toBe(true));
    expect(rows().some((r) => /You/.test(r ?? ""))).toBe(false);
    expect(body()).not.toContain(`${SOLVER.slice(0, 4)}…`);
  });
});

describe("the reader's paid win of another bounty instance", () => {
  it("does not mark a winner of this bounty as the reader's", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () =>
      makeBounty({
        phase: "settlement",
        maxWinners: 3,
        createdSlot: 100,
        winners: [
          { seq: 0, solver: null, paid: true, claimableNow: false },
          { seq: 1, solver: null, paid: true, claimableNow: false },
        ],
      }),
    );
    fake.on("getSolverStatus", async () =>
      makeSolverStatus({
        outcome: "won-paid",
        seq: 1,
        createdSlot: 101,
        isWinner: true,
        paid: { amount: 500_000_000n, slot: null, signature: null },
      }),
    );
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelectorAll("[data-winners] li")).toHaveLength(2));
    await settle(300);
    const rows = [...document.querySelectorAll<HTMLElement>("[data-winners] li")];
    expect(rows.every((r) => /solver not known/.test(r.textContent ?? ""))).toBe(true);
    expect(rows.some((r) => /You/.test(r.textContent ?? ""))).toBe(false);
  });
});

describe("a fully paid bounty before its reveal deadline", () => {
  const paid = (seq: number): WinnerEntry => ({
    seq,
    solver: null,
    paid: true,
    claimableNow: false,
  });
  const unpaid = (seq: number): WinnerEntry => ({
    seq,
    solver: SOLVER,
    paid: false,
    claimableNow: true,
  });

  it("says all prizes are paid, and shows no countdown for the reveal deadline", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () =>
      makeBounty({ phase: "reveal", maxWinners: 2, winners: [paid(0), paid(1)] }),
    );
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(body()).toMatch(/all (prizes )?(are )?paid/i);
    expect(body()).not.toMatch(/Reveals close/);
  });

  it("a partly paid one still shows its countdown", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () =>
      makeBounty({ phase: "reveal", maxWinners: 2, winners: [paid(0), unpaid(1)] }),
    );
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(body()).toMatch(/Reveals close/);
    expect(body()).not.toMatch(/all (prizes )?(are )?paid/i);
    expect(document.querySelectorAll("time[role=timer]").length).toBeGreaterThan(0);
  });
});
