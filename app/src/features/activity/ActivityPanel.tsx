/**
 * The activity dock's content (spec 8 "Showing what happens on-chain"): the
 * live operations of the app's simulated chain, newest first, each opening
 * into its narration, transactions and checks; and a one-line peek. Loaded
 * lazily by `layout/ActivityDock.tsx`; it renders skeletons until the
 * gateway has loaded in the browser.
 *
 * In the devnet preview the dock shows its own state: nothing is sent on
 * devnet in this version, so there is no activity to show and no clock
 * controls, with the reason every disabled action gives (spec 8 "Devnet
 * preview before M7 and M8"). It asks for no gateway there; a simulation
 * already running keeps running in the background.
 */

import { type ReactNode, useState } from "react";
import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { Skeleton } from "../../ui/Skeleton.tsx";
import { ACTIONS_UNAVAILABLE_REASON } from "../bounty/availability.ts";
import { selectNetwork, useNetwork } from "../wallet/gateway.ts";
import { ActivityContext, useClock } from "./context.ts";
import { useActivityState, useAssetSymbols, useChainGateway } from "./hooks.ts";
import {
  type ActivityState,
  isUserOperation,
  type OperationView,
  selectOperations,
} from "./model.ts";
import { LiveNarration } from "./Narration.tsx";
import { peekOperation, peekText } from "./narrator.ts";
import { OperationCard } from "./OperationCard.tsx";
import { SimControls } from "./SimControls.tsx";
import { storesFor } from "./store.ts";

/** Props the dock passes to the panel. */
export type ActivityPanelProps = {
  /** "full" in the open dock; "peek" for the one-line summary. */
  view: "full" | "peek";
};

/** Operations drawn at a time; older ones come with "Show older". */
const PAGE = 24;

type Who = "everyone" | "yours";

const WHO_OPTIONS = [
  { value: "everyone", label: "Everyone" },
  { value: "yours", label: "Yours" },
] as const;

/** The dock's content: the narrator and the transaction pipeline. */
export default function ActivityPanel({ view }: ActivityPanelProps) {
  const network = useNetwork();
  const gateway = useChainGateway(network === "simulation" ? "simulation" : null);
  const stores = gateway ? storesFor(gateway) : null;
  const state = useActivityState(stores?.activity ?? null);
  const symbols = useAssetSymbols(gateway);
  const context = { clock: stores?.clock ?? null, symbols };
  if (network === "devnet") return view === "peek" ? <DevnetPeek /> : <DevnetFull />;
  return (
    <ActivityContext value={context}>
      {view === "peek" ? (
        <Peek state={state} ready={gateway !== null} />
      ) : (
        <Full
          state={state}
          ready={gateway !== null}
          controls={
            gateway?.simulation && stores ? (
              <SimControls sim={gateway.simulation} activity={stores.activity} />
            ) : (
              <Skeleton className="h-[5.25rem] w-full rounded-lg" />
            )
          }
        />
      )}
    </ActivityContext>
  );
}

/** The peek in the devnet preview: nothing is sent, so nothing moves. */
function DevnetPeek() {
  return (
    <p data-peek="devnet-preview" className="truncate text-ink text-sm">
      Nothing is sent on devnet in this version.
    </p>
  );
}

/** The open dock in the devnet preview: no activity, no clock controls, and why. */
function DevnetFull() {
  return (
    <EmptyState
      name="activity-devnet-preview"
      figure="track"
      size="compact"
      title="Nothing is sent on devnet in this version"
      actions={
        <Button variant="quiet" size="sm" onClick={() => selectNetwork("simulation")}>
          Switch to the simulated chain
        </Button>
      }
    >
      <p>
        {ACTIONS_UNAVAILABLE_REASON} The devnet preview reads your balance and the chain's clock,
        sends no transaction, and has no clock controls.
      </p>
    </EmptyState>
  );
}

/** One line: what the newest operation is doing now. */
function Peek({ state, ready }: { state: ActivityState; ready: boolean }) {
  const clock = useClock();
  const op = peekOperation(state);
  if (!ready) return <Skeleton className="h-5 w-48 max-w-full" />;
  const text = op ? peekText(op, clock) : "No chain activity yet.";
  return (
    <>
      <p
        data-peek={op?.id ?? "none"}
        className="truncate text-ink text-sm transition-opacity duration-(--dur-base)"
      >
        {text}
      </p>
      <LiveNarration op={op && isUserOperation(op) ? op : null} />
    </>
  );
}

function Full({
  state,
  ready,
  controls,
}: {
  state: ActivityState;
  ready: boolean;
  controls: ReactNode;
}) {
  const [who, setWho] = useState<Who>("everyone");
  const [shown, setShown] = useState(PAGE);
  const ops = selectOperations(state, who === "yours" ? isUserOperation : undefined);
  const visible = ops.slice(0, shown);
  const newestUser = selectOperations(state, isUserOperation)[0] ?? null;
  return (
    <div className="flex flex-col gap-4">
      {controls}
      <div className="flex items-center justify-between gap-3">
        <h3 className="eyebrow">Operations</h3>
        <SegmentedControl
          aria-label="Whose operations"
          size="sm"
          options={WHO_OPTIONS}
          value={who}
          onChange={setWho}
        />
      </div>
      {!ready ? (
        <OperationsSkeleton />
      ) : visible.length === 0 ? (
        <Empty who={who} />
      ) : (
        <ol aria-label="Operations, newest first" className="flex flex-col gap-2">
          {visible.map((op: OperationView) => (
            <li key={op.id} className="animate-enter">
              <OperationCard op={op} defaultOpen={op.id === newestUser?.id} />
            </li>
          ))}
        </ol>
      )}
      {ops.length > visible.length ? (
        <button
          type="button"
          onClick={() => setShown(shown + PAGE)}
          className="self-center rounded-xs text-accent text-sm underline-offset-2 transition-quiet hover:underline pointer-coarse:min-h-11"
        >
          Show older ({ops.length - visible.length})
        </button>
      ) : null}
      <LiveNarration op={newestUser} />
    </div>
  );
}

function Empty({ who }: { who: Who }) {
  return (
    <EmptyState
      name="activity"
      figure="track"
      size="compact"
      title={who === "yours" ? "Nothing of yours yet" : "No chain activity yet"}
    >
      <p>
        When you create a bounty or send a solution, each transaction appears here with its stage,
        its slot and the checks the program makes, described step by step.
      </p>
    </EmptyState>
  );
}

const SKELETON_ROWS = ["a", "b", "c", "d"] as const;

function OperationsSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <span role="status" className="sr-only">
        Loading the simulated chain
      </span>
      {SKELETON_ROWS.map((key) => (
        <div
          key={key}
          className="flex h-[3.875rem] items-center gap-3 rounded-lg border border-line px-4"
        >
          <Skeleton className="size-2 rounded-full" />
          <span className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-44" />
          </span>
        </div>
      ))}
    </div>
  );
}
