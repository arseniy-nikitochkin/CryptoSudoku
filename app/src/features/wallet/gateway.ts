import { useEffect, useSyncExternalStore } from "react";
import type { ChainGateway } from "../../chain/index.ts";
import { preloadable } from "../../lib/preload.ts";

/*
 * The app's access to the chain gateway (spec 8). The gateway keeps its world
 * in the browser, so it is created only there, as its own chunk, and only when
 * a screen needs chain data. This module is light: it holds a store and two
 * loaders, and imports the gateway lazily. It must import nothing from
 * src/chain/ but types: the header loads it on every page, and the chain
 * modules (the program's check catalogue among them) belong in their own chunk.
 */

type GatewayState = { gateway: ChainGateway | null; error: unknown };

const SERVER_STATE: GatewayState = { gateway: null, error: null };
const listeners = new Set<() => void>();
const loadedCallbacks = new Set<(gateway: ChainGateway) => void>();
let state: GatewayState = SERVER_STATE;
let loading: Promise<ChainGateway> | null = null;

function set(next: GatewayState) {
  state = next;
  for (const listener of listeners) listener();
}

/** Creates the simulation once and publishes it; later calls share the same load. */
export function loadGateway(): Promise<ChainGateway> {
  if (state.gateway) return Promise.resolve(state.gateway);
  loading ??= import("../../chain/index.ts")
    .then(({ getChainGateway }) => getChainGateway("simulation"))
    .then(
      (gateway) => {
        set({ gateway, error: null });
        const callbacks = [...loadedCallbacks];
        loadedCallbacks.clear();
        for (const callback of callbacks) callback(gateway);
        return gateway;
      },
      (error: unknown) => {
        loading = null;
        set({ gateway: null, error });
        throw error;
      },
    );
  return loading;
}

/** Runs `callback` once the gateway exists (at once if it does). */
export function whenGatewayLoaded(callback: (gateway: ChainGateway) => void): void {
  if (state.gateway) callback(state.gateway);
  else loadedCallbacks.add(callback);
}

/** The gateway if it exists now. */
export function getLoadedGateway(): ChainGateway | null {
  return state.gateway;
}

/** The chain chunk, warmed while idle and on intent. Does not create the world. */
export const chainChunk = preloadable(() => import("../../chain/simulated/simulated-gateway.ts"));

/**
 * Creates the world ahead of use, for controls that lead to chain data. Give it to
 * `intentHandlers` only: it is not part of the idle warm-up, which loads the chunk alone.
 */
export const warmGateway = preloadable(async () => {
  await loadGateway();
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const getSnapshot = () => state;
const getServerSnapshot = () => SERVER_STATE;

/**
 * The gateway, or null on the server and until it has loaded. Calling it asks
 * for the gateway to be created, so use it only on screens that show chain data.
 */
export function useGatewayState(): GatewayState {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => {
    loadGateway().catch(() => {
      // The error is in the store.
    });
  }, []);
  return current;
}

/** The gateway, or null while it is not there. */
export function useGateway(): ChainGateway | null {
  return useGatewayState().gateway;
}

/** The gateway if something already loaded it; never asks for one. */
export function useGatewayIfLoaded(): ChainGateway | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot).gateway;
}
