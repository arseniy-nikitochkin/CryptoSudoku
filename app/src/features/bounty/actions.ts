import { ChainError } from "../../chain/errors.ts";
import type { ActionResult, CommitOptions } from "../../chain/gateway.ts";
import type { Address, BountyView } from "../../chain/types.ts";
import { useChainAction } from "./useChainAction.ts";

/** The solver's actions on one bounty, each with its own state. */
export function useSolverActions(bounty: Address) {
  // `replaces`: the commitment the solver confirmed replacing after the repeat-commit warning, or
  // null when they saw no Committed submission (spec 8, "A guard on committing again").
  const commit = useChainAction(
    (
      { gateway, options },
      solution: Uint8Array,
      replaces: Uint8Array | null,
      onStorage?: CommitOptions["onStorage"],
    ) =>
      gateway.commit(
        { bounty, solution, replaces },
        { ...options, ...(onStorage ? { onStorage } : {}) },
      ),
  );
  // A solver who has no stored solution reveals with the board they typed: the commitment has no
  // salt (spec 5.5), and the gateway checks the board against it before anything is sent.
  const reveal = useChainAction(({ gateway, options }, solution?: Uint8Array) =>
    gateway.reveal(solution ? { bounty, solution } : { bounty }, options),
  );
  const claim = useChainAction(({ gateway, options }) => gateway.claim({ bounty }, options));
  const closeSubmission = useChainAction(({ gateway, options }) =>
    gateway.closeSubmission({ bounty }, options),
  );
  // The solution is passed for the call only (spec 8 "The solution is not stored"); the signal cancels.
  const prove = useChainAction(({ gateway, options }, solution: Uint8Array, signal: AbortSignal) =>
    gateway.proveAndSubmit({ bounty, solution }, { ...options, signal }),
  );
  return { commit, reveal, claim, closeSubmission, prove };
}

/** The outcome of "Pay the unpaid winners": every claim on its own, and the close that may follow. */
export type PayWinnersResult = {
  readonly paid: readonly Address[];
  readonly failed: readonly { readonly solver: Address; readonly error: unknown }[];
  /** Claims signed whose outcome is not known: neither paid nor failed. */
  readonly unknown: readonly { readonly solver: Address; readonly error: unknown }[];
  readonly closed: boolean;
  /** Each claim that landed, then the close if there was one: their transactions. */
  readonly landed: readonly ActionResult[];
  /** Why the closing step failed, when it did. */
  readonly closeError: unknown;
};

/** The creator's actions on one bounty: close and refund, and pay the unpaid winners. */
export function useCreatorActions(view: Pick<BountyView, "account">) {
  const bounty = view.account.address;
  const close = useChainAction(({ gateway, options }) => gateway.closeBounty({ bounty }, options));
  // Claims every winner that can be paid now, each on its own: one failure does not stop the
  // others. Closes the bounty if that left nothing unpaid.
  const pay = useChainAction(async ({ gateway, options }): Promise<PayWinnersResult> => {
    const current = await gateway.getBounty(bounty);
    const paid: Address[] = [];
    const failed: { solver: Address; error: unknown }[] = [];
    const unknown: { solver: Address; error: unknown }[] = [];
    const landed: ActionResult[] = [];
    let cancelled = false;
    for (const winner of current?.winners ?? []) {
      if (winner.paid || !winner.solver || !winner.claimableNow) continue;
      try {
        landed.push(await gateway.claim({ bounty, solver: winner.solver }, options));
        paid.push(winner.solver);
      } catch (error) {
        const kind = error instanceof ChainError ? error.detail.kind : null;
        if (kind === "outcome-unknown") unknown.push({ solver: winner.solver, error });
        else failed.push({ solver: winner.solver, error });
        // A refused signature is the person's answer for the rest as well.
        if (kind === "cancelled" || kind === "wallet-rejected") {
          cancelled = true;
          break;
        }
      }
    }
    let closed = false;
    let closeError: unknown = null;
    try {
      const after = cancelled ? null : await gateway.getBounty(bounty);
      if (after?.status.accountOpen === true && after.status.unpaidWinners === 0) {
        const close = await gateway.closeBounty({ bounty }, options);
        landed.push(close);
        closed = close.closed;
      }
    } catch (error) {
      closeError = error;
    }
    return { paid, failed, unknown, closed, landed, closeError };
  });
  return { close, pay };
}
