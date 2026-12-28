/**
 * The account button on the simulation (spec 8 "Wallet", last sentences; 9 App
 * row, the clauses on the simulation and on width): once this tab has loaded
 * the simulated world, the button shows the account's simulated SOL beside the
 * short address, cut and never rounded to at most 4 decimals, with no warning
 * colour and no devnet read; a placeholder from the world loading and from each
 * account or network change until a read for that account succeeds; it reads
 * again after an operation, a clock move or another tab's change, and a failed
 * read changes nothing; it never loads or creates the world itself, so the
 * address shows alone until a screen or the wallet menu loads it, even when a
 * world is saved. In the header its width style is the same in every state.
 *
 * Real timers: the world's own clock and the query's 700 ms throttle run for
 * real. The devnet RPC is mocked only to show that no request is made to it.
 */

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemorySolutionStore } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { WORLD_STORAGE_KEY } from "../../src/chain/simulated/world.ts";
import { act, type Mounted, mountApp, settle, until } from "../helpers/app.tsx";
import { rememberNetwork } from "../helpers/defaultNetwork.ts";
import { DEVNET_GENESIS, installMockRpc, type MockRpc } from "../helpers/devnetRpc.ts";
import { createFakeIdb } from "../helpers/fakeIdb.ts";

const SIGNER_KEY = "sudoku-bounty:signer";
const UNFUNDED = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const WAIT = 6_000;

let rpc: MockRpc;
let extra: SimulatedGateway[] = [];

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  rememberNetwork("simulation");
  createFakeIdb().install();
  rpc = installMockRpc({ genesis: DEVNET_GENESIS });
});
afterEach(() => {
  cleanup();
  for (const gw of extra) gw.dispose();
  extra = [];
  rpc.restore();
  window.localStorage.clear();
});

/** Another tab's gateway over the same saved world. */
async function otherTab(): Promise<SimulatedGateway> {
  const gw = await createSimulatedGateway({
    persist: true,
    bots: false,
    solutionStore: createMemorySolutionStore(),
  });
  extra.push(gw);
  return gw;
}

/** Saves a world holding one demo key, as an earlier visit would, and remembers the key as the account. */
async function savedWorld() {
  const gw = await otherTab();
  const me = await gw.simulation.addDemoSigner("me");
  const lamports = (await gw.getBalances(me.address)).lamports;
  gw.dispose();
  extra = [];
  window.localStorage.setItem(
    SIGNER_KEY,
    JSON.stringify({ kind: "demo", address: me.address, network: "simulation" }),
  );
  return { address: me.address as string, lamports };
}

/** The cut the spec states, written out independently of the app's own formatter. */
function cut(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const fraction = (lamports % 1_000_000_000n).toString().padStart(9, "0").slice(0, 4);
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : `${whole}`;
}

const button = (): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>("button[aria-haspopup=dialog]")].find(
    (b) => b.getAttribute("aria-label") !== "Menu" && b.closest("dialog") === null,
  ) ?? null;
const balanceEl = () => button()?.querySelector<HTMLElement>("[data-wallet-balance]") ?? null;
const hook = () => balanceEl()?.getAttribute("data-wallet-balance") ?? null;
const shown = () => (balanceEl()?.textContent ?? "").replace(/\s+/g, " ").trim();
const widths = () =>
  (button()?.className ?? "").split(/\s+/).filter((c) => /^(min-|max-)?w-/.test(c));
const truncating = () =>
  [button(), ...(button()?.querySelectorAll<HTMLElement>("*") ?? [])]
    .flatMap((el) => (el?.getAttribute("class") ?? "").split(/\s+/))
    .filter((c) => /^(truncate|text-ellipsis|overflow-(hidden|clip)|max-w-|line-clamp-)/.test(c));
const warned = () => ({
  dot: button()?.querySelector(".bg-warning") !== null,
  text: button()?.querySelector(".text-warning") !== null,
});
const banner = () => document.querySelector("[data-funding]");

async function loadedGateway(): Promise<SimulatedGateway | null> {
  const { getLoadedGateway } = await import("../../src/features/wallet/gateway.ts");
  return getLoadedGateway() as SimulatedGateway | null;
}
async function theWorld(): Promise<SimulatedGateway> {
  const end = performance.now() + WAIT;
  for (;;) {
    const gw = await loadedGateway();
    if (gw) return gw;
    if (performance.now() > end) throw new Error("no screen loaded the world");
    await settle(30);
  }
}

/** Counts, and optionally fails, the world's balance reads. */
function watchReads(gw: SimulatedGateway) {
  const original = gw.getBalances.bind(gw);
  const state = { calls: 0, fail: false };
  gw.getBalances = (async (...args: Parameters<typeof original>) => {
    state.calls += 1;
    if (state.fail) throw new Error("the read failed");
    return original(...args);
  }) as typeof gw.getBalances;
  return state;
}

async function setSigner(signer: unknown) {
  const { setActiveSigner } = await import("../../src/features/wallet/signer.ts");
  await act(async () => setActiveSigner(signer as never));
}

async function start(path = "/bounties"): Promise<Mounted & { address: string; lamports: bigint }> {
  const saved = await savedWorld();
  vi.resetModules();
  const app = await mountApp(path);
  return { ...app, ...saved };
}

describe("the balance once this tab has loaded the world", () => {
  it("shows the account's simulated SOL beside the short address", async () => {
    const { address, lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    expect(shown()).toBe(`${cut(lamports)} SOL`);
    expect(button()?.getAttribute("data-signer")).toBe(address);
    const text = button()?.textContent ?? "";
    expect(text).toContain(address.slice(0, 4));
    expect(text).toContain(address.slice(-4));
    expect(text).not.toContain(address);
  });

  it.each([
    [999_999_999n, "cut, not rounded up, to 4 decimals"],
    [1n, "a lamport adds nothing"],
    [95_000_000n, "trailing zeros are dropped"],
  ])("cuts it the same way as on devnet: after %s lamports more, %s", async (more) => {
    const { address, lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    const gw = await theWorld();
    await act(async () => {
      await gw.simulation.airdrop(address as never, more);
    });
    const total = lamports + more;
    await until(() => expect(hook()).toBe(total.toString()), WAIT);
    expect(shown()).toBe(`${cut(total)} SOL`);
  });

  it("an account with nothing reads 0 SOL and takes no warning colour, and no banner shows", async () => {
    const { lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    await setSigner({ address: UNFUNDED, kind: "demo", label: "Demo key", network: "simulation" });
    await until(() => expect(hook()).toBe("0"), WAIT);
    expect(shown()).toBe("0 SOL");
    expect(warned()).toEqual({ dot: false, text: false });
    expect(button()?.querySelector(".bg-success")).not.toBeNull();
    await settle(200);
    expect(banner()).toBeNull();
  });

  it("never takes the warning colour, at any balance", async () => {
    const { lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    expect(warned()).toEqual({ dot: false, text: false });
  });

  it("makes no request to the devnet endpoint", async () => {
    const { lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    await settle(300);
    expect(rpc.calls).toEqual([]);
  });
});

describe("the placeholder", () => {
  it("shows from the world loading until a read succeeds, and a failed read changes nothing", async () => {
    const { address, lamports } = await start("/how");
    // Nothing has loaded the world yet: the address alone.
    expect(await loadedGateway()).toBeNull();
    expect(balanceEl()).toBeNull();
    // A screen loads it; its balance reads fail, so only the placeholder shows.
    const { loadGateway } = await import("../../src/features/wallet/gateway.ts");
    const proto = (await import("../../src/chain/simulated/simulated-gateway.ts"))
      .SimulatedGateway as unknown as { prototype: SimulatedGateway };
    const original = proto.prototype.getBalances;
    let failing = true;
    proto.prototype.getBalances = async function (this: SimulatedGateway, ...args) {
      if (failing) throw new Error("the read failed");
      return original.apply(this, args as never);
    } as typeof original;
    try {
      await act(async () => {
        await loadGateway();
      });
      await settle(300);
      expect(hook()).toBe("");
      expect(shown()).not.toMatch(/\d/);
      failing = false;
      const gw = await theWorld();
      await act(async () => {
        await gw.simulation.airdrop(address as never, 1n);
      });
      await until(() => expect(hook()).toBe((lamports + 1n).toString()), WAIT);
    } finally {
      proto.prototype.getBalances = original;
    }
  });

  it("a failed read after a balance is shown changes nothing until a read succeeds", async () => {
    const { address, lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    const gw = await theWorld();
    const reads = watchReads(gw);
    reads.fail = true;
    const before = reads.calls;
    await act(async () => {
      await gw.simulation.airdrop(address as never, 5_000_000_000n);
    });
    await until(() => expect(reads.calls).toBeGreaterThan(before), WAIT);
    await settle(200);
    expect(hook()).toBe(lamports.toString());
    reads.fail = false;
    await act(async () => {
      await gw.simulation.airdrop(address as never, 1n);
    });
    await until(() => expect(hook()).toBe((lamports + 5_000_000_001n).toString()), WAIT);
  });

  it("shows again for another account, then again after switching back", async () => {
    const { address, lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    const gw = await theWorld();
    const reads = watchReads(gw);
    const other = await gw.simulation.addDemoSigner("other");
    await act(async () => {
      await gw.simulation.airdrop(other.address, 3_000_000_000n);
    });
    const otherLamports = (await gw.getBalances(other.address)).lamports;
    reads.fail = true;
    await setSigner(other);
    await settle(300);
    expect(button()?.getAttribute("data-signer")).toBe(other.address);
    expect(hook()).toBe("");
    reads.fail = false;
    await act(async () => {
      await gw.simulation.airdrop(other.address, 1n);
    });
    await until(() => expect(hook()).toBe((otherLamports + 1n).toString()), WAIT);

    reads.fail = true;
    const mine = gw.simulation.demoSigners().find((s) => s.address === address);
    await setSigner(mine);
    await settle(300);
    expect(button()?.getAttribute("data-signer")).toBe(address);
    expect(hook()).toBe("");
    reads.fail = false;
    await act(async () => {
      await gw.simulation.airdrop(address as never, 1n);
    });
    await until(() => expect(hook()).toBe((lamports + 1n).toString()), WAIT);
  });

  it("shows again after switching the network to devnet and back, and reads nothing from devnet on the way", async () => {
    const { lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    const gw = await theWorld();
    const reads = watchReads(gw);
    const { selectNetwork } = await import("../../src/features/wallet/gateway.ts");
    await act(async () => selectNetwork("devnet"));
    await until(() => expect(button()?.textContent).toContain("Connect"), WAIT);
    expect(balanceEl()).toBeNull();
    reads.fail = true;
    await act(async () => selectNetwork("simulation"));
    await settle(500);
    // The account is back; no balance is known for it yet, whatever it held before.
    expect(button()?.getAttribute("data-signer")).toBeTruthy();
    expect(hook() === "" || hook() === null).toBe(true);
    expect(shown()).not.toMatch(/\d/);
    reads.fail = false;
    await act(async () => {
      await (await theWorld()).simulation.airdrop(
        button()?.getAttribute("data-signer") as never,
        1n,
      );
    });
    await until(() => expect(hook()).toBe((lamports + 1n).toString()), WAIT);
    // Devnet was selected for a moment with no account: nothing was read for a balance.
    expect(rpc.callsOf("getBalance")).toEqual([]);
  });
});

describe("it reads again", () => {
  it("after a simulated operation finishes in this tab", async () => {
    const { address, lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    const gw = await theWorld();
    await act(async () => {
      await gw.simulation.airdrop(address as never, 2_500_000_000n);
    });
    await until(() => expect(hook()).toBe((lamports + 2_500_000_000n).toString()), WAIT);
  });

  it("when the simulated clock moves", async () => {
    const { lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    const gw = await theWorld();
    const reads = watchReads(gw);
    await settle(1_000);
    const before = reads.calls;
    await act(async () => {
      await gw.simulation.advanceClock(60);
    });
    await until(() => expect(reads.calls).toBeGreaterThan(before), WAIT);
  });

  it("when another tab changes the account's SOL", async () => {
    const { address, lamports } = await start("/bounties");
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    const tab = await otherTab();
    await tab.simulation.airdrop(address as never, 4_000_000_000n);
    // What the browser does for the tabs that did not save.
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: WORLD_STORAGE_KEY }));
    });
    await until(() => expect(hook()).toBe((lamports + 4_000_000_000n).toString()), WAIT);
    expect(shown()).toBe(`${cut(lamports + 4_000_000_000n)} SOL`);
  });
});

describe("it never loads or creates the world itself", () => {
  it("shows the address alone with a saved world until a screen loads it", async () => {
    const { address, lamports } = await start("/how");
    await settle(500);
    expect(await loadedGateway()).toBeNull();
    expect(button()?.getAttribute("data-signer")).toBe(address);
    expect(balanceEl()).toBeNull();
    expect(button()?.textContent).not.toMatch(/SOL|balance|loading/);
    const text = button()?.textContent ?? "";
    expect(text.startsWith(address.slice(0, 4))).toBe(true);
    expect(text.endsWith(address.slice(-4))).toBe(true);
    // A screen that shows chain data loads it, and then the balance shows.
    await act(async () => {
      const { loadGateway } = await import("../../src/features/wallet/gateway.ts");
      await loadGateway();
    });
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
  });

  it("a screen that shows chain data loads it: navigating from a page with none", async () => {
    const { lamports, router } = await start("/how");
    await settle(300);
    expect(await loadedGateway()).toBeNull();
    await act(async () => {
      await router.navigate({ to: "/bounties" });
    });
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
  });

  it("the wallet menu loads it", async () => {
    const { lamports } = await start("/how");
    await settle(300);
    expect(await loadedGateway()).toBeNull();
    await act(async () => {
      fireEvent.click(button() as HTMLElement);
    });
    await until(() => expect(document.querySelector("dialog[open]")).not.toBeNull(), WAIT);
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
  });

  it("with no world saved, the button on a page with no chain data still loads nothing", async () => {
    window.localStorage.setItem(
      SIGNER_KEY,
      JSON.stringify({ kind: "demo", address: UNFUNDED, network: "simulation" }),
    );
    await mountApp("/how");
    await settle(800);
    expect(await loadedGateway()).toBeNull();
    expect(balanceEl()).toBeNull();
    expect(button()?.getAttribute("data-signer")).toBe(UNFUNDED);
  });
});

describe("its width style in the header", () => {
  it("is the same minimum width, with no fixed or maximum width, in every state, and nothing is truncated", async () => {
    const { lamports, router } = await start("/how");
    const states: string[][] = [];
    // The address alone (world not loaded).
    states.push(widths());
    expect(truncating()).toEqual([]);
    await act(async () => {
      await router.navigate({ to: "/bounties" });
    });
    await until(() => expect(hook()).not.toBeNull(), WAIT);
    // Placeholder or balance, whichever the read has reached: the style is the same.
    states.push(widths());
    await until(() => expect(hook()).toBe(lamports.toString()), WAIT);
    states.push(widths());
    expect(truncating()).toEqual([]);
    await setSigner(null);
    await settle(100);
    expect(button()?.textContent).toContain("Connect");
    states.push(widths());
    expect(states).toEqual([["min-w-36"], ["min-w-36"], ["min-w-36"], ["min-w-36"]]);
  });
});
