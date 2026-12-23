import { createContext, useContext, useSyncExternalStore } from "react";
import type { ChainClock } from "../../chain/index.ts";
import { useChainClock } from "./hooks.ts";
import type { ClockStore } from "./store.ts";

/** What the activity views share below their root: the clock store and token symbols. */
export interface ActivityViewContext {
  readonly clock: ClockStore | null;
  readonly symbols: ReadonlyMap<string, string>;
}

const NO_SYMBOLS: ReadonlyMap<string, string> = new Map();

/** Provided by `ActivityPanel` and the walkthrough. */
export const ActivityContext = createContext<ActivityViewContext>({
  clock: null,
  symbols: NO_SYMBOLS,
});

/** The shared view context. */
export function useActivityView(): ActivityViewContext {
  return useContext(ActivityContext);
}

/**
 * The chain's clock, for leaf components only: it changes every slot, about
 * 2.5 times a second at speed 1, so the components that read it stay small.
 */
export function useClock(): ChainClock | null {
  return useChainClock(useActivityView().clock);
}

const noSubscribe = () => () => {};
const DEFAULT_MS_PER_SLOT = 400;

/** Real milliseconds per slot: changes only with the simulation's speed, so it costs no render per slot. */
export function useMsPerSlot(): number {
  const { clock } = useActivityView();
  return useSyncExternalStore(
    clock ? clock.subscribe : noSubscribe,
    () => clock?.getClock()?.msPerSlot ?? DEFAULT_MS_PER_SLOT,
    () => DEFAULT_MS_PER_SLOT,
  );
}
