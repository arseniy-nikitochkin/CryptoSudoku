/**
 * The stages of a live run (spec 8, "Under the hood", "In a live run"): a pure
 * function from the operation, the scheme and the time to a frame per stage.
 *
 * - The stub's load-prover and compute-witness stages drive the first prover
 *   stage; its prove stage is divided among the other prover stages by their
 *   placeholder shares; serialise drives the proof's stage. Between the
 *   stub's progress reports (about ten per stage) progress is smoothed by
 *   time, never past the next report.
 * - A real prover (devnet) reports only its start and its end (7.5): one
 *   `prove` step. Every prover stage follows a placeholder share of the time
 *   measured for the board size, the last holds until the proof is there,
 *   and the proof's stage then plays.
 * - Inline: the delivery stage follows the transaction up to "sent". The
 *   verifier's stages then play at a pace a person can follow; the last one
 *   holds until the transaction's result is known, and the verdict waits for
 *   it. A result that names a check made before the verifier (plan 2.3,
 *   checks 1 to 7) marks the verifier's stages as not reached.
 * - Chunked: the upload and each verification step follow their transactions
 *   through the track's `chunked` mapping.
 *
 * In a live run the stages are drawn, not computed: on the simulation the
 * stub prover and verifier perform none of them; on devnet the proof is made
 * and checked for real, and the drawings do not show its values.
 */

import { INSTRUCTIONS, type InstructionName } from "../../chain/program.ts";
import type { SchemeInfo } from "../../chain/schemes.ts";
import type { OperationView, StepView, TxView } from "../activity/model.ts";
import { operationTxs, proofSteps } from "../activity/model.ts";
import { failureText } from "../activity/narrator.ts";
import type { HoodPlan } from "./clock.ts";
import type {
  HoodOutcome,
  HoodTrack,
  HoodVariation,
  LiveFacts,
  StageFrame,
  StageStatus,
} from "./model.ts";
import { failureReason } from "./model.ts";

/** The verifier's stages play at this fraction of their lab duration. */
export const LIVE_VERIFIER_PACE = 0.6;

/** How long the verdict takes to appear once it is known. */
export const LIVE_VERDICT_MS = 900;

/** How long the statement shows before the prover starts, at most. */
const STATEMENT_MS = 900;

/** How long one stage of the delivery's transaction takes to draw. */
const TX_STEP_MS = 350;

/** A real prover: the first prover stage's placeholder share of the measured time. */
const FIRST_PROVER_SHARE = 0.2;

/** A real prover: how far its stages go by time alone before the proof is there. */
const BEFORE_PROOF = 0.97;

/** A real prover: how long the proof's stage plays once the proof is there. */
const PROOF_STAGE_MS = 900;

/** A live run's stages at one moment. */
export interface LiveResult {
  readonly frames: readonly StageFrame[];
  /** The stage to show now: the first active one, else the furthest reached. */
  readonly focus: number;
  /** The run is over and its verdict has played: the stages can be stepped through. */
  readonly ended: boolean;
  readonly outcome: HoodOutcome;
  readonly facts: LiveFacts;
  /**
   * What the drawings compute with: a wrong solution once the witness failed,
   * and a proof made for other public inputs once the verifier rejected it.
   */
  readonly variation: HoodVariation;
  /** The run as a plan, for stepping through it once it has ended. */
  readonly plan: HoodPlan;
  /** The frames still change with time alone, so the view keeps ticking. */
  readonly moving: boolean;
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A step's progress, smoothed by time between reports and never past the next report. */
export function smoothStep(step: StepView | undefined, now: number, fallbackMs: number): number {
  if (!step) return 0;
  if (step.finished) return step.finished.ok ? 1 : clamp01(step.fraction);
  const ms = num(step.detail.placeholderMs) ?? fallbackMs;
  if (ms <= 0) return clamp01(step.fraction);
  const ticks = Math.max(1, Math.min(10, Math.round(ms / 80)));
  const estimate = (now - step.startedAt) / ms;
  const cap = step.fraction + 1 / ticks;
  return clamp01(Math.max(step.fraction, Math.min(estimate, cap)));
}

/** Where a failing check sits against the verifier's check, in the instruction's catalogue order. */
export type CheckPlace = "before" | "verifier" | "after" | "unknown";

/**
 * Whether a failing check of a submit instruction comes before the verifier's
 * (plan 2.3, checks 1 to 7: mode, expiry, refunded, free slot, scheme, existing
 * winner record, the token accounts, the public inputs), is the verifier's, or comes after it.
 */
export function checkPlace(instruction: string | null, checkId: string | null): CheckPlace {
  if (!checkId) return "unknown";
  if (checkId === "verify" || checkId === "verify-step") return "verifier";
  const spec = instruction ? INSTRUCTIONS[instruction as InstructionName] : undefined;
  const checks = spec?.checks ?? INSTRUCTIONS.submit_proof_sol.checks;
  const at = checks.findIndex((c) => c.id === checkId);
  const verify = checks.findIndex((c) => c.id === "verify");
  if (at < 0 || verify < 0) return "unknown";
  return at < verify ? "before" : "after";
}

/** The failing check of a transaction, from its reported checks, else from its error. */
function failingCheck(tx: TxView | null, op: OperationView): CheckPlace {
  if (tx) {
    for (const list of Object.values(tx.checks)) {
      const failed = list.find((c) => c.status === "fail" || c.status === "inferred-fail");
      if (failed) return checkPlace(failed.instruction, failed.checkId);
    }
    const error = tx.failure?.error;
    if (error?.kind === "program") return checkPlace(error.instruction, error.checkId);
  }
  const error = op.finished?.error;
  if (error?.kind === "program" || error?.kind === "precheck")
    return checkPlace(error.instruction, error.checkId);
  return "unknown";
}

const TX_ORDER = ["built", "awaiting-signature", "signed", "sent"] as const;
const TX_LEVEL: Readonly<Record<string, number>> = {
  built: 0.3,
  "awaiting-signature": 0.45,
  signed: 0.65,
  sent: 1,
};

/** A transaction's way up to "sent", eased over a short time after each of its stages. */
function txProgress(tx: TxView | null, now: number): number {
  if (!tx?.stage) return 0.1;
  const level = TX_LEVEL[tx.stage] ?? 1;
  const mark = tx.stages[tx.stage];
  const before = TX_ORDER[TX_ORDER.indexOf(tx.stage as (typeof TX_ORDER)[number]) - 1];
  const from = before ? (TX_LEVEL[before] ?? 0.1) : 0.1;
  if (!mark) return level;
  return from + (level - from) * clamp01((now - mark.at) / TX_STEP_MS);
}

/** When a transaction's result was learned: processed, or the operation's end. */
function resultTime(tx: TxView | null, op: OperationView): number {
  return tx?.stages.processed?.at ?? op.finished?.at ?? op.lastAt;
}

/** Whether the program itself refused the transaction, or the run when no transaction is given. */
function programRefused(tx: TxView | null | undefined, op: OperationView): boolean {
  return (tx?.failure?.error ?? op.finished?.error)?.kind === "program";
}

/** Whether a transaction was signed, in any of its attempts, so that it may have landed. */
function wasSigned(tx: TxView): boolean {
  return tx.signature !== null || tx.attempts.some((a) => a.signature !== null || a.sent !== null);
}

/**
 * What ended a run whose stages name no failing check, from the operation's
 * error. `last`: the transaction that records the winner and pays was signed.
 */
function endedBy(op: OperationView, last: boolean): NonNullable<HoodOutcome["failure"]> {
  const kind = op.finished?.error?.kind;
  if (op.status === "unknown" || kind === "outcome-unknown")
    return last ? "unknown" : "unknown-step";
  if (op.status === "cancelled" || kind === "cancelled") return "cancelled";
  if (kind === "wallet-rejected") return "declined";
  if (kind === "expired") return "not-landed";
  return "other";
}

type Frame = { status: StageStatus; progress: number };

/** The frame of each stage of a live run at `now`, in local milliseconds as the events' `at`. */
export function liveFrames<D>(
  track: HoodTrack<D>,
  op: OperationView,
  scheme: SchemeInfo | null,
  now: number,
): LiveResult {
  const stages = track.stages;
  const frames: Frame[] = stages.map(() => ({ status: "upcoming", progress: 0 }));
  const set = (i: number | undefined, status: StageStatus, progress: number) => {
    const f = i === undefined ? undefined : frames[i];
    if (f) {
      f.status = status;
      f.progress = clamp01(progress);
    }
  };
  const on = (side: string) => stages.flatMap((s, i) => (s.side === side ? [i] : []));
  const proverIdx = on("prover");
  const proofIdx = on("proof");
  const deliveryIdx = on("delivery");
  const verifierIdx = on("verifier");
  const verdict = Math.max(
    0,
    stages.findLastIndex((s) => s.side === "verdict"),
  );
  /** Stages whose later state the pacing below decides; never marked not reached early. */
  const paced = new Set<number>();

  const steps = proofSteps(op);
  const load = steps["load-prover"];
  const witness = steps["compute-witness"];
  const prove = steps.prove;
  const serialise = steps.serialise;
  const stub = scheme?.stub ?? null;
  const running = op.status === "running";
  // A real prover reports only its start and its end: one `prove` step, no stub stages.
  const startEnd = prove !== undefined && load === undefined && witness === undefined;

  let moving = running;
  let failure: HoodOutcome["failure"] = null;
  let failedStage: string | null = null;
  let verdictFrom: number | null = null;
  /** The verifier rejected the proof: drawn as a proof made for other public inputs. */
  let rejected = false;
  /** The transaction that records the winner and pays was signed: inline, the only one. */
  let lastSigned = true;
  /** Chunked: the transactions of each stage that has its own. */
  const stageTxs = new Map<number, readonly TxView[]>();
  const fail = (i: number | undefined, kind: NonNullable<HoodOutcome["failure"]>, p = 1) => {
    set(i, "failed", p);
    failedStage ??= i === undefined ? null : (stages[i]?.id ?? null);
    failure ??= kind;
  };

  // The statement, until the prover starts.
  const proverStarted = load !== undefined || witness !== undefined || startEnd;
  for (const i of on("statement")) {
    if (proverStarted || !running) set(i, "done", 1);
    else set(i, "active", (now - op.startedAt) / STATEMENT_MS);
  }

  if (startEnd) {
    // Every prover stage follows its placeholder share of the time measured for the board size.
    const ms = num(prove.detail.measuredMs) ?? stub?.proveMs ?? 1;
    const finished = prove.finished;
    const pR = finished
      ? finished.ok
        ? 1
        : clamp01((finished.at - prove.startedAt) / ms)
      : Math.min(BEFORE_PROOF, Math.max(0, (now - prove.startedAt) / ms));
    const rawShares = proverIdx.map((i, k) =>
      k === 0 ? 0 : Math.max(0, stages[i]?.proveShare ?? 0),
    );
    const restSum = rawShares.reduce((a, b) => a + b, 0);
    const shares = proverIdx.map((_, k) =>
      proverIdx.length === 1
        ? 1
        : k === 0
          ? FIRST_PROVER_SHARE
          : restSum > 0
            ? ((rawShares[k] ?? 0) / restSum) * (1 - FIRST_PROVER_SHARE)
            : (1 - FIRST_PROVER_SHARE) / (proverIdx.length - 1),
    );
    let from = 0;
    proverIdx.forEach((i, k) => {
      const share = shares[k] ?? 0;
      const local = share > 0 ? (pR - from) / share : 1;
      const last = k === proverIdx.length - 1;
      if (finished?.ok === false && pR >= from && (pR < from + share || last))
        fail(i, "other", local);
      else if (finished?.ok) set(i, "done", 1);
      else if (local >= 1 && !last) set(i, "done", 1);
      else if (pR >= from && !finished) set(i, "active", Math.min(local, 1));
      from += share;
    });
    // The proof's stage plays once the proof is there.
    const at = finished?.ok ? finished.at : null;
    proofIdx.forEach((i, k) => {
      if (at === null) return;
      const part = 1 / proofIdx.length;
      const local = ((now - at) / PROOF_STAGE_MS - k * part) / part;
      if (local >= 1 || !running) set(i, "done", 1);
      else if (local > 0) set(i, "active", local);
    });
  }

  // The first prover stage: loading the prover, then the witness.
  const first = startEnd ? undefined : proverIdx[0];
  const proverStopped = witness?.finished?.ok === false || load?.finished?.ok === false;
  // The board is checked before proving starts (spec 8 "Solving", 5.5), on devnet by the SDK and
  // on the simulation by the gateway: a solution it refuses has no witness either.
  const refusal = op.finished?.error;
  const boardRefused =
    !proverStarted &&
    refusal?.kind === "precheck" &&
    (refusal.error === "InvalidSolution" || refusal.error === "InvalidSolutionLength");
  /** The solution has no witness; a prover cancelled in the same steps says nothing about it. */
  const witnessFailed = (proverStopped && op.status !== "cancelled") || boardRefused;
  if (proverIdx[0] !== undefined && boardRefused) fail(proverIdx[0], "wrong-solution");
  if (first !== undefined && proverStarted) {
    const wL = num(load?.detail.placeholderMs) ?? stub?.loadProverMs ?? 1;
    const wW = num(witness?.detail.placeholderMs) ?? stub?.witnessMs ?? 1;
    const p = (smoothStep(load, now, wL) * wL + smoothStep(witness, now, wW) * wW) / (wL + wW);
    if (witnessFailed) fail(first, "wrong-solution");
    else if (proverStopped) fail(first, "other", p);
    else if (witness?.finished?.ok) set(first, "done", 1);
    else set(first, "active", p);
  }

  // The other prover stages share the proving stage, in placeholder shares.
  const rest = startEnd ? [] : proverIdx.slice(1);
  const shares = rest.map((i) => Math.max(0, stages[i]?.proveShare ?? 0));
  const sum = shares.reduce((a, b) => a + b, 0);
  const norm = sum > 0 ? shares.map((s) => s / sum) : rest.map(() => 1 / rest.length);
  const pP = smoothStep(prove, now, stub?.proveMs ?? 1);
  let start = 0;
  rest.forEach((i, k) => {
    const share = norm[k] ?? 0;
    const local = share > 0 ? (pP - start) / share : 1;
    if (prove) {
      if (prove.finished?.ok === false && pP >= start && pP < start + share)
        fail(i, "other", local);
      else if (prove.finished?.ok || local >= 1) set(i, "done", 1);
      else if (pP >= start) set(i, "active", local);
    }
    start += share;
  });

  // The proof's stage: serialising.
  const pS = smoothStep(serialise, now, stub?.serialiseMs ?? 1);
  (startEnd ? [] : proofIdx).forEach((i, k) => {
    const part = 1 / proofIdx.length;
    const local = (pS - k * part) / part;
    if (!serialise) return;
    if (serialise.finished?.ok === false && local < 1) fail(i, "other", local);
    else if (serialise.finished?.ok || local >= 1) set(i, "done", 1);
    else if (pS >= k * part) set(i, "active", local);
  });

  const txs = operationTxs(op);
  const generated = op.proof?.generated ?? null;
  const facts: { -readonly [K in keyof LiveFacts]: LiveFacts[K] } = {
    scheme,
    stub: op.simulated,
    proofBytes: generated?.bytes ?? null,
    txBytes: null,
    txMaxBytes: null,
    computeUnits: null,
    chunks: null,
    verifySteps: null,
    result: null,
    proof: op.proof,
  };

  if (track.delivery === "chunked" && track.chunked) {
    const map = track.chunked;
    const open = txs.find((t) => t.label === "open-proof-buffer") ?? null;
    const finish = txs.find((t) => t.label === "submit-buffered-proof") ?? null;
    // Without its `tx.built` a transaction has no label, as when devnet reported no send for it: it
    // may be the one that pays.
    lastSigned = txs.some((t) => (t === finish || t.label === null) && wasSigned(t));
    const proof = op.proof;
    const chunkTotal = proof?.chunkTotal || generated?.chunks || 0;
    const counts = proof?.chunkCounts;
    facts.chunks = chunkTotal > 0 ? { confirmed: counts?.confirmed ?? 0, total: chunkTotal } : null;
    const upload = stages.findIndex((s) => s.id === map.upload);
    stageTxs.set(
      upload,
      txs.filter((t) => t === open || t.chunkIndex !== null),
    );
    if (upload >= 0 && (open || generated)) {
      const openPart = open ? (open.status === "succeeded" ? 1 : txProgress(open, now)) : 0;
      const p =
        (openPart + (counts?.confirmed ?? 0) + 0.5 * (counts?.written ?? 0)) /
        Math.max(1, 1 + chunkTotal);
      // The upload comes before every verification step, so the program's refusal here does too.
      if ((counts?.failed ?? 0) > 0 || open?.status === "failed")
        fail(upload, programRefused(open, op) ? "refused" : "other", p);
      else if (chunkTotal > 0 && (counts?.confirmed ?? 0) >= chunkTotal) set(upload, "done", 1);
      else set(upload, "active", p);
    }
    const verifyTotal = proof?.verifyTotal || scheme?.stub.verifyTransactions || 0;
    const verifySteps = proof?.verifySteps ?? [];
    facts.verifySteps =
      verifyTotal > 0
        ? {
            confirmed: verifySteps.filter((s) => s.stage === "confirmed").length,
            total: verifyTotal,
          }
        : null;
    const groups = new Map<string, number[]>();
    for (let j = 0; j < verifyTotal; j++) {
      const id = map.verifyStage(j, verifyTotal);
      groups.set(id, [...(groups.get(id) ?? []), j]);
    }
    for (const [id, list] of groups) {
      const i = stages.findIndex((s) => s.id === id);
      if (i < 0) continue;
      stageTxs.set(
        i,
        txs.filter((t) => t.verifyIndex !== null && list.includes(t.verifyIndex)),
      );
      let score = 0;
      let seen = false;
      let failedStep: CheckPlace | null = null;
      for (const j of list) {
        const s = verifySteps[j];
        if (!s) continue;
        seen = true;
        if (s.stage === "failed")
          failedStep ??= failingCheck(txs.find((t) => t.id === s.txId) ?? null, op);
        score += s.stage === "confirmed" ? 1 : s.stage === "passed" ? 0.7 : 0.3;
      }
      const p = score / list.length;
      if (failedStep) {
        // A step's transaction can also be lost or not signed, which says nothing about the proof.
        rejected ||= failedStep === "verifier";
        fail(i, failedStep === "verifier" ? "copied-proof" : "other", p);
      } else if (seen && p >= 1) set(i, "done", 1);
      else if (seen) set(i, "active", p);
    }
    const fin = stages.findIndex((s) => s.id === map.finish);
    stageTxs.set(fin, finish ? [finish] : []);
    if (fin >= 0 && finish) {
      if (finish.status === "succeeded") set(fin, "done", 1);
      else if (finish.status === "failed") {
        const atVerifier = failingCheck(finish, op) === "verifier";
        rejected ||= atVerifier;
        fail(
          fin,
          atVerifier ? "copied-proof" : programRefused(finish, op) ? "refused-after" : "other",
        );
      } else set(fin, "active", txProgress(finish, now));
    }
    facts.txBytes = finish?.sizeBytes ?? null;
    facts.txMaxBytes = finish?.maxSizeBytes ?? null;
    if (!running) verdictFrom = op.finished?.at ?? op.lastAt;
  } else {
    const tx =
      txs.find((t) => t.label === "submit-proof") ??
      (generated ? (txs[txs.length - 1] ?? null) : null);
    facts.txBytes = tx?.sizeBytes ?? null;
    facts.txMaxBytes = tx?.maxSizeBytes ?? null;
    facts.computeUnits = tx?.computeUnits ?? tx?.failure?.computeUnits ?? null;
    const unsent =
      tx?.status === "failed" &&
      (tx.failure?.stage === "build" || tx.failure?.stage === "signature");
    if (generated !== null || tx !== null) {
      for (const i of deliveryIdx) {
        if (unsent) fail(i, "other");
        else if (tx && (tx.stages.sent || tx.status !== "pending")) set(i, "done", 1);
        else set(i, "active", txProgress(tx, now));
      }
    }

    // The verifier's stages play from the moment the transaction is sent.
    const known = tx !== null && tx.status !== "pending";
    const t0 = tx?.stages.sent?.at ?? (known ? resultTime(tx, op) : null);
    const place = tx?.status === "failed" ? failingCheck(tx, op) : null;
    const refused = place === "before" || place === "unknown";
    rejected ||= known && place === "verifier";
    const failsAt = (() => {
      const at = stages.findIndex((s) => s.id === track.failsAt["copied-proof"]);
      return verifierIdx.includes(at) ? at : verifierIdx[verifierIdx.length - 1];
    })();
    if (t0 !== null && !unsent) {
      let offset = 0;
      let stopped = false;
      const lastVerifier = verifierIdx[verifierIdx.length - 1];
      for (const i of verifierIdx) {
        paced.add(i);
        const d = (stages[i]?.labMs ?? 0) * LIVE_VERIFIER_PACE;
        const played = d > 0 ? (now - t0 - offset) / d : 1;
        offset += d;
        if (known && refused) set(i, "not-reached", 0);
        else if (stopped) set(i, "not-reached", 0);
        else if (played <= 0) set(i, "upcoming", 0);
        else if (played < 1) set(i, "active", played);
        else if (!known && i === lastVerifier) set(i, "active", 1);
        else if (known && place === "verifier" && i === failsAt) {
          fail(i, "copied-proof");
          stopped = true;
        } else set(i, "done", 1);
      }
      const end = t0 + offset;
      if (known && refused) {
        // Without a named check, the transaction may never have reached the program.
        failure ??= place === "before" ? "refused" : "other";
        verdictFrom = resultTime(tx, op);
      } else if (known && now >= end) {
        verdictFrom = Math.max(end, resultTime(tx, op));
        if (place === "after") failure ??= "refused-after";
      }
      if (!known || now < end) moving = true;
    } else if (!running) {
      verdictFrom = op.finished?.at ?? op.lastAt;
    }
  }

  // A run that stopped in the browser, before any transaction, or for a reason not drawn above.
  if (!running && verdictFrom === null && (op.status !== "succeeded" || txs.length === 0))
    verdictFrom = op.finished?.at ?? op.lastAt;
  if (!running && op.status !== "succeeded") failure ??= "other";
  if (failure === "other") failure = endedBy(op, lastSigned);
  const unknown = failure === "unknown" || failure === "unknown-step";
  const fails = failure !== null && !unknown;

  // The verdict.
  if (verdictFrom !== null) {
    const p = (now - verdictFrom) / LIVE_VERDICT_MS;
    if (p >= 1) set(verdict, unknown ? "unknown" : fails ? "failed" : "done", 1);
    else {
      set(verdict, "active", Math.max(0, p));
      moving = true;
    }
  }

  // Stages the run can no longer reach.
  if (!running && fails) {
    frames.forEach((f, i) => {
      if (i !== verdict && !paced.has(i) && f.status === "upcoming") set(i, "not-reached", 0);
    });
  }

  // Not known whether a transaction landed: nor, then, whether its stages happened. Inline, that is
  // every stage of the verifier, also those already played.
  if (unknown) {
    frames.forEach((f, i) => {
      if (i === verdict || (f.status === "done" && !paced.has(i))) return;
      const own = stageTxs.get(i);
      const isOpen = (t: TxView) => wasSigned(t) && t.status !== "succeeded";
      const open = !own || own.some(isOpen) || txs.some((t) => t.label === null && isOpen(t));
      set(i, open ? "unknown" : "not-reached", 0);
    });
  }

  const last = frames[verdict]?.status;
  const ended = !running && (last === "done" || last === "failed" || last === "unknown");
  if (ended) moving = false;

  let focus = frames.findIndex((f) => f.status === "active");
  if (focus < 0) {
    focus = 0;
    frames.forEach((f, i) => {
      if (f.status === "done" || f.status === "failed" || (i === verdict && ended)) focus = i;
    });
  }

  const error = op.finished?.error ?? null;
  const reason =
    failure === null
      ? null
      : witnessFailed
        ? failureReason(track, "wrong-solution", null)
        : error
          ? failureText(error)
          : unknown
            ? "It is not known whether the transaction landed."
            : "The run stopped before it finished.";
  facts.result = running
    ? null
    : failure === null
      ? "Accepted: the winner record is created and one prize is paid."
      : reason;

  return {
    frames,
    focus,
    ended,
    outcome: { failedStage: unknown ? null : failedStage, failure, reason },
    facts,
    variation: witnessFailed ? "wrong-solution" : rejected ? "copied-proof" : "valid",
    plan: livePlan(frames, verdict, fails),
    moving,
  };
}

/** The run as a plan: the stages it reached, in order, then the verdict. */
function livePlan(frames: readonly StageFrame[], verdict: number, fails: boolean): HoodPlan {
  const path: number[] = [];
  const notReached: number[] = [];
  const notKnown: number[] = [];
  let failing: number | null = null;
  frames.forEach((f, i) => {
    if (f.status === "unknown") notKnown.push(i);
    if (i === verdict || f.status === "unknown") return;
    if (f.status === "done" || f.status === "failed") path.push(i);
    else notReached.push(i);
    if (f.status === "failed" && failing === null) failing = i;
  });
  path.push(verdict);
  return { path, failing, notReached, notKnown, verdict, fails };
}
