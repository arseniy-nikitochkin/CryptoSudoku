import { createClient, type TransactionSigner } from "@solana/kit";
import {
  type ClientWithWallet,
  type WalletState,
  walletWithoutSigner,
} from "@solana/kit-plugin-wallet";

/*
 * Wallet Standard discovery and connection through `@solana/kit-plugin-wallet`
 * (spec 8 "Wallet"). Browser only: this module is loaded on demand, never
 * during server rendering. The simulation acts for the connected account's
 * address and never asks the wallet to sign, so there the plugin is used for
 * discovery and the account's address only. A gateway on a real network
 * signs with the connected account's signer. The app follows the connection
 * (`watchConnectedWallet`): the account chosen in the wallet, its signer, and
 * a disconnect or revoked access. The plugin stores nothing of its own: the
 * app persists the wallet's name and the network (`signer.ts`).
 */

/** A wallet found through Wallet Standard. */
export type DiscoveredWallet = WalletState["wallets"][number];

/** What the connected wallet offers the app: its active account and that account's signer. */
export type WalletConnection = {
  readonly address: string;
  /** Null for a read-only wallet. */
  readonly signer: TransactionSigner | null;
};

let client: ClientWithWallet | null = null;

/** The wallet client, created on first use. */
export function getWalletClient(): ClientWithWallet {
  if (client) return client;
  const created: ClientWithWallet = createClient().use(
    walletWithoutSigner({ chain: "solana:devnet", storage: null, autoConnect: false }),
  );
  client = created;
  return created;
}

function connectionOf(state: WalletState): WalletConnection | null {
  const connected = state.connected;
  return connected ? { address: connected.account.address, signer: connected.signer } : null;
}

/** Connects a wallet and returns the account it selected, with its signer. */
export async function connectDiscoveredWallet(wallet: DiscoveredWallet): Promise<WalletConnection> {
  const { wallet: namespace } = getWalletClient();
  await namespace.connect(wallet);
  const connection = connectionOf(namespace.getState());
  if (!connection) throw new Error("The wallet authorized no account.");
  return connection;
}

/**
 * Calls `onChange` whenever the connected account or its signer changes, as
 * when the person picks another account in the wallet, and with null once
 * the wallet disconnects or revokes the app's access. Returns a function that
 * stops listening.
 */
export function watchConnectedWallet(
  onChange: (connection: WalletConnection | null) => void,
): () => void {
  const { wallet: namespace } = getWalletClient();
  let last = connectionOf(namespace.getState());
  return namespace.subscribe(() => {
    const next = connectionOf(namespace.getState());
    if (next?.address === last?.address && next?.signer === last?.signer) return;
    last = next;
    onChange(next);
  });
}

/** Disconnects the wallet if one is connected. A failure is not worth reporting. */
export async function disconnectDiscoveredWallet(): Promise<void> {
  if (!client) return;
  try {
    if (client.wallet.getState().connected) await client.wallet.disconnect();
  } catch {
    // The app has forgotten the account either way.
  }
}
