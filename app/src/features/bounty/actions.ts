import type { Address, BountyView } from "../../chain/types.ts";
import { useChainAction } from "./useChainAction.ts";

/** The solver's actions on one bounty, each with its own state. */
export function useSolverActions(bounty: Address) {
  const commit = useChainAction(({ gateway, options }, solution: Uint8Array) =>
    gateway.commit({ bounty, solution }, options),
  );
  const reveal = useChainAction(({ gateway, options }) => gateway.reveal({ bounty }, options));
  const claim = useChainAction(({ gateway, options }) => gateway.claim({ bounty }, options));
  const closeSubmission = useChainAction(({ gateway, options }) =>
    gateway.closeSubmission({ bounty }, options),
  );
  const prove = useChainAction(({ gateway, options }, solution: Uint8Array, scheme: number) =>
    gateway.proveAndSubmit({ bounty, solution, scheme }, options),
  );
  return { commit, reveal, claim, closeSubmission, prove };
}

/** The creator's actions on one bounty: close and refund, and pay the unpaid winners. */
export function useCreatorActions(view: Pick<BountyView, "account">) {
  const bounty = view.account.address;
  const close = useChainAction(({ gateway, options }) => gateway.closeBounty({ bounty }, options));
  // Claims every winner that can be paid now, then closes the bounty if that left nothing unpaid.
  const pay = useChainAction(async ({ gateway, options }) => {
    const current = await gateway.getBounty(bounty);
    let paid = 0;
    for (const winner of current?.winners ?? []) {
      if (winner.paid || !winner.solver || !winner.claimableNow) continue;
      await gateway.claim({ bounty, solver: winner.solver }, options);
      paid += 1;
    }
    const after = await gateway.getBounty(bounty);
    const closed =
      after?.status.accountOpen === true && after.status.unpaidWinners === 0
        ? (await gateway.closeBounty({ bounty }, options)).closed
        : false;
    return { paid, closed };
  });
  return { close, pay };
}
