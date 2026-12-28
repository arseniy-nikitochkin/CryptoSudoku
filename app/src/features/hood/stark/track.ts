/**
 * The STARK track (spec 8, "Under the hood"): the statement; in the browser,
 * the execution trace, its low-degree extension and Merkle commitment, the
 * quotient, the out-of-domain evaluations, DEEP and FRI, grinding and the
 * query openings; the proof's parts; the chunked upload; on-chain, the
 * verification steps and the final transaction; the verdict.
 *
 * The lab computes a toy STARK of the 4x4 sample (`prepareStark`). A live run
 * draws its own board, of any size, and follows its transactions: the stub
 * computes nothing, so its drawings show no computed value. That is why
 * `boxSides` lists every size: no live board is redrawn on the lab's sample.
 *
 * The 8 verification steps are three stages, so the rail stays readable:
 * step 1, the query batches of steps 2 to 7, and step 8. Each step keeps its
 * own drawing; the batches' stage plays them in turn, then shows them side by
 * side.
 */

import type { HoodContext, HoodStage, HoodTrack } from "../model.ts";
import { SAMPLE_SOLUTION } from "../sample.ts";
import { statementStage } from "../shared/statement.tsx";
import { verdictStage } from "../shared/verdict.tsx";
import { describeAnatomy } from "./drawings/anatomy.tsx";
import { describeTraceCommitment } from "./drawings/commitment.tsx";
import { describeDeep } from "./drawings/deep.tsx";
import { describeExtension } from "./drawings/extension.tsx";
import { describeFinalTransaction } from "./drawings/finish.tsx";
import { describeFri } from "./drawings/fri.tsx";
import { describeGrinding } from "./drawings/grinding.tsx";
import { describeOutOfDomain } from "./drawings/ood.tsx";
import { STUB_VERIFY_STEPS } from "./drawings/props.ts";
import { describeQueries } from "./drawings/queries.tsx";
import { describeQuotient } from "./drawings/quotient.tsx";
import { describeStatement } from "./drawings/statement.tsx";
import { describeTrace } from "./drawings/trace.tsx";
import { describeUpload } from "./drawings/upload.tsx";
import { describeVerifyBatches, describeVerifyStep } from "./drawings/verify.tsx";
import { prepareStark } from "./index.ts";
import {
  DeepStageDrawing,
  ExtensionStageDrawing,
  FinalTransactionStageDrawing,
  FriStageDrawing,
  finalProps,
  GrindingStageDrawing,
  OutOfDomainStageDrawing,
  ProofStageDrawing,
  QueriesStageDrawing,
  QuotientStageDrawing,
  type StarkData,
  StatementStageDrawing,
  TraceCommitmentStageDrawing,
  TraceStageDrawing,
  UploadStageDrawing,
  VerifyFinalStageDrawing,
  VerifyQueriesStageDrawing,
  VerifyTranscriptStageDrawing,
} from "./stages.tsx";
import { queryStepsTitle, STARK_TITLES, verifyStepTitle } from "./titles.ts";
import { facts, honesty, notes, starkFailureReason, summary } from "./words.ts";

type Ctx = HoodContext<StarkData>;
type Stage = HoodStage<StarkData>;

const shared = statementStage<StarkData>();

const statement: Stage = {
  ...shared,
  title: STARK_TITLES.statement,
  describe: (ctx) => describeStatement(finalProps(ctx)),
  honesty: honesty.statement,
  labMs: 5_600,
  Drawing: StatementStageDrawing,
};

const trace: Stage = {
  id: "trace",
  side: "prover",
  title: STARK_TITLES.trace,
  summary: summary.trace,
  describe: (ctx) => describeTrace(finalProps(ctx, "trace")),
  facts: facts.trace,
  notes: notes.trace,
  honesty: honesty.trace,
  labMs: 8_000,
  Drawing: TraceStageDrawing,
};

/*
 * The prover stages after the trace share the stub's proving stage in these
 * placeholder proportions (spec 8): the extension, the commitments and the
 * quotient weigh most in a real prover, the out-of-domain values least.
 */

const lde: Stage = {
  id: "lde",
  side: "prover",
  title: STARK_TITLES.lde,
  summary: summary.lde,
  describe: (ctx) => describeExtension(finalProps(ctx)),
  facts: facts.lde,
  notes: notes.lde,
  honesty: honesty.lde,
  proveShare: 0.2,
  labMs: 7_000,
  Drawing: ExtensionStageDrawing,
};

const traceCommitment: Stage = {
  id: "trace-commitment",
  side: "prover",
  title: STARK_TITLES["trace-commitment"],
  summary: summary.traceCommitment,
  describe: (ctx) => describeTraceCommitment(finalProps(ctx)),
  facts: facts.traceCommitment,
  notes: notes.traceCommitment,
  honesty: honesty.traceCommitment,
  proveShare: 0.14,
  labMs: 6_400,
  Drawing: TraceCommitmentStageDrawing,
};

const quotient: Stage = {
  id: "quotient",
  side: "prover",
  title: STARK_TITLES.quotient,
  summary: summary.quotient,
  describe: (ctx) => describeQuotient(finalProps(ctx)),
  facts: facts.quotient,
  honesty: honesty.quotient,
  proveShare: 0.24,
  labMs: 7_600,
  Drawing: QuotientStageDrawing,
};

const outOfDomain: Stage = {
  id: "out-of-domain",
  side: "prover",
  title: STARK_TITLES["out-of-domain"],
  summary: summary.outOfDomain,
  describe: (ctx) => describeOutOfDomain(finalProps(ctx)),
  facts: facts.outOfDomain,
  notes: notes.outOfDomain,
  honesty: honesty.outOfDomain,
  proveShare: 0.04,
  labMs: 7_000,
  Drawing: OutOfDomainStageDrawing,
};

const deep: Stage = {
  id: "deep",
  side: "prover",
  title: STARK_TITLES.deep,
  summary: summary.deep,
  describe: (ctx) => describeDeep(finalProps(ctx)),
  facts: facts.deep,
  honesty: honesty.deep,
  proveShare: 0.08,
  labMs: 6_400,
  Drawing: DeepStageDrawing,
};

const fri: Stage = {
  id: "fri",
  side: "prover",
  title: STARK_TITLES.fri,
  summary: summary.fri,
  describe: (ctx) => describeFri(finalProps(ctx)),
  facts: facts.fri,
  honesty: honesty.fri,
  proveShare: 0.18,
  labMs: 8_800,
  Drawing: FriStageDrawing,
};

const grinding: Stage = {
  id: "grinding",
  side: "prover",
  title: STARK_TITLES.grinding,
  summary: summary.grinding,
  describe: (ctx) => describeGrinding(finalProps(ctx)),
  facts: facts.grinding,
  honesty: honesty.grinding,
  proveShare: 0.06,
  labMs: 6_000,
  Drawing: GrindingStageDrawing,
};

const queries: Stage = {
  id: "queries",
  side: "prover",
  title: STARK_TITLES.queries,
  summary: summary.queries,
  describe: (ctx) => describeQueries(finalProps(ctx)),
  facts: facts.queries,
  notes: notes.queries,
  honesty: honesty.queries,
  proveShare: 0.06,
  labMs: 7_600,
  Drawing: QueriesStageDrawing,
};

const proof: Stage = {
  id: "proof",
  side: "proof",
  title: STARK_TITLES.proof,
  summary: summary.proof,
  describe: (ctx) => describeAnatomy(finalProps(ctx)),
  facts: facts.proof,
  notes: notes.proof,
  honesty: honesty.proof,
  labMs: 6_800,
  Drawing: ProofStageDrawing,
};

const upload: Stage = {
  id: "upload",
  side: "delivery",
  title: STARK_TITLES.upload,
  summary: summary.upload,
  describe: (ctx) => describeUpload(finalProps(ctx)),
  facts: facts.upload,
  honesty: honesty.upload,
  labMs: 6_400,
  Drawing: UploadStageDrawing,
};

/** Verification steps in a run: the stub's count live, the toy's 8 in the lab. */
function stepTotal(ctx: Ctx): number {
  return ctx.live?.verifySteps?.total ?? STUB_VERIFY_STEPS;
}

const verifyTranscript: Stage = {
  id: "verify-transcript",
  side: "verifier",
  title: verifyStepTitle(0, STUB_VERIFY_STEPS),
  summary: summary.verifyTranscript,
  describe: (ctx) => describeVerifyStep({ ...finalProps(ctx), step: 0 }),
  facts: facts.verifyTranscript,
  notes: notes.verifyTranscript,
  honesty: honesty.verify,
  labMs: 7_000,
  Drawing: VerifyTranscriptStageDrawing,
};

const verifyQueries: Stage = {
  id: "verify-queries",
  side: "verifier",
  title: queryStepsTitle(STUB_VERIFY_STEPS),
  summary: summary.verifyQueries,
  describe: (ctx) => describeVerifyBatches(finalProps(ctx)),
  facts: facts.verifyQueries,
  honesty: honesty.verify,
  labMs: 18_000,
  Drawing: VerifyQueriesStageDrawing,
};

const verifyFinal: Stage = {
  id: "verify-final",
  side: "verifier",
  title: verifyStepTitle(STUB_VERIFY_STEPS - 1, STUB_VERIFY_STEPS),
  summary: summary.verifyFinal,
  describe: (ctx) => describeVerifyStep({ ...finalProps(ctx), step: stepTotal(ctx) - 1 }),
  facts: facts.verifyFinal,
  honesty: honesty.verify,
  labMs: 5_400,
  Drawing: VerifyFinalStageDrawing,
};

const finish: Stage = {
  id: "final-transaction",
  side: "verifier",
  title: STARK_TITLES["final-transaction"],
  summary: summary.finish,
  describe: (ctx) => describeFinalTransaction(finalProps(ctx)),
  facts: facts.finish,
  honesty: honesty.finish,
  labMs: 5_000,
  Drawing: FinalTransactionStageDrawing,
};

/** The STARK track. */
export const starkTrack: HoodTrack<StarkData> = {
  system: "stark",
  delivery: "chunked",
  stages: [
    statement,
    trace,
    lde,
    traceCommitment,
    quotient,
    outOfDomain,
    deep,
    fri,
    grinding,
    queries,
    proof,
    upload,
    verifyTranscript,
    verifyQueries,
    verifyFinal,
    finish,
    verdictStage<StarkData>(),
  ],
  boxSides: [2, 3, 4],
  /**
   * The toy run of the lab's 4x4 sample. A live board gets none: its drawings
   * show no computed value. For the wrong-solution variation the input's
   * solution is the wrong board, and the sample's valid solution goes beside
   * it, so the run knows which cells were changed.
   */
  prepare: async (input) => {
    if (!input.sample || input.boxSide !== 2) return null;
    const wrong = input.variation === "wrong-solution";
    return prepareStark({
      givens: input.givens,
      solution: wrong ? SAMPLE_SOLUTION : input.solution,
      ...(wrong ? { wrongSolution: input.solution } : {}),
      wallet: input.prover,
      otherWallet: input.sender,
      variation: input.variation,
    });
  },
  failsAt: { "wrong-solution": "trace", "copied-proof": "verify-transcript" },
  failureReason: starkFailureReason,
  chunked: {
    upload: "upload",
    verifyStage: (index, total) =>
      index <= 0 ? "verify-transcript" : index >= total - 1 ? "verify-final" : "verify-queries",
    finish: "final-transaction",
  },
};
