/**
 * The devnet preview (spec 8 "Devnet preview before M7 and M8", 9 App row):
 * it can be selected and is remembered; it reads only the genesis hash, the
 * Clock sysvar, the rent-exempt minimum and a balance; it sends nothing; its
 * lists, "mine" tabs and bounty page say the app does not act on devnet yet,
 * with a way back; and every chain action of its gateway rejects. The RPC is
 * mocked and every request is recorded.
 */

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp, settle, until } from "../helpers/app.tsx";
import { ENOUGH, installMockRpc, type MockRpc } from "../helpers/devnetRpc.ts";

const NETWORK_KEY = "sudoku-bounty:network";
const ACCOUNT = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const BOUNTY = "11111111111111111111111111111111";

let rpc: MockRpc;
beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  rpc = installMockRpc({ balances: { [ACCOUNT]: ENOUGH } });
});
afterEach(() => {
  cleanup();
  rpc.restore();
  window.localStorage.clear();
});

function preview(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-empty="${name}-devnet-preview"]`);
}

function radio(value: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(`input[value=${value}]`);
  if (!found) throw new Error(`no ${value} radio`);
  return found;
}

describe("selecting the preview", () => {
  it("can be chosen in the header and is remembered across a reload", async () => {
    await mountApp("/bounties");
    expect(radio("devnet").disabled).toBe(false);
    expect(radio("simulation").checked).toBe(true);
    await act(async () => {
      fireEvent.click(radio("devnet"));
    });
    expect(window.localStorage.getItem(NETWORK_KEY)).toBe("devnet");
    cleanup();

    // A reload: fresh modules, the same localStorage.
    const { getNetwork } = await (async () => {
      await mountApp("/bounties");
      return import("../../src/features/wallet/gateway.ts");
    })();
    await until(() => expect(radio("devnet").checked).toBe(true));
    expect(getNetwork()).toBe("devnet");
    expect(radio("simulation").checked).toBe(false);
    await until(() => expect(preview("bounties")).not.toBeNull());
  });

  it("a reload after going back to the simulation opens the simulation", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    await mountApp("/bounties");
    await until(() => expect(radio("devnet").checked).toBe(true));
    await act(async () => {
      fireEvent.click(radio("simulation"));
    });
    cleanup();
    await mountApp("/bounties");
    expect(radio("simulation").checked).toBe(true);
    expect(preview("bounties")).toBeNull();
  });

  it("marks every page as a devnet preview, not as the simulation", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    await mountApp("/bounties");
    await until(() =>
      expect(document.querySelector('[data-network-note="Devnet preview"]')).not.toBeNull(),
    );
    expect(document.querySelector('[data-network-note="Simulated chain"]')).toBeNull();
  });
});

describe("the simulation is untouched", () => {
  it("shows the simulated note, not the preview's, and sends the endpoint nothing", async () => {
    await mountApp("/bounties");
    await settle(100);
    const simulated = document.querySelector('[data-network-note="Simulated chain"]');
    expect(simulated?.textContent).toContain("Nothing is sent to a network.");
    expect(document.querySelector('[data-network-note="Devnet preview"]')).toBeNull();
    expect(preview("bounties")).toBeNull();
    expect(rpc.calls).toEqual([]);
  });
});

describe("what the preview reads and sends", () => {
  it("reads only the genesis hash, the Clock, the rent minimum for 112 bytes and a balance", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    await mountApp("/create");
    const signerModule = await import("../../src/features/wallet/signer.ts");
    await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
    await act(async () => {
      signerModule.setActiveSigner({
        address: ACCOUNT as never,
        kind: "wallet",
        label: "Test wallet",
        network: "devnet",
        transactionSigner: { address: ACCOUNT } as never,
      });
    });
    await until(() => {
      expect(rpc.methods()).toContain("getBalance");
      expect(rpc.methods()).toContain("getMinimumBalanceForRentExemption");
      expect(rpc.callsOf("getAccountInfo").length).toBeGreaterThan(0);
    });
    await settle(100);

    expect(new Set(rpc.methods())).toEqual(
      new Set([
        "getGenesisHash",
        "getAccountInfo",
        "getMinimumBalanceForRentExemption",
        "getBalance",
      ]),
    );
    // The only account read is the Clock sysvar, never one owned by the program.
    for (const call of rpc.callsOf("getAccountInfo")) {
      expect(call.params[0]).toBe("SysvarC1ock11111111111111111111111111111111");
    }
    // Both commitments of the clock are read (an omitted commitment is the RPC's default, finalized).
    const commitments = new Set(
      rpc
        .callsOf("getAccountInfo")
        .map((c) => (c.params[1] as { commitment?: string }).commitment ?? "finalized"),
    );
    expect(commitments).toEqual(new Set(["confirmed", "finalized"]));
    // The rent minimum is asked for a Submission account's 112 bytes.
    for (const call of rpc.callsOf("getMinimumBalanceForRentExemption")) {
      expect(call.params[0]).toBe(112);
    }
    // The only balance read is the connected account's.
    for (const call of rpc.callsOf("getBalance")) expect(call.params[0]).toBe(ACCOUNT);
    // Everything goes to the configured endpoint.
    expect(new Set(rpc.calls.map((c) => c.url))).toEqual(
      new Set(["https://api.devnet.solana.com/"]),
    );
  });

  it("sends no transaction: no sendTransaction, simulateTransaction or airdrop request", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    await mountApp("/bounties");
    await settle(150);
    for (const method of [
      "sendTransaction",
      "simulateTransaction",
      "requestAirdrop",
      "getProgramAccounts",
    ]) {
      expect(rpc.methods()).not.toContain(method);
    }
  });
});

describe("what the preview shows instead of bounties", () => {
  it("the open bounties list says the app does not act on devnet yet, and offers the way back", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    await mountApp("/bounties");
    await until(() => expect(preview("bounties")).not.toBeNull());
    const state = preview("bounties") as HTMLElement;
    expect(state.textContent).toContain("This version of the app does not act on devnet yet");
    expect(state.textContent).toContain("nothing is sent");
    // No bounty card, no skeleton, no error.
    expect(document.querySelector("[data-count]")).toBeNull();
    expect(document.querySelector('[data-empty="bounties-error"]')).toBeNull();

    const back = screen.getByRole("button", { name: "Switch to the simulated chain" });
    await act(async () => {
      fireEvent.click(back);
    });
    await until(() => expect(preview("bounties")).toBeNull());
    expect(radio("simulation").checked).toBe(true);
    expect(window.localStorage.getItem(NETWORK_KEY)).toBeNull();
  });

  it("says so at once, without waiting for the endpoint to answer", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const app = await mountApp("/bounties");
    await until(() => expect(preview("bounties")).not.toBeNull());
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    await act(async () => {
      await app.router.navigate({ to: "/me" });
    });
    await until(() => expect(preview("my-bounties")).not.toBeNull());
    await act(async () => {
      await app.router.navigate({ to: "/me", search: { tab: "submissions" } });
    });
    await until(() => expect(preview("my-submissions")).not.toBeNull());
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("both 'mine' tabs say so, with the way back", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    const app = await mountApp("/me");
    await until(() => expect(preview("my-bounties")).not.toBeNull());
    expect((preview("my-bounties") as HTMLElement).textContent).toContain(
      "Your bounties are not read on devnet in this preview",
    );
    expect(screen.getByRole("button", { name: "Switch to the simulated chain" })).toBeTruthy();

    await act(async () => {
      await app.router.navigate({ to: "/me", search: { tab: "submissions" } });
    });
    await until(() => expect(preview("my-submissions")).not.toBeNull());
    expect(preview("my-bounties")).toBeNull();
    expect((preview("my-submissions") as HTMLElement).textContent).toContain(
      "Your submissions are not read on devnet in this preview",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Switch to the simulated chain" }));
    });
    await until(() => expect(preview("my-submissions")).toBeNull());
    expect(radio("simulation").checked).toBe(true);
  });

  it("a bounty page says so, with the way back, and not 'no bounty at this address'", async () => {
    window.localStorage.setItem(NETWORK_KEY, "devnet");
    await mountApp(`/bounties/${BOUNTY}`);
    await until(() => expect(preview("bounty")).not.toBeNull());
    expect(document.querySelector('[data-empty="bounty"]')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Switch to the simulated chain" }));
    });
    await until(() => expect(preview("bounty")).toBeNull());
    expect(window.localStorage.getItem(NETWORK_KEY)).toBeNull();
  });
});

describe("every chain action of the devnet gateway rejects", () => {
  async function gateway() {
    const { createDevnetGateway } = await import("../../src/chain/devnet/devnet-gateway.ts");
    return createDevnetGateway();
  }
  const OPTIONS = {} as never;
  const SOLVER = ACCOUNT as never;
  const BOUNTY_ADDRESS = BOUNTY as never;

  it("is not available and has no simulation", async () => {
    const g = await gateway();
    expect(g.network).toBe("devnet");
    expect(g.available).toBe(false);
    expect(g.simulated).toBe(false);
    expect(g.simulation).toBeNull();
    g.dispose();
  });

  it.each([
    [
      "createBounty",
      (g: Awaited<ReturnType<typeof gateway>>) => g.createBounty({} as never, OPTIONS),
    ],
    [
      "commit",
      (g: Awaited<ReturnType<typeof gateway>>) =>
        g.commit({ bounty: BOUNTY_ADDRESS, solution: new Uint8Array(16) }, OPTIONS),
    ],
    [
      "reveal",
      (g: Awaited<ReturnType<typeof gateway>>) => g.reveal({ bounty: BOUNTY_ADDRESS }, OPTIONS),
    ],
    [
      "claim",
      (g: Awaited<ReturnType<typeof gateway>>) => g.claim({ bounty: BOUNTY_ADDRESS }, OPTIONS),
    ],
    [
      "closeBounty",
      (g: Awaited<ReturnType<typeof gateway>>) =>
        g.closeBounty({ bounty: BOUNTY_ADDRESS }, OPTIONS),
    ],
    [
      "closeSubmission",
      (g: Awaited<ReturnType<typeof gateway>>) =>
        g.closeSubmission({ bounty: BOUNTY_ADDRESS }, OPTIONS),
    ],
    [
      "proveAndSubmit",
      (g: Awaited<ReturnType<typeof gateway>>) =>
        g.proveAndSubmit(
          { bounty: BOUNTY_ADDRESS, solution: new Uint8Array(16), scheme: 1 },
          OPTIONS,
        ),
    ],
    ["listBounties", (g: Awaited<ReturnType<typeof gateway>>) => g.listBounties()],
    ["getBounty", (g: Awaited<ReturnType<typeof gateway>>) => g.getBounty(BOUNTY_ADDRESS)],
    [
      "getBountyStatus",
      (g: Awaited<ReturnType<typeof gateway>>) => g.getBountyStatus(BOUNTY_ADDRESS),
    ],
    [
      "getSolverStatus",
      (g: Awaited<ReturnType<typeof gateway>>) => g.getSolverStatus(BOUNTY_ADDRESS, SOLVER),
    ],
    [
      "listSolverStatuses",
      (g: Awaited<ReturnType<typeof gateway>>) => g.listSolverStatuses(SOLVER),
    ],
    ["getAsset", (g: Awaited<ReturnType<typeof gateway>>) => g.getAsset(BOUNTY_ADDRESS)],
  ])("%s rejects as not wired, and sends no request", async (action, call) => {
    const g = await gateway();
    const failure = await call(g).then(
      () => null,
      (error: unknown) => error,
    );
    const { ChainError } = await import("../../src/chain/errors.ts");
    expect(failure).toBeInstanceOf(ChainError);
    expect((failure as InstanceType<typeof ChainError>).detail).toMatchObject({
      kind: "not-wired",
      action,
    });
    expect(rpc.calls).toEqual([]);
    g.dispose();
  });

  it("lists SOL as the only asset without asking the endpoint", async () => {
    const g = await gateway();
    const assets = await g.listAssets();
    expect(assets.map((a) => a.kind)).toEqual(["sol"]);
    expect(rpc.calls).toEqual([]);
    g.dispose();
  });

  it("reads a balance at confirmed commitment for the given owner only", async () => {
    const g = await gateway();
    const balances = await g.getBalances(ACCOUNT as never);
    expect(balances).toEqual({ owner: ACCOUNT, lamports: ENOUGH, tokens: [] });
    expect(rpc.methods()).toEqual(["getGenesisHash", "getBalance"]);
    expect(rpc.callsOf("getBalance")[0]?.params).toEqual([ACCOUNT, { commitment: "confirmed" }]);
    g.dispose();
  });

  it("reads the Clock at confirmed and at finalized commitment", async () => {
    const g = await gateway();
    const clock = await g.getClock();
    expect(clock.slot).toBe(1_000);
    expect(clock.unixTimestamp).toBe(1_800_000_000);
    expect(clock.finalizedUnixTimestamp).toBe(1_800_000_000);
    g.dispose();
  });
});
