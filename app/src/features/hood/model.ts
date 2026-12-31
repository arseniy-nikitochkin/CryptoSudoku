/**
 * "Under the hood" (spec 8): the stages of each proof system, drawn one by
 * one, in the Proof lab and in step with a live run. This module holds the
 * types every track plugs into. A track is a list of stages, each with its
 * own drawing, plus `prepare`, which computes the track's lab data from the
 * sample. Nothing here is phase 2 code (spec 15).
 */

import type { ComponentType } from "react";
import type { ProofDelivery, ProofSystem, SchemeInfo } from "../../chain/schemes.ts";
import type { BoxSide } from "../../sudoku/board.ts";
import type { ProofView } from "../activity/model.ts";

/** The three proof systems of spec 15.4. */
export type HoodSystem = ProofSystem;

/** Every system, in the order of 15.4. */
export const HOOD_SYSTEMS: readonly HoodSystem[] = ["groth16", "plonk", "stark"];

/** Where a stage happens. */
export type HoodSide = "statement" | "prover" | "proof" | "delivery" | "verifier" | "verdict";

/** What the lab plays: the honest run, or one of the two failures of spec 8. */
export type HoodVariation = "valid" | "wrong-solution" | "copied-proof";

/** The two failures. */
export type HoodFailure = Exclude<HoodVariation, "valid">;

/**
 * A stage's state. "not-reached": the run stopped before it and it will not
 * happen, such as the verifier's stages after a check made before the
 * verifier failed (spec 8), or every stage after a broken constraint.
 */
export type StageStatus = "upcoming" | "active" | "done" | "failed" | "not-reached" | "unknown";

/** One stage at one moment. */
export interface StageFrame {
  readonly status: StageStatus;
  /** From 0 to 1: how far the stage's drawing has played. */
  readonly progress: number;
}

/** What a track computes from: the board, the solution and the wallets. */
export interface HoodInput {
  readonly boxSide: BoxSide;
  /** Row-major, 0 for an empty cell. */
  readonly givens: Uint8Array;
  /** The solution the prover starts from; a wrong one in the wrong-solution variation. */
  readonly solution: Uint8Array;
  /** The wallet the proof is made for (base58). */
  readonly prover: string;
  /** The wallet that sends it; another one in the copied-proof variation. */
  readonly sender: string;
  readonly variation: HoodVariation;
  /** True for the lab's fixed sample, false for the board of a live run. */
  readonly sample: boolean;
}

/** The board a live run proves: drawn in the theatre when its track computes for its size. */
export interface LiveBoard {
  readonly boxSide: BoxSide;
  readonly givens: Uint8Array;
  readonly solution: Uint8Array;
}

/** Facts of a live run that a drawing may show. Null fields are not known (yet). */
export interface LiveFacts {
  readonly scheme: SchemeInfo | null;
  /** True on the simulation, where a stub prover and verifier stand in; false for a real proof (devnet). */
  readonly stub: boolean;
  /** Bytes of the proof: the stub's on the simulation. */
  readonly proofBytes: number | null;
  /** The transaction that carries the proof, inline: its size and the limit. */
  readonly txBytes: number | null;
  readonly txMaxBytes: number | null;
  /** Compute units the proof's transaction used: the simulation's figure, or the one read on devnet. */
  readonly computeUnits: number | null;
  /** Chunked delivery: chunks confirmed of the total. */
  readonly chunks: { readonly confirmed: number; readonly total: number } | null;
  /** Chunked delivery: verification steps confirmed of the total. */
  readonly verifySteps: { readonly confirmed: number; readonly total: number } | null;
  /** The run's outcome in words, once known. */
  readonly result: string | null;
  /** The operation's proof, for a track that draws each chunk and verification step. */
  readonly proof: ProofView | null;
}

/** How a run ended, or will end in the lab. */
export interface HoodOutcome {
  /** The stage that failed, or null. */
  readonly failedStage: string | null;
  /**
   * The failure the lab plays, or the one a live run shows. "refused": a check
   * of the program made before the verifier. "refused-after": one made once
   * the verifier had accepted the proof. "declined", "cancelled" and
   * "not-landed": no check failed, but the wallet did not sign, the run was
   * cancelled, or its transaction expired. "other": anything else.
   *
   * Not failures, and never shown as one: "unknown", when it is not known
   * whether the transaction that records the winner and pays landed, and
   * "unknown-step", when that holds for an earlier transaction of a chunked
   * proof and the last one was never signed, so nothing was recorded or paid.
   */
  readonly failure:
    | HoodFailure
    | "refused"
    | "refused-after"
    | "declined"
    | "cancelled"
    | "not-landed"
    | "unknown"
    | "unknown-step"
    | "other"
    | null;
  /** Why, in plain words, for the verdict. */
  readonly reason: string | null;
}

/** Everything a stage's words and drawing may read. */
export interface HoodContext<D = unknown> {
  readonly system: HoodSystem;
  readonly mode: "lab" | "live";
  readonly input: HoodInput;
  /** The track's data from `prepare(input)`. */
  readonly data: D;
  /** The scheme of a live run; null in the lab. */
  readonly scheme: SchemeInfo | null;
  readonly live: LiveFacts | null;
  readonly outcome: HoodOutcome;
}

/** Props of every stage drawing. */
export interface DrawingProps<D = unknown> {
  readonly ctx: HoodContext<D>;
  readonly frame: StageFrame;
  /** True when the person asked for reduced motion: draw the frame without movement. */
  readonly reducedMotion: boolean;
}

/**
 * The honesty labels of spec 8. "toy": a value the lab computes with toy
 * parameters. "drawn": drawn, not computed (curve points, pairings, and every
 * stage of a live run). "simplified": constraints simpler than a real circuit's.
 * "estimate": a spec figure with its section. "measured": a
 * figure measured on the devnet build. "placeholder": a size, time or
 * compute figure that is not an estimate. "stub": the stub prover or verifier.
 * "fixed-seed": randomness from a fixed seed, which the page states.
 */
export type HonestyLabel =
  | { readonly kind: "toy" }
  | { readonly kind: "drawn" }
  | { readonly kind: "simplified" }
  | { readonly kind: "stub" }
  | { readonly kind: "fixed-seed"; readonly seed: string }
  | { readonly kind: "estimate"; readonly source: string; readonly text: string }
  | { readonly kind: "measured"; readonly text: string }
  | { readonly kind: "placeholder"; readonly text: string };

/** A labelled value shown beside a drawing, such as "Constraints · 103". */
export interface StageFact {
  readonly label: string;
  readonly value: string;
}

/** One stage of a track. */
export interface HoodStage<D = unknown> {
  /** Unique within its track; used in `data-hood-stage`. */
  readonly id: string;
  readonly side: HoodSide;
  /** The stage's usual name in the literature. */
  readonly title: string;
  /** One or two sentences in plain words: what the stage does. */
  summary(ctx: HoodContext<D>): string;
  /** The drawing's text equivalent, read by screen readers. */
  describe(ctx: HoodContext<D>): string;
  /** Values to list beside the drawing. */
  facts?(ctx: HoodContext<D>): readonly StageFact[];
  /** Notes for particular schemes or variations, a few short sentences each. */
  notes?(ctx: HoodContext<D>): readonly string[];
  /** The labels that apply to this stage's values. */
  honesty(ctx: HoodContext<D>): readonly HonestyLabel[];
  /**
   * Prover stages after the first: this stage's share of the stub's proving
   * stage in a live run, a placeholder (spec 8). Shares are normalised over
   * the track's prover stages that have one.
   */
  readonly proveShare?: number;
  /** How long the drawing plays in the lab at 1×, in milliseconds. */
  readonly labMs: number;
  readonly Drawing: ComponentType<DrawingProps<D>>;
}

/**
 * How a chunked track's stages follow the run's transactions (spec 8: "For a
 * STARK, the upload and each verification step follow their transactions").
 */
export interface ChunkedMapping {
  /** The stage driven by opening the proof buffer and the chunk uploads. */
  readonly upload: string;
  /** The stage driven by verification step `index` (from 0) of `total`. */
  verifyStage(index: number, total: number): string;
  /** The stage driven by the final transaction, which checks again, records the winner and pays. */
  readonly finish: string;
}

/** A proof system's show: its stages in order and how to compute their data. */
export interface HoodTrack<D = unknown> {
  readonly system: HoodSystem;
  readonly delivery: ProofDelivery;
  /** In order. Starts with the statement and ends with the verdict. */
  readonly stages: readonly HoodStage<D>[];
  /** Board sizes `prepare` computes for. A live run on another size is drawn on the lab's sample. */
  readonly boxSides: readonly BoxSide[];
  /** Computes the track's data. May use WebCrypto; must not touch the network. */
  prepare(input: HoodInput): Promise<D>;
  /** The stage where each failure variation fails (spec 8, "Proof lab"). */
  readonly failsAt: Readonly<Record<HoodFailure, string>>;
  /** Why a failure variation fails, for the verdict. Defaults to the engine's words. */
  failureReason?(failure: HoodFailure, ctx: HoodContext<D>): string;
  /** Required when `delivery` is "chunked". */
  readonly chunked?: ChunkedMapping;
}

/** Words for a side, as the rail and the panel name it. */
export const SIDE_LABELS: Readonly<Record<HoodSide, string>> = {
  statement: "Statement",
  prover: "Prover, in this browser",
  proof: "The proof",
  delivery: "To the program",
  verifier: "Verifier, on-chain",
  verdict: "Verdict",
};

/** Short words for a side, for narrow places. */
export const SIDE_SHORT: Readonly<Record<HoodSide, string>> = {
  statement: "Statement",
  prover: "Prover",
  proof: "Proof",
  delivery: "Delivery",
  verifier: "Verifier",
  verdict: "Verdict",
};

/** Words for a status, for accessible names. */
export const STATUS_WORDS: Readonly<Record<StageStatus, string>> = {
  upcoming: "not yet",
  active: "now",
  done: "done",
  failed: "failed",
  "not-reached": "not reached",
  unknown: "not known",
};

/** The index of a stage by id, or -1. */
export function stageIndex<D>(track: HoodTrack<D>, id: string): number {
  return track.stages.findIndex((s) => s.id === id);
}

/** The verdict's words for a wrong solution (spec 8). */
export const NO_WITNESS_REASON =
  "A proof is built from a witness: a full list of numbers that passes every check. This solution has no valid witness, so no valid proof can exist. Nothing is sent and no fee is paid.";

/** The engine's words for a failure variation; a track's own `failureReason` wins when it has one. */
export function failureReason<D>(
  track: HoodTrack<D>,
  failure: HoodFailure,
  ctx: HoodContext<D> | null,
): string {
  if (track.failureReason && ctx) return track.failureReason(failure, ctx);
  if (failure === "wrong-solution") return NO_WITNESS_REASON;
  const stage = track.stages.find((s) => s.id === track.failsAt["copied-proof"]);
  return `${stage?.title ?? "The verifier"} fails. The program builds the public inputs from the wallet that sends the proof, and this proof was made for another wallet.`;
}
