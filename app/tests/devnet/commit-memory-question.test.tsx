/**
 * The devnet screen's side of the question about a commit whose solution would
 * stay in this page's memory only (spec 8 "Warnings"): the gateway reports where
 * the solution would be kept before it signs, and the screen asks. The fake
 * gateway behind the app does what the adapter does: it calls `onStorage` first
 * and signs only after what that returns. Nothing is signed while the question
 * is open; cancelling signs nothing; changing the account closes it.
 */

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CommitOptions } from "../../src/chain/gateway.ts";
import type { Address } from "../../src/chain/types.ts";
import { act, settle, until } from "../helpers/app.tsx";
import { solved } from "../helpers/boards.ts";
import { actAs, openDevnet, pasteBoard, press, teardownDevnet } from "../helpers/devnetApp.tsx";
import {
  BOUNTY,
  chainError,
  commitResult,
  createFakeDevnet,
  makeBounty,
  makeSolverStatus,
  OTHER_SOLVER,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const SOLUTION = solved(2, 4);
const question = () => document.querySelector<HTMLElement>("[data-warning=commit-memory-only]");

async function scene(storage: "memory" | "local-storage") {
  const fake = createFakeDevnet();
  const asked: Array<"memory" | "local-storage"> = [];
  const signed: Address[] = [];
  fake.on("commit", async (_input: never, options: never) => {
    const o = options as CommitOptions & { signer: { address: Address } };
    await o.onStorage?.(storage);
    asked.push(storage);
    signed.push(o.signer.address);
    return commitResult({ seq: 0, storage });
  });
  fake.on("getBounty", async () => makeBounty());
  fake.on("getSolverStatus", async (_b: never, solver: never) =>
    makeSolverStatus({ solver: solver as Address }),
  );
  await openDevnet(`/bounties/${BOUNTY}`, { fake });
  await actAs(SOLVER);
  await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
  await pasteBoard([...SOLUTION].join(""));
  return { fake, signed, asked };
}

describe("on devnet", () => {
  it("asks before anything is signed, and signs once after the answer", async () => {
    const { signed } = await scene("memory");
    await press(/^Commit solution$/);
    await until(() => expect(question()).not.toBeNull());
    await settle(200);
    expect(signed).toEqual([]);
    await act(async () => {
      fireEvent.click(document.querySelector("[data-confirm-memory-only]") as HTMLElement);
    });
    await until(() => expect(signed).toEqual([SOLVER]));
    await settle(200);
    expect(signed).toHaveLength(1);
    expect(question()).toBeNull();
  });

  it("the message afterwards says page's memory only, and not that it is stored in the browser", async () => {
    const { signed } = await scene("memory");
    await press(/^Commit solution$/);
    await until(() => expect(question()).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector("[data-confirm-memory-only]") as HTMLElement);
    });
    await until(() => expect(signed).toHaveLength(1));
    await until(() => expect(document.querySelector("[data-committed]")).not.toBeNull());
    const said = document.querySelector("[data-committed]")?.textContent ?? "";
    expect(said).toMatch(/page's memory/i);
    expect(said).not.toMatch(/stored (only )?in this browser/i);
  });

  it("cancelling signs nothing, and a later commit asks again and works", async () => {
    const { signed } = await scene("memory");
    await press(/^Commit solution$/);
    await until(() => expect(question()).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector("[data-cancel-memory-only]") as HTMLElement);
    });
    await settle(300);
    expect(signed).toEqual([]);
    expect(question()).toBeNull();
    expect(document.querySelector("[data-error]")).toBeNull();
    await press(/^Commit solution$/);
    await until(() => expect(question()).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector("[data-confirm-memory-only]") as HTMLElement);
    });
    await until(() => expect(signed).toEqual([SOLVER]));
  });

  it("changing the account while the question is open closes it and signs nothing", async () => {
    const { signed } = await scene("memory");
    await press(/^Commit solution$/);
    await until(() => expect(question()).not.toBeNull());
    await actAs(OTHER_SOLVER);
    await until(() => expect(question()).toBeNull());
    await settle(300);
    expect(signed).toEqual([]);
  });

  it("with storage that works the gateway reports it and nobody is asked", async () => {
    const { signed } = await scene("local-storage");
    await press(/^Commit solution$/);
    await until(() => expect(signed).toEqual([SOLVER]));
    expect(question()).toBeNull();
  });
});

describe("a good probe and then a refused write of the solution, on devnet", () => {
  it("nothing is asked, and the screen says in plain words that the solution could not be saved and nothing was sent", async () => {
    const fake = createFakeDevnet();
    const signed = 0;
    fake.on("commit", async (_input: never, options: never) => {
      await (options as CommitOptions).onStorage?.("local-storage");
      // As the adapter ends a commit whose entry the browser refused, before it signs.
      throw await chainError({
        kind: "client-check",
        check: "solution-store:save",
        raw: "QuotaExceededError",
        instruction: null,
      });
    });
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async (_b: never, solver: never) =>
      makeSolverStatus({ solver: solver as Address }),
    );
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pasteBoard([...SOLUTION].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const said = document.querySelector("[data-error]")?.textContent ?? "";
    expect(said).toMatch(/not let[^.]*save[^.]*solution/i);
    expect(said).toMatch(/nothing was sent|not sent/i);
    expect(question()).toBeNull();
    expect(signed).toBe(0);
  });
});
