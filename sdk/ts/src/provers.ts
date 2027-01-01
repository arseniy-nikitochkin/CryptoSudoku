/**
 * Proof schemes and provers (spec 7.5 "Provers", 15.2). The table holds the
 * schemes this SDK knows; a prover is registered by the caller and comes from
 * its own entry point, so an app that does not use it does not ship it.
 */

import type { Address } from "@solana/kit";
import type { BoxSide } from "./board.ts";
import { InvalidInputError } from "./errors.ts";

/** One scheme of the table (spec 7.5 "Creating", 15.2 "Scheme ids"). */
export interface ProofScheme {
  /** The id stored in `Bounty.scheme`, from 1 to 65,535. */
  readonly id: number;
  readonly name: string;
  /** The board sizes the scheme has keys for, by box side. */
  readonly boxSides: readonly BoxSide[];
  /**
   * True when the keys come from a setup run by one party (spec 15.6): whoever ran it could have
   * kept its secrets and forge proofs, so a bounty that accepts the scheme is not safe for real funds.
   */
  readonly onePartySetup: boolean;
  /**
   * True when a proof is too large for one transaction (spec 7.5 "Proofs that are uploaded"):
   * `solve` then writes it to an upload account first, in about 50 transactions.
   */
  readonly uploaded: boolean;
}

/** The scheme id of the STARK (spec 15.17). */
export const STARK_SCHEME = 5;

/** The schemes this SDK knows. Whether the deployed program accepts one is the program's answer. */
export const PROOF_SCHEMES: readonly ProofScheme[] = [
  {
    id: 1,
    name: "Groth16 over BLS12-381, arkworks",
    boxSides: [2, 3, 4],
    onePartySetup: true,
    uploaded: false,
  },
  {
    id: 2,
    name: "Groth16 over BLS12-381, gnark",
    boxSides: [2, 3, 4],
    onePartySetup: true,
    uploaded: false,
  },
  {
    id: 3,
    name: "Groth16 over BLS12-381, Circom",
    boxSides: [2, 3, 4],
    onePartySetup: true,
    uploaded: false,
  },
  {
    id: 4,
    name: "PLONK over BLS12-381, gnark",
    boxSides: [2, 3],
    onePartySetup: false,
    uploaded: false,
  },
  {
    id: STARK_SCHEME,
    name: "STARK with hashes only, Plonky3",
    boxSides: [2],
    onePartySetup: false,
    uploaded: true,
  },
];

/** The scheme with this id, or null when the table has none. */
export function proofScheme(id: number): ProofScheme | null {
  return PROOF_SCHEMES.find((scheme) => scheme.id === id) ?? null;
}

/** What a prover proves (spec 15.3): the givens and the wallet are public, the solution is not. */
export interface ProveInput {
  readonly boxSide: BoxSide;
  /** The givens, `n * n` cells in row-major order, `0` for empty. */
  readonly givens: Uint8Array;
  /** The solution, `n * n` cells from 1 to `n`. No reference is kept after the call. */
  readonly solution: Uint8Array;
  /** The wallet the proof is made for: only this wallet can be paid with it. */
  readonly wallet: Address;
  /** Ends the proof; the prover then rejects with `AbortedError`. */
  readonly signal?: AbortSignal;
}

/**
 * Turns a statement into the bytes of a proof for one scheme (spec 7.5 "Provers"). On an abort it
 * rejects with `AbortedError`; on any other failure (a module or key that did not load, a key
 * whose hash is not the one it carries, a failure while proving) with a plain `Error`, which
 * `solve` reports as `ProverError` with the original as its `cause`.
 */
export interface SolutionProver {
  /** The scheme id (spec 15.2). */
  readonly scheme: number;
  /** Whether it proves for this board size. */
  supports(boxSide: BoxSide): boolean;
  prove(input: ProveInput): Promise<Uint8Array>;
}

/**
 * Checks the provers given to the client.
 *
 * @throws InvalidInputError when one is not a prover.
 */
export function assertProvers(provers: unknown): readonly SolutionProver[] {
  if (provers === undefined) return [];
  if (!Array.isArray(provers)) {
    throw new InvalidInputError("provers", "provers must be an array of SolutionProver.");
  }
  provers.forEach((prover: Partial<SolutionProver> | null, index) => {
    if (
      prover === null ||
      typeof prover !== "object" ||
      typeof prover.scheme !== "number" ||
      typeof prover.supports !== "function" ||
      typeof prover.prove !== "function"
    ) {
      throw new InvalidInputError(
        "provers",
        `provers[${index}] is not a SolutionProver: it needs scheme, supports and prove.`,
      );
    }
  });
  return [...provers];
}

/** The first registered prover for this scheme and board size, or null. */
export function proverFor(
  provers: readonly SolutionProver[],
  scheme: number,
  boxSide: BoxSide,
): SolutionProver | null {
  return provers.find((prover) => prover.scheme === scheme && prover.supports(boxSide)) ?? null;
}
