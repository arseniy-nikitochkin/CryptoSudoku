/**
 * `@sudoku-bounty/sdk/provers/gnark-plonk`: the prover of scheme 4, PLONK with gnark
 * (spec 7.5, 15.16), compiled from Go to WebAssembly. It proves 4x4 and 9x9 boards.
 */

import type { SolutionProver } from "../../src/provers.ts";
import { type ProverOptions, solutionProver } from "../shared/prover.ts";

export type { ProverOptions } from "../shared/prover.ts";

/** The prover to register: `sudokuBounty({ provers: [gnarkPlonk()] })`. */
export function gnarkPlonk(options: ProverOptions = {}): SolutionProver {
  return solutionProver(
    4,
    async () => (await import("./engine.ts")).prove,
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    options,
    [2, 3],
  );
}
