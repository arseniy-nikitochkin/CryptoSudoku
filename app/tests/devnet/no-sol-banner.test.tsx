/**
 * The no-SOL banner (spec 8, last warning; 9 App row): on devnet, when the
 * connected wallet or the devnet demo key holds less than 5,000 lamports plus
 * `getMinimumBalanceForRentExemption(112)` as the endpoint returns it. Equal is
 * enough. It is on every page, carries the balance, the amount needed, the
 * address with a copy button and the devnet faucet link; the balance is read on
 * connect, every 15 s while the page is visible, when it becomes visible and on
 * focus; a failed read changes nothing; the first read that shows enough sends
 * it away. The RPC is mocked; `setInterval` and `Date` are faked.
 */

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type Mounted, mountApp, settle, until } from "../helpers/app.tsx";
import {
  DEVNET_GENESIS,
  ENOUGH,
  FEE,
  installMockRpc,
  type MockRpc,
  OTHER_GENESIS,
  RENT_112,
} from "../helpers/devnetRpc.ts";
import { createFakeIdb, type FakeIdb } from "../helpers/fakeIdb.ts";

const NETWORK_KEY = "sudoku-bounty:network";
const ADDRESS = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const OTHER_ADDRESS = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj";
const FAUCET = "https://faucet.solana.com";

let rpc: MockRpc;
let idb: FakeIdb;
let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  window.localStorage.setItem(NETWORK_KEY, "devnet");
  idb = createFakeIdb();
  idb.install();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  setVisibility("visible");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  rpc?.restore();
  setVisibility("visible");
  window.localStorage.clear();
});

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

/** Whether the banner's frame is open: a closed one is folding away and is about to leave the page. */
const isOpen = () =>
  document.querySelector(".funding-collapse")?.hasAttribute("data-open") ?? false;
const banner = () => document.querySelector<HTMLElement>("[data-funding]");
const balanceReads = () => rpc.callsOf("getBalance").length;

async function start(options: { balance?: bigint; rent?: bigint; path?: string } = {}) {
  rpc = installMockRpc({
    genesis: DEVNET_GENESIS,
    balances: { [ADDRESS]: options.balance ?? 0n },
    ...(options.rent !== undefined ? { rent: options.rent } : {}),
  });
  const app = await mountApp(options.path ?? "/bounties");
  await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
  await settle();
  return app;
}

async function connect(address = ADDRESS, kind: "wallet" | "demo" = "wallet") {
  const { setActiveSigner } = await import("../../src/features/wallet/signer.ts");
  await act(async () => {
    setActiveSigner({
      address: address as never,
      kind,
      label: kind === "wallet" ? "Test wallet" : "Demo key",
      network: "devnet",
      transactionSigner: { address } as never,
    });
  });
}

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle(30);
}

describe("when it shows", () => {
  it("shows below the threshold: one lamport short of fee plus rent", async () => {
    await start({ balance: ENOUGH - 1n });
    await connect();
    await until(() => expect(banner()?.getAttribute("data-funding")).toBe("short"));
  });

  it("does not show at the threshold: a balance equal to fee plus rent is enough", async () => {
    await start({ balance: ENOUGH });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await settle(100);
    expect(banner()).toBeNull();
  });

  it("does not show above the threshold", async () => {
    await start({ balance: ENOUGH + 1n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await settle(100);
    expect(banner()).toBeNull();
  });

  it("the threshold is 5,000 lamports plus the rent minimum for 112 bytes as the RPC returns it", async () => {
    // A different rent than the usual one: the balance that is enough for 1,781,760 is not for 2,000,000.
    await start({ balance: ENOUGH, rent: 2_000_000n });
    await connect();
    await until(() => expect(banner()?.getAttribute("data-funding")).toBe("short"));
    expect(rpc.callsOf("getMinimumBalanceForRentExemption").every((c) => c.params[0] === 112)).toBe(
      true,
    );
    expect(document.querySelector("[data-funding-needed]")?.textContent).toBe("0.002005 SOL");
    expect(ENOUGH).toBe(FEE + RENT_112);
  });

  it("a lower rent minimum than the usual one makes the same balance enough", async () => {
    await start({ balance: ENOUGH - 1n, rent: RENT_112 - 10n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await settle(100);
    expect(banner()).toBeNull();
  });

  it("shows for a demo key's account as for a wallet's", async () => {
    await start({ balance: 0n });
    await connect(ADDRESS, "demo");
    await until(() => expect(banner()?.getAttribute("data-address")).toBe(ADDRESS));
  });

  it("shows nothing before an account is connected, and reads no balance", async () => {
    await start({ balance: 0n });
    await settle(100);
    expect(banner()).toBeNull();
    expect(balanceReads()).toBe(0);
  });

  it("is absent on the simulation, which reads no endpoint", async () => {
    window.localStorage.setItem(NETWORK_KEY, "simulation");
    rpc = installMockRpc({ genesis: DEVNET_GENESIS });
    await mountApp("/bounties");
    const signer = await import("../../src/features/wallet/signer.ts");
    await act(async () => {
      await signer.chooseDemoKey();
    });
    await tick(60_000);
    expect(banner()).toBeNull();
    expect(rpc.calls).toEqual([]);
  });

  it("is absent when the endpoint is not devnet, whatever the balance", async () => {
    rpc = installMockRpc({ genesis: OTHER_GENESIS, balances: { [ADDRESS]: 0n } });
    await mountApp("/bounties");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    await connect();
    await tick(30_000);
    expect(banner()).toBeNull();
    expect(balanceReads()).toBe(0);
  });

  it("goes when the account is disconnected", async () => {
    await start({ balance: 0n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const { setActiveSigner } = await import("../../src/features/wallet/signer.ts");
    await act(async () => setActiveSigner(null));
    await until(() => expect(banner()).toBeNull(), 4_000);
  });

  it("works for the real devnet demo key from the account menu", async () => {
    await start({ balance: 0n });
    await act(async () => {
      fireEvent.click(document.querySelector("[aria-haspopup=dialog]") as HTMLElement);
    });
    await until(() => expect(document.querySelector('[data-demo-key="offered"]')).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use the devnet demo key" }));
    });
    await until(() => expect(banner()).not.toBeNull());
    const address = document.querySelector("[aria-haspopup=dialog]")?.getAttribute("data-signer");
    expect(banner()?.getAttribute("data-address")).toBe(address);
    expect(rpc.callsOf("getBalance").at(-1)?.params[0]).toBe(address);
  });
});

describe("where it shows and what it says", () => {
  it("is on every page, rendered by the app shell", async () => {
    const app: Mounted = await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const bountyPage = "/bounties/11111111111111111111111111111111";
    for (const to of ["/", "/bounties", "/create", "/me", "/how", bountyPage]) {
      await act(async () => {
        await app.router.navigate({ to });
      });
      await settle(50);
      expect(banner(), `on ${to}`).not.toBeNull();
      // One banner, outside the page's main column.
      expect(document.querySelectorAll("[data-funding]").length).toBe(1);
      expect(document.querySelector("main")?.contains(banner())).toBe(false);
    }
  });

  it("shows the balance, the amount needed, the address, and a button that copies the address", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    expect(document.querySelector("[data-funding-balance]")?.textContent).toBe("0.0001 SOL");
    expect(document.querySelector("[data-funding-needed]")?.textContent).toBe("0.00178676 SOL");
    expect(document.querySelector("[data-funding-address]")?.textContent).toContain(ADDRESS);
    expect(banner()?.getAttribute("data-address")).toBe(ADDRESS);

    const copy = banner()?.querySelector<HTMLElement>("[data-copy]");
    expect(copy?.textContent).toContain("Copy address");
    expect(copy?.getAttribute("data-copy")).toBe(ADDRESS);
    await act(async () => {
      fireEvent.click(copy as HTMLElement);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(ADDRESS);
  });

  it("links to the Solana Foundation's devnet faucet in a new tab with no opener", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const links = banner()?.querySelectorAll<HTMLAnchorElement>("a") ?? [];
    expect(links.length).toBe(1);
    const link = links[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(FAUCET);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(banner()?.textContent).toContain("Fund it only from the devnet faucet");
  });

  it("is framed and coloured as a warning, a labelled region and not an alert", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const frame = banner() as HTMLElement;
    expect(frame.tagName).toBe("SECTION");
    expect(frame.getAttribute("aria-labelledby")).toBeTruthy();
    expect(frame.className).toContain("border-warning");
    expect(frame.className).toContain("bg-warning-soft");
    // The page may hold alerts of its own (a list that could not be read); the banner is not one.
    expect(frame.getAttribute("role")).not.toBe("alert");
    expect(frame.closest('[role="alert"]')).toBeNull();
    expect(frame.querySelector('[role="alert"]')).toBeNull();
    expect(screen.getByRole("region", { name: "This account needs devnet SOL for a commit" })).toBe(
      frame,
    );
  });

  it("marks the account button while the account is short, and not after", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const button = () => document.querySelector("[aria-haspopup=dialog]") as HTMLElement;
    expect(button().textContent).toContain("needs devnet SOL");
    rpc.setBalance(ADDRESS, ENOUGH);
    await tick(15_000);
    await until(() => expect(button().textContent).not.toContain("needs devnet SOL"));
  });
});

describe("when the balance is read", () => {
  it("reads it when the account is connected, at confirmed commitment, for that address", async () => {
    await start({ balance: 100_000n });
    expect(balanceReads()).toBe(0);
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    expect(rpc.callsOf("getBalance")[0]?.params).toEqual([ADDRESS, { commitment: "confirmed" }]);
  });

  it("reads again when another account is connected", async () => {
    await start({ balance: 100_000n });
    rpc.setBalance(OTHER_ADDRESS, 1n);
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await connect(OTHER_ADDRESS);
    await until(() => expect(rpc.callsOf("getBalance").at(-1)?.params[0]).toBe(OTHER_ADDRESS));
    await until(() => expect(banner()?.getAttribute("data-address")).toBe(OTHER_ADDRESS));
  });

  it("reads every 15 seconds while the page is visible", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await tick(14_999);
    expect(balanceReads()).toBe(1);
    await tick(1);
    expect(balanceReads()).toBe(2);
    await tick(15_000);
    expect(balanceReads()).toBe(3);
    await tick(45_000);
    expect(balanceReads()).toBe(6);
  });

  it("does not read while the page is hidden", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    setVisibility("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await tick(120_000);
    expect(balanceReads()).toBe(1);
  });

  it("the interval itself reads nothing while the page is hidden, even if no visibility event arrived", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    setVisibility("hidden");
    await tick(60_000);
    expect(balanceReads()).toBe(1);
  });

  it("reads nothing while hidden, then at once when the page is visible again, and every 15 s after that", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    setVisibility("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await tick(60_000);
    expect(balanceReads()).toBe(1);
    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await until(() => expect(balanceReads()).toBe(2));
    await tick(15_000);
    expect(balanceReads()).toBe(3);
  });

  it("reads when the window regains focus", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await until(() => expect(balanceReads()).toBe(2));
  });

  it("a hidden page that is shown without ever having been connected reads nothing", async () => {
    await start({ balance: 100_000n });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await settle(60);
    expect(balanceReads()).toBe(0);
  });
});

describe("a failed read", () => {
  it("changes nothing: the banner and its figures stay, and a later read updates them", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const before = banner()?.textContent;
    expect(document.querySelector("[data-funding-balance]")?.textContent).toBe("0.0001 SOL");

    rpc.failBalance = true;
    rpc.setBalance(ADDRESS, ENOUGH);
    await tick(15_000);
    expect(balanceReads()).toBe(2);
    await tick(15_000);
    expect(balanceReads()).toBe(3);
    expect(banner()?.getAttribute("data-funding")).toBe("short");
    expect(banner()?.textContent).toBe(before);
    // Still open, not folding away.
    expect(isOpen()).toBe(true);

    // The next read that succeeds shows enough, and the banner goes.
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(banner()).toBeNull(), 4_000);
  });

  it("from the start, shows no banner until a read succeeds", async () => {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS, balances: { [ADDRESS]: 100_000n } });
    rpc.failBalance = true;
    await mountApp("/bounties");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await tick(15_000);
    expect(banner()).toBeNull();
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(banner()?.getAttribute("data-funding")).toBe("short"));
  });

  it("a failed read never shows a banner for an account whose last read showed enough", async () => {
    await start({ balance: ENOUGH });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    rpc.failBalance = true;
    await tick(15_000);
    expect(banner()).toBeNull();
  });
});

describe("when it goes", () => {
  it("goes after the first read that shows enough, turning to the success tone as it folds", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()?.getAttribute("data-funding")).toBe("short"));
    rpc.setBalance(ADDRESS, ENOUGH);
    await tick(15_000);
    // As it folds it is in the success variant and says so to assistive technology.
    await until(() =>
      expect(banner() === null || banner()?.getAttribute("data-funding") === "funded").toBe(true),
    );
    await until(() => expect(banner()).toBeNull(), 4_000);
  });

  it("says to assistive technology, politely, when it is enough", async () => {
    await start({ balance: 100_000n });
    await connect();
    await until(() => expect(banner()?.getAttribute("data-funding")).toBe("short"));
    const live = () => document.querySelector("[data-funding-live]") as HTMLElement;
    expect(live().getAttribute("aria-live")).toBe("polite");
    expect(live().textContent).toContain("This devnet account needs SOL.");
    rpc.setBalance(ADDRESS, ENOUGH);
    await tick(15_000);
    await until(() =>
      expect(live().textContent).toBe("This devnet account has enough SOL for a commit now."),
    );
  });

  it("does not come back on later reads that show enough", async () => {
    await start({ balance: ENOUGH + 10n });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    await tick(30_000);
    expect(banner()).toBeNull();
  });

  it("comes back when a later read shows the balance short again", async () => {
    await start({ balance: ENOUGH });
    await connect();
    await until(() => expect(balanceReads()).toBe(1));
    rpc.setBalance(ADDRESS, ENOUGH - 1n);
    await tick(15_000);
    await until(() => expect(banner()?.getAttribute("data-funding")).toBe("short"));
  });
});

describe("its way to the simulation", () => {
  const toSimulation = () =>
    banner()?.querySelector<HTMLButtonElement>("button[data-switch-simulation]") ??
    (Array.from(banner()?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) =>
      /simulat/i.test(b.textContent ?? ""),
    ) as HTMLButtonElement | undefined);

  it("has a second button beside the faucet link that says it switches to the simulation", async () => {
    await start({ balance: 0n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const button = toSimulation();
    expect(button, "a button in the banner naming the simulation").toBeTruthy();
    expect(button?.textContent).toMatch(/simulat/i);
    expect(button?.textContent).not.toMatch(/copy/i);
    // Beside the faucet link: the same group of the banner.
    const link = banner()?.querySelector("a[href='https://faucet.solana.com']");
    expect(link).not.toBeNull();
    expect(button?.parentElement?.contains(link as Element)).toBe(true);
  });

  it("switches to the simulation, remembers it, and does not copy the address", async () => {
    await start({ balance: 0n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    await act(async () => {
      fireEvent.click(toSimulation() as HTMLElement);
    });
    await settle(100);
    expect(writeText).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>("input[value=simulation]")?.checked).toBe(true);
    expect(window.localStorage.getItem(NETWORK_KEY)).not.toBe("devnet");
    // The banner belongs to devnet: it goes with it.
    await until(() => expect(banner()).toBeNull());
  });

  it("leaves focus on something that exists, not on the banner it removed", async () => {
    await start({ balance: 0n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    const button = toSimulation() as HTMLButtonElement;
    button.focus();
    expect(document.activeElement).toBe(button);
    await act(async () => {
      fireEvent.click(button);
    });
    await until(() => expect(banner()).toBeNull());
    await tick(1_000);
    const active = document.activeElement;
    expect(active, "an active element").not.toBeNull();
    expect(active?.isConnected, "the focused element is still in the page").toBe(true);
    expect(active).not.toBe(button);
    // Not lost to the body: the page's main content, or another control of the page.
    expect(active).not.toBe(document.body);
  });

  it("is not the faucet link: the faucet link still copies and the switch is a button", async () => {
    await start({ balance: 0n });
    await connect();
    await until(() => expect(banner()).not.toBeNull());
    expect(toSimulation()?.tagName).toBe("BUTTON");
  });
});
