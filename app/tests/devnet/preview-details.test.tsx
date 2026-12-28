/**
 * Details of the devnet preview from spec 8: the activity dock shows no
 * simulated activity and no clock controls on devnet; "real balance and
 * clock" is said only once the genesis check has passed; and the app follows a
 * connected wallet that switches account, and drops the signer when the
 * wallet disconnects. The RPC is mocked; the wallet is a fake Wallet Standard
 * wallet registered with the page.
 */

import { getAddressEncoder } from "@solana/kit";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp, settle, until } from "../helpers/app.tsx";
import { DEVNET_GENESIS, ENOUGH, installMockRpc, type MockRpc } from "../helpers/devnetRpc.ts";
import { createFakeIdb } from "../helpers/fakeIdb.ts";

// Vitest resolves the wallet plugin's Node build, whose store never leaves "pending"; the app runs
// the browser build, which is what these tests need.
vi.mock("@solana/kit-plugin-wallet", async () => {
  const browserBuild = "../../node_modules/@solana/kit-plugin-wallet/dist/index.browser.mjs";
  return (await import(/* @vite-ignore */ browserBuild)) as object;
});

const NETWORK_KEY = "sudoku-bounty:network";
const WORLD_KEY = "sudoku-bounty/sim/world/v2";
const FIRST = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const SECOND = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj";

let rpc: MockRpc;
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  window.localStorage.setItem(NETWORK_KEY, "devnet");
  createFakeIdb().install();
});
afterEach(() => {
  cleanup();
  rpc?.restore();
  window.localStorage.clear();
});

const note = () => document.querySelector<HTMLElement>('[data-network-note="Devnet preview"]');
const accountButton = () => document.querySelector<HTMLElement>("[aria-haspopup=dialog]");
const signerAddress = () => accountButton()?.getAttribute("data-signer") ?? null;

describe("the activity dock on devnet", () => {
  it("control: on the simulation the same dock shows the simulation controls", async () => {
    window.localStorage.setItem(NETWORK_KEY, "simulation");
    rpc = installMockRpc({ genesis: DEVNET_GENESIS });
    await mountApp("/bounties");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    });
    await until(() =>
      expect(document.querySelector('[aria-label="Simulation controls"]')).not.toBeNull(),
    );
  });

  it("shows no simulated activity and no clock controls, and creates no simulated world", async () => {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS });
    await mountApp("/bounties");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    const launcher = screen.getByRole("button", { name: /^Activity/ });
    await act(async () => {
      fireEvent.click(launcher);
    });
    await settle(400);
    expect(document.querySelector('[aria-label="Simulation controls"]')).toBeNull();
    expect(document.querySelector('[aria-label="Simulation speed"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /clock/i })).toBeNull();
    expect(document.querySelector("[data-operation]")).toBeNull();
    // No simulated world was seeded or saved: nothing of the simulation ran.
    expect(window.localStorage.getItem(WORLD_KEY)).toBeNull();
  });
});

describe("what the preview says is real", () => {
  const REAL = "are real";

  /** Holds every request until `release` is called. */
  function holdRpc() {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS });
    const real = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      await gate;
      return real(...args);
    });
    return release;
  }

  it("says nothing is real while the genesis hash is being checked, and says it once it is devnet's", async () => {
    const release = holdRpc();
    await mountApp("/bounties");
    await until(() => expect(note()).not.toBeNull());
    await until(() =>
      expect(document.querySelector('[data-empty="bounties-devnet-preview"]')).not.toBeNull(),
    );
    expect(note()?.textContent).not.toContain(REAL);
    expect(
      document.querySelector('[data-empty="bounties-devnet-preview"]')?.textContent,
    ).not.toContain(REAL);
    release();
    await until(() => expect(note()?.textContent).toContain(REAL));
    expect(document.querySelector('[data-empty="bounties-devnet-preview"]')?.textContent).toContain(
      REAL,
    );
  });

  it("never says it on an endpoint that is not devnet", async () => {
    rpc = installMockRpc({ genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
    await settle(100);
    expect(note()?.textContent).not.toContain(REAL);
    expect(
      document.querySelector('[data-empty="bounties-devnet-preview"]')?.textContent,
    ).not.toContain(REAL);
  });
});

describe("following a wallet that changes account", () => {
  const encoder = getAddressEncoder();
  // Wallet names must be unique in the registry, which outlives each test's modules.
  let counter = 0;
  let walletName = "";
  const account = (address: string) => ({
    address,
    publicKey: new Uint8Array(encoder.encode(address as never)),
    chains: ["solana:devnet"],
    features: ["solana:signTransaction"],
  });

  function registerFakeWallet() {
    counter += 1;
    walletName = `Fake Wallet ${counter}`;
    let accounts = [account(FIRST)];
    const listeners = new Set<(change: { accounts?: unknown[] }) => void>();
    const wallet = {
      version: "1.0.0",
      name: walletName,
      icon: "data:image/svg+xml;base64,PHN2Zy8+",
      chains: ["solana:devnet"],
      get accounts() {
        return accounts;
      },
      features: {
        "standard:connect": {
          version: "1.0.0",
          connect: async () => ({ accounts }),
        },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => {} },
        "standard:events": {
          version: "1.0.0",
          on: (_event: string, listener: (change: { accounts?: unknown[] }) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
        "solana:signTransaction": {
          version: "1.0.0",
          supportedTransactionVersions: ["legacy", 0],
          signTransaction: async () => [],
        },
      },
    };
    // `@wallet-standard/app` is not a direct dependency, so the wallet registers as an extension's
    // script does: through the registry's own window event, whose listener the helper leaves in place.
    window.dispatchEvent(
      new CustomEvent("wallet-standard:register-wallet", {
        detail: (api: { register: (w: unknown) => void }) => api.register(wallet),
      }),
    );
    return {
      change(next: string[]) {
        accounts = next.map(account);
        for (const listener of listeners) listener({ accounts });
      },
    };
  }

  async function connectFake() {
    await mountApp("/bounties");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    await act(async () => {
      fireEvent.click(accountButton() as HTMLElement);
    });
    // The wallet registers once the app's wallet client exists, as a browser extension may do at any time.
    const fake = registerFakeWallet();
    await until(() => expect(screen.queryByRole("button", { name: walletName })).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: walletName }));
    });
    await until(() => expect(signerAddress()).toBe(FIRST));
    return fake;
  }

  beforeEach(() => {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS, defaultBalance: ENOUGH });
  });

  it("connecting a wallet acts for its account (control)", async () => {
    await connectFake();
    expect(rpc.callsOf("getBalance").some((c) => c.params[0] === FIRST)).toBe(true);
  });

  it("acts for the new account when the wallet switches, and reads that account's balance", async () => {
    const fake = await connectFake();
    await act(async () => {
      fake.change([SECOND]);
    });
    await until(() => expect(signerAddress()).toBe(SECOND));
    await until(() =>
      expect(rpc.callsOf("getBalance").some((c) => c.params[0] === SECOND)).toBe(true),
    );
  });

  it("drops the signer when the wallet disconnects", async () => {
    const fake = await connectFake();
    await act(async () => {
      fake.change([]);
    });
    await until(() => expect(signerAddress()).toBeNull());
    const { getSignerState } = await import("../../src/features/wallet/signer.ts");
    expect(getSignerState().signer).toBeNull();
  });
});
