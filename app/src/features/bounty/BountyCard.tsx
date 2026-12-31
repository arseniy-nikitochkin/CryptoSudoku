import { Link } from "@tanstack/react-router";
import type { BountyView } from "../../chain/types.ts";
import { formatBoardSize, formatInteger } from "../../lib/format.ts";
import { intentHandlers } from "../../lib/preload.ts";
import { Countdown } from "../../ui/Countdown.tsx";
import { IconGrid } from "../../ui/icons.tsx";
import { Surface } from "../../ui/Surface.tsx";
import { useChainNow } from "../wallet/chainClock.ts";
import { warmGateway } from "../wallet/gateway.ts";
import {
  amountText,
  NotWellKnownMark,
  PhaseBadge,
  PreviewMark,
  submissionDeadline,
} from "./present.tsx";

/**
 * One bounty in the solver's list: board size, phase, prize per winner, winners,
 * commits so far and time left against the chain's clock. The whole card is the
 * link. Its parts match `BountyCardSkeleton`, so nothing shifts when it replaces it.
 */
export function BountyCard({ view }: { view: BountyView }) {
  const { account, status } = view;
  const now = useChainNow(status.clock.unixTimestamp);
  const proof = status.schedule.kind === "proof";
  return (
    <Surface as="li" padding="none" interactive className="flex" data-bounty={account.address}>
      <Link
        to="/bounties/$bountyId"
        params={{ bountyId: account.address }}
        {...intentHandlers(warmGateway)}
        className="flex min-w-0 flex-1 flex-col rounded-lg"
      >
        <span className="flex items-center justify-between gap-3 px-5 pt-5">
          <span className="flex items-center gap-3">
            <span className="grid size-8 place-items-center rounded-sm bg-sunken text-ink-muted">
              <IconGrid size={16} />
            </span>
            <span className="tabular font-mono text-ink text-sm">
              {formatBoardSize(account.boxSide)}
            </span>
          </span>
          <span className="flex items-center gap-2">
            <PreviewMark view={view} />
            <PhaseBadge phase={status.phase} proof={status.schedule.kind === "proof"} />
          </span>
        </span>
        <span className="flex flex-col gap-2 px-5 pt-6 pb-5">
          <span className="eyebrow">Prize per winner</span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="tabular font-light font-mono text-3xl text-ink leading-8 tracking-tight">
              {amountText(account.prizePerWinner, view.asset)}
            </span>
            <NotWellKnownMark asset={view.asset} />
          </span>
        </span>
        <dl className="mt-auto grid grid-cols-3 border-line border-t">
          <div className="flex flex-col gap-2 px-4 py-4">
            <dt className="eyebrow">Winners</dt>
            <dd className="tabular font-mono text-sm leading-4">{account.maxWinners}</dd>
          </div>
          <div className="flex flex-col gap-2 border-line border-l px-4 py-4">
            <dt className="eyebrow">{proof ? "Slots left" : "Commits"}</dt>
            <dd className="tabular font-mono text-sm leading-4">
              {formatInteger(proof ? status.openSlots : status.commits)}
            </dd>
          </div>
          <div className="flex flex-col gap-2 border-line border-l px-4 py-4">
            <dt className="eyebrow">Time left</dt>
            <dd className="text-sm leading-4">
              {now === null ? null : (
                <Countdown
                  deadline={submissionDeadline(view)}
                  now={now}
                  className="whitespace-nowrap text-xs"
                />
              )}
            </dd>
          </div>
        </dl>
      </Link>
    </Surface>
  );
}
