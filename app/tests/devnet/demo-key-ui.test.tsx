/**
 * The devnet demo key and the remembered wallet through the app (spec 8
 * "Wallet", 6 row 30): the account menu offers the key only when the browser
 * can keep one, and says why when it cannot; the key is made once, kept across
 * a reload and never replaced; a wallet remembered from
 * an earlier visit shows as disconnected, on every network, and nothing is
 * read for it. IndexedDB is the in-memory fake of `helpers/fakeIdb.ts`.
 */

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp, settle, until } from "../helpers/app.tsx";
import { rememberNetwork } from "../helpers/defaultNetwork.ts";
import { DEVNET_GENESIS, ENOUGH, installMockRpc, type MockRpc } from "../helpers/devnetRpc.ts";
import { createFakeIdb, type FakeIdb } from "../helpers/fakeIdb.ts";

const NETWORK_KEY = "sudoku-bounty:network";
const SIGNER_KEY = "sudoku-bounty:signer";
const DEVNET_SIGNER_KEY = "sudoku-bounty:signer:devnet";
const WALLET_ADDRESS = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";

let rpc: MockRpc;
let idb: FakeIdb;
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  rpc = installMockRpc({ genesis: DEVNET_GENESIS, defaultBalance: ENOUGH });
  idb = createFakeIdb();
  idb.install();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  rpc.restore();
  window.localStorage.clear();
});

const accountButton = () => document.querySelector<HTMLElement>("[aria-haspopup=dialog]");
const signerAddress = () => accountButton()?.getAttribute("data-signer") ?? null;

async function openMenu() {
  await act(async () => {
    fireEvent.click(accountButton() as HTMLElement);
  });
  await until(() => expect(document.querySelector("dialog")).not.toBeNull());
}

async function mountDevnet(path = "/bounties") {
  window.localStorage.setItem(NETWORK_KEY, "devnet");
  const app = await mountApp(path);
  await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
  return app;
}

describe("the demo key is offered only where it can be kept", () => {
  it("is offered when IndexedDB and Ed25519 work", async () => {
    await mountDevnet();
    await openMenu();
    await until(() => expect(document.querySelector('[data-demo-key="offered"]')).not.toBeNull());
    expect(document.querySelector('[data-demo-key="unsupported"]')).toBeNull();
  });

  it("is not offered when IndexedDB is refused: it says so, with data-reason indexeddb", async () => {
    idb.refuse = true;
    await mountDevnet();
    await openMenu();
    await until(() =>
      expect(document.querySelector('[data-demo-key="unsupported"]')).not.toBeNull(),
    );
    const note = document.querySelector('[data-demo-key="unsupported"]') as HTMLElement;
    expect(note.getAttribute("data-reason")).toBe("indexeddb");
    expect(note.textContent).toContain("refuses IndexedDB");
    expect(document.querySelector('[data-demo-key="offered"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Use the devnet demo key" })).toBeNull();
  });

  it("is not offered when IndexedDB throws on open: data-reason indexeddb", async () => {
    vi.stubGlobal("indexedDB", {
      open: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    await mountDevnet();
    await openMenu();
    await until(() =>
      expect(
        document.querySelector('[data-demo-key="unsupported"][data-reason="indexeddb"]'),
      ).not.toBeNull(),
    );
    expect(document.querySelector('[data-demo-key="offered"]')).toBeNull();
  });

  it("is not offered when Ed25519 is refused: data-reason ed25519, and nothing is stored", async () => {
    const original = crypto.subtle.generateKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "generateKey").mockImplementation(((...args: unknown[]) => {
      return args[0] === "Ed25519"
        ? Promise.reject(new DOMException("Unrecognized name.", "NotSupportedError"))
        : (original as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as never);
    await mountDevnet();
    await openMenu();
    await until(() =>
      expect(
        document.querySelector('[data-demo-key="unsupported"][data-reason="ed25519"]'),
      ).not.toBeNull(),
    );
    expect(document.querySelector('[data-demo-key="unsupported"]')?.textContent).toContain(
      "no Ed25519",
    );
    expect(document.querySelector('[data-demo-key="offered"]')).toBeNull();
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size ?? 0).toBe(0);
  });

  it("is not offered on the simulation, where the demo key is the simulated one", async () => {
    rememberNetwork("simulation");
    await mountApp("/bounties");
    await openMenu();
    expect(document.querySelector("[data-demo-key]")).toBeNull();
    expect(screen.getByRole("button", { name: "Use a demo key" })).toBeTruthy();
    expect(idb.data.size).toBe(0);
  });
});

describe("making and keeping the key", () => {
  async function pickDemoKeyInMenu() {
    await openMenu();
    await until(() => expect(document.querySelector('[data-demo-key="offered"]')).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use the devnet demo key" }));
    });
    await until(() => expect(signerAddress()).not.toBeNull());
    return signerAddress() as string;
  }

  it("makes the key on request, acts for it, and remembers its address, never a secret", async () => {
    await mountDevnet();
    const address = await pickDemoKeyInMenu();
    expect(JSON.parse(window.localStorage.getItem(DEVNET_SIGNER_KEY) as string)).toEqual({
      kind: "demo",
      address,
      network: "devnet",
    });
    // Nothing of the key but its address is in localStorage.
    expect(JSON.stringify({ ...window.localStorage })).not.toMatch(/privateKey|pkcs8|secret/i);
    const { getSignerState } = await import("../../src/features/wallet/signer.ts");
    const signer = getSignerState().signer;
    expect(signer).toMatchObject({ kind: "demo", network: "devnet", address });
    expect("signMessages" in (signer?.transactionSigner ?? {})).toBe(false);
  });

  it("is the same address after a reload", async () => {
    const first = await mountDevnet();
    const address = await pickDemoKeyInMenu();
    first.unmount();
    cleanup();

    await mountDevnet();
    await until(() => expect(signerAddress()).toBe(address));
    // And nothing new was made.
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size).toBe(1);
  });

  it("is never replaced: asking again, also twice at once, gives the same address", async () => {
    await mountDevnet();
    const address = await pickDemoKeyInMenu();
    const { chooseDemoKey } = await import("../../src/features/wallet/signer.ts");
    const results = await Promise.all([chooseDemoKey(), chooseDemoKey(), chooseDemoKey()]);
    for (const signer of results) expect(signer.address).toBe(address);
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size).toBe(1);
  });

  it("two first requests at once make one key", async () => {
    await mountDevnet();
    const { chooseDemoKey } = await import("../../src/features/wallet/signer.ts");
    const results = await Promise.all([chooseDemoKey(), chooseDemoKey()]);
    expect(results[0]?.address).toBe(results[1]?.address);
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size).toBe(1);
  });

  it("'Stop using this key' acts for nobody but leaves the key stored, and choosing it again gives the same address", async () => {
    await mountDevnet();
    const address = await pickDemoKeyInMenu();
    await openMenu();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop using this key" }));
    });
    await until(() => expect(signerAddress()).toBeNull());
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size).toBe(1);
    const { chooseDemoKey } = await import("../../src/features/wallet/signer.ts");
    expect((await chooseDemoKey()).address).toBe(address);
    expect(idb.data.get("sudoku-bounty")?.get("keys")?.size).toBe(1);
  });

  it("offers no way to delete the key", async () => {
    await mountDevnet();
    await pickDemoKeyInMenu();
    await openMenu();
    expect(screen.queryByRole("button", { name: /forget/i })).toBeNull();
    expect(document.querySelector("[data-forget-key]")).toBeNull();
  });

  it("asks the browser to keep its storage when the key is made", async () => {
    const persist = vi.fn(async () => true);
    Object.defineProperty(navigator, "storage", { configurable: true, value: { persist } });
    await mountDevnet();
    expect(persist).not.toHaveBeenCalled();
    await pickDemoKeyInMenu();
    expect(persist).toHaveBeenCalled();
  });

  it("a key the browser removed is dropped from the remembered account on the next visit", async () => {
    const first = await mountDevnet();
    await pickDemoKeyInMenu();
    first.unmount();
    cleanup();
    idb.data.get("sudoku-bounty")?.get("keys")?.clear();
    await mountDevnet();
    await until(() => expect(window.localStorage.getItem(DEVNET_SIGNER_KEY)).toBeNull());
    expect(signerAddress()).toBeNull();
  });
});

describe("a wallet remembered from an earlier visit", () => {
  const remember = (key: string, network: "simulation" | "devnet") =>
    window.localStorage.setItem(
      key,
      JSON.stringify({ kind: "wallet", label: "Phantom", address: WALLET_ADDRESS, network }),
    );

  it("on devnet it is shown as disconnected, and nothing is read for it", async () => {
    remember(DEVNET_SIGNER_KEY, "devnet");
    await mountDevnet("/me");
    await until(() =>
      expect(document.querySelector('[data-network-note="Devnet"]')).not.toBeNull(),
    );
    await settle(200);
    // The button says Connect and acts for nobody.
    expect(signerAddress()).toBeNull();
    expect(accountButton()?.textContent).toContain("Connect");
    expect(accountButton()?.textContent).not.toContain("…");
    await openMenu();
    await until(() => expect(document.querySelector("[data-remembered-wallet]")).not.toBeNull());
    expect(document.querySelector("[data-remembered-wallet]")?.textContent).toContain(
      "You used Phantom here before. Connect it again",
    );
    // No balance is read, for it or for anything, and no banner.
    expect(rpc.callsOf("getBalance")).toEqual([]);
    expect(JSON.stringify(rpc.calls)).not.toContain(WALLET_ADDRESS);
    expect(document.querySelector("[data-funding]")).toBeNull();
    const { getSignerState } = await import("../../src/features/wallet/signer.ts");
    expect(getSignerState()).toMatchObject({ signer: null, rememberedWallet: "Phantom" });
  });

  it("on the simulation it is shown as disconnected too", async () => {
    rememberNetwork("simulation");
    remember(SIGNER_KEY, "simulation");
    await mountApp("/bounties");
    await settle(150);
    expect(signerAddress()).toBeNull();
    expect(accountButton()?.textContent).toContain("Connect");
    await openMenu();
    await until(() => expect(document.querySelector("[data-remembered-wallet]")).not.toBeNull());
    expect(JSON.stringify(rpc.calls)).not.toContain(WALLET_ADDRESS);
    const { getSignerState } = await import("../../src/features/wallet/signer.ts");
    expect(getSignerState()).toMatchObject({ signer: null, rememberedWallet: "Phantom" });
  });

  it("the 'mine' page asks for an account instead of acting for it", async () => {
    remember(SIGNER_KEY, "simulation");
    await mountApp("/me");
    await until(() => expect(document.querySelector("[data-signer-gate]")).not.toBeNull());
    expect(document.querySelector("[data-bounty]")).toBeNull();
    expect(document.body.textContent).not.toContain(WALLET_ADDRESS.slice(0, 6));
  });
});
