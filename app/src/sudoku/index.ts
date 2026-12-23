/**
 * The sudoku engine: board geometry, the checks of spec 5.5, parsing, a
 * solver, a generator, and a Web Worker client. Importing this module runs
 * nothing and touches no browser API, so it is safe during server rendering.
 * The solver and generator are plain functions; call them through
 * `getSudokuEngine()` to keep them off the main thread.
 */

export * from "./board.ts";
export * from "./engine-client.ts";
export type {
  EngineBodyOf,
  EngineKind,
  EngineRequestBody,
  EngineResultMap,
  SolveRequestOptions,
} from "./engine-protocol.ts";
export * from "./format.ts";
export * from "./generator.ts";
export * from "./random.ts";
export * from "./rules.ts";
export * from "./solver.ts";
