import { useState } from "react";
import type { Address } from "../../chain/types.ts";
import { activityDock } from "../../layout/activityDock.ts";
import { Button } from "../../ui/Button.tsx";
import { useGateway } from "../wallet/gateway.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";

/**
 * Testing controls that only the simulation has (spec 8: its clock can be moved
 * forward). Drawn in the same dashed outline as the board's testing aid, so it
 * reads as a tool for testing and not as a step of the product. The speed, pause
 * and fault controls belong to the activity dock; these two jump the clock to
 * this bounty's own times.
 */
export function SkipTools({
  bounty,
  proof,
}: {
  bounty: Address;
  /** A proof-mode bounty has one time, its expiry. */
  proof: boolean;
}) {
  const gateway = useGateway();
  const simulation = gateway?.simulation ?? null;
  const [busy, setBusy] = useState<"reveal-opens" | "reveal-deadline" | "expiry" | null>(null);
  const [error, setError] = useState<unknown>(null);
  if (!simulation) return null;

  const jump = async (target: "reveal-opens" | "reveal-deadline" | "expiry") => {
    setBusy(target);
    setError(null);
    activityDock.peek();
    try {
      await simulation.jumpTo(bounty, target);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testing-aid-clock="">
      <fieldset
        aria-label="Testing aid: move the simulated clock"
        className="min-w-0 rounded-md border border-line-strong border-dashed py-1 pr-1 pl-2.5"
      >
        <div className="inline-flex flex-wrap items-center gap-1">
          <span className="eyebrow">Testing aid</span>
          {proof ? (
            <Button
              variant="ghost"
              size="sm"
              loading={busy === "expiry"}
              onClick={() => void jump("expiry")}
            >
              Skip to expiry
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                loading={busy === "reveal-opens"}
                onClick={() => void jump("reveal-opens")}
              >
                Skip to reveal
              </Button>
              <Button
                variant="ghost"
                size="sm"
                loading={busy === "reveal-deadline"}
                onClick={() => void jump("reveal-deadline")}
              >
                Skip to reveal deadline
              </Button>
            </>
          )}
        </div>
      </fieldset>
      <ErrorNotice error={error} />
    </div>
  );
}
