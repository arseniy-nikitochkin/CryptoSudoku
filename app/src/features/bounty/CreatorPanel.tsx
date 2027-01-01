import type { BountyView } from "../../chain/types.ts";
import { shortenAddress } from "../../lib/format.ts";
import { Button } from "../../ui/Button.tsx";
import { Countdown } from "../../ui/Countdown.tsx";
import { ActionTransaction } from "../devnet/explorer.tsx";
import { type PayWinnersResult, useCreatorActions } from "./actions.ts";
import { useActionsUnavailable } from "./availability.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { amountText } from "./present.tsx";
import { UnavailableNote } from "./UnavailableNote.tsx";

/**
 * What the creator can do now, from `BountyStatus.creatorAction` (spec 5.3
 * `close_bounty_*`, 8 "Creator mode"): close and refund, pay the unpaid winners,
 * or wait. `compact` leaves out the explanations, for a row of a list. On a
 * network where actions cannot run, the controls are disabled with the reason.
 */
export function CreatorAction({
  view,
  now,
  compact = false,
}: {
  view: BountyView;
  now: number;
  compact?: boolean;
}) {
  const { close, pay } = useCreatorActions(view);
  const unavailable = useActionsUnavailable();
  const asset = view.asset;
  return (
    <div className="flex flex-col gap-3">
      <CreatorStep
        view={view}
        now={now}
        compact={compact}
        close={close}
        pay={pay}
        unavailable={unavailable}
      />
      {/* Kept after the status moves on: closing changes the next action, and the note must stay. */}
      <div role="status" className="flex flex-col gap-1" data-notices="">
        {close.state.status === "done" ? (
          <p className="text-ink-muted text-sm">
            {close.state.result.refunded > 0n
              ? `Refunded ${amountText(close.state.result.refunded, asset, 4)}. `
              : ""}
            {close.state.result.closed ? "The bounty is closed." : "Unpaid winners remain."}
          </p>
        ) : null}
        {close.state.status === "done" ? (
          <ActionTransaction
            signatures={close.state.result.signatures}
            simulated={close.state.result.simulated}
          />
        ) : null}
        {pay.state.status === "done" ? <PayResult result={pay.state.result} /> : null}
      </div>
    </div>
  );
}

/** Every claim's result: who was paid, and who failed with what. */
function PayResult({ result }: { result: PayWinnersResult }) {
  const undecided = result.unknown.length > 0;
  return (
    <div className="flex flex-col gap-1" data-pay-result="">
      <p className="text-ink-muted text-sm">
        {result.paid.length === 0
          ? undecided
            ? ""
            : "Nobody was paid."
          : `Paid ${result.paid.length} winner${result.paid.length === 1 ? "" : "s"}: ${result.paid.map((s) => shortenAddress(s, 4)).join(", ")}.`}{" "}
        {result.closed ? "The bounty is closed." : ""}
      </p>
      {result.landed.map((sent) => (
        <ActionTransaction
          key={sent.operationId}
          signatures={sent.signatures}
          simulated={sent.simulated}
        />
      ))}
      {result.unknown.map((u) => (
        <div key={u.solver} className="flex flex-col gap-0.5" data-pay-unknown={u.solver}>
          <p className="text-ink-muted text-xs">
            Outcome not known: <span className="font-mono">{shortenAddress(u.solver, 4)}</span>
          </p>
          <ErrorNotice error={u.error} />
        </div>
      ))}
      {result.failed.map((f) => (
        <div key={f.solver} className="flex flex-col gap-0.5" data-pay-failed={f.solver}>
          <p className="text-ink-muted text-xs">
            Not paid: <span className="font-mono">{shortenAddress(f.solver, 4)}</span>
          </p>
          <ErrorNotice error={f.error} />
        </div>
      ))}
      {result.closeError ? <ErrorNotice error={result.closeError} /> : null}
    </div>
  );
}

type CreatorActions = ReturnType<typeof useCreatorActions>;

function CreatorStep({
  view,
  now,
  compact,
  close,
  pay,
  unavailable,
}: {
  view: BountyView;
  now: number;
  compact: boolean;
  close: CreatorActions["close"];
  pay: CreatorActions["pay"];
  unavailable: string | null;
}) {
  const action = view.status.creatorAction;
  const asset = view.asset;
  const reason = <UnavailableNote reason={unavailable} />;
  switch (action.kind) {
    case "close":
      return (
        <div className="flex flex-col gap-3" data-creator="close">
          <Button
            variant="primary"
            block={!compact}
            size={compact ? "sm" : "md"}
            loading={close.running}
            disabled={unavailable !== null}
            onClick={() => void close.run()}
          >
            {action.refund > 0n
              ? `Close and refund ${amountText(action.refund, asset, 4)}`
              : "Close bounty"}
          </Button>
          {reason}
          {compact ? null : (
            <p className="text-ink-muted text-xs">
              {action.closesAccounts
                ? "Every winner is paid, so this also closes the bounty's accounts."
                : "This returns the prizes nobody won. The bounty closes once every winner is paid."}
            </p>
          )}
          <div role="status">
            {close.state.status === "failed" ? <ErrorNotice error={close.state.error} /> : null}
          </div>
        </div>
      );
    case "pay-winners":
      return (
        <div className="flex flex-col gap-3" data-creator="pay-winners">
          <Button
            variant="primary"
            block={!compact}
            size={compact ? "sm" : "md"}
            loading={pay.running}
            disabled={unavailable !== null}
            onClick={() => void pay.run()}
          >
            Pay {action.unpaid} unpaid winner{action.unpaid === 1 ? "" : "s"}
          </Button>
          {reason}
          {compact ? null : (
            <p className="text-ink-muted text-xs">
              The refund is done. Paying the winners lets the bounty close.
            </p>
          )}
          {asset.kind === "sol" ? null : (
            <p className="text-ink-muted text-xs" data-pay-rent="">
              You also pay the rent of a winner's token account if it does not exist yet.
            </p>
          )}
          <div role="status">
            {pay.state.status === "failed" ? <ErrorNotice error={pay.state.error} /> : null}
          </div>
        </div>
      );
    case "wait":
      return (
        <p className="text-ink-muted text-sm" data-creator="wait">
          {compact ? "You can close in " : "You can close this bounty in "}
          <Countdown deadline={action.until} now={now} className="text-ink" />.
        </p>
      );
    case "nothing":
      return (
        <p className="text-ink-muted text-sm" data-creator="nothing">
          {view.status.accountOpen ? "Nothing to do." : "Closed."}
        </p>
      );
  }
}
