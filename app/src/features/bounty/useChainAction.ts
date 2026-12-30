import { useRef, useState } from "react";
import { ChainError } from "../../chain/errors.ts";
import type { ActionOptions, ChainGateway } from "../../chain/gateway.ts";
import type { Signer } from "../../chain/types.ts";
import { activityDock } from "../../layout/activityDock.ts";
import { beginAction } from "../../lib/runningActions.ts";
import { getNetwork, loadGateway } from "../wallet/gateway.ts";
import { useSigner } from "../wallet/signer.ts";
import { NoSignerError } from "./errors.ts";

/** What an action runner is doing. */
export type ActionState<R> =
  | { readonly status: "idle" }
  | { readonly status: "running" }
  | { readonly status: "done"; readonly result: R }
  | { readonly status: "failed"; readonly error: unknown };

/** What an action's body gets: the gateway and the options every action takes. */
export type ActionContext = {
  readonly gateway: ChainGateway;
  readonly options: ActionOptions;
  readonly signer: Signer;
};

/** An action runner: its state, a way to start it and a way to clear it. */
export type ChainAction<A extends unknown[], R> = {
  readonly state: ActionState<R>;
  readonly running: boolean;
  /** Resolves with the result, or undefined if it failed or was cancelled. */
  readonly run: (...args: A) => Promise<R | undefined>;
  readonly reset: () => void;
};

/**
 * Runs one chain action for the active signer. It opens the activity dock's
 * peek so the person sees the transactions, keeps the outcome, and treats a
 * cancelled action as quiet. A second start while one runs is ignored.
 */
export function useChainAction<A extends unknown[], R>(
  body: (context: ActionContext, ...args: A) => Promise<R>,
): ChainAction<A, R> {
  const signer = useSigner();
  const owner = signer?.address ?? null;
  // The outcome belongs to the signer that started it: a new signer sees an idle runner.
  const [kept, setKept] = useState<{ owner: string | null; state: ActionState<R> }>({
    owner,
    state: { status: "idle" },
  });
  const state: ActionState<R> = kept.owner === owner ? kept.state : { status: "idle" };
  const setState = (next: ActionState<R>) => setKept({ owner, state: next });
  // The account whose action is running, or null.
  const busy = useRef<string | null>(null);

  const run = async (...args: A): Promise<R | undefined> => {
    if (!signer) {
      setState({ status: "failed", error: new NoSignerError() });
      return undefined;
    }
    if (busy.current !== null) {
      // A second press by the same account is the same press; another account is told.
      if (busy.current !== signer.address)
        setState({
          status: "failed",
          error: new ChainError({
            kind: "client-check",
            check: "action-running",
            raw: "An action of the other account is still running.",
            instruction: null,
          }),
        });
      return undefined;
    }
    busy.current = signer.address;
    // Counted until the run settles, also when the screen that started it is gone.
    const endAction = beginAction();
    // The action belongs to the network it was pressed on.
    const network = getNetwork();
    setState({ status: "running" });
    activityDock.peek();
    try {
      const gateway = await loadGateway();
      if (gateway.network !== network || getNetwork() !== network) {
        throw new ChainError({
          kind: "client-check",
          check: "network-changed",
          raw: `The network was changed from ${network} while this action started.`,
          instruction: null,
        });
      }
      const result = await body({ gateway, signer, options: { signer } }, ...args);
      setState({ status: "done", result });
      return result;
    } catch (error) {
      if (error instanceof ChainError && error.detail.kind === "cancelled") {
        setState({ status: "idle" });
      } else {
        setState({ status: "failed", error });
      }
      return undefined;
    } finally {
      busy.current = null;
      endAction();
    }
  };

  return {
    state,
    running: state.status === "running",
    run,
    reset: () => setState({ status: "idle" }),
  };
}
