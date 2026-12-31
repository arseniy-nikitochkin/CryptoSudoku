import { Link } from "@tanstack/react-router";
import type { BountyView } from "../../chain/types.ts";
import { CreatorAction } from "../../features/bounty/CreatorPanel.tsx";
import { ErrorState } from "../../features/bounty/ErrorState.tsx";
import { useMyBounties } from "../../features/bounty/hooks.ts";
import {
  amountText,
  NotWellKnownMark,
  PhaseBadge,
  PreviewMark,
} from "../../features/bounty/present.tsx";
import { SignerGate } from "../../features/bounty/SignerGate.tsx";
import { StaleNotice } from "../../features/bounty/StaleNotice.tsx";
import { EndpointState } from "../../features/devnet/EndpointState.tsx";
import { useEndpointProblem } from "../../features/devnet/endpoint.ts";
import { useChainNow } from "../../features/wallet/chainClock.ts";
import { useSignerState } from "../../features/wallet/signer.ts";
import { formatBoardSize, shortenAddress } from "../../lib/format.ts";
import { ButtonLink } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { IconGrid } from "../../ui/icons.tsx";
import { Loading } from "../../ui/Skeleton.tsx";
import { MINE_COLUMNS, MineRowsSkeleton, MineTable } from "./MineRows.tsx";

const COLUMNS = ["Bounty", "Commits · winners", "Next"] as const;

function Row({ view }: { view: BountyView }) {
  const { account, status } = view;
  const now = useChainNow(status.clock.unixTimestamp) ?? status.clock.unixTimestamp;
  const proof = status.schedule.kind === "proof";
  return (
    <li
      className={`grid items-center gap-4 px-6 py-5 ${MINE_COLUMNS}`}
      data-bounty={account.address}
      data-phase={status.phase}
    >
      <Link
        to="/bounties/$bountyId"
        params={{ bountyId: account.address }}
        className="flex min-w-0 items-center gap-4 rounded-xs"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-sm bg-sunken text-ink-muted">
          <IconGrid size={18} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="tabular truncate font-mono text-ink text-sm">
            {shortenAddress(account.address, 5)}
          </span>
          <span className="tabular truncate font-mono text-ink-muted text-xs">
            {formatBoardSize(account.boxSide)} · {amountText(account.prizePerWinner, view.asset, 4)}{" "}
            × {account.maxWinners}
          </span>
          <span className="empty:hidden">
            <NotWellKnownMark asset={view.asset} />
          </span>
        </span>
      </Link>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PhaseBadge phase={status.phase} proof={status.schedule.kind === "proof"} />
        <PreviewMark view={view} />
        <span className="tabular font-mono text-ink-muted text-xs">
          {proof ? "" : `${status.commits} commit${status.commits === 1 ? "" : "s"} · `}
          {status.winnersLen}/{status.maxWinners} won
        </span>
      </span>
      <div className="@3xl/main:justify-self-end">
        <CreatorAction view={view} now={now} compact />
      </div>
    </li>
  );
}

/** The bounties the signer created, each with its phase and the close or pay action. */
export function MyBountiesList() {
  const { signer, restored } = useSignerState();
  const query = useMyBounties(signer?.address ?? null);
  const endpointProblem = useEndpointProblem();
  if (endpointProblem !== null) return <EndpointState name="my-bounties" />;
  if (restored && !signer) return <SignerGate action="see the bounties you created" fill />;
  if (query.error && query.data === undefined) {
    return (
      <ErrorState
        name="my-bounties"
        title="Your bounties could not be read"
        error={query.error}
        onRetry={query.retry}
      />
    );
  }
  if (!signer || query.data === undefined) {
    return (
      <Loading label="Reading your bounties">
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
        <EmptyState
          name="my-bounties"
          figure="box"
          title="You have not created a bounty yet"
          actions={
            <ButtonLink to="/create" variant="primary">
              Create a bounty
            </ButtonLink>
          }
        >
          <p>
            Set a puzzle, fund the prize and choose how many solvers share it. Your bounties show
            here with their phase, and the button to pay out or close each one.
          </p>
        </EmptyState>
      </>
    );
  }
  return (
    <>
      <StaleNotice error={query.error} onRetry={query.retry} />
      <MineTable columns={COLUMNS}>
        {query.data.map((view) => (
          <Row key={view.account.address} view={view} />
        ))}
      </MineTable>
    </>
  );
}
