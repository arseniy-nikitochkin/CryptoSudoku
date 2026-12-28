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
 * The selected network is a state the screens read (`useNetwork`), remembered
 * in this browser's `localStorage` (spec 8 "Network"). The server renders the
 * simulation; the browser restores the remembered network after hydration,
 * through `useSyncExternalStore`'s server snapshot. The gateway is the
 * selected network's. Until the TypeScript SDK (M7) and the devnet deployment
 * (M8) exist, devnet is the preview: balances and the clock only, nothing sent.
 */

/** A network the app can run on, as the switch shows it. */
export interface NetworkOption {
  readonly network: NetworkName;
  readonly available: boolean;
  /** A short tag beside the name, such as "preview". */
  readonly tag: string | null;
  /** Why it cannot be selected, or what selecting it means. */
  readonly reason: string | null;
}

/** What the devnet preview is, in one sentence (spec 8 "Devnet preview before M7 and M8"). */
export const DEVNET_PREVIEW_NOTE =
  "A preview of devnet: this version of the app does not act on devnet yet, so nothing is sent.";

/** The preview's note once the endpoint is confirmed as devnet: then it says what is real. */
export const DEVNET_PREVIEW_NOTE_CONFIRMED =
  "A preview of devnet: the wallet, its SOL balance and the chain's clock are real. This version of the app does not act on devnet yet, so nothing is sent.";

/** The networks, in the order a switch shows them (spec 8 "A network switch offers the simulation and the devnet preview"). */
export const NETWORK_OPTIONS: readonly NetworkOption[] = [
  { network: "simulation", available: true, tag: null, reason: null },
  { network: "devnet", available: true, tag: "preview", reason: DEVNET_PREVIEW_NOTE },
];

/** The `localStorage` key of the selected network. */
export const NETWORK_STORAGE_KEY = "sudoku-bounty:network";

function isNetworkName(value: unknown): value is NetworkName {
  return value === "simulation" || value === "devnet";
}

/** The network remembered in this browser; the simulation on the server and when none is. */
function readStoredNetwork(): NetworkName {
  if (typeof window === "undefined") return "simulation";
  try {
    const value = window.localStorage.getItem(NETWORK_STORAGE_KEY);
    const option = NETWORK_OPTIONS.find((o) => o.network === value);
    return isNetworkName(value) && option?.available ? value : "simulation";
  } catch {
    return "simulation";
  }
}

function writeStoredNetwork(value: NetworkName): void {
  try {
    if (value === "simulation") window.localStorage.removeItem(NETWORK_STORAGE_KEY);
    else window.localStorage.setItem(NETWORK_STORAGE_KEY, value);
  } catch {
    // Storage can be refused; the choice then lasts until the page closes.
  }
}

let network: NetworkName = readStoredNetwork();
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
 * Selects the network the app runs on and remembers it. Throws for a network
 * that is not available. A change makes screens load the new network's
 * gateway, releases devnet's when leaving devnet (the simulation's stays, as
 * the activity dock and the live proof follow it on every network), and tells
 * listeners (the signer store puts in the account remembered for the new
 * network).
 */
export function selectNetwork(next: NetworkName): void {
  const option = NETWORK_OPTIONS.find((o) => o.network === next);
  if (!option?.available) throw new Error(option?.reason ?? `${next} is not available.`);
  if (next === network) return;
  const previous = network;
  network = next;
  writeStoredNetwork(next);
  loading = null;
  loadedCallbacks.clear();
  set({ gateway: null, error: null });
  // The simulation's gateway is also the one the activity dock and the live proof follow,
  // whatever the network, so it stays; devnet's is released when the app leaves devnet.
  if (previous === "devnet") {
    void import("../../chain/index.ts").then(({ releaseChainGateway }) =>
      releaseChainGateway("devnet"),
    );
  }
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
 * for the gateway to be created, and for the new network's after a network
 * change, so use it only on screens that show chain data. With `load: false`
 * it only follows the store and never asks for a gateway: for parts on every
 * page, such as the header, that show chain data only once a screen has
 * loaded it.
 */
export function useGatewayState(options: { readonly load?: boolean } = {}): GatewayState {
  const load = options.load ?? true;
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const selected = useNetwork();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `selected` is not read; a change of it is a network change, after which the new network's gateway is loaded
  useEffect(() => {
    if (!load) return;
    loadGateway().catch(() => {
      // The error is in the store.
    });
  }, [selected, load]);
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
