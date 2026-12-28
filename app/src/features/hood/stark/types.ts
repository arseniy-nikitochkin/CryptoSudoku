/**
 * What the toy STARK exposes for drawing (spec 8, "Under the hood"): every
 * stage's values, in the order the stages run. Plain data: numbers are field
 * elements in 0..256 unless named otherwise, hashes and salts are hex.
 */

import type {
  CellPosition,
  ConstraintInfo,
  ConstraintKey,
  PublicColumn,
  TraceColumnKey,
} from "./air.ts";
import type { MerklePathView, MerkleTreeView } from "./merkle.ts";
import type { StarkParams, ToyNote } from "./params.ts";
import type { ProofAnatomy, ScaledProofAnatomy } from "./proof.ts";
import type { DeepTerm, OpeningPoint, OutOfDomainCheck } from "./protocol.ts";
import type { TranscriptEvent } from "./transcript.ts";

/** The lab's three variations (spec 8, "Proof lab"). */
export type StarkVariation = "valid" | "wrong-solution" | "copied-proof";

/** An evaluation domain, as drawn. */
export interface DomainView {
  readonly label: string;
  readonly size: number;
  readonly shift: number;
  readonly generator: number;
  readonly points: readonly number[];
}

/** A polynomial, as drawn: coefficients, degree and values. */
export interface PolyView {
  readonly key: string;
  readonly label: string;
  readonly symbol: string;
  /** Constant term first. */
  readonly coefficients: readonly number[];
  /** -1 for the zero polynomial. */
  readonly degree: number;
  /** The degree must be below this. */
  readonly degreeBound: number;
  /** Values on the trace domain, where they mean something; else null. */
  readonly onTrace: readonly number[] | null;
  /** Values on the extension's 64 points. */
  readonly onLde: readonly number[];
}

/** A 32-byte wallet address. */
export interface WalletView {
  /** Base58. */
  readonly address: string;
  readonly hex: string;
}

/** The statement of spec 15.3, as this run uses it. */
export interface StarkStatementView {
  /** Public: 16 cells in reading order, 0 where empty. */
  readonly givens: readonly number[];
  /** Public: the wallet the proof is made for. */
  readonly wallet: WalletView;
  /** Private: the board the prover uses. For the wrong-solution variation, the wrong one. */
  readonly solution: readonly number[];
  /** Wrong-solution only: the cells that differ from the correct solution passed in. */
  readonly changedCells: readonly number[];
  /** The wallet the verifier uses as public input: wallet B for the copied proof, else the same wallet. */
  readonly verifierWallet: WalletView;
}

/** A trace column, as drawn. */
export interface TraceColumnView {
  readonly key: TraceColumnKey;
  readonly label: string;
  readonly symbol: string;
  readonly values: readonly number[];
}

/** One trace row, as drawn. */
export interface TraceRowView {
  readonly index: number;
  readonly cell: CellPosition;
  /** 0 where the cell is not given. */
  readonly given: number;
  readonly values: Readonly<Record<TraceColumnKey, number>>;
  /** The constraints that apply on this row, in check order. */
  readonly constraints: readonly ConstraintKey[];
}

/** One constraint checked on one row. */
export interface TraceCheck {
  /** Position in the prover's check order. */
  readonly index: number;
  readonly row: number;
  readonly constraint: ConstraintKey;
  /** The rule's value: zero where it holds. */
  readonly residual: number;
  readonly ok: boolean;
}

/** The trace stage. */
export interface StarkTraceView {
  readonly columns: readonly TraceColumnView[];
  readonly rows: readonly TraceRowView[];
  readonly constraints: readonly ConstraintInfo[];
  /** Public columns the verifier derives from the givens: given values and selectors. */
  readonly publicColumns: readonly PublicColumn[];
  /** Every check the prover made, row by row and constraint by constraint, up to the first failure. */
  readonly checks: readonly TraceCheck[];
  /** Checks after the first failure, which the prover never reached. */
  readonly notReached: number;
  readonly firstFailure: TraceCheck | null;
  readonly permutation: {
    readonly gamma: number;
    /** T = (γ−1)(γ−2)(γ−3)(γ−4). */
    readonly target: number;
    /** True when only {1,2,3,4} has product T among the 35 multisets of 1..4. */
    readonly exact: boolean;
    readonly multisetsChecked: number;
  };
}

/** Why the prover made no proof. */
export interface StarkRefusal {
  readonly stage: "trace";
  readonly constraint: ConstraintInfo;
  readonly row: number;
  readonly cell: CellPosition;
  readonly check: TraceCheck;
  readonly message: string;
}

/** One extended row: the leaf of the trace commitment. */
export interface ExtendedRowView {
  readonly index: number;
  /** The extension point xᵢ = 3·gⁱ. */
  readonly x: number;
  readonly values: readonly number[];
  /** Hex: the hiding mode's stand-in randomness for this leaf. */
  readonly salt: string;
}

/** The low-degree extension stage. */
export interface StarkLdeView {
  readonly traceDomain: DomainView;
  readonly ldeDomain: DomainView;
  /** v, zRow, zColumn, zBox: interpolated on the trace domain, evaluated on the extension. */
  readonly columns: readonly PolyView[];
  /** The 64 extended rows with their salts, in leaf order. */
  readonly rows: readonly ExtendedRowView[];
  readonly salt: { readonly seed: string; readonly label: string; readonly bytesPerLeaf: number };
}

/** The constraint composition and quotient stage. */
export interface StarkQuotientView {
  readonly alpha: number;
  readonly coefficients: readonly {
    readonly constraint: ConstraintKey;
    readonly coefficient: number;
  }[];
  /** C(x) = Σ αʲ · selectorⱼ(x) · ruleⱼ(x); zero on the trace domain. */
  readonly composition: PolyView;
  /** x¹⁶ − 1 on the extension's points. */
  readonly vanishing: { readonly formula: string; readonly onLde: readonly number[] };
  /** Q(x) = C(x) / (x¹⁶ − 1). */
  readonly quotient: PolyView;
  /** C(x) mod (x¹⁶ − 1): all zero when every constraint holds. */
  readonly remainder: readonly number[];
  /** Q₀, Q₁, Q₂: Q(x) = Q₀(x) + x¹⁶·Q₁(x) + x³²·Q₂(x). */
  readonly chunks: readonly PolyView[];
  /** The 64 quotient rows with their salts, in leaf order. */
  readonly rows: readonly ExtendedRowView[];
  readonly tree: MerkleTreeView;
}

/** The out-of-domain stage. */
export interface StarkOutOfDomainView {
  readonly zeta: number;
  /** Values of ζ drawn and refused before it, with the reason. */
  readonly redraws: readonly { readonly value: number; readonly reason: string }[];
  readonly points: readonly OpeningPoint[];
  readonly check: OutOfDomainCheck;
}

/** FRI's first step: the openings combined into one polynomial (DEEP). */
export interface StarkDeepView {
  readonly lambda: number;
  readonly formula: string;
  readonly terms: readonly {
    readonly label: string;
    readonly point: number;
    readonly opened: number;
    readonly coefficient: number;
  }[];
  /** D(x), of degree below 16, on the extension. */
  readonly polynomial: PolyView;
}

/** One FRI round, as drawn. */
export interface FriRoundView {
  readonly index: number;
  readonly domain: DomainView;
  /** f on the round's domain, in domain order. */
  readonly values: readonly number[];
  readonly degree: number;
  readonly degreeBound: number;
  /** Leaf k holds (f(xₖ), f(−xₖ)) with −xₖ = xₖ₊ₙ/₂. */
  readonly tree: MerkleTreeView;
  /** The challenge this round is folded with. */
  readonly beta: number;
}

/** The FRI stage. */
export interface StarkFriView {
  readonly formula: string;
  readonly rounds: readonly FriRoundView[];
  readonly final: {
    readonly domain: DomainView;
    readonly values: readonly number[];
    readonly coefficients: readonly number[];
    readonly degree: number;
    /** The final polynomial's value: degree below 1, so a constant. */
    readonly constant: number;
  };
}

/** One grinding attempt. */
export interface GrindingAttempt {
  readonly nonce: number;
  /** Hex of the hash's first 4 bytes. */
  readonly hashPrefix: string;
  readonly zeroBits: number;
}

/** The grinding stage. */
export interface StarkGrindingView {
  readonly bits: number;
  /** Hex: the transcript state ground against. */
  readonly state: string;
  readonly nonce: number;
  readonly attempts: number;
  readonly tried: readonly GrindingAttempt[];
  /** Hex of the winning hash. */
  readonly hash: string;
}

/** One opened leaf, as drawn. */
export interface OpeningView {
  readonly leafIndex: number;
  readonly values: readonly number[];
  readonly salt: string;
  readonly path: MerklePathView;
}

/** One query's openings in one FRI round. */
export interface QueryRoundView extends OpeningView {
  readonly round: number;
  /** The query's point index in this round's domain. */
  readonly index: number;
  /** (xₖ, −xₖ) for the pair in the leaf. */
  readonly points: readonly [number, number];
  /** Whether the query's point is the first of the pair. */
  readonly first: boolean;
  /** The fold of the pair with this round's β: the value at index k of the next round. */
  readonly folded: number;
}

/** One query, as drawn. */
export interface QueryView {
  readonly query: number;
  readonly position: number;
  readonly x: number;
  readonly trace: OpeningView;
  readonly quotient: OpeningView;
  /** D(x) from the trace and quotient rows and the out-of-domain values. */
  readonly deep: { readonly value: number; readonly terms: readonly DeepTerm[] };
  readonly rounds: readonly QueryRoundView[];
  /** The query's index in the final layer, and the final value there. */
  readonly finalIndex: number;
  readonly finalValue: number;
}

/** The challenges, in transcript order. */
export interface StarkChallenges {
  readonly alpha: number;
  readonly zeta: number;
  readonly lambda: number;
  readonly betas: readonly number[];
  readonly queryPositions: readonly number[];
}

/** Every prover stage after the trace. */
export interface StarkProverView {
  readonly lde: StarkLdeView;
  readonly traceCommitment: MerkleTreeView;
  readonly quotient: StarkQuotientView;
  readonly outOfDomain: StarkOutOfDomainView;
  readonly deep: StarkDeepView;
  readonly fri: StarkFriView;
  readonly grinding: StarkGrindingView;
  readonly queries: readonly QueryView[];
  readonly transcript: readonly TranscriptEvent[];
  readonly challenges: StarkChallenges;
}

/** The proof stage. */
export interface StarkProofView {
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly anatomy: ProofAnatomy;
  /** The same parts scaled to the stub's placeholder proof, for the live run. */
  readonly stubAnatomy: ScaledProofAnatomy;
}

/** The chunked upload of the toy proof into the buffer (spec 8). */
export interface StarkUploadView {
  readonly chunkBytes: number;
  readonly chunks: readonly {
    readonly index: number;
    readonly offset: number;
    readonly length: number;
  }[];
}

/** What a verifier check looks at. */
export type StarkCheckKind =
  | "layout"
  | "out-of-domain"
  | "grinding"
  | "trace-path"
  | "quotient-path"
  | "fri-path"
  | "deep"
  | "fold"
  | "final-degree"
  | "final-value";

/** One verifier check with its outcome. */
export interface StarkCheck {
  /** Unique: "ood", "query-2-fri-1-path". */
  readonly id: string;
  readonly kind: StarkCheckKind;
  /** On-chain step, 1 to 8. */
  readonly step: number;
  readonly label: string;
  readonly detail: string;
  readonly pass: boolean;
  readonly query: number | null;
  readonly round: number | null;
  readonly expected: string | null;
  readonly actual: string | null;
}

/** One on-chain verification step (spec 8): placeholder compute, illustrative grouping. */
export interface StarkVerifyStep {
  readonly index: number;
  /** 1 to 8. */
  readonly number: number;
  /** From `verifyStepTopic`. */
  readonly title: string;
  /** What this toy groups into the step. */
  readonly summary: string;
  readonly checks: readonly StarkCheck[];
  /** "not-reached" after an earlier step failed: its transaction is never sent. */
  readonly outcome: "pass" | "fail" | "not-reached";
  readonly computeUnits: number;
  readonly computePlaceholder: true;
}

/** The verifier's recomputed values for one query, as drawn. */
export interface VerifierQueryView {
  readonly query: number;
  readonly position: number;
  readonly x: number;
  readonly deepValue: number;
  readonly rounds: readonly {
    readonly round: number;
    readonly index: number;
    readonly leafIndex: number;
    readonly pair: readonly [number, number];
    readonly folded: number;
  }[];
  readonly finalIndex: number;
}

/** The verifier's run. */
export interface StarkVerification {
  readonly accepted: boolean;
  readonly firstFailure: StarkCheck | null;
  readonly steps: readonly StarkVerifyStep[];
  readonly checks: readonly StarkCheck[];
  readonly publicInputs: { readonly givens: readonly number[]; readonly wallet: WalletView };
  readonly transcript: readonly TranscriptEvent[];
  /** Null when the proof did not parse. */
  readonly challenges: StarkChallenges | null;
  readonly outOfDomain: OutOfDomainCheck | null;
  readonly queries: readonly VerifierQueryView[];
  /** The step order and grouping are illustrative (spec 8). */
  readonly orderIllustrative: true;
}

/** Where the verifier's transcript first differs from the prover's. */
export interface TranscriptDivergence {
  readonly index: number;
  readonly label: string;
  readonly prover: TranscriptEvent;
  readonly verifier: TranscriptEvent;
  /** Each challenge as the prover drew it and as the verifier draws it. */
  readonly challenges: readonly {
    readonly symbol: string;
    readonly prover: number | null;
    readonly verifier: number | null;
  }[];
}

/** The outcome. */
export interface StarkVerdict {
  readonly outcome: "accepted" | "rejected" | "refused";
  readonly message: string;
  /** The failed verifier check, when rejected. */
  readonly check: StarkCheck | null;
}

/** The stages in drawing order (spec 8, "Under the hood", STARK). */
export type StarkStageKey =
  | "statement"
  | "trace"
  | "lde"
  | "trace-commitment"
  | "quotient"
  | "out-of-domain"
  | "deep"
  | "fri"
  | "grinding"
  | "queries"
  | "proof"
  | "upload"
  | "verify-1"
  | "verify-2"
  | "verify-3"
  | "verify-4"
  | "verify-5"
  | "verify-6"
  | "verify-7"
  | "verify-8"
  | "final-transaction"
  | "verdict";

/** One stage and how far the run got. */
export interface StarkStage {
  readonly key: StarkStageKey;
  readonly side: "statement" | "prover" | "proof" | "on-chain" | "verdict";
  readonly title: string;
  readonly status: "done" | "failed" | "not-reached";
  /** True where the lab draws the stage without computing it: the upload's transactions and the final transaction. */
  readonly drawnOnly: boolean;
}

/** Everything the STARK track draws for one run, ordered for drawing. */
export interface StarkRun {
  readonly variation: StarkVariation;
  readonly params: StarkParams;
  readonly toy: readonly ToyNote[];
  readonly hidingSeed: { readonly seed: string; readonly label: string };
  readonly statement: StarkStatementView;
  readonly trace: StarkTraceView;
  /** Set when the prover stopped at the trace. */
  readonly refusal: StarkRefusal | null;
  /** Null when the prover stopped at the trace. */
  readonly prover: StarkProverView | null;
  readonly proof: StarkProofView | null;
  readonly upload: StarkUploadView | null;
  readonly verification: StarkVerification | null;
  /** Copied proof only. */
  readonly divergence: TranscriptDivergence | null;
  readonly verdict: StarkVerdict;
  readonly timeline: readonly StarkStage[];
}
