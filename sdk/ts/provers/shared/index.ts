/**
 * `@sudoku-bounty/sdk/provers/shared`: the parts every prover is built from, for
 * a prover in a package of its own.
 */

export type { BoxSide } from "../../src/board.ts";
export type { SolutionProver } from "../../src/provers.ts";
export { fetchPinned, once, type PinnedFile } from "./files.ts";
export { type ProverOptions, solutionProver } from "./prover.ts";
export { type Prove, type Statement, serve } from "./worker.ts";
