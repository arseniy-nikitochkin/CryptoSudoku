import { Button } from "../../ui/Button.tsx";
import { checkDevnetEndpoint, useKnownDevnetEndpoint } from "../devnet/endpoint.ts";

/**
 * Why an action control is disabled on this network (spec 8 "Devnet"), with a
 * retry when the endpoint did not answer and trying again can help.
 */
export function UnavailableNote({ reason }: { reason: string | null }) {
  const endpoint = useKnownDevnetEndpoint();
  if (!reason) return null;
  return (
    <div className="flex flex-col items-start gap-2" data-unavailable="">
      <p className="text-ink-muted text-xs">{reason}</p>
      {endpoint.status === "failed" ? (
        <Button variant="quiet" size="sm" onClick={() => void checkDevnetEndpoint()}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}
