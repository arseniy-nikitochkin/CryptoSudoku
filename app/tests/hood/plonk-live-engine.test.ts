/**
 * The stages of a live PLONK run (spec 8, "Under the hood", "In a live run"),
 * by the engine's pure function from the operation and the time to a frame per
 * stage. The operations come from real runs on the simulation with its stub
 * prover, cut at an exact event and retimed, so each moment is known.
 *
 * - The stub's loading and witness stages drive the first prover stage, the
 *   gate table.
 * - Its proving stage is divided among the five rounds, in order.
 * - Its serialising stage drives the proof's stage.
 * - An inline proof's verifier stages play once the transaction is sent, and
 *   the verdict waits for the transaction's result.
 * - A result that names a check made before the verifier (plan.md 2.3) marks
 *   the verifier's stages as not reached; a result that names the verifier's
 *   own check fails the pairing check.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import { LIVE_VERDICT_MS, liveFrames } from "../../src/features/hood/live.ts";
import { plonkTrack } from "../../src/features/hood/tracks/plonk/track.ts";
import {
  lastProveOp,
  type ProofRun,
  stepFinished,
  stepStarted,
  through,
  withProgress,
} from "./helpers.tsx";
import { PLONK_IDS, plonkRun, submitTx, withRejectedProof } from "./plonk-helpers.tsx";

// A loaded machine is slow: the time is not what is tested.
vi.setConfig({ testTimeout: 60_000 });

const ids = PLONK_IDS;
const ROUNDS = ["round-1", "round-2", "round-3", "round-4", "round-5"];
const PROVER = ["gates", ...ROUNDS];
const VERIFIER = ["transcript", "combine", "pairing"];

let good: ProofRun;
let expired: ProofRun;
let again: ProofRun;
let wrong: ProofRun;
beforeAll(async () => {
  good = await plonkRun();
  expired = await plonkRun({ expire: true });
  again = await plonkRun({ again: true });
  wrong = await plonkRun({ wrong: true });
}, 60_000);

/** The frames of a run cut to `events`, `after` ms after its last event. */
function at(run: ProofRun, events: ReturnType<typeof through>, after = 0) {
  const op = lastProveOp(events);
  return liveFrames(plonkTrack, op, run.scheme, op.lastAt + after);
}
const status = (r: ReturnType<typeof at>, id: string) => r.frames[ids.indexOf(id)]?.status;
const progress = (r: ReturnType<typeof at>, id: string) => r.frames[ids.indexOf(id)]?.progress ?? 0;
const statuses = (r: ReturnType<typeof at>, list: string[]) => list.map((id) => status(r, id));

const sent = (run: ProofRun) =>
  through(
    run,
    (e) =>
      e.type === "tx.sent" &&
      run.events.some(
        (b) => b.type === "tx.built" && b.txId === e.txId && b.label === "submit-proof",
      ),
  );

describe("the track and the run", () => {
  it("the run is a PLONK proof on the stub: it succeeds, and the track has the thirteen stages of spec 8", () => {
    expect(good.error).toBeNull();
    expect(good.scheme.system).toBe("plonk");
    expect(ids).toEqual([
      "statement",
      "gates",
      "round-1",
      "round-2",
      "round-3",
      "round-4",
      "round-5",
      "proof",
      "delivery",
      "transcript",
      "combine",
      "pairing",
      "verdict",
    ]);
    // One transaction verifies and pays: the run built exactly one submit-proof transaction.
    expect(
      good.events.filter((e) => e.type === "tx.built" && e.label === "submit-proof"),
    ).toHaveLength(1);
    expect(plonkTrack.delivery).toBe("inline");
  });
});

describe("the prover's stages follow the stub's stages", () => {
  it("a run that has only begun shows the statement and nothing else", () => {
    const r = at(
      good,
      through(
        good,
        (e) => e.type === "operation.started" && e.operation.kind === "prove-and-submit",
      ),
    );
    expect(status(r, "statement")).toBe("active");
    expect(ids.filter((id) => id !== "statement").map((id) => status(r, id))).toEqual(
      Array(ids.length - 1).fill("upcoming"),
    );
    expect(r.ended).toBe(false);
  });

  it("the gate table follows the loading of the prover, then the witness, and is done only when the witness is", () => {
    const loading = at(
      good,
      withProgress(through(good, stepStarted("load-prover")), "load-prover", 0.5),
    );
    expect(status(loading, "statement")).toBe("done");
    expect(status(loading, "gates")).toBe("active");
    expect(statuses(loading, [...ROUNDS, "proof"])).toEqual(Array(6).fill("upcoming"));

    const loaded = at(good, through(good, stepFinished("load-prover")));
    expect(status(loaded, "gates")).toBe("active");
    const computing = at(
      good,
      withProgress(through(good, stepStarted("compute-witness")), "compute-witness", 0.5),
    );
    expect(status(computing, "gates")).toBe("active");
    expect(progress(computing, "gates")).toBeGreaterThan(progress(loading, "gates"));

    const computed = at(good, through(good, stepFinished("compute-witness")));
    expect(status(computed, "gates")).toBe("done");
    expect(statuses(computed, ROUNDS)).toEqual(Array(5).fill("upcoming"));
  });

  it("the proving stage is divided among the five rounds, in order: each is active in its own part of it and the ones before are done", () => {
    const start = through(good, stepStarted("prove"));
    // The shares are fixed placeholders of 25, 20, 30, 10 and 15 percent: the middle of each part.
    const parts: Array<[number, string]> = [
      [0.125, "round-1"],
      [0.35, "round-2"],
      [0.6, "round-3"],
      [0.8, "round-4"],
      [0.925, "round-5"],
    ];
    for (const [fraction, active] of parts) {
      const r = at(good, withProgress(start, "prove", fraction));
      const k = ROUNDS.indexOf(active);
      expect(status(r, "gates"), `at ${fraction}`).toBe("done");
      expect(statuses(r, ROUNDS.slice(0, k)), `at ${fraction}`).toEqual(Array(k).fill("done"));
      expect(status(r, active), `at ${fraction}`).toBe("active");
      expect(statuses(r, ROUNDS.slice(k + 1)), `at ${fraction}`).toEqual(
        Array(ROUNDS.length - k - 1).fill("upcoming"),
      );
      expect(status(r, "proof")).toBe("upcoming");
    }
    // Every share is positive: a round's drawing goes further as proving does.
    const a = progress(at(good, withProgress(start, "prove", 0.05)), "round-1");
    const b = progress(at(good, withProgress(start, "prove", 0.2)), "round-1");
    expect(b).toBeGreaterThan(a);
    const done = at(good, through(good, stepFinished("prove")));
    expect(statuses(done, PROVER)).toEqual(Array(6).fill("done"));
    expect(status(done, "proof")).toBe("upcoming");
  });

  it("the proof's stage follows the serialising stage", () => {
    const start = through(good, stepStarted("serialise"));
    expect(status(at(good, start), "proof")).toBe("active");
    const half = at(good, withProgress(start, "serialise", 0.5));
    expect(status(half, "proof")).toBe("active");
    expect(progress(half, "proof")).toBeGreaterThan(
      progress(at(good, withProgress(start, "serialise", 0.1)), "proof"),
    );
    const done = at(good, through(good, stepFinished("serialise")));
    expect(status(done, "proof")).toBe("done");
  });
});

describe("an inline proof's verifier and verdict", () => {
  it("the delivery follows the transaction up to sent; the verifier waits until it is sent", () => {
    const built = at(
      good,
      through(good, (e) => e.type === "tx.built" && e.label === "submit-proof"),
    );
    expect(status(built, "delivery")).toBe("active");
    expect(statuses(built, VERIFIER)).toEqual(["upcoming", "upcoming", "upcoming"]);
    expect(status(at(good, sent(good)), "delivery")).toBe("done");
  });

  it("the verifier's stages play once the transaction is sent, one after the other, at a pace a person can follow", () => {
    const events = sent(good);
    // A stage takes seconds, not milliseconds: the first is still playing a second after the send.
    expect(statuses(at(good, events, 500), VERIFIER)).toEqual(["active", "upcoming", "upcoming"]);
    expect(status(at(good, events, 1_000), "transcript")).toBe("active");
    // Each stage is seconds long: some seconds after the send the first is done and the second plays.
    const later = at(good, events, 5_000);
    expect(status(later, "transcript")).toBe("done");
    expect(status(later, "combine")).toBe("active");
    expect(status(later, "pairing")).toBe("upcoming");
    const third = at(good, events, 9_000);
    expect(statuses(third, VERIFIER)).toEqual(["done", "done", "active"]);
  });

  it("the verdict waits for the result: with the result unknown, the stages having played, the verdict has not come", () => {
    const r = at(good, sent(good), 120_000);
    expect(statuses(r, VERIFIER)).toEqual(["done", "done", "active"]);
    expect(status(r, "verdict")).toBe("upcoming");
    expect(r.ended).toBe(false);
    expect(r.moving).toBe(true);
    expect(r.facts.result).toBeNull();
  });

  it("with the result known, the verdict still waits for the verifier's stages to play, then appears", () => {
    const op = lastProveOp(good.events);
    const sentAt = op.txs[op.txOrder[op.txOrder.length - 1] as string]?.stages.sent?.at ?? 0;
    const early = liveFrames(plonkTrack, op, good.scheme, sentAt + 2_000);
    expect(status(early, "verdict")).toBe("upcoming");
    expect(status(early, "pairing")).not.toBe("done");
    const played = liveFrames(plonkTrack, op, good.scheme, sentAt + 60_000);
    expect(status(played, "verdict")).toBe("done");
    expect(statuses(played, VERIFIER)).toEqual(["done", "done", "done"]);
    expect(played.ended).toBe(true);
    expect(played.outcome.failure).toBeNull();
    expect(played.facts.result).toMatch(/^Accepted/);
  });

  it("the verdict takes a moment to come once it is known", () => {
    const op = lastProveOp(good.events);
    const sentAt = op.txs[op.txOrder[op.txOrder.length - 1] as string]?.stages.sent?.at ?? 0;
    const verifierMs = plonkTrack.stages
      .filter((s) => s.side === "verifier")
      .reduce((sum, s) => sum + s.labMs, 0);
    const done = liveFrames(plonkTrack, op, good.scheme, sentAt + verifierMs + LIVE_VERDICT_MS * 3);
    expect(status(done, "verdict")).toBe("done");
    expect(status(liveFrames(plonkTrack, op, good.scheme, sentAt + 1_000), "verdict")).toBe(
      "upcoming",
    );
  });

  it("the transaction's size and the stub's compute are facts of the run, for the pairing stage to name", () => {
    const op = lastProveOp(good.events);
    const r = liveFrames(plonkTrack, op, good.scheme, op.lastAt + 60_000);
    expect(r.facts.txBytes).toBe(327 + 624);
    expect(r.facts.txMaxBytes).toBe(1232);
    expect(r.facts.computeUnits).toBeGreaterThan(0);
    expect(r.facts.proofBytes).toBeGreaterThan(0);
  });
});

describe("a refusal by a check before the verifier", () => {
  it("an expired bounty: the program refuses before the verifier, and the verifier's stages are not reached", () => {
    expect(expired.error).not.toBeNull();
    const op = lastProveOp(expired.events);
    const tx = op.txs[op.txOrder[op.txOrder.length - 1] as string];
    expect(tx?.failure?.error).toMatchObject({ kind: "program", error: "BountyExpired" });
    const r = liveFrames(plonkTrack, op, expired.scheme, op.lastAt + 60_000);
    expect(statuses(r, PROVER)).toEqual(Array(6).fill("done"));
    expect(status(r, "proof")).toBe("done");
    expect(status(r, "delivery")).toBe("done");
    expect(statuses(r, VERIFIER)).toEqual(["not-reached", "not-reached", "not-reached"]);
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("refused");
    expect(r.ended).toBe(true);
  });

  it("a wallet that already holds a winner record: refused before the verifier, verifier's stages not reached", () => {
    expect(again.error).not.toBeNull();
    const op = lastProveOp(again.events);
    const tx = op.txs[op.txOrder[op.txOrder.length - 1] as string];
    expect(tx?.failure?.error).toMatchObject({ kind: "program", error: "AlreadyWon" });
    const r = liveFrames(plonkTrack, op, again.scheme, op.lastAt + 60_000);
    expect(statuses(r, VERIFIER)).toEqual(["not-reached", "not-reached", "not-reached"]);
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("refused");
  });

  it("the refusal is not drawn before its result is known: until then the verifier's stages are not marked", () => {
    const signed = through(expired, (e) => e.type === "tx.signed");
    const r = at(expired, signed, 500);
    expect(statuses(r, VERIFIER)).toEqual(["upcoming", "upcoming", "upcoming"]);
    expect(status(r, "verdict")).toBe("upcoming");
    expect(r.ended).toBe(false);
  });
});

describe("a refusal by the verifier's own check", () => {
  it("the transcript and the combination play, the pairing check fails, and the verdict is a rejection", () => {
    // The simulation does not refuse an honest proof: the refusal is written out (plonk-helpers.tsx).
    const events = withRejectedProof(good);
    expect(submitTx(good)).toBeTruthy();
    const op = lastProveOp(events);
    const r = liveFrames(plonkTrack, op, good.scheme, op.lastAt + 120_000);
    expect(statuses(r, VERIFIER)).toEqual(["done", "done", "failed"]);
    expect(statuses(r, PROVER)).toEqual(Array(6).fill("done"));
    expect(status(r, "delivery")).toBe("done");
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("copied-proof");
    expect(r.outcome.failedStage).toBe("pairing");
    expect(r.ended).toBe(true);
  });
});

describe("a wrong solution", () => {
  it("stops at the gate table: later stages are not reached, and nothing is sent", () => {
    expect(wrong.error).not.toBeNull();
    const op = lastProveOp(wrong.events);
    const r = liveFrames(plonkTrack, op, wrong.scheme, op.lastAt + 60_000);
    expect(status(r, "gates")).toBe("failed");
    expect([...ROUNDS, "proof", "delivery", ...VERIFIER].map((id) => status(r, id))).toEqual(
      Array(10).fill("not-reached"),
    );
    expect(status(r, "verdict")).toBe("failed");
    expect(r.outcome.failure).toBe("wrong-solution");
    expect(r.outcome.failedStage).toBe("gates");
    expect(r.outcome.reason).toMatch(/no valid proof can exist/);
    expect(r.variation).toBe("wrong-solution");
    expect(r.facts.txBytes).toBeNull();
  });
});
