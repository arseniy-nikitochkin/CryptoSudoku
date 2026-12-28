/**
 * Phase 2 proof schemes for the proof-mode preview (spec 8, 15).
 *
 * Provisional throughout: the scheme bits are a table in the app until M12
 * fixes them in the program (spec 8, 15.2). Every figure is an estimate read
 * from the spec, marked with its section and `measured: false`; where the
 * spec has none, such as proving time in a browser, it is `known: false`.
 * The stub provers' durations and proof sizes are placeholders for the
 * animation, marked `placeholder: true`, and are not figures of any scheme.
 */

import type { BoxSide } from "../sudoku/board.ts";

/** The three proof systems of 15.4, tried in that order. */
export type ProofSystem = "groth16" | "plonk" | "stark";

/** How a proof reaches the program (plan 2.5 `SolutionProver.delivery`). */
export type ProofDelivery = "inline" | "chunked";

/** Where a figure comes from. */
export type FigureSource = "spec 15.4" | "spec 15.5" | "spec 15.7";

/** The unit of a figure. */
export type FigureUnit = "bytes" | "compute-units" | "transactions" | "seconds";

/** An estimate from the spec, or the statement that the spec has none. Never a measurement. */
export type Figure =
  | {
      readonly known: true;
      /** Null when the spec gives only an upper bound. */
      readonly min: number | null;
      /** Null when the spec gives only a lower bound. */
      readonly max: number | null;
      readonly unit: FigureUnit;
      /** "About", "under", "on the order of" in the spec. */
      readonly approximate: boolean;
      readonly source: FigureSource;
      readonly measured: false;
      readonly note: string | null;
    }
  | {
      readonly known: false;
      readonly unit: FigureUnit;
      readonly measured: false;
      readonly note: string;
    };

/** Durations and sizes a stub prover uses for its animation. Not estimates: placeholders. */
export interface StubPlaceholders {
  readonly placeholder: true;
  readonly proofBytes: number;
  readonly loadProverMs: number;
  readonly witnessMs: number;
  readonly proveMs: number;
  readonly serialiseMs: number;
  /** Compute units the stub verifier reports in total. */
  readonly verifyComputeUnits: number;
  /**
   * Transactions the verification is spread over: 1 when inline, else the
   * total compute over {@link VERIFY_STEP_COMPUTE_LIMIT}, rounded up.
   */
  readonly verifyTransactions: number;
  /**
   * Chunked delivery only: proof bytes per upload transaction. Spec 15.7 says
   * about 1,000; 960 is the round size that fits 1,232 bytes next to the
   * compute-budget instructions (5.8).
   */
  readonly chunkBytes: number;
}

/** The scheme keys, one per row of 15.5 plus the STARK of 15.4. */
export type SchemeKey =
  | "groth16-arkworks"
  | "groth16-circom"
  | "groth16-noir-sunspot"
  | "groth16-gnark"
  | "plonk-circom"
  | "stark-plonky3";

/** One proof scheme: a proof system and the toolchain that makes its proofs (15.2). */
export interface SchemeInfo {
  readonly key: SchemeKey;
  /** Bit index in `Bounty.schemes`. Provisional until M12. */
  readonly id: number;
  /** `1 << id`. */
  readonly bit: number;
  readonly provisional: true;
  readonly label: string;
  readonly system: ProofSystem;
  readonly toolchain: string;
  /** Step of 15.4 in which it is tried. */
  readonly step: 1 | 2 | 3;
  readonly delivery: ProofDelivery;
  /**
   * Board sizes the preview offers it for: every size, so the preview can be
   * tried on any board. This is not the build order: spec 15.2 and plan 3.2
   * start each real scheme with the 4x4 board, and the program's own table
   * says which sizes a scheme supports.
   */
  readonly boxSides: readonly BoxSide[];
  readonly setup: "per-circuit" | "universal" | "none";
  readonly postQuantum: "no" | "believed";
  readonly devnetOnly: boolean;
  readonly browserProver: string;
  readonly verifier: string;
  readonly figures: {
    readonly proofSize: Figure;
    readonly verifyCompute: Figure;
    readonly transactions: Figure;
    readonly browserProvingTime: Figure;
  };
  readonly stub: StubPlaceholders;
  readonly notes: readonly string[];
}

const range = (
  min: number | null,
  max: number | null,
  unit: FigureUnit,
  source: FigureSource,
  approximate: boolean,
  note: string | null = null,
): Figure => ({ known: true, min, max, unit, approximate, source, measured: false, note });

const unknown = (unit: FigureUnit, note: string): Figure => ({
  known: false,
  unit,
  measured: false,
  note,
});

/**
 * The most compute one verification step of a chunked proof may use, which
 * leaves room for the rest of its transaction (spec 8).
 */
export const VERIFY_STEP_COMPUTE_LIMIT = 1_200_000;

/** Verification steps for a total compute: as few as keep each step within the limit. */
export function verifyStepsFor(totalComputeUnits: number): number {
  return Math.max(1, Math.ceil(totalComputeUnits / VERIFY_STEP_COMPUTE_LIMIT));
}

/** Placeholder total of the STARK stub's verifier: the target of Mosaic's FRI-STARK verifier (spec 8, 15.7). */
const STARK_VERIFY_COMPUTE = 9_400_000;

const NO_BROWSER_TIME = unknown(
  "seconds",
  "The spec gives no browser proving time; M11 measures it.",
);
/** Every board size: the preview offers each scheme on all of them (see `boxSides`). */
const ALL_SIZES: readonly BoxSide[] = [2, 3, 4];
const GROTH16_SIZE = range(128, 256, "bytes", "spec 15.4", false);
const GROTH16_COMPUTE = range(
  78_000,
  109_000,
  "compute-units",
  "spec 15.4",
  false,
  "groth16-solana",
);
const ONE_TX = range(1, 1, "transactions", "spec 15.4", false);

/** Every scheme the preview offers, by bit. Provisional (spec 8, 15.2). */
export const SCHEMES: readonly SchemeInfo[] = [
  {
    key: "groth16-arkworks",
    id: 0,
    bit: 1 << 0,
    provisional: true,
    label: "Groth16 · arkworks",
    system: "groth16",
    toolchain: "arkworks 0.6.0",
    step: 1,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "per-circuit",
    postQuantum: "no",
    devnetOnly: false,
    browserProver: "Our prover compiled to WebAssembly",
    verifier: "groth16-solana 0.3.1 inside the program",
    figures: {
      proofSize: GROTH16_SIZE,
      verifyCompute: GROTH16_COMPUTE,
      transactions: ONE_TX,
      browserProvingTime: NO_BROWSER_TIME,
    },
    stub: {
      placeholder: true,
      proofBytes: 256,
      loadProverMs: 700,
      witnessMs: 300,
      proveMs: 1_600,
      serialiseMs: 120,
      verifyComputeUnits: 95_000,
      verifyTransactions: 1,
      chunkBytes: 0,
    },
    notes: [
      "Proposed first (15.5): one prover serves both SDKs.",
      "Setup by one person on devnet; forgeable by them (15.6).",
    ],
  },
  {
    key: "groth16-circom",
    id: 1,
    bit: 1 << 1,
    provisional: true,
    label: "Groth16 · Circom",
    system: "groth16",
    toolchain: "Circom with snarkjs",
    step: 1,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "per-circuit",
    postQuantum: "no",
    devnetOnly: false,
    browserProver: "snarkjs",
    verifier: "groth16-solana, with built-in key and proof converters",
    figures: {
      proofSize: GROTH16_SIZE,
      verifyCompute: GROTH16_COMPUTE,
      transactions: ONE_TX,
      browserProvingTime: NO_BROWSER_TIME,
    },
    stub: {
      placeholder: true,
      proofBytes: 256,
      loadProverMs: 1_000,
      witnessMs: 400,
      proveMs: 2_200,
      serialiseMs: 120,
      verifyComputeUnits: 95_000,
      verifyTransactions: 1,
      chunkBytes: 0,
    },
    notes: ["The Rust SDK would need a second prover (15.5)."],
  },
  {
    key: "groth16-noir-sunspot",
    id: 2,
    bit: 1 << 2,
    provisional: true,
    label: "Groth16 · Noir with Sunspot",
    system: "groth16",
    toolchain: "Noir with Sunspot",
    step: 1,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "per-circuit",
    postQuantum: "no",
    devnetOnly: false,
    browserProver: "@reilabs/sunspot_js 2.1.0",
    verifier:
      "Sunspot's verifier, a separate program per circuit (15.2 rule on external verifiers)",
    figures: {
      proofSize: range(324, 388, "bytes", "spec 15.5", false),
      verifyCompute: unknown(
        "compute-units",
        "The spec gives no compute figure for Sunspot's verifier.",
      ),
      transactions: ONE_TX,
      browserProvingTime: NO_BROWSER_TIME,
    },
    stub: {
      placeholder: true,
      proofBytes: 388,
      loadProverMs: 1_100,
      witnessMs: 300,
      proveMs: 1_900,
      serialiseMs: 120,
      verifyComputeUnits: 120_000,
      verifyTransactions: 1,
      chunkBytes: 0,
    },
    notes: [
      "Needs a spec revision first: its own verifier program changes the submit accounts (15.2, plan 2.6).",
    ],
  },
  {
    key: "groth16-gnark",
    id: 3,
    bit: 1 << 3,
    provisional: true,
    label: "Groth16 · gnark",
    system: "groth16",
    toolchain: "gnark 0.16.5",
    step: 1,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "per-circuit",
    postQuantum: "no",
    devnetOnly: false,
    browserProver: "gnark's own WebAssembly build, experimental and unaudited",
    verifier: "groth16-solana, with a built-in key converter",
    figures: {
      proofSize: range(
        128,
        256,
        "bytes",
        "spec 15.4",
        false,
        "15.4's Groth16 range; the commitment extension adds to it, size not stated",
      ),
      verifyCompute: range(
        135_000,
        165_000,
        "compute-units",
        "spec 15.5",
        false,
        "with gnark's commitment extension",
      ),
      transactions: ONE_TX,
      browserProvingTime: NO_BROWSER_TIME,
    },
    stub: {
      placeholder: true,
      proofBytes: 256,
      loadProverMs: 1_200,
      witnessMs: 300,
      proveMs: 2_000,
      serialiseMs: 120,
      verifyComputeUnits: 150_000,
      verifyTransactions: 1,
      chunkBytes: 0,
    },
    notes: [
      "An extra public input from the commitment extension needs a spec revision first (15.2).",
    ],
  },
  {
    key: "plonk-circom",
    id: 4,
    bit: 1 << 4,
    provisional: true,
    label: "PLONK · Circom",
    system: "plonk",
    toolchain: "Circom with snarkjs",
    step: 2,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "universal",
    postQuantum: "no",
    devnetOnly: true,
    browserProver: "snarkjs",
    verifier: "mosaic-plonk, unaudited",
    figures: {
      proofSize: range(
        null,
        1_024,
        "bytes",
        "spec 15.4",
        true,
        "under 1 KB, estimated from the proof's layout",
      ),
      verifyCompute: range(968_000, 968_000, "compute-units", "spec 15.4", true, "about 968,000"),
      transactions: range(
        1,
        1,
        "transactions",
        "spec 15.4",
        false,
        "expected to fit one transaction, measured in M16",
      ),
      browserProvingTime: NO_BROWSER_TIME,
    },
    stub: {
      placeholder: true,
      proofBytes: 768,
      loadProverMs: 1_200,
      witnessMs: 400,
      proveMs: 4_000,
      serialiseMs: 150,
      verifyComputeUnits: 968_000,
      verifyTransactions: 1,
      chunkBytes: 0,
    },
    notes: [
      "Devnet only: the verifier is unaudited (15.4).",
      "Leaves about 400,000 compute units for the rest (15.8).",
    ],
  },
  {
    key: "stark-plonky3",
    id: 5,
    bit: 1 << 5,
    provisional: true,
    label: "STARK · Plonky3 (hiding)",
    system: "stark",
    toolchain: "Plonky3 in hiding mode",
    step: 3,
    delivery: "chunked",
    boxSides: ALL_SIZES,
    setup: "none",
    postQuantum: "believed",
    devnetOnly: true,
    browserProver: "Plonky3 compiled to WebAssembly (not built)",
    verifier: "None reusable: ours to write (15.7)",
    figures: {
      proofSize: range(
        1_000,
        100_000,
        "bytes",
        "spec 15.4",
        true,
        "kilobytes to about a hundred kilobytes; a 64-step Fibonacci proof is about 99 KB (15.7)",
      ),
      verifyCompute: range(
        STARK_VERIFY_COMPUTE,
        STARK_VERIFY_COMPUTE,
        "compute-units",
        "spec 15.7",
        true,
        "the target of Mosaic's unfinished FRI-STARK verifier, assumed for want of a measurement: neither a Plonky3 figure nor one for this statement. The two examples of 15.4 that verify in one transaction after their upload, 1.1 to 1.3 million, verify other statements",
      ),
      transactions: range(
        null,
        100,
        "transactions",
        "spec 15.7",
        true,
        "on the order of a hundred upload transactions for a 99 KB proof at about 1,000 bytes each",
      ),
      browserProvingTime: unknown(
        "seconds",
        "The spec gives none; ShorStop reports hiding adds 50 to 80 percent to proving time (15.7).",
      ),
    },
    stub: {
      placeholder: true,
      proofBytes: 24_000,
      loadProverMs: 900,
      witnessMs: 300,
      proveMs: 6_000,
      serialiseMs: 200,
      verifyComputeUnits: STARK_VERIFY_COMPUTE,
      verifyTransactions: verifyStepsFor(STARK_VERIFY_COMPUTE),
      chunkBytes: 960,
    },
    notes: [
      "A time-boxed experiment (15.4 step 3); the chunked path is designed only if it starts, so the preview only illustrates it.",
      "The stub's 24,000-byte proof is a placeholder chosen to keep the animation short.",
      "Chunks are needed for the proof's size, over 1,232 bytes. The preview also assumes its verification needs more than one transaction's 1.4 million compute units, so it verifies in steps.",
    ],
  },
];

/** The scheme with this bit index, or null. */
export function schemeById(id: number): SchemeInfo | null {
  return SCHEMES.find((s) => s.id === id) ?? null;
}

/** The scheme with this key. */
export function schemeByKey(key: SchemeKey): SchemeInfo {
  const found = SCHEMES.find((s) => s.key === key);
  if (!found) throw new RangeError(`unknown scheme ${key}`);
  return found;
}

/** The schemes whose bits are set in a `schemes` mask, by id. */
export function schemesInMask(mask: number): readonly SchemeInfo[] {
  return SCHEMES.filter((s) => (mask & s.bit) !== 0);
}

/** A `schemes` mask from scheme ids. */
export function maskOf(ids: readonly number[]): number {
  return ids.reduce((mask, id) => mask | (1 << id), 0);
}

/** Bits set in `mask` that no known scheme uses. */
export function unknownSchemeBits(mask: number): number {
  return SCHEMES.reduce((rest, s) => rest & ~s.bit, mask & 0xffff);
}

/** Inputs of `SolutionProver.prove` (plan 2.5). */
export interface ProveInput {
  readonly givens: Uint8Array;
  readonly solution: Uint8Array;
  /** The solver's wallet address, bound into the proof (15.3). */
  readonly wallet: string;
}

/** Progress of a prover, for `step.progress` events. */
export type ProverStage = "load-prover" | "compute-witness" | "prove" | "serialise";

/** One prover module per scheme (plan 2.5). Phase 1 has only stubs. */
export interface SolutionProver {
  readonly scheme: number;
  readonly delivery: ProofDelivery;
  /** True for the simulation's stubs, whose output is random bytes. */
  readonly stub: boolean;
  supports(boxSide: BoxSide): boolean;
  prove(
    input: ProveInput,
    onProgress?: (stage: ProverStage, fraction: number) => void,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
}
