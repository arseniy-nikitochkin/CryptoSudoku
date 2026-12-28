/**
 * An unknown outcome is not a failure (spec 8 "Devnet", "An unknown outcome is
 * not a failure"; 7.2 "How a call ends"): when the SDK reports that it is not
 * known whether an action landed, the app says so, shows the signatures, and
 * never says that nothing was sent. For a create it also shows the bounty's
 * address. The text, the tone (never the colour or the role of an error) and
 * the activity panel all follow. The gateway is a fake devnet one.
 */

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { OperationKind } from "../../src/chain/index.ts";
import { ev, info } from "../activity/helpers.ts";
import { act, until } from "../helpers/app.tsx";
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
  BOUNTY,
  CREATOR,
  chainError,
  createFakeDevnet,
  type FakeDevnet,
  makeBounty,
  makeSolverStatus,
  NOW,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const SIGNATURES = [
  "5Zr1111111111111111111111111111111111111111111111111111111111111111111111111111111111111",
  "4Yq2222222222222222222222222222222222222222222222222222222222222222222222222222222222222",
];

/** What the notice may never say or look like. */
function expectNotAFailure(scope: HTMLElement = document.body) {
  const text = scope.textContent ?? "";
  expect(text).not.toMatch(/nothing was sent/i);
  expect(text).not.toMatch(/did not land/i);
  expect(text).not.toMatch(/\bfailed\b/i);
  expect(text).not.toMatch(/was refused|declined|cancelled/i);
}

/** The adapter's events for an operation that ends unknown. */
function emitUnknown(
  fake: FakeDevnet,
  id: string,
  kind: OperationKind,
  signatures: readonly string[],
  bounty: string | null,
) {
  const base = { simulated: false };
  fake.emit(
    ev(id, "operation.started", {
      ...base,
      operation: info(id, kind, { bounty: bounty as never, actor: actor() }),
    }),
  );
  fake.emit(
    ev(id, "tx.signed", { ...base, txId: `${id}-tx`, attempt: 1, signature: signatures[0] }),
  );
  fake.emit(
    ev(id, "operation.finished", {
      ...base,
      kind,
      outcome: "unknown",
      result: null,
      error: { kind: "outcome-unknown", action: kind, signatures, bounty },
    }),
  );
}
const actor = () => ({
  address: SOLVER,
  role: "user" as const,
  signerKind: "wallet" as const,
  name: null,
});

const BOARD = solved(2, 3);

/** The peek says what became of the newest operation; the open panel shows its card. */
async function openActivity() {
  await until(() =>
    expect(document.querySelector("[data-peek]")?.textContent).toMatch(/not known/i),
  );
  expectNotAFailure(document.querySelector("[data-peek]") as HTMLElement);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open activity" }));
  });
  await until(() => expect(document.querySelector("[data-operation]")).not.toBeNull());
}

const LIVE = "[role=status], [aria-live=polite], [aria-live=assertive]";
/** The live regions in the page now: one that holds a notice must be among those before it. */
const liveRegions = () => new Set(document.querySelectorAll(LIVE));

async function openBounty(setup: (fake: FakeDevnet) => void, as = SOLVER) {
  const fake = createFakeDevnet();
  const view = makeBounty();
  fake.on("getBounty", async () => view);
  setup(fake);
  const opened = await openDevnet(`/bounties/${BOUNTY}`, { fake });
  await actAs(as);
  return { ...opened, view };
}

describe("a commit that ends unknown", () => {
  async function run() {
    const opened = await openBounty((fake) => {
      fake.on("getSolverStatus", async () => makeSolverStatus());
      fake.on("commit", async () => {
        emitUnknown(fake, "op-commit", "commit", SIGNATURES, BOUNTY);
        throw await chainError({
          kind: "outcome-unknown",
          action: "commit",
          signatures: SIGNATURES,
          bounty: BOUNTY,
        });
      });
    });
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pasteBoard([...BOARD].join(""));
    const before = liveRegions();
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    return { ...opened, before };
  }

  it("is said as not known, with every signature, and is not an error", async () => {
    await run();
    const notice = document.querySelector("[data-error]") as HTMLElement;
    expect(notice.getAttribute("data-tone")).toBe("notice");
    expect(notice.getAttribute("role"), "no role of its own, and not an alert").toBeNull();
    expect(notice.textContent).toMatch(/not known whether/i);
    for (const signature of SIGNATURES) expect(notice.textContent).toContain(signature);
    expectNotAFailure(notice);
  });

  it("appears inside a live region that was in the page before it, so that it is announced", async () => {
    const { before } = await run();
    const notice = document.querySelector("[data-error]") as HTMLElement;
    const region = notice.closest(LIVE);
    expect(region, "the notice is inside a live region").not.toBeNull();
    expect(before.has(region as Element), "the region was there before the notice").toBe(true);
  });

  it("is drawn in no danger colour and raises no alert anywhere", async () => {
    await run();
    const notice = document.querySelector("[data-error]") as HTMLElement;
    expect(notice.className).not.toMatch(/danger/);
    expect(notice.querySelector("[class*=danger]")).toBeNull();
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  it("is shown in the activity panel as not known, never as failed", async () => {
    await run();
    await openActivity();
    const op = document.querySelector("[data-operation]") as HTMLElement;
    expect(op.textContent).toMatch(/outcome not known/i);
    expect(op.textContent).toContain(SIGNATURES[0]?.slice(0, 6));
    expectNotAFailure(op);
  });

  it("is drawn in the activity panel in no danger tone", async () => {
    await run();
    await openActivity();
    const op = document.querySelector("[data-operation]") as HTMLElement;
    expect(op.querySelector("[class*=bg-danger]")).toBeNull();
    expect(op.querySelector("[class*=text-danger]")).toBeNull();
  });
});

describe("a create that ends unknown", () => {
  async function run() {
    const fake = createFakeDevnet();
    fake.on("createBounty", async () => {
      emitUnknown(fake, "op-create", "create-bounty", SIGNATURES, BOUNTY);
      throw await chainError({
        kind: "outcome-unknown",
        action: "create-bounty",
        signatures: SIGNATURES,
        bounty: BOUNTY,
      });
    });
    const opened = await openDevnet("/create", { fake });
    await actAs(CREATOR);
    const cells = new Uint8Array(16);
    cells[0] = 1;
    await pasteBoard([...cells].join(""));
    await until(() => expect(body()).toContain("Pasted a 4×4 board"));
    await press(/Create bounty/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    return opened;
  }

  it("shows the signatures and the bounty's address, and links to the bounty", async () => {
    const { fake } = await run();
    const notice = document.querySelector("[data-error]") as HTMLElement;
    expect(notice.getAttribute("data-tone")).toBe("notice");
    for (const signature of SIGNATURES) expect(notice.textContent).toContain(signature);
    expect(notice.textContent).toContain(BOUNTY);
    const link = notice.querySelector("a[data-bounty-link]") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(`/bounties/${BOUNTY}`);
    expectNotAFailure(notice);
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(fake.callsOf("createBounty")).toHaveLength(1);
  });

  it("does not leave the page, as a landed create does", async () => {
    await run();
    expect(window.location.pathname).not.toContain(BOUNTY);
    expect(document.querySelector("[data-next]")).toBeNull();
  });

  it("is also shown in the activity panel as not known, with its signatures", async () => {
    await run();
    await openActivity();
    const op = document.querySelector("[data-operation]") as HTMLElement;
    expect(op.textContent).toMatch(/outcome not known/i);
    expectNotAFailure(op);
  });
});

describe("every other action that ends unknown", () => {
  const CASES: ReadonlyArray<{
    name: string;
    action: OperationKind;
    button: RegExp;
    status: () => ReturnType<typeof makeSolverStatus>;
    handler: "reveal" | "claim" | "closeSubmission" | "closeBounty";
    as: typeof SOLVER;
    bounty?: ReturnType<typeof makeBounty>;
  }> = [
    {
      name: "reveal",
      action: "reveal",
      button: /^Reveal solution$/,
      handler: "reveal",
      as: SOLVER,
      status: () =>
        makeSolverStatus({
          outcome: "pending",
          nextAction: { kind: "reveal", closesAt: NOW + 5_000, alsoClaims: false },
          solutionStored: true,
          solutionStorage: "local-storage",
        }),
    },
    {
      name: "claim",
      action: "claim",
      button: /^Claim prize$/,
      handler: "claim",
      as: SOLVER,
      status: () =>
        makeSolverStatus({
          outcome: "won-unpaid",
          nextAction: { kind: "claim", reason: "reveal-deadline-passed" },
        }),
    },
    {
      name: "close the submission",
      action: "close-submission",
      button: /^Recover rent$/,
      handler: "closeSubmission",
      as: SOLVER,
      status: () =>
        makeSolverStatus({
          outcome: "missed",
          nextAction: { kind: "close-submission", reason: "missed-reveal" },
        }),
    },
  ];

  it.each(CASES)("$name is a notice with its signatures", async (c) => {
    await openBounty((fake) => {
      fake.on("getSolverStatus", async () => c.status());
      fake.on(c.handler, async () => {
        throw await chainError({
          kind: "outcome-unknown",
          action: c.action,
          signatures: SIGNATURES,
          bounty: BOUNTY,
        });
      });
    }, c.as);
    await until(() => expect(document.querySelector("[data-next]")).not.toBeNull());
    await press(c.button);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const notice = document.querySelector("[data-error]") as HTMLElement;
    expect(notice.getAttribute("data-tone")).toBe("notice");
    expect(notice.textContent).toContain(SIGNATURES[1]);
    expectNotAFailure(notice);
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  it("the creator's close is a notice with its signatures", async () => {
    const view = makeBounty({
      phase: "settlement",
      creatorAction: { kind: "close", refund: 500_000_000n, closesAccounts: false },
    });
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => view);
    fake.on("getSolverStatus", async () => makeSolverStatus({ solver: CREATOR }));
    fake.on("closeBounty", async () => {
      throw await chainError({
        kind: "outcome-unknown",
        action: "close-bounty",
        signatures: SIGNATURES,
        bounty: BOUNTY,
      });
    });
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(CREATOR);
    await until(() => expect(document.querySelector("[data-creator=close]")).not.toBeNull());
    await press(/^Close/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const notice = document.querySelector("[data-error]") as HTMLElement;
    expect(notice.getAttribute("data-tone")).toBe("notice");
    expect(notice.textContent).toContain(SIGNATURES[0]);
    expectNotAFailure(notice);
  });
});

describe("control: an error that is a failure", () => {
  it("is shown as an alert, in the danger colour", async () => {
    await openBounty((fake) => {
      fake.on("getSolverStatus", async () => makeSolverStatus());
      fake.on("commit", async () => {
        throw await chainError({
          kind: "program",
          error: "CommitClosed",
          code: null,
          instruction: "commit",
          instructionIndex: 0,
          checkId: null,
          landed: true,
          txId: "tx",
          signature: "sigFail",
          slot: 1,
        });
      });
    });
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pasteBoard([...BOARD].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const failure = document.querySelector("[data-error]") as HTMLElement;
    expect(failure.getAttribute("data-tone")).toBe("failure");
    expect(failure.getAttribute("role")).toBe("alert");
    expect(failure.className).toMatch(/danger/);
  });
});
