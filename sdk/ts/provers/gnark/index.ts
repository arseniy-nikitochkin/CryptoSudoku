/**
 * `@sudoku-bounty/sdk/provers/gnark`: the prover of scheme 2, Groth16 with gnark
 * (spec 7.5, 15.14), compiled from Go to WebAssembly.
 */

import type { SolutionProver } from "../../src/provers.ts";
import { type ProverOptions, solutionProver } from "../shared/prover.ts";

export type { ProverOptions } from "../shared/prover.ts";

/** The prover to register: `sudokuBounty({ provers: [gnarkGroth16()] })`. */
export function gnarkGroth16(options: ProverOptions = {}): SolutionProver {
  return solutionProver(
    2,
    async () => (await import("./engine.ts")).prove,
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    options,
  );
}
