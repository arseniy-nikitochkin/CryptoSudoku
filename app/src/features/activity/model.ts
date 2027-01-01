/**
 * The activity model: a pure fold of `ChainEvent`s (chain/events.ts) into
 * operations, their transactions, each transaction's stages, checks, money
 * movements and account changes, and the proof pipeline of the proof-mode
 * page (spec 8 "Showing what happens on-chain").
 *
 * - No DOM, no timers, no clock reads: the state is a function of the events.
 * - Immutable with structural sharing: an event replaces only the objects on
 *   its path (state, operation, transaction), so a view of an untouched
 *   transaction keeps its props and is not rendered again.
 * - Tolerant of a partial history. A view may start from the 2,000-event ring
 *   buffer of `recentEvents()`, whose oldest operation has lost its first
 *   events; any event creates what it refers to, marked `partial`.
 * - `tx.finalized` may arrive after `operation.finished`; it is applied to the
 *   transaction whatever the operation's status.
 * - Events already applied (by `seq`) are ignored, so a replayed buffer and a
 *   live subscription can overlap.
 */

import type { Address } from "@solana/kit";
import type {
  AccountChanged,
  BalanceChanged,
  ChainErrorDetail,
  ChainEvent,
  CheckDetail,
  CheckKind,
  CheckStatus,
  ErrorName,
  EventParams,
  ExternalInstructionName,
  InstructionName,
  InstructionSummary,
  OperationInfo,
  OperationKind,
  ProgramLabel,
  StepKind,
  TxFailed,
  TxLabel,
} from "../../chain/index.ts";

// ---------------------------------------------------------------- stages

/** The stages a transaction moves through, in order (spec 7.2 "Progress", 8). */
export type TxStageName =
  "built" | "awaiting-signature" | "signed" | "sent" | "processed" | "confirmed" | "finalized";

/** Every stage, in order. */
export const TX_STAGES: readonly TxStageName[] = [
  "built",
  "awaiting-signature",
  "signed",
  "sent",
  "processed",
  "confirmed",
  "finalized",
];

/** When a stage was reached. */
export interface StageMark {
  readonly seq: number;
  /** Local `Date.now()`. */
  readonly at: number;
  /** The chain's processed slot at the time, or the landing slot for processed and later. */
  readonly slot: number;
  readonly unixTimestamp: number;
}

// ---------------------------------------------------------------- transactions

/** One signing and sending of a transaction. A resend is a new attempt (spec 7.2 "Landing transactions"). */
export interface AttemptView {
  readonly attempt: number;
  readonly signature: string | null;
  readonly priorityFeeMicroLamports: number;
  readonly feeLamports: bigint;
  /** Last slot at which this attempt's blockhash is valid; null on a real network, which gives a block height. */
  readonly lastValidSlot: number | null;
  readonly awaiting: StageMark | null;
  readonly signed: StageMark | null;
  /** Sent, or resent for attempts after the first. */
  readonly sent: StageMark | null;
  readonly expired: StageMark | null;
  /** "unknown": the node did not say (devnet). */
  readonly preflight: "passed" | "skipped" | "unknown" | null;
}

/** One check as reported, in the order the program makes them (`program.ts` catalogue). */
export interface CheckView {
  readonly seq: number;
  readonly run: "preflight" | "execution";
  readonly instructionIndex: number;
  readonly instruction: InstructionName;
  readonly checkId: string;
  readonly kind: CheckKind;
  readonly status: CheckStatus;
  readonly error: ErrorName | null;
  readonly detail: CheckDetail | null;
}

/** One instruction of a transaction, as built. */
export interface InstructionView {
  readonly index: number;
  readonly program: ProgramLabel;
  readonly name: InstructionName | ExternalInstructionName;
  readonly dataBytes: number;
  readonly accounts: number;
}

/** Money that moved, as reported (spec 5.3 effects). */
export interface BalanceView {
  readonly seq: number;
  readonly reason: BalanceChanged["reason"];
  readonly asset: BalanceChanged["asset"];
  readonly amount: bigint;
  readonly decimals: number;
  readonly from: BalanceChanged["from"];
  readonly to: BalanceChanged["to"];
}

/** An account created, written or closed. */
export interface AccountChangeView {
  readonly seq: number;
  readonly address: Address;
  readonly account: AccountChanged["account"];
  readonly change: AccountChanged["change"];
  readonly fields: readonly string[];
}

/** How a transaction ended. */
export interface TxFailureView {
  readonly seq: number;
  readonly stage: TxFailed["stage"];
  readonly landed: boolean;
  readonly landedSlot: number | null;
  readonly error: ChainErrorDetail;
  readonly computeUnits: number | null;
  readonly feeLamports: bigint;
  readonly slot: number;
}

/** A transaction and everything reported about it. */
export interface TxView {
  readonly id: string;
  readonly operationId: string;
  /** Null when `tx.built` is no longer in the history. */
  readonly label: TxLabel | null;
  readonly firstSeq: number;
  readonly lastSeq: number;
  /** Empty when `tx.built` is no longer in the history. */
  readonly instructions: readonly InstructionView[];
  /** Checks reported, by instruction index, in the order the program made them. */
  readonly checks: Readonly<Record<number, readonly CheckView[]>>;
  readonly accountCount: number | null;
  readonly signatureCount: number | null;
  readonly sizeBytes: number | null;
  readonly maxSizeBytes: number | null;
  readonly computeUnitLimit: number | null;
  readonly feePayer: Address | null;
  /** The latest attempt's figures. */
  readonly priorityFeeMicroLamports: number;
  readonly feeLamports: bigint;
  readonly lastValidSlot: number | null;
  readonly attempts: readonly AttemptView[];
  /** First time each stage was reached; signature and send stages are those of the latest attempt. */
  readonly stages: Readonly<Partial<Record<TxStageName, StageMark>>>;
  /** The furthest stage reached. */
  readonly stage: TxStageName | null;
  readonly status: "pending" | "succeeded" | "failed";
  readonly signature: string | null;
  readonly signerKind: "demo" | "wallet" | "simulated" | null;
  readonly landedSlot: number | null;
  readonly computeUnits: number | null;
  readonly failure: TxFailureView | null;
  readonly balances: readonly BalanceView[];
  readonly accountChanges: readonly AccountChangeView[];
  /** The part of an uploaded proof that this transaction writes (spec 7.5). */
  readonly chunkIndex: number | null;
  /** Some of its first events are no longer in the history. */
  readonly partial: boolean;
}

// ---------------------------------------------------------------- local steps and proofs

/** Work done in the browser (`step.*` events). */
export interface StepView {
  readonly id: string;
  readonly step: StepKind;
  readonly startedSeq: number;
  readonly startedAt: number;
  readonly detail: EventParams;
  readonly placeholder: boolean;
  /** From 0 to 1. */
  readonly fraction: number;
  readonly finished: {
    readonly ok: boolean;
    readonly detail: EventParams;
    readonly durationMs: number;
    readonly at: number;
  } | null;
}

/** One part of a proof that is uploaded (spec 7.5, 15.10). */
export interface ChunkView {
  readonly index: number;
  readonly stage: "queued" | "sending" | "written" | "confirmed" | "failed";
  readonly txId: string | null;
  readonly offset: number;
  readonly bytes: number;
}

/** Counts of chunks by stage. */
export interface ChunkCounts {
  readonly queued: number;
  readonly sending: number;
  readonly written: number;
  readonly confirmed: number;
  readonly failed: number;
}

/** The proof pipeline of a "prove-and-submit" operation (spec 8 "Under the hood"). */
export interface ProofView {
  readonly scheme: number | null;
  readonly generated: {
    readonly bytes: number;
    readonly delivery: "inline" | "chunked";
    readonly chunks: number;
    /** True for a stub's bytes (the simulation); false for a real proof (devnet). */
    readonly stub: boolean;
    /** How long proving took, in milliseconds, when the prover reported it. */
    readonly provingMs: number | null;
  } | null;
  readonly upload: Address | null;
  readonly chunkTotal: number;
  /** By index; holes are filled with queued parts once the total is known. */
  readonly chunks: readonly ChunkView[];
  readonly chunkCounts: ChunkCounts;
  /** Parts that were on the chain before this run wrote any; null until the chain was read. */
  readonly chunksHeld: number | null;
}

// ---------------------------------------------------------------- operations

/**
 * What became of an operation. "unknown": it was signed and it is not known
 * whether it landed (`outcome-unknown`); it is not a failure.
 */
export type OperationStatus = "running" | "succeeded" | "failed" | "cancelled" | "unknown";

/** A narratable event, kept in order for the narrator. */
export interface LogEntry {
  readonly event: ChainEvent;
  /** For a check: the first of its instruction reported as not simulated. */
  readonly firstNotSimulated: boolean;
}

/** One action and everything it caused. */
export interface OperationView {
  readonly id: string;
  /** Null when `operation.started` is no longer in the history. */
  readonly info: OperationInfo | null;
  readonly kind: OperationKind | null;
  readonly startedSeq: number;
  readonly startedAt: number;
  readonly startedSlot: number;
  /** The chain's unix time when it started. */
  readonly startedUnixTimestamp: number;
  readonly lastSeq: number;
  readonly lastAt: number;
  readonly status: OperationStatus;
  readonly finished: {
    readonly seq: number;
    readonly at: number;
    readonly slot: number;
    readonly error: ChainErrorDetail | null;
    readonly result: EventParams | null;
  } | null;
  readonly steps: readonly StepView[];
  /** Transaction ids in the order they were built. */
  readonly txOrder: readonly string[];
  readonly txs: Readonly<Record<string, TxView>>;
  readonly proof: ProofView | null;
  readonly clockMoved: {
    readonly from: { readonly slot: number; readonly unixTimestamp: number };
    readonly to: { readonly slot: number; readonly unixTimestamp: number };
    readonly reason: "advance" | "jump";
  } | null;
  /**
   * Values learned along the way, for the narrator: the operation's params,
   * then the details of its steps in order (deadlines, commitment, storage).
   */
  readonly facts: EventParams;
  readonly log: readonly LogEntry[];
  /** Entries dropped from the front of `log` to keep it bounded. */
  readonly logDropped: number;
  readonly partial: boolean;
  readonly simulated: boolean;
}

/** The whole model. */
export interface ActivityState {
  readonly operations: Readonly<Record<string, OperationView>>;
  /** Operation ids, newest first. */
  readonly order: readonly string[];
  /** Highest `seq` applied. */
  readonly lastSeq: number;
  /** Ids of operations pruned lately; their late events (such as `tx.finalized`) are ignored. */
  readonly forgotten: readonly string[];
  readonly limits: ActivityLimits;
}

/** Bounds that keep the model small. */
export interface ActivityLimits {
  /** Operations kept; the oldest finished ones go first. */
  readonly operations: number;
  /** Narration entries kept per operation. */
  readonly logEntries: number;
}

/** Defaults: 60 operations and 400 narration entries each. */
export const DEFAULT_LIMITS: ActivityLimits = { operations: 60, logEntries: 400 };

/** An empty model. */
export function createActivityState(limits: Partial<ActivityLimits> = {}): ActivityState {
  return {
    operations: {},
    order: [],
    lastSeq: 0,
    forgotten: [],
    limits: { ...DEFAULT_LIMITS, ...limits },
  };
}

// ---------------------------------------------------------------- helpers

const EMPTY_COUNTS: ChunkCounts = { queued: 0, sending: 0, written: 0, confirmed: 0, failed: 0 };

function markOf(event: ChainEvent, slot = event.slot): StageMark {
  return { seq: event.seq, at: event.at, slot, unixTimestamp: event.unixTimestamp };
}

function stageIndex(stage: TxStageName | null): number {
  return stage === null ? -1 : TX_STAGES.indexOf(stage);
}

function furthest(a: TxStageName | null, b: TxStageName): TxStageName {
  return stageIndex(b) > stageIndex(a) ? b : (a ?? b);
}

function newOperation(event: ChainEvent): OperationView {
  return {
    id: event.operationId,
    info: null,
    kind: null,
    startedSeq: event.seq,
    startedAt: event.at,
    startedSlot: event.slot,
    startedUnixTimestamp: event.unixTimestamp,
    lastSeq: event.seq,
    lastAt: event.at,
    status: "running",
    finished: null,
    steps: [],
    txOrder: [],
    txs: {},
    proof: null,
    clockMoved: null,
    facts: {},
    log: [],
    logDropped: 0,
    partial: true,
    simulated: event.simulated,
  };
}

function newTx(id: string, operationId: string, event: ChainEvent): TxView {
  return {
    id,
    operationId,
    label: null,
    firstSeq: event.seq,
    lastSeq: event.seq,
    instructions: [],
    checks: {},
    accountCount: null,
    signatureCount: null,
    sizeBytes: null,
    maxSizeBytes: null,
    computeUnitLimit: null,
    feePayer: null,
    priorityFeeMicroLamports: 0,
    feeLamports: 0n,
    lastValidSlot: null,
    attempts: [],
    stages: {},
    stage: null,
    status: "pending",
    signature: null,
    signerKind: null,
    landedSlot: null,
    computeUnits: null,
    failure: null,
    balances: [],
    accountChanges: [],
    chunkIndex: null,
    partial: true,
  };
}

function newProof(scheme: number | null): ProofView {
  return {
    scheme,
    generated: null,
    upload: null,
    chunkTotal: 0,
    chunks: [],
    chunkCounts: EMPTY_COUNTS,
    chunksHeld: null,
  };
}

function newAttempt(attempt: number, tx: TxView): AttemptView {
  return {
    attempt,
    signature: null,
    priorityFeeMicroLamports: tx.priorityFeeMicroLamports,
    feeLamports: tx.feeLamports,
    lastValidSlot: tx.lastValidSlot,
    awaiting: null,
    signed: null,
    sent: null,
    expired: null,
    preflight: null,
  };
}

/** Replaces (or adds) the attempt numbered `attempt`. */
function withAttempt(
  tx: TxView,
  attempt: number,
  update: (a: AttemptView) => AttemptView,
): readonly AttemptView[] {
  const index = tx.attempts.findIndex((a) => a.attempt === attempt);
  if (index < 0) return [...tx.attempts, update(newAttempt(attempt, tx))];
  const next = tx.attempts.slice();
  next[index] = update(next[index] as AttemptView);
  return next;
}

function withStage(tx: TxView, stage: TxStageName, mark: StageMark, replace = false) {
  const stages = replace || !tx.stages[stage] ? { ...tx.stages, [stage]: mark } : tx.stages;
  return { stages, stage: furthest(tx.stage, stage) };
}

function countChunks(chunks: readonly ChunkView[]): ChunkCounts {
  const counts = { queued: 0, sending: 0, written: 0, confirmed: 0, failed: 0 };
  for (const c of chunks) counts[c.stage] += 1;
  return counts;
}

const CHUNK_ORDER: Readonly<Record<ChunkView["stage"], number>> = {
  queued: 0,
  sending: 1,
  written: 2,
  confirmed: 3,
  failed: 4,
};

/**
 * True for events the narrator speaks about. The transactions that write a
 * proof's parts speak through their `chunk` events, except when they expire,
 * are resent or fail.
 */
function narratable(event: ChainEvent, op: OperationView): boolean {
  const label = "txId" in event && event.txId !== null ? op.txs[event.txId]?.label : undefined;
  const condensed = label === "write-proof-upload";
  switch (event.type) {
    case "step.progress":
      return false;
    case "chunk":
      return (
        event.stage === "failed" ||
        (event.stage === "sending" && event.index === 0) ||
        (event.stage === "confirmed" && (op.proof?.chunkCounts.confirmed ?? 0) === event.total)
      );
    case "check":
      if (condensed) return event.status === "fail" || event.status === "inferred-fail";
      return event.status !== "skipped";
    default:
      if (!condensed) return true;
      return (
        event.type === "tx.failed" || event.type === "tx.expired" || event.type === "tx.resent"
      );
  }
}

function appendLog(op: OperationView, entry: LogEntry, limit: number): OperationView {
  if (op.log.length < limit) return { ...op, log: [...op.log, entry] };
  const drop = op.log.length - limit + 1;
  return { ...op, log: [...op.log.slice(drop), entry], logDropped: op.logDropped + drop };
}

// ---------------------------------------------------------------- transaction events

function applyToTx(tx: TxView, event: ChainEvent): TxView {
  const lastSeq = event.seq;
  switch (event.type) {
    case "tx.built":
      return {
        ...tx,
        lastSeq,
        label: event.label,
        firstSeq: Math.min(tx.firstSeq, event.seq),
        instructions: event.instructions.map(
          (ix: InstructionSummary, index): InstructionView => ({
            index,
            program: ix.program,
            name: ix.name,
            dataBytes: ix.dataBytes,
            accounts: ix.accounts,
          }),
        ),
        accountCount: event.accountCount,
        signatureCount: event.signatureCount,
        sizeBytes: event.sizeBytes,
        maxSizeBytes: event.maxSizeBytes,
        computeUnitLimit: event.computeUnitLimit,
        feePayer: event.feePayer,
        priorityFeeMicroLamports: event.priorityFeeMicroLamports,
        feeLamports: event.feeLamports,
        lastValidSlot: event.lastValidSlot,
        partial: false,
        attempts:
          tx.attempts.length > 0
            ? tx.attempts
            : [
                {
                  attempt: event.attempt,
                  signature: null,
                  priorityFeeMicroLamports: event.priorityFeeMicroLamports,
                  feeLamports: event.feeLamports,
                  lastValidSlot: event.lastValidSlot,
                  awaiting: null,
                  signed: null,
                  sent: null,
                  expired: null,
                  preflight: null,
                },
              ],
        ...withStage(tx, "built", markOf(event)),
      };
    case "tx.awaiting-signature": {
      const mark = markOf(event);
      return {
        ...tx,
        lastSeq,
        signerKind: event.signerKind,
        attempts: withAttempt(tx, event.attempt, (a) => ({ ...a, awaiting: mark })),
        ...withStage(tx, "awaiting-signature", mark, true),
      };
    }
    case "tx.signed": {
      const mark = markOf(event);
      return {
        ...tx,
        lastSeq,
        signature: event.signature,
        attempts: withAttempt(tx, event.attempt, (a) => ({
          ...a,
          signature: event.signature,
          signed: mark,
        })),
        ...withStage(tx, "signed", mark, true),
      };
    }
    case "tx.sent": {
      const mark = markOf(event);
      return {
        ...tx,
        lastSeq,
        signature: event.signature,
        attempts: withAttempt(tx, event.attempt, (a) => ({
          ...a,
          signature: event.signature,
          sent: mark,
          preflight: event.preflight,
        })),
        ...withStage(tx, "sent", mark, true),
      };
    }
    case "tx.resent": {
      const mark = markOf(event);
      return {
        ...tx,
        lastSeq,
        signature: event.signature,
        priorityFeeMicroLamports: event.priorityFeeMicroLamports,
        feeLamports: event.feeLamports,
        lastValidSlot: event.lastValidSlot,
        attempts: withAttempt(tx, event.attempt, (a) => ({
          ...a,
          signature: event.signature,
          sent: mark,
          priorityFeeMicroLamports: event.priorityFeeMicroLamports,
          feeLamports: event.feeLamports,
          lastValidSlot: event.lastValidSlot,
          preflight: "passed",
        })),
        ...withStage(tx, "sent", mark, true),
      };
    }
    case "tx.expired": {
      const mark = markOf(event);
      return {
        ...tx,
        lastSeq,
        attempts: withAttempt(tx, event.attempt, (a) => ({
          ...a,
          expired: mark,
          lastValidSlot: event.lastValidSlot,
        })),
      };
    }
    case "tx.processed":
      return {
        ...tx,
        lastSeq,
        signature: event.signature,
        landedSlot: event.landedSlot,
        computeUnits: event.computeUnits,
        feeLamports: event.feeLamports,
        ...withStage(tx, "processed", markOf(event, event.landedSlot)),
      };
    case "tx.confirmed":
      return {
        ...tx,
        lastSeq,
        landedSlot: event.landedSlot,
        status: tx.status === "failed" ? "failed" : "succeeded",
        ...withStage(tx, "confirmed", markOf(event)),
      };
    case "tx.finalized":
      return {
        ...tx,
        lastSeq,
        landedSlot: event.landedSlot,
        status: tx.status === "failed" ? "failed" : "succeeded",
        ...withStage(tx, "finalized", markOf(event)),
      };
    case "tx.failed": {
      const failure: TxFailureView = {
        seq: event.seq,
        stage: event.stage,
        landed: event.landed,
        landedSlot: event.landedSlot,
        error: event.error,
        computeUnits: event.computeUnits,
        feeLamports: event.feeLamports,
        slot: event.slot,
      };
      const landed =
        event.landed && event.landedSlot !== null
          ? withStage(tx, "processed", markOf(event, event.landedSlot))
          : {};
      return {
        ...tx,
        lastSeq,
        status: "failed",
        failure,
        signature: event.signature ?? tx.signature,
        landedSlot: event.landedSlot ?? tx.landedSlot,
        computeUnits: event.computeUnits ?? tx.computeUnits,
        ...landed,
      };
    }
    case "check": {
      const check: CheckView = {
        seq: event.seq,
        run: event.run,
        instructionIndex: event.instructionIndex,
        instruction: event.instruction,
        checkId: event.checkId,
        kind: event.kind,
        status: event.status,
        error: event.error,
        detail: event.detail ?? null,
      };
      const list = tx.checks[event.instructionIndex] ?? [];
      return {
        ...tx,
        lastSeq,
        checks: { ...tx.checks, [event.instructionIndex]: [...list, check] },
      };
    }
    case "balance":
      return {
        ...tx,
        lastSeq,
        balances: [
          ...tx.balances,
          {
            seq: event.seq,
            reason: event.reason,
            asset: event.asset,
            amount: event.amount,
            decimals: event.decimals,
            from: event.from,
            to: event.to,
          },
        ],
      };
    case "account":
      return {
        ...tx,
        lastSeq,
        accountChanges: [
          ...tx.accountChanges,
          {
            seq: event.seq,
            address: event.address,
            account: event.account,
            change: event.change,
            fields: event.fields,
          },
        ],
      };
    case "chunk":
      return { ...tx, lastSeq, chunkIndex: event.index };
    default:
      return tx;
  }
}

// ---------------------------------------------------------------- proof events

function applyChunk(proof: ProofView, event: Extract<ChainEvent, { type: "chunk" }>): ProofView {
  const total = Math.max(proof.chunkTotal, event.total);
  const chunks = proof.chunks.slice();
  for (let i = chunks.length; i < total; i++)
    chunks.push({ index: i, stage: "queued", txId: null, offset: 0, bytes: 0 });
  const previous = chunks[event.index];
  // Stages only move forward: a late "written" never undoes "confirmed". A part whose transaction
  // expired starts again.
  const again = event.stage === "queued" && previous?.stage !== "confirmed";
  const stage =
    previous && !again && CHUNK_ORDER[previous.stage] > CHUNK_ORDER[event.stage]
      ? previous.stage
      : event.stage;
  chunks[event.index] = {
    index: event.index,
    stage,
    txId: event.txId ?? previous?.txId ?? null,
    offset: event.offset,
    bytes: event.bytes,
  };
  return {
    ...proof,
    upload: event.upload ?? proof.upload,
    chunkTotal: total,
    chunks,
    chunkCounts: countChunks(chunks),
  };
}

/**
 * What the `upload-proof` step says about the parts: how many there are when it starts, and that
 * the chain holds them all when it ends well, those an earlier run wrote included.
 */
function applyUpload(
  op: OperationView,
  event: Extract<ChainEvent, { type: "step.started" | "step.progress" | "step.finished" }>,
): ProofView | null {
  if (event.step !== "upload-proof") return op.proof;
  if (event.type === "step.progress") {
    // The first look at the chain, before a part of this run was written.
    if (!op.proof || op.proof.chunksHeld !== null) return op.proof;
    const { written, confirmed } = op.proof.chunkCounts;
    const held = written + confirmed > 0 ? 0 : Math.round(event.fraction * op.proof.chunkTotal);
    return { ...op.proof, chunksHeld: held };
  }
  const proof = op.proof ?? newProof(op.info?.scheme ?? null);
  const all = event.type === "step.finished" && event.ok;
  if (event.type === "step.finished" && !all) return proof;
  const said = event.type === "step.started" ? event.detail.chunks : null;
  const total = Math.max(proof.chunkTotal, typeof said === "number" ? said : 0);
  const chunks = Array.from({ length: total }, (_, index): ChunkView => {
    const known = proof.chunks[index];
    if (known) return all ? { ...known, stage: "confirmed" } : known;
    return {
      index,
      stage: all ? "confirmed" : "queued",
      txId: null,
      offset: 0,
      bytes: 0,
    };
  });
  return { ...proof, chunkTotal: total, chunks, chunkCounts: countChunks(chunks) };
}

// ---------------------------------------------------------------- operation events

function applyStep(op: OperationView, event: ChainEvent): OperationView {
  if (
    event.type !== "step.started" &&
    event.type !== "step.progress" &&
    event.type !== "step.finished"
  )
    return op;
  const index = op.steps.findIndex((s) => s.id === event.stepId);
  const existing: StepView =
    index >= 0
      ? (op.steps[index] as StepView)
      : {
          id: event.stepId,
          step: event.step,
          startedSeq: event.seq,
          startedAt: event.at,
          detail: {},
          placeholder: false,
          fraction: 0,
          finished: null,
        };
  let step: StepView = existing;
  let facts = op.facts;
  if (event.type === "step.started") {
    step = { ...existing, detail: event.detail, placeholder: event.placeholder };
    facts = { ...facts, ...event.detail };
  } else if (event.type === "step.progress") {
    step = { ...existing, fraction: Math.max(existing.fraction, Math.min(1, event.fraction)) };
  } else {
    step = {
      ...existing,
      fraction: event.ok ? 1 : existing.fraction,
      finished: { ok: event.ok, detail: event.detail, durationMs: event.durationMs, at: event.at },
    };
    facts = { ...facts, ...event.detail };
  }
  const steps = op.steps.slice();
  if (index >= 0) steps[index] = step;
  else steps.push(step);
  return { ...op, steps, facts, proof: applyUpload(op, event) };
}

function applyToOperation(op: OperationView, event: ChainEvent): OperationView {
  const touched = { ...op, lastSeq: event.seq, lastAt: event.at };
  switch (event.type) {
    case "operation.started":
      return {
        ...touched,
        info: event.operation,
        kind: event.operation.kind,
        startedSeq: event.seq,
        startedAt: event.at,
        startedSlot: event.slot,
        startedUnixTimestamp: event.unixTimestamp,
        facts: { ...event.operation.params, ...op.facts },
        proof:
          event.operation.kind === "prove-and-submit"
            ? (op.proof ?? newProof(event.operation.scheme))
            : op.proof,
        partial: op.partial && op.startedSeq < event.seq,
      };
    case "operation.finished":
      return {
        ...touched,
        kind: op.kind ?? event.kind,
        status: event.outcome,
        finished: {
          seq: event.seq,
          at: event.at,
          slot: event.slot,
          error: event.error,
          result: event.result,
        },
        facts: event.result ? { ...op.facts, ...event.result } : op.facts,
      };
    case "step.started":
    case "step.progress":
    case "step.finished":
      return applyStep(touched, event);
    case "proof.generated":
      return {
        ...touched,
        proof: {
          ...(op.proof ?? newProof(event.scheme)),
          scheme: event.scheme,
          generated: {
            bytes: event.bytes,
            delivery: event.delivery,
            chunks: event.chunks,
            stub: event.stub,
            provingMs: event.provingMs,
          },
          chunkTotal: Math.max(op.proof?.chunkTotal ?? 0, event.chunks),
        },
      };
    case "clock.moved":
      return {
        ...touched,
        clockMoved: { from: event.from, to: event.to, reason: event.reason },
      };
    default:
      break;
  }

  // Events of a transaction.
  if (!("txId" in event) || event.txId === null) {
    if (event.type === "chunk") {
      const proof = op.proof ?? newProof(op.info?.scheme ?? null);
      return { ...touched, proof: applyChunk(proof, event) };
    }
    return touched;
  }
  const txId = event.txId;
  const before = op.txs[txId] ?? newTx(txId, op.id, event);
  const tx = applyToTx(before, event);
  const txOrder = op.txs[txId] ? op.txOrder : [...op.txOrder, txId];
  let proof = op.proof;
  if (event.type === "chunk") proof = applyChunk(proof ?? newProof(op.info?.scheme ?? null), event);
  return { ...touched, txs: { ...op.txs, [txId]: tx }, txOrder, proof };
}

// ---------------------------------------------------------------- the reducer

const FORGOTTEN_KEPT = 200;

function prune(
  state: ActivityState,
  operations: Record<string, OperationView>,
  order: readonly string[],
): Pick<ActivityState, "operations" | "order" | "forgotten"> {
  const max = state.limits.operations;
  if (order.length <= max) return { operations, order, forgotten: state.forgotten };
  const kept = order.slice();
  const dropped: string[] = [];
  // Drop the oldest finished operations first, then the oldest of any kind.
  for (let i = kept.length - 1; i >= 0 && kept.length > max; i--) {
    const id = kept[i] as string;
    if (operations[id]?.status !== "running") {
      kept.splice(i, 1);
      dropped.push(id);
    }
  }
  while (kept.length > max) dropped.push(kept.pop() as string);
  for (const id of dropped) delete operations[id];
  return {
    operations,
    order: kept,
    forgotten: [...dropped, ...state.forgotten].slice(0, FORGOTTEN_KEPT),
  };
}

/** Applies one event. Returns the same state for an event already applied or ignored. */
export function reduceActivity(state: ActivityState, event: ChainEvent): ActivityState {
  if (event.seq <= state.lastSeq) return state;
  const existing = state.operations[event.operationId];
  if (!existing && state.forgotten.includes(event.operationId))
    return { ...state, lastSeq: event.seq };
  let next = applyToOperation(existing ?? newOperation(event), event);
  if (narratable(event, next)) {
    let firstNotSimulated = false;
    let log = true;
    if (event.type === "check" && event.status === "not-simulated") {
      const reported = next.txs[event.txId]?.checks[event.instructionIndex] ?? [];
      firstNotSimulated = reported.filter((c) => c.status === "not-simulated").length === 1;
      log = firstNotSimulated;
    }
    if (log) next = appendLog(next, { event, firstNotSimulated }, state.limits.logEntries);
  }
  const operations: Record<string, OperationView> = { ...state.operations, [next.id]: next };
  if (existing) return { ...state, operations, lastSeq: event.seq };
  const pruned = prune(state, operations, [next.id, ...state.order]);
  return { ...state, ...pruned, lastSeq: event.seq };
}

/** Folds a list of events, oldest first. */
export function foldActivity(state: ActivityState, events: readonly ChainEvent[]): ActivityState {
  let next = state;
  for (const event of events) next = reduceActivity(next, event);
  return next;
}

// ---------------------------------------------------------------- derived views

/** Operations, newest first, that pass `filter`. */
export function selectOperations(
  state: ActivityState,
  filter: (op: OperationView) => boolean = () => true,
): OperationView[] {
  const out: OperationView[] = [];
  for (const id of state.order) {
    const op = state.operations[id];
    if (op && filter(op)) out.push(op);
  }
  return out;
}

/** True when the person at this browser started the operation. */
export function isUserOperation(op: OperationView): boolean {
  return op.info?.actor.role === "user";
}

/** The operation's transactions in the order they were built. */
export function operationTxs(op: OperationView): TxView[] {
  const out: TxView[] = [];
  for (const id of op.txOrder) {
    const tx = op.txs[id];
    if (tx) out.push(tx);
  }
  return out;
}

/** The transaction the operation is busy with, or its last. */
export function currentTx(op: OperationView): TxView | null {
  let pending: TxView | null = null;
  let last: TxView | null = null;
  for (const id of op.txOrder) {
    const tx = op.txs[id];
    if (!tx) continue;
    last = tx;
    if (tx.status === "pending" && pending === null) pending = tx;
  }
  return pending ?? last;
}

/** The step running now, or the last one. */
export function currentStep(op: OperationView): StepView | null {
  for (let i = op.steps.length - 1; i >= 0; i--) {
    const s = op.steps[i];
    if (s && s.finished === null) return s;
  }
  return op.steps[op.steps.length - 1] ?? null;
}

/** True when every transaction that landed and succeeded is finalized. */
export function isSettled(op: OperationView): boolean {
  if (op.status === "running") return false;
  for (const id of op.txOrder) {
    const tx = op.txs[id];
    if (tx && tx.status === "succeeded" && !tx.stages.finalized) return false;
  }
  return true;
}

/** The step of each proof stage, the latest instance of each. */
export function proofSteps(op: OperationView): Partial<Record<StepKind, StepView>> {
  const out: Partial<Record<StepKind, StepView>> = {};
  for (const s of op.steps) out[s.step] = s;
  return out;
}

/** One instruction of a transaction with its checks, for the checks view. */
export interface InstructionRow {
  readonly index: number;
  readonly program: ProgramLabel;
  readonly name: InstructionName | ExternalInstructionName;
  readonly checks: readonly CheckView[];
}

const NO_CHECKS: readonly CheckView[] = [];

/**
 * The transaction's instructions with their checks. Without `tx.built` in the
 * history, the instructions are rebuilt from the checks reported.
 */
export function instructionRows(tx: TxView): InstructionRow[] {
  if (tx.instructions.length > 0) {
    return tx.instructions.map((ix) => ({
      index: ix.index,
      program: ix.program,
      name: ix.name,
      checks: tx.checks[ix.index] ?? NO_CHECKS,
    }));
  }
  return Object.keys(tx.checks)
    .map(Number)
    .sort((a, b) => a - b)
    .flatMap((index) => {
      const checks = tx.checks[index] ?? NO_CHECKS;
      const first = checks[0];
      return first
        ? [
            {
              index,
              program: "sudoku-bounty" as const,
              name: first.instruction,
              checks,
            },
          ]
        : [];
    });
}

/** The checks reported for one instruction, keyed by check id; the last report wins. */
export function checksById(checks: readonly CheckView[]): ReadonlyMap<string, CheckView> {
  const map = new Map<string, CheckView>();
  for (const c of checks) map.set(c.checkId, c);
  return map;
}
