import { ChainError } from "../../chain/errors.ts";
import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconReplay } from "../../ui/icons-extra.tsx";
import { NotActingState } from "../devnet/NotActingState.tsx";
import { describeError, isStaleBuildError } from "./errors.ts";

/**
 * A screen's data could not be read: what happened in plain words, and the
 * one thing to do about it. Files missing after a deploy need a reload; a
 * read the devnet preview does not make (`NotWiredError`) gets the preview's
 * own state, with the way back to the simulated chain (spec 8); anything else
 * gets another try.
 */
export function ErrorState({
  error,
  onRetry,
  name,
  title = "This could not be loaded",
  what = "Bounties",
}: {
  error: unknown;
  onRetry: () => void;
  /** Which list or screen failed, for tests and styles. */
  name?: string;
  title?: string;
  /** What the screen shows, as the start of a sentence, for the devnet preview's state. */
  what?: string;
}) {
  if (error instanceof ChainError && error.detail.kind === "not-wired") {
    return <NotActingState name={name ?? "page"} what={what} />;
  }
  const stale = isStaleBuildError(error);
  const plain = describeError(error);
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
          <Button variant="quiet" onClick={onRetry}>
            <IconReplay size={16} />
            Try again
          </Button>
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
