/**
 * Spec 8 "Wallet" and "Devnet", "Genesis hash": nothing is read from the program
 * and nothing is signed or sent until the endpoint's genesis hash is confirmed
 * as devnet's. When it is another cluster's or cannot be read, every list, page
 * and action says so. Checked for every method of the gateway, by what reached
 * the transport, the app's own reads and the wallet: nothing.
 */

import type { Address } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import { createDevnetGateway } from "../../src/chain/devnet/devnet-gateway.ts";
import type { DevnetPreviewRpc } from "../../src/chain/devnet/rpc.ts";
import { ChainError } from "../../src/chain/errors.ts";
import {
  adapterWorld,
  createInput,
  DEVNET_GENESIS,
  OTHER_GENESIS,
  rejection,
  SOLUTION,
  setupAdapterEnv,
} from "../helpers/adapter/world.ts";

setupAdapterEnv();

type Case = "other-cluster" | "unreadable";

async function arrange(hash: Case | "devnet") {
  const w = await adapterWorld();
  const [creator, solver] = await Promise.all([w.actor("creator"), w.actor("solver")]);
  // A real bounty and a real commit, made while the endpoint was devnet.
  const gw = w.gateway();
  const created = await gw.createBounty(createInput(), { signer: creator.signer });
  await gw.commit({ bounty: created.bounty, solution: SOLUTION }, { signer: solver.signer });
  gw.dispose();
  const mint = (await w.actor("mint")).address;
  w.genesis.hash =
    hash === "devnet" ? DEVNET_GENESIS : hash === "other-cluster" ? OTHER_GENESIS : null;
  w.net.clearLog();
  w.appReads.clock = 0;
  w.appReads.balance = 0;
  const askedBefore = creator.asked() + solver.asked();
  return { w, creator, solver, created, mint, askedBefore, fresh: w.gateway() };
}

type Arranged = Awaited<ReturnType<typeof arrange>>;

const METHODS: readonly [string, (a: Arranged) => Promise<unknown>][] = [
  ["getClock", (a) => a.fresh.getClock()],
  ["getAsset", (a) => a.fresh.getAsset(a.mint)],
  ["getBalances", (a) => a.fresh.getBalances(a.creator.address)],
  ["listBounties", (a) => a.fresh.listBounties()],
  ["listBounties with a filter", (a) => a.fresh.listBounties({ creator: a.creator.address })],
  ["getBounty", (a) => a.fresh.getBounty(a.created.bounty)],
  ["getBountyStatus", (a) => a.fresh.getBountyStatus(a.created.bounty)],
  ["getSolverStatus", (a) => a.fresh.getSolverStatus(a.created.bounty, a.solver.address)],
  ["listSolverStatuses", (a) => a.fresh.listSolverStatuses(a.solver.address)],
  ["createBounty", (a) => a.fresh.createBounty(createInput(), { signer: a.creator.signer })],
  [
    "commit",
    (a) =>
      a.fresh.commit({ bounty: a.created.bounty, solution: SOLUTION }, { signer: a.solver.signer }),
  ],
  ["reveal", (a) => a.fresh.reveal({ bounty: a.created.bounty }, { signer: a.solver.signer })],
  ["claim", (a) => a.fresh.claim({ bounty: a.created.bounty }, { signer: a.solver.signer })],
  [
    "closeBounty",
    (a) => a.fresh.closeBounty({ bounty: a.created.bounty }, { signer: a.creator.signer }),
  ],
  [
    "closeSubmission",
    (a) => a.fresh.closeSubmission({ bounty: a.created.bounty }, { signer: a.solver.signer }),
  ],
];

describe.each(["other-cluster", "unreadable"] as const)("the endpoint is %s", (which) => {
  it.each(METHODS)(
    "%s sends no request about the program, reads nothing and signs nothing",
    async (_name, call) => {
      const a = await arrange(which);
      const error = await rejection(call(a));
      expect(error).toBeInstanceOf(ChainError);
      const detail = (error as ChainError).detail;
      // It says so: a network failure of the read of the genesis hash, not a result.
      expect(detail.kind).toBe("network");
      expect(a.w.net.total()).toBe(0);
      expect(a.w.appReads.clock).toBe(0);
      expect(a.w.appReads.balance).toBe(0);
      expect(a.creator.asked() + a.solver.asked()).toBe(a.askedBefore);
      expect(a.w.bountiesOnChain()).toHaveLength(1);
    },
  );

  it("says why: another cluster's genesis hash is named, an unreadable one is not mistaken for devnet", async () => {
    const a = await arrange(which);
    const error = await rejection(a.fresh.listBounties());
    const detail = (error as ChainError).detail;
    if (detail.kind !== "network") throw new Error("expected a network error");
    if (which === "other-cluster") expect(detail.raw).toContain(OTHER_GENESIS);
    else expect(detail.reason).toBe("unreachable");
  });

  it("proveAndSubmit reads and signs nothing either: it says why, as a network error (spec 8 'Genesis hash')", async () => {
    const a = await arrange(which);
    const error = await rejection(
      a.fresh.proveAndSubmit(
        { bounty: a.created.bounty, solution: SOLUTION },
        { signer: a.solver.signer },
      ),
    );
    const detail = (error as ChainError).detail;
    expect(detail.kind).toBe("network");
    if (detail.kind !== "network") throw new Error("expected a network error");
    if (which === "other-cluster") expect(detail.raw).toContain(OTHER_GENESIS);
    else expect(detail.reason).toBe("unreachable");
    expect(a.w.net.total()).toBe(0);
    expect(a.w.appReads.clock).toBe(0);
  });

  it("listAssets does not read the program", async () => {
    const a = await arrange(which);
    await a.fresh.listAssets().catch(() => undefined);
    expect(a.w.net.total()).toBe(0);
    expect(a.w.appReads.clock).toBe(0);
  });

  it("a clock subscription and a change subscription read nothing and never call their listeners", async () => {
    const a = await arrange(which);
    const onClock = vi.fn();
    const onChange = vi.fn();
    const offClock = a.fresh.subscribeClock(onClock);
    const offChange = a.fresh.subscribeChanges(onChange);
    await new Promise((resolve) => setTimeout(resolve, 50));
    offClock();
    offChange();
    expect(onClock).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(a.w.net.total()).toBe(0);
    expect(a.w.appReads.clock).toBe(0);
  });
});

describe("devnet's own genesis hash", () => {
  it.each(METHODS.filter(([name]) => name !== "createBounty" && name !== "reveal"))(
    "%s goes out once the hash is devnet's (the gate is the only thing that held it back)",
    async (_name, call) => {
      const a = await arrange("devnet");
      await call(a).catch(() => undefined);
      expect(a.w.net.total() + a.w.appReads.clock + a.w.appReads.balance).toBeGreaterThan(0);
    },
  );

  it("an endpoint that turns out to be devnet after one failed read is used from then on", async () => {
    const a = await arrange("unreadable");
    await rejection(a.fresh.listBounties());
    expect(a.w.net.total()).toBe(0);
    a.w.genesis.hash = DEVNET_GENESIS;
    expect(await a.fresh.listBounties()).toHaveLength(1);
  });
});

describe("through the gateway's own check of the endpoint", () => {
  function rpcAnswering(hash: string | Error): { rpc: DevnetPreviewRpc; calls: () => number } {
    let calls = 0;
    const rpc = {
      getGenesisHash: () => ({
        send: async () => {
          calls++;
          if (hash instanceof Error) throw hash;
          return hash;
        },
      }),
    } as unknown as DevnetPreviewRpc;
    return { rpc, calls: () => calls };
  }

  it.each([
    ["another cluster's hash", OTHER_GENESIS],
    ["a failed read of it", new TypeError("fetch failed")],
  ] as const)(
    "%s: no request about the program goes out, whatever is asked",
    async (_label, answer) => {
      const w = await adapterWorld();
      const { rpc, calls } = rpcAnswering(answer);
      const [creator, solver] = await Promise.all([w.actor("creator"), w.actor("solver")]);
      const gw = createDevnetGateway({
        rpc,
        transport: w.net.transport,
        scheduler: w.base.scheduler,
        storage: w.storage,
      });
      const bounty = "11111111111111111111111111111112" as Address;
      for (const call of [
        () => gw.listBounties(),
        () => gw.getBounty(bounty),
        () => gw.getSolverStatus(bounty, solver.address),
        () => gw.commit({ bounty, solution: SOLUTION }, { signer: solver.signer }),
        () => gw.createBounty(createInput(), { signer: creator.signer }),
        () => gw.getClock(),
      ]) {
        expect((await rejection(call())) instanceof ChainError).toBe(true);
      }
      expect(calls()).toBeGreaterThan(0);
      expect(w.net.total()).toBe(0);
      expect(creator.asked() + solver.asked()).toBe(0);
      gw.dispose();
    },
  );
});
