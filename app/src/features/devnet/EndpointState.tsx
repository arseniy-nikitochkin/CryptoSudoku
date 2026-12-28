import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconReplay } from "../../ui/icons-extra.tsx";
import { selectNetwork } from "../wallet/gateway.ts";
import { checkDevnetEndpoint, endpointProblem, useEndpointProblem } from "./endpoint.ts";

/**
 * What a list or page shows on devnet while the endpoint is not confirmed as
 * devnet's (spec 8 "Devnet", "Genesis hash"): why nothing is read, a retry
 * when the endpoint did not answer, and the way to the simulated chain. It
 * renders nothing while the endpoint is being checked or is confirmed, so the
 * screen keeps its skeleton or its data.
 */
export function EndpointState({
  name,
  size = "regular",
}: {
  /** Which list or page, for tests and styles. */
  name: string;
  size?: "regular" | "compact";
}) {
  const endpoint = useEndpointProblem();
  if (endpoint === null) return null;
  const failed = endpoint.status === "failed";
  return (
    <EmptyState
      name={`${name}-endpoint`}
      figure="box"
      size={size}
      title={failed ? "The RPC endpoint did not answer" : "This is not a devnet endpoint"}
      actions={
        <>
          {failed ? (
            <Button variant="primary" onClick={() => void checkDevnetEndpoint()}>
              <IconReplay size={16} />
              Try again
            </Button>
          ) : null}
          <Button
            variant={failed ? "quiet" : "primary"}
            onClick={() => selectNetwork("simulation")}
          >
            Switch to the simulated chain
          </Button>
        </>
      }
    >
      <p>Nothing is shown here. {endpointProblem(endpoint)}</p>
    </EmptyState>
  );
}
