/**
 * Build-time configuration. Values come from Vite's environment (`VITE_*`
 * variables, read at build time) and are public: they ship in the client bundle.
 */

/**
 * The app's canonical address: the Worker `sudoku` on the account's workers.dev
 * subdomain. Used for canonical links and Open Graph URLs.
 */
export const SITE_URL = "https://sudoku.chainworks.workers.dev";

/** The source code of the app, which its licence asks to offer (spec 15.15). */
export const SOURCE_URL = "https://github.com/arseniy-nikitochkin/CryptoSudoku";

/** The canonical absolute URL of a path on the site, such as `/bounties`. */
export function siteUrl(path: string): string {
  return new URL(path, SITE_URL).href;
}

/** Public devnet endpoint, the default (spec 8). */
export const DEFAULT_RPC_URL = "https://api.devnet.solana.com";

function parseRpcUrl(raw: string | undefined): URL {
  const url = new URL(raw?.trim() || DEFAULT_RPC_URL);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error(`VITE_RPC_URL must be an https URL (http only for localhost): ${url.href}`);
  }
  return url;
}

const rpc = parseRpcUrl(import.meta.env.VITE_RPC_URL);

/** The RPC endpoint the app reads and sends through. Set with `VITE_RPC_URL` at build time. */
export const RPC_URL: string = rpc.href;

/** The same endpoint for subscriptions: `https:` becomes `wss:`, `http:` becomes `ws:`. */
export const RPC_SUBSCRIPTIONS_URL: string = rpc.href.replace(/^http/, "ws");

/** Origins the page may connect to besides its own: the RPC endpoint over HTTP and WebSocket. */
export const RPC_ORIGINS: readonly string[] = [rpc.origin, rpc.origin.replace(/^http/, "ws")];
