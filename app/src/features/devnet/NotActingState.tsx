import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { selectNetwork } from "../wallet/gateway.ts";
import { type DevnetEndpoint, useDevnetEndpoint } from "./endpoint.ts";

/** What the preview cannot do yet, in the words every list and page uses (spec 8). */
export const NOT_ACTING_TITLE = "This version of the app does not act on devnet yet";

/** Why the preview reads nothing, when the endpoint is not confirmed as devnet; null when it is. */
export function endpointProblem(endpoint: DevnetEndpoint): string | null {
  switch (endpoint.status) {
    case "other":
      return `The configured RPC endpoint is not devnet: its genesis hash is ${endpoint.genesisHash}. The preview reads nothing from it.`;
    case "failed":
      return "The RPC endpoint could not be reached to confirm that it is devnet, so the preview reads nothing yet.";
    default:
      return null;
  }
}

/**
 * What a bounty list or page shows in the devnet preview (spec 8 "Devnet
 * preview before M7 and M8"): this version of the app does not act on devnet
 * yet, so there is nothing to list, and the simulated chain has the whole app,
 * one press away.
 */
export function NotActingState({
  name,
  what = "Bounties",
  size = "regular",
}: {
  /** Which list or page, for tests and styles. */
  name: string;
  /** What would be shown here, as the start of a sentence. */
  what?: string;
  size?: "regular" | "compact";
}) {
  const endpoint = useDevnetEndpoint();
  const problem = endpointProblem(endpoint);
  // What is real is said once the endpoint is confirmed as devnet; why nothing is read, when it is not.
  const real =
    endpoint.status === "devnet"
      ? "Your wallet, its SOL balance and the chain's clock are real."
      : null;
  return (
    <EmptyState
      name={`${name}-devnet-preview`}
      figure="box"
      size={size}
      title={NOT_ACTING_TITLE}
      actions={
        <Button variant="primary" onClick={() => selectNetwork("simulation")}>
          Switch to the simulated chain
        </Button>
      }
    >
      <p>
        {what} are not read on devnet in this preview, and nothing is sent. {problem ?? real} The
        simulated chain runs the whole app in this browser.
      </p>
    </EmptyState>
  );
}
