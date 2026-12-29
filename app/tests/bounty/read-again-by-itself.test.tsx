/**
 * Spec 8 "Refreshing": after a failed read a screen reads again by itself 20 seconds later while
 * the page is visible, with or without data on screen, and not while the page is hidden (then
 * once it is visible again). It stops after a success. The "not up to date" notice goes away by
 * itself when a later read works. After an answer that limits the request rate nothing is read
 * for 10 seconds. Chain time and the page's timers are faked.
 */

import { act, renderHook } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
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
}));

const { useChainQuery } = await import("../../src/features/bounty/hooks.ts");

let report: (() => void) | null = null;
const gateway = {
  network: "devnet",
  getClock: async () => ({ unixTimestamp: 1_000, finalizedUnixTimestamp: 990 }),
  subscribe: () => () => {},
  subscribeClock: () => () => {},
  subscribeChanges: (listener: () => void) => {
    report = listener;
    return () => {};
  },
} as unknown as ChainGateway;

function visibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const boom = new Error("read failed");
const rateLimit = () =>
  new ChainError({
    kind: "network",
    reason: "rate-limited",
    raw: "429",
    txId: null,
    mayHaveLanded: false,
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  report = null;
  store.set({ gateway, error: null });
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

describe("after a failed first read, with nothing on screen", () => {
  it("reads again 20 seconds later by itself, and stops after a success", async () => {
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockRejectedValueOnce(boom).mockResolvedValue("there");
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await pass(100);
    expect(result.current.error).toBe(boom);
    expect(fetcher).toHaveBeenCalledTimes(1);

    await pass(19_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await pass(1_500);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe("there");
    expect(result.current.error).toBeNull();

    // A success ends it: nothing is read for a minute.
    await pass(60_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps reading every 20 seconds while it keeps failing", async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValue(boom);
    renderHook(() => useChainQuery("k", fetcher));
    await pass(100);
    await pass(20_700);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await pass(20_700);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("does not read while the page is hidden, and reads once when it is visible again", async () => {
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockRejectedValueOnce(boom).mockResolvedValue("there");
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await pass(100);
    expect(fetcher).toHaveBeenCalledTimes(1);
    visibility("hidden");
    await pass(90_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe(boom);
    visibility("visible");
    await pass(21_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe("there");
    await pass(60_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("after a failed refresh, with data on screen", () => {
  it("reads again by itself, and the not-up-to-date state goes away although nothing changed", async () => {
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockResolvedValueOnce("before").mockRejectedValueOnce(boom).mockResolvedValue("before");
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await pass(100);
    expect(result.current.data).toBe("before");
    act(() => (report as unknown as () => void)());
    await pass(1_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBe(boom);
    expect(result.current.data).toBe("before");

    await pass(21_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
    expect(result.current.data).toBe("before");
    await pass(60_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("does not read while hidden", async () => {
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockResolvedValueOnce("before").mockRejectedValueOnce(boom).mockResolvedValue("after");
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await pass(100);
    act(() => (report as unknown as () => void)());
    await pass(1_000);
    expect(result.current.error).toBe(boom);
    visibility("hidden");
    await pass(90_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    visibility("visible");
    await pass(21_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
  });
});

describe("after an answer that limits the request rate", () => {
  it("nothing is read for 10 seconds, and a read follows by itself", async () => {
    const fetcher = vi.fn<() => Promise<string>>();
    fetcher.mockRejectedValueOnce(rateLimit()).mockResolvedValue("there");
    const { result } = renderHook(() => useChainQuery("k", fetcher));
    await pass(100);
    expect(result.current.error).toBeInstanceOf(ChainError);
    // A change reported by the chain does not start a read inside the hold.
    act(() => (report as unknown as () => void)());
    await pass(9_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await pass(12_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe("there");
  });
});
