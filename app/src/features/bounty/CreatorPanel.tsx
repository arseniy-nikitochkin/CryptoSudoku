import type { BountyView } from "../../chain/types.ts";
import { Button } from "../../ui/Button.tsx";
import { Countdown } from "../../ui/Countdown.tsx";
import { useCreatorActions } from "./actions.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { amountText } from "./present.tsx";

/**
 * What the creator can do now, from `BountyStatus.creatorAction` (spec 5.3
 * `close_bounty_*`, 8 "Creator mode"): close and refund, pay the unpaid winners,
 * or wait. `compact` leaves out the explanations, for a row of a list.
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
  const asset = view.asset;
  return (
    <div className="flex flex-col gap-3">
      <CreatorStep view={view} now={now} compact={compact} close={close} pay={pay} />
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
        {pay.state.status === "done" ? (
          <p className="text-ink-muted text-sm">
            Paid {pay.state.result.paid}. {pay.state.result.closed ? "The bounty is closed." : ""}
          </p>
        ) : null}
      </div>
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
}: {
  view: BountyView;
  now: number;
  compact: boolean;
  close: CreatorActions["close"];
  pay: CreatorActions["pay"];
}) {
  const action = view.status.creatorAction;
  const asset = view.asset;
  switch (action.kind) {
    case "close":
      return (
        <div className="flex flex-col gap-3" data-creator="close">
          <Button
            variant="primary"
            block={!compact}
            size={compact ? "sm" : "md"}
            loading={close.running}
            onClick={() => void close.run()}
          >
            {action.refund > 0n
              ? `Close and refund ${amountText(action.refund, asset, 4)}`
              : "Close bounty"}
          </Button>
          {compact ? null : (
            <p className="text-ink-muted text-xs">
              {action.closesAccounts
                ? "Every winner is paid, so this also closes the bounty's accounts."
                : "This returns the prizes nobody won. The bounty closes once every winner is paid."}
            </p>
          )}
          {close.state.status === "failed" ? <ErrorNotice error={close.state.error} /> : null}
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
            onClick={() => void pay.run()}
          >
            Pay {action.unpaid} unpaid winner{action.unpaid === 1 ? "" : "s"}
          </Button>
          {compact ? null : (
            <p className="text-ink-muted text-xs">
              The refund is done. Paying the winners lets the bounty close.
            </p>
          )}
          {pay.state.status === "failed" ? <ErrorNotice error={pay.state.error} /> : null}
        </div>
      );
    case "wait":
      return (
        <p className="text-ink-muted text-sm" data-creator="wait">
          {compact ? "Closes in " : "You can close this bounty in "}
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
