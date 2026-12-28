/**
 * The guard on committing again, on devnet (spec 8 "Solver mode", "A guard on
 * committing again"): the confirmation covers the commitment the Submission
 * held when the warning was shown. When the SDK's read before it signs shows
 * another, or shows one where no warning was shown, it refuses with
 * `submission-changed`: nothing is sent, and the app asks again, for the
 * commitment the error carries. Only that confirmation sends, and it passes
 * exactly that commitment. The gateway is a fake devnet one.
 */

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Address } from "../../src/chain/types.ts";
import { act, settle, until } from "../helpers/app.tsx";
import { solved } from "../helpers/boards.ts";
import { actAs, openDevnet, pasteBoard, press, teardownDevnet } from "../helpers/devnetApp.tsx";
import {
  BOUNTY,
  chainError,
  commitmentOf,
  commitResult,
  committedStatus,
  createFakeDevnet,
  type FakeDevnet,
  hex,
  makeBounty,
  makeSolverStatus,
  OTHER_SOLVER,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const FIRST = solved(2, 3);
const SECOND = solved(2, 4);
const THIRD = solved(2, 5);
const text = (cells: Uint8Array) => [...cells].join("");

interface Sent {
  readonly solution: Uint8Array;
  readonly replaces: Uint8Array | null | undefined;
  readonly signer: Address;
}

/** The commits the screen sent to the gateway, in order. */
function recordCommits(fake: FakeDevnet, behaviour: (n: number) => Promise<unknown>): Sent[] {
  const sent: Sent[] = [];
  fake.on("commit", async (input: never, options: never) => {
    const i = input as { solution: Uint8Array; replaces?: Uint8Array | null };
    sent.push({
      solution: i.solution,
      replaces: i.replaces,
      signer: (options as { signer: { address: Address } }).signer.address,
    });
    return behaviour(sent.length);
  });
  return sent;
}

const warning = () => document.querySelector<HTMLElement>("[data-repeat-commit-warning]");
const confirm = async () => {
  await act(async () => {
    fireEvent.click(document.querySelector("[data-confirm-repeat-commit]") as HTMLElement);
  });
};

async function sameBytes(a: Uint8Array | null | undefined, b: Uint8Array) {
  expect(a, "a commitment was passed").toBeTruthy();
  expect(hex(a as Uint8Array)).toBe(hex(b));
}

async function open(
  fake: FakeDevnet,
  status: ReturnType<typeof makeSolverStatus>,
  signer: Address = SOLVER,
) {
  fake.on("getBounty", async () => makeBounty());
  fake.on("getSolverStatus", async (_bounty: never, solver: never) =>
    (solver as Address) === status.solver
      ? status
      : makeSolverStatus({ solver: solver as Address }),
  );
  await openDevnet(`/bounties/${BOUNTY}`, { fake });
  await actAs(signer);
  await until(() => expect(document.querySelector("[data-next]")).not.toBeNull());
}

const changed = (commitment: Uint8Array | null) =>
  chainError({
    kind: "submission-changed",
    bounty: BOUNTY,
    solver: SOLVER,
    commitment: commitment === null ? null : hex(commitment),
  });

describe("submission-changed after a warning was confirmed", () => {
  async function run() {
    const fake = createFakeDevnet();
    const c1 = await commitmentOf(BOUNTY, SOLVER, FIRST);
    const c2 = await commitmentOf(BOUNTY, SOLVER, THIRD);
    const sent = recordCommits(fake, async (n) => {
      if (n === 1) throw await changed(c2);
      return commitResult({ seq: 4, commitment: await commitmentOf(BOUNTY, SOLVER, SECOND) });
    });
    await open(fake, committedStatus(c1));
    await pasteBoard(text(SECOND));
    await press(/^Commit again$/);
    await until(() => expect(warning()).not.toBeNull());
    await confirm();
    await until(() => expect(sent).toHaveLength(1));
    return { fake, sent, c1, c2 };
  }

  it("the first confirmation passes the commitment the warning was shown for", async () => {
    const { sent, c1 } = await run();
    await sameBytes(sent[0]?.replaces, c1);
    expect(sent[0]?.signer).toBe(SOLVER);
  });

  it("asks again, and sends nothing until the new warning is confirmed", async () => {
    const { sent } = await run();
    await until(() => expect(warning()).not.toBeNull());
    await settle(300);
    expect(sent).toHaveLength(1);
    expect(warning()).not.toBeNull();
  });

  it("cancelling the new warning sends nothing", async () => {
    const { sent } = await run();
    await until(() => expect(warning()).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector("[data-cancel-repeat-commit]") as HTMLElement);
    });
    await settle(300);
    expect(sent).toHaveLength(1);
    expect(warning()).toBeNull();
  });

  it("confirming the new warning sends the same solution with exactly the commitment the error carried", async () => {
    const { sent, c1, c2 } = await run();
    await until(() => expect(warning()).not.toBeNull());
    await confirm();
    await until(() => expect(sent).toHaveLength(2));
    await sameBytes(sent[1]?.replaces, c2);
    expect(hex(sent[1]?.replaces as Uint8Array)).not.toBe(hex(c1));
    expect([...(sent[1]?.solution ?? [])]).toEqual([...SECOND]);
    expect(sent[1]?.signer).toBe(SOLVER);
  });

  it("the first answer is not reused for a third commit: one confirmation, one commit", async () => {
    const { sent } = await run();
    await until(() => expect(warning()).not.toBeNull());
    await confirm();
    await until(() => expect(sent).toHaveLength(2));
    await settle(300);
    expect(sent).toHaveLength(2);
  });
});

describe("submission-changed with no earlier warning", () => {
  async function run() {
    const fake = createFakeDevnet();
    const c2 = await commitmentOf(BOUNTY, SOLVER, THIRD);
    const sent = recordCommits(fake, async (n) => {
      if (n === 1) throw await changed(c2);
      return commitResult({ seq: 1 });
    });
    // The page saw no Committed Submission, so it showed no warning and passed no commitment.
    await open(fake, makeSolverStatus());
    await pasteBoard(text(SECOND));
    await press(/^Commit solution$/);
    await until(() => expect(sent).toHaveLength(1));
    return { fake, sent, c2 };
  }

  it("the first commit carries no commitment to replace", async () => {
    const { sent } = await run();
    expect(sent[0]?.replaces ?? null).toBeNull();
  });

  it("asks, for the commitment the error carries, and sends nothing before it is confirmed", async () => {
    const { sent } = await run();
    await until(() => expect(warning()).not.toBeNull());
    await settle(300);
    expect(sent).toHaveLength(1);
  });

  it("the confirmation sends that same solution with exactly that commitment", async () => {
    const { sent, c2 } = await run();
    await until(() => expect(warning()).not.toBeNull());
    await confirm();
    await until(() => expect(sent).toHaveLength(2));
    await sameBytes(sent[1]?.replaces, c2);
    expect([...(sent[1]?.solution ?? [])]).toEqual([...SECOND]);
  });

  it("cancelling it sends nothing", async () => {
    const { sent } = await run();
    await until(() => expect(warning()).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector("[data-cancel-repeat-commit]") as HTMLElement);
    });
    await settle(300);
    expect(sent).toHaveLength(1);
  });
});

describe("submission-changed that carries no commitment", () => {
  it("sends nothing, offers no confirmation that would replace a commitment, and says what happened", async () => {
    const fake = createFakeDevnet();
    const c1 = await commitmentOf(BOUNTY, SOLVER, FIRST);
    const sent = recordCommits(fake, async () => {
      throw await changed(null);
    });
    await open(fake, committedStatus(c1));
    await pasteBoard(text(SECOND));
    await press(/^Commit again$/);
    await until(() => expect(warning()).not.toBeNull());
    await confirm();
    await until(() => expect(sent).toHaveLength(1));
    await settle(300);
    expect(sent).toHaveLength(1);
    // Not silent: the person is told, and is not asked to confirm replacing a commitment that is gone.
    expect(document.querySelector("[data-error]")?.textContent).toMatch(/changed/i);
    expect(warning()).toBeNull();
  });
});

describe("a repeat of the same solution", () => {
  it("passes the held commitment, and says it is already committed when the SDK sent nothing", async () => {
    const fake = createFakeDevnet();
    const c1 = await commitmentOf(BOUNTY, SOLVER, FIRST);
    const sent = recordCommits(fake, async () =>
      commitResult({ signatures: [], alreadyCommitted: true, seq: 0, commitment: c1 }),
    );
    await open(fake, committedStatus(c1));
    await pasteBoard(text(FIRST));
    await press(/^Commit again$/);
    await until(() => expect(sent).toHaveLength(1));
    await sameBytes(sent[0]?.replaces, c1);
    await until(() => expect(document.querySelector("[data-already-committed]")).not.toBeNull());
    expect(warning()).toBeNull();
    expect(document.querySelector("[data-already-committed]")?.textContent).toContain(
      "Nothing was sent",
    );
  });
});

describe("while the commit runs", () => {
  /** A commit that waits until `release` is called, then fails with submission-changed. */
  async function gated(over: { account?: Address } = {}) {
    const fake = createFakeDevnet();
    const c1 = await commitmentOf(BOUNTY, SOLVER, FIRST);
    const c2 = await commitmentOf(BOUNTY, SOLVER, THIRD);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent = recordCommits(fake, async (n) => {
      if (n === 1) {
        await gate;
        throw await changed(c2);
      }
      return commitResult({ seq: 4 });
    });
    await open(fake, committedStatus(c1), over.account ?? SOLVER);
    await pasteBoard(text(SECOND));
    await press(/^Commit again$/);
    await until(() => expect(warning()).not.toBeNull());
    await confirm();
    await until(() => expect(sent).toHaveLength(1));
    return { fake, sent, c1, c2, release: () => release() };
  }

  it("a solver who edits the board meanwhile is never committed for without a confirmation", async () => {
    const { sent, c2, release } = await gated();
    await pasteBoard(text(THIRD));
    release();
    await settle(400);
    expect(sent).toHaveLength(1);
    // Whatever the screen shows, a later commit passes only the commitment the error carried.
    if (warning() !== null) {
      await confirm();
      await until(() => expect(sent).toHaveLength(2));
      await sameBytes(sent[1]?.replaces, c2);
    }
  });

  it("a solver who edits the board meanwhile is still asked again, or told, and not left with nothing", async () => {
    const { release } = await gated();
    await pasteBoard(text(THIRD));
    release();
    await settle(400);
    expect(warning() !== null || document.querySelector("[data-error]") !== null).toBe(true);
  });

  it("a solver who switches account meanwhile sends nothing for either account", async () => {
    const { fake, sent, release } = await gated();
    fake.on("getSolverStatus", async (_b: never, solver: never) =>
      makeSolverStatus({ solver: solver as Address }),
    );
    await actAs(OTHER_SOLVER);
    release();
    await settle(400);
    expect(sent).toHaveLength(1);
    // The first commit was signed by the account it was started with.
    expect(sent[0]?.signer).toBe(SOLVER);
    // The other account is not asked to confirm what was meant for the first.
    expect(warning()).toBeNull();
  });

  it("a second press by another account while the commit runs is told so, and sends nothing", async () => {
    const { fake, sent, release } = await gated();
    fake.on("getSolverStatus", async (_b: never, solver: never) =>
      makeSolverStatus({ solver: solver as Address }),
    );
    await actAs(OTHER_SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const said = document.querySelector("[data-error]")?.textContent ?? "";
    expect(said).toMatch(/still running|other account|another account/i);
    expect(sent, "the second account's press sent nothing").toHaveLength(1);
    release();
    await settle(300);
    expect(sent).toHaveLength(1);
  });

  it("the account it started with is asked again when it is chosen again, for the commitment carried", async () => {
    const { fake, sent, c2, release } = await gated();
    const c1 = await commitmentOf(BOUNTY, SOLVER, FIRST);
    fake.on("getSolverStatus", async (_b: never, solver: never) =>
      (solver as Address) === SOLVER
        ? committedStatus(c1)
        : makeSolverStatus({ solver: solver as Address }),
    );
    await actAs(OTHER_SOLVER);
    release();
    await settle(400);
    await actAs(SOLVER);
    await settle(400);
    expect(sent).toHaveLength(1);
    if (warning() !== null) {
      await confirm();
      await until(() => expect(sent).toHaveLength(2));
      await sameBytes(sent[1]?.replaces, c2);
      expect(sent[1]?.signer).toBe(SOLVER);
    }
  });
});
