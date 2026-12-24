import { useEffect, useSyncExternalStore } from "react";
import type { ChainGateway } from "../../chain/gateway.ts";
import type { Address, NetworkName, Signer } from "../../chain/types.ts";
import { getNetwork, loadGateway, subscribeNetwork, whenGatewayLoaded } from "./gateway.ts";
import type { DiscoveredWallet } from "./walletClient.ts";

/*
 * The account the app acts for (spec 8): a demo key made in the browser, or a
 * connected wallet's address. On the simulation the app never asks a wallet to
 * sign; on a network a gateway over the SDK signs with the connected wallet's
 * signer, which the signer carries. Only the kind, the address and the network
 * are stored, in `localStorage`; no secret is ever kept. A remembered signer of
 * another network than the selected one is dropped, so a demo key never acts
 * outside the simulation. Client only: the server renders "no signer".
 */

const STORAGE_KEY = "sudoku-bounty:signer";

type Stored = {
  readonly kind: "demo" | "wallet";
  readonly address: string;
  readonly network: NetworkName;
};

/** What the store holds. `restored` turns true once storage has been read in the browser. */
export type SignerState = { readonly signer: Signer | null; readonly restored: boolean };

const SERVER_STATE: SignerState = { signer: null, restored: false };
const listeners = new Set<() => void>();
let state: SignerState = SERVER_STATE;
let hydrated = false;

function set(next: SignerState) {
  state = next;
  for (const listener of listeners) listener();
}

function readStored(): Stored | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === "object" &&
      value !== null &&
      "kind" in value &&
      "address" in value &&
      (value.kind === "demo" || value.kind === "wallet") &&
      typeof value.address === "string"
    ) {
      // Entries written before the network was stored were all made on the simulation.
      const network = "network" in value ? value.network : "simulation";
      if (network !== "simulation" && network !== "devnet") return null;
      return { kind: value.kind, address: value.address, network };
    }
  } catch {
    // Unreadable storage is the same as none.
  }
  return null;
}

function writeStored(signer: Signer | null) {
  try {
    if (signer) {
      const value: Stored = {
        kind: signer.kind,
        address: signer.address,
        network: signer.network,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage can be refused; the signer then lasts until the page closes.
  }
}

/** Makes `signer` the active one and remembers its kind and address. */
export function setActiveSigner(signer: Signer | null): void {
  writeStored(signer);
  set({ signer, restored: true });
}

/**
 * After the gateway exists: a signer of another network is dropped; on the
 * simulation a demo key that the world no longer knows is dropped and a wallet
 * is adopted again. On a network a wallet signs once it is connected again.
 */
async function verify(stored: Stored, gateway: ChainGateway) {
  if (stored.network !== gateway.network) {
    if (state.signer?.address === stored.address) setActiveSigner(null);
    return;
  }
  const simulation = gateway.simulation;
  if (!simulation) {
    if (stored.kind === "demo" && state.signer?.address === stored.address) setActiveSigner(null);
    return;
  }
  const address = stored.address as Address;
  if (stored.kind === "demo") {
    const known = simulation.demoSigners().find((s) => s.address === address);
    if (known) {
      if (state.signer?.address === address) set({ signer: known, restored: true });
    } else if (state.signer?.address === address) {
      setActiveSigner(null);
    }
    return;
  }
  const adopted = await simulation.adoptWallet(address, state.signer?.label ?? undefined);
  if (state.signer?.address === address) set({ signer: adopted, restored: true });
}

/** Reads the stored signer once, in the browser. */
export function hydrateSigner(): void {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  subscribeNetwork(() => {
    if (state.signer && state.signer.network !== getNetwork()) setActiveSigner(null);
  });
  const stored = readStored();
  if (!stored || stored.network !== getNetwork()) {
    set({ signer: null, restored: true });
    return;
  }
  set({
    signer: {
      address: stored.address as Address,
      kind: stored.kind,
      label: stored.kind === "demo" ? "Demo key" : "Wallet",
      network: stored.network,
    },
    restored: true,
  });
  whenGatewayLoaded((gateway) => {
    void verify(stored, gateway).catch(() => {
      // The signer stays as stored; an action will report what is wrong.
    });
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const getSnapshot = () => state;
const getServerSnapshot = () => SERVER_STATE;

/** The active signer and whether storage has been read. Null on the server and on first render. */
export function useSignerState(): SignerState {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => hydrateSigner(), []);
  return current;
}

/** The account the app acts for, or null. */
export function useSigner(): Signer | null {
  return useSignerState().signer;
}

/**
 * Acts for a demo key made in this browser: the first one the world has, or a
 * new one. `fresh` always makes a new one.
 */
export async function chooseDemoKey(options: { readonly fresh?: boolean } = {}): Promise<Signer> {
  const gateway = await loadGateway();
  const simulation = gateway.simulation;
  if (!simulation) throw new Error("Demo keys exist only on the simulation.");
  const existing = options.fresh ? undefined : simulation.demoSigners()[0];
  const signer = existing ?? (await simulation.addDemoSigner());
  setActiveSigner(signer);
  return signer;
}

/**
 * Connects a discovered wallet and acts for its account's address. On the
 * simulation the wallet is never asked to sign; on a network the signer
 * carries the wallet's Kit signer for the gateway to sign with.
 */
export async function chooseWallet(wallet: DiscoveredWallet): Promise<Signer> {
  const [gateway, { connectDiscoveredWallet, connectedWalletSigner }] = await Promise.all([
    loadGateway(),
    import("./walletClient.ts"),
  ]);
  const address = (await connectDiscoveredWallet(wallet)) as Address;
  const simulation = gateway.simulation;
  let signer: Signer;
  if (simulation) {
    signer = await simulation.adoptWallet(address, wallet.name);
  } else {
    const transactionSigner = connectedWalletSigner();
    if (!transactionSigner) throw new Error("This wallet cannot sign transactions.");
    signer = {
      address,
      kind: "wallet",
      label: wallet.name,
      network: gateway.network,
      transactionSigner,
    };
  }
  setActiveSigner(signer);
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
