/** What the provers have in common: the interface of spec 7.5 around a prove function. */

import { addressBytes } from "../../src/accounts.ts";
import { AbortedError } from "../../src/errors.ts";
import type { SolutionProver } from "../../src/provers.ts";
import { inWorker, type Prove } from "./worker.ts";

/** Options of every prover. */
export interface ProverOptions {
  /**
   * Whether to prove in a worker, so that the page stays responsive: a 16x16
   * proof takes seconds. Default: where workers exist, which is not in Node.
   */
  readonly worker?: boolean;
}

/**
 * A prover of one scheme for all three board sizes. Nothing is loaded before the
 * first proof. An abort ends a worker at once; without one it takes effect once
 * the proof is made.
 *
 * @param load The prove function, for a proof in the calling thread.
 * @param open Starts the prover's worker.
 */
export function solutionProver(
  scheme: number,
  load: () => Promise<Prove>,
  open: () => Worker,
  options: ProverOptions,
): SolutionProver {
  const worker = (options.worker ?? typeof Worker === "function") ? inWorker(open) : null;
  return {
    scheme,
    supports: (boxSide) => boxSide === 2 || boxSide === 3 || boxSide === 4,
    async prove({ boxSide, givens, solution, wallet, signal }) {
      if (signal?.aborted) throw new AbortedError();
      const statement = { boxSide, givens, solution, wallet: addressBytes(wallet) };
      const proof = await (worker ? worker(statement, signal) : (await load())(statement));
      if (signal?.aborted) throw new AbortedError();
      return proof;
    },
  };
}
