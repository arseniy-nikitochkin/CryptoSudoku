import { useEffect, useSyncExternalStore } from "react";
import type { ChainGateway, NetworkName } from "../../chain/index.ts";
import { preloadable } from "../../lib/preload.ts";

/*
 * The app's access to the chain gateway (spec 8). The gateway keeps its world
 * in the browser, so it is created only there, as its own chunk, and only when
 * a screen needs chain data. This module is light: it holds a store and two
 * loaders, and imports the gateway lazily. It must import nothing from
 * src/chain/ but types: the header loads it on every page, and the chain
 * modules (the program's check catalogue among them) belong in their own chunk.
 *
 * The selected network is a state the screens read (`useNetwork`). The
 * gateway is the selected network's. Devnet cannot be selected until the
 * TypeScript SDK (M7) and the devnet deployment (M8) exist (spec 8).
 */

/** A network the app can run on, and whether it can be selected now. */
export interface NetworkOption {
  readonly network: NetworkName;
  readonly available: boolean;
  /** Why it cannot be selected, when it cannot. */
  readonly reason: string | null;
}

/** The networks, in the order a switch shows them (spec 8 "A network switch shows devnet as not yet available"). */
export const NETWORK_OPTIONS: readonly NetworkOption[] = [
  { network: "simulation", available: true, reason: null },
  {
    network: "devnet",
    available: false,
    reason: "Devnet waits for the TypeScript SDK (M7) and the devnet deployment (M8).",
  },
];

let network: NetworkName = "simulation";
const networkListeners = new Set<() => void>();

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

/** The selected network. */
export function getNetwork(): NetworkName {
  return network;
}

/** Hears when the selected network changes. */
export function subscribeNetwork(listener: () => void): () => void {
  networkListeners.add(listener);
  return () => {
    networkListeners.delete(listener);
  };
}

/**
 * Selects the network the app runs on. Throws for a network that is not
 * available. A change drops the previous network's gateway, so screens load
 * the new one, and tells listeners (the signer store drops a signer of
 * another network).
 */
export function selectNetwork(next: NetworkName): void {
  const option = NETWORK_OPTIONS.find((o) => o.network === next);
  if (!option?.available) throw new Error(option?.reason ?? `${next} is not available.`);
  if (next === network) return;
  const previous = network;
  network = next;
  loading = null;
  loadedCallbacks.clear();
  set({ gateway: null, error: null });
  void import("../../chain/index.ts").then(({ releaseChainGateway }) =>
    releaseChainGateway(previous),
  );
  for (const listener of [...networkListeners]) listener();
}

/** The selected network, for screens; "simulation" on the server. */
export function useNetwork(): NetworkName {
  return useSyncExternalStore(subscribeNetwork, getNetwork, () => "simulation");
}

/** Creates the selected network's gateway once and publishes it; later calls share the same load. */
export function loadGateway(): Promise<ChainGateway> {
  if (state.gateway) return Promise.resolve(state.gateway);
  const selected = network;
  loading ??= import("../../chain/index.ts")
    .then(({ getChainGateway }) => getChainGateway(selected))
    .then(
      (gateway): ChainGateway | Promise<ChainGateway> => {
        // The network changed while this loaded: load the selected one instead.
        if (selected !== network) return loadGateway();
        set({ gateway, error: null });
        const callbacks = [...loadedCallbacks];
        loadedCallbacks.clear();
        for (const callback of callbacks) callback(gateway);
        return gateway;
      },
      (error: unknown) => {
        if (selected !== network) return loadGateway();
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
