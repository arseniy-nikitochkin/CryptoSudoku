import { useSyncExternalStore } from "react";
import { getNetwork, subscribeNetwork, useGatewayIfLoaded } from "../wallet/gateway.ts";

/**
 * Why chain actions cannot run on the selected network (spec 8 "Devnet
 * preview before M7 and M8"), in the words every disabled control shows.
 */
export const ACTIONS_UNAVAILABLE_REASON =
  "This version of the app does not act on devnet yet. Use the simulated chain meanwhile.";

/**
 * The reason chain actions are disabled on the selected network, or null when
 * they run. The devnet preview's gateway reports `available === false`; until
 * the selected network's gateway has loaded, only the simulation counts as
 * able to act, so that no control is offered on devnet even for a moment.
 * Puzzle generation and auto-fill do not ask: they stay available.
 */
export function useActionsUnavailable(): string | null {
  const network = useSyncExternalStore(subscribeNetwork, getNetwork, () => "simulation" as const);
  const gateway = useGatewayIfLoaded();
  const available =
    gateway !== null && gateway.network === network ? gateway.available : network === "simulation";
  return available ? null : ACTIONS_UNAVAILABLE_REASON;
}
