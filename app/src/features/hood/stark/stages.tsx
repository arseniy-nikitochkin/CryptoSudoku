/**
 * The STARK stages' drawings as the engine calls them: each adapter maps the
 * engine's props to the drawing's own. The lab draws the toy run; a live run
 * draws its board and its transactions, never a computed value, since the
 * stub computes none (spec 8).
 */

import type { DrawingProps, HoodContext } from "../model.ts";
import { AnatomyDrawing } from "./drawings/anatomy.tsx";
import { TraceCommitmentDrawing } from "./drawings/commitment.tsx";
import { DeepDrawing } from "./drawings/deep.tsx";
import { ExtensionDrawing } from "./drawings/extension.tsx";
import { FinalTransactionDrawing } from "./drawings/finish.tsx";
import { FriDrawing } from "./drawings/fri.tsx";
import { GrindingDrawing } from "./drawings/grinding.tsx";
import { OutOfDomainDrawing } from "./drawings/ood.tsx";
import {
  type LiveStarkFacts,
  liveStarkFactsFrom,
  STUB_VERIFY_STEPS,
  type StarkDrawingProps,
  type StarkFrame,
} from "./drawings/props.ts";
import { QueriesDrawing } from "./drawings/queries.tsx";
import { QuotientDrawing } from "./drawings/quotient.tsx";
import { StatementDrawing } from "./drawings/statement.tsx";
import { TraceDrawing } from "./drawings/trace.tsx";
import { UploadDrawing } from "./drawings/upload.tsx";
import { VerifyDrawing, VerifyQueriesDrawing } from "./drawings/verify.tsx";
import type { StarkRun } from "./types.ts";

/** The track's data: the toy run of a 4x4 board, or null for a board it does not compute. */
export type StarkData = StarkRun | null;

type Ctx = HoodContext<StarkData>;
type Props = DrawingProps<StarkData>;

/** The run the drawings show: the lab's toy run; none in a live run. */
export function shownRun(ctx: Ctx): StarkRun | null {
  return ctx.mode === "lab" ? ctx.data : null;
}

/** How the run ended, as the drawings of a live run read it. */
function liveOutcome(ctx: Ctx): { outcome: "accepted" | "rejected" | null; text: string | null } {
  const text = ctx.live?.result ?? null;
  const failure = ctx.outcome.failure;
  // Not known whether its transaction landed: neither accepted nor rejected.
  if (failure === "unknown" || failure === "unknown-step") return { outcome: null, text };
  if (failure !== null) return { outcome: "rejected", text: text ?? ctx.outcome.reason };
  return { outcome: text === null ? null : "accepted", text };
}

/** A live run's facts for the drawings; undefined in the lab. */
export function liveFactsOf(
  ctx: Ctx,
  finish: LiveStarkFacts["finish"] = "pending",
): LiveStarkFacts | undefined {
  if (ctx.mode !== "live") return undefined;
  return liveStarkFactsFrom(
    ctx.live?.proof ?? null,
    { boxSide: ctx.input.boxSide, givens: ctx.input.givens, wallet: ctx.input.prover },
    liveOutcome(ctx),
    finish,
  );
}

/** The drawing's props from the engine's. */
export function starkProps(
  ctx: Ctx,
  frame: StarkFrame,
  reducedMotion: boolean,
  finish?: LiveStarkFacts["finish"],
): StarkDrawingProps {
  return { run: shownRun(ctx), frame, reducedMotion, live: liveFactsOf(ctx, finish) };
}

/** The props a stage's text equivalent describes: the drawing played to its end, failed when the run failed there. */
export function finalProps(ctx: Ctx, stage?: string): StarkDrawingProps {
  const failed = stage !== undefined && ctx.outcome.failedStage === stage;
  return starkProps(ctx, { status: failed ? "failed" : "done", progress: 1 }, true);
}

/** A stage of which it is not known whether it happened is drawn as not begun. */
const starkFrame = ({ status, progress }: Props["frame"]): StarkFrame =>
  status === "unknown" ? { status: "upcoming", progress: 0 } : { status, progress };

const adapt = (p: Props, finish?: LiveStarkFacts["finish"]) =>
  starkProps(p.ctx, starkFrame(p.frame), p.reducedMotion, finish);

/** The final transaction's state in a live run, from its stage's frame. */
function finishOf(frame: StarkFrame): LiveStarkFacts["finish"] {
  switch (frame.status) {
    case "active":
      return "sending";
    case "done":
      return "confirmed";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

export function StatementStageDrawing(p: Props) {
  return <StatementDrawing {...adapt(p)} />;
}

export function TraceStageDrawing(p: Props) {
  return <TraceDrawing {...adapt(p)} />;
}

export function ExtensionStageDrawing(p: Props) {
  return <ExtensionDrawing {...adapt(p)} />;
}

export function TraceCommitmentStageDrawing(p: Props) {
  return <TraceCommitmentDrawing {...adapt(p)} />;
}

export function QuotientStageDrawing(p: Props) {
  return <QuotientDrawing {...adapt(p)} />;
}

export function OutOfDomainStageDrawing(p: Props) {
  return <OutOfDomainDrawing {...adapt(p)} />;
}

export function DeepStageDrawing(p: Props) {
  return <DeepDrawing {...adapt(p)} />;
}

export function FriStageDrawing(p: Props) {
  return <FriDrawing {...adapt(p)} />;
}

export function GrindingStageDrawing(p: Props) {
  return <GrindingDrawing {...adapt(p)} />;
}

export function QueriesStageDrawing(p: Props) {
  return <QueriesDrawing {...adapt(p)} />;
}

export function ProofStageDrawing(p: Props) {
  return <AnatomyDrawing {...adapt(p)} />;
}

export function UploadStageDrawing(p: Props) {
  return <UploadDrawing {...adapt(p)} />;
}

export function VerifyTranscriptStageDrawing(p: Props) {
  return <VerifyDrawing {...adapt(p)} step={0} />;
}

export function VerifyQueriesStageDrawing(p: Props) {
  return <VerifyQueriesDrawing {...adapt(p)} />;
}

export function VerifyFinalStageDrawing(p: Props) {
  const props = adapt(p);
  const total = props.live?.verifyTotal ?? STUB_VERIFY_STEPS;
  return <VerifyDrawing {...props} step={Math.max(0, total - 1)} />;
}

export function FinalTransactionStageDrawing(p: Props) {
  return <FinalTransactionDrawing {...adapt(p, finishOf(starkFrame(p.frame)))} />;
}
