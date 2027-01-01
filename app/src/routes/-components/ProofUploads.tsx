import type { Address } from "@solana/kit";
import { Link } from "@tanstack/react-router";
import type { ProofUploadAccount } from "../../chain/types.ts";
import { useSolverActions } from "../../features/bounty/actions.ts";
import { useActionsUnavailable } from "../../features/bounty/availability.ts";
import { ErrorNotice } from "../../features/bounty/ErrorNotice.tsx";
import { useProofUploads } from "../../features/bounty/hooks.ts";
import { useRunsOn } from "../../features/proof/run.ts";
import { formatSol, shortenAddress } from "../../lib/format.ts";
import { Button } from "../../ui/Button.tsx";
import { Surface } from "../../ui/Surface.tsx";

function UploadRow({ upload }: { upload: ProofUploadAccount }) {
  const { closeSubmission } = useSolverActions(upload.bounty);
  const unavailable = useActionsUnavailable();
  const busy = useRunsOn(upload.bounty, upload.solver);
  const reason =
    unavailable ?? (busy ? "Another action of this account on this bounty is running." : null);
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-6 py-5"
      data-proof-upload={upload.address}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <Link
          to="/bounties/$bountyId"
          params={{ bountyId: upload.bounty }}
          className="tabular truncate rounded-xs font-mono text-ink text-sm"
        >
          {shortenAddress(upload.bounty, 5)}
        </Link>
        <span className="tabular font-mono text-ink-muted text-xs">
          Deposit {formatSol(upload.lamports)}
        </span>
      </span>
      <span className="flex flex-col items-start gap-2 @3xl/main:items-end">
        <Button
          size="sm"
          variant="quiet"
          loading={closeSubmission.running}
          onClick={() => void closeSubmission.run()}
          disabled={!closeSubmission.running && reason !== null}
          title={reason ?? undefined}
        >
          Close and get the deposit back
        </Button>
        <span role="status">
          {closeSubmission.state.status === "failed" ? (
            <ErrorNotice error={closeSubmission.state.error} />
          ) : null}
        </span>
      </span>
    </li>
  );
}

/**
 * The account's proof uploads that are still open (spec 8 "The solver's
 * list"), each with its deposit and a button that closes it. Nothing while it
 * has none.
 */
export function ProofUploads({ solver }: { solver: Address }) {
  const query = useProofUploads(solver);
  const uploads = query.data ?? [];
  if (uploads.length === 0 && !query.error) return null;
  return (
    <section aria-labelledby="proof-uploads" className="mb-8 flex flex-col gap-3">
      <h3 id="proof-uploads" className="font-medium text-ink text-sm">
        Unfinished proof uploads
      </h3>
      {query.error ? (
        <div className="flex flex-wrap items-center gap-3">
          <ErrorNotice error={query.error} />
          <Button variant="ghost" size="sm" onClick={query.retry}>
            Try again
          </Button>
        </div>
      ) : null}
      {uploads.length > 0 ? (
        <>
          <p className="max-w-prose text-ink-muted text-sm">
            These proofs were being sent in parts, and each upload still holds its deposit. Proving
            again on the same bounty goes on with the upload. Closing it returns the deposit. If a
            run ended without an answer, wait a minute first: the proof may still arrive, and
            closing the upload would stop it. Do not close one that is still being sent from another
            tab or device.
          </p>
          <Surface padding="none">
            <ul className="divide-y divide-line">
              {uploads.map((upload) => (
                <UploadRow key={upload.address} upload={upload} />
              ))}
            </ul>
          </Surface>
        </>
      ) : null}
    </section>
  );
}
