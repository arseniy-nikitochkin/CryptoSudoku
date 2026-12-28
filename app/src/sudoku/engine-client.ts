/**
 * Promise-based access to the sudoku engine, running in a Web Worker.
 *
 * - The worker is created on the first request, or earlier by `prewarm()`
 *   (call it when the browser is idle). Nothing runs at import, so this module
 *   is safe to import during server rendering.
 * - Requests run one at a time, in order, each with an id.
 * - A request can be cancelled with its task's `cancel()` or an `AbortSignal`.
 *   A queued request is dropped; a running one is stopped by terminating the
 *   worker, which the next request recreates.
 * - Where `Worker` is unavailable, or the worker fails to start, requests run
 *   on the main thread instead, loaded on demand. A running main-thread
 *   request cannot be interrupted: cancelling rejects its promise and its
 *   result is discarded.
 */

import type { BoxSide } from "./board.ts";
import type {
  EngineBodyOf,
  EngineKind,
  EngineRequest,
  EngineRequestBody,
  EngineResponse,
  EngineResultMap,
} from "./engine-protocol.ts";
import type { GeneratedPuzzle, GenerateOptions } from "./generator.ts";
import type { CountResult, SolveResult } from "./solver.ts";

/** Rejection reason of a cancelled request. */
export class EngineCancelledError extends Error {
  constructor(id: number) {
    super(`engine request ${id} was cancelled`);
    this.name = "EngineCancelledError";
  }
}

/** A failure inside the engine, carried back from the worker. */
export class EngineError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name === "Error" ? "EngineError" : name;
  }
}

/** A started request. */
export interface EngineTask<T> {
  readonly id: number;
  readonly result: Promise<T>;
  /** Drops or stops the request; `result` rejects with `EngineCancelledError`. No effect once settled. */
  cancel(): void;
}

/** Per-call options. */
export interface EngineCallOptions {
  readonly signal?: AbortSignal;
}

/** Options of `solve`. */
export interface EngineSolveOptions extends EngineCallOptions {
  /** Picks a random solution of a puzzle with several. */
  readonly seed?: string;
  /** Defaults to 10 s (spec 8). */
  readonly timeLimitMs?: number;
}

/** Options of `countSolutions`. */
export interface EngineCountOptions extends EngineCallOptions {
  readonly timeLimitMs?: number;
}

/** Where requests currently run. */
export type EngineRunsIn = "not-started" | "worker" | "main-thread";

/** The engine API the UI uses. */
export interface SudokuEngine {
  /** Generates a puzzle (see `generator.ts`). */
  generate(options: GenerateOptions, call?: EngineCallOptions): Promise<GeneratedPuzzle>;
  /** Finds one solution; reports "no-solution" and "gave-up" apart (spec 8). */
  solve(boxSide: BoxSide, givens: Uint8Array, options?: EngineSolveOptions): Promise<SolveResult>;
  /** Counts solutions up to `limit` (default 2). */
  countSolutions(
    boxSide: BoxSide,
    givens: Uint8Array,
    limit?: number,
    options?: EngineCountOptions,
  ): Promise<CountResult>;
  /** Lower level: starts a request and returns its id, its promise and a cancel function. */
  start<K extends EngineKind>(body: EngineBodyOf<K>): EngineTask<EngineResultMap[K]>;
  /** Creates the worker now, or loads the main-thread fallback, so the first request starts at once. */
  prewarm(): void;
  /** Stops the worker and rejects every pending request. */
  dispose(): void;
  /** Where requests currently run. */
  runsIn(): EngineRunsIn;
}

interface Pending {
  readonly request: EngineRequest;
  readonly resolve: (value: EngineResultMap[EngineKind]) => void;
  readonly reject: (reason: unknown) => void;
  settled: boolean;
}

/** Options of `createSudokuEngine`. */
export interface CreateEngineOptions {
  /** Never start a worker; run on the main thread. */
  readonly mainThreadOnly?: boolean;
}

function canStartWorker(): boolean {
  return typeof Worker !== "undefined";
}

class EngineClient implements SudokuEngine {
  private worker: Worker | null = null;
  private workerBroken: boolean;
  private readonly queue: Pending[] = [];
  private current: Pending | null = null;
  private nextId = 1;
  private disposed = false;

  constructor(options: CreateEngineOptions) {
    this.workerBroken = options.mainThreadOnly === true;
  }

  runsIn(): EngineRunsIn {
    if (this.worker) return "worker";
    if (this.workerBroken || !canStartWorker()) return "main-thread";
    return "not-started";
  }

  prewarm(): void {
    if (this.disposed) return;
    if (!this.workerBroken && canStartWorker()) this.ensureWorker();
    else void import("./engine-local.ts");
  }

  dispose(): void {
    this.disposed = true;
    this.worker?.terminate();
    this.worker = null;
    const all = [...this.queue, ...(this.current ? [this.current] : [])];
    this.queue.length = 0;
    this.current = null;
    for (const pending of all)
      this.settle(pending, false, new EngineCancelledError(pending.request.id));
  }

  generate(options: GenerateOptions, call: EngineCallOptions = {}): Promise<GeneratedPuzzle> {
    return this.withSignal(this.start({ kind: "generate", options }), call.signal).then(
      (puzzle) => {
        rememberSolution(puzzle.boxSide, puzzle.givens, puzzle.solution);
        return puzzle;
      },
    );
  }

  solve(
    boxSide: BoxSide,
    givens: Uint8Array,
    options: EngineSolveOptions = {},
  ): Promise<SolveResult> {
    const body: EngineBodyOf<"solve"> = {
      kind: "solve",
      boxSide,
      givens,
      options: { seed: options.seed ?? null, timeLimitMs: options.timeLimitMs ?? null },
    };
    return this.withSignal(this.start(body), options.signal).then((result) => {
      if (result.status === "solved") rememberSolution(boxSide, givens, result.solution);
      return result;
    });
  }

  countSolutions(
    boxSide: BoxSide,
    givens: Uint8Array,
    limit = 2,
    options: EngineCountOptions = {},
  ): Promise<CountResult> {
    const body: EngineBodyOf<"count"> = {
      kind: "count",
      boxSide,
      givens,
      limit,
      timeLimitMs: options.timeLimitMs ?? null,
    };
    return this.withSignal(this.start(body), options.signal);
  }

  start<K extends EngineKind>(body: EngineBodyOf<K>): EngineTask<EngineResultMap[K]> {
    const id = this.nextId++;
    const request = { ...body, id } as EngineRequest;
    let pending: Pending | null = null;
    const result = new Promise<EngineResultMap[K]>((resolve, reject) => {
      pending = {
        request,
        resolve: resolve as (value: EngineResultMap[EngineKind]) => void,
        reject,
        settled: false,
      };
    });
    const entry = pending as unknown as Pending;
    if (this.disposed) {
      this.settle(entry, false, new EngineCancelledError(id));
    } else {
      this.queue.push(entry);
      this.pump();
    }
    return { id, result, cancel: () => this.cancel(entry) };
  }

  private withSignal<T>(task: EngineTask<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return task.result;
    if (signal.aborted) task.cancel();
    else signal.addEventListener("abort", () => task.cancel(), { once: true });
    return task.result;
  }

  private cancel(pending: Pending): void {
    if (pending.settled) return;
    const index = this.queue.indexOf(pending);
    if (index >= 0) this.queue.splice(index, 1);
    if (this.current === pending && this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.current = null;
    } else if (this.current === pending) {
      // Main thread: the computation cannot be stopped. Its result is ignored.
      this.current = null;
    }
    this.settle(pending, false, new EngineCancelledError(pending.request.id));
    this.pump();
  }

  private settle(pending: Pending, ok: boolean, value: unknown): void {
    if (pending.settled) return;
    pending.settled = true;
    if (ok) pending.resolve(value as EngineResultMap[EngineKind]);
    else pending.reject(value);
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.workerBroken || !canStartWorker()) return null;
    try {
      const worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
      worker.addEventListener("message", (event: MessageEvent<EngineResponse>) =>
        this.onResponse(event.data),
      );
      worker.addEventListener("error", () => this.onWorkerFailure(worker));
      worker.addEventListener("messageerror", () => this.onWorkerFailure(worker));
      this.worker = worker;
      return worker;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  private onWorkerFailure(worker: Worker): void {
    if (this.worker !== worker) return;
    worker.terminate();
    this.worker = null;
    this.workerBroken = true;
    const current = this.current;
    this.current = null;
    if (current && !current.settled) this.queue.unshift(current);
    this.pump();
  }

  private onResponse(response: EngineResponse): void {
    const current = this.current;
    if (!current || current.request.id !== response.id) return;
    this.current = null;
    if (response.ok) this.settle(current, true, response.result);
    else this.settle(current, false, new EngineError(response.error.name, response.error.message));
    this.pump();
  }

  private pump(): void {
    if (this.current || this.disposed) return;
    const next = this.queue.shift();
    if (!next) return;
    this.current = next;
    const worker = this.ensureWorker();
    if (worker) {
      worker.postMessage(next.request);
      return;
    }
    void this.runOnMainThread(next);
  }

  private async runOnMainThread(pending: Pending): Promise<void> {
    try {
      const { runEngineRequest } = await import("./engine-local.ts");
      // Yield once so the caller's UI can paint before the computation blocks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (pending.settled) return;
      const body: EngineRequestBody = pending.request;
      this.settle(pending, true, runEngineRequest(body));
    } catch (error) {
      this.settle(pending, false, error);
    } finally {
      if (this.current === pending) this.current = null;
      this.pump();
    }
  }
}

/** Boards the engine generated or solved in this page, newest last, with a solution of each. */
const solved: { boxSide: BoxSide; givens: Uint8Array; solution: Uint8Array }[] = [];
const SOLVED_KEPT = 16;

function rememberSolution(boxSide: BoxSide, givens: Uint8Array, solution: Uint8Array): void {
  const index = solved.findIndex((s) => s.boxSide === boxSide && sameBytes(s.givens, givens));
  if (index >= 0) solved.splice(index, 1);
  solved.push({ boxSide, givens: givens.slice(), solution: solution.slice() });
  if (solved.length > SOLVED_KEPT) solved.splice(0, solved.length - SOLVED_KEPT);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * A solution of these givens that the engine already found in this page, by
 * generating the puzzle or by solving it, or null. A board the create form
 * generated and the creator did not edit is solved this way without asking
 * the solver again (spec 8, the check when Create is pressed).
 */
export function knownSolution(boxSide: BoxSide, givens: Uint8Array): Uint8Array | null {
  const found = solved.find((s) => s.boxSide === boxSide && sameBytes(s.givens, givens));
  return found ? found.solution.slice() : null;
}

/** A new engine. Most callers use `getSudokuEngine()`. */
export function createSudokuEngine(options: CreateEngineOptions = {}): SudokuEngine {
  return new EngineClient(options);
}

let shared: SudokuEngine | null = null;

/** The app's shared engine, created on first call (never at import). */
export function getSudokuEngine(): SudokuEngine {
  shared ??= createSudokuEngine();
  return shared;
}
