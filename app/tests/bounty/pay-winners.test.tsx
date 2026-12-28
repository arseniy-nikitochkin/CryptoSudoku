/**
 * "Pay the unpaid winners" (spec 8 creator mode: "Unpaid winners can be paid
 * from here"): every payable winner is claimed on its own, one failure does
 * not stop the others, the result says who was paid, who failed and whether
 * the bounty then closed (5.3 `close_bounty_*`: it closes once every winner is
 * paid).
 */

import { getAddressDecoder } from "@solana/kit";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import type { Address, BountyView, Signer } from "../../src/chain/types.ts";

const state = vi.hoisted(() => ({ gateway: null as unknown }));

vi.mock("../../src/features/wallet/gateway.ts", () => ({
  loadGateway: () => Promise.resolve(state.gateway),
  useGatewayState: () => ({ gateway: state.gateway, error: null }),
  // What the endpoint gate reads: the selected network, here the gateway's.
  DEFAULT_NETWORK: "devnet",
  getNetwork: () => (state.gateway as { network?: string } | null)?.network ?? "simulation",
  subscribeNetwork: () => () => {},
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => SIGNER,
}));

const addr = (seed: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(seed));
const BOUNTY = addr(1);
const CREATOR = addr(2);
const [A, B, C, D] = [addr(10), addr(11), addr(12), addr(13)];
const SIGNER = { address: CREATOR, kind: "demo", label: "c", network: "simulation" } as Signer;

const { useCreatorActions } = await import("../../src/features/bounty/actions.ts");

type Winner = { solver: Address | null; paid: boolean; claimableNow: boolean };
const winner = (solver: Address | null, over: Partial<Winner> = {}): Winner => ({
  solver,
  paid: false,
  claimableNow: true,
  ...over,
});

function view(winners: Winner[], status: { accountOpen: boolean; unpaidWinners: number }) {
  return { account: { address: BOUNTY }, winners, status } as unknown as BountyView;
}

const claimFailure = new ChainError({
  kind: "program",
  error: "NotVerified",
  code: 6027,
  instruction: "claim_sol",
  instructionIndex: 0,
  checkId: "verified",
  landed: false,
  txId: "tx",
  signature: null,
  slot: null,
});

function fakeGateway(opts: {
  before: BountyView;
  after: BountyView;
  claim?: (solver: Address) => Promise<unknown>;
  close?: () => Promise<{ closed: boolean }>;
}) {
  const getBounty = vi.fn();
  getBounty.mockResolvedValueOnce(opts.before).mockResolvedValue(opts.after);
  const claim = vi.fn(async ({ solver }: { solver: Address }) =>
    opts.claim ? opts.claim(solver) : {},
  );
  const closeBounty = vi.fn(opts.close ?? (async () => ({ closed: true })));
  state.gateway = { network: "simulation", getBounty, claim, closeBounty };
  return { getBounty, claim, closeBounty };
}

async function pay() {
  const hook = renderHook(() => useCreatorActions({ account: { address: BOUNTY } } as BountyView));
  await act(async () => {
    await hook.result.current.pay.run();
  });
  const s = hook.result.current.pay.state;
  if (s.status !== "done") throw new Error(`pay ended ${s.status}`);
  return s.result;
}

beforeEach(() => {
  state.gateway = null;
});

describe("pay the unpaid winners", () => {
  it("continues past a failed claim and reports who was paid and who failed", async () => {
    const g = fakeGateway({
      before: view([winner(A), winner(B), winner(C)], { accountOpen: true, unpaidWinners: 3 }),
      after: view([], { accountOpen: true, unpaidWinners: 1 }),
      claim: async (solver) => {
        if (solver === B) throw claimFailure;
        return {};
      },
    });
    const result = await pay();
    expect(g.claim.mock.calls.map(([input]) => input.solver)).toEqual([A, B, C]);
    expect(result.paid).toEqual([A, C]);
    expect(result.failed).toEqual([{ solver: B, error: claimFailure }]);
    // One winner is still unpaid, so the bounty is not closed.
    expect(result.closed).toBe(false);
    expect(result.closeError).toBeNull();
    expect(g.closeBounty).not.toHaveBeenCalled();
  });

  it("closes the bounty when nothing is left unpaid, and says so", async () => {
    const g = fakeGateway({
      before: view([winner(A), winner(B)], { accountOpen: true, unpaidWinners: 2 }),
      after: view([], { accountOpen: true, unpaidWinners: 0 }),
    });
    const result = await pay();
    expect(result.paid).toEqual([A, B]);
    expect(result.failed).toEqual([]);
    expect(result.closed).toBe(true);
    expect(g.closeBounty).toHaveBeenCalledTimes(1);
  });

  it("does not close a bounty whose account is already closed", async () => {
    const g = fakeGateway({
      before: view([winner(A)], { accountOpen: true, unpaidWinners: 1 }),
      after: view([], { accountOpen: false, unpaidWinners: 0 }),
    });
    const result = await pay();
    expect(result.closed).toBe(false);
    expect(g.closeBounty).not.toHaveBeenCalled();
  });

  it("skips winners that are paid, not claimable yet, or unknown", async () => {
    const g = fakeGateway({
      before: view(
        [
          winner(A, { paid: true }),
          winner(B, { claimableNow: false }),
          winner(null),
          winner(C),
          winner(D),
        ],
        { accountOpen: true, unpaidWinners: 3 },
      ),
      after: view([], { accountOpen: true, unpaidWinners: 1 }),
    });
    const result = await pay();
    expect(g.claim.mock.calls.map(([input]) => input.solver)).toEqual([C, D]);
    expect(result.paid).toEqual([C, D]);
  });

  it("a close that fails is reported as closeError, and the payments stay reported", async () => {
    const closeFailure = new ChainError({
      kind: "precheck",
      error: "CloseNotAllowed",
      instruction: "close_bounty_sol",
      checkId: "phase",
    });
    fakeGateway({
      before: view([winner(A)], { accountOpen: true, unpaidWinners: 1 }),
      after: view([], { accountOpen: true, unpaidWinners: 0 }),
      close: async () => {
        throw closeFailure;
      },
    });
    const result = await pay();
    expect(result.paid).toEqual([A]);
    expect(result.closed).toBe(false);
    expect(result.closeError).toBe(closeFailure);
  });

  it("a cancelled signature stops the rest and nothing is closed", async () => {
    const cancelled = new ChainError({ kind: "cancelled" });
    const g = fakeGateway({
      before: view([winner(A), winner(B), winner(C)], { accountOpen: true, unpaidWinners: 3 }),
      after: view([], { accountOpen: true, unpaidWinners: 0 }),
      claim: async (solver) => {
        if (solver === B) throw cancelled;
        return {};
      },
    });
    const result = await pay();
    expect(g.claim.mock.calls.map(([input]) => input.solver)).toEqual([A, B]);
    expect(result.paid).toEqual([A]);
    expect(result.failed).toEqual([{ solver: B, error: cancelled }]);
    expect(result.closed).toBe(false);
    expect(g.closeBounty).not.toHaveBeenCalled();
    // The bounty was read once, before paying; not again for a close.
    expect(g.getBounty).toHaveBeenCalledTimes(1);
  });
});
