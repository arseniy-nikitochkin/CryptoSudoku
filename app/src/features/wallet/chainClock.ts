import { useSyncExternalStore } from "react";
import type { ChainGateway } from "../../chain/gateway.ts";
import type { ChainClock } from "../../chain/types.ts";
import { getDevnetEndpoint, subscribeDevnetEndpoint } from "../devnet/endpoint.ts";
import { subscribeNetwork, whenGatewayLoaded } from "./gateway.ts";

/*
 * The chain's clock as a store (spec 7.2 "Chain time, not local time"). Countdowns
 * read the chain's unix time, never the local one. The store listens to the
 * gateway's clock only while a component uses it, and tells its readers at most
 * four times a second, and only when the whole second changed. When the network
 * changes it forgets the old network's time and follows the new gateway.
 */

const listeners = new Set<() => void>();
let now: number | null = null;
let attached: ChainGateway | null = null;
let detach: (() => void) | null = null;
let timer: number | undefined;
let pendingNow: number | null = null;
let offNetwork: (() => void) | null = null;
let offEndpoint: (() => void) | null = null;

const NOTIFY_MS = 250;

function emit() {
  for (const listener of listeners) listener();
}

function accept(next: ChainClock) {
  if (next.unixTimestamp === now || next.unixTimestamp === pendingNow) return;
  if (now === null) {
    now = next.unixTimestamp;
    emit();
    return;
  }
  pendingNow = next.unixTimestamp;
  if (timer !== undefined) return;
  timer = window.setTimeout(() => {
    timer = undefined;
    if (pendingNow !== null) now = pendingNow;
    pendingNow = null;
    emit();
  }, NOTIFY_MS);
}

function attach(gateway: ChainGateway) {
  if (attached === gateway || listeners.size === 0) return;
  // Nothing is called on a devnet gateway before the endpoint is confirmed as devnet's (spec 8).
  if (gateway.network === "devnet" && getDevnetEndpoint().status !== "devnet") return;
  detach?.();
  attached = gateway;
  let active = true;
  gateway.getClock().then(
    (first) => {
      if (active) accept(first);
    },
    () => {
      // A failed first read leaves the time unknown; the clock subscription brings the next one.
    },
  );
  const off = gateway.subscribeClock(accept);
  detach = () => {
    active = false;
    off();
  };
}

function release() {
  detach?.();
  detach = null;
  attached = null;
  window.clearTimeout(timer);
  timer = undefined;
  pendingNow = null;
  // A later mount must not show this time, which stops being current once nothing listens.
  now = null;
}

/** The network changed: the old time is not this network's, so drop it and follow the new gateway. */
function follow() {
  const hadTime = now !== null;
  release();
  if (hadTime) emit();
  whenGatewayLoaded(attach);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    offNetwork = subscribeNetwork(follow);
    offEndpoint = subscribeDevnetEndpoint(() => whenGatewayLoaded(attach));
    whenGatewayLoaded(attach);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      offNetwork?.();
      offNetwork = null;
      offEndpoint?.();
      offEndpoint = null;
      release();
    }
  };
}

const getNow = () => now;
const getServerSnapshot = () => null;

/**
 * The chain's unix time in whole seconds, or `fallback` until the clock has been read.
 * Null on the server.
 */
export function useChainNow(fallback: number | null = null): number | null {
  const current = useSyncExternalStore(subscribe, getNow, getServerSnapshot);
  return current ?? fallback;
}
