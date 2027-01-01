/**
 * `@sudoku-bounty/sdk/provers/plonky3`: the prover of scheme 5, a STARK with Plonky3
 * (spec 7.5, 15.17), compiled from Rust to WebAssembly. It proves 4x4 boards and has
 * no proving key.
 */

import type { SolutionProver } from "../../src/provers.ts";
import { type ProverOptions, solutionProver } from "../shared/prover.ts";

export type { ProverOptions } from "../shared/prover.ts";

/** The prover to register: `sudokuBounty({ provers: [plonky3Stark()] })`. */
export function plonky3Stark(options: ProverOptions = {}): SolutionProver {
  return solutionProver(
    5,
    async () => (await import("./engine.ts")).prove,
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    options,
    [2],
  );
}
