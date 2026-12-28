/**
 * `useChainQuery`'s `retry` (spec 8: a failed read shows a state with "Try
 * again"): after a failed read it clears the error and reads again; when the
 * gateway itself failed to load, it asks `loadGateway` again.
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainGateway } from "../../src/chain/gateway.ts";

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const api = {
    state: { gateway: null as unknown, error: null as unknown },
    loadGateway: (() => Promise.resolve(null)) as (...args: unknown[]) => Promise<unknown>,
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
  useGatewayState: () => {
    return useSyncExternalStore(
      store.subscribe,
      () => store.state,
      () => store.state,
    ) as { gateway: ChainGateway | null; error: unknown };
  },
  loadGateway: (...args: unknown[]) => store.loadGateway(...args),
}));

const { useChainQuery } = await import("../../src/features/bounty/hooks.ts");

function fakeGateway(onChanges?: (listener: () => void) => void): ChainGateway {
  return {
    getClock: async () => ({ unixTimestamp: 1_000, finalizedUnixTimestamp: 990 }),
    subscribe: () => () => {},
    subscribeClock: () => () => {},
    subscribeChanges: (listener: () => void) => {
      onChanges?.(listener);
      return () => {};
    },
  } as unknown as ChainGateway;
}

beforeEach(() => {
  store.loadGateway = vi.fn(() => Promise.resolve(fakeGateway()));
  store.set({ gateway: null, error: null });
});

describe("useChainQuery retry", () => {
  it("reads once the gateway is there, and a key of null waits", async () => {
    store.set({ gateway: fakeGateway(), error: null });
    const fetcher = vi.fn(async () => "value");
    const waiting = renderHook(() => useChainQuery(null, fetcher));
    expect(waiting.result.current.loading).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await waitFor(() => expect(result.current.data).toBe("value"));
    expect(result.current.error).toBeNull();
  });

  it("reads again when the gateway reports a change by another actor", async () => {
    let report: (() => void) | null = null;
    store.set({
      gateway: fakeGateway((listener) => {
        report = listener;
      }),
      error: null,
    });
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockResolvedValueOnce("before").mockResolvedValue("after");
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await waitFor(() => expect(result.current.data).toBe("before"));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(report).not.toBeNull();
    act(() => (report as unknown as () => void)());
    await waitFor(() => expect(result.current.data).toBe("after"), { timeout: 3000 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("after a failed read, retry() clears the error and reads again", async () => {
    store.set({ gateway: fakeGateway(), error: null });
    const boom = new Error("read failed");
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockRejectedValueOnce(boom).mockResolvedValue("second read");
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await waitFor(() => expect(result.current.error).toBe(boom));
    expect(result.current.data).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);

    act(() => result.current.retry());
    // The error is gone at once, before the new read answers.
    expect(result.current.error).toBeNull();
    await waitFor(() => expect(result.current.data).toBe("second read"));
    expect(result.current.error).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    // The gateway was there, so it was not loaded again.
    expect(store.loadGateway).not.toHaveBeenCalled();
  });

  it("a read that fails again after retry shows the error again", async () => {
    store.set({ gateway: fakeGateway(), error: null });
    const first = new Error("first");
    const second = new Error("second");
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockRejectedValueOnce(first).mockRejectedValueOnce(second);
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await waitFor(() => expect(result.current.error).toBe(first));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.error).toBe(second));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("when the gateway failed to load, retry() calls loadGateway again, and the read follows once it is there", async () => {
    const loadError = new Error("chunk failed");
    store.set({ gateway: null, error: loadError });
    const fetcher = vi.fn(async () => "after load");
    store.loadGateway = vi.fn(async () => {
      const gateway = fakeGateway();
      store.set({ gateway, error: null });
      return gateway;
    });
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    expect(result.current.error).toBe(loadError);
    expect(fetcher).not.toHaveBeenCalled();

    act(() => result.current.retry());
    expect(store.loadGateway).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.data).toBe("after load"));
    expect(result.current.error).toBeNull();
  });

  it("when the gateway fails to load again, the error stays and retry() can be pressed again", async () => {
    const loadError = new Error("still failing");
    store.set({ gateway: null, error: loadError });
    store.loadGateway = vi.fn(() => Promise.reject(loadError));
    const { result } = renderHook(() => useChainQuery("k", async () => "x"));
    act(() => result.current.retry());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.error).toBe(loadError);
    act(() => result.current.retry());
    expect(store.loadGateway).toHaveBeenCalledTimes(2);
  });
});
