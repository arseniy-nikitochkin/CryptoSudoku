/**
 * No reload by itself while an action the user started runs (spec 8 "After a
 * deploy"): a reload would stop the resends of what was signed. On either
 * network, also after the screen that started the action is gone; a reload again
 * once it has ended, whether it succeeded, failed or was cancelled. The rule for
 * unsaved digits still holds beside it.
 */

import { getAddressDecoder } from "@solana/kit";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import type { Address, Signer } from "../../src/chain/types.ts";

const state = vi.hoisted(() => ({ gateway: null as unknown, signer: null as unknown }));

vi.mock("../../src/features/wallet/gateway.ts", () => ({
  loadGateway: () => Promise.resolve(state.gateway),
  useGatewayState: () => ({ gateway: state.gateway, error: null }),
  DEFAULT_NETWORK: "devnet",
  getNetwork: () => (state.gateway as { network?: string } | null)?.network ?? "simulation",
  subscribeNetwork: () => () => {},
}));
vi.mock("../../src/features/wallet/signer.ts", () => ({
  useSigner: () => state.signer,
}));

// The count of running actions is module state: every test loads fresh copies of the modules,
// so that an action left running by one test cannot hold the reload off in the next.
let useSolverActions: typeof import("../../src/features/bounty/actions.ts").useSolverActions;
let useCreatorActions: typeof import("../../src/features/bounty/actions.ts").useCreatorActions;
let installStaleBuildReload: typeof import("../../src/lib/staleBuild.ts").installStaleBuildReload;

const addr = (seed: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(seed));
const BOUNTY = addr(1);
const SOLVER = addr(2);
const OTHER = addr(3);
const signerOf = (address: Address, network: string) =>
  ({ address, kind: "demo", label: "x", network }) as Signer;

let reload: ReturnType<typeof vi.fn>;
let uninstall: () => void;
function fire(): Event {
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  vi.resetModules();
  ({ useSolverActions, useCreatorActions } = await import("../../src/features/bounty/actions.ts"));
  ({ installStaleBuildReload } = await import("../../src/lib/staleBuild.ts"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
  sessionStorage.clear();
  reload = vi.fn();
  Object.defineProperty(window.location, "reload", { configurable: true, value: reload });
  uninstall = installStaleBuildReload();
});
afterEach(() => {
  uninstall();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

/** A gateway whose actions wait until the test settles them. */
function gatedGateway(network: "simulation" | "devnet") {
  let settle: { resolve(v?: unknown): void; reject(e: unknown): void } = {
    resolve() {},
    reject() {},
  };
  const wait = () =>
    new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
  const gateway = {
    network,
    commit: vi.fn(wait),
    reveal: vi.fn(wait),
    claim: vi.fn(wait),
    closeSubmission: vi.fn(wait),
    getBounty: vi.fn(async () => ({ account: { address: BOUNTY }, winners: [], status: {} })),
    closeBounty: vi.fn(wait),
  };
  state.gateway = gateway;
  return { gateway, settle: () => settle };
}

const cancelled = () => new ChainError({ kind: "cancelled" });
const failed = () =>
  new ChainError({
    kind: "client-check",
    check: "x",
    raw: "refused",
    instruction: null,
  });

const ENDINGS = [
  ["succeeds", (s: ReturnType<typeof gatedGateway>) => s.settle().resolve({})],
  ["fails", (s: ReturnType<typeof gatedGateway>) => s.settle().reject(failed())],
  ["is cancelled", (s: ReturnType<typeof gatedGateway>) => s.settle().reject(cancelled())],
] as const;

describe.each(["simulation", "devnet"] as const)("on %s", (network) => {
  beforeEach(() => {
    state.signer = signerOf(SOLVER, network);
  });

  async function start() {
    const g = gatedGateway(network);
    const hook = renderHook(() => useSolverActions(BOUNTY));
    let running: Promise<unknown> = Promise.resolve();
    await act(async () => {
      running = hook.result.current.commit.run(new Uint8Array(16), null);
      await Promise.resolve();
    });
    expect(g.gateway.commit).toHaveBeenCalledTimes(1);
    return { g, hook, running: () => running };
  }

  it("a preload error while the action runs does not reload, and leaves the event to the screen", async () => {
    const { g, hook, running } = await start();
    const event = fire();
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(sessionStorage.getItem("sb:stale-reload-at")).toBeNull();
    await act(async () => {
      g.settle().resolve({});
      await running();
    });
    hook.unmount();
  });

  it("still not after the screen that started it is gone", async () => {
    const { g, hook, running } = await start();
    hook.unmount();
    fire();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
      g.settle().resolve({});
      await running();
    });
  });

  for (const [ending, end] of ENDINGS) {
    it(`reloads again once the action ${ending}`, async () => {
      const { g, hook, running } = await start();
      fire();
      expect(reload).not.toHaveBeenCalled();
      await act(async () => {
        end(g);
        await running();
      });
      fire();
      expect(reload).toHaveBeenCalledTimes(1);
      hook.unmount();
    });

    it(`reloads again once the action ${ending} after its screen is gone`, async () => {
      const { g, hook, running } = await start();
      hook.unmount();
      await act(async () => {
        end(g);
        await running();
      });
      fire();
      expect(reload).toHaveBeenCalledTimes(1);
    });
  }

  it("counts every kind of action the user starts: reveal, claim, closing a submission, closing and paying as creator", async () => {
    for (const kind of ["reveal", "claim", "closeSubmission"] as const) {
      const g = gatedGateway(network);
      const hook = renderHook(() => useSolverActions(BOUNTY));
      let running: Promise<unknown> = Promise.resolve();
      await act(async () => {
        running =
          kind === "reveal" ? hook.result.current.reveal.run() : hook.result.current[kind].run();
        await Promise.resolve();
      });
      expect(g.gateway[kind]).toHaveBeenCalledTimes(1);
      fire();
      expect(reload, kind).not.toHaveBeenCalled();
      await act(async () => {
        g.settle().resolve({});
        await running;
      });
      hook.unmount();
    }
    const g = gatedGateway(network);
    state.signer = signerOf(SOLVER, network);
    const hook = renderHook(() => useCreatorActions({ account: { address: BOUNTY } } as never));
    let running: Promise<unknown> = Promise.resolve();
    await act(async () => {
      running = hook.result.current.close.run();
      await Promise.resolve();
    });
    expect(g.gateway.closeBounty).toHaveBeenCalledTimes(1);
    fire();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
      g.settle().resolve({ closed: true });
      await running;
    });
  });

  it("a second press while the first runs does not add a count that never ends", async () => {
    const { g, hook, running } = await start();
    await act(async () => {
      await hook.result.current.commit.run(new Uint8Array(16), null);
    });
    expect(g.gateway.commit).toHaveBeenCalledTimes(1);
    await act(async () => {
      g.settle().resolve({});
      await running();
    });
    fire();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a press with no account runs nothing and does not hold the reload off", async () => {
    state.signer = null;
    gatedGateway(network);
    const hook = renderHook(() => useSolverActions(BOUNTY));
    await act(async () => {
      await hook.result.current.commit.run(new Uint8Array(16), null);
    });
    fire();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("two actions at once: no reload until both have ended", async () => {
    const first = await start();
    // A second action from another account on another screen.
    state.signer = signerOf(OTHER, network);
    const g2 = gatedGateway(network);
    const hook2 = renderHook(() => useSolverActions(addr(9)));
    let running2: Promise<unknown> = Promise.resolve();
    await act(async () => {
      running2 = hook2.result.current.commit.run(new Uint8Array(16), null);
      await Promise.resolve();
    });
    await act(async () => {
      first.g.settle().resolve({});
      await first.running();
    });
    fire();
    expect(reload, "one is still running").not.toHaveBeenCalled();
    await act(async () => {
      g2.settle().resolve({});
      await running2;
    });
    fire();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("the rule for unsaved digits still holds", () => {
  it("no reload while a board holds digits, with no action running", () => {
    const board = document.createElement("div");
    board.setAttribute("data-unsaved", "");
    document.body.append(board);
    const event = fire();
    expect(reload).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("no reload after an action ended while a board still holds digits", async () => {
    state.signer = signerOf(SOLVER, "simulation");
    const g = gatedGateway("simulation");
    const hook = renderHook(() => useSolverActions(BOUNTY));
    let running: Promise<unknown> = Promise.resolve();
    await act(async () => {
      running = hook.result.current.commit.run(new Uint8Array(16), null);
      await Promise.resolve();
    });
    await act(async () => {
      g.settle().resolve({});
      await running;
    });
    const board = document.createElement("div");
    board.setAttribute("data-unsaved", "");
    document.body.append(board);
    fire();
    expect(reload).not.toHaveBeenCalled();
    board.remove();
    fire();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
