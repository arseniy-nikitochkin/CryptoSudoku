import { createClient } from "@solana/kit";
import {
  type ClientWithWallet,
  type WalletState,
  walletWithoutSigner,
} from "@solana/kit-plugin-wallet";

/*
 * Wallet Standard discovery and connection through `@solana/kit-plugin-wallet`
 * (spec 8 "Wallet"). Browser only: this module is loaded on demand, never
 * during server rendering. The simulation acts for the connected account's
 * address and never asks the wallet to sign, so the plugin is used for
 * discovery and the account's address only. It stores nothing of its own: the
 * app persists the kind and the address (`signer.ts`).
 */

/** A wallet found through Wallet Standard. */
export type DiscoveredWallet = WalletState["wallets"][number];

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

/** Connects a wallet and returns the address of the account it selected. */
export async function connectDiscoveredWallet(wallet: DiscoveredWallet): Promise<string> {
  const { wallet: namespace } = getWalletClient();
  const accounts = await namespace.connect(wallet);
  const address = namespace.getState().connected?.account.address ?? accounts[0]?.address;
  if (!address) throw new Error("The wallet authorized no account.");
  return address;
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
