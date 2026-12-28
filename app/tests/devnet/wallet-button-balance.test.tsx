/**
 * The header's account button shows the devnet SOL balance (spec 8 "Wallet",
 * last sentences, and the genesis-hash gate; 8 "Warnings the app shows", last
 * bullet; 9 App row, the cases after "that on devnet, once the genesis hash is
 * devnet's, the account button shows the balance"). It shows the balance from
 * the no-SOL warning's reads and reads nothing itself, cut and never rounded to
 * at most 4 decimals in SOL, a placeholder until a read for that account
 * succeeds (also after switching to another account and back), the warning
 * colour only while the warning shows for that account, a width that differs
 * only on devnet with an account, and no balance anywhere else. The RPC is
 * mocked; `setInterval`, `clearInterval` and `Date` are faked.
 *
 * Hooks: `data-signer` on the button, `data-wallet-balance` on the balance (the
 * lamports as a string once known, empty on the placeholder). happy-dom does
 * no layout, so the width is asserted as the width class.
 */

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp, settle, until } from "../helpers/app.tsx";
import {
  DEVNET_GENESIS,
  ENOUGH,
  installMockRpc,
  type MockRpc,
  OTHER_GENESIS,
} from "../helpers/devnetRpc.ts";
import { createFakeIdb } from "../helpers/fakeIdb.ts";

const NETWORK_KEY = "sudoku-bounty:network";
const A = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const B = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj";
const DEVNET_SIGNER_KEY = "sudoku-bounty:signer:devnet";

let rpc: MockRpc;

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  window.localStorage.setItem(NETWORK_KEY, "devnet");
  createFakeIdb().install();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  setVisibility("visible");
});
afterEach(() => {
  cleanup();
  vi.doUnmock("../../src/layout/WalletButton.tsx");
  vi.useRealTimers();
  rpc?.restore();
  setVisibility("visible");
  window.localStorage.clear();
});

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

/** The button in the header bar, not the one in the mobile menu (a dialog) and not the menu's own button. */
function headerButton(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>("button[aria-haspopup=dialog]")];
  return (
    all.find((b) => b.getAttribute("aria-label") !== "Menu" && b.closest("dialog") === null) ?? null
  );
}
/** The same button rendered full width inside the mobile menu. */
function menuButton(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>("button[aria-haspopup=dialog]")];
  return (
    all.find((b) => b.getAttribute("aria-label") !== "Menu" && b.closest("dialog") !== null) ?? null
  );
}
const balanceEl = (button: HTMLElement | null = headerButton()) =>
  button?.querySelector<HTMLElement>("[data-wallet-balance]") ?? null;
/** What the balance's hook says: the lamports, "" on the placeholder, null when there is none. */
const hook = (button: HTMLElement | null = headerButton()) =>
  balanceEl(button)?.getAttribute("data-wallet-balance") ?? null;
const shown = (button: HTMLElement | null = headerButton()) =>
  (balanceEl(button)?.textContent ?? "").replace(/\s+/g, " ").trim();
const widths = (button: HTMLElement | null = headerButton()) =>
  (button?.className ?? "").split(/\s+/).filter((c) => /^(min-|max-)?w-/.test(c));
/** Classes in the header button that cut or hide an overflow: the spec says nothing is truncated to fit. */
const truncating = (button: HTMLElement | null = headerButton()) =>
  [button, ...(button?.querySelectorAll<HTMLElement>("*") ?? [])]
    .flatMap((el) => (el?.getAttribute("class") ?? "").split(/\s+/))
    .filter((c) => /^(truncate|text-ellipsis|overflow-(hidden|clip)|max-w-|line-clamp-)/.test(c));
const reads = () => rpc.callsOf("getBalance").length;
const banner = () => document.querySelector<HTMLElement>("[data-funding]");
/** Whether the banner's frame is open: a closed one is folding away and is about to leave the page. */
const bannerOpen = () =>
  document.querySelector(".funding-collapse")?.hasAttribute("data-open") ?? false;
const warned = (button: HTMLElement | null = headerButton()) => ({
  dot: button?.querySelector(".bg-warning") !== null,
  text: button?.querySelector(".text-warning") !== null,
});

async function start(options: { balances?: Record<string, bigint>; rent?: bigint } = {}) {
  rpc = installMockRpc({
    genesis: DEVNET_GENESIS,
    balances: options.balances ?? { [A]: ENOUGH + 1_000_000n },
    ...(options.rent !== undefined ? { rent: options.rent } : {}),
  });
  await mountApp("/bounties");
  await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
  await settle();
}

async function connect(address = A, kind: "wallet" | "demo" = "wallet") {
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

async function focus() {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settle(30);
}

async function changeVisibility(state: "visible" | "hidden") {
  setVisibility(state);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await settle(30);
}

async function openMobileMenu() {
  await act(async () => {
    fireEvent.click(document.querySelector('button[aria-label="Menu"]') as HTMLElement);
  });
  await until(() => expect(menuButton()).not.toBeNull());
}

describe("the balance, once an account is chosen on devnet", () => {
  it("shows the lamports of the connected wallet's account, in SOL, beside the short address", async () => {
    await start({ balances: { [A]: 1_234_500_000n } });
    await connect();
    await until(() => expect(hook()).toBe("1234500000"));
    expect(shown()).toMatch(/^1\.2345 ?SOL$/);
    expect(headerButton()?.getAttribute("data-signer")).toBe(A);
    // The short address: its first and last four characters.
    const text = headerButton()?.textContent ?? "";
    expect(text).toContain(A.slice(0, 4));
    expect(text).toContain(A.slice(-4));
    expect(text).not.toContain(A);
  });

  it("shows it for the devnet demo key as for a wallet", async () => {
    await start({ balances: {} });
    const { chooseDemoKey } = await import("../../src/features/wallet/signer.ts");
    let address = "";
    await act(async () => {
      address = (await chooseDemoKey()).address;
    });
    rpc.setBalance(address, 42_000_000n);
    await tick(15_000);
    await until(() => expect(hook()).toBe("42000000"));
    expect(shown()).toMatch(/^0\.042 ?SOL$/);
    expect(headerButton()?.getAttribute("data-signer")).toBe(address);
    expect(widths()).toEqual(["min-w-36"]);
  });

  it("reads at confirmed commitment, for the account, when it is connected", async () => {
    await start();
    expect(reads()).toBe(0);
    await connect();
    await until(() => expect(reads()).toBe(1));
    expect(rpc.callsOf("getBalance")[0]?.params).toEqual([A, { commitment: "confirmed" }]);
  });

  it("follows the reads: every 15 s while visible, on visibility and on focus", async () => {
    await start({ balances: { [A]: 1_000_000_000n } });
    await connect();
    await until(() => expect(hook()).toBe("1000000000"));
    rpc.setBalance(A, 2_000_000_000n);
    await tick(14_999);
    expect(hook()).toBe("1000000000");
    await tick(1);
    await until(() => expect(hook()).toBe("2000000000"));
    expect(reads()).toBe(2);

    rpc.setBalance(A, 3_000_000_000n);
    await focus();
    await until(() => expect(hook()).toBe("3000000000"));

    await changeVisibility("hidden");
    rpc.setBalance(A, 4_000_000_000n);
    await tick(60_000);
    expect(hook()).toBe("3000000000");
    await changeVisibility("visible");
    await until(() => expect(hook()).toBe("4000000000"));
  });

  it("a failed read changes nothing: the balance stays until a read succeeds", async () => {
    await start({ balances: { [A]: 1_000_000_000n } });
    await connect();
    await until(() => expect(hook()).toBe("1000000000"));
    rpc.failBalance = true;
    rpc.setBalance(A, 5_000_000_000n);
    await tick(15_000);
    await tick(15_000);
    expect(reads()).toBeGreaterThanOrEqual(3);
    expect(hook()).toBe("1000000000");
    expect(shown()).toMatch(/^1 ?SOL$/);
    expect(balanceEl()?.tagName).toBeDefined();
    expect(widths()).toEqual(["min-w-36"]);
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(hook()).toBe("5000000000"));
  });
});

describe("cut, never rounded, to at most 4 decimals, trailing zeros dropped", () => {
  it.each([
    [1_999_999_999n, "1.9999"],
    [1_234_599_999n, "1.2345"],
    [1_000_000_000n, "1"],
    [100_000_000n, "0.1"],
    [120_000_000n, "0.12"],
    [1_000_100_000n, "1.0001"],
    [1_000_099_999n, "1"],
    [123_456n, "0.0001"],
    [99_999n, "0"],
    [0n, "0"],
    [12_345_678_901_234n, "12,345.6789"],
  ])("%s lamports reads %s SOL", async (lamports, text) => {
    await start({ balances: { [A]: lamports } });
    await connect();
    await until(() => expect(hook()).toBe(lamports.toString()));
    // The thousands separator, if the app groups digits, is not part of the rule.
    expect(shown().replace(/,/g, "")).toBe(`${text.replace(/,/g, "")} SOL`);
  });

  it("never reads as enough: a balance a lamport short of a commit is not shown as the amount needed", async () => {
    await start({ balances: { [A]: ENOUGH - 1n } });
    await connect();
    await until(() => expect(hook()).toBe((ENOUGH - 1n).toString()));
    // 1,786,759 lamports is 0.001786759 SOL: cut to 0.0017, not rounded to 0.0018.
    expect(shown()).toBe("0.0017 SOL");
  });
});

describe("the placeholder", () => {
  it("shows from the moment the account is connected until a read for it succeeds", async () => {
    await start();
    rpc.failBalance = true;
    await connect();
    await until(() => expect(rpc.callsOf("getBalance").length).toBeGreaterThan(0));
    await settle(60);
    expect(hook()).toBe("");
    expect(shown()).not.toMatch(/\d/);
    expect(widths()).toEqual(["min-w-36"]);
    // Failed reads keep it.
    await tick(15_000);
    await tick(15_000);
    expect(hook()).toBe("");
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(hook()).toBe((ENOUGH + 1_000_000n).toString()));
  });

  it("shows again for another account, not the earlier one's balance", async () => {
    await start({ balances: { [A]: 1_000_000_000n, [B]: 2_000_000_000n } });
    await connect(A);
    await until(() => expect(hook()).toBe("1000000000"));
    rpc.failBalance = true;
    await connect(B);
    await settle(60);
    expect(hook()).toBe("");
    expect(headerButton()?.getAttribute("data-signer")).toBe(B);
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(hook()).toBe("2000000000"));
  });

  it("never pairs one account's balance with another's address, at any render in between", async () => {
    await start({ balances: { [A]: 1_000_000_000n, [B]: 2_000_000_000n } });
    await connect(A);
    await until(() => expect(hook()).toBe("1000000000"));
    const pairs: string[] = [];
    const record = () => {
      const button = headerButton();
      const balance = hook(button);
      if (balance) pairs.push(`${button?.getAttribute("data-signer")}:${balance}`);
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    await connect(B);
    await until(() => expect(hook()).toBe("2000000000"));
    await connect(A);
    await until(() => expect(hook()).toBe("1000000000"));
    observer.disconnect();
    expect(pairs.length).toBeGreaterThan(0);
    for (const pair of pairs) {
      expect([`${A}:1000000000`, `${B}:2000000000`]).toContain(pair);
    }
  });

  it("shows again after switching to another account and back", async () => {
    await start({ balances: { [A]: 1_000_000_000n, [B]: 2_000_000_000n } });
    await connect(A);
    await until(() => expect(hook()).toBe("1000000000"));
    await connect(B);
    await until(() => expect(hook()).toBe("2000000000"));
    rpc.failBalance = true;
    await connect(A);
    await settle(60);
    // A's old balance is not shown while no read for A has succeeded since it came back.
    expect(hook()).toBe("");
    expect(headerButton()?.getAttribute("data-signer")).toBe(A);
    await tick(15_000);
    expect(hook()).toBe("");
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(hook()).toBe("1000000000"));
  });

  it("shows again when the account is disconnected and connected again", async () => {
    await start({ balances: { [A]: 1_000_000_000n } });
    await connect(A);
    await until(() => expect(hook()).toBe("1000000000"));
    const { setActiveSigner } = await import("../../src/features/wallet/signer.ts");
    await act(async () => setActiveSigner(null));
    await settle(60);
    expect(hook()).toBeNull();
    rpc.failBalance = true;
    await connect(A);
    await settle(60);
    expect(hook()).toBe("");
  });

  it("shows again when devnet is selected again", async () => {
    await start({ balances: {} });
    const { chooseDemoKey } = await import("../../src/features/wallet/signer.ts");
    const { selectNetwork } = await import("../../src/features/wallet/gateway.ts");
    let address = "";
    await act(async () => {
      address = (await chooseDemoKey()).address;
    });
    rpc.setBalance(address, 7_000_000_000n);
    await tick(15_000);
    await until(() => expect(hook()).toBe("7000000000"));
    await act(async () => selectNetwork("simulation"));
    await settle(60);
    expect(hook()).toBeNull();
    rpc.failBalance = true;
    await act(async () => selectNetwork("devnet"));
    await until(() => expect(headerButton()?.getAttribute("data-signer")).toBe(address));
    await settle(60);
    expect(hook()).toBe("");
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(hook()).toBe("7000000000"));
  });
});

describe("the warning colour", () => {
  it("is on the balance and the dot only while the no-SOL warning shows for that account", async () => {
    await start({ balances: { [A]: ENOUGH - 1n } });
    await connect();
    await until(() => expect(hook()).toBe((ENOUGH - 1n).toString()));
    await until(() => expect(banner()?.getAttribute("data-address")).toBe(A));
    expect(warned()).toEqual({ dot: true, text: true });
    expect(balanceEl()?.querySelector(".text-warning")).not.toBeNull();

    rpc.setBalance(A, ENOUGH);
    await tick(15_000);
    await until(() => expect(hook()).toBe(ENOUGH.toString()));
    await until(() => expect(bannerOpen()).toBe(false));
    expect(warned()).toEqual({ dot: false, text: false });
    expect(headerButton()?.querySelector(".bg-success")).not.toBeNull();
  });

  it("equal to 5,000 lamports plus the rent minimum is enough: no warning colour", async () => {
    await start({ balances: { [A]: ENOUGH } });
    await connect();
    await until(() => expect(hook()).toBe(ENOUGH.toString()));
    expect(warned()).toEqual({ dot: false, text: false });
  });

  it("follows the rent minimum as the endpoint returns it", async () => {
    await start({ balances: { [A]: ENOUGH }, rent: 2_000_000n });
    await connect();
    await until(() => expect(hook()).toBe(ENOUGH.toString()));
    await until(() => expect(warned()).toEqual({ dot: true, text: true }));
  });

  it("is not on the placeholder, not even while the warning shows for the account shown before", async () => {
    await start({ balances: { [A]: 0n, [B]: 0n } });
    await connect(A);
    await until(() => expect(banner()?.getAttribute("data-address")).toBe(A));
    expect(warned().dot).toBe(true);
    rpc.failBalance = true;
    await connect(B);
    await settle(60);
    expect(hook()).toBe("");
    expect(warned()).toEqual({ dot: false, text: false });
    await until(() => expect(bannerOpen()).toBe(false));
  });

  it("is not on a balance that is enough for an account that follows a short one", async () => {
    await start({ balances: { [A]: 0n, [B]: ENOUGH + 5n } });
    await connect(A);
    await until(() => expect(warned().text).toBe(true));
    await connect(B);
    await until(() => expect(hook()).toBe((ENOUGH + 5n).toString()));
    expect(warned()).toEqual({ dot: false, text: false });
  });
});

describe("its width", () => {
  it("is the minimum width with no fixed or maximum width, in the placeholder, balance and warning states", async () => {
    await start({ balances: { [A]: 0n, [B]: ENOUGH + 1_000_000n } });
    const states: string[][] = [];
    // Placeholder.
    rpc.failBalance = true;
    await connect(A);
    await settle(60);
    expect(hook()).toBe("");
    states.push(widths());
    // Balance, short (warning).
    rpc.failBalance = false;
    await tick(15_000);
    await until(() => expect(warned().text).toBe(true));
    states.push(widths());
    // Balance, enough.
    await connect(B);
    await until(() => expect(hook()).toBe((ENOUGH + 1_000_000n).toString()));
    states.push(widths());
    expect(states).toEqual([["min-w-36"], ["min-w-36"], ["min-w-36"]]);
    expect(truncating()).toEqual([]);
  });

  it("is the same minimum width with no account, the one the server renders, and nothing is truncated to fit", async () => {
    await start();
    // Devnet, no account.
    expect(headerButton()?.textContent).toContain("Connect");
    expect(widths()).toEqual(["min-w-36"]);
    await connect();
    await until(() => expect(hook()).not.toBeNull());
    expect(widths()).toEqual(["min-w-36"]);
    const { setActiveSigner } = await import("../../src/features/wallet/signer.ts");
    await act(async () => setActiveSigner(null));
    await settle(60);
    expect(widths()).toEqual(["min-w-36"]);
  });

  it("the button in the mobile menu is full width at every state, with no fixed width", async () => {
    await start();
    await connect();
    await until(() => expect(hook()).not.toBeNull());
    await openMobileMenu();
    const button = menuButton();
    // Full width from the button's own block style: neither of the header's two fixed widths.
    expect(widths(button)).not.toContain("min-w-36");
    // It shows the same balance, from the same reads.
    await until(() => expect(hook(button)).toBe((ENOUGH + 1_000_000n).toString()));
    expect(shown(button)).toBe(shown(headerButton()));
    expect(reads()).toBe(1);
  });
});

describe("no balance", () => {
  const noBalance = () => {
    expect(headerButton()).not.toBeNull();
    expect(balanceEl()).toBeNull();
    expect(hook()).toBeNull();
    expect(widths()).toEqual(["min-w-36"]);
    expect(warned()).toEqual({ dot: false, text: false });
  };

  it("with no account on devnet", async () => {
    await start();
    await settle(100);
    noBalance();
    expect(headerButton()?.textContent).toContain("Connect");
    expect(reads()).toBe(0);
  });

  it("for a wallet remembered from an earlier visit, which is shown as disconnected", async () => {
    window.localStorage.setItem(
      DEVNET_SIGNER_KEY,
      JSON.stringify({ kind: "wallet", label: "Phantom", address: A, network: "devnet" }),
    );
    await start();
    await settle(100);
    noBalance();
    expect(headerButton()?.textContent).toContain("Connect");
    expect(JSON.stringify(rpc.calls)).not.toContain(A);
  });

  it("while the genesis hash is unreadable, with an account", async () => {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS, balances: { [A]: 1_000_000_000n } });
    rpc.unreachable = true;
    await mountApp("/bounties");
    await settle(100);
    await connect();
    await tick(30_000);
    expect(headerButton()?.getAttribute("data-signer")).toBe(A);
    noBalance();
    expect(reads()).toBe(0);
  });

  it("while the genesis hash is not yet read, with an account", async () => {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS, balances: { [A]: 1_000_000_000n } });
    // A genesis request that never answers.
    const answer = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: { body?: unknown }) => {
        const method = (JSON.parse(String(init?.body)) as { method: string }).method;
        if (method === "getGenesisHash") return new Promise<Response>(() => {});
        return (answer as (u: unknown, i?: unknown) => Promise<Response>)(url, init);
      }),
    );
    await mountApp("/bounties");
    await settle(100);
    await connect();
    await tick(30_000);
    expect(headerButton()?.getAttribute("data-signer")).toBe(A);
    noBalance();
    expect(reads()).toBe(0);
  });

  it("when the genesis hash is not devnet's, whatever the balance", async () => {
    rpc = installMockRpc({ genesis: OTHER_GENESIS, balances: { [A]: 0n } });
    await mountApp("/bounties");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    await connect();
    await tick(30_000);
    expect(headerButton()?.getAttribute("data-signer")).toBe(A);
    noBalance();
    expect(reads()).toBe(0);
  });

  it("with the address alone at the single width, the button says nothing else", async () => {
    rpc = installMockRpc({ genesis: OTHER_GENESIS });
    await mountApp("/bounties");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    await connect();
    await settle(60);
    const text = (headerButton()?.textContent ?? "").trim();
    expect(text.startsWith(A.slice(0, 4))).toBe(true);
    expect(text.endsWith(A.slice(-4))).toBe(true);
    expect(text).not.toMatch(/SOL|balance|loading/);
  });
});

describe("no read of its own", () => {
  /** The same run each time: connect, 15 s, focus, hidden and visible. Returns the balance reads. */
  async function scenario(extra: () => Promise<void> = async () => {}) {
    await start({ balances: { [A]: 100_000n } });
    await connect();
    await until(() => expect(reads()).toBe(1));
    await extra();
    await tick(15_000);
    await focus();
    await changeVisibility("hidden");
    await tick(30_000);
    await changeVisibility("visible");
    await tick(15_000);
    return {
      balance: rpc.callsOf("getBalance").map((c) => JSON.stringify(c.params)),
      methods: [...new Set(rpc.methods())].sort(),
      rent: rpc.callsOf("getMinimumBalanceForRentExemption").length,
    };
  }

  // Connect 1, 15 s 2, focus 3, hidden none, visible 4, 15 s later 5: the no-SOL warning's reads alone (spec 8).
  const EXPECTED_READS = Array.from({ length: 5 }, () =>
    JSON.stringify([A, { commitment: "confirmed" }]),
  );

  it("with no account button mounted the reads are the warning's alone (the baseline)", async () => {
    vi.doMock("../../src/layout/WalletButton.tsx", () => ({ WalletButton: () => null }));
    const run = await scenario();
    expect(headerButton()).toBeNull();
    expect(run.balance).toEqual(EXPECTED_READS);
  });

  it("with the button mounted the reads are exactly the baseline's: it adds none", async () => {
    const run = await scenario();
    expect(hook()).not.toBeNull();
    expect(run.balance).toEqual(EXPECTED_READS);
  });

  it("with the banner showing, the wallet menu and the mobile menu open, it still adds none", async () => {
    const busy = await scenario(async () => {
      await openMobileMenu();
      expect(menuButton()).not.toBeNull();
      await act(async () => {
        fireEvent.click(headerButton() as HTMLElement);
      });
      await until(() => expect(document.querySelector("[data-balances]")).not.toBeNull());
      await settle(60);
    });
    // The balance of 100,000 lamports is short: the banner is up with the button and menus.
    expect(banner()).not.toBeNull();
    expect(hook()).toBe("100000");
    expect(busy.balance).toEqual(EXPECTED_READS);
  });

  it("reads once on connect with the button mounted, and not again on re-render", async () => {
    await start();
    await connect();
    await until(() => expect(hook()).not.toBeNull());
    await settle(200);
    expect(reads()).toBe(1);
    await settle(200);
    expect(reads()).toBe(1);
    // Only the methods of the devnet gateway's own reads (the genesis gate, the clock's and the
    // listing's accounts, the rent) and the one balance read: the button adds none of its own.
    expect(
      rpc
        .methods()
        .every((m) =>
          [
            "getGenesisHash",
            "getBalance",
            "getMinimumBalanceForRentExemption",
            "getAccountInfo",
            "getMultipleAccounts",
            "getProgramAccounts",
          ].includes(m),
        ),
    ).toBe(true);
    expect(rpc.methods().filter((m) => m === "getBalance")).toHaveLength(1);
  });
});
