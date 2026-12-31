/**
 * `@sudoku-bounty/sdk/provers/arkworks`: the prover of scheme 1, Groth16 with
 * arkworks (spec 7.5, 15.12), compiled from Rust to WebAssembly.
 */

import type { SolutionProver } from "../../src/provers.ts";
import { type ProverOptions, solutionProver } from "../shared/prover.ts";

export type { ProverOptions } from "../shared/prover.ts";

/** The prover to register: `sudokuBounty({ provers: [arkworksGroth16()] })`. */
export function arkworksGroth16(options: ProverOptions = {}): SolutionProver {
  return solutionProver(
    1,
    async () => (await import("./engine.ts")).prove,
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    options,
  );
}
