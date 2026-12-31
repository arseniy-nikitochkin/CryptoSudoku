/**
 * Helpers of the PLONK tests (spec 8, "Under the hood"): real simulated PLONK
 * proof runs on a board of any size, with their events retimed to a fixed
 * spacing, a way to cut one so the verifier refuses the proof, and the
 * ordering a page must keep. The shared helpers do the rest.
 */

import { expect } from "vitest";
import { type ChainEvent, createMemorySolutionStore, schemeByKey } from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
import { createInput, puzzle } from "../helpers/sim.ts";
import { BASE, type ProofRun, type Snapshot, SPACING } from "./helpers.tsx";

export const PLONK_IDS = plonkTrack.stages.map((s) => s.id);

export interface PlonkRunOptions {
  /** Cells per box side: 2 for 4x4, 3 for 9x9. */
  boxSide?: 2 | 3;
  /** A wrong solution: one cell repeats a value. */
  wrong?: boolean;
  /** The bounty has expired when the proof is sent. */
  expire?: boolean;
  /** The same wallet proves twice; the run returned is the second. */
  again?: boolean;
}

/** A real PLONK "prove and submit" on a fresh simulated chain, retimed to 40 ms between events. */
export async function plonkRun(options: PlonkRunOptions = {}): Promise<ProofRun> {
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
    const scheme = schemeByKey("plonk-gnark");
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
    if (options.again) {
      await gw.proveAndSubmit({ bounty: made.bounty, solution: p.solution }, { signer: solver });
    }
    if (options.expire) await gw.simulation.jumpTo(made.bounty, "expiry");
    const solution = options.wrong ? repeated(p.solution, p.givens) : p.solution;
    const startedAt = raw.length;
    let error: unknown = null;
    await gw
      // A refusal by a check before the verifier reaches the program only when the gateway's own
      // early checks (7.5) are skipped; a wrong solution is refused before anything is sent.
      .proveAndSubmit(
        { bounty: made.bounty, solution },
        { signer: solver, unchecked: options.expire === true || options.again === true },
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

/** The index of the event of the run's `submit-proof` transaction `match` accepts. */
export function submitTx(run: ProofRun): string {
  const built = run.events.find((e) => e.type === "tx.built" && e.label === "submit-proof");
  if (built?.type !== "tx.built") throw new Error("the run built no submit-proof transaction");
  return built.txId;
}

/**
 * The run cut so that the verifier refuses the proof: every event up to the
 * submit transaction being sent, then the verifier's check `verify` failing
 * with `InvalidProof`, the transaction failed and the operation failed. The
 * simulation does not refuse an honest proof on its own, so this is the shape
 * a real refusal takes (a failed program check, a landed transaction), written
 * out.
 */
export function withRejectedProof(run: ProofRun): ChainEvent[] {
  const txId = submitTx(run);
  const sent = run.events.findIndex((e) => e.type === "tx.sent" && e.txId === txId);
  if (sent < 0) throw new Error("the proof's transaction was never sent");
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
    instruction: "submit_proof_sol",
    instructionIndex: 2,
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
      instructionIndex: 2,
      instruction: "submit_proof_sol",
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
      computeUnits: 900_000,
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

/** The checks that make a live PLONK run's stages "follow" the stub's and the transaction's: held at every snapshot. */
export function expectFollowsThePlonkRun(snaps: readonly Snapshot[], withEvents = true) {
  expect(snaps.length).toBeGreaterThan(3);
  // Without the chain's events in reach (the walkthrough keeps its own), only the order is held.
  const has = (e: Snapshot, name: string) => !withEvents || e.events.has(name);
  const rounds = ["round-1", "round-2", "round-3", "round-4", "round-5"];
  for (const s of snaps) {
    const at = (id: string) => s.stages[id] ?? "upcoming";
    const begun = (id: string) => at(id) !== "upcoming";
    // The first prover stage follows the stub's loading and witness stages.
    if (begun("gates")) expect(has(s, "step.started:load-prover")).toBe(true);
    if (at("gates") === "done") expect(has(s, "step.finished:compute-witness")).toBe(true);
    // The rounds divide its proving stage, one after the other, in order.
    rounds.forEach((id, k) => {
      if (!begun(id)) return;
      expect(at("gates"), `${id} before the gate table is done`).toBe("done");
      expect(has(s, "step.started:prove")).toBe(true);
      if (k > 0)
        expect(begun(rounds[k - 1] as string), `${id} before the round before it`).toBe(true);
    });
    // The proof's stage follows serialising.
    if (begun("proof")) {
      expect(at("round-5")).toBe("done");
      expect(has(s, "step.started:serialise")).toBe(true);
    }
    if (begun("delivery")) expect(at("proof")).toBe("done");
    // The verifier's stages play once the transaction is sent, one after the other.
    if (begun("transcript")) {
      expect(at("delivery")).toBe("done");
      expect(has(s, "tx.sent")).toBe(true);
    }
    if (begun("combine")) expect(at("transcript")).toBe("done");
    if (begun("pairing")) expect(at("combine")).toBe("done");
    // The verdict waits for the result, and for the stages to play.
    if (begun("verdict")) {
      expect(at("pairing")).toBe("done");
      expect(has(s, "tx.processed")).toBe(true);
    }
  }
  // Every stage was drawn, in the order of the stages.
  const firstSeen = PLONK_IDS.map((id) =>
    snaps.findIndex((s) => (s.stages[id] ?? "upcoming") !== "upcoming"),
  );
  expect(
    firstSeen.every((i) => i >= 0),
    `every stage was shown: ${firstSeen}`,
  ).toBe(true);
  expect([...firstSeen].sort((a, b) => a - b)).toEqual(firstSeen);
  expect(snaps.at(-1)?.stages.verdict).toBe("done");
}
