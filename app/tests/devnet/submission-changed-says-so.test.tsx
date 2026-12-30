/**
 * When the chain holds another commitment than the one the person confirmed, the
 * question that comes back says so (spec 8, "A guard on committing again": the
 * app asks again, for the commitment it holds now). The first question does not
 * say it. Nothing is sent before the answer.
 */

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
  hex,
  makeBounty,
  makeSolverStatus,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const FIRST = solved(2, 3);
const SECOND = solved(2, 4);
const THIRD = solved(2, 5);
const text = (cells: Uint8Array) => [...cells].join("");
const warning = () => document.querySelector<HTMLElement>("[data-repeat-commit-warning]");
const said = () => warning()?.textContent ?? "";

async function scene(held: "committed" | "none") {
  const fake = createFakeDevnet();
  const c1 = await commitmentOf(BOUNTY, SOLVER, FIRST);
  const c2 = await commitmentOf(BOUNTY, SOLVER, THIRD);
  const sent: Array<Uint8Array | null | undefined> = [];
  fake.on("commit", async (input: never) => {
    sent.push((input as { replaces?: Uint8Array | null }).replaces);
    if (sent.length === 1)
      throw await chainError({
        kind: "submission-changed",
        bounty: BOUNTY,
        solver: SOLVER,
        commitment: hex(c2),
      });
    return commitResult({ seq: 4 });
  });
  fake.on("getBounty", async () => makeBounty());
  fake.on("getSolverStatus", async () =>
    held === "committed" ? committedStatus(c1) : makeSolverStatus(),
  );
  await openDevnet(`/bounties/${BOUNTY}`, { fake });
  await actAs(SOLVER);
  await until(() => expect(document.querySelector("[data-next]")).not.toBeNull());
  await pasteBoard(text(SECOND));
  return { sent, c1, c2 };
}

describe("the question that comes back", () => {
  it("after a confirmation for another commitment than the chain holds, says that another commitment was found and that nothing was sent", async () => {
    const { sent } = await scene("committed");
    await press(/^Commit again$/);
    await until(() => expect(warning()).not.toBeNull());
    // The first question is about the commitment the page saw: it does not say another was found.
    expect(said()).not.toMatch(/another commitment/i);
    await act(async () => {
      fireEvent.click(document.querySelector("[data-confirm-repeat-commit]") as HTMLElement);
    });
    await until(() => expect(sent).toHaveLength(1));
    await until(() => expect(said()).toMatch(/another commitment/i));
    expect(said()).toMatch(/nothing was sent/i);
    await settle(200);
    expect(sent).toHaveLength(1);
  });

  it("also when the page saw no Committed Submission and showed no question before", async () => {
    const { sent } = await scene("none");
    await press(/^Commit solution$/);
    await until(() => expect(sent).toHaveLength(1));
    await until(() => expect(warning()).not.toBeNull());
    expect(said()).toMatch(/another commitment/i);
    expect(said()).toMatch(/nothing was sent/i);
  });
});
