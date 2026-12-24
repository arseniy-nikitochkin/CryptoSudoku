/**
 * The chain layer's entry point. Types, the program catalogue, events,
 * schemes and status helpers are plain modules, safe to import during server
 * rendering. The gateways themselves are loaded on demand and only in the
 * browser: `getChainGateway()` returns the simulation by default (spec 8) and
 * the devnet stub when asked.
 */

import { ChainError } from "./errors.ts";
import type { ChainGateway } from "./gateway.ts";
import type { SimulatedGatewayOptions } from "./simulated/simulated-gateway.ts";
import type { NetworkName } from "./types.ts";

export * from "./addresses.ts";
export * from "./amounts.ts";
export * from "./commitment.ts";
export * from "./errors.ts";
export * from "./events.ts";
export * from "./gateway.ts";
export * from "./program.ts";
export * from "./schemes.ts";
export type { SimulatedGatewayOptions } from "./simulated/simulated-gateway.ts";
export * from "./solution-store.ts";
export * from "./status.ts";
export * from "./types.ts";

/** Which gateway: the in-browser simulation (default), or devnet, not wired until M7 and M8. */
export type GatewayKind = NetworkName;

/** True in a browser: a window with a document, and storage or WebCrypto reachable. */
export function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

const cache = new Map<GatewayKind, Promise<ChainGateway>>();

/**
 * The gateway of `kind`, created once and loaded as its own chunk. Rejects
 * with `ChainError` "unavailable" on the server: the simulation keeps its
 * world in the browser, and nothing chain-related runs during rendering.
 */
export function getChainGateway(
  kind: GatewayKind = "simulation",
  options: SimulatedGatewayOptions = {},
): Promise<ChainGateway> {
  if (!isBrowser())
    return Promise.reject(new ChainError({ kind: "unavailable", reason: "server" }));
  const cached = cache.get(kind);
  if (cached) return cached;
  const created: Promise<ChainGateway> =
    kind === "devnet"
      ? import("./devnet/devnet-gateway.ts").then((m) => m.createDevnetGateway())
      : import("./simulated/simulated-gateway.ts").then((m) => m.createSimulatedGateway(options));
  cache.set(kind, created);
  created.catch(() => cache.delete(kind));
  return created;
}

/** Starts loading a gateway's code without creating it, e.g. when the browser is idle. */
export function preloadChainGateway(kind: GatewayKind = "simulation"): void {
  if (!isBrowser()) return;
  void (kind === "devnet"
    ? import("./devnet/devnet-gateway.ts")
    : import("./simulated/simulated-gateway.ts"));
}

/** Disposes a created gateway and forgets it, e.g. after switching networks. */
export async function releaseChainGateway(kind: GatewayKind): Promise<void> {
  const cached = cache.get(kind);
  cache.delete(kind);
  if (cached) (await cached.catch(() => null))?.dispose();
}
