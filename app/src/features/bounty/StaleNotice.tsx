import { Button } from "../../ui/Button.tsx";
import { IconAlert } from "../../ui/icons.tsx";
import { useSelectedNetwork } from "../devnet/endpoint.ts";

/**
 * Shown above data that is still on screen after a refresh failed (spec 8
 * "Devnet", "Refreshing"): what is shown is the last answer, and it is not up
 * to date. A refresh that works clears it. Its live region is there before its
 * content. On devnet a line is kept for it, so that the content below does not
 * jump when it appears.
 */
export function StaleNotice({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const reserve = useSelectedNetwork() === "devnet";
  const shown = error !== null && error !== undefined;
  return (
    <div
      role="status"
      data-stale={shown ? "" : undefined}
      className={reserve ? "mb-4 min-h-8" : shown ? "mb-4" : undefined}
    >
      {shown ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-ink-muted text-sm">
          <IconAlert size={16} className="shrink-0 text-warning" />
          <span className="min-w-0">
            This is not up to date: the last refresh failed. What is shown is what was read before.
          </span>
          <Button variant="ghost" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
