/**
 * External stores over a gateway's event stream and clock, read through
 * `useSyncExternalStore` (hooks.ts). One store per gateway: every view of the
 * same gateway shares one subscription and one folded model.
 *
 * The store, not the reducer, owns timing: events are folded as they arrive
 * and listeners are told once per animation frame, so a burst (a STARK
 * proof's 31 transactions, four chunks in flight) costs one render per frame.
 */

import type { ChainClock, ChainEvent, ChainGateway, Unsubscribe } from "../../chain/index.ts";
import {
  type ActivityLimits,
  type ActivityState,
  createActivityState,
  foldActivity,
  reduceActivity,
} from "./model.ts";

/** What a store reads events from: a `ChainGateway`, or a test's fake. */
export interface EventSource {
  subscribe(listener: (event: ChainEvent) => void): Unsubscribe;
  recentEvents(filter?: {
    readonly operationId?: string;
    readonly limit?: number;
  }): readonly ChainEvent[];
}

/** Runs `flush` soon; returns a function that cancels it. */
export type Scheduler = (flush: () => void) => () => void;

/** Once per animation frame in a browser; a microtask elsewhere. */
export const frameScheduler: Scheduler = (flush) => {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(flush);
    return () => cancelAnimationFrame(id);
  }
  let live = true;
  queueMicrotask(() => {
    if (live) flush();
  });
  return () => {
    live = false;
  };
};

/** A store of the folded activity model. */
export interface ActivityStore {
  getState(): ActivityState;
  subscribe(listener: () => void): Unsubscribe;
  /** Stops listening to the source. */
  dispose(): void;
}

/** Options of {@link createActivityStore}. */
export interface ActivityStoreOptions {
  readonly limits?: Partial<ActivityLimits>;
  /** When listeners hear of new state. Default: once per animation frame. */
  readonly schedule?: Scheduler;
}

/** Folds the source's recent events, then every new one. */
export function createActivityStore(
  source: EventSource,
  options: ActivityStoreOptions = {},
): ActivityStore {
  const schedule = options.schedule ?? frameScheduler;
  let state = foldActivity(createActivityState(options.limits), source.recentEvents());
  let published = state;
  let cancel: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const flush = () => {
    cancel = null;
    if (published === state) return;
    published = state;
    for (const listener of [...listeners]) listener();
  };

  const unsubscribe = source.subscribe((event) => {
    state = reduceActivity(state, event);
    if (state !== published && cancel === null) cancel = schedule(flush);
  });

  return {
    getState: () => published,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      unsubscribe();
      cancel?.();
      cancel = null;
      listeners.clear();
    },
  };
}

/** A store of the chain's clock (spec 7.2), told at most once per frame. */
export interface ClockStore {
  getClock(): ChainClock | null;
  subscribe(listener: () => void): Unsubscribe;
  dispose(): void;
}

/** Follows `gateway.subscribeClock`, starting from `getClock()`. */
export function createClockStore(
  gateway: Pick<ChainGateway, "getClock" | "subscribeClock">,
  options: { readonly schedule?: Scheduler } = {},
): ClockStore {
  const schedule = options.schedule ?? frameScheduler;
  let latest: ChainClock | null = null;
  let published: ChainClock | null = null;
  let cancel: (() => void) | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();

  const flush = () => {
    cancel = null;
    if (published === latest) return;
    published = latest;
    for (const listener of [...listeners]) listener();
  };
  const take = (clock: ChainClock) => {
    if (disposed) return;
    latest = clock;
    if (cancel === null) cancel = schedule(flush);
  };
  const unsubscribe = gateway.subscribeClock(take);
  gateway.getClock().then(
    (clock) => {
      if (latest === null) take(clock);
    },
    () => {},
  );

  return {
    getClock: () => published,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      unsubscribe();
      cancel?.();
      listeners.clear();
    },
  };
}

interface GatewayStores {
  readonly activity: ActivityStore;
  readonly clock: ClockStore;
}

const shared = new WeakMap<ChainGateway, GatewayStores>();

/**
 * The shared stores of an app-wide gateway, created on first use and kept for
 * the gateway's life. A private gateway (the walkthrough's) makes its own
 * with `createActivityStore` and disposes them.
 */
export function storesFor(gateway: ChainGateway): GatewayStores {
  let stores = shared.get(gateway);
  if (!stores) {
    stores = { activity: createActivityStore(gateway), clock: createClockStore(gateway) };
    shared.set(gateway, stores);
  }
  return stores;
}
