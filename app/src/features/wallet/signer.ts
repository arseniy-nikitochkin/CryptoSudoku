import { useEffect, useSyncExternalStore } from "react";
import type { ChainGateway } from "../../chain/gateway.ts";
import type { Address, NetworkName, Signer } from "../../chain/types.ts";
import {
  confirmDevnetEndpoint,
  getDevnetEndpoint,
  subscribeDevnetEndpoint,
} from "../devnet/endpoint.ts";
import { getNetwork, loadGateway, subscribeNetwork, whenGatewayLoaded } from "./gateway.ts";
import type { DiscoveredWallet, WalletConnection } from "./walletClient.ts";

/*
 * The account the app acts for (spec 8 "Wallet"): a demo key, or a wallet
 * connected in this page. Each network remembers its own account in
 * `localStorage`, so switching networks and back finds it again. No secret is
 * ever kept there: a demo key on the simulation is an identity in the
 * simulated world, and the devnet demo key lives in IndexedDB
 * (`devnetKey.ts`), offered only when the RPC endpoint is devnet.
 *
 * A wallet remembered from an earlier visit is shown as disconnected, on
 * every network, and nothing is read or shown for its account until the
 * person connects it again: only the wallet's name is remembered, so the menu
 * can say which one was used last. While a wallet is the active account, the
 * app follows it: another account chosen in the wallet becomes the account,
 * and a wallet that disconnects or revokes access leaves no account. On the
 * simulation the app never asks a wallet to sign; on devnet the signer
 * carries the wallet's Kit signer, or the demo key's guarded one. The devnet
 * demo key is never deleted: stopping using it leaves it stored. Client only:
 * the server renders "no signer".
 */

const STORAGE_KEY = "sudoku-bounty:signer";

/** The `localStorage` key of the account remembered for `network`. */
export function signerStorageKey(network: NetworkName): string {
  return network === "simulation" ? STORAGE_KEY : `${STORAGE_KEY}:${network}`;
}

type Stored =
  | { readonly kind: "demo"; readonly address: string; readonly network: NetworkName }
  | { readonly kind: "wallet"; readonly label: string | null; readonly network: NetworkName };

/** What the store holds. `restored` turns true once storage has been read in the browser. */
export type SignerState = {
  readonly signer: Signer | null;
  readonly restored: boolean;
  /**
   * The name of the wallet used last on this network, when one was connected
   * on an earlier visit and is not connected now. Nothing about its account
   * is kept or shown.
   */
  readonly rememberedWallet: string | null;
};

const SERVER_STATE: SignerState = { signer: null, restored: false, rememberedWallet: null };
const listeners = new Set<() => void>();
let state: SignerState = SERVER_STATE;
let hydrated = false;
/** Bumped by each restore, so that a slow one for an earlier network changes nothing. */
let restoring = 0;
/** Stops following the connected wallet; a no-op while no wallet is followed. */
let stopFollowingWallet: () => void = () => {};

function unfollowWallet(): void {
  stopFollowingWallet();
  stopFollowingWallet = () => {};
}

function set(next: SignerState) {
  state = next;
  for (const listener of listeners) listener();
}

function readStored(network: NetworkName): Stored | null {
  try {
    const raw = window.localStorage.getItem(signerStorageKey(network));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || !("kind" in value)) return null;
    // Entries written before the network was stored were all made on the simulation.
    const stored = "network" in value ? value.network : "simulation";
    if (stored !== network) return null;
    if (value.kind === "demo" && "address" in value && typeof value.address === "string") {
      return { kind: "demo", address: value.address, network };
    }
    if (value.kind === "wallet") {
      const label = "label" in value && typeof value.label === "string" ? value.label : null;
      return { kind: "wallet", label, network };
    }
  } catch {
    // Unreadable storage is the same as none.
  }
  return null;
}

function writeStored(network: NetworkName, stored: Stored | null) {
  try {
    const key = signerStorageKey(network);
    if (stored) window.localStorage.setItem(key, JSON.stringify(stored));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage can be refused; the signer then lasts until the page closes.
  }
}

/**
 * Makes `signer` the active one and remembers it for its network: a demo
 * key's address, or a wallet's name only. `null` forgets the selected
 * network's account (the devnet demo key itself stays stored).
 */
export function setActiveSigner(signer: Signer | null): void {
  unfollowWallet();
  activate(signer);
}

/** Makes `signer` active and remembers it, without touching the wallet it may follow. */
function activate(signer: Signer | null): void {
  restoring += 1;
  if (signer) {
    writeStored(
      signer.network,
      signer.kind === "demo"
        ? { kind: "demo", address: signer.address, network: signer.network }
        : { kind: "wallet", label: signer.label, network: signer.network },
    );
  } else if (typeof window !== "undefined") {
    writeStored(getNetwork(), null);
  }
  set({ signer, restored: true, rememberedWallet: null });
}

/** On the simulation: a demo key the world no longer knows is dropped. */
function verifySimulationDemo(address: Address, gateway: ChainGateway, run: number) {
  if (gateway.network !== "simulation" || run !== restoring) return;
  const known = gateway.simulation?.demoSigners().find((s) => s.address === address);
  if (known) set({ signer: known, restored: true, rememberedWallet: null });
  else setActiveSigner(null);
}

/** On devnet: the stored demo key, once the endpoint is known to be devnet and IndexedDB has it. */
async function restoreDevnetKey(address: string, run: number) {
  let devnet = false;
  try {
    devnet = await confirmDevnetEndpoint();
  } catch {
    devnet = false;
  }
  if (run !== restoring) return;
  if (!devnet) {
    // Not offered on this endpoint, or not confirmed yet: kept for when it is.
    set({ signer: null, restored: true, rememberedWallet: null });
    return;
  }
  try {
    const { loadDevnetKey } = await import("./devnetKey.ts");
    const key = await loadDevnetKey();
    if (run !== restoring) return;
    if (!key) {
      // The browser removed the key, or the site's data was cleared.
      setActiveSigner(null);
      return;
    }
    if (key.address !== address)
      writeStored("devnet", { kind: "demo", address: key.address, network: "devnet" });
    set({
      signer: {
        address: key.address,
        kind: "demo",
        label: "Demo key",
        network: "devnet",
        transactionSigner: key.transactionSigner,
      },
      restored: true,
      rememberedWallet: null,
    });
  } catch {
    // IndexedDB refused for now, or the code could not be loaded: the key is not known to be
    // gone, so it stays remembered, and choosing the demo key again finds it.
    if (run === restoring) set({ signer: null, restored: true, rememberedWallet: null });
  }
}

/** Puts in the account remembered for `network`. */
function restore(network: NetworkName): void {
  unfollowWallet();
  restoring += 1;
  const run = restoring;
  const stored = readStored(network);
  if (!stored) {
    set({ signer: null, restored: true, rememberedWallet: null });
    return;
  }
  if (stored.kind === "wallet") {
    set({ signer: null, restored: true, rememberedWallet: stored.label ?? "your wallet" });
    return;
  }
  if (network === "simulation") {
    const address = stored.address as Address;
    set({
      signer: { address, kind: "demo", label: "Demo key", network },
      restored: true,
      rememberedWallet: null,
    });
    whenGatewayLoaded((gateway) => verifySimulationDemo(address, gateway, run));
    return;
  }
  // The devnet demo key: nothing is shown for it until it is known to be offered here.
  set({ signer: null, restored: false, rememberedWallet: null });
  void restoreDevnetKey(stored.address, run);
}

/** Reads the stored signer once, in the browser, and again whenever the network changes. */
export function hydrateSigner(): void {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  subscribeNetwork(() => restore(getNetwork()));
  subscribeDevnetEndpoint(restoreAfterEndpointCheck);
  restore(getNetwork());
}

/**
 * Tries the devnet demo key again once a check that had failed says the
 * endpoint is devnet, as after the person's retry.
 */
function restoreAfterEndpointCheck(): void {
  if (getNetwork() !== "devnet" || state.signer || !state.restored) return;
  if (getDevnetEndpoint().status !== "devnet") return;
  restore("devnet");
}

/** Hears every change of the signer state. */
export function subscribeSigner(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The signer state now. */
export function getSignerState(): SignerState {
  return state;
}

const getServerSnapshot = () => SERVER_STATE;

/** The active signer and whether storage has been read. Null on the server and on first render. */
export function useSignerState(): SignerState {
  const current = useSyncExternalStore(subscribeSigner, getSignerState, getServerSnapshot);
  useEffect(() => hydrateSigner(), []);
  return current;
}

/** The account the app acts for, or null. */
export function useSigner(): Signer | null {
  return useSignerState().signer;
}

/** Rejects when the network changed while an account was being chosen. */
function assertStillOn(network: NetworkName): void {
  if (getNetwork() !== network) throw new DOMException("The network changed.", "AbortError");
}

/** Rejects unless the RPC endpoint is devnet (spec 8: the preview runs only there). */
async function assertDevnetEndpoint(): Promise<void> {
  if (!(await confirmDevnetEndpoint())) {
    throw new Error(
      "The configured RPC endpoint is not devnet, so the devnet preview offers no account.",
    );
  }
}

/**
 * Acts for a demo key made in this browser. On the simulation: the first one
 * the world has, or a new one; `fresh` always makes a new one. On devnet: the
 * one devnet demo key, made only when none is stored and never replaced, and
 * only when the endpoint is devnet and the browser can keep it.
 */
export async function chooseDemoKey(options: { readonly fresh?: boolean } = {}): Promise<Signer> {
  const network = getNetwork();
  if (network === "devnet") {
    await assertDevnetEndpoint();
    const { loadOrCreateDevnetKey } = await import("./devnetKey.ts");
    const key = await loadOrCreateDevnetKey();
    assertStillOn(network);
    const signer: Signer = {
      address: key.address,
      kind: "demo",
      label: "Demo key",
      network,
      transactionSigner: key.transactionSigner,
    };
    setActiveSigner(signer);
    return signer;
  }
  const gateway = await loadGateway();
  const simulation = gateway.simulation;
  if (!simulation) throw new Error("This network has no simulated demo keys.");
  const existing = options.fresh ? undefined : simulation.demoSigners()[0];
  const signer = existing ?? (await simulation.addDemoSigner());
  assertStillOn(network);
  setActiveSigner(signer);
  return signer;
}

/**
 * The signer for a wallet's connected account: on the simulation, the world's
 * identity for its address (the wallet is never asked to sign); elsewhere, the
 * account with the wallet's Kit signer.
 */
async function walletSigner(
  gateway: ChainGateway,
  connection: WalletConnection,
  label: string,
): Promise<Signer> {
  const address = connection.address as Address;
  const simulation = gateway.simulation;
  if (simulation) return simulation.adoptWallet(address, label);
  if (!connection.signer) throw new Error("This wallet cannot sign transactions.");
  return {
    address,
    kind: "wallet",
    label,
    network: gateway.network,
    transactionSigner: connection.signer,
  };
}

/**
 * Follows the connected wallet while it is the active account on `network`:
 * another account chosen in the wallet, or a new signer for it, replaces the
 * signer; a wallet that disconnects or revokes access leaves no account, and
 * the menu names it as the wallet used last.
 */
function followWallet(
  client: typeof import("./walletClient.ts"),
  network: NetworkName,
  label: string,
): void {
  unfollowWallet();
  const leave = () => {
    unfollowWallet();
    restoring += 1;
    set({ signer: null, restored: true, rememberedWallet: label });
  };
  const follow = async (connection: WalletConnection) => {
    restoring += 1;
    const run = restoring;
    try {
      const gateway = await loadGateway();
      const signer = await walletSigner(gateway, connection, label);
      if (run !== restoring || getNetwork() !== network) return;
      activate(signer);
    } catch {
      if (run === restoring) leave();
    }
  };
  stopFollowingWallet = client.watchConnectedWallet((connection) => {
    if (getNetwork() !== network || state.signer?.kind !== "wallet") return;
    if (connection === null) leave();
    else void follow(connection);
  });
}

/**
 * Connects a discovered wallet and acts for its account, following the wallet
 * afterwards (`followWallet`). On the simulation the wallet is never asked to
 * sign; on devnet the signer carries the wallet's Kit signer, and the
 * endpoint must be devnet.
 */
export async function chooseWallet(wallet: DiscoveredWallet): Promise<Signer> {
  const network = getNetwork();
  if (network === "devnet") await assertDevnetEndpoint();
  const [gateway, client] = await Promise.all([loadGateway(), import("./walletClient.ts")]);
  const connection = await client.connectDiscoveredWallet(wallet);
  const signer = await walletSigner(gateway, connection, wallet.name);
  assertStillOn(network);
  setActiveSigner(signer);
  followWallet(client, network, wallet.name);
  return signer;
}

/** Forgets the active signer and disconnects the wallet, if one is connected. */
export async function disconnectSigner(): Promise<void> {
  const wasWallet = state.signer?.kind === "wallet";
  setActiveSigner(null);
  if (wasWallet) {
    const { disconnectDiscoveredWallet } = await import("./walletClient.ts");
    await disconnectDiscoveredWallet();
  }
}
