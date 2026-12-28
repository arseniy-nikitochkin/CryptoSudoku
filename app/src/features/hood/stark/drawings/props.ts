/**
 * Props shared by every STARK drawing, and the facts of a live run that the
 * drawings follow. A drawing is a pure function of these props.
 */

import type { BoxSide } from "../../../../sudoku/board.ts";
import type { ProofView } from "../../../activity/model.ts";
import type { StarkRun } from "../types.ts";
import { clamp01 } from "./geometry.ts";

/** A stage's state, as the engine names it. */
export type StarkStageStatus = "upcoming" | "active" | "done" | "failed" | "not-reached";

/** One stage at one moment. */
export interface StarkFrame {
  readonly status: StarkStageStatus;
  /** From 0 to 1: how far the drawing has played. */
  readonly progress: number;
}

/** One upload chunk of a live run. */
export interface LiveChunk {
  readonly index: number;
  readonly stage: "queued" | "sending" | "written" | "confirmed" | "failed";
  readonly offset: number;
  readonly bytes: number;
}

/** One verification step of a live run. */
export interface LiveVerifyStep {
  readonly index: number;
  readonly stage: "pending" | "sending" | "passed" | "confirmed" | "failed";
  /** Placeholder compute the stub reported; null until reported. */
  readonly computeUnits: number | null;
}

/**
 * What a live run tells the drawings. The stub computes no STARK, so nothing
 * here is a value of a proof: the board, the stub's placeholder sizes, and
 * the progress of its transactions.
 */
export interface LiveStarkFacts {
  /** The live board's box side: 2, 3 or 4. */
  readonly boxSide: BoxSide;
  /** The givens, row-major, 0 where empty; null when not known. */
  readonly givens: Uint8Array | null;
  /** The solver's wallet, base58; null when not known. */
  readonly wallet: string | null;
  /** Bytes of the stub's proof: a placeholder. */
  readonly proofBytes: number;
  /** Bytes per upload transaction. */
  readonly chunkBytes: number;
  /** By index; empty until the stub's proof exists. */
  readonly chunks: readonly LiveChunk[];
  /** Verification steps in all: 8 for the stub. */
  readonly verifyTotal: number;
  /** By index; a step not yet sent is "pending". */
  readonly verifySteps: readonly LiveVerifyStep[];
  /** The final transaction's state. */
  readonly finish: "pending" | "sending" | "confirmed" | "failed";
  /** The run's outcome, once known. */
  readonly outcome: "accepted" | "rejected" | null;
  /** The outcome in words, such as the error a failed transaction returned. */
  readonly outcomeText: string | null;
}

/** Props of every STARK drawing. */
export interface StarkDrawingProps {
  /** The lab's computed run, or null in a live run. */
  readonly run: StarkRun | null;
  readonly frame: StarkFrame;
  readonly reducedMotion: boolean;
  /** A live run's facts; absent in the lab. */
  readonly live?: LiveStarkFacts | undefined;
}

/**
 * The progress a drawing shows: its frame's, or the end with reduced motion,
 * so nothing moves. An upcoming stage shows its start; a not-reached one its
 * whole structure, faded under the reason.
 */
export function shownProgress({ frame, reducedMotion }: StarkDrawingProps): number {
  if (frame.status === "upcoming") return 0;
  if (frame.status === "not-reached") return 1;
  if (reducedMotion) return 1;
  if (frame.status === "done") return 1;
  return clamp01(frame.progress);
}

/** The stub's placeholder sizes, when a live run has not reported its own. */
export const STUB_PROOF_BYTES = 24_000;
export const STUB_CHUNK_BYTES = 960;
export const STUB_VERIFY_STEPS = 8;

/**
 * Live facts from a proof operation of the activity model (`ProofView`): the
 * stub's sizes and the state of every chunk and verification step.
 */
export function liveStarkFactsFrom(
  proof: ProofView | null,
  board: {
    readonly boxSide: BoxSide;
    readonly givens: Uint8Array | null;
    readonly wallet: string | null;
  },
  outcome: { readonly outcome: "accepted" | "rejected" | null; readonly text: string | null } = {
    outcome: null,
    text: null,
  },
  finish: LiveStarkFacts["finish"] = "pending",
): LiveStarkFacts {
  const proofBytes = proof?.generated?.bytes ?? STUB_PROOF_BYTES;
  const chunkTotal = proof?.chunkTotal || proof?.generated?.chunks || 0;
  const chunks: LiveChunk[] = Array.from({ length: chunkTotal }, (_, index) => {
    const seen = proof?.chunks[index];
    return seen
      ? { index, stage: seen.stage, offset: seen.offset, bytes: seen.bytes }
      : {
          index,
          stage: "queued" as const,
          offset: index * STUB_CHUNK_BYTES,
          bytes: Math.min(STUB_CHUNK_BYTES, proofBytes - index * STUB_CHUNK_BYTES),
        };
  });
  const verifyTotal = proof?.verifyTotal || STUB_VERIFY_STEPS;
  const verifySteps: LiveVerifyStep[] = Array.from({ length: verifyTotal }, (_, index) => {
    const seen = proof?.verifySteps.find((s) => s.index === index);
    return seen
      ? { index, stage: seen.stage, computeUnits: seen.computeUnits }
      : { index, stage: "pending" as const, computeUnits: null };
  });
  return {
    ...board,
    proofBytes,
    chunkBytes: chunks[0]?.bytes && chunkTotal > 1 ? chunks[0].bytes : STUB_CHUNK_BYTES,
    chunks,
    verifyTotal,
    verifySteps,
    finish,
    outcome: outcome.outcome,
    outcomeText: outcome.text,
  };
}
