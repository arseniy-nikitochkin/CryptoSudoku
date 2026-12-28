/**
 * Details of the shell on devnet (spec 8 "Wallet", "Network", "Devnet"): the
 * activity dock shows no simulated activity and no clock controls and creates
 * no simulated world; the note says what devnet is at once, and that the
 * endpoint is devnet only once the genesis check has passed; and the app
 * follows a connected wallet that switches account and drops the signer when
 * the wallet disconnects. The RPC is mocked; the gateway is a fake devnet one;
 * the wallet is a fake Wallet Standard wallet registered with the page.
 */

import { getAddressEncoder } from "@solana/kit";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, settle, until } from "../helpers/app.tsx";
import { NETWORK_KEY, openDevnet, teardownDevnet } from "../helpers/devnetApp.tsx";
import { OTHER_GENESIS } from "../helpers/devnetRpc.ts";

// Vitest resolves the wallet plugin's Node build, whose store never leaves "pending"; the app runs
// the browser build, which is what these tests need.
vi.mock("@solana/kit-plugin-wallet", async () => {
  const browserBuild = "../../node_modules/@solana/kit-plugin-wallet/dist/index.browser.mjs";
  return (await import(/* @vite-ignore */ browserBuild)) as object;
});

const WORLD_KEY = "sudoku-bounty/sim/world/v2";
const FIRST = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const SECOND = "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y7ARj";

afterEach(teardownDevnet);

const note = () => document.querySelector<HTMLElement>('[data-network-note="Devnet"]');
const accountButton = () => document.querySelector<HTMLElement>("[aria-haspopup=dialog]");
const signerAddress = () => accountButton()?.getAttribute("data-signer") ?? null;

describe("the activity dock on devnet", () => {
  it("control: on the simulation the same dock shows the simulation controls", async () => {
    await openDevnet("/bounties", { remember: "simulation" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    });
    await until(() =>
      expect(document.querySelector('[aria-label="Simulation controls"]')).not.toBeNull(),
    );
  });

  it("shows no simulated activity and no clock controls, and creates no simulated world", async () => {
    await openDevnet("/bounties");
    await until(() => expect(note()).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Activity/ }));
    });
    await settle(400);
    expect(document.querySelector('[aria-label="Simulation controls"]')).toBeNull();
    expect(document.querySelector('[aria-label="Simulation speed"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /clock/i })).toBeNull();
    expect(document.querySelector("[data-operation]")).toBeNull();
    expect(window.localStorage.getItem(WORLD_KEY)).toBeNull();
  });
});

describe("what the note says of the endpoint", () => {
  it("says what devnet is at once, and that the endpoint is devnet's only once the hash is checked", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openDevnet("/bounties", {
      beforeMount: () => {
        const answer = globalThis.fetch;
        vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
          await gate;
          return answer(...args);
        });
      },
    });
    await until(() => expect(note()).not.toBeNull());
    expect(note()?.textContent).toMatch(/no value/i);
    expect(note()?.textContent).toMatch(/Checking that the RPC endpoint is devnet/);
    expect(note()?.textContent).not.toContain("Solana's test network");
    release();
    await until(() => expect(note()?.textContent).toContain("Solana's test network"));
    expect(note()?.textContent).toMatch(/no value/i);
  });

  it("never says it of an endpoint that is not devnet's", async () => {
    await openDevnet("/bounties", { rpc: { genesis: OTHER_GENESIS } });
    await until(() => expect(note()?.textContent).toContain("not devnet"));
    await settle(100);
    expect(note()?.textContent).not.toContain("Solana's test network");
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
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts }) },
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
    const opened = await openDevnet("/bounties");
    await until(() => expect(opened.rpc.methods()).toContain("getGenesisHash"));
    await act(async () => {
      fireEvent.click(accountButton() as HTMLElement);
    });
    const fake = registerFakeWallet();
    await until(() => expect(screen.queryByRole("button", { name: walletName })).not.toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: walletName }));
    });
    await until(() => expect(signerAddress()).toBe(FIRST));
    return { ...opened, wallet: fake };
  }

  const balanceReadsFor = (
    fake: { callsOf(m: string): { args: readonly unknown[] }[] },
    a: string,
  ) => fake.callsOf("getBalances").some((c) => c.args[0] === a);

  it("connecting a wallet acts for its account, and reads that account's balance (control)", async () => {
    const { fake } = await connectFake();
    await until(() => expect(balanceReadsFor(fake, FIRST)).toBe(true));
  });

  it("acts for the new account when the wallet switches, and reads that account's balance", async () => {
    const { wallet, fake } = await connectFake();
    await act(async () => {
      wallet.change([SECOND]);
    });
    await until(() => expect(signerAddress()).toBe(SECOND));
    await until(() => expect(balanceReadsFor(fake, SECOND)).toBe(true));
  });

  it("drops the signer when the wallet disconnects", async () => {
    const { wallet } = await connectFake();
    await act(async () => {
      wallet.change([]);
    });
    await until(() => expect(signerAddress()).toBeNull());
    const { getSignerState } = await import("../../src/features/wallet/signer.ts");
    expect(getSignerState().signer).toBeNull();
  });
});

void NETWORK_KEY;
