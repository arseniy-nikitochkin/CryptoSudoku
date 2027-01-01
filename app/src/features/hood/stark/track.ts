/**
 * The STARK track (spec 8, "Under the hood"): the statement; in the browser,
 * the execution trace, its low-degree extension and Merkle commitment, the
 * quotient, the out-of-domain evaluations, DEEP and FRI, grinding and the
 * query openings; the proof's parts; the upload; on-chain, the four groups of
 * the verifier's checks, all in the one transaction that also pays; the
 * verdict.
 *
 * The lab computes a toy STARK of the 4x4 sample (`prepareStark`). A live run
 * draws its own board, of any size, and follows its transactions; its drawings
 * show no value of its proof. That is why `boxSides` lists every size: no live
 * board is redrawn on the lab's sample.
 */

import type { HoodStage, HoodTrack } from "../model.ts";
import { SAMPLE_SOLUTION } from "../sample.ts";
import { statementStage } from "../shared/statement.tsx";
import { verdictStage } from "../shared/verdict.tsx";
import { describeAnatomy } from "./drawings/anatomy.tsx";
import { describeTraceCommitment } from "./drawings/commitment.tsx";
import { describeDeep } from "./drawings/deep.tsx";
import { describeExtension } from "./drawings/extension.tsx";
import { describeFri } from "./drawings/fri.tsx";
import { describeGrinding } from "./drawings/grinding.tsx";
import { describeOutOfDomain } from "./drawings/ood.tsx";
import { describeQueries } from "./drawings/queries.tsx";
import { describeQuotient } from "./drawings/quotient.tsx";
import { describeStatement } from "./drawings/statement.tsx";
import { describeTrace } from "./drawings/trace.tsx";
import { describeUpload } from "./drawings/upload.tsx";
import { describeVerify } from "./drawings/verify.tsx";
import { prepareStark } from "./index.ts";
import {
  DeepStageDrawing,
  ExtensionStageDrawing,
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
  VerifyFoldsStageDrawing,
  VerifyGrindingStageDrawing,
  VerifyPathsStageDrawing,
  VerifyTranscriptStageDrawing,
} from "./stages.tsx";
import { CHECK_GROUPS, type CheckGroupIndex, STARK_TITLES } from "./titles.ts";
import { facts, honesty, notes, starkFailureReason, summary } from "./words.ts";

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
  notes: notes.quotient,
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
  notes: notes.fri,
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
  notes: notes.grinding,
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

/** One group of the verifier's checks, with its words and its time in the lab. */
function verifyStage(
  group: CheckGroupIndex,
  words: Pick<Stage, "summary" | "facts" | "notes" | "Drawing">,
  labMs: number,
): Stage {
  const { id, title } = CHECK_GROUPS[group];
  return {
    ...words,
    id,
    side: "verifier",
    title,
    describe: (ctx) => describeVerify({ ...finalProps(ctx), group }),
    honesty: honesty.verify,
    labMs,
  };
}

const verifyTranscript = verifyStage(
  0,
  {
    Drawing: VerifyTranscriptStageDrawing,
    summary: summary.verifyTranscript,
    facts: facts.verifyTranscript,
    notes: notes.verifyTranscript,
  },
  7_000,
);
const verifyGrinding = verifyStage(
  1,
  {
    Drawing: VerifyGrindingStageDrawing,
    summary: summary.verifyGrinding,
    facts: facts.verifyGrinding,
  },
  4_000,
);
const verifyFolds = verifyStage(
  2,
  {
    Drawing: VerifyFoldsStageDrawing,
    summary: summary.verifyFolds,
    facts: facts.verifyFolds,
    notes: notes.verifyFolds,
  },
  8_000,
);
const verifyPaths = verifyStage(
  3,
  { Drawing: VerifyPathsStageDrawing, summary: summary.verifyPaths, facts: facts.verifyPaths },
  8_000,
);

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
    verifyGrinding,
    verifyFolds,
    verifyPaths,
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
  chunked: { upload: "upload" },
};
