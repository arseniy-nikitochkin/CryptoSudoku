/**
 * Proof schemes (spec 8 "Proof mode", 15.2, 15.5).
 *
 * The program's table has the built schemes, ids 1 to 4 (15.2). A scheme
 * that is not built has an id of the simulation's own, from 65,001, which the
 * program will not use; only the simulation offers it, marked as a preview.
 *
 * Figures (spec 8 "Figures"): what is measured, marked as measured and on
 * what (15.12, 15.14 to 15.16, `docs/compute.md`); otherwise the estimates of 15.4 and
 * 15.7, marked as estimates; where the spec gives none, the stub's
 * placeholder, marked as such. The stub provers' durations and proof sizes
 * drive the simulation's animation and are not figures of any scheme.
 */

import type { BoxSide } from "../sudoku/board.ts";

/** The three proof systems of 15.4, tried in that order. */
export type ProofSystem = "groth16" | "plonk" | "stark";

/** How a proof reaches the program: in the transaction that pays, or uploaded in chunks first (15.2). */
export type ProofDelivery = "inline" | "chunked";

/** Where an estimate comes from. */
export type FigureSource = "spec 15.4" | "spec 15.5" | "spec 15.7";

/** The unit of a figure. */
export type FigureUnit = "bytes" | "compute-units" | "transactions" | "seconds";

/** A measurement: one value, or one per board size, with what was measured and where. */
export interface MeasuredFigure {
  readonly known: true;
  readonly measured: true;
  readonly unit: FigureUnit;
  /** In the unit; seconds are given in milliseconds. By board size, only the sizes the scheme has. */
  readonly value: number | Readonly<Partial<Record<BoxSide, number>>>;
  /** What was measured and on what, in plain words, with its source. */
  readonly where: string;
  readonly note: string | null;
}

/** An estimate from the spec. */
export interface EstimatedFigure {
  readonly known: true;
  readonly measured: false;
  /** Null when the spec gives only an upper bound. */
  readonly min: number | null;
  /** Null when the spec gives only a lower bound. */
  readonly max: number | null;
  readonly unit: FigureUnit;
  /** "About", "under", "on the order of" in the spec. */
  readonly approximate: boolean;
  readonly source: FigureSource;
  readonly note: string | null;
}

/** The statement that the spec has no figure. */
export interface UnknownFigure {
  readonly known: false;
  readonly measured: false;
  readonly unit: FigureUnit;
  readonly note: string;
}

/** A figure of a scheme. */
export type Figure = MeasuredFigure | EstimatedFigure | UnknownFigure;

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

/** The scheme keys: the four built schemes, then the one of 15.4 that is not built. */
export type SchemeKey =
  "groth16-arkworks" | "groth16-gnark" | "groth16-circom" | "plonk-gnark" | "stark-plonky3";

/** The first id of the schemes only the simulation has (spec 8). */
export const SIMULATION_SCHEME_IDS_FROM = 65_001;

/** One proof scheme: a proof system and the toolchain that makes its proofs (15.2). */
export interface SchemeInfo {
  readonly key: SchemeKey;
  /** The `scheme` id: the program's (15.2), or the simulation's own from 65,001. */
  readonly id: number;
  /** True for a scheme in the program's table (15.2); false for a preview the simulation alone offers. */
  readonly built: boolean;
  readonly label: string;
  readonly system: ProofSystem;
  readonly toolchain: string;
  /** Step of 15.4 in which it is tried. */
  readonly step: 1 | 2 | 3;
  readonly delivery: ProofDelivery;
  /**
   * Board sizes it is offered for. A built scheme: the sizes its keys exist
   * for (15.2). A preview: every size, so that it can be tried on any board.
   */
  readonly boxSides: readonly BoxSide[];
  readonly setup: "per-circuit" | "universal" | "none";
  /** The keys come from a setup run by one party, who could forge proofs (15.6). */
  readonly onePartySetup: boolean;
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
): EstimatedFigure => ({ known: true, measured: false, min, max, unit, approximate, source, note });

const unknown = (unit: FigureUnit, note: string): UnknownFigure => ({
  known: false,
  measured: false,
  unit,
  note,
});

const measured = (
  value: MeasuredFigure["value"],
  unit: FigureUnit,
  where: string,
  note: string | null = null,
): MeasuredFigure => ({ known: true, measured: true, unit, value, where, note });

/** The value of a figure for a board size: a measurement's, else null, also for a size the scheme does not have. */
export function measuredFor(figure: Figure, boxSide: BoxSide): number | null {
  if (!figure.measured) return null;
  return typeof figure.value === "number" ? figure.value : (figure.value[boxSide] ?? null);
}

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

/** Every board size: a preview is offered on all of them. */
const ALL_SIZES: readonly BoxSide[] = [2, 3, 4];
/** Three points of BLS12-381, compressed (15.4, 15.11). */
const GROTH16_PROOF_MEASURED = measured(
  192,
  "bytes",
  "the size of every proof its prover makes: three compressed points (spec 15.11)",
);
/** `submit_proof_sol` on the devnet build, by board size (docs/compute.md, 2026-12-31). */
const SUBMIT_PROOF_SOL_UNITS: Readonly<Record<BoxSide, number>> = {
  2: 90_191,
  3: 100_437,
  4: 131_050,
};
/** The same instruction with a proof of scheme 4, for the two board sizes it has. */
const PLONK_SUBMIT_PROOF_SOL_UNITS = { 2: 382_487, 3: 409_138 } as const;

/** What a proof of scheme 4 costs above one of the Groth16 schemes, by board size; 0 for a size it does not have. */
export const PLONK_EXTRA_UNITS: Readonly<Record<BoxSide, number>> = {
  2: PLONK_SUBMIT_PROOF_SOL_UNITS[2] - SUBMIT_PROOF_SOL_UNITS[2],
  3: PLONK_SUBMIT_PROOF_SOL_UNITS[3] - SUBMIT_PROOF_SOL_UNITS[3],
  4: 0,
};
/** What creating a bounty of scheme 4 costs above another: the program reads the scheme's key (docs/compute.md). */
export const PLONK_CREATE_EXTRA_UNITS = 4_576;
/** The program's own verifier over the runtime's BLS12-381 syscalls (15.4, 15.11). */
const OWN_VERIFIER = "The program's own BLS12-381 verifier, over the runtime's syscalls, unaudited";
const ONE_TX = range(1, 1, "transactions", "spec 15.4", false);

/** Groth16's stub placeholders: 192 bytes, the length the program takes. */
const groth16Stub = (loadProverMs: number, proveMs: number): StubPlaceholders => ({
  placeholder: true,
  proofBytes: 192,
  loadProverMs,
  witnessMs: 300,
  proveMs,
  serialiseMs: 120,
  verifyComputeUnits: 95_000,
  verifyTransactions: 1,
  chunkBytes: 0,
});

/** Every scheme the app knows, built ones first, by id. */
export const SCHEMES: readonly SchemeInfo[] = [
  {
    key: "groth16-arkworks",
    id: 1,
    built: true,
    label: "Groth16 · arkworks",
    system: "groth16",
    toolchain: "arkworks 0.6.0 with ark-bls12-381",
    step: 1,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "per-circuit",
    onePartySetup: true,
    postQuantum: "no",
    devnetOnly: true,
    browserProver: "Our Rust prover compiled to WebAssembly",
    verifier: OWN_VERIFIER,
    figures: {
      proofSize: GROTH16_PROOF_MEASURED,
      verifyCompute: measured(
        SUBMIT_PROOF_SOL_UNITS,
        "compute-units",
        "the whole submit_proof_sol instruction, measured with Mollusk on the devnet build (docs/compute.md)",
      ),
      transactions: ONE_TX,
      browserProvingTime: measured(
        { 2: 90, 3: 800, 4: 4_600 },
        "seconds",
        "headless Chrome on one laptop, in one thread (spec 15.12)",
      ),
    },
    stub: groth16Stub(700, 1_600),
    notes: [
      "One prover serves both SDKs (15.5).",
      "Its keys come from a setup run by one person, so it is for devnet only (15.6).",
      "The verifier is ours and unaudited (15.4).",
    ],
  },
  {
    key: "groth16-gnark",
    id: 2,
    built: true,
    label: "Groth16 · gnark",
    system: "groth16",
    toolchain: "gnark 0.16.5",
    step: 1,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "per-circuit",
    onePartySetup: true,
    postQuantum: "no",
    devnetOnly: true,
    browserProver: "gnark's CPU prover compiled to WebAssembly with Go",
    verifier: `${OWN_VERIFIER}, the same as for arkworks`,
    figures: {
      proofSize: GROTH16_PROOF_MEASURED,
      verifyCompute: measured(
        { 2: 90_192, 3: 100_438, 4: 131_051 },
        "compute-units",
        "the whole submit_proof_sol instruction, measured with Mollusk on the devnet build (docs/compute.md)",
      ),
      transactions: ONE_TX,
      browserProvingTime: measured(
        { 2: 300, 3: 1_300, 4: 6_900 },
        "seconds",
        "Node 24 on one laptop, in one thread (spec 15.14)",
      ),
    },
    stub: groth16Stub(1_200, 2_000),
    notes: [
      "Only the TypeScript SDK has a prover for it (15.14).",
      "Its keys come from a setup run by one person, so it is for devnet only (15.6).",
    ],
  },
  {
    key: "groth16-circom",
    id: 3,
    built: true,
    label: "Groth16 · Circom",
    system: "groth16",
    toolchain: "Circom 2.2.3 with snarkjs 0.8.1",
    step: 1,
    delivery: "inline",
    boxSides: ALL_SIZES,
    setup: "per-circuit",
    onePartySetup: true,
    postQuantum: "no",
    devnetOnly: true,
    browserProver: "snarkjs",
    verifier: `${OWN_VERIFIER}, the same as for arkworks`,
    figures: {
      proofSize: GROTH16_PROOF_MEASURED,
      verifyCompute: measured(
        { 2: 90_190, 3: 100_436, 4: 131_049 },
        "compute-units",
        "the whole submit_proof_sol instruction, measured with Mollusk on the devnet build (docs/compute.md)",
      ),
      transactions: ONE_TX,
      browserProvingTime: measured(
        { 2: 150, 3: 800, 4: 4_200 },
        "seconds",
        "headless Chrome on one laptop, in one thread (spec 15.15)",
      ),
    },
    stub: groth16Stub(1_000, 2_200),
    notes: [
      "Only a browser or the TypeScript SDK can prove it (15.15).",
      "Its keys come from a setup run by one person, so it is for devnet only (15.6).",
    ],
  },
  {
    key: "plonk-gnark",
    id: 4,
    built: true,
    label: "PLONK · gnark",
    system: "plonk",
    toolchain: "gnark 0.16.5",
    step: 2,
    delivery: "inline",
    boxSides: [2, 3],
    setup: "universal",
    onePartySetup: false,
    postQuantum: "no",
    devnetOnly: true,
    browserProver: "gnark's CPU prover compiled to WebAssembly with Go",
    verifier: `${OWN_VERIFIER}, with its own scalar arithmetic (15.16)`,
    figures: {
      proofSize: measured(
        624,
        "bytes",
        "the size of every proof its prover makes: nine compressed points and six field elements (spec 15.16)",
      ),
      verifyCompute: measured(
        PLONK_SUBMIT_PROOF_SOL_UNITS,
        "compute-units",
        "the whole submit_proof_sol instruction, measured with Mollusk on the devnet build (docs/compute.md)",
      ),
      transactions: ONE_TX,
      browserProvingTime: measured(
        { 2: 1_300, 3: 6_600 },
        "seconds",
        "headless Chrome on one laptop, in one thread (spec 15.16)",
      ),
    },
    stub: {
      placeholder: true,
      proofBytes: 624,
      loadProverMs: 1_200,
      witnessMs: 400,
      proveMs: 4_000,
      serialiseMs: 150,
      verifyComputeUnits: 400_000,
      verifyTransactions: 1,
      chunkBytes: 0,
    },
    notes: [
      "Only a browser or the TypeScript SDK can prove it (15.16).",
      "Its keys come from Ethereum's public setup ceremony, which is safe if one of its many contributors was honest. That ceremony is too small for 16x16 boards.",
      "The verifier is ours and unaudited, so it is for devnet only (15.16).",
    ],
  },
  {
    key: "stark-plonky3",
    id: SIMULATION_SCHEME_IDS_FROM + 2,
    built: false,
    label: "STARK · Plonky3 (hiding)",
    system: "stark",
    toolchain: "Plonky3 in hiding mode",
    step: 3,
    delivery: "chunked",
    boxSides: ALL_SIZES,
    setup: "none",
    onePartySetup: false,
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
      "Not built: only the simulation offers it.",
      "A time-boxed experiment (15.4 step 3); the chunked path is designed only if it starts, so the preview only illustrates it.",
      "The stub's 24,000-byte proof is a placeholder chosen to keep the animation short.",
      "Chunks are needed for the proof's size, over 1,232 bytes. The preview also assumes its verification needs more than one transaction's 1.4 million compute units, so it verifies in steps.",
    ],
  },
];

/** The scheme with this id, or null for one the app does not know. */
export function schemeById(id: number): SchemeInfo | null {
  return SCHEMES.find((s) => s.id === id) ?? null;
}

/** The scheme with this key. */
export function schemeByKey(key: SchemeKey): SchemeInfo {
  const found = SCHEMES.find((s) => s.key === key);
  if (!found) throw new RangeError(`unknown scheme ${key}`);
  return found;
}

/** Whether a scheme is a preview: not built, offered by the simulation alone (spec 8). */
export function isPreviewScheme(id: number): boolean {
  return schemeById(id)?.built === false;
}

/** The schemes this app has a prover for on devnet (`devnet/provers.ts`). */
export const DEVNET_PROVER_SCHEMES: readonly number[] = [1, 2, 3, 4];

/**
 * Whether this app can prove for a scheme and board size: on the simulation
 * every scheme of its table has a stub prover; on devnet only the schemes with
 * a prover, for a board size the SDK has keys for (`sdkBoxSides`, from the
 * SDK's table; null when the SDK does not know the scheme).
 */
export function canProveHere(
  network: "simulation" | "devnet",
  scheme: number,
  boxSide: BoxSide,
  sdkBoxSides: readonly BoxSide[] | null = null,
): boolean {
  if (network === "simulation") return schemeById(scheme)?.boxSides.includes(boxSide) ?? false;
  return DEVNET_PROVER_SCHEMES.includes(scheme) && (sdkBoxSides?.includes(boxSide) ?? false);
}

/** Inputs of a stub prover's `prove`. */
export interface ProveInput {
  readonly givens: Uint8Array;
  readonly solution: Uint8Array;
  /** The solver's wallet address, bound into the proof (15.3). */
  readonly wallet: string;
}

/** Progress of a stub prover, for `step.progress` events. */
export type ProverStage = "load-prover" | "compute-witness" | "prove" | "serialise";

/** The simulation's stub prover of one scheme (spec 8): it waits and returns tagged random bytes. */
export interface SolutionProver {
  readonly scheme: number;
  readonly delivery: ProofDelivery;
  /** Always true: the simulation's provers are stubs. */
  readonly stub: true;
  supports(boxSide: BoxSide): boolean;
  prove(
    input: ProveInput,
    onProgress?: (stage: ProverStage, fraction: number) => void,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
}
