/**
 * The STARK track's drawings (spec 8, "Under the hood"), one per stage. Each
 * is a pure function of {@link StarkDrawingProps}: the lab's computed run or a
 * live run's facts, the stage's frame, and the reduced-motion setting.
 */

import type { ComponentType } from "react";
import type { StarkStageKey } from "../types.ts";
import { AnatomyDrawing } from "./anatomy.tsx";
import { TraceCommitmentDrawing } from "./commitment.tsx";
import { DeepDrawing } from "./deep.tsx";
import { ExtensionDrawing } from "./extension.tsx";
import { FinalTransactionDrawing, VerdictDrawing } from "./finish.tsx";
import { FriDrawing } from "./fri.tsx";
import { GrindingDrawing } from "./grinding.tsx";
import { OutOfDomainDrawing } from "./ood.tsx";
import type { StarkDrawingProps } from "./props.ts";
import { QueriesDrawing } from "./queries.tsx";
import { QuotientDrawing } from "./quotient.tsx";
import { StatementDrawing } from "./statement.tsx";
import { TraceDrawing } from "./trace.tsx";
import { UploadDrawing } from "./upload.tsx";
import {
  VerifyStep1Drawing,
  VerifyStep2Drawing,
  VerifyStep3Drawing,
  VerifyStep4Drawing,
  VerifyStep5Drawing,
  VerifyStep6Drawing,
  VerifyStep7Drawing,
  VerifyStep8Drawing,
} from "./verify.tsx";

export { AnatomyDrawing, anatomyFor, describeAnatomy } from "./anatomy.tsx";
export { describeTraceCommitment, TraceCommitmentDrawing } from "./commitment.tsx";
export { DeepDrawing, describeDeep } from "./deep.tsx";
export { describeExtension, ExtensionDrawing } from "./extension.tsx";
export {
  describeFinalTransaction,
  describeVerdict,
  FinalTransactionDrawing,
  VerdictDrawing,
} from "./finish.tsx";
export { describeFri, FriDrawing } from "./fri.tsx";
export { describeGrinding, GrindingDrawing } from "./grinding.tsx";
export { type RibbonItem, ribbonFor, TranscriptRibbon } from "./kit.tsx";
export { describeOutOfDomain, OutOfDomainDrawing } from "./ood.tsx";
export type {
  LiveChunk,
  LiveStarkFacts,
  LiveVerifyStep,
  StarkDrawingProps,
  StarkFrame,
  StarkStageStatus,
} from "./props.ts";
export { liveStarkFactsFrom, shownProgress } from "./props.ts";
export { describeQueries, QueriesDrawing } from "./queries.tsx";
export { describeQuotient, QuotientDrawing } from "./quotient.tsx";
export { describeStatement, StatementDrawing } from "./statement.tsx";
export { describeTrace, TraceDrawing } from "./trace.tsx";
export { chunkCarries, describeUpload, UploadDrawing } from "./upload.tsx";
export {
  BATCHES_OVERVIEW_FROM,
  batchStepFrame,
  describeVerifyBatches,
  describeVerifyStep,
  VERIFY_STEP_DRAWINGS,
  VerifyBatchesDrawing,
  VerifyDrawing,
  type VerifyDrawingProps,
  VerifyQueriesDrawing,
} from "./verify.tsx";

/** Every stage's drawing, by the stage's key. */
export const STARK_DRAWINGS: Readonly<Record<StarkStageKey, ComponentType<StarkDrawingProps>>> = {
  statement: StatementDrawing,
  trace: TraceDrawing,
  lde: ExtensionDrawing,
  "trace-commitment": TraceCommitmentDrawing,
  quotient: QuotientDrawing,
  "out-of-domain": OutOfDomainDrawing,
  deep: DeepDrawing,
  fri: FriDrawing,
  grinding: GrindingDrawing,
  queries: QueriesDrawing,
  proof: AnatomyDrawing,
  upload: UploadDrawing,
  "verify-1": VerifyStep1Drawing,
  "verify-2": VerifyStep2Drawing,
  "verify-3": VerifyStep3Drawing,
  "verify-4": VerifyStep4Drawing,
  "verify-5": VerifyStep5Drawing,
  "verify-6": VerifyStep6Drawing,
  "verify-7": VerifyStep7Drawing,
  "verify-8": VerifyStep8Drawing,
  "final-transaction": FinalTransactionDrawing,
  verdict: VerdictDrawing,
};
