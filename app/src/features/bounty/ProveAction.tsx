import { useEffect, useState } from "react";
import type { ProveAndSubmitResult } from "../../chain/gateway.ts";
import { measuredFor, schemeById } from "../../chain/schemes.ts";
import { intentHandlers, lazyWithPreload, usePreloadOnIdle } from "../../lib/preload.ts";
import { Button } from "../../ui/Button.tsx";
import type { ProofView } from "../activity/model.ts";
import type { BoxSide } from "../board/index.ts";
import { LiveTheatre } from "../hood/lazy.ts";
import { msText, proofTransactions } from "../proof/figures.ts";
import { canSolveHere, type ProofNetwork } from "../proof/offered.ts";
import { ProveWithMenu } from "../proof/ProveWithMenu.tsx";
import { isProving, proverStartedAt, useProofOperation } from "../proof/run.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { isProverNotLoaded } from "./errors.ts";
import { UnavailableNote } from "./UnavailableNote.tsx";
import type { ActionState } from "./useChainAction.ts";

/**
 * The live view of a proof run: only proof-mode bounties need it. The bounty
 * page renders it beside this control, so it stays after the run, when this
 * control has gone. It holds no prover.
 */
export const LiveProof = lazyWithPreload(() => import("../proof/LiveProof.tsx"), {
  prefetch: "on-demand",
});

/**
 * Proof mode's action on the bounty page (spec 8 "Solving"): the "Prove with"
 * menu with the bounty's scheme, then "Prove and submit". The prover is
 * fetched when the proof starts, not before (15.2). While it proves, the
 * control says that it runs in this browser, shows the time so far beside the
 * time measured for this board size, and offers to cancel, which sends
 * nothing. A second press while a proof or its transaction runs starts nothing.
 */
export function ProveAction({
  bounty,
  scheme,
  boxSide,
  network,
  state,
  since,
  onSubmit,
  onCancel,
  unavailable = null,
}: {
  bounty: string;
  /** The bounty's scheme id. */
  scheme: number;
  boxSide: BoxSide;
  network: ProofNetwork;
  state: ActionState<ProveAndSubmitResult>;
  /** When the last proof run was asked for (local `Date.now()`), or null. */
  since: number | null;
  onSubmit: () => void;
  /** Cancels the running proof. */
  onCancel: () => void;
  /** Why actions cannot run on this network, or null (spec 8 "Devnet"). */
  unavailable?: string | null;
}) {
  const running = state.status === "running";
  const op = useProofOperation(bounty, running ? since : null);
  const proving = running && (op === null || isProving(op));
  const provable = canSolveHere(network, scheme, boxSide);
  // The stages under the hood hold no prover, so they are warmed while idle and on intent.
  usePreloadOnIdle(LiveTheatre.preload);
  return (
    <div className="flex flex-col gap-4" data-proof-action="" data-bounty={bounty}>
      <ProveWithMenu scheme={scheme} boxSide={boxSide} network={network} />
      {running ? (
        <Proving
          scheme={scheme}
          boxSide={boxSide}
          network={network}
          proving={proving}
          startedAt={op ? proverStartedAt(op) : null}
          parts={op?.proof ?? null}
          onCancel={onCancel}
        />
      ) : null}
      {provable && !running ? <UploadNote scheme={scheme} network={network} /> : null}
      {provable ? (
        <Button
          {...intentHandlers(LiveTheatre.preload)}
          variant="primary"
          block
          loading={running}
          disabled={unavailable !== null}
          onClick={() => {
            if (running) return;
            onSubmit();
          }}
        >
          Prove and submit
        </Button>
      ) : null}
      <UnavailableNote reason={unavailable} />
      {state.status === "failed" ? <ErrorNotice error={state.error} /> : null}
      {state.status === "failed" && isProverNotLoaded(state.error) ? (
        <Button variant="quiet" onClick={() => window.location.reload()} data-reload="">
          Reload the page
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Before the start of a proof that is uploaded (spec 7.5): how many transactions, and the deposit.
 * Its size is devnet's (15.17); the simulation has a rent rate of its own.
 */
function UploadNote({ scheme: id, network }: { scheme: number; network: ProofNetwork }) {
  const scheme = schemeById(id);
  if (scheme?.delivery !== "chunked") return null;
  return (
    <p className="text-ink-muted text-sm" data-upload-note="">
      This proof is too large for one transaction, so it is sent in about{" "}
      {proofTransactions(scheme)} transactions. Your wallet pays a deposit for the upload
      {network === "devnet" ? ", up to 0.13 SOL" : ""}, and it comes back with the prize.
    </p>
  );
}

/** The proof while it runs: where, the time so far beside the time measured, and the cancel. */
function Proving({
  scheme: id,
  boxSide,
  network,
  proving,
  startedAt,
  parts,
  onCancel,
}: {
  scheme: number;
  boxSide: BoxSide;
  network: ProofNetwork;
  proving: boolean;
  startedAt: number | null;
  /** The proof's parts, for one that is uploaded. */
  parts: Pick<ProofView, "chunkTotal" | "chunkCounts" | "chunksHeld"> | null;
  onCancel: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!proving) return;
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [proving]);
  const scheme = schemeById(id);
  const figure = scheme?.figures.browserProvingTime;
  const measured = figure ? measuredFor(figure, boxSide) : null;
  const size = `${boxSide * boxSide}x${boxSide * boxSide}`;
  const elapsed = startedAt === null ? 0 : Math.max(0, now - startedAt);
  if (!proving) {
    const uploaded = scheme?.delivery === "chunked";
    const total = uploaded ? (parts?.chunkTotal ?? 0) : 0;
    const written = Math.min(
      total,
      (parts?.chunksHeld ?? 0) +
        (parts?.chunkCounts.written ?? 0) +
        (parts?.chunkCounts.confirmed ?? 0),
    );
    if (uploaded && total === 0) {
      return (
        <p className="text-ink-muted text-sm animate-enter" data-proving="opening">
          The proof is ready. Opening the upload, which takes the deposit from your wallet.
        </p>
      );
    }
    if (total > 0 && written < total) {
      return (
        <p className="text-ink-muted text-sm animate-enter" data-proving="uploading">
          The proof is ready. Sending it in parts: {written} of {total} written.
        </p>
      );
    }
    return (
      <p className="text-ink-muted text-sm animate-enter" data-proving="sending">
        The proof is ready. Sending it to the program, which checks it and pays in the same
        transaction.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 animate-enter" data-proving="running">
      <p className="text-ink text-sm">
        {startedAt === null
          ? "Getting ready. The proof starts once no other action of this account on this bounty is running."
          : network === "devnet"
            ? "Making the proof in this browser. Your solution stays here."
            : "The stub prover is working in this browser."}
      </p>
      <p className="tabular flex flex-wrap gap-x-4 gap-y-1 text-ink-muted text-xs">
        <span>
          So far <span className="font-mono text-ink">{msText(elapsed)}</span>
        </span>
        {measured !== null && figure?.measured ? (
          <span title={`Measured: ${figure.where}.`}>
            Measured for a {size} board{" "}
            <span className="font-mono text-ink">{msText(measured)}</span>
            {network === "simulation" ? ", for the real prover" : ""}
          </span>
        ) : (
          <span>No time has been measured for this scheme.</span>
        )}
      </p>
      <Button variant="quiet" size="sm" onClick={onCancel} data-cancel-proof="">
        Cancel the proof
      </Button>
      <p className="text-ink-faint text-xs">Cancelling before the proof is made sends nothing.</p>
    </div>
  );
}
