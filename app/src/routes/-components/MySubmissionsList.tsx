import { Link } from "@tanstack/react-router";
import type { SolverStatus } from "../../chain/types.ts";
import { useSolverActions } from "../../features/bounty/actions.ts";
import { useActionsUnavailable } from "../../features/bounty/availability.ts";
import { ErrorNotice } from "../../features/bounty/ErrorNotice.tsx";
import { ErrorState } from "../../features/bounty/ErrorState.tsx";
import { type SubmissionRow, useMySubmissions } from "../../features/bounty/hooks.ts";
import { amountText, NotWellKnownMark } from "../../features/bounty/present.tsx";
import { SignerGate } from "../../features/bounty/SignerGate.tsx";
import { StaleNotice } from "../../features/bounty/StaleNotice.tsx";
import { WarningList } from "../../features/bounty/WarningList.tsx";
import { EndpointState } from "../../features/devnet/EndpointState.tsx";
import { useEndpointProblem } from "../../features/devnet/endpoint.ts";
import { useChainNow } from "../../features/wallet/chainClock.ts";
import { useSignerState } from "../../features/wallet/signer.ts";
import { formatBoardSize, shortenAddress } from "../../lib/format.ts";
import { Badge, type BadgeTone } from "../../ui/Badge.tsx";
import { Button, ButtonLink } from "../../ui/Button.tsx";
import { Countdown } from "../../ui/Countdown.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconGrid } from "../../ui/icons.tsx";
import { Loading } from "../../ui/Skeleton.tsx";
import { MINE_COLUMNS, MineRowsSkeleton, MineTable } from "./MineRows.tsx";
import { ProofUploads } from "./ProofUploads.tsx";

const COLUMNS = ["Bounty", "Status", "Next action"] as const;

const OUTCOME: Record<SolverStatus["outcome"], { label: string; tone: BadgeTone }> = {
  none: { label: "No submission", tone: "neutral" },
  pending: { label: "Waiting", tone: "accent" },
  "won-paid": { label: "Won and paid", tone: "success" },
  "won-unpaid": { label: "Won", tone: "accent" },
  "not-a-winner": { label: "Not a winner", tone: "neutral" },
  missed: { label: "Missed", tone: "neutral" },
  "closed-unknown": { label: "Submission closed", tone: "neutral" },
};

function Next({ status, now }: { status: SolverStatus; now: number }) {
  const actions = useSolverActions(status.bounty);
  // Every chain action is disabled with its reason while the network cannot act (spec 8 "Devnet").
  const unavailable = useActionsUnavailable();
  const next = status.nextAction;
  switch (next.kind) {
    case "reveal":
      // Without a stored solution the bounty page takes the board to reveal with (spec 5.5: no salt).
      return (
        <div className="flex flex-col items-start gap-2 @3xl/main:items-end">
          {status.solutionStored ? (
            <Button
              size="sm"
              variant="primary"
              loading={actions.reveal.running}
              onClick={() => void actions.reveal.run()}
              disabled={unavailable !== null}
              title={unavailable ?? undefined}
            >
              {next.alsoClaims ? "Reveal and claim" : "Reveal"}
            </Button>
          ) : (
            <ButtonLink
              to="/bounties/$bountyId"
              params={{ bountyId: status.bounty }}
              size="sm"
              variant="primary"
            >
              Reveal with your solution
            </ButtonLink>
          )}
          <span className="text-ink-muted text-xs">
            Closes in <Countdown deadline={next.closesAt} now={now} className="text-ink" />
          </span>
          <div role="status">
            {actions.reveal.state.status === "failed" ? (
              <ErrorNotice error={actions.reveal.state.error} />
            ) : null}
          </div>
        </div>
      );
    case "claim":
      return (
        <div className="flex flex-col items-start gap-2 @3xl/main:items-end">
          <Button
            size="sm"
            variant="primary"
            loading={actions.claim.running}
            onClick={() => void actions.claim.run()}
            disabled={unavailable !== null}
            title={unavailable ?? undefined}
          >
            Claim prize
          </Button>
          <div role="status">
            {actions.claim.state.status === "failed" ? (
              <ErrorNotice error={actions.claim.state.error} />
            ) : null}
          </div>
        </div>
      );
    case "close-submission":
      return (
        <div className="flex flex-col items-start gap-2 @3xl/main:items-end">
          <Button
            size="sm"
            variant="quiet"
            loading={actions.closeSubmission.running}
            onClick={() => void actions.closeSubmission.run()}
            disabled={unavailable !== null}
            title={unavailable ?? undefined}
          >
            Recover rent
          </Button>
          <div role="status">
            {actions.closeSubmission.state.status === "failed" ? (
              <ErrorNotice error={actions.closeSubmission.state.error} />
            ) : null}
          </div>
        </div>
      );
    case "wait":
      return (
        <span className="text-ink-muted text-sm">
          {next.waitsFor === "reveal" ? "Reveal opens in " : "Payout opens in "}
          <Countdown deadline={next.opensAt} now={now} className="text-ink" />
        </span>
      );
    case "commit":
      return (
        <span className="text-ink-muted text-sm">
          Commits close in <Countdown deadline={next.closesAt} now={now} className="text-ink" />
        </span>
      );
    case "prove":
      return (
        <span className="text-ink-muted text-sm">
          Proofs close in <Countdown deadline={next.closesAt} now={now} className="text-ink" />
        </span>
      );
    case "nothing":
      return <span className="text-ink-faint text-sm">Nothing to do</span>;
  }
}

function Row({ row }: { row: SubmissionRow }) {
  const { status, bounty } = row;
  const now = useChainNow(bounty?.status.clock.unixTimestamp ?? null);
  const outcome = OUTCOME[status.outcome];
  return (
    <li
      className={`grid items-center gap-4 px-6 py-5 ${MINE_COLUMNS}`}
      data-bounty={status.bounty}
      data-outcome={status.outcome}
    >
      <Link
        to="/bounties/$bountyId"
        params={{ bountyId: status.bounty }}
        className="flex min-w-0 items-center gap-4 rounded-xs"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-sm bg-sunken text-ink-muted">
          <IconGrid size={18} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="tabular truncate font-mono text-ink text-sm">
            {shortenAddress(status.bounty, 5)}
          </span>
          {bounty ? (
            <span className="tabular truncate font-mono text-ink-muted text-xs">
              {formatBoardSize(bounty.account.boxSide)} ·{" "}
              {amountText(bounty.account.prizePerWinner, bounty.asset, 4)}
            </span>
          ) : null}
          {bounty ? <NotWellKnownMark asset={bounty.asset} /> : null}
        </span>
      </Link>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge tone={outcome.tone}>{outcome.label}</Badge>
        {status.seq !== null ? (
          <span className="tabular font-mono text-ink-muted text-xs">#{status.seq}</span>
        ) : null}
      </span>
      <div className="@3xl/main:justify-self-end">
        {now === null ? null : <Next status={status} now={now} />}
      </div>
      {status.warnings.length > 0 ? (
        <div className="@3xl/main:col-span-3">
          <WarningList warnings={status.warnings} />
        </div>
      ) : null}
    </li>
  );
}

/** The signer's submissions, each with its result, its next action and when it opens. */
export function MySubmissionsList() {
  const { signer, restored } = useSignerState();
  const query = useMySubmissions(signer?.address ?? null);
  const endpointProblem = useEndpointProblem();
  if (endpointProblem !== null) return <EndpointState name="my-submissions" />;
  if (restored && !signer) return <SignerGate action="see the solutions you sent" fill />;
  if (query.error && query.data === undefined) {
    return (
      <ErrorState
        name="my-submissions"
        title="Your submissions could not be read"
        error={query.error}
        onRetry={query.retry}
      />
    );
  }
  if (!signer || query.data === undefined) {
    return (
      <Loading label="Reading your submissions">
        <MineTable columns={COLUMNS}>
          <MineRowsSkeleton />
        </MineTable>
      </Loading>
    );
  }
  if (query.data.length === 0) {
    return (
      <>
        <StaleNotice error={query.error} onRetry={query.retry} />
        <ProofUploads solver={signer.address} />
        <EmptyState
          name="my-submissions"
          figure="track"
          title="You have not sent a solution yet"
          actions={
            <ButtonLink to="/bounties" variant="primary">
              Find a bounty to solve
            </ButtonLink>
          }
        >
          <p>
            Solve a puzzle and commit to the solution, or prove it on a bounty in proof mode. Each
            one shows here with what to do next and when it opens.
          </p>
        </EmptyState>
      </>
    );
  }
  return (
    <>
      <StaleNotice error={query.error} onRetry={query.retry} />
      <ProofUploads solver={signer.address} />
      <MineTable columns={COLUMNS}>
        {query.data.map((row) => (
          <Row key={row.status.bounty} row={row} />
        ))}
      </MineTable>
    </>
  );
}
