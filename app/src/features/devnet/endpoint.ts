import { useSyncExternalStore } from "react";
import { getNetwork, subscribeNetwork } from "../wallet/gateway.ts";

/*
 * Whether the configured RPC endpoint is devnet (spec 8 "Wallet"): the app
 * treats it as devnet, for the preview, the devnet demo key and the no-SOL
 * banner, only when its genesis hash is devnet's, and otherwise offers none
 * of them and says why. The hash is read once devnet is selected, never on the
 * simulation, which touches no network. A successful answer is kept for the
 * page's life; a failed read can be tried again.
 *
 * Light on purpose: the header reads it. The reader itself
 * (`chain/devnet/cluster.ts`) is imported on demand.
 */

/** What is known about the endpoint. */
export type DevnetEndpoint =
  | { readonly status: "unknown" }
  | { readonly status: "checking" }
  | { readonly status: "devnet"; readonly genesisHash: string }
  | { readonly status: "other"; readonly genesisHash: string }
  | { readonly status: "failed"; readonly error: unknown };

const UNKNOWN: DevnetEndpoint = { status: "unknown" };
const CHECKING: DevnetEndpoint = { status: "checking" };

let state: DevnetEndpoint = UNKNOWN;
let pending: Promise<DevnetEndpoint> | null = null;
let watching = false;
const listeners = new Set<() => void>();

function set(next: DevnetEndpoint) {
  state = next;
  for (const listener of [...listeners]) listener();
}

/** Reads the genesis hash unless it is known or being read. Resolves with the outcome. */
export function checkDevnetEndpoint(): Promise<DevnetEndpoint> {
  if (state.status === "devnet" || state.status === "other") return Promise.resolve(state);
  if (pending) return pending;
  set(CHECKING);
  const run: Promise<DevnetEndpoint> = import("../../chain/devnet/cluster.ts")
    .then(({ checkEndpoint }) => checkEndpoint())
    .then(
      (cluster): DevnetEndpoint =>
        cluster.devnet
          ? { status: "devnet", genesisHash: cluster.genesisHash }
          : { status: "other", genesisHash: cluster.genesisHash },
      (error: unknown): DevnetEndpoint => ({ status: "failed", error }),
    )
    .then((outcome) => {
      pending = null;
      set(outcome);
      return outcome;
    });
  pending = run;
  return run;
}

/** True once the endpoint's genesis hash is known to be devnet's. Reads it if needed. */
export async function confirmDevnetEndpoint(): Promise<boolean> {
  return (await checkDevnetEndpoint()).status === "devnet";
}

/** What is known now, without reading. */
export function getDevnetEndpoint(): DevnetEndpoint {
  return state;
}

/** Starts the check whenever devnet is the selected network. Browser only; once. */
function watchNetwork(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  const onNetwork = () => {
    if (getNetwork() === "devnet") void checkDevnetEndpoint();
  };
  subscribeNetwork(onNetwork);
  onNetwork();
}

/** Hears every change of what is known about the endpoint, and starts watching the network. */
export function subscribeDevnetEndpoint(listener: () => void): () => void {
  listeners.add(listener);
  watchNetwork();
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => state;
const getServerSnapshot = () => UNKNOWN;

/** What is known about the endpoint; "unknown" on the server and until devnet is selected. */
export function useDevnetEndpoint(): DevnetEndpoint {
  return useSyncExternalStore(subscribeDevnetEndpoint, getSnapshot, getServerSnapshot);
}
