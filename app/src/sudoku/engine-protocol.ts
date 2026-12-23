/**
 * Messages between `engine-client.ts` and `engine.worker.ts`. Types only, plus
 * the runner both sides share, which lives in `engine-local.ts` so that the
 * client chunk does not carry the solver.
 */

import type { BoxSide } from "./board.ts";
import type { GeneratedPuzzle, GenerateOptions } from "./generator.ts";
import type { CountResult, SolveResult } from "./solver.ts";

/** What the engine can do off the main thread. */
export type EngineKind = "generate" | "solve" | "count";

/** Options of a solve request. `seed` picks a random solution of a puzzle with several. */
export interface SolveRequestOptions {
  readonly seed: string | null;
  /** Defaults to 10 s (spec 8). */
  readonly timeLimitMs: number | null;
}

/** A request without its id. */
export type EngineRequestBody =
  | { readonly kind: "generate"; readonly options: GenerateOptions }
  | {
      readonly kind: "solve";
      readonly boxSide: BoxSide;
      readonly givens: Uint8Array;
      readonly options: SolveRequestOptions;
    }
  | {
      readonly kind: "count";
      readonly boxSide: BoxSide;
      readonly givens: Uint8Array;
      readonly limit: number;
      readonly timeLimitMs: number | null;
    };

/** A request as posted to the worker. */
export type EngineRequest = EngineRequestBody & { readonly id: number };

/** The result type of each kind. */
export interface EngineResultMap {
  readonly generate: GeneratedPuzzle;
  readonly solve: SolveResult;
  readonly count: CountResult;
}

/** The body type of one kind. */
export type EngineBodyOf<K extends EngineKind> = Extract<EngineRequestBody, { readonly kind: K }>;

/** The worker's reply. */
export type EngineResponse =
  | { readonly id: number; readonly ok: true; readonly result: EngineResultMap[EngineKind] }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: { readonly name: string; readonly message: string };
    };
