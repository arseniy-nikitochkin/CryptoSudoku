/**
 * The simulated life of a transaction (spec 8 "Showing what happens
 * on-chain", 7.2 "Landing transactions" and "Progress"): built, signature,
 * preflight, sent, processed about a slot later, confirmed a couple of slots
 * later, finalized 32 slots after landing. Optional faults drop a
 * transaction so that it expires and is re-signed with a higher priority
 * fee, or slow everything down under congestion.
 *
 * Timing constants are the simulation's own choices, not measurements.
 */

import type { Address } from "@solana/kit";
import { getBase58Decoder } from "@solana/kit";
import { ChainError, type ChainErrorDetail } from "../errors.ts";
import type { ChainEventInput, InstructionSummary, TxLabel } from "../events.ts";
import type { FaultSettings } from "../gateway.ts";
import { errorInfo, MAX_COMPUTE_UNITS_PER_TRANSACTION, MAX_TRANSACTION_SIZE } from "../program.ts";
import { FINALITY_SLOTS, type SimClock } from "./clock.ts";
import {
  type ExecOutcome,
  type ExecRequest,
  type ExecResults,
  executeTransaction,
  prepareInstructions,
  type SimIx,
  simulateTransaction,
  type TraceEntry,
} from "./execution.ts";
import { setComputeUnitLimitIx, setComputeUnitPriceIx } from "./instructions.ts";
import { randomBytes } from "./stub-prover.ts";
import type { WorldState } from "./world.ts";

/** Lamports per signature (Solana's base fee). */
export const BASE_FEE_LAMPORTS = 5_000n;
/**
 * Slots a blockhash stays valid in the simulation. Solana uses 150; the
 * simulation shortens it so a dropped transaction's expiry and resend are seen
 * in about 16 seconds at speed 1. Provisional.
 */
export const SIM_BLOCKHASH_VALID_SLOTS = 40;
/** Attempts before a transaction is reported expired. */
export const MAX_SEND_ATTEMPTS = 4;
/** Priority fee in micro-lamports per compute unit, by congestion. Simulation choices. */
export const PRIORITY_FEE_BY_CONGESTION: Readonly<Record<FaultSettings["congestion"], number>> = {
  none: 5_000,
  busy: 50_000,
  congested: 500_000,
};
/** Each resend multiplies the priority fee by this (7.2 "raised on each resend"). */
export const RESEND_FEE_FACTOR = 1.5;
/** Cap on the priority fee in lamports (7.2 "capped at a fraction of the prize"): 1% of a SOL prize, at most 0.001 SOL. Provisional. */
export const PRIORITY_FEE_CAP_LAMPORTS = 1_000_000n;

/** A transaction that ran against the world (success, or failure with the fee paid). */
export interface AppliedTransaction {
  readonly signature: string;
  readonly request: ExecRequest;
  readonly slot: number;
  readonly now: number;
}

/**
 * The step in which a transaction lands: it runs against the world and says
 * whether it was applied (so that the host records it) and what to return.
 */
export type LandingStep<T> = () => {
  readonly applied: AppliedTransaction | null;
  readonly value: T;
};

/** What the pipeline needs from the simulation. */
export interface PipelineHost {
  readonly world: WorldState;
  readonly clock: SimClock;
  emit(input: ChainEventInput): void;
  faults(): FaultSettings;
  /** True once, for the next transaction sent after "drop next" was set. */
  takeDropNext(): boolean;
  /** Adopts a newer world another tab saved; called before the preflight. */
  sync(): void;
  /**
   * Runs `step` on the latest saved world and records and saves its result in
   * the same step, under the lock the tabs share (spec 8), before anything
   * else runs on the world.
   */
  land<T>(step: LandingStep<T>): Promise<T>;
}

/** One transaction to send. */
export interface TxRequest {
  readonly operationId: string;
  readonly txId: string;
  readonly label: TxLabel;
  readonly feePayer: Address;
  readonly signerKind: "demo" | "wallet" | "simulated";
  /** Program instructions; the compute-budget ones are added in front. */
  readonly instructions: readonly SimIx[];
  /** False for the faucet's and the mint authority's own transactions. */
  readonly computeBudget: boolean;
  /** A SOL prize, to cap the priority fee at 1% of it. */
  readonly solPrize: bigint | null;
  /** Skip the RPC preflight (`SimulatedActionOptions.unchecked`). */
  readonly skipPreflight: boolean;
  /** Pace check and effect events so the UI can tick them one by one. */
  readonly paced: boolean;
  readonly signal: AbortSignal | undefined;
  readonly onSent?: (signature: string, attempt: number) => void;
  readonly onProcessed?: (signature: string, slot: number) => void;
}

/** A transaction that landed and was confirmed. */
export interface TxOutcome {
  readonly txId: string;
  readonly signature: string;
  readonly landedSlot: number;
  readonly computeUnits: number;
  readonly feeLamports: bigint;
  readonly attempts: number;
  readonly results: ExecResults;
  /** Resolves when `tx.finalized` has been emitted. */
  readonly finalized: Promise<void>;
}

function compactLength(n: number): number {
  return n < 0x80 ? 1 : n < 0x4000 ? 2 : 3;
}

/** Serialized size of a legacy transaction with one signature (5.8), and its number of distinct accounts. */
export function transactionSize(
  feePayer: Address,
  instructions: readonly SimIx[],
): { readonly sizeBytes: number; readonly accountCount: number } {
  const keys = new Set<string>([feePayer]);
  for (const ix of instructions) {
    keys.add(ix.programId);
    for (const a of ix.accounts) keys.add(a);
  }
  let size =
    compactLength(1) +
    64 +
    3 +
    compactLength(keys.size) +
    32 * keys.size +
    32 +
    compactLength(instructions.length);
  for (const ix of instructions) {
    size +=
      1 +
      compactLength(ix.accounts.length) +
      ix.accounts.length +
      compactLength(ix.dataBytes) +
      ix.dataBytes;
  }
  return { sizeBytes: size, accountCount: keys.size };
}

/** A compute-unit limit close to the measured cost (7.2): 10% over, rounded up to 1,000. */
export function computeUnitLimitFor(instructions: readonly SimIx[]): number {
  const units = instructions.reduce((sum, ix) => sum + ix.computeUnits, 0);
  return Math.min(MAX_COMPUTE_UNITS_PER_TRANSACTION, Math.ceil((units * 1.1) / 1_000) * 1_000);
}

/** Priority fee in lamports for a limit and a price. */
export function priorityFeeLamports(limit: number, microLamports: number): bigint {
  return (BigInt(limit) * BigInt(Math.round(microLamports)) + 999_999n) / 1_000_000n;
}

/** A random base58 signature (64 bytes): simulated, signs nothing. */
export function simulatedSignature(): string {
  return getBase58Decoder().decode(randomBytes(64));
}

function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function summarize(ix: SimIx): InstructionSummary {
  return {
    program: ix.program,
    name: ix.name,
    dataBytes: ix.dataBytes,
    accounts: ix.accounts.length,
    provisional: ix.provisional,
  };
}

/** The error detail of a failed run. */
function failureDetail(
  outcome: Extract<ExecOutcome, { ok: false }>,
  txId: string,
  signature: string,
  landed: boolean,
  slot: number | null,
): ChainErrorDetail {
  if (outcome.reason === "fee")
    return { kind: "transaction", error: "InsufficientFundsForFee", txId, sizeBytes: null };
  const f = outcome.failure;
  return {
    kind: "program",
    error: f.error,
    code: errorInfo(f.error).code,
    instruction: f.instruction,
    instructionIndex: f.instructionIndex,
    checkId: f.checkId,
    landed,
    txId,
    signature,
    slot,
  };
}

/** Emits a run's trace: checks, balances and account changes, in order. */
async function emitTrace(
  host: PipelineHost,
  request: TxRequest,
  entries: readonly TraceEntry[],
  run: "preflight" | "execution",
): Promise<void> {
  for (const e of entries) {
    if (e.type === "check") {
      host.emit({
        type: "check",
        operationId: request.operationId,
        txId: request.txId,
        run,
        instructionIndex: e.instructionIndex,
        instruction: e.instruction,
        checkId: e.checkId,
        kind: e.kind,
        status: e.status,
        error: e.error,
        ...(e.detail ? { detail: e.detail } : {}),
      });
      if (request.paced && e.status !== "not-simulated" && e.status !== "skipped")
        await host.clock.sleep(70);
      else if (request.paced) await host.clock.sleep(20);
    } else if (e.type === "balance") {
      host.emit({
        type: "balance",
        operationId: request.operationId,
        txId: request.txId,
        reason: e.reason,
        asset: e.asset,
        amount: e.amount,
        decimals: e.decimals,
        from: e.from,
        to: e.to,
      });
      if (request.paced) await host.clock.sleep(60);
    } else {
      host.emit({
        type: "account",
        operationId: request.operationId,
        txId: request.txId,
        address: e.address,
        account: e.account,
        change: e.change,
        fields: e.fields,
        provisional: e.provisional,
      });
      if (request.paced) await host.clock.sleep(60);
    }
  }
}

function signatureDelayMs(kind: TxRequest["signerKind"]): number {
  return kind === "wallet" ? 800 : kind === "demo" ? 300 : 0;
}

function landingDelaySlots(congestion: FaultSettings["congestion"]): number {
  return congestion === "congested" ? randomInt(2, 5) : congestion === "busy" ? randomInt(1, 3) : 1;
}

function confirmDelaySlots(congestion: FaultSettings["congestion"]): number {
  return congestion === "congested"
    ? randomInt(3, 5)
    : congestion === "busy"
      ? randomInt(2, 3)
      : randomInt(1, 2);
}

function dropped(host: PipelineHost, request: TxRequest, attempt: number): boolean {
  const faults = host.faults();
  if (attempt === 1 && request.signerKind !== "simulated" && host.takeDropNext()) return true;
  if (Math.random() < faults.dropRate) return true;
  if (attempt === 1 && faults.congestion === "congested") return Math.random() < 0.35;
  if (attempt === 1 && faults.congestion === "busy") return Math.random() < 0.1;
  return false;
}

/**
 * Sends a transaction through every stage and resolves once it is confirmed.
 * Rejects with a `ChainError`; `tx.failed` has been emitted by then.
 */
export async function sendTransaction(host: PipelineHost, request: TxRequest): Promise<TxOutcome> {
  const { clock } = host;
  const congestion = host.faults().congestion;
  const program = request.instructions;
  const limit = request.computeBudget ? computeUnitLimitFor(program) + 300 : 0;
  const all: SimIx[] = request.computeBudget
    ? [setComputeUnitLimitIx(), setComputeUnitPriceIx(), ...program]
    : [...program];
  const { sizeBytes, accountCount } = transactionSize(request.feePayer, all);
  let cap = PRIORITY_FEE_CAP_LAMPORTS;
  if (request.solPrize !== null && request.solPrize / 100n < cap) cap = request.solPrize / 100n;
  let microLamports = request.computeBudget ? PRIORITY_FEE_BY_CONGESTION[congestion] : 0;
  const feeFor = (price: number): bigint => {
    let priority = priorityFeeLamports(limit, price);
    if (priority > cap) priority = cap;
    return BASE_FEE_LAMPORTS + priority;
  };
  let fee = feeFor(microLamports);
  let lastValidSlot = clock.slot + SIM_BLOCKHASH_VALID_SLOTS;
  const base = { operationId: request.operationId, txId: request.txId };

  host.emit({
    type: "tx.built",
    ...base,
    label: request.label,
    attempt: 1,
    instructions: all.map(summarize),
    accountCount,
    signatureCount: 1,
    sizeBytes,
    maxSizeBytes: MAX_TRANSACTION_SIZE,
    computeUnitLimit: limit,
    priorityFeeMicroLamports: microLamports,
    feeLamports: fee,
    feePayer: request.feePayer,
    lastValidSlot,
  });

  const fail = (
    detail: ChainErrorDetail,
    stage: "build" | "signature" | "preflight" | "execution" | "expiry",
    signature: string | null,
    landedSlot: number | null,
    computeUnits: number | null,
    paid: bigint,
  ): never => {
    host.emit({
      type: "tx.failed",
      ...base,
      signature,
      landedSlot,
      landed: landedSlot !== null,
      stage,
      error: detail,
      computeUnits,
      feeLamports: paid,
    });
    throw new ChainError(detail);
  };

  if (sizeBytes > MAX_TRANSACTION_SIZE) {
    fail(
      { kind: "transaction", error: "TransactionTooLarge", txId: request.txId, sizeBytes },
      "build",
      null,
      null,
      null,
      0n,
    );
  }

  const execRequest = (signature: string): ExecRequest => ({
    feePayer: request.feePayer,
    signature,
    instructions: all,
    feeLamports: fee,
  });

  // Asynchronous work of the program's own, such as the reveal's SHA-256, before anything runs.
  await prepareInstructions(all);

  for (let attempt = 1; ; attempt++) {
    if (request.signal?.aborted) fail({ kind: "cancelled" }, "signature", null, null, null, 0n);
    host.emit({
      type: "tx.awaiting-signature",
      ...base,
      attempt,
      signer: request.feePayer,
      signerKind: request.signerKind,
    });
    const delay = signatureDelayMs(request.signerKind);
    if (delay > 0) await clock.sleep(delay);
    const signature = simulatedSignature();
    host.emit({ type: "tx.signed", ...base, attempt, signature });
    if (request.signal?.aborted)
      fail({ kind: "cancelled" }, "signature", signature, null, null, 0n);

    if (!request.skipPreflight) {
      host.sync();
      const preflight = simulateTransaction(
        host.world,
        execRequest(signature),
        clock.slot,
        clock.unixTimestamp,
      );
      if (!preflight.ok) {
        if (preflight.reason === "instruction")
          await emitTrace(
            host,
            request,
            preflight.entries.filter((e) => e.type === "check"),
            "preflight",
          );
        fail(
          failureDetail(preflight, request.txId, signature, false, null),
          "preflight",
          signature,
          null,
          null,
          0n,
        );
      }
    }

    if (attempt === 1) {
      host.emit({
        type: "tx.sent",
        ...base,
        attempt,
        signature,
        preflight: request.skipPreflight ? "skipped" : "passed",
      });
    } else {
      host.emit({
        type: "tx.resent",
        ...base,
        attempt,
        signature,
        priorityFeeMicroLamports: microLamports,
        feeLamports: fee,
        lastValidSlot,
        reason: "expired",
      });
    }
    request.onSent?.(signature, attempt);

    let expired = false;
    if (dropped(host, request, attempt)) {
      await clock.waitUntilSlot(lastValidSlot + 1);
      expired = true;
    } else {
      await clock.waitSlots(landingDelaySlots(congestion));
      // A clock moved forward past the blockhash's last valid slot expires it too.
      expired = clock.slot > lastValidSlot;
    }
    if (expired) {
      host.emit({ type: "tx.expired", ...base, attempt, signature, lastValidSlot });
      if (attempt >= MAX_SEND_ATTEMPTS) {
        fail(
          { kind: "expired", txId: request.txId, attempts: attempt },
          "expiry",
          signature,
          null,
          null,
          0n,
        );
      }
      microLamports = Math.max(1, Math.round(Math.max(microLamports, 1_000) * RESEND_FEE_FACTOR));
      fee = feeFor(microLamports);
      lastValidSlot = clock.slot + SIM_BLOCKHASH_VALID_SLOTS;
      continue;
    }

    const landedRequest = execRequest(signature);
    const { outcome, landedSlot } = await host.land(() => {
      const landedSlot = clock.slot;
      const landedNow = clock.unixTimestamp;
      const outcome = executeTransaction(host.world, landedRequest, landedSlot, landedNow);
      // A transaction the fee payer cannot pay for is not applied at all.
      const applied =
        outcome.ok || outcome.reason !== "fee"
          ? { signature, request: landedRequest, slot: landedSlot, now: landedNow }
          : null;
      return { applied, value: { outcome, landedSlot } };
    });
    if (!outcome.ok && outcome.reason === "fee") {
      fail(
        failureDetail(outcome, request.txId, signature, false, null),
        "execution",
        signature,
        null,
        null,
        0n,
      );
    }
    if (!outcome.ok) {
      // Unreachable for "fee", handled above.
      const failed = outcome as Extract<ExecOutcome, { ok: false; reason: "instruction" }>;
      await emitTrace(host, request, failed.entries, "execution");
      fail(
        failureDetail(failed, request.txId, signature, true, landedSlot),
        "execution",
        signature,
        landedSlot,
        failed.computeUnits,
        fee,
      );
    }
    const success = outcome as Extract<ExecOutcome, { ok: true }>;
    await emitTrace(host, request, success.entries, "execution");
    host.emit({
      type: "tx.processed",
      ...base,
      signature,
      landedSlot,
      computeUnits: success.computeUnits,
      feeLamports: fee,
    });
    request.onProcessed?.(signature, landedSlot);
    await clock.waitUntilSlot(landedSlot + confirmDelaySlots(congestion)).catch(() => {
      // A disposed simulation stops its clock. The transaction landed and the world holding it
      // was saved, so it counts as confirmed rather than cancelled.
    });
    host.emit({ type: "tx.confirmed", ...base, signature, landedSlot });
    const finalized = clock.waitUntilSlot(landedSlot + FINALITY_SLOTS).then(() => {
      host.emit({ type: "tx.finalized", ...base, signature, landedSlot });
    });
    // A disposed simulation never finalizes it; nobody need wait for that.
    finalized.catch(() => {});
    return {
      txId: request.txId,
      signature,
      landedSlot,
      computeUnits: success.computeUnits,
      feeLamports: fee,
      attempts: attempt,
      results: success.results,
      finalized,
    };
  }
}

/**
 * Runs a transaction at once, with no events and no faults: for seeding the
 * world and for simulated actors' setup. Throws `ChainError` on failure.
 * Instructions with a `prepare` step must have been prepared
 * (`prepareInstructions`). `onApplied` hears of the transaction once it ran.
 */
export function runImmediately(
  world: WorldState,
  clock: SimClock,
  feePayer: Address,
  instructions: readonly SimIx[],
  onApplied?: (transaction: AppliedTransaction) => void,
): ExecResults {
  const all = [setComputeUnitLimitIx(), setComputeUnitPriceIx(), ...instructions];
  const fee =
    BASE_FEE_LAMPORTS +
    priorityFeeLamports(computeUnitLimitFor(instructions) + 300, PRIORITY_FEE_BY_CONGESTION.none);
  const signature = simulatedSignature();
  const request: ExecRequest = { feePayer, signature, instructions: all, feeLamports: fee };
  const slot = clock.slot;
  const now = clock.unixTimestamp;
  const outcome = executeTransaction(world, request, slot, now);
  if (!outcome.ok)
    throw new ChainError(
      failureDetail(outcome, "immediate", signature, outcome.reason !== "fee", clock.slot),
    );
  onApplied?.({ signature, request, slot, now });
  return outcome.results;
}
