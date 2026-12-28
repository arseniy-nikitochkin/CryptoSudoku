/**
 * React access to the activity stores. Nothing chain-related runs on the
 * server (spec 8): before hydration these return the empty model and no
 * clock, and the views render their skeletons at final size.
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  type ChainClock,
  type ChainGateway,
  type GatewayKind,
  getChainGateway,
  isBrowser,
} from "../../chain/index.ts";
import { type ActivityState, createActivityState } from "./model.ts";
import type { ActivityStore, ClockStore } from "./store.ts";

const EMPTY: ActivityState = createActivityState();
const noSubscribe = () => () => {};

/**
 * The app-wide gateway of `kind` once it has loaded in the browser; null
 * before, on the server, and for a null kind, which asks for none.
 */
export function useChainGateway(kind: GatewayKind | null = "simulation"): ChainGateway | null {
  const [loaded, setLoaded] = useState<{ kind: GatewayKind; gateway: ChainGateway } | null>(null);
  useEffect(() => {
    if (!isBrowser() || kind === null) return;
    let live = true;
    getChainGateway(kind).then(
      (gateway) => {
        if (live) setLoaded({ kind, gateway });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [kind]);
  return loaded !== null && loaded.kind === kind ? loaded.gateway : null;
}

/** The folded model of a store; the empty model without one. */
export function useActivityState(store: ActivityStore | null): ActivityState {
  return useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    store ? store.getState : () => EMPTY,
    () => EMPTY,
  );
}

/** The chain's clock, or null until it is known. */
export function useChainClock(store: ClockStore | null): ChainClock | null {
  return useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    store ? store.getClock : () => null,
    () => null,
  );
}

const symbolCache = new WeakMap<ChainGateway, Promise<ReadonlyMap<string, string>>>();
const NO_SYMBOLS: ReadonlyMap<string, string> = new Map();

/** Token symbols by mint, read once per gateway, for the narrator's amounts. */
export function useAssetSymbols(gateway: ChainGateway | null): ReadonlyMap<string, string> {
  const [symbols, setSymbols] = useState<ReadonlyMap<string, string>>(NO_SYMBOLS);
  useEffect(() => {
    if (!gateway) return;
    let live = true;
    let pending = symbolCache.get(gateway);
    if (!pending) {
      pending = gateway.listAssets().then(
        (assets) => {
          const map = new Map<string, string>();
          for (const a of assets) if (a.kind !== "sol") map.set(a.mint, a.symbol);
          return map;
        },
        () => NO_SYMBOLS,
      );
      symbolCache.set(gateway, pending);
    }
    pending.then((map) => {
      if (live) setSymbols(map);
    });
    return () => {
      live = false;
    };
  }, [gateway]);
  return symbols;
}

/** True after hydration, false during server rendering and the first client render. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
}
