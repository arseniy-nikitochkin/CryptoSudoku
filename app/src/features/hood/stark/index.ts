/**
 * The STARK track's computational core for "Under the hood" and the Proof
 * lab (spec 8): a small, real STARK with toy parameters over a 4x4 sudoku,
 * exposing every intermediate value for drawing. Not phase 2 code (spec 15).
 * Deterministic: the same inputs always give the same run and the same proof.
 */

import { address, getAddressEncoder } from "@solana/kit";
import { schemeByKey } from "../../../chain/schemes.ts";
import { toHex } from "./bytes.ts";
import {
  STARK_HIDING_SEED,
  STARK_HIDING_SEED_LABEL,
  STARK_PARAMS,
  STARK_TOY_NOTES,
  TRACE_LENGTH,
} from "./params.ts";
import {
  proofAnatomy,
  type ScaledProofAnatomy,
  scaledProofAnatomy,
  uploadChunks,
} from "./proof.ts";
import { proveStark } from "./prover.ts";
import { STARK_TITLES, verifyStepTitle } from "./titles.ts";
import type { TranscriptEvent } from "./transcript.ts";
import type {
  StarkRun,
  StarkStage,
  StarkStageKey,
  StarkVariation,
  StarkVerdict,
  StarkVerification,
  TranscriptDivergence,
  WalletView,
} from "./types.ts";
import { VERIFY_STEPS, verifyStark } from "./verifier.ts";

export type { ConstraintInfo, ConstraintKey, PublicColumn, TraceColumnKey } from "./air.ts";
export { cellOf, permutationCheckIsExact, permutationTarget } from "./air.ts";
export type { Domain } from "./field.ts";
export * as field from "./field.ts";
export type {
  MerkleLeafView,
  MerklePathView,
  MerkleSiblingView,
  MerkleTreeView,
} from "./merkle.ts";
export { buildMerkleTree, hashLeaf, hashNode } from "./merkle.ts";
export {
  type SampleWallet,
  STARK_HIDING_SEED,
  STARK_HIDING_SEED_LABEL,
  STARK_PARAMS,
  STARK_SAMPLE,
  STARK_SAMPLE_WALLETS,
  STARK_TOY_NOTES,
  type StarkParams,
  type ToyNote,
} from "./params.ts";
export { degree, evaluate, interpolate, type Poly } from "./poly.ts";
export {
  PROOF_BYTES,
  type ProofAnatomy,
  type ProofPart,
  type ProofPartKey,
  type ProofSegment,
  parseProof,
  proofAnatomy,
  type ScaledProofAnatomy,
  type StarkProof,
  scaledProofAnatomy,
} from "./proof.ts";
export type { DeepTerm, OpeningPoint, OutOfDomainCheck } from "./protocol.ts";
export { fold, LDE_DOMAIN, OPENINGS, TRACE_DOMAIN } from "./protocol.ts";
export { queryStepsTitle, STARK_TITLES, verifyStepTitle } from "./titles.ts";
export type { TranscriptEvent } from "./transcript.ts";
export type * from "./types.ts";
export { STEP_COMPUTE_UNITS, VERIFY_STEPS, verifyStark } from "./verifier.ts";

const STARK_STUB = schemeByKey("stark-plonky3").stub;

/** Inputs of one run. The lab passes its sample board and the two sample wallets. */
export interface PrepareStarkInput {
  /** 16 cells in reading order, 0 where empty. */
  readonly givens: Uint8Array | readonly number[];
  /** The correct solution, 16 cells. */
  readonly solution: Uint8Array | readonly number[];
  /** Base58: the wallet the proof is made for. */
  readonly wallet: string;
  /** Base58: the wallet that sends the copied proof. */
  readonly otherWallet: string;
  readonly variation: StarkVariation;
  /** Wrong-solution only: the wrong board. By default {@link wrongSolutionFor} makes one. */
  readonly wrongSolution?: Uint8Array | readonly number[];
}

/**
 * A wrong solution made from a correct one: the first cell that is not given
 * takes the next value in 1..4. Its row, column and box then miss a value.
 */
export function wrongSolutionFor(
  givens: Uint8Array | readonly number[],
  solution: Uint8Array | readonly number[],
): number[] {
  const cells = Array.from(solution);
  const at = Math.max(Array.from(givens).indexOf(0), 0);
  cells[at] = ((cells[at] ?? 0) % 4) + 1;
  return cells;
}

function walletOf(base58: string): WalletView & { readonly bytes: Uint8Array } {
  const bytes = Uint8Array.from(getAddressEncoder().encode(address(base58)));
  return { address: base58, hex: toHex(bytes), bytes };
}

function cellsOf(value: Uint8Array | readonly number[], name: string): number[] {
  const cells = Array.from(value);
  if (cells.length !== TRACE_LENGTH) {
    throw new RangeError(`${name} must have ${TRACE_LENGTH} cells, got ${cells.length}`);
  }
  if (cells.some((c) => !Number.isInteger(c) || c < 0 || c > 255)) {
    throw new RangeError(`${name} cells must be bytes`);
  }
  return cells;
}

const SYMBOLS: readonly string[] = ["α", "ζ", "λ", "β₀", "β₁", "β₂", "β₃", "q₀", "q₁", "q₂", "q₃"];

/** Where two transcripts first part, and each challenge on both sides. */
export function transcriptDivergence(
  prover: readonly TranscriptEvent[],
  verifier: readonly TranscriptEvent[],
): TranscriptDivergence | null {
  const n = Math.min(prover.length, verifier.length);
  let index = -1;
  for (let i = 0; i < n; i++) {
    if (prover[i]?.stateAfter !== verifier[i]?.stateAfter) {
      index = i;
      break;
    }
  }
  if (index < 0) return null;
  const accepted = (events: readonly TranscriptEvent[], symbol: string) =>
    events.find((e) => e.kind === "squeeze" && e.symbol === symbol && e.accepted)?.value ?? null;
  return {
    index,
    label: verifier[index]?.label ?? prover[index]?.label ?? "",
    prover: prover[index] as TranscriptEvent,
    verifier: verifier[index] as TranscriptEvent,
    challenges: SYMBOLS.map((symbol) => ({
      symbol,
      prover: accepted(prover, symbol),
      verifier: accepted(verifier, symbol),
    })),
  };
}

const STAGE_SIDES: Record<StarkStageKey, StarkStage["side"]> = {
  statement: "statement",
  trace: "prover",
  lde: "prover",
  "trace-commitment": "prover",
  quotient: "prover",
  "out-of-domain": "prover",
  deep: "prover",
  fri: "prover",
  grinding: "prover",
  queries: "prover",
  proof: "proof",
  upload: "on-chain",
  "verify-1": "on-chain",
  "verify-2": "on-chain",
  "verify-3": "on-chain",
  "verify-4": "on-chain",
  "verify-5": "on-chain",
  "verify-6": "on-chain",
  "verify-7": "on-chain",
  "verify-8": "on-chain",
  "final-transaction": "on-chain",
  verdict: "verdict",
};

function stageTitle(key: StarkStageKey): string {
  if (key in STARK_TITLES) return STARK_TITLES[key as keyof typeof STARK_TITLES];
  return verifyStepTitle(Number(key.slice("verify-".length)) - 1, VERIFY_STEPS);
}

const PROVER_STAGES: readonly StarkStageKey[] = [
  "lde",
  "trace-commitment",
  "quotient",
  "out-of-domain",
  "deep",
  "fri",
  "grinding",
  "queries",
];

function timelineFor(refused: boolean, verification: StarkVerification | null): StarkStage[] {
  const stage = (
    key: StarkStageKey,
    status: StarkStage["status"],
    drawnOnly = false,
  ): StarkStage => ({ key, side: STAGE_SIDES[key], title: stageTitle(key), status, drawnOnly });
  const proved = !refused;
  const out: StarkStage[] = [
    stage("statement", "done"),
    stage("trace", refused ? "failed" : "done"),
    ...PROVER_STAGES.map((k) => stage(k, proved ? "done" : "not-reached")),
    stage("proof", proved ? "done" : "not-reached"),
    stage("upload", proved ? "done" : "not-reached", true),
  ];
  for (let i = 0; i < 8; i++) {
    const step = verification?.steps[i];
    const status: StarkStage["status"] = !step
      ? "not-reached"
      : step.outcome === "pass"
        ? "done"
        : step.outcome === "fail"
          ? "failed"
          : "not-reached";
    out.push(stage(`verify-${i + 1}` as StarkStageKey, status));
  }
  out.push(
    stage("final-transaction", verification?.accepted ? "done" : "not-reached", true),
    stage("verdict", "done"),
  );
  return out;
}

/**
 * Runs the toy STARK for one variation:
 * - `valid`: proves for `wallet` and verifies with `wallet`;
 * - `wrong-solution`: proves a wrong board, and the prover stops at the trace;
 * - `copied-proof`: proves for `wallet` and verifies with `otherWallet`.
 */
export async function prepareStark(input: PrepareStarkInput): Promise<StarkRun> {
  const givens = cellsOf(input.givens, "givens");
  if (givens.some((g) => g > 4)) throw new RangeError("givens must be 0..4");
  const correct = cellsOf(input.solution, "solution");
  const solution =
    input.variation === "wrong-solution"
      ? cellsOf(input.wrongSolution ?? wrongSolutionFor(givens, correct), "wrong solution")
      : correct;
  const wallet = walletOf(input.wallet);
  const verifierWallet = input.variation === "copied-proof" ? walletOf(input.otherWallet) : wallet;

  const proved = await proveStark(givens, solution, wallet.bytes);
  const verification = proved.bytes
    ? await verifyStark(proved.bytes, givens, verifierWallet)
    : null;
  const divergence =
    input.variation === "copied-proof" && proved.stages && verification
      ? transcriptDivergence(proved.stages.transcript, verification.transcript)
      : null;

  let verdict: StarkVerdict;
  if (proved.refusal) {
    verdict = { outcome: "refused", message: proved.refusal.message, check: null };
  } else if (verification?.accepted) {
    verdict = { outcome: "accepted", message: "Accepted: every check passed.", check: null };
  } else {
    const failed = verification?.firstFailure ?? null;
    verdict = {
      outcome: "rejected",
      message: failed ? `Rejected at step ${failed.step}: ${failed.label}.` : "Rejected.",
      check: failed,
    };
  }

  const anatomy = proofAnatomy();
  return {
    variation: input.variation,
    params: STARK_PARAMS,
    toy: STARK_TOY_NOTES,
    hidingSeed: { seed: STARK_HIDING_SEED, label: STARK_HIDING_SEED_LABEL },
    statement: {
      givens,
      wallet: { address: wallet.address, hex: wallet.hex },
      solution,
      changedCells: solution.flatMap((c, i) => (c !== correct[i] ? [i] : [])),
      verifierWallet: { address: verifierWallet.address, hex: verifierWallet.hex },
    },
    trace: proved.trace,
    refusal: proved.refusal,
    prover: proved.stages,
    proof: proved.bytes
      ? {
          bytes: proved.bytes,
          size: proved.bytes.length,
          anatomy,
          stubAnatomy: stubProofAnatomy(),
        }
      : null,
    upload: proved.bytes
      ? {
          chunkBytes: STARK_STUB.chunkBytes,
          chunks: uploadChunks(proved.bytes.length, STARK_STUB.chunkBytes),
        }
      : null,
    verification,
    divergence,
    verdict,
    timeline: timelineFor(proved.refusal !== null, verification),
  };
}

/** Verifies toy proof bytes against public inputs: the givens and a base58 wallet. */
export function verifyStarkProof(
  bytes: Uint8Array,
  givens: Uint8Array | readonly number[],
  wallet: string,
): Promise<StarkVerification> {
  return verifyStark(bytes, cellsOf(givens, "givens"), walletOf(wallet));
}

/**
 * The toy proof's parts and segments scaled to the STARK stub's 24,000
 * placeholder bytes, for the live run, where the stub sends random bytes.
 * Placeholder proportions, not a measurement.
 */
export function stubProofAnatomy(): ScaledProofAnatomy {
  return scaledProofAnatomy(STARK_STUB.proofBytes);
}
