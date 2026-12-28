import { endpointProblem, useDevnetEndpoint, useSelectedNetwork } from "../devnet/endpoint.ts";
import { useGatewayIfLoaded } from "../wallet/gateway.ts";

/** Said while the endpoint's genesis hash is being read (spec 8 "Devnet", "Genesis hash"). */
const CHECKING = "Checking that the RPC endpoint is devnet. Nothing is sent until it is confirmed.";

/** Said when the selected network's gateway cannot act. */
const NOT_AVAILABLE = "Actions are not available on this network right now.";

/**
 * The reason chain actions are disabled on the selected network, or null when
 * they run. On devnet nothing is sent until the endpoint's genesis hash is
 * confirmed as devnet's; after that, the loaded gateway says whether it can
 * act. Puzzle generation and auto-fill do not ask: they stay available.
 */
export function useActionsUnavailable(): string | null {
  const network = useSelectedNetwork();
  const endpoint = useDevnetEndpoint();
  const gateway = useGatewayIfLoaded();
  if (network === "devnet" && endpoint.status !== "devnet")
    return endpointProblem(endpoint) ?? CHECKING;
  if (gateway !== null && gateway.network === network && !gateway.available) return NOT_AVAILABLE;
  return null;
}
