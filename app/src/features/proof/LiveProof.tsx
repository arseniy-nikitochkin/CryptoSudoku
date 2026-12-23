import { useEffect, useRef } from "react";
import { useActivityState, useChainGateway } from "../activity/hooks.ts";
import type { ActivityState, OperationView } from "../activity/model.ts";
import { storesFor } from "../activity/store.ts";
import { ProofPipeline } from "./ProofPipeline.tsx";

/**
 * The pipeline of the person's own "prove and submit" on one bounty, started
 * at or after `since` (local `Date.now()`), drawn where they pressed the
 * button. The activity dock shows the same operation; this reads the same
 * store, so both move together.
 */
export default function LiveProof({ bounty, since }: { bounty: string; since: number }) {
  const gateway = useChainGateway("simulation");
  const stores = gateway ? storesFor(gateway) : null;
  const state = useActivityState(stores?.activity ?? null);
  const op = findOperation(state, bounty, since);
  const ref = useRef<HTMLDivElement>(null);
  const opId = op?.id;
  // Brings the pipeline into view once, when the operation first appears under the button.
  useEffect(() => {
    if (!opId) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
  }, [opId]);
  if (!op) return null;
  return (
    // The bottom margin keeps it clear of the floating activity toast.
    <div ref={ref} className="scroll-mb-28">
      <ProofPipeline op={op} className="animate-enter" />
    </div>
  );
}

function findOperation(state: ActivityState, bounty: string, since: number): OperationView | null {
  for (const id of state.order) {
    const op = state.operations[id];
    if (op?.startedAt !== undefined && op.startedAt < since) break;
    if (
      op?.kind === "prove-and-submit" &&
      op.info?.bounty === bounty &&
      op.info.actor.role === "user"
    ) {
      return op;
    }
  }
  return null;
}
