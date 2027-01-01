/**
 * The toy STARK's parameters, the lab's fixed seed and sample inputs, and the
 * labels for every simplification (spec 8, "Under the hood" and "Proof lab").
 * Nothing here is phase 2 code (spec 15), and none of it is a real
 * configuration: every size is far below what a real proof needs.
 */

import { GENERATOR, P, rootOfUnity } from "./field.ts";

/** Rows of the trace: one per cell of a 4x4 board, in reading order. */
export const TRACE_LENGTH = 16;

/** The low-degree extension is this many times larger than the trace. */
export const BLOWUP = 4;

/** Points of the low-degree extension. */
export const LDE_SIZE = TRACE_LENGTH * BLOWUP;

/** Shift of the extension's coset: 3 · ⟨g⟩, which misses the trace domain. */
export const LDE_SHIFT = GENERATOR;

/** Folding rounds: 64 → 32 → 16 → 8 → 4 points. */
export const FRI_ROUNDS = 4;

/** Points of the final layer. */
export const FINAL_LAYER_SIZE = LDE_SIZE >> FRI_ROUNDS;

/** Query positions drawn from the transcript. */
export const QUERY_COUNT = 4;

/** Leading zero bits the grinding hash must have. */
export const GRINDING_BITS = 8;

/** Bytes of salt in each Merkle leaf. */
export const SALT_BYTES = 4;

/** Chunks the quotient is split into, each of degree below the trace length. */
export const QUOTIENT_CHUNKS = 3;

/**
 * The fixed γ of the grand products. For a 4x4 board whose cells are range
 * checked to 1..4, `Π(γ − v) = (γ−1)(γ−2)(γ−3)(γ−4)` over four cells holds only
 * for a permutation of 1..4 at this γ; {@link permutationCheckIsExact} checks
 * all 35 multisets. A real STARK draws γ from the transcript after committing
 * the trace.
 */
export const PERMUTATION_GAMMA = 10;

/** Domain separator of the transcript's initial state. */
export const TRANSCRIPT_DOMAIN = "sudoku-bounty/lab/stark/v1";

/** The fixed seed of the hiding randomness (the salts). The page states it (spec 8, "Proof lab"). */
export const STARK_HIDING_SEED = "sudoku-bounty/lab/stark/hiding-seed/v1";

/** One line for the page about that seed. */
export const STARK_HIDING_SEED_LABEL = `Hiding randomness from the fixed seed "${STARK_HIDING_SEED}", so every run gives the same proof; a real prover draws it fresh and keeps it secret.`;

/** The toy parameters in one object, for drawing. */
export const STARK_PARAMS = {
  toy: true,
  prime: P,
  generator: GENERATOR,
  elementBytes: 2,
  traceLength: TRACE_LENGTH,
  traceGenerator: rootOfUnity(TRACE_LENGTH),
  blowup: BLOWUP,
  ldeSize: LDE_SIZE,
  ldeShift: LDE_SHIFT,
  ldeGenerator: rootOfUnity(LDE_SIZE),
  quotientChunks: QUOTIENT_CHUNKS,
  friRounds: FRI_ROUNDS,
  finalLayerSize: FINAL_LAYER_SIZE,
  queries: QUERY_COUNT,
  grindingBits: GRINDING_BITS,
  saltBytes: SALT_BYTES,
  permutationGamma: PERMUTATION_GAMMA,
  hash: "SHA-256",
  hidingSeed: STARK_HIDING_SEED,
} as const;

/** The parameters' type. */
export type StarkParams = typeof STARK_PARAMS;

/**
 * The sample board: a 4x4 puzzle with exactly one solution, one given in each
 * box. Cells in reading order, 0 for empty.
 */
export const STARK_SAMPLE: {
  readonly givens: Uint8Array;
  readonly solution: Uint8Array;
} = {
  // . 2 | . .
  // . . | 1 .
  // ----+----
  // . . | . 3
  // 4 . | . .
  givens: Uint8Array.from([0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 3, 4, 0, 0, 0]),
  // 1 2 | 3 4
  // 3 4 | 1 2
  // ----+----
  // 2 1 | 4 3
  // 4 3 | 2 1
  solution: Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]),
};

/** A sample wallet address: 32 fixed bytes, written in base58. A sample, never a key. */
export interface SampleWallet {
  readonly label: string;
  /** Base58. */
  readonly address: string;
  /** The same 32 bytes, as hex. */
  readonly hex: string;
  readonly sample: true;
}

/**
 * Two sample addresses for the copied-proof variation: bytes 0x01..0x20 and
 * 0x21..0x40. Patterns, not keys: nobody holds a secret for them.
 */
export const STARK_SAMPLE_WALLETS: readonly [SampleWallet, SampleWallet] = [
  {
    label: "Sample wallet A",
    address: "4wBqpZM9xaSheZzJSMawUKKwhdpChKbZ5eu5ky4Vigw",
    hex: "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
    sample: true,
  },
  {
    label: "Sample wallet B",
    address: "3ELeRTTg5W5hAYaEFznzFV1jknNFkjHqS8ytwvQEQP1Z",
    hex: "2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40",
    sample: true,
  },
];

/** A simplification of the toy, labelled for the page. */
export interface ToyNote {
  readonly key: string;
  /** A few words. */
  readonly label: string;
  /** One or two plain sentences. */
  readonly text: string;
}

/** Every simplification, in the order the stages meet them. */
export const STARK_TOY_NOTES: readonly ToyNote[] = [
  {
    key: "field",
    label: "Toy field of 257 elements",
    text: "The lab counts with the numbers 0 to 256 only (arithmetic modulo 257), so every value fits on screen. A real Plonky3 configuration uses a far larger field.",
  },
  {
    key: "sizes",
    label: "Toy sizes",
    text: "Toy sizes: 16 trace rows, blowup 4, 4 folding rounds, 4 queries and 8 grinding bits. A real proof uses far more queries and grinding. With so few, this toy proof could be forged.",
  },
  {
    key: "permutation",
    label: "Fixed γ in the grand products",
    text: `The lab checks a row, column or box by multiplying (γ − v) over its four cells, with γ fixed at ${PERMUTATION_GAMMA}. On a 4x4 board with every cell from 1 to 4, only the values 1, 2, 3 and 4 give the right product: all 35 possible sets of four values were checked. A real STARK draws γ from the transcript after committing the trace.`,
  },
  {
    key: "hash",
    label: "SHA-256 everywhere",
    text: "The lab hashes with SHA-256, in its Merkle trees and its transcript. A real Plonky3 configuration chooses its own hash.",
  },
  {
    key: "hiding",
    label: "Salted leaves only",
    text: "Each Merkle leaf gets a 4-byte salt from the fixed seed the page states. It stands in for the hiding mode's randomness. Real hiding mode draws fresh randomness and also adds it to the polynomials and to FRI. The toy does not, so the values it opens later are not hidden.",
  },
  {
    key: "challenges",
    label: "Challenges from a hash",
    text: "How the lab draws a challenge: the first 4 bytes of SHA-256 of the transcript state, modulo 257, which is biased by about 2⁻³². A draw that cannot be used, such as zero, a ζ inside either domain or a query position already drawn, is drawn again.",
  },
  {
    key: "wallet",
    label: "Wallet bound by the transcript",
    text: "The wallet is hashed into the transcript at its start, right after the givens, so every challenge depends on it. In a field this small, a copied proof passes the out-of-domain check by luck about once in 257. The grinding and query checks after it then fail with high probability.",
  },
  {
    key: "openings",
    label: "Full paths, both values",
    text: "The toy proof repeats itself: every query carries its own full Merkle paths and both values of every FRI pair, and the final layer is sent as its 4 values. Real proofs share path hashes, leave out what the verifier can work out, and send the final polynomial's coefficients.",
  },
  {
    key: "folding",
    label: "Folds in half",
    text: "The lab folds in half, four times. The program's proof folds by 8, by 8 and by 2, and carries one more Merkle tree, of a random polynomial that hides the others.",
  },
];
