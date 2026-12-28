/**
 * Choosing the network (spec 8 "Network", "Devnet"): a first visit opens the
 * simulation and shows no devnet text; devnet can be chosen in the header and
 * is remembered across a reload; every devnet screen says that SOL and tokens
 * have no value; the way back to the simulation forgets the devnet choice; and
 * what the app asks of the endpoint itself is only the genesis hash, the
 * rent-exempt minimum for a Submission's 112 bytes, the clock and a balance.
 * The RPC is mocked and records every request; the devnet gateway is a fake.
 */

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp, settle, until } from "../helpers/app.tsx";
import { DEFAULT_NETWORK, OTHER_THAN_DEFAULT, rememberNetwork } from "../helpers/defaultNetwork.ts";
import { actAs, NETWORK_KEY, openDevnet, teardownDevnet } from "../helpers/devnetApp.tsx";
import {
  DEVNET_GENESIS,
  installMockRpc,
  type MockRpc,
  OTHER_GENESIS,
} from "../helpers/devnetRpc.ts";
import {
  BOUNTY,
  createFakeDevnet,
  type FakeDevnet,
  makeBounty,
  makeSolverStatus,
  SOLVER,
} from "../helpers/fakeDevnet.ts";
import { createFakeIdb } from "../helpers/fakeIdb.ts";

afterEach(teardownDevnet);

const radio = (value: string): HTMLInputElement => {
  const found = document.querySelector<HTMLInputElement>(`input[value=${value}]`);
  if (!found) throw new Error(`no ${value} radio`);
  return found;
};
const note = () => document.querySelector<HTMLElement>("[data-network-note]");

describe("a first visit", () => {
  let rpc: MockRpc;
  let fake: FakeDevnet;
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
    createFakeIdb().install();
    rpc = installMockRpc({ genesis: DEVNET_GENESIS });
    fake = createFakeDevnet();
    vi.doMock("../../src/chain/devnet/devnet-gateway.ts", () => ({
      createDevnetGateway: () => fake,
    }));
  });
  afterEach(() => {
    cleanup();
    rpc.restore();
    vi.doUnmock("../../src/chain/devnet/devnet-gateway.ts");
    window.localStorage.clear();
  });

  it("opens devnet, with devnet chosen in the header", async () => {
    await mountApp("/bounties");
    expect(DEFAULT_NETWORK, "spec 8: a first visit opens devnet").toBe("devnet");
    expect(radio(DEFAULT_NETWORK).checked).toBe(true);
    expect(radio(OTHER_THAN_DEFAULT).checked).toBe(false);
    await until(() => expect(note()?.getAttribute("data-network-note")).toBe("Devnet"));
    await until(() => expect(fake.callsOf("listBounties").length).toBeGreaterThan(0));
  });

  it("starts neither the simulation's world nor its bots for a visitor on devnet", async () => {
    await mountApp("/bounties");
    await until(() => expect(fake.callsOf("listBounties").length).toBeGreaterThan(0));
    await settle(1_500);
    const keys = Object.keys(window.localStorage).filter((k) => k.startsWith("sudoku-bounty/sim"));
    expect(keys, "no simulated world saved").toEqual([]);
    const { getLoadedGateway } = await import("../../src/features/wallet/gateway.ts");
    const loaded = getLoadedGateway();
    expect(loaded === null || loaded.network === "devnet").toBe(true);
  });

  it("an unknown remembered value gives the default network, not a crash", async () => {
    window.localStorage.setItem(NETWORK_KEY, "bogus");
    await mountApp("/bounties");
    expect(radio(DEFAULT_NETWORK).checked).toBe(true);
  });

  it("a browser that refuses storage opens the default network", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    try {
      await mountApp("/bounties");
      expect(radio(DEFAULT_NETWORK).checked).toBe(true);
    } finally {
      getItem.mockRestore();
    }
  });

  it("a remembered simulation is opened, and it shows no devnet text on any screen, nothing asked of the endpoint or the devnet gateway", async () => {
    rememberNetwork("simulation");
    const app = await mountApp("/bounties");
    expect(radio("simulation").checked).toBe(true);
    expect(note()?.getAttribute("data-network-note")).toBe("Simulated chain");
    expect(note()?.textContent).toContain("Nothing is sent to a network.");
    for (const to of ["/bounties", "/create", "/me", "/"]) {
      await act(async () => {
        await app.router.navigate({ to });
      });
      await settle(250);
      // The switch itself names devnet, as the way to choose it.
      const clone = document.body.cloneNode(true) as HTMLElement;
      for (const el of clone.querySelectorAll('[role="radiogroup"]')) el.remove();
      const said = clone.textContent ?? "";
      expect(said, `${to} on the simulation`).not.toMatch(/devnet|faucet|genesis|RPC endpoint/i);
    }
    expect(rpc.calls).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it("an empty devnet list says no bounty is open and offers creating one and the simulation", async () => {
    fake.on("listBounties", async () => []);
    await mountApp("/bounties");
    await until(() => expect(document.querySelector('[data-empty="bounties"]')).not.toBeNull());
    const empty = document.querySelector<HTMLElement>('[data-empty="bounties"]') as HTMLElement;
    expect(empty.textContent).toMatch(/no bounty/i);
    expect(empty.textContent).toMatch(/open|taking commits/i);
    const create = [...empty.querySelectorAll("a")].find(
      (a) => a.getAttribute("href") === "/create",
    );
    expect(create, "a way to create a bounty").toBeTruthy();
    const simulation = [...empty.querySelectorAll<HTMLElement>("a, button")].find((el) =>
      /simulat/i.test(el.textContent ?? ""),
    );
    expect(simulation, "a way to the simulation").toBeTruthy();
    await act(async () => {
      fireEvent.click(simulation as HTMLElement);
    });
    await until(() => expect(radio("simulation").checked).toBe(true));
  });
});

describe("choosing devnet", () => {
  it("can be chosen in the header, is remembered across a reload, and the screens then read it", async () => {
    const fake = createFakeDevnet();
    fake.on("listBounties", async () => [makeBounty()]);
    await openDevnet("/bounties", { fake, remember: "simulation" });
    expect(radio("simulation").checked).toBe(true);
    await act(async () => {
      fireEvent.click(radio("devnet"));
    });
    expect(window.localStorage.getItem(NETWORK_KEY)).toBe("devnet");
    await until(() => expect(document.querySelector("[data-count='1']")).not.toBeNull());
    expect(fake.callsOf("listBounties").length).toBeGreaterThan(0);
    cleanup();

    // A reload: fresh modules, the same localStorage, a fresh gateway behind it.
    const again = createFakeDevnet();
    again.on("listBounties", async () => [makeBounty()]);
    vi.doMock("../../src/chain/devnet/devnet-gateway.ts", () => ({
      createDevnetGateway: () => again,
    }));
    await mountApp("/bounties");
    await until(() => expect(radio("devnet").checked).toBe(true));
    expect(radio("simulation").checked).toBe(false);
    expect(note()?.getAttribute("data-network-note")).toBe("Devnet");
    await until(() => expect(again.callsOf("listBounties").length).toBeGreaterThan(0));
  });

  it("a reload after going back to the simulation opens the simulation: that choice is remembered too", async () => {
    await openDevnet("/bounties");
    await until(() => expect(radio("devnet").checked).toBe(true));
    await act(async () => {
      fireEvent.click(radio("simulation"));
    });
    // Remembered like devnet, not forgotten: a visitor who chose it is told apart from a new one.
    expect(window.localStorage.getItem(NETWORK_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(NETWORK_KEY)).not.toBe("devnet");
    cleanup();
    await mountApp("/bounties");
    expect(radio("simulation").checked).toBe(true);
    expect(note()?.getAttribute("data-network-note")).toBe("Simulated chain");
  });

  it("the way back from a list on a non-devnet endpoint switches to the simulation and forgets devnet", async () => {
    await openDevnet("/bounties", { rpc: { genesis: OTHER_GENESIS } });
    await until(() =>
      expect(document.querySelector('[data-empty="bounties-endpoint"]')).not.toBeNull(),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Switch to the simulated chain" }));
    });
    await until(() =>
      expect(document.querySelector('[data-empty="bounties-endpoint"]')).toBeNull(),
    );
    expect(radio("simulation").checked).toBe(true);
    expect(window.localStorage.getItem(NETWORK_KEY)).not.toBe("devnet");
  });
});

describe("the network switch", () => {
  it("offers devnet first and the simulation second, in the header and in the mobile menu", async () => {
    await mountApp("/bounties");
    const header = document.querySelector("header");
    const inHeader = [
      ...(header
        ?.querySelector('[role="radiogroup"][aria-label="Network"]')
        ?.querySelectorAll<HTMLInputElement>("input[type=radio]") ?? []),
    ];
    expect(inHeader.map((r) => r.value)).toEqual(["devnet", "simulation"]);

    // The mobile menu opens from its button and holds a switch of its own.
    const open = screen.getByRole("button", { name: /menu/i });
    await act(async () => {
      fireEvent.click(open);
    });
    await settle(100);
    const groups = [...document.querySelectorAll('[role="radiogroup"][aria-label="Network"]')];
    expect(groups.length).toBeGreaterThanOrEqual(1);
    for (const group of groups) {
      const values = [...group.querySelectorAll<HTMLInputElement>("input[type=radio]")].map(
        (r) => r.value,
      );
      expect(values).toEqual(["devnet", "simulation"]);
    }
  });

  it("remembers the network chosen, either one, across a reload", async () => {
    for (const [choice, other] of [
      ["devnet", "simulation"],
      ["simulation", "devnet"],
    ] as const) {
      const fake = createFakeDevnet();
      await openDevnet("/bounties", { fake, selectDevnet: false });
      // Choose the other one first, so that the choice is a change whatever the default is.
      await act(async () => {
        fireEvent.click(radio(other));
      });
      await act(async () => {
        fireEvent.click(radio(choice));
      });
      expect(radio(choice).checked).toBe(true);
      cleanup();
      vi.doMock("../../src/chain/devnet/devnet-gateway.ts", () => ({
        createDevnetGateway: () => createFakeDevnet(),
      }));
      await mountApp("/bounties");
      await until(() => expect(radio(choice).checked).toBe(true));
      expect(radio(other).checked, `${choice} remembered`).toBe(false);
      cleanup();
      window.localStorage.clear();
    }
  });
});

describe("every devnet screen says that SOL and tokens have no value", () => {
  const SCREENS = [
    "/",
    "/bounties",
    `/bounties/${BOUNTY}`,
    "/create",
    "/me",
    "/me?tab=submissions",
    "/how",
    "/lab",
  ] as const;

  it.each(SCREENS)(
    "in the note on %s, once the endpoint is confirmed as devnet's",
    async (path) => {
      const fake = createFakeDevnet();
      fake.on("getBounty", async () => makeBounty());
      fake.on("getSolverStatus", async () => makeSolverStatus());
      await openDevnet(path, { fake });
      await until(() => expect(note()?.getAttribute("data-network-note")).toBe("Devnet"), 90_000);
      await until(
        () => expect(note()?.textContent).toMatch(/SOL and tokens have no value/i),
        15_000,
      );
    },
    120_000,
  );

  it("while the endpoint is being checked, too", async () => {
    await openDevnet("/bounties", {
      beforeMount: () => {
        vi.stubGlobal("fetch", () => new Promise(() => {}));
      },
    });
    await until(() =>
      expect(note()?.textContent).toMatch(/Checking that the RPC endpoint is devnet/),
    );
    expect(note()?.textContent).toMatch(/no value/i);
    expect(note()?.textContent).not.toMatch(/Solana's test network/);
  });

  it("and on the page as a whole when the endpoint is not devnet's, or did not answer", async () => {
    await openDevnet("/bounties", { rpc: { genesis: OTHER_GENESIS } });
    await until(() => expect(note()?.textContent).toContain("not devnet"));
    expect(document.body.textContent).toMatch(/no value/i);
    expect(note()?.textContent).not.toMatch(/Solana's test network/);
    teardownDevnet();
    await openDevnet("/bounties", { unreachable: true });
    await until(() => expect(note()?.textContent).toContain("did not answer"));
    expect(document.body.textContent).toMatch(/no value/i);
  });

  it("the account menu says it too", async () => {
    await openDevnet("/bounties");
    await until(() => expect(note()?.textContent).toMatch(/Solana's test network/));
    await act(async () => {
      fireEvent.click(document.querySelector<HTMLElement>("[aria-haspopup=dialog]") as HTMLElement);
    });
    await until(() => expect(document.querySelector("dialog")).not.toBeNull());
    expect(document.querySelector("dialog")?.textContent).toMatch(/no value/i);
  });
});

describe("what the app asks of the endpoint itself", () => {
  it("is the genesis hash, the rent minimum for 112 bytes and a balance, and never a transaction", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    const { rpc } = await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(rpc.methods()).toContain("getMinimumBalanceForRentExemption"));
    await settle(300);
    const allowed = new Set([
      "getGenesisHash",
      "getAccountInfo",
      "getMinimumBalanceForRentExemption",
      "getBalance",
    ]);
    for (const method of rpc.methods()) expect(allowed.has(method), method).toBe(true);
    for (const method of [
      "sendTransaction",
      "simulateTransaction",
      "requestAirdrop",
      "getProgramAccounts",
    ])
      expect(rpc.methods()).not.toContain(method);
    for (const call of rpc.callsOf("getMinimumBalanceForRentExemption"))
      expect(call.params[0]).toBe(112);
    for (const call of rpc.callsOf("getAccountInfo"))
      expect(call.params[0]).toBe("SysvarC1ock11111111111111111111111111111111");
    for (const call of rpc.callsOf("getBalance")) expect(call.params[0]).toBe(SOLVER);
    expect(new Set(rpc.calls.map((c) => c.url))).toEqual(
      new Set(["https://api.devnet.solana.com/"]),
    );
    expect(fake.callsOf("commit")).toEqual([]);
  });
});
