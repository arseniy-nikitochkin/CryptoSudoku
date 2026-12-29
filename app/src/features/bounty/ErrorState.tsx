import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconReplay } from "../../ui/icons-extra.tsx";
import { useSelectedNetwork } from "../devnet/endpoint.ts";
import { selectNetwork } from "../wallet/gateway.ts";
import { describeError, isStaleBuildError } from "./errors.ts";

/**
 * A screen's data could not be read: what happened in plain words, and the
 * one thing to do about it. Files missing after a deploy need a reload;
 * anything else gets another try.
 */
export function ErrorState({
  error,
  onRetry,
  name,
  title = "This could not be loaded",
}: {
  error: unknown;
  onRetry: () => void;
  /** Which list or screen failed, for tests and styles. */
  name?: string;
  title?: string;
}) {
  const devnet = useSelectedNetwork() === "devnet";
  const stale = isStaleBuildError(error);
  const plain = describeError(error, { reading: true });
  return (
    <EmptyState
      figure="fault"
      tone="danger"
      role="alert"
      name={name ? `${name}-error` : "error"}
      title={stale ? "A newer version is out" : title}
      actions={
        stale ? (
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload the page
          </Button>
        ) : (
          <>
            <Button variant="quiet" onClick={onRetry}>
              <IconReplay size={16} />
              Try again
            </Button>
            {devnet ? (
              // A first visit opens devnet: when it cannot be read, the simulation is one press away.
              <Button variant="ghost" onClick={() => selectNetwork("simulation")}>
                Switch to the simulated chain
              </Button>
            ) : null}
          </>
        )
      }
    >
      <p>
        {stale
          ? "The app was updated while this page was open, and the part it needs now is no longer served. Reloading gets the current version."
          : plain.summary}
        {!stale && plain.name ? (
          <>
            {" "}
            <code className="whitespace-nowrap font-mono text-xs opacity-80">{plain.name}</code>
          </>
        ) : null}
      </p>
    </EmptyState>
  );
}
