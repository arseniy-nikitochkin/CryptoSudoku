/**
 * What the screens say for the errors that only a real network raises (spec 8
 * "Devnet"): `bounty-exists` links to the bounty the earlier create made;
 * `create-pending` and `wallet-unsupported` say what to do, and that nothing
 * was sent; an unknown program error and a token program error keep their raw
 * text. The gateway is a fake devnet one.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { ChainErrorDetail } from "../../src/chain/errors.ts";
import { until } from "../helpers/app.tsx";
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
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const LATER = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj";

async function createRefusedWith(detail: ChainErrorDetail) {
  const fake = createFakeDevnet();
  fake.on("createBounty", async () => {
    throw await chainError(detail);
  });
  await openDevnet("/create", { fake });
  await actAs(CREATOR);
  const cells = new Uint8Array(16);
  cells[0] = 1;
  await pasteBoard([...cells].join(""));
  await until(() => expect(body()).toContain("Pasted a 4×4 board"));
  await press(/Create bounty/);
  await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
  return { fake, notice: document.querySelector("[data-error]") as HTMLElement };
}

describe("bounty-exists", () => {
  it("says the earlier create landed, links to that bounty, and is not a failure", async () => {
    const { fake, notice } = await createRefusedWith({
      kind: "bounty-exists",
      bounty: BOUNTY,
      signature: "sig-create",
      landed: true,
    });
    expect(notice.textContent).toMatch(/earlier create/i);
    expect(notice.textContent).toMatch(/landed|exists/i);
    const link = notice.querySelector("a[data-bounty-link]") as HTMLAnchorElement;
    expect(link, "a link to the bounty").not.toBeNull();
    expect(link.getAttribute("href")).toBe(`/bounties/${BOUNTY}`);
    expect(notice.textContent).toContain(BOUNTY);
    expect(notice.getAttribute("data-tone")).toBe("notice");
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(fake.callsOf("createBounty")).toHaveLength(1);
  });

  it("links to the address the error carries, not another", async () => {
    const { notice } = await createRefusedWith({
      kind: "bounty-exists",
      bounty: LATER as never,
      signature: null,
      landed: false,
    });
    const link = notice.querySelector("a[data-bounty-link]") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(`/bounties/${LATER}`);
    expect(notice.textContent).not.toContain(BOUNTY);
  });
});

describe("create-pending", () => {
  it("says another create is running, that nothing was sent, and what to do", async () => {
    const { notice } = await createRefusedWith({ kind: "create-pending", creator: CREATOR });
    const said = notice.textContent ?? "";
    expect(said).toMatch(/another create/i);
    expect(said).toMatch(/nothing was sent/i);
    expect(said).toMatch(/wait/i);
    expect(said).toMatch(/press Create again|try again/i);
    expect(said).toMatch(/not queued|refused/i);
  });
});

describe("wallet-unsupported", () => {
  it("on a create says the wallet cannot be used, that nothing was sent, and what to use instead", async () => {
    const { notice } = await createRefusedWith({ kind: "wallet-unsupported", address: CREATOR });
    const said = notice.textContent ?? "";
    expect(said).toMatch(/wallet cannot be used|cannot sign|sign and send by itself/i);
    expect(said).toMatch(/nothing was sent/i);
    expect(said).toMatch(/another wallet/i);
    expect(said).toMatch(/demo key/i);
  });

  it("on a commit says the same", async () => {
    const fake: FakeDevnet = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    fake.on("commit", async () => {
      throw await chainError({ kind: "wallet-unsupported", address: SOLVER });
    });
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await pasteBoard([...solved(2, 3)].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    const said = document.querySelector("[data-error]")?.textContent ?? "";
    expect(said).toMatch(/nothing was sent/i);
    expect(said).toMatch(/another wallet|demo key/i);
  });
});

describe("errors with no 5.7 name keep what the network said", () => {
  it("an unknown program error shows its raw text and its code", async () => {
    const { notice } = await createRefusedWith({
      kind: "unknown-program-error",
      code: 4242,
      raw: "custom program error: 0x1092",
      instructionIndex: 1,
      landed: true,
      txId: "tx",
      signature: "sig",
      slot: 9,
    });
    expect(notice.textContent).toContain("custom program error: 0x1092");
    expect(notice.textContent).toContain("Custom(4242)");
  });

  it("a frozen token account is named as such, and the fee is said to be paid", async () => {
    const { notice } = await createRefusedWith({
      kind: "token-program-error",
      tokenProgram: LATER as never,
      code: 17,
      name: "AccountFrozen",
      raw: "custom program error: 0x11",
      instructionIndex: 1,
      landed: true,
      txId: "tx",
      signature: "sig",
      slot: 9,
    });
    expect(notice.textContent).toMatch(/frozen/i);
    expect(notice.textContent).toMatch(/fee was paid/i);
  });

  it("a network failure after a send says the transaction may still have landed", async () => {
    const { notice } = await createRefusedWith({
      kind: "network",
      reason: "timeout",
      raw: "no answer",
      txId: "tx",
      mayHaveLanded: true,
    });
    expect(notice.textContent).toMatch(/may still have landed/i);
    expect(notice.textContent).not.toMatch(/nothing was sent/i);
  });
});
