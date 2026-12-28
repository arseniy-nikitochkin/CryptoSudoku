/**
 * Refreshing (spec 8 "Devnet", "Refreshing"): a failed refresh keeps what is
 * shown and says that it is not up to date, on each list and on the bounty
 * page; a refresh that works clears the note. After an answer that limits the
 * request rate, no refresh starts for 10 seconds when the answer names no
 * time. The gateway is a fake devnet one.
 */

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { act, settle, until } from "../helpers/app.tsx";
import { actAs, openDevnet, teardownDevnet } from "../helpers/devnetApp.tsx";
import {
  addr,
  BOUNTY,
  CREATOR,
  chainError,
  createFakeDevnet,
  type FakeDevnet,
  makeBounty,
  makeSolverStatus,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const stale = () => document.querySelector<HTMLElement>("[data-stale]");
const unreachable = () =>
  chainError({
    kind: "network",
    reason: "unreachable",
    raw: "Failed to fetch",
    txId: null,
    mayHaveLanded: false,
  });

/** Makes `method` answer with `answer` until `ok` becomes false, then fail like an unreachable node. */
function failsAfterFirst(fake: FakeDevnet, method: keyof FakeDevnet & string, answer: unknown) {
  const state = { ok: true };
  fake.on(method as never, async () => {
    if (!state.ok) throw await unreachable();
    return answer as never;
  });
  return state;
}

async function expectKeptAndNotUpToDate(shown: () => void, fake: FakeDevnet, method: string) {
  const reads = () => fake.callsOf(method).length;
  const before = reads();
  await act(async () => {
    fake.change();
  });
  await until(() => expect(reads()).toBeGreaterThan(before));
  await until(() => expect(stale()).not.toBeNull());
  expect(stale()?.textContent).toMatch(/not up to date/i);
  // What was shown is still shown.
  shown();
  expect(document.querySelector("[data-empty$=-error]")).toBeNull();
}

describe("the open bounties list", () => {
  async function open() {
    const fake = createFakeDevnet();
    const state = failsAfterFirst(fake, "listBounties", [
      makeBounty({ address: addr(31) }),
      makeBounty({ address: addr(32) }),
    ]);
    await openDevnet("/bounties", { fake });
    await until(() => expect(document.querySelector("[data-count='2']")).not.toBeNull());
    expect(stale()).toBeNull();
    return { fake, state };
  }

  it("keeps the bounties and says it is not up to date", async () => {
    const { fake, state } = await open();
    state.ok = false;
    await expectKeptAndNotUpToDate(
      () => expect(document.querySelector("[data-count='2']")).not.toBeNull(),
      fake,
      "listBounties",
    );
  });

  it("clears the note once a refresh works, and the retry button asks again", async () => {
    const { fake, state } = await open();
    state.ok = false;
    await expectKeptAndNotUpToDate(
      () => expect(document.querySelector("[data-count='2']")).not.toBeNull(),
      fake,
      "listBounties",
    );
    state.ok = true;
    await act(async () => {
      fireEvent.click(within(stale() as HTMLElement).getByRole("button", { name: "Try again" }));
    });
    await until(() => expect(stale()).toBeNull());
    expect(document.querySelector("[data-count='2']")).not.toBeNull();
  });

  it("is not told as an error state: the list is not replaced by one", async () => {
    const { fake, state } = await open();
    state.ok = false;
    await expectKeptAndNotUpToDate(() => {}, fake, "listBounties");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the creator's list", () => {
  it("keeps the bounties and says it is not up to date", async () => {
    const fake = createFakeDevnet();
    const state = failsAfterFirst(fake, "listBounties", [makeBounty({ creator: CREATOR })]);
    await openDevnet("/me", { fake });
    await actAs(CREATOR);
    await until(() => expect(document.querySelector("li[data-bounty]")).not.toBeNull());
    expect(stale()).toBeNull();
    state.ok = false;
    await expectKeptAndNotUpToDate(
      () => expect(document.querySelector("li[data-bounty]")).not.toBeNull(),
      fake,
      "listBounties",
    );
  });
});

describe("the solver's list", () => {
  it("keeps the submissions and says it is not up to date", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    const state = failsAfterFirst(fake, "listSolverStatuses", [
      makeSolverStatus({ outcome: "pending", seq: 0 }),
    ]);
    await openDevnet("/me?tab=submissions", { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("li[data-outcome]")).not.toBeNull());
    expect(stale()).toBeNull();
    state.ok = false;
    await expectKeptAndNotUpToDate(
      () => expect(document.querySelector("li[data-outcome]")).not.toBeNull(),
      fake,
      "listSolverStatuses",
    );
  });
});

describe("the bounty page", () => {
  it("keeps the bounty and says it is not up to date", async () => {
    const fake = createFakeDevnet();
    fake.on("getSolverStatus", async () => makeSolverStatus());
    const state = failsAfterFirst(fake, "getBounty", makeBounty());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    expect(stale()).toBeNull();
    state.ok = false;
    await expectKeptAndNotUpToDate(
      () => expect(document.querySelector("[data-prize]")).not.toBeNull(),
      fake,
      "getBounty",
    );
  });

  it("keeps the solver's next action when only the solver's read fails", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    const state = failsAfterFirst(fake, "getSolverStatus", makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    state.ok = false;
    await expectKeptAndNotUpToDate(
      () => expect(document.querySelector("[data-next=commit]")).not.toBeNull(),
      fake,
      "getSolverStatus",
    );
  });
});

describe("after an answer that limits the request rate", () => {
  it("no refresh starts for ten seconds when the answer names no time", async () => {
    const fake = createFakeDevnet();
    let limited = false;
    fake.on("listBounties", async () => {
      if (limited)
        throw await chainError({
          kind: "network",
          reason: "rate-limited",
          raw: "429 Too Many Requests",
          txId: null,
          mayHaveLanded: false,
        });
      return [makeBounty()];
    });
    await openDevnet("/bounties", { fake });
    await until(() => expect(document.querySelector("[data-count='1']")).not.toBeNull());
    limited = true;
    await act(async () => {
      fake.change();
    });
    await until(() => expect(stale()).not.toBeNull());
    const reads = fake.callsOf("listBounties").length;
    limited = false;
    await act(async () => {
      fake.change();
    });
    await settle(1_500);
    expect(fake.callsOf("listBounties")).toHaveLength(reads);
  });
});
