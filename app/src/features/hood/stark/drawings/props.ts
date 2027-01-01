/**
 * Props shared by every STARK drawing, and the facts of a live run that the
 * drawings follow. A drawing is a pure function of these props.
 */

import { schemeByKey } from "../../../../chain/schemes.ts";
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

/** One part of a live run's upload. */
export interface LiveChunk {
  readonly index: number;
  readonly stage: "queued" | "sending" | "written" | "confirmed" | "failed";
  readonly offset: number;
  readonly bytes: number;
}

/**
 * What a live run tells the drawings: the board, the proof's size and the
 * progress of its upload. Nothing here is a value inside the proof.
 */
export interface LiveStarkFacts {
  /** The live board's box side: 2, 3 or 4. */
  readonly boxSide: BoxSide;
  /** The givens, row-major, 0 where empty; null when not known. */
  readonly givens: Uint8Array | null;
  /** The solver's wallet, base58; null when not known. */
  readonly wallet: string | null;
  /** Bytes of the proof: the run's, or a typical proof's before it exists. */
  readonly proofBytes: number;
  /** Bytes per upload transaction. */
  readonly chunkBytes: number;
  /** By index; empty until the proof exists. */
  readonly chunks: readonly LiveChunk[];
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

const { proofBytes, chunkBytes } = schemeByKey("stark-plonky3").stub;

/** A typical proof's size and what one upload transaction writes, until a run reports its own. */
export const TYPICAL_PROOF_BYTES = proofBytes;
export const PART_BYTES = chunkBytes;

/**
 * Live facts from a proof operation of the activity model (`ProofView`): the
 * proof's size and the state of every part of its upload.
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
): LiveStarkFacts {
  const bytes = proof?.generated?.bytes ?? TYPICAL_PROOF_BYTES;
  const chunkTotal = proof?.chunkTotal || proof?.generated?.chunks || 0;
  // A part without a transaction of its own in this run has no offset yet: it follows from the size
  // the parts have in common.
  const partBytes = Math.max(0, ...(proof?.chunks ?? []).map((c) => c.bytes)) || PART_BYTES;
  const chunks: LiveChunk[] = Array.from({ length: chunkTotal }, (_, index) => {
    const seen = proof?.chunks[index];
    return seen && seen.bytes > 0
      ? { index, stage: seen.stage, offset: seen.offset, bytes: seen.bytes }
      : {
          index,
          stage: seen?.stage ?? ("queued" as const),
          offset: Math.min(bytes, index * partBytes),
          bytes: Math.max(0, Math.min(partBytes, bytes - index * partBytes)),
        };
  });
  return {
    ...board,
    proofBytes: bytes,
    chunkBytes: partBytes,
    chunks,
    outcome: outcome.outcome,
    outcomeText: outcome.text,
  };
}
