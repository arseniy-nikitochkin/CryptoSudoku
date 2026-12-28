/**
 * The network a first visit opens (spec 8 "Network"): the one place the tests name it, since
 * it may change. Tests that need the other one choose it through the switch or, before the
 * page loads, through `rememberNetwork`.
 */
export const DEFAULT_NETWORK = "devnet" as "simulation" | "devnet";
export const OTHER_THAN_DEFAULT: "simulation" | "devnet" =
  DEFAULT_NETWORK === "simulation" ? "devnet" : "simulation";

/** The `localStorage` key of the remembered network. */
export const NETWORK_STORAGE_KEY = "sudoku-bounty:network";

/** What a returning visitor has: the network chosen on an earlier visit. */
export function rememberNetwork(network: "simulation" | "devnet"): void {
  window.localStorage.setItem(NETWORK_STORAGE_KEY, network);
}

/** What a first visit has: nothing remembered. */
export function firstVisit(): void {
  window.localStorage.removeItem(NETWORK_STORAGE_KEY);
}
