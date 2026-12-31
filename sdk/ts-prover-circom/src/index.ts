/**
 * `@sudoku-bounty/prover-circom`: the prover of scheme 3, Groth16 with Circom
 * and snarkjs (spec 7.5, 15.15). snarkjs is under GPL-3.0, so this package is
 * too, and so is a program that ships it.
 */

import {
  type ProverOptions,
  type SolutionProver,
  solutionProver,
} from "@sudoku-bounty/sdk/provers/shared";

export type { ProverOptions } from "@sudoku-bounty/sdk/provers/shared";

/** The prover to register: `sudokuBounty({ provers: [circomGroth16()] })`. */
export function circomGroth16(options: ProverOptions = {}): SolutionProver {
  return solutionProver(
    3,
    async () => (await import("./engine.ts")).prove,
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    options,
  );
}
