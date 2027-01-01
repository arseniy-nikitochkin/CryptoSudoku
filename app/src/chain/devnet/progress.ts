/**
 * The SDK's progress reports (spec 7.2 "Progress") as chain events (spec 8
 * "Showing what happens on-chain", `events.ts`), for one operation.
 *
 * - "signed": `tx.signed` with the signing's number as the attempt. The first
 *   signature of a transaction waits until the transport sends it, and is
 *   preceded by `tx.built`, read from the message bytes sent (no
 *   `tx.built` when the message names an instruction the catalogue does not
 *   know, or when it never reached the transport). A second
 *   signature after an expiry is also `tx.resent` with the new attempt, its
 *   fee and no slot (a real network gives a block height, never shown as a
 *   slot), and takes the place of that attempt's `tx.sent`.
 * - "sent": `tx.sent`. An unchanged resend ("resent") is no new attempt and
 *   gives no event.
 * - "processed", "confirmed", "finalized": the stages, with the landed slot.
 * - "expired": `tx.expired`, with no slot.
 * - "failed": held until it is known to be final. The SDK signs again after a
 *   failure only when the compute limit ran out (it doubles the limit once):
 *   a new "signed" for the same transaction drops the held failure. Any
 *   report of another transaction, the outcome, or the end of the action
 *   makes it final: the checks its error maps to, as `inferred-fail`, then
 *   `tx.failed`.
 * - A transaction confirmed without a failure: every check of each of this
 *   program's instructions in the sent message, as `inferred-pass`, then
 *   `tx.confirmed`. A landed `reveal-and-claim` covers both instructions.
 *   The SDK reports a landed error right after the status that shows it,
 *   before any timer runs, so success is decided on a timer or at the end.
 *
 * - "proving": a `prove` step, with the scheme, the board size and the time
 *   measured for that size (spec 8 "Under the hood": the prover reports only
 *   its start and its end, and the stages follow placeholder shares of that
 *   time). "proved": the step finished, then `proof.generated` with the
 *   proving time and the proof's size. A proof that never came, because the
 *   action was cancelled or the prover failed, finishes the step as not ok
 *   when the action ends.
 *
 * - "uploaded" (a proof that is uploaded, 7.5): the first one starts an
 *   `upload-proof` step, each gives the share of the parts that the chain
 *   holds, and the step ends when it holds them all. The transactions that
 *   write parts give `chunk` events, their place read from the message sent.
 *   Many of them are in flight at once, so a report of one does not make the
 *   failure of another final.
 *
 * `tx.finalized` may come after `operation.finished`.
 */

import type { Address } from "@solana/kit";
import type { ProgressReport } from "@sudoku-bounty/sdk";
import type { ChainErrorDetail } from "../errors.ts";
import type {
  ChainEventInput,
  ChunkProgress,
  InstructionSummary,
  OperationKind,
  TxLabel,
} from "../events.ts";
import { INSTRUCTIONS, MAX_TRANSACTION_SIZE } from "../program.ts";
import { measuredFor, schemeById } from "../schemes.ts";
import {
  type MessageInstruction,
  nameInstruction,
  summarizeInstruction,
  uploadPart,
} from "./message.ts";
import type { SentMessage } from "./transport.ts";

type Failed = Extract<ProgressReport, { type: "failed" }>;
type Signed = Extract<ProgressReport, { type: "signed" }>;
type Proving = Extract<ProgressReport, { type: "proving" | "proved" }>;
type Uploaded = Extract<ProgressReport, { type: "uploaded" }>;

/** In a proof's run, the transactions that only move its bytes: none of them can win (7.5). */
const UPLOAD_LABELS: ReadonlySet<TxLabel> = new Set<TxLabel>([
  "open-proof-upload",
  "write-proof-upload",
  "close-proof-upload",
]);

/**
 * What became of the transactions an operation sent, for an error whose text
 * says that nothing was sent (`after-send.ts`).
 * - "none": nothing reached the transport, or every version that did was
 *   refused by its simulation, so nothing reached the chain;
 * - "landed": a version landed;
 * - "open": a version was sent and is not known to have expired;
 * - "expired": every version sent expired or was refused by its simulation,
 *   and at least one expired; `txId` is the transaction of the last one that
 *   expired, `attempts` the versions of it that were sent.
 */
export type SentFate =
  | { readonly kind: "none" }
  | { readonly kind: "landed" }
  | { readonly kind: "failed"; readonly txId: string; readonly attempts: number }
  | { readonly kind: "open" }
  | { readonly kind: "expired"; readonly txId: string; readonly attempts: number };

/** What the mapper needs from the gateway. */
export interface ProgressContext {
  readonly operationId: string;
  /** What the operation does: closing an upload is a proof run's clean-up, or the whole action. */
  readonly action: OperationKind;
  readonly program: Address;
  emit(event: ChainEventInput): void;
  instructionsOf(signature: string): readonly MessageInstruction[] | null;
  /** A transaction the transport sent, read from its message. */
  sentOf(signature: string): SentMessage | null;
  /** Hears each signature as the transport sends its transaction. */
  onSend(listener: (signature: string) => void): () => void;
  /** The error of a failure report. */
  failureDetail(report: Failed, slot: number | null): ChainErrorDetail;
}

interface TxState {
  readonly txId: string;
  /** Null until its first signature is reported. */
  label: TxLabel | null;
  attempt: number;
  signature: string;
  fee: bigint;
  computeUnits: number | null;
  landedSlot: number | null;
  /** The last attempt expired: the next signature is a resend. */
  expired: boolean;
  /** This attempt was shown as `tx.resent`, so its "sent" gives nothing. */
  resent: boolean;
  failure: Failed | null;
  /** A first signature whose `tx.signed` waits for the send, to follow `tx.built`. */
  held: Signed | null;
  confirmed: number | null;
  finalized: number | null;
  confirmedShown: boolean;
  finalizedShown: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Maps one operation's progress reports. */
export class ProgressMapper {
  private readonly txs = new Map<string, TxState>();
  private readonly bySignature = new Map<string, string>();
  private last: string | null = null;
  /** Signatures known not to land: expired, or refused by their simulation. */
  private readonly dead = new Map<string, "expired" | "refused">();
  /** Signatures confirmed on the chain: "ok", or "failed" when the transaction ended with an error. */
  private readonly landed = new Map<string, "ok" | "failed">();
  private readonly context: ProgressContext;
  private offSend: (() => void) | null;
  /** The `prove` step that runs, with when it started. */
  private proving: { readonly stepId: string; readonly startedAt: number } | null = null;
  private steps = 0;
  /** The proof's size, for the place of its parts. */
  private proofBytes = 0;
  /** The `upload-proof` step: how many parts the proof has, and whether it still runs. */
  private upload: {
    readonly stepId: string;
    readonly startedAt: number;
    readonly parts: number;
    open: boolean;
  } | null = null;

  constructor(context: ProgressContext) {
    this.context = context;
    this.offSend = context.onSend((signature) => {
      for (const tx of this.txs.values()) {
        if (tx.held?.signature === signature) this.release(tx, true);
      }
    });
  }

  /** The SDK's `onProgress`. */
  readonly onProgress = (report: ProgressReport): void => {
    try {
      this.handle(report);
    } catch (error) {
      console.error("progress mapping failed", error);
    }
  };

  /** The transaction of a signature, or the last one when none is given. */
  txIdOf(signature: string | null): string | null {
    return signature === null ? this.last : (this.bySignature.get(signature) ?? this.last);
  }

  /** Signatures made for a transaction. */
  attemptsOf(txId: string | null): number {
    return txId === null ? 0 : (this.txs.get(txId)?.attempt ?? 0);
  }

  /** Compute units the transaction of a signature used, as its processed report gave them. */
  computeUnitsOf(signature: string | null): number | null {
    if (signature === null) return null;
    const txId = this.bySignature.get(signature);
    return txId === undefined ? null : (this.txs.get(txId)?.computeUnits ?? null);
  }

  /**
   * The signatures the operation's outcome depends on, in order: every one, except, in a proof's
   * run, those of transactions that only move its bytes.
   */
  get signatures(): string[] {
    return [...this.bySignature.keys()].filter((s) => !this.movesBytes(s));
  }

  private labelOf(signature: string): TxLabel | null {
    return this.txs.get(this.bySignature.get(signature) ?? "")?.label ?? null;
  }

  private movesBytes(signature: string): boolean {
    if (this.context.action !== "prove-and-submit") return false;
    const label = this.labelOf(signature);
    return label !== null && UPLOAD_LABELS.has(label);
  }

  /** Transactions of this operation that landed without an error. */
  get landedCount(): number {
    return [...this.landed.values()].filter((how) => how === "ok").length;
  }

  /**
   * What a proof's run left of its upload: null when there was none, "closed" when the account was
   * closed again, "left" when it may still be there, also one that an earlier run had written.
   */
  get uploadLeft(): "left" | "closed" | null {
    const sent = [...this.bySignature.keys()].filter(
      (s) => this.movesBytes(s) && this.context.instructionsOf(s) !== null,
    );
    // Nothing is there when no upload was read and no transaction of it landed, or still can.
    const made = sent.some((s) => !this.dead.has(s) && this.landed.get(s) !== "failed");
    if (!made && this.upload === null) return null;
    const closed = sent.some(
      (s) => this.labelOf(s) === "close-proof-upload" && this.landed.get(s) === "ok",
    );
    return closed ? "closed" : "left";
  }

  /** What became of those `signatures` that reached the transport. */
  sentFate(): SentFate {
    const made = this.signatures;
    if (made.some((s) => this.landed.get(s) === "ok")) return { kind: "landed" };
    // `instructionsOf` is null only for a signature the transport never sent.
    const sent = made.filter((s) => this.context.instructionsOf(s) !== null);
    if (sent.some((s) => !this.dead.has(s) && !this.landed.has(s))) return { kind: "open" };
    const counted = (signature: string) => {
      const txId = this.bySignature.get(signature) ?? signature;
      return { txId, attempts: sent.filter((s) => this.bySignature.get(s) === txId).length };
    };
    const failed = sent.filter((s) => this.landed.get(s) === "failed").at(-1);
    if (failed !== undefined) return { kind: "failed", ...counted(sent.at(-1) ?? failed) };
    const expired = sent.filter((s) => this.dead.get(s) === "expired");
    const last = expired.at(-1);
    if (last === undefined) return { kind: "none" };
    return { kind: "expired", ...counted(last) };
  }

  /** Ends the operation's transactions: every held failure is final, every held confirmation shown. */
  flush(): void {
    this.offSend?.();
    this.offSend = null;
    this.endProving(false, {});
    for (const tx of this.txs.values()) {
      this.release(tx, false);
      this.settle(tx);
    }
    this.endUpload(false);
  }

  /** Shows a held first signature: `tx.built` when asked and the sent message is known, then `tx.signed`. */
  private release(tx: TxState, built: boolean): void {
    const report = tx.held;
    if (report === null) return;
    tx.held = null;
    const operationId = this.context.operationId;
    const sent = built ? this.context.sentOf(report.signature) : null;
    const instructions =
      sent?.instructions.map((ix) => summarizeInstruction(ix, this.context.program)) ?? [];
    if (sent !== null && instructions.every((ix): ix is InstructionSummary => ix !== null)) {
      this.emit({
        type: "tx.built",
        operationId,
        txId: tx.txId,
        label: report.label,
        attempt: report.signing,
        instructions,
        accountCount: sent.accounts,
        signatureCount: sent.signers,
        sizeBytes: sent.sizeBytes,
        maxSizeBytes: MAX_TRANSACTION_SIZE,
        computeUnitLimit: report.computeUnitLimit,
        priorityFeeMicroLamports: Number(report.priceMicroLamports),
        feeLamports: report.feeLamports,
        feePayer: report.feePayer,
        lastValidSlot: null,
      });
    }
    this.emit({
      type: "tx.signed",
      operationId,
      txId: tx.txId,
      attempt: report.signing,
      signature: report.signature,
    });
  }

  private emit(event: ChainEventInput): void {
    this.context.emit(event);
  }

  private state(txId: string): TxState {
    let tx = this.txs.get(txId);
    if (!tx) {
      tx = {
        txId,
        label: null,
        attempt: 0,
        signature: "",
        fee: 0n,
        computeUnits: null,
        landedSlot: null,
        expired: false,
        resent: false,
        failure: null,
        held: null,
        confirmed: null,
        finalized: null,
        confirmedShown: false,
        finalizedShown: false,
        timer: null,
      };
      this.txs.set(txId, tx);
    }
    return tx;
  }

  private handle(report: ProgressReport): void {
    if (report.type === "outcome") {
      this.flush();
      return;
    }
    if (report.type === "proving" || report.type === "proved") {
      this.prover(report);
      return;
    }
    if (report.type === "uploaded") {
      this.uploaded(report);
      return;
    }
    // A signature not sent by the time of its transaction's next report never reached the transport.
    const known = this.txs.get(report.txId);
    if (known) this.release(known, false);
    // A report of another transaction: the earlier ones' failures are final.
    const tx = this.state(report.txId);
    if (report.type === "signed") tx.label = report.label;
    for (const other of this.txs.values()) {
      if (other.txId === report.txId || other.failure === null) continue;
      // Parts of one proof are written side by side.
      if (other.label === "write-proof-upload" && tx.label === "write-proof-upload") continue;
      this.settle(other);
    }
    const operationId = this.context.operationId;
    const txId = tx.txId;
    switch (report.type) {
      case "signed": {
        const afterFailure = tx.failure !== null;
        // Signed again after a failure: that failure was not the end.
        tx.failure = null;
        tx.confirmed = null;
        tx.finalized = null;
        tx.landedSlot = null;
        tx.computeUnits = null;
        tx.attempt = report.signing;
        tx.signature = report.signature;
        tx.fee = report.feeLamports;
        this.bySignature.set(report.signature, txId);
        this.last = txId;
        const attempt = report.signing;
        if (attempt === 1) {
          tx.held = report;
          tx.resent = false;
          tx.expired = false;
          return;
        }
        this.emit({ type: "tx.signed", operationId, txId, attempt, signature: report.signature });
        tx.resent = attempt > 1 && (tx.expired || !afterFailure);
        if (tx.resent) {
          this.emit({
            type: "tx.resent",
            operationId,
            txId,
            attempt,
            signature: report.signature,
            priorityFeeMicroLamports: Number(report.priceMicroLamports),
            feeLamports: report.feeLamports,
            lastValidSlot: null,
            reason: "expired",
          });
        }
        tx.expired = false;
        return;
      }
      case "sent":
        this.chunk(tx, "sending");
        if (tx.resent) return;
        this.emit({
          type: "tx.sent",
          operationId,
          txId,
          attempt: Math.max(1, tx.attempt),
          signature: report.signature,
          preflight: report.preflight,
        });
        return;
      case "resent":
        return;
      case "processed": {
        // Not a landing yet: a processed transaction can still be dropped.
        tx.landedSlot = Number(report.slot);
        if (report.computeUnitsConsumed !== undefined) {
          tx.computeUnits = Number(report.computeUnitsConsumed);
        }
        this.chunk(tx, "written");
        this.emit({
          type: "tx.processed",
          operationId,
          txId,
          signature: report.signature,
          landedSlot: tx.landedSlot,
          computeUnits: tx.computeUnits,
          feeLamports: tx.fee,
        });
        return;
      }
      case "confirmed":
        if (!this.landed.has(report.signature)) this.landed.set(report.signature, "ok");
        tx.landedSlot = Number(report.slot);
        tx.confirmed = tx.landedSlot;
        if (tx.timer === null) {
          tx.timer = setTimeout(() => {
            tx.timer = null;
            if (tx.failure === null) this.settle(tx);
          }, 0);
        }
        return;
      case "finalized":
        if (!this.landed.has(report.signature)) this.landed.set(report.signature, "ok");
        if (tx.confirmedShown) {
          this.showFinalized(tx, Number(report.slot));
        } else {
          tx.finalized = Number(report.slot);
        }
        return;
      case "expired":
        this.dead.set(report.signature, "expired");
        tx.expired = true;
        this.chunk(tx, "queued");
        this.emit({
          type: "tx.expired",
          operationId,
          txId,
          attempt: Math.max(1, tx.attempt),
          signature: report.signature,
          lastValidSlot: null,
        });
        return;
      case "failed":
        if (report.signature !== null) {
          if (report.landed) this.landed.set(report.signature, "failed");
          else if (report.stage === "preflight") this.dead.set(report.signature, "refused");
        }
        tx.failure = report;
        if (report.signature !== null) this.bySignature.set(report.signature, txId);
        this.last = txId;
        return;
    }
  }

  /** The prover's start and end, which carry no transaction. */
  private prover(report: Proving): void {
    const operationId = this.context.operationId;
    if (report.type === "proving") {
      this.endProving(false, {});
      const stepId = `${operationId}/prove/${++this.steps}`;
      this.proving = { stepId, startedAt: Date.now() };
      const info = schemeById(report.scheme);
      const measuredMs = info ? measuredFor(info.figures.browserProvingTime, report.boxSide) : null;
      this.emit({
        type: "step.started",
        operationId,
        stepId,
        step: "prove",
        detail: {
          scheme: report.scheme,
          boxSide: report.boxSide,
          ...(measuredMs === null ? {} : { measuredMs }),
        },
        // The stages are drawn with placeholder shares of the measured time.
        placeholder: true,
      });
      return;
    }
    this.endProving(true, { bytes: report.proofBytes, provingMs: report.provingMs });
    this.proofBytes = report.proofBytes;
    const delivery = schemeById(report.scheme)?.delivery ?? "inline";
    this.emit({
      type: "proof.generated",
      operationId,
      scheme: report.scheme,
      bytes: report.proofBytes,
      stub: false,
      provingMs: report.provingMs,
      delivery,
      // How many parts is known with the first "uploaded" report.
      chunks: 0,
    });
  }

  /** How many of the proof's parts the chain holds, as read from it. */
  private uploaded(report: Uploaded): void {
    const operationId = this.context.operationId;
    if (this.upload === null) {
      const stepId = `${operationId}/upload`;
      this.upload = { stepId, startedAt: Date.now(), parts: report.parts, open: true };
      this.emit({
        type: "step.started",
        operationId,
        stepId,
        step: "upload-proof",
        detail: { chunks: report.parts, bytes: this.proofBytes },
        placeholder: false,
      });
    }
    if (!this.upload.open) return;
    this.emit({
      type: "step.progress",
      operationId,
      stepId: this.upload.stepId,
      step: "upload-proof",
      fraction: report.parts === 0 ? 1 : report.written / report.parts,
    });
    if (report.written >= report.parts) {
      // The writes were confirmed before this read: their events come first.
      for (const tx of this.txs.values())
        if (tx.label === "write-proof-upload" && tx.failure === null) this.settle(tx);
      this.endUpload(true);
    }
  }

  private endUpload(ok: boolean): void {
    const upload = this.upload;
    if (!upload?.open) return;
    upload.open = false;
    this.emit({
      type: "step.finished",
      operationId: this.context.operationId,
      stepId: upload.stepId,
      step: "upload-proof",
      ok,
      detail: { chunks: upload.parts },
      durationMs: Date.now() - upload.startedAt,
    });
  }

  /** The part a transaction writes, as it moves; nothing for a transaction that writes none. */
  private chunk(tx: TxState, stage: ChunkProgress["stage"]): void {
    if (tx.label !== "write-proof-upload" || this.upload === null) return;
    const part = (this.context.instructionsOf(tx.signature) ?? [])
      .map((ix) => uploadPart(ix, this.context.program))
      .find((found) => found !== null);
    if (!part || part.bytes === 0) return;
    const total = this.upload.parts;
    // Every part but the last has the same size.
    const last = part.offset + part.bytes >= this.proofBytes;
    this.emit({
      type: "chunk",
      operationId: this.context.operationId,
      txId: tx.txId,
      upload: null,
      index: last ? total - 1 : Math.floor(part.offset / part.bytes),
      total,
      offset: part.offset,
      bytes: part.bytes,
      stage,
    });
  }

  private endProving(ok: boolean, detail: Record<string, number>): void {
    const running = this.proving;
    if (running === null) return;
    this.proving = null;
    this.emit({
      type: "step.finished",
      operationId: this.context.operationId,
      stepId: running.stepId,
      step: "prove",
      ok,
      detail,
      durationMs: detail.provingMs ?? Date.now() - running.startedAt,
    });
  }

  /** Shows what is held for `tx`: a final failure, or a confirmation without one. */
  private settle(tx: TxState): void {
    if (tx.timer !== null) {
      clearTimeout(tx.timer);
      tx.timer = null;
    }
    const operationId = this.context.operationId;
    const failure = tx.failure;
    if (failure !== null) {
      tx.failure = null;
      const landedSlot = failure.landed ? tx.landedSlot : null;
      const error = this.context.failureDetail(failure, landedSlot);
      this.failedChecks(tx, failure, error);
      this.chunk(tx, "failed");
      this.emit({
        type: "tx.failed",
        operationId,
        txId: tx.txId,
        signature: failure.signature,
        landedSlot,
        landed: failure.landed,
        stage: failure.stage,
        error,
        computeUnits: failure.landed ? tx.computeUnits : null,
        feeLamports: failure.landed ? tx.fee : 0n,
      });
    } else if (tx.confirmed !== null && !tx.confirmedShown) {
      this.passedChecks(tx);
    }
    if (tx.confirmed !== null && !tx.confirmedShown) {
      tx.confirmedShown = true;
      if (failure === null) this.chunk(tx, "confirmed");
      this.emit({
        type: "tx.confirmed",
        operationId,
        txId: tx.txId,
        signature: tx.signature,
        landedSlot: tx.confirmed,
      });
    }
    if (tx.confirmedShown && tx.finalized !== null) this.showFinalized(tx, tx.finalized);
  }

  private showFinalized(tx: TxState, slot: number): void {
    if (tx.finalizedShown) return;
    tx.finalizedShown = true;
    tx.finalized = null;
    this.emit({
      type: "tx.finalized",
      operationId: this.context.operationId,
      txId: tx.txId,
      signature: tx.signature,
      landedSlot: slot,
    });
  }

  /** Every check of each of this program's instructions, inferred from success. */
  private passedChecks(tx: TxState): void {
    const instructions = this.context.instructionsOf(tx.signature) ?? [];
    instructions.forEach((instruction, instructionIndex) => {
      const named = nameInstruction(instruction, this.context.program);
      if (!named?.own) return;
      for (const check of INSTRUCTIONS[named.name].checks) {
        this.emit({
          type: "check",
          operationId: this.context.operationId,
          txId: tx.txId,
          run: "execution",
          instructionIndex,
          instruction: named.name,
          checkId: check.id,
          kind: check.kind,
          status: "inferred-pass",
          error: null,
        });
      }
    });
  }

  /** The checks a failure's error maps to, inferred from it. */
  private failedChecks(tx: TxState, failure: Failed, error: ChainErrorDetail): void {
    if (error.kind !== "program" || error.checkId === null) return;
    const instruction = error.instruction;
    if (!(instruction in INSTRUCTIONS)) return;
    const name = instruction as keyof typeof INSTRUCTIONS;
    for (const check of INSTRUCTIONS[name].checks) {
      if (check.error !== error.error && !check.otherErrors.includes(error.error)) continue;
      this.emit({
        type: "check",
        operationId: this.context.operationId,
        txId: tx.txId,
        run: failure.stage === "preflight" ? "preflight" : "execution",
        instructionIndex: error.instructionIndex,
        instruction: name,
        checkId: check.id,
        kind: check.kind,
        status: "inferred-fail",
        error: error.error,
      });
    }
  }
}
