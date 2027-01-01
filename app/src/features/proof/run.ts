/**
 * The person's own proof run on one bounty, from the activity store of the
 * network it runs on: the operation the live view draws and the proving
 * control follows (spec 8 "Solving", "Under the hood").
 */

import { useActivityState, useChainGateway } from "../activity/hooks.ts";
import type { ActivityState, OperationView } from "../activity/model.ts";
import { storesFor } from "../activity/store.ts";
import { useSelectedNetwork } from "../devnet/endpoint.ts";

/** The person's last "prove and submit" on `bounty`, started at or after `since` (local `Date.now()`). */
export function findProofOperation(
  state: ActivityState,
  bounty: string,
  since: number,
): OperationView | null {
  for (const id of state.order) {
    const op = state.operations[id];
    if (op?.startedAt !== undefined && op.startedAt < since) break;
    if (
      op?.kind === "prove-and-submit" &&
      op.info?.bounty === bounty &&
      op.info.actor.role === "user"
    ) {
      return op;
    }
  }
  return null;
}

/** The run started at or after `since` on the selected network; null without one. */
export function useProofOperation(bounty: string, since: number | null): OperationView | null {
  const network = useSelectedNetwork();
  const gateway = useChainGateway(since === null ? null : network);
  const stores = gateway ? storesFor(gateway) : null;
  const state = useActivityState(stores?.activity ?? null);
  return since === null ? null : findProofOperation(state, bounty, since);
}

/** When the prover started in a run: its first step, or null before. */
export function proverStartedAt(op: OperationView): number | null {
  for (const step of op.steps) {
    if (step.step === "load-prover" || step.step === "compute-witness" || step.step === "prove")
      return step.startedAt;
  }
  return null;
}

/** Whether the run is still making its proof: it runs and no proof has come yet. */
export function isProving(op: OperationView | null): boolean {
  return op !== null && op.status === "running" && op.proof?.generated == null;
}

/** Whether an operation of `account` on `bounty` runs on the selected network, as far as this page knows. */
export function useRunsOn(bounty: string, account: string | null): boolean {
  const network = useSelectedNetwork();
  const gateway = useChainGateway(network);
  const state = useActivityState(gateway ? storesFor(gateway).activity : null);
  return state.order.some((id) => {
    const op = state.operations[id];
    return (
      op?.status === "running" && op.info?.bounty === bounty && op.info.actor.address === account
    );
  });
}
