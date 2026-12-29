import { useEffect, useSyncExternalStore } from "react";
import { ChainError } from "../../chain/errors.ts";
import type { ChainGateway, NetworkName } from "../../chain/index.ts";
import { type Preload, preloadable } from "../../lib/preload.ts";
// endpoint.ts imports this module's network functions too. The cycle is safe: neither module
// uses the other while it loads, only inside functions called later.
import { checkDevnetEndpoint, endpointProblem } from "../devnet/endpoint.ts";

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
 * selected network's: the in-browser simulation, or the SDK's adapter on devnet.
 */

/** A network the app can run on, as the switch shows it. */
export interface NetworkOption {
  readonly network: NetworkName;
  readonly available: boolean;
  /** A short tag beside the name. */
  readonly tag: string | null;
  /** Why it cannot be selected, or what selecting it means. */
  readonly reason: string | null;
}

/** What devnet is, in one sentence: every screen on it says so (spec 8 "Devnet"). */
export const DEVNET_NOTE = "Devnet is a test network: its SOL and tokens have no value.";

/**
 * The network a first visit opens, and what the server renders: devnet
 * (spec 8 "Network"). A stored value counts only when it is one of the two
 * names. Places that mean "the default" use this; places that mean the
 * simulation itself name it.
 */
export const DEFAULT_NETWORK: NetworkName = "devnet";

/** The networks, in the order a switch shows them: devnet first (spec 8 "Network"). */
export const NETWORK_OPTIONS: readonly NetworkOption[] = [
  { network: "devnet", available: true, tag: null, reason: DEVNET_NOTE },
  { network: "simulation", available: true, tag: null, reason: null },
];

/** The `localStorage` key of the selected network. */
export const NETWORK_STORAGE_KEY = "sudoku-bounty:network";

function isNetworkName(value: unknown): value is NetworkName {
  return value === "simulation" || value === "devnet";
}

/** The network remembered in this browser; the default on the server and when none is. */
function readStoredNetwork(): NetworkName {
  if (typeof window === "undefined") return DEFAULT_NETWORK;
  try {
    const value = window.localStorage.getItem(NETWORK_STORAGE_KEY);
    const option = NETWORK_OPTIONS.find((o) => o.network === value);
    return isNetworkName(value) && option?.available ? value : DEFAULT_NETWORK;
  } catch {
    return DEFAULT_NETWORK;
  }
}

function writeStoredNetwork(value: NetworkName): void {
  try {
    // Both choices are stored: a visitor who chose the default is not one who never chose.
    window.localStorage.setItem(NETWORK_STORAGE_KEY, value);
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
  // Choosing the network that is selected already is a choice too, and is remembered.
  writeStoredNetwork(next);
  if (next === network) return;
  const previous = network;
  network = next;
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

/** The selected network, for screens; the default on the server. */
export function useNetwork(): NetworkName {
  return useSyncExternalStore(subscribeNetwork, getNetwork, () => DEFAULT_NETWORK);
}

/**
 * On devnet, resolves once the endpoint's genesis hash is confirmed as devnet's, and rejects when
 * it is another cluster's or cannot be read: no devnet gateway is created before (spec 8 "Genesis
 * hash").
 */
async function confirmedFor(selected: NetworkName): Promise<void> {
  if (selected !== "devnet") return;
  const endpoint = await checkDevnetEndpoint();
  if (endpoint.status === "devnet") return;
  throw new ChainError({
    kind: "client-check",
    check: "endpoint-not-devnet",
    raw: endpointProblem(endpoint) ?? "The RPC endpoint is not confirmed as devnet.",
    instruction: null,
  });
}

/** Creates the selected network's gateway once and publishes it; later calls share the same load. */
export function loadGateway(): Promise<ChainGateway> {
  if (state.gateway) return Promise.resolve(state.gateway);
  const selected = network;
  loading ??= confirmedFor(selected)
    .then(() => import("../../chain/index.ts"))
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

/**
 * The selected network's gateway chunk, warmed while idle and on intent. Does not create a
 * gateway: a visitor on devnet never fetches the simulation's code this way.
 */
const chainChunks: Record<NetworkName, Preload> = {
  devnet: preloadable(() => import("../../chain/devnet/devnet-gateway.ts")),
  simulation: preloadable(() => import("../../chain/simulated/simulated-gateway.ts")),
};
export const chainChunk: Preload = () => chainChunks[getNetwork()]();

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
