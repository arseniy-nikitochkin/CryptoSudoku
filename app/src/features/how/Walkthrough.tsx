/**
 * The interactive "How it works" walkthrough (spec 8 "Showing what happens
 * on-chain"): real operations on a private simulated chain, step by step,
 * each with the narrator's account, its transactions and the program's
 * checks. A lazy chunk: the route warms it on idle and loads it on intent.
 */

import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { type ModeName, maskOf, SCHEMES, schemeById } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { formatSol } from "../../lib/format.ts";
import { usePreloadOnIdle } from "../../lib/preload.ts";
import { Badge, PROOF_SYSTEM_LABELS, toneClasses } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { IconCheck } from "../../ui/icons.tsx";
import { IconReplay, IconX } from "../../ui/icons-extra.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { BoardFigure } from "../activity/BoardFigure.tsx";
import { ActivityContext } from "../activity/context.ts";
import { useActivityState } from "../activity/hooks.ts";
import {
  type ActivityState,
  isSettled,
  type OperationView,
  operationTxs,
  selectOperations,
} from "../activity/model.ts";
import { LiveNarration, NarrationLog } from "../activity/Narration.tsx";
import { actorText, boardFailureText, chainTime, operationTitle } from "../activity/narrator.ts";
import { type BoardValues, OperationBody } from "../activity/OperationCard.tsx";
import { LiveTheatre } from "../hood/lazy.ts";
import type { LiveBoard } from "../hood/model.ts";
import { hasHoodTrack } from "../hood/registry.ts";
import { TheatreSkeleton } from "../hood/TheatreSkeleton.tsx";
import { ModeSwitch } from "../proof/ModeSwitch.tsx";
import { ProveWithMenu } from "../proof/ProveWithMenu.tsx";
import { SchemePicker } from "../proof/SchemePicker.tsx";
import {
  Walkthrough as Controller,
  nextStepIndex,
  type StepRun,
  type WalkState,
} from "./controller.ts";
import { GapTimeline } from "./GapTimeline.tsx";
import { HowFrame, StepNumeral, WalkLayout } from "./HowFrame.tsx";
import { stepsFor, type WalkStep } from "./steps.ts";

const NO_SYMBOLS: ReadonlyMap<string, string> = new Map();

const SPEEDS = [
  { value: "0.5", label: "½×" },
  { value: "1", label: "1×" },
  { value: "2", label: "2×" },
  { value: "4", label: "4×" },
] as const;
type SpeedValue = (typeof SPEEDS)[number]["value"];

const noSubscribe = () => () => {};

/** The walkthrough, with its own private simulated chain for as long as it is mounted. */
export default function WalkthroughView() {
  const [controller, setController] = useState<Controller | null>(null);
  // The stages under the hood of a proof run: no prover in them, so warmed while idle.
  usePreloadOnIdle(LiveTheatre.preload);
  useEffect(() => {
    const c = new Controller();
    setController(c);
    void c.start();
    return () => c.dispose();
  }, []);
  const state = useSyncExternalStore(
    controller ? controller.subscribe : noSubscribe,
    () => controller?.getState() ?? null,
    () => null,
  );
  const activity = useActivityState(state?.stores?.activity ?? null);
  if (!controller || !state || state.status === "preparing") return <HowFrame state="loading" />;
  if (state.status === "failed") {
    return (
      <p role="alert" className="rounded-lg bg-danger-soft p-4 text-ink text-sm">
        The walkthrough's chain could not start: {state.error}
      </p>
    );
  }
  return (
    <ActivityContext value={{ clock: state.stores?.clock ?? null, symbols: NO_SYMBOLS }}>
      <Live controller={controller} state={state} activity={activity} />
    </ActivityContext>
  );
}

function Live({
  controller,
  state,
  activity,
}: {
  controller: Controller;
  state: WalkState;
  activity: ActivityState;
}) {
  const steps = stepsFor(state.mode);
  const selected = Math.min(state.selected, steps.length - 1);
  const step = steps[selected] as WalkStep;
  const run = state.steps[selected] as StepRun;
  const next = nextStepIndex(state.steps);
  const ops = stepOperations(activity, run);
  return (
    <WalkLayout
      toolbar={<Toolbar controller={controller} state={state} />}
      rail={<Rail controller={controller} state={state} steps={steps} next={next} />}
      stage={
        <Stage
          key={`${state.run}-${selected}`}
          controller={controller}
          state={state}
          step={step}
          run={run}
          index={selected}
          isNext={next === selected}
          nextStep={next >= 0 && next !== selected ? (steps[next] ?? null) : null}
          ops={ops}
          over={next < 0}
        />
      }
      aside={<Aside state={state} activity={activity} />}
    />
  );
}

/** The operations a step caused, oldest first; the walkthrough's own top-ups left out. */
function stepOperations(activity: ActivityState, run: StepRun): OperationView[] {
  const from = run.fromSeq;
  if (from === null) return [];
  const to = run.toSeq;
  return selectOperations(
    activity,
    (op) => op.startedSeq > from && (to === null || op.startedSeq <= to) && op.kind !== "airdrop",
  ).reverse();
}

// ---------------------------------------------------------------- toolbar

function Toolbar({ controller, state }: { controller: Controller; state: WalkState }) {
  const lockedWrong = state.wrongLocked;
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-line bg-sunken/60 p-4">
      <div className="flex flex-col gap-4 @3xl/walk:flex-row @3xl/walk:items-start @3xl/walk:justify-between">
        <ModeSwitch
          value={state.mode}
          onChange={(mode: ModeName) => controller.setMode(mode)}
          size="sm"
          block
          className="w-full min-w-0 @3xl/walk:max-w-md"
        />
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="Speed of the walkthrough's chain"
            size="sm"
            options={SPEEDS}
            value={String(state.speed) as SpeedValue}
            onChange={(value) => controller.setSpeed(Number(value))}
          />
          <Button
            size="sm"
            variant="quiet"
            icon={<IconReplay size={15} />}
            disabled={state.busy}
            onClick={() => controller.replay()}
          >
            Replay
          </Button>
        </div>
      </div>
      <fieldset className="flex flex-col gap-3 border-line border-t pt-4">
        <legend className="eyebrow float-left mb-1">What if</legend>
        <div className="clear-left grid gap-3 @2xl/walk:grid-cols-2 @2xl/walk:gap-6">
          <Switch
            label="A transaction is dropped"
            description={
              state.dropArmed
                ? "Armed: the next transaction expires and is signed again with a higher fee."
                : "The next transaction is lost; its blockhash expires and it is resent."
            }
            checked={state.dropArmed}
            onCheckedChange={(on) => controller.setDrop(on)}
          />
          <Switch
            label="The solution is wrong"
            description={
              lockedWrong
                ? "Fixed for this run once submitted. Replay to change it."
                : "One cell repeats a value. The app's own early check is skipped, so the program's check decides."
            }
            checked={state.wrong}
            disabled={state.busy || lockedWrong}
            onCheckedChange={(on) => controller.setWrong(on)}
          />
        </div>
      </fieldset>
    </div>
  );
}

// ---------------------------------------------------------------- rail

const RAIL_LINE: Record<StepRun["status"], string> = {
  todo: "border-line",
  running: "border-accent",
  waiting: "border-phase-gap",
  done: "border-accent",
  failed: "border-danger",
};

function Rail({
  controller,
  state,
  steps,
  next,
}: {
  controller: Controller;
  state: WalkState;
  steps: readonly WalkStep[];
  next: number;
}) {
  return (
    <ol aria-label="Steps" className="grid grid-cols-4 gap-2 @4xl/walk:grid-cols-1 @4xl/walk:gap-0">
      {steps.map((step, i) => {
        const run = state.steps[i];
        const status = run?.status ?? "todo";
        const current = i === state.selected;
        return (
          <li key={step.id} className="min-w-0">
            <button
              type="button"
              aria-current={current ? "step" : undefined}
              aria-label={`Step ${i + 1}: ${step.title}, ${STATUS[status].text.toLowerCase()}`}
              data-step={step.id}
              data-status={status}
              onClick={() => controller.select(i)}
              className={cn(
                "group flex min-h-11 w-full flex-col gap-2 border-t-2 pt-2 text-left transition-[border-color] duration-(--dur-gentle)",
                "@4xl/walk:flex-row @4xl/walk:items-center @4xl/walk:gap-3 @4xl/walk:border-t-0 @4xl/walk:border-l-2 @4xl/walk:py-3 @4xl/walk:pl-4",
                "focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
                RAIL_LINE[status],
              )}
            >
              <span className="flex items-center gap-2">
                <StepNumeral
                  index={i}
                  className={cn(
                    "text-lg transition-colors duration-(--dur-gentle) @4xl/walk:text-2xl",
                    current ? "text-ink" : status === "todo" ? "text-ink-faint" : "text-ink-muted",
                  )}
                />
                {/* A slot of one width for every mark, so the titles line up. */}
                <span className="grid size-4 shrink-0 place-items-center">
                  <RailMark status={status} isNext={i === next} />
                </span>
              </span>
              <span
                className={cn(
                  "truncate text-xs @4xl/walk:whitespace-normal @4xl/walk:text-sm",
                  current ? "font-medium text-ink" : "text-ink-muted group-hover:text-ink",
                )}
              >
                <span className="@4xl/walk:hidden">{step.short}</span>
                <span className="hidden @4xl/walk:inline">{step.title}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function RailMark({ status, isNext }: { status: StepRun["status"]; isNext: boolean }) {
  if (status === "running" || status === "waiting")
    return <Spinner className="size-3.5 text-accent" />;
  if (status === "done")
    return (
      <span className="motion-fade grid size-4 place-items-center rounded-full bg-accent text-accent-ink starting:scale-50 transition-[scale] duration-(--dur-base)">
        <IconCheck size={11} strokeWidth={2.5} />
      </span>
    );
  if (status === "failed")
    return (
      <span className="grid size-4 place-items-center rounded-full bg-danger text-canvas">
        <IconX size={11} strokeWidth={2.5} />
      </span>
    );
  return isNext ? <span className="size-2 rounded-full border border-accent" /> : null;
}

// ---------------------------------------------------------------- stage

function Stage({
  controller,
  state,
  step,
  run,
  index,
  isNext,
  ops,
  over,
  nextStep,
}: {
  controller: Controller;
  state: WalkState;
  step: WalkStep;
  run: StepRun;
  index: number;
  isNext: boolean;
  ops: OperationView[];
  over: boolean;
  /** The step after this one, once this one has run. */
  nextStep: WalkStep | null;
}) {
  const proof = state.mode === "proof";
  const board: BoardValues | null = state.puzzle
    ? { cells: state.puzzle.submitted, givens: state.puzzle.givens }
    : null;
  const proved: LiveBoard | null = state.puzzle
    ? {
        boxSide: state.puzzle.boxSide,
        givens: state.puzzle.givens,
        solution: state.puzzle.submitted,
      }
    : null;
  const newest = ops[ops.length - 1] ?? null;
  const blocked =
    step.id === "create" && proof && state.accepted.length === 0 ? "Choose a scheme first." : null;
  return (
    <section
      aria-label={`Step ${index + 1}: ${step.title}`}
      data-step={step.id}
      data-status={run.status}
      className="flex min-h-[28rem] flex-col gap-6 rounded-lg border border-line bg-surface p-5 animate-enter @3xl/walk:p-8"
    >
      <header className="flex items-start gap-5">
        <StepNumeral index={index} className="text-5xl text-ink-faint" />
        <span className="flex min-w-0 flex-col gap-2">
          <span className="flex flex-wrap items-center gap-2">
            <h2 className="font-medium text-ink text-lg">{step.title}</h2>
            {proof ? (
              <Badge appearance="outline" className="h-5 px-2 text-2xs">
                Preview · provisional
              </Badge>
            ) : null}
            <StatusBadge status={run.status} />
          </span>
          <p className="measure text-ink-muted text-sm">{step.intro}</p>
          {run.note ? <p className="measure text-ink text-sm animate-enter">{run.note}</p> : null}
        </span>
      </header>

      {proof && step.id === "create" ? (
        run.status === "todo" ? (
          <SchemePicker
            value={state.accepted[0] ?? null}
            onChange={(id) => controller.setAccepted([id])}
            boxSide={2}
          />
        ) : (
          <AcceptedLine ids={state.accepted} />
        )
      ) : null}

      {proof && step.id === "prove" && run.status === "todo" ? (
        <ProveWithMenu
          accepted={maskOf(state.accepted)}
          value={state.scheme}
          onChange={(id) => controller.setScheme(id)}
          boxSide={2}
        />
      ) : null}

      {step.id === "reveal" && state.bounty && run.status !== "todo" ? (
        <GapTimeline commitDeadline={state.bounty.commitDeadline} fast={run.status === "waiting"} />
      ) : null}

      {step.id === "prove" && state.localFailure && state.puzzle ? (
        <div className="flex flex-col gap-4 rounded-lg border border-danger/30 bg-danger-soft p-4 animate-enter @2xl/walk:flex-row">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
            <p className="font-medium text-ink">The witness cannot be computed.</p>
            <p className="text-ink">{boardFailureText(state.localFailure)}</p>
            <p className="text-ink-muted text-xs">
              A prover cannot prove a false statement, so the stub stops before any transaction:
              nothing is sent and no fee is paid.
            </p>
          </div>
          <BoardFigure
            boxSide={state.puzzle.boxSide}
            cells={state.puzzle.submitted}
            givens={state.puzzle.givens}
            failure={state.localFailure}
            className="w-32 shrink-0 self-start"
          />
        </div>
      ) : null}

      {run.status === "todo" ? (
        <div className="flex flex-wrap items-center gap-3">
          {isNext ? (
            <>
              <Button
                variant="primary"
                disabled={state.busy || blocked !== null}
                onClick={() => void controller.runNext()}
              >
                {step.action}
              </Button>
              <Button
                variant="ghost"
                disabled={state.busy || blocked !== null}
                onClick={() => void controller.runRest()}
              >
                Run the rest
              </Button>
              {blocked ? <span className="text-ink-muted text-xs">{blocked}</span> : null}
              {state.dropArmed ? (
                <Badge tone="warning" className="h-6">
                  The next transaction will be dropped
                </Badge>
              ) : null}
              {state.wrong && (step.id === "commit" || step.id === "prove") ? (
                <Badge tone="warning" className="h-6">
                  Submitting a wrong solution
                </Badge>
              ) : null}
            </>
          ) : (
            <span className="text-ink-muted text-sm">
              {over
                ? "This run is over. Replay to try again."
                : "Run the steps before this one first."}
            </span>
          )}
        </div>
      ) : null}

      {state.autoplay ? (
        <div className="flex items-center gap-3 text-ink-muted text-xs">
          <Spinner className="size-3.5" />
          Running the rest of the steps.
          <button
            type="button"
            onClick={() => controller.stopAutoplay()}
            className="rounded-xs text-accent underline-offset-2 hover:underline pointer-coarse:min-h-11"
          >
            Stop after this step
          </button>
        </div>
      ) : null}

      {ops.length > 0 ? (
        <ol aria-label="What happened" className="flex flex-col gap-8">
          {ops.map((op) => (
            <li key={op.id}>
              <OperationLive op={op} board={board} proved={proved} />
            </li>
          ))}
        </ol>
      ) : null}

      {run.error && !ops.some((op) => op.status === "failed") ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-ink text-sm">
          {run.error}
        </p>
      ) : null}

      {nextStep &&
      !state.busy &&
      !state.autoplay &&
      (run.status === "done" || run.status === "failed") ? (
        <NextBar controller={controller} state={state} step={nextStep} />
      ) : null}

      {over && !state.busy && index === state.steps.length - 1 && run.status !== "todo" ? (
        <Summary controller={controller} state={state} />
      ) : null}

      <LiveNarration op={newest} />
    </section>
  );
}

/**
 * What comes next, at the end of a finished step. A step with choices to make
 * first (the scheme the bounty accepts, the scheme to prove with) is opened; any other runs.
 */
function NextBar({
  controller,
  state,
  step,
}: {
  controller: Controller;
  state: WalkState;
  step: WalkStep;
}) {
  const index = state.steps.findIndex((s) => s.id === step.id);
  const choose = state.mode === "proof" && step.id === "prove";
  return (
    <div className="flex flex-wrap items-center gap-3 border-line border-t pt-5 animate-enter">
      <span className="eyebrow">Next</span>
      {choose ? (
        <Button variant="primary" onClick={() => controller.select(index)}>
          Choose a scheme to prove with
        </Button>
      ) : (
        <Button variant="primary" onClick={() => void controller.runNext()}>
          {step.action}
        </Button>
      )}
      <span className="text-ink-muted text-xs">{step.title}</span>
    </div>
  );
}

const STATUS: Record<
  StepRun["status"],
  { text: string; tone: "neutral" | "accent" | "success" | "warning" | "danger" }
> = {
  todo: { text: "Not run", tone: "neutral" },
  running: { text: "Running", tone: "accent" },
  waiting: { text: "Waiting", tone: "warning" },
  done: { text: "Done", tone: "success" },
  failed: { text: "Failed", tone: "danger" },
};

function StatusBadge({ status }: { status: StepRun["status"] }) {
  const s = STATUS[status];
  return (
    <Badge
      tone={s.tone}
      dot
      live={status === "running" || status === "waiting"}
      className="h-5 px-2 text-2xs"
    >
      {s.text}
    </Badge>
  );
}

function AcceptedLine({ ids }: { ids: readonly number[] }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-ink-muted text-sm">
      Accepts
      {ids.map((id) => {
        const scheme = schemeById(id);
        return scheme ? (
          <Badge key={id} tone={scheme.system} dot>
            {scheme.label}
          </Badge>
        ) : null;
      })}
    </p>
  );
}

/** One operation of a step: the narration beside its transactions and checks. */
function OperationLive({
  op,
  board,
  proved,
}: {
  op: OperationView;
  board: BoardValues | null;
  proved: LiveBoard | null;
}) {
  const hasBody = op.proof !== null || operationTxs(op).length > 0 || op.finished?.error;
  // A proof run shows its stages under the hood (spec 8) in place of the compact pipeline.
  const system = op.proof?.scheme != null ? (schemeById(op.proof.scheme)?.system ?? null) : null;
  const theatre = system !== null && hasHoodTrack(system);
  return (
    <article
      aria-label={`${operationTitle(op)}, ${actorText(op)}`}
      data-operation={op.id}
      data-kind={op.kind ?? "unknown"}
      data-status={op.status}
      className="@container/op flex flex-col gap-4"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-line border-b pb-2">
        <h3 className="font-medium text-ink text-sm">
          {operationTitle(op)}
          <span className="ml-2 font-normal text-ink-faint text-xs">{actorText(op)}</span>
        </h3>
        <span className="tabular font-mono text-ink-faint text-xs">
          {chainTime(op.startedUnixTimestamp)}
          {isSettled(op) && op.status === "succeeded" ? " · settled" : ""}
        </span>
      </header>
      {theatre ? (
        <Suspense fallback={<TheatreSkeleton />}>
          <LiveTheatre op={op} board={proved} className="py-2" />
        </Suspense>
      ) : null}
      <div
        className={cn(
          "grid gap-6",
          hasBody && "@[50rem]/op:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] @[50rem]/op:gap-8",
        )}
      >
        <NarrationLog
          op={op}
          limit={8}
          className="@[50rem]/op:sticky @[50rem]/op:top-20 @[50rem]/op:self-start"
        />
        {hasBody ? (
          <div className="flex min-w-0 flex-col gap-4">
            <OperationBody op={op} board={board} pipeline={!theatre} />
          </div>
        ) : null}
      </div>
    </article>
  );
}

function Summary({ controller, state }: { controller: Controller; state: WalkState }) {
  const proof = state.mode === "proof";
  const used = schemeById(state.scheme);
  const others = SCHEMES.filter((s) => s.id === 0 || s.id === 5).filter(
    (s) => !proof || s.id !== state.scheme,
  );
  return (
    <section
      aria-label="Run again"
      className="flex flex-col gap-3 rounded-lg border border-line border-dashed p-4 animate-enter"
    >
      <p className="text-ink text-sm">
        {proof && used
          ? `That was ${used.label}: ${used.delivery === "inline" ? "one transaction carried the proof" : "the proof went up in chunks and was verified over several transactions"}. Compare it with another scheme, or with commit–reveal.`
          : "That was commit–reveal: four transactions over two deadlines. Replay it as a zero-knowledge proof to compare."}
      </p>
      <div className="flex flex-wrap gap-2">
        {others.map((s) => (
          <Button
            key={s.key}
            size="sm"
            variant="quiet"
            icon={
              <span
                aria-hidden="true"
                className={cn("size-2 rounded-full", toneClasses[s.system].dot)}
              />
            }
            onClick={() => controller.replay({ mode: "proof", scheme: s.id })}
          >
            Replay with {PROOF_SYSTEM_LABELS[s.system]}
          </Button>
        ))}
        {proof ? (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => controller.replay({ mode: "commit-reveal" })}
          >
            Replay as commit–reveal
          </Button>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- aside

function Aside({ state, activity }: { state: WalkState; activity: ActivityState }) {
  const puzzle = state.puzzle;
  const revealed = state.steps.some(
    (s) =>
      (s.id === "reveal" || s.id === "prove") &&
      s.status !== "todo" &&
      s.status !== "running" &&
      s.status !== "waiting",
  );
  const failure = failureOf(activity, state) ?? (revealed ? state.localFailure : null);
  return (
    <div className="flex flex-col gap-6">
      <figure className="flex flex-col gap-2">
        {puzzle ? (
          <BoardFigure
            boxSide={puzzle.boxSide}
            givens={puzzle.givens}
            cells={revealed ? puzzle.submitted : puzzle.givens}
            failure={failure}
            label={revealed ? "The puzzle with the submitted solution" : "The puzzle's givens"}
            className="w-full max-w-48"
          />
        ) : (
          <div className="grid aspect-square w-full max-w-48 place-items-center rounded-md border border-line border-dashed text-ink-faint text-xs">
            No puzzle yet
          </div>
        )}
        <figcaption className="text-ink-muted text-xs">
          {!puzzle
            ? "Creating the bounty generates a 4x4 puzzle."
            : revealed
              ? state.mode === "proof"
                ? "The solution never left this browser; only a proof was sent."
                : "The solution is public now that it is revealed."
              : "The solution stays in this browser until it is submitted."}
        </figcaption>
      </figure>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs @4xl/walk:grid-cols-1">
        <Figure label="Creator" value={state.balances.creator} />
        <Figure label="Solver" value={state.balances.solver} />
        {state.bounty ? (
          <div className="col-span-2 flex flex-col gap-0.5 @4xl/walk:col-span-1">
            <dt className="eyebrow">Bounty</dt>
            <dd className="text-ink">0.1 SOL · 1 winner</dd>
            <dd className="tabular font-mono text-ink-faint">
              {state.mode === "proof"
                ? `expires ${chainTime(state.bounty.revealDeadline)}`
                : `commits close ${chainTime(state.bounty.commitDeadline)}`}
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: bigint | null }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="eyebrow">{label}</dt>
      <dd className="tabular font-mono text-ink transition-opacity duration-(--dur-base)">
        {value === null ? "—" : formatSol(value, 6)}
      </dd>
    </div>
  );
}

/** The board failure of the run's failed reveal, if any. */
function failureOf(activity: ActivityState, state: WalkState) {
  for (const run of state.steps) {
    if (run.id !== "reveal" || run.status !== "failed") continue;
    for (const op of stepOperations(activity, run)) {
      for (const tx of operationTxs(op)) {
        for (const checks of Object.values(tx.checks)) {
          const failed = checks.find((c) => c.status === "fail" && c.detail);
          if (failed?.detail) return failed.detail;
        }
      }
    }
  }
  return null;
}
