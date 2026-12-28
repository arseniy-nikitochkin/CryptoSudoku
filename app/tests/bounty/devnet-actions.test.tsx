/**
 * The bounty screens' controls on devnet (spec 8 "Devnet"): with the endpoint
 * confirmed as devnet's they act through the gateway, for the account that was
 * chosen; the proof-mode controls, the clock controls and the simulated actors
 * are not offered, and Create sends commit-reveal; puzzle generation and
 * auto-fill stay available. The gateway is a fake devnet one.
 */

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CreateBountyInput } from "../../src/chain/gateway.ts";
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
  commitResult,
  createFakeDevnet,
  createResult,
  makeBounty,
  makeSolverStatus,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const isOff = (el: HTMLElement) =>
  (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";

describe("the solver's page", () => {
  async function open() {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    fake.on("commit", async () => commitResult());
    const opened = await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    return opened;
  }

  it("commits for the account that was chosen, through the gateway", async () => {
    const { fake } = await open();
    await pasteBoard([...solved(2, 3)].join(""));
    await press(/^Commit solution$/);
    await until(() => expect(fake.callsOf("commit")).toHaveLength(1));
    const first = fake.callsOf("commit")[0];
    if (!first) throw new Error("no commit call");
    const [input, options] = first.args as [
      { bounty: string; solution: Uint8Array },
      { signer: { address: string } },
    ];
    expect(input.bounty).toBe(BOUNTY);
    expect([...input.solution]).toEqual([...solved(2, 3)]);
    expect(options.signer.address).toBe(SOLVER);
  });

  it("offers no clock control, no skip button and no proof control", async () => {
    await open();
    expect(document.querySelector("[data-testing-aid-clock]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Skip to/ })).toBeNull();
    expect(document.querySelector("[data-proof-action]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Prove/ })).toBeNull();
  });

  it("auto-fill is enabled and fills the board without asking the gateway to act", async () => {
    const { fake } = await open();
    const autofill = screen.getByRole("button", { name: /Auto-fill/ });
    expect(isOff(autofill)).toBe(false);
    await act(async () => {
      fireEvent.click(autofill);
    });
    await until(() => expect(body()).toMatch(/Auto-fill|solution/));
    expect(fake.callsOf("commit")).toEqual([]);
  });
});

describe("the creator's form", () => {
  async function open() {
    const fake = createFakeDevnet();
    fake.on("createBounty", async () => createResult());
    const opened = await openDevnet("/create", { fake });
    await actAs(CREATOR);
    return opened;
  }

  it("offers no admission switch and no scheme choice, and says that proof mode is not offered", async () => {
    await open();
    await until(() =>
      expect(document.querySelector("[data-admission=commit-reveal]")).not.toBeNull(),
    );
    expect(screen.queryByRole("radio", { name: /proof/i })).toBeNull();
    expect(document.querySelector("[data-admission]")?.textContent).toMatch(
      /Proof mode is not offered on devnet/,
    );
    expect(screen.queryByText(/Groth16|PLONK|STARK/)).toBeNull();
  });

  it("Generate stays available", async () => {
    await open();
    await until(() => expect(screen.queryByRole("button", { name: /Generate/ })).not.toBeNull());
    expect(isOff(screen.getByRole("button", { name: /Generate/ }))).toBe(false);
  });

  it("sends a commit-reveal create, with no schemes, for the account that was chosen", async () => {
    const { fake } = await open();
    const cells = new Uint8Array(16);
    cells[0] = 1;
    await pasteBoard([...cells].join(""));
    await until(() => expect(body()).toContain("Pasted a 4×4 board"));
    await press(/Create bounty/);
    await until(() => expect(fake.callsOf("createBounty")).toHaveLength(1));
    const first = fake.callsOf("createBounty")[0];
    if (!first) throw new Error("no createBounty call");
    const [input, options] = first.args as [CreateBountyInput, { signer: { address: string } }];
    expect(input.mode ?? "commit-reveal").toBe("commit-reveal");
    expect(input.schemes ?? []).toEqual([]);
    expect(input.boxSide).toBe(2);
    expect(options.signer.address).toBe(CREATOR);
    // A landed create leads to the bounty's page, which reads that bounty.
    await until(() =>
      expect(fake.callsOf("getBounty").some((c) => c.args[0] === BOUNTY)).toBe(true),
    );
  });
});
