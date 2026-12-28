/**
 * Query keys include the network (spec 8, hooks.ts): data read on one network
 * is never shown on the other. The gateway store is replaced by one the test
 * drives, so the network of "the gateway now" changes exactly when the test
 * says.
 */

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainGateway } from "../../src/chain/gateway.ts";

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const api = {
    state: { gateway: null as unknown, error: null as unknown },
    set(next: { gateway: unknown; error: unknown }) {
      api.state = next;
      for (const l of listeners) l();
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return api;
});

vi.mock("../../src/features/wallet/gateway.ts", () => ({
  useGatewayState: () =>
    useSyncExternalStore(
      store.subscribe,
      () => store.state,
      () => store.state,
    ) as { gateway: ChainGateway | null; error: unknown },
  loadGateway: () => Promise.resolve(null),
  // What the endpoint gate reads: the selected network, here the one of the gateway in the store.
  DEFAULT_NETWORK: "devnet",
  getNetwork: () => (store.state.gateway as { network?: string } | null)?.network ?? "simulation",
  subscribeNetwork: store.subscribe,
}));

const hooks = await import("../../src/features/bounty/hooks.ts");

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function gatewayOn(network: "simulation" | "devnet", overrides: Partial<ChainGateway> = {}) {
  return {
    network,
    getClock: async () => ({ unixTimestamp: 1_000, finalizedUnixTimestamp: 990 }),
    subscribe: () => () => {},
    subscribeClock: () => () => {},
    subscribeChanges: () => () => {},
    ...overrides,
  } as unknown as ChainGateway;
}

beforeEach(() => store.set({ gateway: null, error: null }));
afterEach(cleanup);

function put(next: { gateway: unknown; error: unknown }) {
  act(() => store.set(next));
}

describe("a query's data belongs to the network it was read on", () => {
  it("the simulation's data is not shown once devnet's gateway is current, and is not back before it answers", async () => {
    store.set({ gateway: gatewayOn("simulation"), error: null });
    const { result } = renderHook(() =>
      hooks.useChainQuery("k", async (g) => `read on ${g.network}`),
    );
    await waitFor(() => expect(result.current.data).toBe("read on simulation"));

    put({ gateway: gatewayOn("devnet"), error: null });
    // Same key, other network: the old data is gone at once, not shown while devnet's is read.
    expect(result.current.data).toBeUndefined();
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.data).toBe("read on devnet"));
  });

  it("devnet's data is not shown on the simulation either", async () => {
    store.set({ gateway: gatewayOn("devnet"), error: null });
    const { result } = renderHook(() =>
      hooks.useChainQuery("k", async (g) => `read on ${g.network}`),
    );
    await waitFor(() => expect(result.current.data).toBe("read on devnet"));

    put({ gateway: gatewayOn("simulation"), error: null });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toBe("read on simulation"));
  });

  it("while the new network's gateway is loading, no network's data is shown", async () => {
    store.set({ gateway: gatewayOn("simulation"), error: null });
    const { result } = renderHook(() => hooks.useChainQuery("k", async () => "data"));
    await waitFor(() => expect(result.current.data).toBe("data"));
    put({ gateway: null, error: null });
    expect(result.current.data).toBeUndefined();
    put({ gateway: gatewayOn("simulation"), error: null });
    await waitFor(() => expect(result.current.data).toBe("data"));
  });

  it("a slow read of the old network that finishes after the switch is not shown", async () => {
    const slow = deferred<string>();
    store.set({
      gateway: gatewayOn("simulation"),
      error: null,
    });
    const { result } = renderHook(() =>
      hooks.useChainQuery("k", (g) =>
        g.network === "simulation" ? slow.promise : Promise.resolve("devnet data"),
      ),
    );
    put({ gateway: gatewayOn("devnet"), error: null });
    await waitFor(() => expect(result.current.data).toBe("devnet data"));
    await act(async () => {
      slow.resolve("simulation data");
      await Promise.resolve();
    });
    expect(result.current.data).toBe("devnet data");
  });
});

describe("the hooks' own keys", () => {
  it("useBounties shows the simulation's list on the simulation only", async () => {
    const listBounties = vi.fn(async () => [] as never);
    store.set({ gateway: gatewayOn("simulation", { listBounties }), error: null });
    const { result } = renderHook(() => hooks.useBounties(undefined));
    await waitFor(() => expect(result.current.data).toEqual([]));
    put({
      gateway: gatewayOn("devnet", { listBounties: () => new Promise(() => {}) }),
      error: null,
    });
    expect(result.current.data).toBeUndefined();
  });

  it("useBalances for one address on one network is not shown for the same address on the other", async () => {
    const owner = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X" as never;
    store.set({
      gateway: gatewayOn("simulation", {
        getBalances: async () => ({ owner, lamports: 123n, tokens: [] }),
      }),
      error: null,
    });
    const { result } = renderHook(() => hooks.useBalances(owner));
    await waitFor(() => expect(result.current.data?.lamports).toBe(123n));
    put({
      gateway: gatewayOn("devnet", { getBalances: () => new Promise(() => {}) }),
      error: null,
    });
    expect(result.current.data).toBeUndefined();
  });

  it("an error read on one network is not shown on the other", async () => {
    store.set({
      gateway: gatewayOn("simulation"),
      error: null,
    });
    const { result } = renderHook(() =>
      hooks.useChainQuery("k", async (g) => {
        if (g.network === "simulation") throw new Error("simulation failed");
        return "devnet ok";
      }),
    );
    await waitFor(() => expect((result.current.error as Error)?.message).toBe("simulation failed"));
    put({ gateway: gatewayOn("devnet"), error: null });
    await waitFor(() => expect(result.current.data).toBe("devnet ok"));
    expect(result.current.error).toBeNull();
  });
});
