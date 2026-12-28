import { useState } from "react";
import type { ProveAndSubmitResult } from "../../chain/gateway.ts";
import { maskOf, schemeById } from "../../chain/schemes.ts";
import { intentHandlers, lazyWithPreload, usePreloadOnIdle } from "../../lib/preload.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import type { BoxSide } from "../board/index.ts";
import { LiveTheatre } from "../hood/lazy.ts";
import { type ProverStatus, ProveWithMenu } from "../proof/ProveWithMenu.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import type { ActionState } from "./useChainAction.ts";

/**
 * The live view of a proof run, fetched when a scheme is chosen: only
 * proof-mode bounties need it. The bounty page renders it beside this
 * control, so it stays after the run, when this control has gone.
 */
export const LiveProof = lazyWithPreload(() => import("../proof/LiveProof.tsx"), {
  prefetch: "on-demand",
});

/**
 * Proof mode's action on the bounty page (spec 8 "Proof-mode preview in
 * phase 1", 15.2): the "Prove with" menu of the bounty's accepted schemes,
 * then "Prove and submit". Choosing a scheme fetches its stub prover, and the
 * button waits for it. The proof's steps (witness, proving, chunks,
 * verification) show in the activity dock as they happen.
 */
export function ProveAction({
  bounty,
  acceptedSchemes,
  boxSide,
  state,
  onSubmit,
  unavailable = null,
}: {
  bounty: string;
  acceptedSchemes: readonly number[];
  boxSide: BoxSide;
  state: ActionState<ProveAndSubmitResult>;
  onSubmit: (scheme: number) => void;
  /** Why actions cannot run on this network, or null (spec 8 "Devnet preview"). */
  unavailable?: string | null;
}) {
  const [scheme, setScheme] = useState<number | null>(null);
  const [prover, setProver] = useState<{ scheme: number; status: ProverStatus } | null>(null);
  const status: ProverStatus = prover && prover.scheme === scheme ? prover.status : "idle";
  const running = state.status === "running";
  // The stages under the hood hold no prover, so they are warmed while idle and on intent.
  usePreloadOnIdle(LiveTheatre.preload);
  return (
    <div className="flex flex-col gap-4" data-proof-action="" data-bounty={bounty}>
      {running && scheme !== null ? (
        // The choice is made: while the proof runs, the menu folds to one line.
        <p className="flex flex-wrap items-center gap-2 text-ink-muted text-sm animate-enter">
          Proving with
          <span className="font-medium text-ink">
            {schemeById(scheme)?.label ?? `scheme ${scheme}`}
          </span>
          <Badge appearance="outline" className="h-5 px-2 text-2xs">
            Preview · stub prover
          </Badge>
        </p>
      ) : (
        <ProveWithMenu
          accepted={maskOf(acceptedSchemes)}
          value={scheme}
          onChange={(id) => {
            setScheme(id);
            void LiveProof.preload();
          }}
          boxSide={boxSide}
          onProverStatus={(id, next) => setProver({ scheme: id, status: next })}
        />
      )}
      <Button
        {...intentHandlers(LiveTheatre.preload)}
        variant="primary"
        block
        loading={running || status === "loading"}
        disabled={scheme === null || status === "failed" || unavailable !== null}
        onClick={() => {
          if (scheme === null) return;
          onSubmit(scheme);
        }}
      >
        {scheme === null ? "Choose a scheme to prove with" : "Prove and submit"}
      </Button>
      {unavailable ? (
        <p className="text-ink-muted text-xs" data-unavailable="">
          {unavailable}
        </p>
      ) : null}
      {state.status === "failed" ? <ErrorNotice error={state.error} /> : null}
    </div>
  );
}
