import { useEffect, useSyncExternalStore } from "react";
import type { ChainGateway } from "../../chain/gateway.ts";
import type { Address, Signer } from "../../chain/types.ts";
import { loadGateway, whenGatewayLoaded } from "./gateway.ts";
import type { DiscoveredWallet } from "./walletClient.ts";

/*
 * The account the app acts for (spec 8): a demo key made in the browser, or a
 * connected wallet's address. On the simulation the app never asks a wallet to
 * sign. Only the kind and the address are stored, in `localStorage`; no secret
 * is ever kept. Client only: the server renders "no signer".
 */

const STORAGE_KEY = "sudoku-bounty:signer";

type Stored = { readonly kind: "demo" | "wallet"; readonly address: string };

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
      return { kind: value.kind, address: value.address };
    }
  } catch {
    // Unreadable storage is the same as none.
  }
  return null;
}

function writeStored(signer: Signer | null) {
  try {
    if (signer) {
      const value: Stored = { kind: signer.kind, address: signer.address };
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

/** After the gateway exists: a demo key that the world no longer knows is dropped; a wallet is adopted again. */
async function verify(stored: Stored, gateway: ChainGateway) {
  const simulation = gateway.simulation;
  if (!simulation) return;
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
  const stored = readStored();
  if (!stored) {
    set({ signer: null, restored: true });
    return;
  }
  set({
    signer: {
      address: stored.address as Address,
      kind: stored.kind,
      label: stored.kind === "demo" ? "Demo key" : "Wallet",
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

/** Connects a discovered wallet and acts for its account's address. The wallet is never asked to sign. */
export async function chooseWallet(wallet: DiscoveredWallet): Promise<Signer> {
  const [gateway, { connectDiscoveredWallet }] = await Promise.all([
    loadGateway(),
    import("./walletClient.ts"),
  ]);
  const simulation = gateway.simulation;
  if (!simulation) throw new Error("Wallets are used on the simulation only for now.");
  const address = (await connectDiscoveredWallet(wallet)) as Address;
  const signer = await simulation.adoptWallet(address, wallet.name);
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
