/**
 * The typed event stream behind the chain visualisation and the narrator
 * (spec 8 "Showing what happens on-chain"). Events carry facts only; the UI
 * writes the sentences.
 *
 * Order within one operation:
 *
 * 1. `operation.started`
 * 2. local steps: `step.started`, `step.progress`*, `step.finished`
 * 3. per transaction: `tx.built`, `tx.awaiting-signature`, `tx.signed`, then
 *    `tx.sent` once the RPC's preflight simulation accepts it. A preflight
 *    refusal gives the preflight's `check` events (run "preflight") and
 *    `tx.failed` with `landed: false`: nothing was paid. Once landed: the fee
 *    `balance` event, then for each instruction in order its `check` events
 *    (run "execution") followed by its `balance` and `account` events, then
 *    `tx.processed`. A transaction that fails on landing gives the fee, the
 *    `check` events up to the failing one, and `tx.failed` with `landed: true`;
 *    its effects were rolled back and are not reported. After processing,
 *    `tx.confirmed`, and later `tx.finalized`, which may arrive after
 *    `operation.finished`. A dropped transaction gives `tx.expired`, then
 *    `tx.awaiting-signature`, `tx.signed` and `tx.resent` with the raised fee,
 *    and continues as after `tx.sent`.
 * 4. proof mode: the prover's steps, `proof.generated`, then on the
 *    simulation's chunked STARK preview `chunk` and `verify.step` events
 *    around their transactions (spec 8).
 * 5. `operation.finished`
 *
 * Shape for a future adapter: the SDK's send-and-confirm progress reports
 * (spec 7.2 "Progress") give the signature, each stage with its slot, each
 * resend with its new fee, and a failure's error. They map one to one onto
 * `tx.signed`, `tx.sent`, `tx.processed`, `tx.confirmed`, `tx.finalized`,
 * `tx.resent` and `tx.failed`. On a real network checks come from the
 * result: `inferred-pass` for every check of a landed transaction, and
 * `inferred-fail` for the checks the error maps to (`checksForError`).
 *
 * What an adapter emits. Each event type's doc says the same.
 * - Required: `operation.started` and `operation.finished` (screens refetch
 *   on the latter); per transaction `tx.signed`, `tx.sent`, `tx.processed`,
 *   `tx.confirmed`, `tx.finalized`, `tx.resent` on each resend and
 *   `tx.failed`, from the progress reports; `check` events, inferred from the
 *   result (spec 8).
 * - Optional: `tx.built` and `tx.awaiting-signature`, when the adapter knows
 *   the transaction before the SDK sends it; `tx.expired`, since the SDK
 *   reports a resend rather than each expiry; `step.*` for local work;
 *   `balance` and `account`, which a real network gives only by comparing
 *   accounts before and after.
 * - Simulation only: `clock.moved`, and the STARK preview's `chunk` and
 *   `verify.step`. `proof.generated` comes from both: the stub's bytes, or a
 *   real proof's size and proving time from the SDK's progress reports.
 * Other actors' transactions produce no event on a real network: the adapter
 * reports them through `ChainGateway.subscribeChanges`.
 */

import type { Address } from "@solana/kit";
import type { BoxSide, Unit } from "../sudoku/board.ts";
import type { ChainErrorDetail } from "./errors.ts";
import type { CheckKind, ErrorName, ExternalInstructionName, InstructionName } from "./program.ts";
import type { AssetRef } from "./types.ts";

// ---------------------------------------------------------------- envelope

/** Fields every event carries. */
export interface EventBase {
  /** Increases by one per event of one gateway. */
  readonly seq: number;
  /** Local `Date.now()` when emitted. */
  readonly at: number;
  /** The chain's processed slot when emitted. */
  readonly slot: number;
  /** The chain's unix time when emitted, in seconds. */
  readonly unixTimestamp: number;
  /** The operation this event belongs to. */
  readonly operationId: string;
  /** True for every event of the simulation. */
  readonly simulated: boolean;
}

// ---------------------------------------------------------------- operations

/** A user action, or a simulated actor's, or a tester's control. */
export type OperationKind =
  | "create-bounty"
  | "commit"
  | "reveal"
  | "reveal-and-claim"
  | "claim"
  | "close-bounty"
  | "close-submission"
  | "prove-and-submit"
  | "airdrop"
  | "mint-test-tokens"
  | "move-clock"
  | "reset";

/** Who started an operation. */
export interface OperationActor {
  readonly address: Address | null;
  /** "user": the person at this browser. The others are the simulation's own actors. */
  readonly role: "user" | "simulated-creator" | "simulated-solver" | "tester";
  readonly signerKind: "demo" | "wallet" | "simulated" | null;
  readonly name: string | null;
}

/** Named values for the narrator: amounts as bigint, times in unix seconds. */
export type EventParams = Readonly<Record<string, string | number | boolean | bigint | null>>;

/** Describes an operation. */
export interface OperationInfo {
  readonly id: string;
  readonly kind: OperationKind;
  readonly actor: OperationActor;
  readonly bounty: Address | null;
  /** The bounty's proof scheme id, for "prove-and-submit" (15.2). */
  readonly scheme: number | null;
  /** Inputs, e.g. `boxSide`, `maxWinners`, `prizePerWinner`, `seconds`. */
  readonly params: EventParams;
}

/** Adapter: required. */
export interface OperationStarted extends EventBase {
  readonly type: "operation.started";
  readonly operation: OperationInfo;
}

/** Adapter: required; screens refetch on it. */
export interface OperationFinished extends EventBase {
  readonly type: "operation.finished";
  readonly kind: OperationKind;
  /** "unknown": signed, and not known whether it landed (`outcome-unknown`). Simulation: never. */
  readonly outcome: "succeeded" | "failed" | "cancelled" | "unknown";
  readonly error: ChainErrorDetail | null;
  /** Results, e.g. `seq`, `prize`, `refunded`, `closed`. */
  readonly result: EventParams | null;
}

// ---------------------------------------------------------------- local steps

/** Work done in the browser before or between transactions. */
export type StepKind =
  | "read-accounts"
  | "validate-board"
  | "validate-solution"
  | "check-schedule"
  | "check-mint"
  | "check-phase"
  | "derive-addresses"
  | "compute-commitment"
  /** The guard on committing again (spec 8): finishes with `earlier` "none", "same" or "replaced". */
  | "check-earlier-commit"
  | "store-solution"
  | "load-solution"
  | "delete-solution"
  | "wait-for-finalized-clock"
  | "load-prover"
  | "compute-witness"
  | "prove"
  | "serialise"
  | "upload-proof"
  | "verify-proof";

/** Adapter: optional, like every `step.*` event. */
export interface StepStarted extends EventBase {
  readonly type: "step.started";
  /** Unique per step instance. */
  readonly stepId: string;
  readonly step: StepKind;
  /**
   * Step inputs. Keys used: `scheme`, `bytes`, `until` and `finalizedUnixTimestamp`
   * (wait-for-finalized-clock), `chunks`, `steps`.
   */
  readonly detail: EventParams;
  /**
   * True when the step's duration is a placeholder, not a measurement: a
   * stub's wait on the simulation, or on devnet the share of the measured
   * proving time a prover stage is drawn with (spec 8 "Under the hood").
   */
  readonly placeholder: boolean;
}

export interface StepProgress extends EventBase {
  readonly type: "step.progress";
  readonly stepId: string;
  readonly step: StepKind;
  /** From 0 to 1. This is the proof progress for load-prover, compute-witness, prove and serialise. */
  readonly fraction: number;
}

export interface StepFinished extends EventBase {
  readonly type: "step.finished";
  readonly stepId: string;
  readonly step: StepKind;
  readonly ok: boolean;
  /**
   * Step results. Keys used: `commitment` (hex), `storage` ("local-storage" or
   * "memory"), `created` and `alreadyCommitted` (store-solution), `earlier`
   * (check-earlier-commit), `bounty`, `submission`, `vault`, `bytes`, `error`
   * (a 5.7 name, or a `ChainErrorDetail` kind).
   */
  readonly detail: EventParams;
  readonly durationMs: number;
}

// ---------------------------------------------------------------- transactions

/** What a transaction is for. */
export type TxLabel =
  | "create-bounty"
  | "commit"
  | "reveal"
  | "reveal-and-claim"
  | "claim"
  | "close-bounty"
  | "close-submission"
  | "create-token-account"
  | "submit-proof"
  | "open-proof-buffer"
  | "write-proof-chunk"
  | "verify-proof-step"
  | "submit-buffered-proof"
  | "close-winner-record"
  | "airdrop"
  | "mint-test-tokens";

/** The program an instruction belongs to. */
export type ProgramLabel =
  "sudoku-bounty" | "compute-budget" | "system" | "associated-token" | "spl-token" | "token-2022";

/** One instruction of a transaction, for the "built" view. */
export interface InstructionSummary {
  readonly program: ProgramLabel;
  /** An `InstructionName` for this program, else the other program's instruction name. */
  readonly name: InstructionName | ExternalInstructionName;
  readonly dataBytes: number;
  readonly accounts: number;
  readonly provisional: boolean;
}

/** Adapter: optional. */
export interface TxBuilt extends EventBase {
  readonly type: "tx.built";
  readonly txId: string;
  readonly label: TxLabel;
  readonly attempt: number;
  readonly instructions: readonly InstructionSummary[];
  readonly accountCount: number;
  readonly signatureCount: number;
  /** Serialized size; the limit is `maxSizeBytes` (5.8). */
  readonly sizeBytes: number;
  readonly maxSizeBytes: number;
  readonly computeUnitLimit: number;
  readonly priorityFeeMicroLamports: number;
  /** Base fee plus priority fee. */
  readonly feeLamports: bigint;
  readonly feePayer: Address;
  /** Last slot at which the blockhash is valid; null on a real network, which gives a block height. */
  readonly lastValidSlot: number | null;
}

/** Adapter: optional. */
export interface TxAwaitingSignature extends EventBase {
  readonly type: "tx.awaiting-signature";
  readonly txId: string;
  readonly attempt: number;
  readonly signer: Address;
  /** "simulated": a simulated actor; "wallet": the simulation does not ask the wallet (spec 8). */
  readonly signerKind: "demo" | "wallet" | "simulated";
}

/** Adapter: required (progress report "signed"). */
export interface TxSigned extends EventBase {
  readonly type: "tx.signed";
  readonly txId: string;
  readonly attempt: number;
  readonly signature: string;
}

/** Adapter: required (progress report "sent"). */
export interface TxSent extends EventBase {
  readonly type: "tx.sent";
  readonly txId: string;
  readonly attempt: number;
  readonly signature: string;
  /** "passed": the RPC's preflight simulation accepted it. "skipped": sent unchecked. "unknown": the node did not say. */
  readonly preflight: "passed" | "skipped" | "unknown";
}

/** Adapter: required (progress report "processed"). */
export interface TxProcessed extends EventBase {
  readonly type: "tx.processed";
  readonly txId: string;
  readonly signature: string;
  /** Slot it landed in. */
  readonly landedSlot: number;
  /** Null when the network does not report it. */
  readonly computeUnits: number | null;
  readonly feeLamports: bigint;
}

/** Adapter: required (progress report "confirmed"). */
export interface TxConfirmed extends EventBase {
  readonly type: "tx.confirmed";
  readonly txId: string;
  readonly signature: string;
  readonly landedSlot: number;
}

/** Adapter: required (progress report "finalized"). */
export interface TxFinalized extends EventBase {
  readonly type: "tx.finalized";
  readonly txId: string;
  readonly signature: string;
  readonly landedSlot: number;
}

/** Adapter: optional; the SDK reports the resend, not each expiry. */
export interface TxExpired extends EventBase {
  readonly type: "tx.expired";
  readonly txId: string;
  readonly attempt: number;
  readonly signature: string;
  /** Null on a real network, which gives a block height, not a slot. */
  readonly lastValidSlot: number | null;
}

/** Adapter: required on each resend (progress report). */
export interface TxResent extends EventBase {
  readonly type: "tx.resent";
  readonly txId: string;
  /** The new attempt number, from 2. */
  readonly attempt: number;
  readonly signature: string;
  /** The raised priority fee (spec 7.2 "Landing transactions"). */
  readonly priorityFeeMicroLamports: number;
  readonly feeLamports: bigint;
  /** Null on a real network, which gives a block height, not a slot. */
  readonly lastValidSlot: number | null;
  readonly reason: "expired";
}

/** Adapter: required (progress report of a failure). */
export interface TxFailed extends EventBase {
  readonly type: "tx.failed";
  readonly txId: string;
  readonly signature: string | null;
  /** Slot it landed in, when it landed. */
  readonly landedSlot: number | null;
  /** False when it was refused before landing: no fee was paid. */
  readonly landed: boolean;
  readonly stage: "build" | "signature" | "preflight" | "execution" | "expiry";
  readonly error: ChainErrorDetail;
  readonly computeUnits: number | null;
  readonly feeLamports: bigint;
}

// ---------------------------------------------------------------- checks, balances, accounts

/**
 * How a check came out.
 * - pass, fail: evaluated by the simulation.
 * - skipped: does not apply here (its `when` is false).
 * - not-simulated: an account check the simulation does not evaluate (spec 8).
 * - inferred-pass, inferred-fail: a real network's result, inferred from success or from the error.
 */
export type CheckStatus =
  "pass" | "fail" | "skipped" | "not-simulated" | "inferred-pass" | "inferred-fail";

/**
 * Where a board check failed (spec 5.5), as `sudoku/rules.ts` reports it, so
 * a view can point at the cell and the unit: the givens check of
 * `create_bounty_*` and the solution check of `reveal`.
 */
export interface BoardCheckDetail {
  readonly kind: "board";
  readonly boxSide: BoxSide;
  /** What broke the rule. */
  readonly reason: "repeat" | "given-mismatch" | "empty" | "out-of-range" | "length";
  /** The cell where the check stopped, row-major from 0; null for a length failure. */
  readonly cell: number | null;
  /** For a repeat: the earlier cell in the same unit holding the same value. */
  readonly firstCell: number | null;
  /** The value found at `cell`. */
  readonly value: number | null;
  /** For a given-mismatch: the given the solution had to keep. */
  readonly given: number | null;
  /** For a repeat: the row, column or box where the value repeats. */
  readonly unit: Unit | null;
}

/** Extra facts about a failing check. */
export type CheckDetail = BoardCheckDetail;

/**
 * One check of one instruction (`program.ts` catalogue). Checks after a
 * failing one are not reported. Adapter: required, inferred from the result.
 */
export interface CheckEvaluated extends EventBase {
  readonly type: "check";
  readonly txId: string;
  /** "preflight": the RPC's simulation before sending; "execution": in the landed transaction. */
  readonly run: "preflight" | "execution";
  readonly instructionIndex: number;
  readonly instruction: InstructionName;
  readonly checkId: string;
  readonly kind: CheckKind;
  readonly status: CheckStatus;
  /** The error raised, for a failing check. */
  readonly error: ErrorName | null;
  /** Where a failing board check failed, when the check knows it. */
  readonly detail?: CheckDetail;
}

/** Why money moved (spec 5.3 effects, 5.6). */
export type BalanceReason =
  | "deposit"
  | "prize"
  | "refund"
  | "rent-deposit"
  | "rent-return"
  | "vault-sweep"
  | "fee"
  | "airdrop"
  | "mint";

/** The role of an address in a movement of money. */
export type PartyRole =
  | "creator"
  | "solver"
  | "payer"
  | "bounty"
  | "vault"
  | "submission"
  | "winner-record"
  | "proof-buffer"
  | "token-account"
  | "network"
  | "faucet";

/** One side of a movement. */
export interface Party {
  readonly address: Address;
  readonly role: PartyRole;
}

/**
 * Money moved from one party to another; `from` or `to` is null when minted
 * or burned (fees). Adapter: optional.
 */
export interface BalanceChanged extends EventBase {
  readonly type: "balance";
  readonly txId: string;
  readonly reason: BalanceReason;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly decimals: number;
  readonly from: Party | null;
  readonly to: Party | null;
}

/** The accounts the visualisation draws. */
export type AccountKind =
  "bounty" | "submission" | "vault" | "token-account" | "winner-record" | "proof-buffer";

/** Adapter: optional. */
export interface AccountChanged extends EventBase {
  readonly type: "account";
  readonly txId: string;
  readonly address: Address;
  readonly account: AccountKind;
  readonly change: "created" | "written" | "closed";
  /** Fields written, by their spec 5.1 names. */
  readonly fields: readonly string[];
  readonly provisional: boolean;
}

// ---------------------------------------------------------------- proof mode

/**
 * A proof is there: on devnet a real proof made in this browser, on the
 * simulation a stub's tagged random bytes, which prove nothing (spec 8). It
 * carries the proof's size, never its bytes.
 */
export interface ProofGenerated extends EventBase {
  readonly type: "proof.generated";
  readonly scheme: number;
  readonly bytes: number;
  /** True for a stub's bytes (the simulation). */
  readonly stub: boolean;
  /** How long proving took, in milliseconds, when the prover reported it. */
  readonly provingMs: number | null;
  readonly delivery: "inline" | "chunked";
  readonly chunks: number;
}

/** One chunk of a chunked proof upload: the simulation's STARK preview (spec 8, 15.7). */
export interface ChunkProgress extends EventBase {
  readonly type: "chunk";
  readonly txId: string | null;
  readonly buffer: Address;
  readonly index: number;
  readonly total: number;
  readonly offset: number;
  readonly bytes: number;
  readonly stage: "queued" | "sending" | "written" | "confirmed" | "failed";
  readonly provisional: true;
}

/** One transaction of a multi-transaction verification: the simulation's STARK preview (spec 8, 15.4). */
export interface VerifyStepProgress extends EventBase {
  readonly type: "verify.step";
  readonly txId: string | null;
  readonly buffer: Address;
  readonly index: number;
  readonly total: number;
  readonly computeUnits: number;
  readonly stage: "sending" | "passed" | "confirmed" | "failed";
  readonly provisional: true;
}

// ---------------------------------------------------------------- clock

/** The simulation's clock was moved forward by a tester (never backward). Simulation only. */
export interface ClockMoved extends EventBase {
  readonly type: "clock.moved";
  readonly from: { readonly slot: number; readonly unixTimestamp: number };
  readonly to: { readonly slot: number; readonly unixTimestamp: number };
  readonly reason: "advance" | "jump";
}

// ---------------------------------------------------------------- the union

/** Every event a gateway emits. */
export type ChainEvent =
  | OperationStarted
  | OperationFinished
  | StepStarted
  | StepProgress
  | StepFinished
  | TxBuilt
  | TxAwaitingSignature
  | TxSigned
  | TxSent
  | TxProcessed
  | TxConfirmed
  | TxFinalized
  | TxExpired
  | TxResent
  | TxFailed
  | CheckEvaluated
  | BalanceChanged
  | AccountChanged
  | ProofGenerated
  | ChunkProgress
  | VerifyStepProgress
  | ClockMoved;

/** The `type` of any event. */
export type ChainEventType = ChainEvent["type"];

/** `Omit` that keeps a union a union. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event before the envelope is filled in. */
export type ChainEventInput = DistributiveOmit<ChainEvent, keyof EventBase> & {
  readonly operationId: string;
};

// ---------------------------------------------------------------- emitter

/** Removes a listener. */
export type Unsubscribe = () => void;

/** A tiny synchronous emitter. A throwing listener is reported to the console and does not stop the others. */
export interface Emitter<E> {
  emit(event: E): void;
  subscribe(listener: (event: E) => void): Unsubscribe;
  readonly listenerCount: number;
}

/** A new emitter. */
export function createEmitter<E>(): Emitter<E> {
  const listeners = new Set<(event: E) => void>();
  return {
    emit(event) {
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (error) {
          console.error("chain event listener failed", error);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

/** The last `capacity` events, for views that mount after an operation started. */
export class EventLog<E> {
  private readonly items: E[] = [];
  private readonly capacity: number;

  constructor(capacity = 2_000) {
    this.capacity = capacity;
  }

  push(event: E): void {
    this.items.push(event);
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity);
  }

  /** Oldest first; optionally only those matching `filter`. */
  list(filter?: (event: E) => boolean): readonly E[] {
    return filter ? this.items.filter(filter) : [...this.items];
  }

  clear(): void {
    this.items.length = 0;
  }
}
