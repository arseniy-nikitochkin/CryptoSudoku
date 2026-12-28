/**
 * The chain layer's entry point. Types, the program catalogue, events,
 * schemes and status helpers are plain modules, safe to import during server
 * rendering. The gateways themselves are loaded on demand and only in the
 * browser: `getChainGateway()` returns the simulation by default (spec 8) and
 * the devnet preview when asked. The devnet preview's other reads (the
 * endpoint's genesis hash, the commit cost) are in `devnet/cluster.ts`, which
 * is imported on demand too, never from here.
 */

import { ChainError } from "./errors.ts";
import type { ChainEvent } from "./events.ts";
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

/** Which gateway: the in-browser simulation (default), or the devnet preview until M7 and M8. */
export type GatewayKind = NetworkName;

/** True in a browser: a window with a document, and storage or WebCrypto reachable. */
export function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

const cache = new Map<GatewayKind, Promise<ChainGateway>>();

/** A released gateway that still finishes the person's operations before it is disposed. */
type Draining = { readonly gateway: Promise<ChainGateway>; readonly cancel: () => void };
const draining = new Map<GatewayKind, Draining>();

/** A released gateway is disposed at the latest this long after its release, finished or not. */
export const DRAIN_LIMIT_MS = 120_000;

/**
 * The gateway of `kind`, created once and loaded as its own chunk. Rejects
 * with `ChainError` "unavailable" on the server: the simulation keeps its
 * world in the browser, and nothing chain-related runs during rendering. A
 * gateway released a moment ago and still finishing operations is taken back
 * rather than created a second time.
 */
export function getChainGateway(
  kind: GatewayKind = "simulation",
  options: SimulatedGatewayOptions = {},
): Promise<ChainGateway> {
  if (!isBrowser())
    return Promise.reject(new ChainError({ kind: "unavailable", reason: "server" }));
  const cached = cache.get(kind);
  if (cached) return cached;
  const released = draining.get(kind);
  if (released) {
    draining.delete(kind);
    released.cancel();
    cache.set(kind, released.gateway);
    return released.gateway;
  }
  const created: Promise<ChainGateway> =
    kind === "devnet"
      ? import("./devnet/devnet-gateway.ts").then((m) => m.createDevnetGateway())
      : import("./simulated/simulated-gateway.ts").then((m) => m.createSimulatedGateway(options));
  cache.set(kind, created);
  created.catch(() => {
    if (cache.get(kind) === created) cache.delete(kind);
  });
  return created;
}

/** Starts loading a gateway's code without creating it, e.g. when the browser is idle. */
export function preloadChainGateway(kind: GatewayKind = "simulation"): void {
  if (!isBrowser()) return;
  void (kind === "devnet"
    ? import("./devnet/devnet-gateway.ts")
    : import("./simulated/simulated-gateway.ts"));
}

/** Ids of the operations the person or the tester started that have not finished. */
function unfinishedOperations(events: readonly ChainEvent[]): Set<string> {
  const open = new Set<string>();
  for (const event of events) {
    if (event.type === "operation.started") {
      const role = event.operation.actor.role;
      if (role === "user" || role === "tester") open.add(event.operationId);
    } else if (event.type === "operation.finished") {
      open.delete(event.operationId);
    }
  }
  return open;
}

/**
 * Releases a gateway that the app no longer uses (the wallet store releases
 * devnet's when the app leaves devnet), and disposes it once the operations
 * the person started on it have finished, or after `DRAIN_LIMIT_MS`. Disposing at once would stop the simulation's clock under
 * an operation that waits for a slot, and that operation would never settle.
 * Until it is disposed, `getChainGateway(kind)` takes it back.
 */
export function releaseChainGateway(kind: GatewayKind): Promise<void> {
  const cached = cache.get(kind);
  if (!cached) return Promise.resolve();
  cache.delete(kind);
  let cancelled = false;
  let stop: () => void = () => {};
  const entry: Draining = {
    gateway: cached,
    cancel: () => {
      cancelled = true;
      stop();
    },
  };
  draining.set(kind, entry);
  const forget = () => {
    if (draining.get(kind) === entry) draining.delete(kind);
  };
  return cached.then(
    (gateway) =>
      new Promise<void>((resolve) => {
        if (cancelled) {
          resolve();
          return;
        }
        const open = unfinishedOperations(gateway.recentEvents());
        let off: () => void = () => {};
        let timer: number | undefined;
        const finish = (dispose: boolean) => {
          off();
          window.clearTimeout(timer);
          if (dispose) {
            forget();
            gateway.dispose();
          }
          resolve();
        };
        stop = () => finish(false);
        if (open.size === 0) {
          finish(true);
          return;
        }
        off = gateway.subscribe((event) => {
          if (event.type !== "operation.finished") return;
          open.delete(event.operationId);
          if (open.size === 0) finish(true);
        });
        timer = window.setTimeout(() => finish(true), DRAIN_LIMIT_MS);
      }),
    () => forget(),
  );
}
