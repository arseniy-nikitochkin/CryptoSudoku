/**
 * The genesis gate (spec 8 "Wallet", 6 row 30): the app treats the endpoint as
 * devnet, for the preview, the demo key and the no-SOL banner, only when its
 * genesis hash is devnet's, EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG;
 * otherwise it offers none of them and says why. With the endpoint
 * unreachable it offers a retry. The RPC is mocked.
 */

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp, settle, until } from "../helpers/app.tsx";
import {
  DEVNET_GENESIS,
  ENOUGH,
  installMockRpc,
  type MockRpc,
  OTHER_GENESIS,
} from "../helpers/devnetRpc.ts";
import { createFakeIdb, type FakeIdb } from "../helpers/fakeIdb.ts";

const NETWORK_KEY = "sudoku-bounty:network";
const ACCOUNT = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";

let rpc: MockRpc;
let idb: FakeIdb;
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  window.localStorage.setItem(NETWORK_KEY, "devnet");
  idb = createFakeIdb();
  idb.install();
});
afterEach(() => {
  cleanup();
  rpc?.restore();
  window.localStorage.clear();
});

const note = () => document.querySelector<HTMLElement>('[data-network-note="Devnet preview"]');
const preview = (name: string) =>
  document.querySelector<HTMLElement>(`[data-empty="${name}-devnet-preview"]`);

async function openMenu() {
  await act(async () => {
    fireEvent.click(document.querySelector<HTMLElement>("[aria-haspopup=dialog]") as HTMLElement);
  });
  await until(() => expect(document.querySelector("dialog")).not.toBeNull());
}

describe("an endpoint that is not devnet", () => {
  beforeEach(() => {
    rpc = installMockRpc({ genesis: OTHER_GENESIS, defaultBalance: 0n });
  });

  it("turns the preview off and says why, with the hash it found", async () => {
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
    expect(note()?.textContent).toContain("The configured RPC endpoint is not devnet");
    expect(rpc.methods()).toEqual(["getGenesisHash"]);
    // The lists say the same, with the hash, and read nothing from the endpoint.
    await until(() => expect(preview("bounties")).not.toBeNull());
    expect(preview("bounties")?.textContent).toContain(
      `its genesis hash is ${OTHER_GENESIS}. The preview reads nothing from it.`,
    );
    expect(preview("bounties")?.textContent).not.toContain("are real");
    await settle(100);
    expect(rpc.methods()).toEqual(["getGenesisHash"]);
  });

  it("the preview note offers the way back to the simulation", async () => {
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use the simulated chain" }));
    });
    await until(() => expect(note()).toBeNull());
    expect(document.querySelector('[data-network-note="Simulated chain"]')).not.toBeNull();
  });

  it("the account menu offers no wallet and no demo key, and gives the reason", async () => {
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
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
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
    const signer = await import("../../src/features/wallet/signer.ts");
    await expect(signer.chooseDemoKey()).rejects.toThrow(
      "The configured RPC endpoint is not devnet, so the devnet preview offers no account.",
    );
    expect(signer.getSignerState().signer).toBeNull();
    expect(idb.data.size).toBe(0);
    expect(idb.transactions).toEqual({ readonly: 0, readwrite: 0 });
    await expect(signer.chooseWallet({ name: "Phantom" } as never)).rejects.toThrow("not devnet");
  });

  it("shows no banner for an account that is short of SOL, and never reads its balance", async () => {
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
    const signer = await import("../../src/features/wallet/signer.ts");
    await act(async () => {
      signer.setActiveSigner({
        address: ACCOUNT as never,
        kind: "wallet",
        label: "Test wallet",
        network: "devnet",
        transactionSigner: { address: ACCOUNT } as never,
      });
    });
    await settle(150);
    expect(document.querySelector("[data-funding]")).toBeNull();
    expect(rpc.methods()).not.toContain("getBalance");
    expect(rpc.methods()).not.toContain("getMinimumBalanceForRentExemption");
  });

  it("a stored devnet demo key is not restored on it, and stays stored for devnet", async () => {
    window.localStorage.setItem(
      "sudoku-bounty:signer:devnet",
      JSON.stringify({ kind: "demo", address: ACCOUNT, network: "devnet" }),
    );
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
    await settle(100);
    const signer = await import("../../src/features/wallet/signer.ts");
    expect(signer.getSignerState().signer).toBeNull();
    expect(document.querySelector("[data-signer]")).toBeNull();
    expect(window.localStorage.getItem("sudoku-bounty:signer:devnet")).not.toBeNull();
    expect(idb.data.size).toBe(0);
  });

  it("the gateway's reads reject, and ask for nothing but the genesis hash", async () => {
    const { createDevnetGateway } = await import("../../src/chain/devnet/devnet-gateway.ts");
    const { ChainError } = await import("../../src/chain/errors.ts");
    const gateway = createDevnetGateway();
    for (const read of [() => gateway.getClock(), () => gateway.getBalances(ACCOUNT as never)]) {
      const failure = await read().then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ChainError);
      const detail = (failure as InstanceType<typeof ChainError>).detail;
      expect(detail).toMatchObject({ kind: "network", mayHaveLanded: false });
      expect(JSON.stringify(detail)).toContain(OTHER_GENESIS);
    }
    expect(new Set(rpc.methods())).toEqual(new Set(["getGenesisHash"]));
    gateway.dispose();
  });
});

describe("an endpoint that is devnet", () => {
  it("is accepted only on exactly devnet's hash: the same hash with one character changed is not", async () => {
    rpc = installMockRpc({ genesis: `${DEVNET_GENESIS.slice(0, -1)}1` });
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
  });

  it("offers the account menu its demo key and wallets", async () => {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS, balances: { [ACCOUNT]: ENOUGH } });
    await mountApp("/bounties");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    await openMenu();
    await until(() => expect(document.querySelector('[data-demo-key="offered"]')).not.toBeNull());
    expect(document.querySelector("[data-endpoint]")).toBeNull();
    expect(note()?.textContent).not.toContain("off");
  });
});

describe("an endpoint that cannot be reached", () => {
  beforeEach(() => {
    rpc = installMockRpc({ genesis: DEVNET_GENESIS });
    rpc.unreachable = true;
  });

  it("says so, offers nothing, and a retry confirms devnet once the endpoint answers", async () => {
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("did not answer"));
    expect(note()?.textContent).toContain("Nothing is read until it is.");
    await openMenu();
    await until(() => expect(document.querySelector('[data-endpoint="failed"]')).not.toBeNull());
    expect(document.querySelector("[data-demo-key]")).toBeNull();

    // The endpoint comes back: "Try again" asks again and the preview is on.
    rpc.unreachable = false;
    // The menu offers its own retry, beside the note's.
    const inMenu = within(document.querySelector("dialog") as HTMLElement);
    await act(async () => {
      fireEvent.click(inMenu.getByRole("button", { name: "Try again", hidden: true }));
    });
    await until(() => expect(note()?.textContent).toContain("real balance and clock"));
    expect(rpc.methods()).toContain("getGenesisHash");
    await until(() => expect(document.querySelector('[data-demo-key="offered"]')).not.toBeNull());
    expect(document.querySelector('[data-endpoint="failed"]')).toBeNull();
  });

  it("a retry against a non-devnet endpoint turns the preview off, with the reason", async () => {
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("did not answer"));
    rpc.unreachable = false;
    rpc.setGenesis(OTHER_GENESIS);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await until(() => expect(note()?.textContent).toContain("Devnet preview off"));
  });

  it("shows no banner and reads no balance while the endpoint is unconfirmed", async () => {
    await mountApp("/bounties");
    await until(() => expect(note()?.textContent).toContain("did not answer"));
    const signer = await import("../../src/features/wallet/signer.ts");
    await act(async () => {
      signer.setActiveSigner({
        address: ACCOUNT as never,
        kind: "wallet",
        label: "Test wallet",
        network: "devnet",
        transactionSigner: { address: ACCOUNT } as never,
      });
    });
    await settle(100);
    expect(document.querySelector("[data-funding]")).toBeNull();
    expect(rpc.calls).toEqual([]);
  });

  it("the gateway's reads reject as network failures", async () => {
    const { createDevnetGateway } = await import("../../src/chain/devnet/devnet-gateway.ts");
    const gateway = createDevnetGateway();
    const failure = await gateway.getClock().then(
      () => null,
      (error: unknown) => error,
    );
    expect((failure as { detail: unknown }).detail).toMatchObject({
      kind: "network",
      reason: "unreachable",
    });
    gateway.dispose();
  });
});
