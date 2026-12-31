import { Suspense, useEffect, useRef } from "react";
import { schemeById } from "../../chain/schemes.ts";
import { LiveTheatre } from "../hood/lazy.ts";
import type { LiveBoard } from "../hood/model.ts";
import { hasHoodTrack } from "../hood/registry.ts";
import { TheatreSkeleton } from "../hood/TheatreSkeleton.tsx";
import { ProofPipeline } from "./ProofPipeline.tsx";
import { useProofOperation } from "./run.ts";

/**
 * The person's own "prove and submit" on one bounty, started at or after
 * `since` (local `Date.now()`), drawn where they pressed the button: the
 * stages under the hood for a proof system whose track exists (spec 8), else
 * the compact pipeline. The activity dock shows the same operation; this
 * reads the same store of the network it runs on, so both move together.
 */
export default function LiveProof({
  bounty,
  since,
  board = null,
}: {
  bounty: string;
  since: number;
  /** The board being proved, for the drawings. */
  board?: LiveBoard | null;
}) {
  const op = useProofOperation(bounty, since);
  const ref = useRef<HTMLDivElement>(null);
  const opId = op?.id;
  // Brings the pipeline into view once, when the operation first appears under the button.
  useEffect(() => {
    if (!opId) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" });
  }, [opId]);
  if (!op) return null;
  const system = op.proof?.scheme != null ? (schemeById(op.proof.scheme)?.system ?? null) : null;
  return (
    // The bottom margin keeps it clear of the floating activity toast.
    <div ref={ref} className="scroll-mb-28 pb-16 lg:pb-12">
      {system && hasHoodTrack(system) ? (
        <Suspense fallback={<TheatreSkeleton />}>
          <LiveTheatre op={op} board={board} className="animate-enter" />
        </Suspense>
      ) : (
        <ProofPipeline op={op} className="animate-enter" />
      )}
    </div>
  );
}
