/**
 * Helpers of the STARK tests (spec 8, "Under the hood"): real simulated STARK
 * proof runs on a board of any size, with their events retimed to a fixed
 * spacing, and a way to cut one at the transaction that checks the proof and make it
 * fail. The shared helpers do the rest.
 */

import { expect } from "vitest";
import { type ChainEvent, createMemorySolutionStore, schemeByKey } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { starkTrack } from "../../src/features/hood/stark/track.ts";
import { createInput, puzzle } from "../helpers/sim.ts";
import { BASE, type ProofRun, type Snapshot, SPACING } from "./helpers.tsx";

export interface StarkRunOptions {
  /** Cells per box side: 2 for 4x4, 3 for 9x9. */
  boxSide?: 2 | 3;
  /** A wrong solution: one cell repeats a value. */
  wrong?: boolean;
  /** The bounty has expired when the proof is sent. */
  expire?: boolean;
}

/** A real STARK "prove and submit" on a fresh simulated chain, retimed to 40 ms between events. */
export async function starkRun(options: StarkRunOptions = {}): Promise<ProofRun> {
  const boxSide = options.boxSide ?? 2;
  const gw: SimulatedGateway = await createSimulatedGateway({
    persist: false,
    bots: false,
    solutionStore: createMemorySolutionStore(),
    proverTimeScale: 0.05,
  });
  try {
    gw.simulation.setSpeed(16);
    const raw: ChainEvent[] = [];
    gw.subscribe((e) => raw.push(e));
    const creator = await gw.simulation.addDemoSigner("creator");
    const solver = await gw.simulation.addDemoSigner("solver");
    const scheme = schemeByKey("stark-plonky3");
    const p = puzzle(boxSide, 9);
    const made = await gw.createBounty(
      createInput(p, {
        mode: "proof",
        scheme: scheme.id,
        winners: 2,
        schedule: { expiresIn: 3_600 },
      }),
      { signer: creator },
    );
    if (options.expire) await gw.simulation.jumpTo(made.bounty, "expiry");
    const solution = options.wrong ? repeated(p.solution, p.givens) : p.solution;
    const startedAt = raw.length;
    let error: unknown = null;
    await gw
      // A refusal by a check before the verifier reaches the program only when the gateway's own
      // early checks (7.5) are skipped; a wrong solution is refused before anything is sent.
      .proveAndSubmit(
        { bounty: made.bounty, solution },
        { signer: solver, unchecked: options.expire === true },
      )
      .catch((e: unknown) => {
        error = e;
      });
    const events = raw.map((e, i) => ({ ...e, at: BASE + i * SPACING }));
    const start = events.findIndex(
      (e, i) =>
        i >= startedAt && e.type === "operation.started" && e.operation.kind === "prove-and-submit",
    );
    return {
      events,
      start,
      scheme,
      bounty: made.bounty,
      board: { boxSide, givens: p.givens, solution } as ProofRun["board"],
      error,
    };
  } finally {
    gw.dispose();
  }
}

/** A board that repeats a value: the first empty cell takes the value of the cell after it. */
function repeated(solution: Uint8Array, givens: Uint8Array): Uint8Array {
  const out = solution.slice();
  const cell = givens.findIndex((g, i) => g === 0 && (out[i + 1] ?? 0) !== out[i]);
  out[cell] = out[cell + 1] as number;
  return out;
}

/** The first event index, from the run's start, that `match` accepts; -1 if none. */
export const indexOf = (run: ProofRun, match: (e: ChainEvent) => boolean): number =>
  run.events.findIndex((e, i) => i >= run.start && match(e));

/** True for the `chunk` event of chunk `index` at `stage`. */
export const chunkAt =
  (index: number, stage: "queued" | "sending" | "written" | "confirmed" | "failed") =>
  (e: ChainEvent): boolean =>
    e.type === "chunk" && e.index === index && e.stage === stage;

/**
 * The events up to and including the `n`th chunk to be confirmed (from 1). Chunks go up a few at a
 * time, so which chunk is `n`th is the run's business: "n confirmed" is counted, not named.
 */
export function throughChunks(run: ProofRun, n: number): ChainEvent[] {
  let seen = 0;
  const at = run.events.findIndex((e, i) => {
    if (i < run.start || e.type !== "chunk" || e.stage !== "confirmed") return false;
    seen += 1;
    return seen === n;
  });
  if (at < 0) throw new Error(`fewer than ${n} chunks were confirmed`);
  return run.events.slice(0, at + 1);
}

/** True for the first `tx.built` of a transaction of `label`. */
export const txBuilt =
  (label: string) =>
  (e: ChainEvent): boolean =>
    e.type === "tx.built" && e.label === label;

/** The id of the transaction that checks the uploaded proof: the first built as `submit-proof`. */
function submitTxId(run: ProofRun): string {
  const e = run.events.find((x) => x.type === "tx.built" && x.label === "submit-proof");
  if (e?.type !== "tx.built") throw new Error("no submit-proof transaction");
  return e.txId;
}

/** True for the `tx.sent` event of the transaction that checks the uploaded proof. */
export const submitSent =
  (run: ProofRun) =>
  (e: ChainEvent): boolean =>
    e.type === "tx.sent" && e.txId === submitTxId(run);

/**
 * The run cut so that the transaction that checks the proof is refused by the verifier: every
 * event up to its being sent, then the check `verify` failing with `InvalidProof`, the transaction
 * failed and the operation failed. The simulation does not refuse an honest run's proof on its own,
 * so this is the shape a real refusal takes (a failed program check, a landed transaction),
 * written out. One transaction carries all four groups of checks (spec 8), so the refusal does
 * not say which group failed.
 */
export function withFailedSubmit(run: ProofRun): ChainEvent[] {
  const txId = submitTxId(run);
  const sent = run.events.findIndex((e) => e.type === "tx.sent" && e.txId === txId);
  if (sent < 0) throw new Error("the submit transaction was never sent");
  const kept = run.events.slice(0, sent + 1);
  const last = kept[kept.length - 1] as ChainEvent;
  const operationId = last.operationId;
  let seq = last.seq;
  let at = last.at;
  const next = <T extends object>(body: T) => {
    seq += 1;
    at += SPACING;
    return {
      seq,
      at,
      slot: last.slot,
      unixTimestamp: last.unixTimestamp,
      operationId,
      simulated: true,
      ...body,
    } as unknown as ChainEvent;
  };
  const error = {
    kind: "program",
    error: "InvalidProof",
    code: null,
    instruction: "submit_uploaded_proof_sol",
    instructionIndex: 0,
    checkId: "verify",
    landed: true,
    txId,
    signature: "synthetic",
    slot: last.slot,
  } as const;
  return [
    ...kept,
    next({
      type: "check",
      txId,
      run: "execution",
      instructionIndex: 0,
      instruction: "submit_uploaded_proof_sol",
      checkId: "verify",
      kind: "state",
      status: "fail",
      error: "InvalidProof",
    }),
    next({
      type: "tx.failed",
      txId,
      signature: "synthetic",
      landedSlot: last.slot,
      landed: true,
      stage: "execution",
      error,
      computeUnits: 508_802,
      feeLamports: 5_000n,
    }),
    next({
      type: "operation.finished",
      kind: "prove-and-submit",
      outcome: "failed",
      error,
      result: null,
    }),
  ];
}

const ids = starkTrack.stages.map((s) => s.id);
/** The stub's proof is 47,092 bytes, in parts of 967 bytes (spec 15.17). */
export const CHUNKS = 49;
/** The four groups of the verifier's checks, each a stage (spec 8). */
export const VERIFIER_STAGES = [
  "verify-transcript",
  "verify-grinding",
  "verify-folds",
  "verify-paths",
] as const;

/**
 * What the page may show at each moment, set against what the chain had said by then: no stage is
 * ahead of the stub's stages or of the transactions it follows, and the stages go in order.
 */
export function expectFollowsTheStarkRun(snaps: readonly Snapshot[], withEvents = true) {
  expect(snaps.length).toBeGreaterThan(5);
  const has = (s: Snapshot, name: string) => !withEvents || s.events.has(name);
  const allSeen = (s: Snapshot, names: string[]) => names.every((n) => has(s, n));
  const chunkNames = Array.from({ length: CHUNKS }, (_, i) => `chunk:${i}:confirmed`);
  const restOfProver = [
    "lde",
    "trace-commitment",
    "quotient",
    "out-of-domain",
    "deep",
    "fri",
    "grinding",
    "queries",
  ];
  for (const s of snaps) {
    const at = (id: string) => s.stages[id] ?? "upcoming";
    const begun = (id: string) => at(id) !== "upcoming";
    // The first prover stage follows the stub's loading and witness stages.
    if (begun("trace")) expect(has(s, "step.started:load-prover")).toBe(true);
    if (at("trace") === "done") expect(has(s, "step.finished:compute-witness")).toBe(true);
    // The other prover stages divide its proving stage, one after the other.
    restOfProver.forEach((id, k) => {
      if (!begun(id)) return;
      expect(at("trace"), `${id} before the trace is done`).toBe("done");
      expect(has(s, "step.started:prove")).toBe(true);
      if (k > 0)
        expect(begun(restOfProver[k - 1] as string), `${id} before the stage before it`).toBe(true);
    });
    // The proof's stage follows serialising.
    if (begun("proof")) {
      expect(at("queries")).toBe("done");
      expect(has(s, "step.started:serialise")).toBe(true);
    }
    // The upload follows the opening and the parts' transactions: it cannot begin before the
    // proof exists, and is done only when every part is confirmed.
    if (begun("upload")) {
      expect(at("proof")).toBe("done");
      expect(has(s, "proof.generated")).toBe(true);
    }
    if (at("upload") === "done") expect(allSeen(s, chunkNames)).toBe(true);
    // The four groups of checks play once the one transaction that checks the proof is sent, and
    // each starts when the one before it is done.
    if (begun("verify-transcript")) {
      expect(at("upload")).toBe("done");
      expect(has(s, "tx.built:submit-proof")).toBe(true);
    }
    VERIFIER_STAGES.forEach((id, k) => {
      if (k > 0 && begun(id)) expect(at(VERIFIER_STAGES[k - 1] as string), id).toBe("done");
    });
    if (begun("verdict")) expect(at("verify-paths")).toBe("done");
    // The page waits for the transaction's result only while the verdict has not come, and the
    // last group of checks is never done before the result is there.
    if (s.waiting) {
      expect(at("verdict")).toBe("upcoming");
      expect(at("verify-paths")).not.toBe("done");
      expect(begun("verify-transcript"), "the checks play while the page waits").toBe(true);
    }
  }
  // Every stage was drawn, in the order of the stages.
  const firstSeen = ids.map((id) =>
    snaps.findIndex((s) => (s.stages[id] ?? "upcoming") !== "upcoming"),
  );
  expect(
    firstSeen.every((i) => i >= 0),
    `every stage was shown: ${firstSeen}`,
  ).toBe(true);
  expect([...firstSeen].sort((a, b) => a - b)).toEqual(firstSeen);
  // Every stage of the delivery and the checks was drawn while it happened.
  const sawActive = (id: string) => snaps.some((s) => s.stages[id] === "active");
  for (const id of ["upload", ...VERIFIER_STAGES])
    expect(sawActive(id), `${id} was drawn while it happened`).toBe(true);
  expect(snaps.at(-1)?.stages.verdict).toBe("done");
}
