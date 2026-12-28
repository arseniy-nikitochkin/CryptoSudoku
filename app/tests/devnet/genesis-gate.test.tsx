/**
 * The genesis gate (spec 8 "Wallet", "Devnet", "Genesis hash"; 6 row 30): the
 * app treats the endpoint as devnet, for every read and action on devnet, the
 * demo key, the no-SOL banner, the wallet menu's devnet block and the account
 * button's balance, only when its genesis hash is devnet's,
 * EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG; otherwise it offers none of
 * them and says why. Nothing is read from the program and nothing is signed or
 * sent until then. With the endpoint unreachable it offers a retry. The RPC is
 * mocked and records its requests; the gateway is a fake devnet one that
 * records what the screens ask of it.
 */

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, settle, until } from "../helpers/app.tsx";
import { actAs, type OpenedDevnet, openDevnet, teardownDevnet } from "../helpers/devnetApp.tsx";
import { DEVNET_GENESIS, OTHER_GENESIS } from "../helpers/devnetRpc.ts";
import {
  ACTION_METHODS,
  addr,
  BOUNTY,
  CREATOR,
  createFakeDevnet,
  type FakeDevnet,
  makeBounty,
  makeSolverStatus,
  PROGRAM_READS,
  SOLVER,
} from "../helpers/fakeDevnet.ts";
import { createFakeIdb, type FakeIdb } from "../helpers/fakeIdb.ts";

const ACCOUNT = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const NOTE = '[data-network-note="Devnet"]';

let idb: FakeIdb;
beforeEach(() => {
  idb = createFakeIdb();
  idb.install();
});
afterEach(teardownDevnet);

const note = () => document.querySelector<HTMLElement>(NOTE);
const endpointState = (name: string) =>
  document.querySelector<HTMLElement>(`[data-empty="${name}-endpoint"]`);

async function openMenu() {
  await act(async () => {
    fireEvent.click(document.querySelector<HTMLElement>("[aria-haspopup=dialog]") as HTMLElement);
  });
  await until(() => expect(document.querySelector("dialog")).not.toBeNull());
}

/** A fake that has bounties and a solver status to give, so that a read that was made shows up. */
function fakeWithData(): FakeDevnet {
  const fake = createFakeDevnet();
  fake.on("listBounties", async () => [makeBounty({ address: addr(31), creator: CREATOR })]);
  fake.on("getBounty", async () => makeBounty());
  fake.on("getSolverStatus", async () => makeSolverStatus());
  fake.on("listSolverStatuses", async () => [makeSolverStatus()]);
  return fake;
}

/** Reads of the program, and every action, that the gateway was asked for. */
const programTraffic = (fake: FakeDevnet) =>
  fake.calls.filter((c) => PROGRAM_READS.includes(c.method) || ACTION_METHODS.includes(c.method));

describe("an endpoint that is not devnet", () => {
  async function open(path = "/bounties", fake = fakeWithData()): Promise<OpenedDevnet> {
    const opened = await openDevnet(path, {
      fake,
      rpc: { genesis: OTHER_GENESIS, defaultBalance: 0n },
    });
    await until(() => expect(note()?.textContent).toContain("not devnet"));
    return opened;
  }

  it("says so in the note, with the way back, and in the list, with the hash it found", async () => {
    const { rpc } = await open();
    expect(note()?.textContent).toContain("The configured RPC endpoint is not devnet");
    await until(() => expect(endpointState("bounties")).not.toBeNull());
    expect(endpointState("bounties")?.textContent).toContain(
      `its genesis hash is ${OTHER_GENESIS}. Nothing is read from it or sent through it.`,
    );
    expect(document.querySelector("[data-count]")).toBeNull();
    await settle(150);
    expect(rpc.methods()).toEqual(["getGenesisHash"]);
  });

  it("every list and page says so, and none shows bounties", async () => {
    const { app, fake } = await open("/bounties");
    await act(async () => {
      await app.router.navigate({ to: "/me" });
    });
    await until(() => expect(endpointState("my-bounties")).not.toBeNull());
    await act(async () => {
      await app.router.navigate({ to: "/me", search: { tab: "submissions" } });
    });
    await until(() => expect(endpointState("my-submissions")).not.toBeNull());
    await act(async () => {
      await app.router.navigate({ to: `/bounties/${BOUNTY}` });
    });
    await until(() => expect(endpointState("bounty")).not.toBeNull());
    expect(document.querySelector('[data-empty="bounty"]')).toBeNull();
    expect(document.querySelector("[data-next]")).toBeNull();
    expect(programTraffic(fake)).toEqual([]);
  });

  it("asks the gateway for no read of the program and no action, even with an account chosen", async () => {
    const { fake, rpc } = await open("/bounties");
    await actAs(SOLVER);
    await settle(300);
    expect(programTraffic(fake)).toEqual([]);
    expect(rpc.methods()).toEqual(["getGenesisHash"]);
  });

  it("the bounty page offers no action and signs nothing", async () => {
    const sign = vi.fn();
    const { fake } = await open(`/bounties/${BOUNTY}`);
    const signer = await import("../../src/features/wallet/signer.ts");
    await act(async () => {
      signer.setActiveSigner({
        address: SOLVER,
        kind: "wallet",
        label: "Test",
        network: "devnet",
        transactionSigner: { address: SOLVER, signTransactions: sign } as never,
      });
    });
    await settle(300);
    expect(screen.queryByRole("button", { name: /Commit|Reveal|Claim|Recover/ })).toBeNull();
    expect(sign).not.toHaveBeenCalled();
    expect(programTraffic(fake)).toEqual([]);
  });

  it("Create is disabled with the reason, and pressing it asks for no signature and sends nothing", async () => {
    const sign = vi.fn();
    const { fake } = await open("/create");
    const signer = await import("../../src/features/wallet/signer.ts");
    await act(async () => {
      signer.setActiveSigner({
        address: CREATOR,
        kind: "wallet",
        label: "Test",
        network: "devnet",
        transactionSigner: { address: CREATOR, signTransactions: sign } as never,
      });
    });
    await until(() =>
      expect(screen.queryByRole("button", { name: /Create bounty/ })).not.toBeNull(),
    );
    const button = screen.getByRole("button", { name: /Create bounty/ }) as HTMLButtonElement;
    expect(button.disabled || button.getAttribute("aria-disabled") === "true").toBe(true);
    expect(document.querySelector("[data-unavailable]")?.textContent).toContain("not devnet");
    await act(async () => {
      fireEvent.click(button);
    });
    await settle(200);
    expect(fake.callsOf("createBounty")).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });

  it("the note offers the way back to the simulation", async () => {
    await open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use the simulated chain" }));
    });
    await until(() => expect(note()).toBeNull());
    expect(document.querySelector('[data-network-note="Simulated chain"]')).not.toBeNull();
  });

  it("the account menu offers no wallet and no demo key, and gives the reason", async () => {
    await open();
    await openMenu();
    await until(() => expect(document.querySelector('[data-endpoint="other"]')).not.toBeNull());
    const reason = document.querySelector('[data-endpoint="other"]') as HTMLElement;
    expect(reason.textContent).toContain(OTHER_GENESIS);
    expect(reason.textContent).toContain("No wallet or demo key is offered.");
    expect(document.querySelector("[data-demo-key]")).toBeNull();
    expect(document.querySelector('[aria-label="Wallets found"]')).toBeNull();
    expect(document.querySelector("[data-wallets]")).toBeNull();
    // IndexedDB is not touched.
    expect(idb.data.size).toBe(0);
  });

  it("choosing a demo key or a wallet is refused, and no key is made or stored", async () => {
    await open();
    const signer = await import("../../src/features/wallet/signer.ts");
    await expect(signer.chooseDemoKey()).rejects.toThrow(
      "The configured RPC endpoint is not devnet, so no devnet account is offered.",
    );
    expect(signer.getSignerState().signer).toBeNull();
    expect(idb.data.size).toBe(0);
    expect(idb.transactions).toEqual({ readonly: 0, readwrite: 0 });
    await expect(signer.chooseWallet({ name: "Phantom" } as never)).rejects.toThrow("not devnet");
  });

  it("shows no banner for an account that is short of SOL, and never reads its balance", async () => {
    const { fake, rpc } = await open();
    await actAs(ACCOUNT as never);
    await settle(150);
    expect(document.querySelector("[data-funding]")).toBeNull();
    expect(rpc.methods()).not.toContain("getBalance");
    expect(rpc.methods()).not.toContain("getMinimumBalanceForRentExemption");
    expect(fake.callsOf("getBalances")).toEqual([]);
  });

  it("a stored devnet demo key is not restored on it, and stays stored for devnet", async () => {
    await openDevnet("/bounties", {
      fake: fakeWithData(),
      rpc: { genesis: OTHER_GENESIS },
      beforeMount: () =>
        window.localStorage.setItem(
          "sudoku-bounty:signer:devnet",
          JSON.stringify({ kind: "demo", address: ACCOUNT, network: "devnet" }),
        ),
    });
    await until(() => expect(note()?.textContent).toContain("not devnet"));
    await settle(100);
    const signer = await import("../../src/features/wallet/signer.ts");
    expect(signer.getSignerState().signer).toBeNull();
    expect(document.querySelector("[data-signer]")).toBeNull();
    expect(window.localStorage.getItem("sudoku-bounty:signer:devnet")).not.toBeNull();
    expect(idb.data.size).toBe(0);
  });

  it("is rejected on a hash that differs from devnet's by one character", async () => {
    const { fake } = await openDevnet("/bounties", {
      fake: fakeWithData(),
      rpc: { genesis: `${DEVNET_GENESIS.slice(0, -1)}1` },
    });
    await until(() => expect(note()?.textContent).toContain("not devnet"));
    await settle(200);
    expect(programTraffic(fake)).toEqual([]);
  });
});

describe("an endpoint that is devnet", () => {
  it("reads the program and offers the account menu its demo key and wallets", async () => {
    const { fake } = await openDevnet("/bounties", { fake: fakeWithData() });
    await until(() => expect(fake.callsOf("listBounties").length).toBeGreaterThan(0));
    await openMenu();
    await until(() => expect(document.querySelector('[data-demo-key="offered"]')).not.toBeNull());
    expect(document.querySelector("[data-endpoint]")).toBeNull();
    expect(note()?.textContent).not.toContain("not devnet");
  });

  it("acts: the commit button is enabled once the endpoint is confirmed", async () => {
    const fake = fakeWithData();
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=commit]")).not.toBeNull());
    await until(() => {
      const button = screen.getByRole("button", { name: /^Commit solution$/ }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });
  });
});

describe("an endpoint that cannot be reached", () => {
  async function openUnreachable(path = "/bounties", fake = fakeWithData()) {
    const opened = await openDevnet(path, { fake, unreachable: true });
    await until(() => expect(note()?.textContent).toContain("did not answer"));
    return opened;
  }

  it("says so, offers nothing and reads nothing from the program, and a retry confirms devnet once the endpoint answers", async () => {
    const { fake, rpc } = await openUnreachable();
    expect(note()?.textContent).toContain("Nothing is read or sent until it is.");
    await until(() => expect(endpointState("bounties")).not.toBeNull());
    expect(endpointState("bounties")?.textContent).toContain("could not be reached");
    expect(programTraffic(fake)).toEqual([]);
    await openMenu();
    await until(() => expect(document.querySelector('[data-endpoint="failed"]')).not.toBeNull());
    expect(document.querySelector("[data-demo-key]")).toBeNull();

    // The endpoint comes back: "Try again" asks again and devnet is on.
    rpc.unreachable = false;
    const inMenu = within(document.querySelector("dialog") as HTMLElement);
    await act(async () => {
      fireEvent.click(inMenu.getByRole("button", { name: "Try again", hidden: true }));
    });
    await until(() => expect(note()?.textContent).toContain("have no value"));
    await until(() => expect(document.querySelector('[data-demo-key="offered"]')).not.toBeNull());
    expect(document.querySelector('[data-endpoint="failed"]')).toBeNull();
    // Only now does the program get read.
    await until(() => expect(fake.callsOf("listBounties").length).toBeGreaterThan(0));
  });

  it("a retry against a non-devnet endpoint turns devnet off, with the reason", async () => {
    const { rpc, fake } = await openUnreachable();
    rpc.unreachable = false;
    rpc.setGenesis(OTHER_GENESIS);
    await act(async () => {
      fireEvent.click(within(note() as HTMLElement).getByRole("button", { name: "Try again" }));
    });
    await until(() => expect(note()?.textContent).toContain("not devnet"));
    expect(programTraffic(fake)).toEqual([]);
  });

  it("the bounty page offers no commit, shows no banner and reads no balance or account", async () => {
    const fake = fakeWithData();
    const opened = await openDevnet(`/bounties/${BOUNTY}`, { fake, unreachable: true });
    await actAs(SOLVER);
    await until(() => expect(note()?.textContent).toContain("did not answer"));
    await settle(200);
    expect(document.querySelector("[data-funding]")).toBeNull();
    expect(opened.rpc.calls.filter((c) => c.method !== "getGenesisHash")).toEqual([]);
    expect(programTraffic(fake)).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Commit solution$/ })).toBeNull();
  });

  it("holding the answer back holds back every read too: nothing before it arrives", async () => {
    const fake = fakeWithData();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { rpc } = await openDevnet("/bounties", {
      fake,
      beforeMount: () => {
        const answer = globalThis.fetch;
        vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
          await gate;
          return answer(...args);
        });
      },
    });
    await settle(400);
    expect(programTraffic(fake)).toEqual([]);
    expect(rpc.calls).toEqual([]);
    release();
    await until(() => expect(fake.callsOf("listBounties").length).toBeGreaterThan(0));
  });
});
