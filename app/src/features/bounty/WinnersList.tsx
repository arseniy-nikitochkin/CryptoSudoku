import type { BountyView } from "../../chain/types.ts";
import { shortenAddress } from "../../lib/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { useSigner } from "../wallet/signer.ts";

/**
 * The winners so far. Commit-reveal: by commit number, each paid or waiting;
 * the first N verified reveals win (spec 5.4), so the list can still change
 * until the reveal deadline. Proof mode: the wallets that won, from their
 * winner records, each paid as it won (spec 8 "Winners").
 */
export function WinnersList({
  view,
  ownPaidSeq = null,
}: {
  view: BountyView;
  /**
   * The commit number of the signer's own paid win, where this browser knows it: the
   * chain no longer tells whose a paid win is (spec 8 "What a closed account no longer tells").
   */
  ownPaidSeq?: number | null;
}) {
  const signer = useSigner();
  const winners = view.winners.map((winner) =>
    signer && winner.solver === null && winner.paid && winner.seq === ownPaidSeq
      ? { ...winner, solver: signer.address }
      : winner,
  );
  const { status } = view;
  const proof = status.schedule.kind === "proof";
  if (view.winners.length === 0) {
    return (
      <p className="text-ink-muted text-sm" data-winners="none">
        {proof
          ? `No winners yet. The first ${status.maxWinners} wallets whose proof the program accepts win, and each is paid at once.`
          : `No winners yet. The winners are the first ${status.maxWinners} solvers whose reveal checks out, in the order they committed.`}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-line" data-winners={view.winners.length}>
        {winners.map((winner) => (
          <li
            key={winner.seq}
            className="flex items-center justify-between gap-3 py-2.5 first:pt-0"
          >
            <span className="flex min-w-0 items-baseline gap-3">
              {proof ? null : (
                <span className="tabular font-mono text-ink-faint text-sm">#{winner.seq}</span>
              )}
              {/* A paid winner's Submission is closed, so on devnet another solver is not known (spec 8). */}
              <span
                className={winner.solver ? "truncate font-mono text-sm" : "text-ink-muted text-sm"}
                title={winner.solver ?? undefined}
              >
                {winner.solver
                  ? shortenAddress(winner.solver, 4)
                  : proof
                    ? "wallet not read yet"
                    : "solver not known"}
              </span>
              {signer && winner.solver === signer.address ? <Badge tone="accent">You</Badge> : null}
            </span>
            <Badge tone={winner.paid ? "success" : "neutral"}>
              {winner.paid ? "Paid" : "Unpaid"}
            </Badge>
          </li>
        ))}
      </ul>
      <p className="text-ink-faint text-xs">
        {proof
          ? `${status.winnersLen} of ${status.maxWinners} prizes won.`
          : `${status.winnersLen} of ${status.maxWinners} slots taken${status.openSlots > 0 ? `, ${status.openSlots} open` : ""}.`}
      </p>
    </div>
  );
}
